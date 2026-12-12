import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import type ExcelJS from 'exceljs';

// Reading a batch's spreadsheet: every row, every column, as the text a run
// will type. Not the AI agent's readSpreadsheetAsText (utils/fileReaders.ts),
// which stops at 100 rows and 20,000 characters and lets ExcelJS turn CSV
// cells into numbers and dates.
//
//   - Row 1 holds the column names. Completely empty rows are left out;
//     every other row keeps its own row number, as the sheet shows it.
//   - CSV: every cell stays exactly the text in the file, so "00123" (a
//     policy number, a ZIP code) keeps its zeros.
//   - .xlsx: a date cell becomes 2001-03-15 (with the time when it has one),
//     which the date step reads whatever way the site writes dates. A number
//     shown with leading zeros ("00123" through a 00000 format) keeps them.
//     A formula gives its result. One worksheet is read: the one asked for
//     by name, else the first visible one.
//   - .xls (Excel 97-2003) isn't read at all: the person saves it as .xlsx.

export class SheetError extends Error {}

export interface SheetRow {
  rowNumber: number;
  cells: Record<string, string>; // by column name
}

export interface Sheet {
  name: string; // the file's name
  tab?: string; // the worksheet read, when the file has more than one
  tabs?: string[]; // the visible worksheets, in order, when there's more than one
  columns: string[];
  rows: SheetRow[];
  hash: string; // SHA-256 of the file's bytes, hex
}

export function sheetHash(file: string): string {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

// tab: the worksheet to read, by name (an .xlsx file with several).
export async function readSheet(file: string, tab?: string): Promise<Sheet> {
  const name = path.basename(file);
  const ext = path.extname(file).toLowerCase();
  if (ext === '.xls') {
    throw new SheetError(`"${name}" is an older Excel file (.xls), which NodeBrain can't read. Open it in Excel, choose File > Save As, pick "Excel Workbook (.xlsx)", and choose the new file.`);
  }
  if (ext !== '.xlsx' && ext !== '.csv') {
    throw new SheetError(`"${name}" isn't a spreadsheet NodeBrain can read. Choose an Excel file (.xlsx) or a CSV file (.csv).`);
  }
  let bytes: Buffer;
  try {
    bytes = fs.readFileSync(file);
  } catch {
    throw new SheetError(`NodeBrain couldn't open "${name}". It may have been moved, renamed or deleted, or another program may be keeping it closed. Choose it again.`);
  }
  const hash = crypto.createHash('sha256').update(bytes).digest('hex');

  // Loaded only when a sheet is read: exceljs is large.
  const { default: Excel } = await import('exceljs');
  const workbook = new Excel.Workbook();
  let worksheet: ExcelJS.Worksheet | undefined;
  let tabRead: string | undefined;
  let tabs: string[] | undefined;
  try {
    if (ext === '.csv') {
      const { Readable } = await import('stream');
      worksheet = await workbook.csv.read(Readable.from(stripBom(bytes)), {
        map: (v: unknown) => v, // keep every cell as its text
        parserOptions: { delimiter: guessDelimiter(bytes) },
      } as unknown as Parameters<typeof workbook.csv.read>[1]);
    } else {
      await workbook.xlsx.load(bytes as unknown as ArrayBuffer);
      const visible = workbook.worksheets.filter((w) => w.state !== 'hidden' && w.state !== 'veryHidden');
      worksheet = tab !== undefined ? visible.find((w) => w.name === tab) : visible[0] ?? workbook.worksheets[0];
      if (tab !== undefined && !worksheet) {
        throw new SheetError(`"${name}" has no tab called "${tab}" anymore. Choose the spreadsheet again.`);
      }
      if (workbook.worksheets.length > 1 && worksheet) tabRead = worksheet.name;
      if (visible.length > 1) tabs = visible.map((w) => w.name);
    }
  } catch (err) {
    if (err instanceof SheetError) throw err;
    throw new SheetError(`NodeBrain couldn't read "${name}". If it opens in Excel, save it again as .xlsx or .csv and choose the new file.`);
  }
  if (worksheet && worksheet.rowCount === 0 && tabs) {
    throw new SheetError(`The "${worksheet.name}" tab of "${name}" is empty. The first row should hold the column names, and each row under it one run.`);
  }
  if (!worksheet || worksheet.rowCount === 0) {
    throw new SheetError(`"${name}" is empty. The first row should hold the column names, and each row under it one run.`);
  }

  const width = worksheet.columnCount;
  const header = worksheet.getRow(1);
  const columns: string[] = [];
  const used = new Set<string>();
  for (let c = 1; c <= width; c++) {
    let col = cellText(header.getCell(c)).replace(/\s+/g, ' ').trim() || `Column ${columnLetter(c)}`;
    if (used.has(col.toLowerCase())) {
      let n = 2;
      while (used.has(`${col} (${n})`.toLowerCase())) n++;
      col = `${col} (${n})`;
    }
    used.add(col.toLowerCase());
    columns.push(col);
  }
  // Columns with no name and nothing under them are left out.
  const rows: SheetRow[] = [];
  for (let r = 2; r <= worksheet.rowCount; r++) {
    const row = worksheet.getRow(r);
    const cells: Record<string, string> = {};
    let any = false;
    for (let c = 1; c <= width; c++) {
      const text = cellText(row.getCell(c));
      cells[columns[c - 1]] = text;
      if (text.trim() !== '') any = true;
    }
    if (any) rows.push({ rowNumber: r, cells });
  }
  const kept = columns.filter((col, i) => !/^Column [A-Z]+$/.test(col) || cellText(header.getCell(i + 1)).trim() !== ''
    || rows.some((r) => r.cells[col].trim() !== ''));
  if (kept.length === 0) {
    throw new SheetError(`"${name}" has no column names. Put a name for each column in the first row.`);
  }
  if (kept.length !== columns.length) {
    for (const r of rows) for (const col of columns) if (!kept.includes(col)) delete r.cells[col];
  }
  return { name, tab: tabRead, tabs, columns: kept, rows, hash };
}

function stripBom(bytes: Buffer): Buffer {
  return bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? bytes.subarray(3) : bytes;
}

// Excel saves CSV with ";" where the comma is the decimal mark, and some
// programs use tabs: whichever appears most in the first line, outside quotes.
function guessDelimiter(bytes: Buffer): string {
  const text = stripBom(bytes).subarray(0, 64 * 1024).toString('utf8');
  const counts: Record<string, number> = { ',': 0, ';': 0, '\t': 0 };
  let quoted = false;
  for (const ch of text) {
    if (ch === '"') quoted = !quoted;
    else if (!quoted && (ch === '\n' || ch === '\r')) break;
    else if (!quoted && ch in counts) counts[ch]++;
  }
  return Object.entries(counts).sort((a, b) => b[1] - a[1])[0][1] > 0
    ? Object.entries(counts).sort((a, b) => b[1] - a[1])[0][0] : ',';
}

function columnLetter(n: number): string {
  let s = '';
  for (let x = n; x > 0; x = Math.floor((x - 1) / 26)) s = String.fromCharCode(65 + ((x - 1) % 26)) + s;
  return s;
}

const pad = (n: number, w = 2) => String(n).padStart(w, '0');

// An Excel date cell holds the day as written, in UTC: 2001-03-15, plus the
// time when it isn't midnight.
export function dateText(d: Date): string {
  if (Number.isNaN(d.getTime())) return '';
  const day = `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
  const h = d.getUTCHours();
  const m = d.getUTCMinutes();
  const s = d.getUTCSeconds();
  if (!h && !m && !s) return day;
  return `${day} ${pad(h)}:${pad(m)}${s ? `:${pad(s)}` : ''}`;
}

function numberText(n: number, numFmt: string | undefined): string {
  // 0.1 + 0.2 stored as 0.30000000000000004 shows as 0.3 in Excel.
  let text = Number.isInteger(n) ? String(n) : String(Number(n.toPrecision(15)));
  // A whole number shown with leading zeros: "00123" through format 00000.
  if (numFmt && /^0+$/.test(numFmt) && Number.isInteger(n) && n >= 0) text = text.padStart(numFmt.length, '0');
  return text;
}

export function cellText(cell: Pick<ExcelJS.Cell, 'value'> & { numFmt?: string }): string {
  return valueText(cell.value, cell.numFmt);
}

function valueText(value: ExcelJS.CellValue | undefined, numFmt?: string): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'number') return numberText(value, numFmt);
  if (typeof value === 'boolean') return value ? 'TRUE' : 'FALSE';
  if (value instanceof Date) return dateText(value);
  if (typeof value === 'object') {
    if ('richText' in value && Array.isArray(value.richText)) return value.richText.map((t) => t.text).join('');
    if ('formula' in value || 'sharedFormula' in value) {
      return valueText((value as ExcelJS.CellFormulaValue).result as ExcelJS.CellValue, numFmt);
    }
    if ('hyperlink' in value && 'text' in value) {
      return valueText((value as ExcelJS.CellHyperlinkValue).text as unknown as ExcelJS.CellValue, numFmt);
    }
    if ('error' in value) return String((value as ExcelJS.CellErrorValue).error);
    if ('text' in value) return String((value as { text: unknown }).text);
  }
  return '';
}
