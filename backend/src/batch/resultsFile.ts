import fs from 'fs';
import path from 'path';
import crypto from 'crypto';

// The batch's results, next to the person's sheet:
//   "<sheet name> – NodeBrain results <date>.csv"
// One line per row: its row number, the identifying column's value, the
// result, the reason and when it finished. Written whole after every row
// into a temporary file in the same folder, then renamed over the old one,
// so it's never half-written. The sheet itself is never written to, and no
// secret column ever goes in (the identifying column can't be a secret one).
//
// Excel keeps a CSV it has open locked: the rename then fails. The batch
// goes on regardless (the database is the record) and the file is written
// again after the next row, or on a timer.

export interface ResultLine {
  rowNumber: number;
  label?: string;
  result: string;
  reason?: string;
  time?: string; // ISO
}

export function resultsFileName(sheetName: string, startedAt: Date): string {
  const base = sheetName.replace(/\.[^.]+$/, '');
  const date = `${startedAt.getFullYear()}-${String(startedAt.getMonth() + 1).padStart(2, '0')}-${String(startedAt.getDate()).padStart(2, '0')}`;
  return `${base} – NodeBrain results ${date}.csv`;
}

export function resultsFilePath(sheetFile: string, sheetName: string, startedAt: Date): string {
  return path.join(path.dirname(sheetFile), resultsFileName(sheetName, startedAt));
}

// A cell that starts like a formula (=, +, -, @) is opened by Excel as one.
// Text from a sheet or a site goes in with a ' in front, which Excel shows
// as plain text. A plain number ("-12.5") is left alone.
function cell(value: string): string {
  let v = value.replace(/\r?\n/g, ' ');
  if (/^[=+@\t\r]/.test(v) || (/^-/.test(v) && !/^-\d+(\.\d+)?$/.test(v))) v = `'${v}`;
  return /[",;\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
}

function localTime(iso: string | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

export function resultsCsv(labelHeader: string | undefined, lines: ResultLine[]): string {
  const header = ['Row', ...(labelHeader ? [labelHeader] : []), 'Result', 'Reason', 'Time'];
  const out = [header.map(cell).join(',')];
  for (const l of lines) {
    out.push([String(l.rowNumber), ...(labelHeader ? [l.label ?? ''] : []), l.result, l.reason ?? '', localTime(l.time)].map(cell).join(','));
  }
  // The byte order mark makes Excel read it as UTF-8 (the "–" in its name
  // is fine either way; accents in names aren't without it).
  return `﻿${out.join('\r\n')}\r\n`;
}

export type WriteResult = { ok: true } | { ok: false; locked: boolean };

// Never the sheet itself, whatever the names.
export function writeResultsFile(file: string, sheetFile: string, text: string): WriteResult {
  if (path.resolve(file).toLowerCase() === path.resolve(sheetFile).toLowerCase()) return { ok: false, locked: false };
  const tmp = path.join(path.dirname(file), `.nodebrain-results-${crypto.randomBytes(6).toString('hex')}.tmp`);
  try {
    fs.writeFileSync(tmp, text, 'utf8');
  } catch {
    return { ok: false, locked: false };
  }
  try {
    fs.renameSync(tmp, file);
    return { ok: true };
  } catch (err) {
    try { fs.rmSync(tmp, { force: true }); } catch { /* left for the next write to replace */ }
    const code = (err as NodeJS.ErrnoException).code;
    return { ok: false, locked: code === 'EBUSY' || code === 'EPERM' || code === 'EACCES' };
  }
}
