import { wordsToStatement } from '../engine/word-table';
import { PlacedWord, QuickAddError } from '../models';
import { libraryUrl, loadLibrary } from './library';

/** Photo or screenshot to words, on the device (Tesseract.js). */

interface OcrWord {
  text: string;
  confidence: number;
  bbox: { x0: number; x1: number; y0: number; y1: number };
}
interface OcrWorker {
  recognize(
    image: HTMLCanvasElement,
    options: object,
    output: { blocks: boolean; text: boolean },
  ): Promise<{
    data: { text: string | null; blocks: { paragraphs: { lines: { words: OcrWord[] }[] }[] }[] | null };
  }>;
  setParameters(p: Record<string, string>): Promise<unknown>;
  terminate(): Promise<unknown>;
}
interface Tesseract {
  default: {
    createWorker(lang: string, mode: number, options: Record<string, unknown>): Promise<OcrWorker>;
  };
}

/** Reads best when small print is around 25-30 px high, and phones run out of memory above this. */
const LONG_SIDE = 2400;
const MIN_WIDTH = 1200;

/** Tesseract page modes: one block of text (keeps table rows together), or text anywhere. */
const ROWS = '6';
const SCATTERED = '11';
const ONE_LINE = '7';

export class ImageReader {
  private worker: Promise<OcrWorker> | null = null;
  private canvas: HTMLCanvasElement | null = null;

  constructor(private readonly onProgress: (fraction: number) => void = () => {}) {}

  async readFile(file: Blob): Promise<PlacedWord[]> {
    let bitmap: ImageBitmap;
    try {
      bitmap = await createImageBitmap(file);
    } catch {
      throw new QuickAddError("This image can't be opened. Try a JPG or PNG.");
    }
    try {
      const enlarge = Math.max(1, Math.min(2, MIN_WIDTH / bitmap.width));
      const scale = Math.min(enlarge, LONG_SIDE / Math.max(bitmap.width, bitmap.height));
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(bitmap.width * scale);
      canvas.height = Math.round(bitmap.height * scale);
      canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      return await this.readCanvas(canvas);
    } finally {
      bitmap.close();
    }
  }

  async readCanvas(canvas: HTMLCanvasElement): Promise<PlacedWord[]> {
    toDarkOnLight(canvas);
    this.canvas = canvas;
    const words = await this.recognise(canvas, ROWS);
    if (wordsToStatement(words)) return words;
    // Reading by rows skips very large print, which is how payment apps show the amount.
    return addMissed(words, await this.recognise(canvas, SCATTERED, true));
  }

  /** Reads amounts on the last picture again without their first sign, and adds it to the words. */
  async readWithoutFirst(amounts: PlacedWord[]): Promise<void> {
    if (!this.canvas) return;
    const worker = await this.start();
    await worker.setParameters({ tessedit_pageseg_mode: ONE_LINE, tessedit_char_whitelist: '0123456789.,' });
    try {
      for (const word of amounts) {
        const cut = cutFirstSign(this.canvas, word);
        if (!cut) continue;
        const { data } = await worker.recognize(cut, {}, { blocks: false, text: true });
        word.withoutFirst = data.text?.replace(/\s+/g, '') || undefined;
      }
    } finally {
      await worker.setParameters({ tessedit_char_whitelist: '' });
    }
  }

  /** `keepNumbers`: also keep numbers the recogniser isn't sure of, rather than lose a payment. */
  private async recognise(canvas: HTMLCanvasElement, mode: string, keepNumbers = false): Promise<PlacedWord[]> {
    const worker = await this.start();
    await worker.setParameters({ tessedit_pageseg_mode: mode });
    const { data } = await worker.recognize(canvas, {}, { blocks: true, text: false });
    return (data.blocks ?? [])
      .flatMap((b) => b.paragraphs.flatMap((p) => p.lines.flatMap((l) => l.words)))
      .filter((w) => w.text.trim() && (w.confidence > 20 || (keepNumbers && /\d{2}/.test(w.text))))
      .map((w) => ({ text: w.text.trim(), ...w.bbox }));
  }

  /** Frees the memory the recogniser holds. */
  async close(): Promise<void> {
    const worker = this.worker;
    this.worker = null;
    this.canvas = null;
    await worker?.then((w) => w.terminate()).catch(() => undefined);
  }

  private start(): Promise<OcrWorker> {
    this.worker ??= this.create().catch((e) => {
      this.worker = null;
      console.error(e);
      throw new QuickAddError("The photo reader couldn't be loaded. Check your connection and try again.");
    });
    return this.worker;
  }

  private async create(): Promise<OcrWorker> {
    const lib = await loadLibrary<Tesseract>('tesseract/tesseract.esm.min.js');
    return lib.default.createWorker('eng', 1, {
      workerPath: libraryUrl('tesseract/worker.min.js'),
      corePath: libraryUrl('tesseract'),
      langPath: libraryUrl('tesseract'),
      workerBlobURL: false,
      logger: (m: { status: string; progress: number }) => {
        if (m.status === 'recognizing text') this.onProgress(m.progress);
      },
    });
  }
}

/** `words`, plus those of `more` that lie where nothing was read yet. */
export function addMissed(words: PlacedWord[], more: PlacedWord[]): PlacedWord[] {
  const overlaps = (a: PlacedWord, b: PlacedWord) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;
  const good = words.filter((w) => !isJunk(w, more.filter((m) => overlaps(m, w))));
  return [...good, ...more.filter((m) => !good.some((w) => overlaps(m, w)))];
}

/** "som" over a name and the date below it, "br" for "December", "ea" for "₹450". */
function isJunk(word: PlacedWord, better: PlacedWord[]): boolean {
  if (/\d{2}/.test(word.text)) return false;
  const height = (w: PlacedWord) => w.y1 - w.y0;
  const width = (w: PlacedWord) => w.x1 - w.x0;
  const isTall = better.length > 0 && better.every((m) => /[\p{L}\d]{2}/u.test(m.text) && height(word) > height(m) * 1.8);
  return (
    isTall ||
    better.some(
      (m) =>
        height(m) < height(word) * 1.4 &&
        ((/\p{L}{3}/u.test(m.text) && width(m) > width(word) * 1.5 && m.text.length > word.text.length) ||
          /^\D?\d[\d,]*(?:\d{2}|\.\d{2})$/.test(m.text)),
    )
  );
}

/** The picture of one amount, without its first sign; `null` when the signs can't be told apart. */
function cutFirstSign(page: HTMLCanvasElement, word: PlacedWord): HTMLCanvasElement | null {
  const pad = 3;
  const x = Math.max(0, Math.floor(word.x0) - pad);
  const y = Math.max(0, Math.floor(word.y0) - pad);
  const w = Math.min(page.width - x, Math.ceil(word.x1 - word.x0) + pad * 2);
  const h = Math.min(page.height - y, Math.ceil(word.y1 - word.y0) + pad * 2);
  const { data } = page.getContext('2d')!.getImageData(x, y, w, h);

  let dark = 255;
  let light = 0;
  for (let i = 0; i < data.length; i += 4) {
    dark = Math.min(dark, data[i]);
    light = Math.max(light, data[i]);
  }
  const limit = (dark + light) / 2;
  const hasInk = (col: number) => {
    for (let row = 0; row < h; row++) if (data[(row * w + col) * 4] < limit) return true;
    return false;
  };
  // Runs of columns with ink: one per sign, as long as the signs don't touch.
  const signs: { from: number; to: number }[] = [];
  for (let col = 0; col < w; col++) {
    if (!hasInk(col)) continue;
    if (signs.length && signs.at(-1)!.to === col - 1) signs.at(-1)!.to = col;
    else signs.push({ from: col, to: col });
  }
  const skip = /^[-+–—]/.test(word.text) ? 2 : 1;
  const first = signs[skip - 1];
  if (signs.length <= skip || first.to - first.from > h * 0.95) return null;

  const from = Math.round((first.to + signs[skip].from) / 2);
  const scale = Math.max(1, 48 / h);
  const margin = 20;
  const cut = document.createElement('canvas');
  cut.width = Math.round((w - from) * scale) + margin * 2;
  cut.height = Math.round(h * scale) + margin * 2;
  const ctx = cut.getContext('2d')!;
  ctx.fillStyle = `rgb(${light}, ${light}, ${light})`;
  ctx.fillRect(0, 0, cut.width, cut.height);
  ctx.drawImage(page, x + from, y, w - from, h, margin, margin, (w - from) * scale, h * scale);
  return cut;
}

/** Grey, and inverted if it is a dark-mode screenshot. */
function toDarkOnLight(canvas: HTMLCanvasElement): void {
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  const image = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const px = image.data;
  let sum = 0;
  for (let i = 0; i < px.length; i += 4) {
    const grey = px[i] * 0.3 + px[i + 1] * 0.59 + px[i + 2] * 0.11;
    px[i] = px[i + 1] = px[i + 2] = grey;
    sum += grey;
  }
  if (sum / (px.length / 4) < 110) {
    for (let i = 0; i < px.length; i += 4) px[i] = px[i + 1] = px[i + 2] = 255 - px[i];
  }
  ctx.putImageData(image, 0, 0);
}
