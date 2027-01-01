import { PlacedWord, QuickAddError } from '../models';
import type { ImageReader } from './image.reader';
import { libraryUrl, loadLibrary } from './library';

/** PDF to words, on the device (pdf.js). Scanned pages without text go through the image reader. */

interface PdfText {
  str: string;
  transform: number[];
  width: number;
  height: number;
}
interface PdfPage {
  getViewport(o: { scale: number }): { width: number; height: number; transform: number[] };
  getTextContent(): Promise<{ items: (PdfText | { type: string })[] }>;
  render(o: object): { promise: Promise<void> };
  cleanup(): void;
}
interface PdfDocument {
  numPages: number;
  getPage(n: number): Promise<PdfPage>;
}
interface PdfLib {
  GlobalWorkerOptions: { workerSrc: string };
  getDocument(o: object): { promise: Promise<PdfDocument>; destroy(): Promise<void> };
}

const MAX_PAGES = 60;
const PAGE_GAP = 40;

/** The PDF is locked. `wrong`: a password was given, but not the right one. */
export class PdfPasswordNeeded extends Error {
  constructor(readonly wrong: boolean) {
    super('PDF password needed');
  }
}

export async function readPdf(
  file: Blob,
  password: string | undefined,
  images: ImageReader,
  onPage: (page: number, pages: number) => void,
): Promise<PlacedWord[]> {
  let lib: PdfLib;
  try {
    lib = await loadLibrary<PdfLib>('pdf/pdf.min.mjs');
  } catch (e) {
    console.error(e);
    throw new QuickAddError("The PDF reader couldn't be loaded. Check your connection and try again.");
  }
  lib.GlobalWorkerOptions.workerSrc = libraryUrl('pdf/pdf.worker.min.mjs');

  const task = lib.getDocument({
    data: new Uint8Array(await file.arrayBuffer()),
    password,
    wasmUrl: libraryUrl('pdf/wasm/'),
    isEvalSupported: false,
  });
  try {
    const pdf = await openPdf(task, password);
    if (pdf.numPages > MAX_PAGES) {
      throw new QuickAddError(`This PDF has ${pdf.numPages} pages. The limit is ${MAX_PAGES}.`);
    }
    const words: PlacedWord[] = [];
    let top = 0;
    for (let n = 1; n <= pdf.numPages; n++) {
      onPage(n, pdf.numPages);
      const page = await pdf.getPage(n);
      const view = page.getViewport({ scale: 1 });
      const { items } = await page.getTextContent();
      let found = items.flatMap((i) => ('str' in i ? placeText(i, view.transform) : []));
      if (found.length < 5) found = await readScan(page, images);
      for (const w of found) words.push({ ...w, y0: w.y0 + top, y1: w.y1 + top });
      top += view.height + PAGE_GAP;
      page.cleanup();
    }
    return words;
  } finally {
    await task.destroy().catch(() => undefined);
  }
}

async function openPdf(task: { promise: Promise<PdfDocument> }, password?: string): Promise<PdfDocument> {
  try {
    return await task.promise;
  } catch (e) {
    if ((e as Error)?.name === 'PasswordException') throw new PdfPasswordNeeded(!!password);
    console.error(e);
    throw new QuickAddError("This PDF can't be opened. It may be damaged.");
  }
}

/** One run of text to words; its letters are taken to be equally wide. */
export function placeText(item: PdfText, view: number[]): PlacedWord[] {
  const [, , , , e, f] = item.transform;
  const x = view[0] * e + view[2] * f + view[4];
  const y = view[1] * e + view[3] * f + view[5];
  const height = item.height || Math.hypot(item.transform[2], item.transform[3]) || 8;
  const perLetter = item.width / (item.str.length || 1);
  return [...item.str.matchAll(/\S+/g)].map((m) => ({
    text: m[0],
    x0: x + m.index * perLetter,
    x1: x + (m.index + m[0].length) * perLetter,
    y0: y - height,
    y1: y,
  }));
}

async function readScan(page: PdfPage, images: ImageReader): Promise<PlacedWord[]> {
  const scale = 2.5;
  const viewport = page.getViewport({ scale });
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(viewport.width);
  canvas.height = Math.round(viewport.height);
  await page.render({ canvas, canvasContext: canvas.getContext('2d'), viewport }).promise;
  const words = await images.readCanvas(canvas);
  return words.map((w) => ({
    text: w.text,
    x0: w.x0 / scale,
    x1: w.x1 / scale,
    y0: w.y0 / scale,
    y1: w.y1 / scale,
  }));
}
