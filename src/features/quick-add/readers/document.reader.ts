import { parseCsv, toCsv } from '../engine/csv';
import { historyAmounts, parseHistory } from '../engine/history.parser';
import { parseReceipt } from '../engine/receipt.parser';
import { parseStatement } from '../engine/statement.parser';
import { wordsToStatement } from '../engine/word-table';
import { DraftEntry, PlacedWord, QuickAddError, RuleContext } from '../models';
import { ImageReader } from './image.reader';
import { readPdf } from './pdf.reader';

/** Any uploaded file to entries. Statements always become CSV first, whatever they came from. */

export const ACCEPTED_FILES = 'image/*,application/pdf,.pdf,text/csv,.csv';
const MAX_BYTES = 25 * 1024 * 1024;

export interface DocumentResult {
  entries: DraftEntry[];
  isStatement: boolean;
  /** Things the user should know about what was read. */
  notes: string[];
}

export async function readDocument(
  file: File,
  ctx: RuleContext,
  options: { password?: string; onProgress: (text: string) => void },
): Promise<DocumentResult & { balances: Map<number, number | null> }> {
  if (file.size > MAX_BYTES) throw new QuickAddError('This file is larger than 25 MB.');
  const name = file.name.toLowerCase();
  const isPdf = file.type === 'application/pdf' || name.endsWith('.pdf');
  const isImage = file.type.startsWith('image/');
  const isCsv = file.type === 'text/csv' || /\.(?:csv|tsv|txt)$/.test(name);

  if (!isPdf && !isImage) {
    if (!isCsv) throw new QuickAddError('Use a photo, a PDF or a CSV. Excel files can be saved as CSV first.');
    options.onProgress('Reading the file…');
    return fromCsv(await file.text(), ctx);
  }

  const images = new ImageReader((f) => options.onProgress(`Reading the photo… ${Math.round(f * 100)}%`));
  try {
    options.onProgress(isPdf ? 'Opening the PDF…' : 'Getting the photo reader ready…');
    const words: PlacedWord[] = isPdf
      ? await readPdf(file, options.password, images, (n, all) => options.onProgress(`Reading page ${n} of ${all}…`))
      : await images.readFile(file);

    const table = wordsToStatement(words);
    if (table) return fromCsv(toCsv(table), ctx);
    if (isImage) await images.readWithoutFirst(historyAmounts(words));
    const history = parseHistory(words, ctx);
    if (history) {
      const notes = ["A payment list has no running balance to check against, so look the amounts over."];
      if (history.skipped) {
        notes.push(`${history.skipped} skipped: not completed, or couldn't be read.`);
      }
      return { entries: history.entries, isStatement: true, notes, balances: new Map() };
    }
    const entries = parseReceipt(words, ctx);
    if (!entries.length) {
      throw new QuickAddError("I couldn't find any amounts in this file. A sharper, straight photo may help.");
    }
    return { entries, isStatement: false, notes: [], balances: new Map() };
  } finally {
    await images.close();
  }
}

function fromCsv(csv: string, ctx: RuleContext): DocumentResult & { balances: Map<number, number | null> } {
  const { entries, unread, verified, balances } = parseStatement(parseCsv(csv), ctx);
  if (!entries.length) throw new QuickAddError("I couldn't find any transactions in this file.");
  const notes: string[] = [];
  if (unread) notes.push(`${unread} ${unread === 1 ? 'row was' : 'rows were'} skipped because the date or amount couldn't be read.`);
  if (!verified) notes.push("The amounts couldn't be checked against a running balance, so look them over.");
  return { entries, isStatement: true, notes, balances };
}
