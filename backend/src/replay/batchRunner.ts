import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import type {
  BatchColumn, BatchFileCheck, BatchFileProblem, BatchMapping, BatchPreviewRow, BatchRowOutcome, BatchRowStatus, BatchRowView,
  BatchSheetChange, BatchView, RunInputValue, WorkflowField, WorkflowRun,
} from '../../shared-types';
import { getDataDir } from '../db/database';
import {
  createBatch, deleteBatch, getBatch, getBatchRows, getBatchesByWorkflow, replaceBatchRows, updateBatch, updateBatchRow,
  type Batch, type BatchRow, type NewBatchRow,
} from '../db/batchRepository';
import { getCurrentSteps, getFieldsByWorkflow, getRunById, getRunSteps, getStepsByVersion, getWorkflowById } from '../db/workflowRepository';
import { readSheet, SheetError, type Sheet, type SheetRow } from '../batch/sheet';
import { takeBatchPath } from '../batch/pickedPaths';
import { resultsCsv, resultsFileName, resultsFilePath, writeResultsFile, type ResultLine } from '../batch/resultsFile';
import { describeFileProblem, resolveInFolder } from './uploadFiles';
import { forgetPickedFile, registerPickedFile } from './pickedFiles';
import { rewriteDate } from '../workflows/dateFormat';
import { sentBeforeStop } from './mayHaveSent';
import { spreadsheetEnded, spreadsheetStarted } from '../telemetry/workflowStats';
import { describeStepTarget, didPhrase, getRepairHold, PROGRESS_PICTURE, PROGRESS_STEP, replayEvents, RunStartError, startRun, verbFor } from './replayEngine';

// A spreadsheet batch: the workflow run once for each row of a sheet, one
// row after another (a site runs one workflow at a time anyway). Each row is
// its own run, with its own record, picture and results line.
//
// Safety first:
//   - A row is set to 'running', on disk, before its run starts. If
//     NodeBrain closes in the middle, the row comes back 'unsure' at the next
//     start (batchRepository.reconcileBatchRows) and is never run again by
//     itself: the person looks at how far it got and says what happened.
//   - Resuming skips rows that are done or skipped. If the sheet changed in
//     between, rows are matched by their values (a hash of the mapped,
//     non-secret cells), not by row number, and rows that match nothing
//     already there wait for the person to say whether to run them.
//   - Secret columns are never hashed, shown, stored or written to the
//     results file. Their values exist only in memory, as the sheet is read.
//
// How a row ends:
//   completed / completed_with_fixes            → done
//   completed_with_skips                        → done, "but some steps were left out"; never retried
//   a problem with the row's values (a date that can't be read, a choice
//     the site doesn't offer, a file missing or turned down) → failed; carry on
//   a step that couldn't be found or done: held for a fix as in any run
//     (a fix saves a new version, which the following rows use). Ended
//     without a fix → failed, "needs attention", and the batch pauses
//   two rows in a row failing at the same step   → the batch pauses
//   the person stopped that row's run           → failed, and the batch pauses
//   any of these at or after a step that may have sent the form
//     (mayHaveSent.ts)                          → unsure, like a row NodeBrain
//     closed on: never run again by itself; the person says what happened
// Pause and Stop both let the current row finish.

// ── In memory ───────────────────────────────────────────────────────────────

// The sheet as last read, per batch: cells (secret ones too) stay here only.
const sheets = new Map<string, Sheet>();
// Batches whose loop is going in this process.
const loops = new Map<string, Promise<void>>();
// The results file couldn't be written (open in Excel): retried on a timer.
const resultsTrouble = new Map<string, { problem: string; timer?: NodeJS.Timeout }>();
// Runs that have finished / let go of their site, for the loop waiting on them.
const finished = new Map<string, WorkflowRun & { dataProblem?: boolean }>();
const released = new Set<string>();
const waiters = new Map<string, () => void>();
// Last failure in the loop, for "two in a row at the same step".
const lastFailure = new Map<string, { rowNumber: number; stepKey?: string; error?: string; data?: boolean }>();

replayEvents.on('run:finished', (run: (WorkflowRun & { dataProblem?: boolean }) | null) => {
  if (!run || run.trigger !== 'batch') return;
  finished.set(run.id, run);
  waiters.get(run.id)?.();
});
replayEvents.on('run:released', (runId: string) => {
  if (!finished.has(runId) && !waiters.has(runId)) return;
  released.add(runId);
  waiters.get(runId)?.();
});

export class BatchError extends Error {}

const RESULTS_RETRY_MS = 30_000;

// ── Fields, values and columns ──────────────────────────────────────────────

interface FieldFacts { field: WorkflowField; dateFormat?: string }

function fieldFacts(workflowId: string): FieldFacts[] {
  const formats = new Map<string, string>();
  for (const s of getCurrentSteps(workflowId)) {
    const f = (s.args.date as { format?: unknown } | undefined)?.format;
    if (s.action === 'fill' && s.fieldId && typeof f === 'string' && !formats.has(s.fieldId)) formats.set(s.fieldId, f);
  }
  return getFieldsByWorkflow(workflowId).map((field) => ({ field, dateFormat: formats.get(field.id) }));
}

const norm = (s: string) => s.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '');

// The ways a box's name can be written as a column header: "State and City ·
// Select State" → itself, "State and City", "Select State", "State".
function nameVariants(f: WorkflowField): string[] {
  const parts = f.label.split(/\s+·\s+/);
  const out = new Set<string>([f.label, f.key, ...parts]);
  for (const p of parts) {
    const bare = p.replace(/^(select|choose|enter|pick|type)\s+(a|an|the|your)?\s*/i, '');
    if (bare) out.add(bare);
  }
  return [...out].map(norm).filter((v) => v.length >= 2);
}

// Each box gets the column whose header is its name; failing that, the one
// column whose header contains its name or is contained in it. Each column
// goes to one box at most. Anything unclear is left for the person.
export function autoMap(fields: WorkflowField[], columns: string[]): BatchMapping {
  const mapping: BatchMapping = {};
  const taken = new Set<string>();
  const cols = columns.map((c) => ({ c, n: norm(c) }));
  for (const f of fields) {
    const variants = nameVariants(f);
    const exact = cols.filter(({ c, n }) => !taken.has(c) && variants.includes(n));
    if (exact.length >= 1) { mapping[f.key] = exact[0].c; taken.add(exact[0].c); }
  }
  for (const f of fields) {
    if (mapping[f.key]) continue;
    const variants = nameVariants(f).filter((v) => v.length >= 3);
    const loose = cols.filter(({ c, n }) => !taken.has(c) && n.length >= 3 && variants.some((v) => v.includes(n) || n.includes(v)));
    if (loose.length === 1) { mapping[f.key] = loose[0].c; taken.add(loose[0].c); }
  }
  return mapping;
}

export function secretColumns(fields: WorkflowField[], mapping: BatchMapping): Set<string> {
  return new Set(fields.filter((f) => f.secret && mapping[f.key]).map((f) => mapping[f.key]));
}

// A row's values for matching it again later: the mapped cells, except
// secret ones and file names (a file is matched by its name only, which is
// in the hash). Same values, same hash, whatever the row's number.
export function rowHash(fields: WorkflowField[], mapping: BatchMapping, row: SheetRow): string {
  const parts = fields
    .filter((f) => !f.secret && mapping[f.key])
    .map((f) => [f.key, (row.cells[mapping[f.key]] ?? '').trim()] as const)
    .sort((a, b) => a[0].localeCompare(b[0]));
  return crypto.createHash('sha256').update(JSON.stringify(parts)).digest('hex');
}

// What a run gets for one box from one row, or the problem with it.
// A problem says where it's put right: in the sheet, or in the folder (a
// file missing or turned down there). missing: the file isn't in the folder.
type CellUse = { value: string; shown: string; file?: { path: string; name: string } }
  | { problem: string; shown: string; fix?: 'sheet' | 'folder'; missing?: boolean };

function useCell(facts: FieldFacts, raw: string, folder: string | undefined): CellUse {
  const { field, dateFormat } = facts;
  const value = raw.trim();
  if (field.kind === 'file') {
    if (!value) return { problem: `There's no file name in the "${field.label}" column.`, shown: '' };
    if (!folder) return { problem: 'Choose the folder the files are in.', shown: value };
    const check = resolveInFolder(folder, value);
    if (!check.ok) {
      const inSheet = check.reason === 'not-a-name';
      return { problem: describeBatchFile(check.reason, value, field.label), shown: value, fix: inSheet ? 'sheet' : 'folder', missing: check.reason === 'missing' || check.reason === 'outside-folder' };
    }
    return { value, shown: check.name, file: { path: check.path, name: check.name } };
  }
  const shown = field.secret ? (value ? '••••••' : '') : value;
  if (value && dateFormat) {
    const dated = rewriteDate(value, dateFormat);
    if (!dated.ok) return { problem: field.secret ? "NodeBrain can't read this date." : dated.why, shown, fix: 'sheet' };
    return { value, shown: field.secret ? shown : dated.text };
  }
  if (value && field.choices?.length && !field.secret && !field.choices.some((c) => norm(c) === norm(value))) {
    return { problem: `"${value}" isn't one of the answers: ${field.choices.join(', ')}.`, shown, fix: 'sheet' };
  }
  return { value, shown };
}

function describeBatchFile(reason: Parameters<typeof describeFileProblem>[0], name: string, label: string): string {
  switch (reason) {
    case 'missing': return `"${name}" isn't in the folder you chose.`;
    case 'not-a-name': return `"${name}" for "${label}" has to be just a file's name, like photo.png, with no folder in front.`;
    case 'outside-folder': return `"${name}" isn't in the folder you chose. Only files right in that folder can be attached.`;
    case 'shortcut': return `"${name}" is a shortcut, not the file itself. Put the file itself in the folder.`;
    case 'not-a-file': return `"${name}" isn't an ordinary file NodeBrain can attach.`;
    default: return describeFileProblem(reason, name, label);
  }
}

// ── Reading the sheet ───────────────────────────────────────────────────────

async function loadSheet(batch: Batch, fresh = false): Promise<Sheet> {
  const cached = sheets.get(batch.id);
  if (cached && !fresh) return cached;
  // The tab chosen at setup, by name (a batch made before tabs could be
  // chosen has the first visible one's name, which reads the same).
  const sheet = await readSheet(batch.sheetFile, batch.sheetTab);
  sheets.set(batch.id, sheet);
  return sheet;
}

// ── Setting up ──────────────────────────────────────────────────────────────

export async function createBatchFromToken(workflowId: string, sheetToken: unknown): Promise<string> {
  const wf = getWorkflowById(workflowId);
  if (!wf) throw new BatchError("That workflow doesn't exist anymore.");
  const busy = getBatchesByWorkflow(workflowId).find((b) => ['running', 'pausing', 'stopping'].includes(b.status));
  if (busy) throw new BatchError('A spreadsheet batch is already running for this workflow. Pause or stop it first.');
  const picked = takeBatchPath(sheetToken, 'sheet');
  if (!picked) throw new BatchError('Choose the spreadsheet again.');
  let sheet: Sheet;
  try {
    sheet = await readSheet(picked.path);
  } catch (err) {
    throw new BatchError(err instanceof SheetError ? err.message : `NodeBrain couldn't read "${picked.name}".`);
  }
  if (sheet.rows.length === 0) throw new BatchError(`"${picked.name}" has column names but no rows under them.`);
  // An earlier batch still waiting is put away: one at a time per workflow. One
  // only set up, nothing run, goes (a sheet picked by mistake, then another);
  // a paused one's rows and results stay as they are, and one with unsure rows
  // stays reachable: every batch's view lists those (waitingElsewhere).
  for (const b of getBatchesByWorkflow(workflowId)) {
    if (b.status === 'setup' && !starting.has(b.id) && !getBatchRows(b.id, true).length) deleteBatch(b.id);
    else if (b.status === 'setup' || b.status === 'paused') updateBatch(b.id, { status: 'stopped' });
  }
  const batch = createBatch({ workflowId, sheetFile: picked.path, sheetName: sheet.name, sheetHash: sheet.hash, sheetTab: sheet.tab });
  sheets.set(batch.id, sheet);
  matchColumns(batch.id, workflowId, sheet);
  return batch.id;
}

// Columns matched to boxes by name, and the identifying column: the first
// one that isn't a secret one.
function matchColumns(batchId: string, workflowId: string, sheet: Sheet): void {
  const fields = getFieldsByWorkflow(workflowId);
  const mapping = autoMap(fields, sheet.columns);
  const secret = secretColumns(fields, mapping);
  updateBatch(batchId, { mapping, idColumn: sheet.columns.find((c) => !secret.has(c)) });
}

// Another tab of the same workbook, while setting up: its rows are read and
// its columns matched afresh. The folder stays.
export async function setTab(batchId: string, tab: unknown): Promise<void> {
  const batch = mustBatch(batchId);
  if (batch.status !== 'setup') throw new BatchError("The tab can't be changed once the batch has started.");
  if (typeof tab !== 'string' || !tab) throw new BatchError('Choose a tab.');
  let sheet: Sheet;
  try {
    sheet = await readSheet(batch.sheetFile, tab);
  } catch (err) {
    throw new BatchError(err instanceof SheetError ? err.message : `NodeBrain couldn't read "${batch.sheetName}".`);
  }
  if (sheet.rows.length === 0) throw new BatchError(`The "${tab}" tab has column names but no rows under them.`);
  sheets.set(batchId, sheet);
  updateBatch(batchId, { sheetTab: sheet.tab, sheetHash: sheet.hash });
  matchColumns(batchId, batch.workflowId, sheet);
}

export function setFolder(batchId: string, folderToken: unknown): void {
  const batch = mustBatch(batchId);
  if (batch.status !== 'setup') throw new BatchError("The folder can't be changed once the batch has started.");
  // null: the person took the folder back off, to choose another.
  if (folderToken === null) { updateBatch(batchId, { folder: undefined }); return; }
  const picked = takeBatchPath(folderToken, 'folder');
  if (!picked) throw new BatchError('Choose the folder again.');
  updateBatch(batchId, { folder: picked.path });
}

export async function setMapping(batchId: string, mapping: unknown, idColumn: unknown): Promise<void> {
  const batch = mustBatch(batchId);
  // The identifying column can change any time; the boxes' columns only before it starts.
  if (batch.status !== 'setup' && mapping !== undefined) throw new BatchError("Columns can't be changed once the batch has started.");
  const sheet = await loadSheet(batch);
  const fields = getFieldsByWorkflow(batch.workflowId);
  const changes: Parameters<typeof updateBatch>[1] = {};
  if (mapping !== undefined) {
    if (!mapping || typeof mapping !== 'object') throw new BatchError('The columns were not in the expected shape.');
    const clean: BatchMapping = {};
    for (const [key, col] of Object.entries(mapping as Record<string, unknown>)) {
      if (!fields.some((f) => f.key === key)) throw new BatchError('That box isn\'t part of this workflow anymore. Go back and start again.');
      if (col === null || col === '') continue;
      if (typeof col !== 'string' || !sheet.columns.includes(col)) throw new BatchError(`The sheet has no column called "${String(col)}".`);
      clean[key] = col;
    }
    changes.mapping = clean;
  }
  if (idColumn !== undefined) {
    if (idColumn !== null && (typeof idColumn !== 'string' || !sheet.columns.includes(idColumn))) {
      throw new BatchError(`The sheet has no column called "${String(idColumn)}".`);
    }
    const secret = secretColumns(fields, changes.mapping ?? batch.mapping);
    if (typeof idColumn === 'string' && secret.has(idColumn)) throw new BatchError(`"${idColumn}" holds a secret, so it can't name the rows. Choose another column.`);
    changes.idColumn = (idColumn as string | null) ?? undefined;
  }
  updateBatch(batchId, changes);
  if (batch.status !== 'setup') writeResults(batchId);
}

function mustBatch(id: string): Batch {
  const b = getBatch(id);
  if (!b) throw new BatchError("That batch doesn't exist anymore.");
  return b;
}

// What keeps the batch from starting, in plain words.
function blockers(batch: Batch, facts: FieldFacts[], sheet: Sheet): string[] {
  const out: string[] = [];
  if (!sheet.rows.length) out.push('The sheet has no rows to run.');
  const secret = secretColumns(facts.map((f) => f.field), batch.mapping);
  for (const { field } of facts) {
    if (batch.mapping[field.key]) continue;
    if (field.kind === 'file') out.push(`Choose the column with the file names for "${field.label}".`);
    else if (field.required) out.push(`Choose a column for "${field.label}".`);
  }
  if (facts.some((f) => f.field.kind === 'file') && !batch.folder) out.push('Choose the folder the files are in.');
  if (batch.idColumn && secret.has(batch.idColumn)) out.push(`"${batch.idColumn}" holds a secret, so it can't name the rows. Choose another column.`);
  const used = Object.values(batch.mapping);
  const twice = used.find((c, i) => used.indexOf(c) !== i);
  if (twice) out.push(`"${twice}" is chosen for more than one box. Each column fills one box.`);
  return out;
}

// Every file cell, checked before the first row runs.
function fileProblems(batch: Batch, facts: FieldFacts[], sheet: Sheet): BatchFileProblem[] {
  const out: BatchFileProblem[] = [];
  const files = facts.filter((f) => f.field.kind === 'file' && batch.mapping[f.field.key]);
  if (!files.length || !batch.folder) return out;
  for (const row of sheet.rows) {
    for (const f of files) {
      const raw = row.cells[batch.mapping[f.field.key]] ?? '';
      if (!raw.trim() && !f.field.required) continue;
      const use = useCell(f, raw, batch.folder);
      if ('problem' in use) out.push({ rowNumber: row.rowNumber, field: f.field.label, name: raw.trim(), problem: use.problem });
    }
  }
  return out;
}

// One row as the run will use it, checked before anything runs: each mapped
// box's value as it will be typed, and why the row can't run, if it can't.
// Only what's known in advance: a choice the site's list doesn't have is
// found when the run gets there, as before.
function checkRow(batch: Batch, facts: FieldFacts[], row: SheetRow): BatchPreviewRow & { files: BatchFileCheck } {
  const files: BatchFileCheck = { found: 0, missing: 0, refused: 0 };
  const problems: string[] = [];
  const fixes = new Set<'sheet' | 'folder'>();
  const cells = facts.filter((f) => batch.mapping[f.field.key]).map((f) => {
    const col = batch.mapping[f.field.key];
    const raw = row.cells[col] ?? '';
    if (!raw.trim()) {
      if (!f.field.required) return { field: f.field.key, shown: '' };
      problems.push(`The "${col}" cell is empty, and "${f.field.label}" needs a value.`);
      fixes.add('sheet');
      return { field: f.field.key, shown: '', problem: 'Empty' };
    }
    // Files are looked for once the folder is chosen.
    if (f.field.kind === 'file' && !batch.folder) return { field: f.field.key, shown: raw.trim() };
    const use = useCell(f, raw, batch.folder);
    if (f.field.kind === 'file') {
      if (!('problem' in use)) files.found++;
      else if (use.missing) files.missing++;
      else files.refused++;
    }
    if (!('problem' in use)) return { field: f.field.key, shown: use.shown };
    // "… isn't a date NodeBrain can read." without how to write it: the fix is said once, after.
    problems.push(use.problem.replace(/^(".*" isn't a date NodeBrain can read\.) Write it like .*$/, '$1'));
    fixes.add(use.fix ?? 'sheet');
    return { field: f.field.key, shown: use.shown, problem: use.problem };
  });
  const fixWords = [
    ...(fixes.has('sheet') ? ['Fix it in the sheet, then pick the file again.'] : []),
    ...(fixes.has('folder') ? ['Put the file in the folder, then choose the folder again.'] : []),
  ];
  return { rowNumber: row.rowNumber, cells, files, ...(problems.length ? { problem: [...problems, ...fixWords].join(' ') } : {}) };
}

// ── Starting, pausing, stopping ─────────────────────────────────────────────

// Batches between Start and their rows being written: discarding one then
// would race the rows going in.
const starting = new Set<string>();

// rowNumbers: the rows the person picked (the sheet's own row numbers).
// Only those run; the others go in the results as "Not picked". Left out:
// every row that can run.
export async function startBatch(batchId: string, rowNumbers?: unknown): Promise<void> {
  const batch = mustBatch(batchId);
  if (batch.status !== 'setup') throw new BatchError('This batch has already started.');
  if (rowNumbers !== undefined && (!Array.isArray(rowNumbers) || !rowNumbers.every((n) => Number.isInteger(n)))) {
    throw new BatchError('The rows to run were not in the expected shape.');
  }
  if (starting.has(batchId)) throw new BatchError('This batch is starting already.');
  starting.add(batchId);
  try {
    await startSetUpBatch(batchId, batch, rowNumbers as number[] | undefined);
  } finally {
    starting.delete(batchId);
  }
}

async function startSetUpBatch(batchId: string, batch: Batch, rowNumbers: number[] | undefined): Promise<void> {
  let sheet: Sheet;
  try {
    sheet = await loadSheet(batch, true);
  } catch (err) {
    throw new BatchError(err instanceof SheetError ? err.message : "NodeBrain couldn't read the spreadsheet again.");
  }
  const facts = fieldFacts(batch.workflowId);
  const blocking = blockers(batch, facts, sheet);
  if (blocking.length) throw new BatchError(blocking[0]);
  const fields = facts.map((f) => f.field);
  const checked = new Map(sheet.rows.map((r) => [r.rowNumber, checkRow(batch, facts, r)]));
  const picked = new Set(rowNumbers ?? sheet.rows.filter((r) => !checked.get(r.rowNumber)!.problem).map((r) => r.rowNumber));
  for (const n of picked) {
    const c = checked.get(n);
    if (!c) throw new BatchError(`Row ${n} isn't in the sheet anymore. Pick the file again.`);
    if (c.problem) throw new BatchError(`Row ${n} can't run: ${c.problem}`);
  }
  if (!picked.size) throw new BatchError('Pick at least one row.');
  const at = new Date().toISOString();
  const rows: NewBatchRow[] = sheet.rows.map((r) => (picked.has(r.rowNumber)
    ? { rowNumber: r.rowNumber, rowHash: rowHash(fields, batch.mapping, r), status: 'pending' }
    // Not run, now or on resume. A row that couldn't run says why.
    : { rowNumber: r.rowNumber, rowHash: rowHash(fields, batch.mapping, r), status: 'skipped', outcome: 'not_picked', reason: checked.get(r.rowNumber)!.problem, finishedAt: at }));
  replaceBatchRows(batchId, rows);
  updateBatch(batchId, { status: 'running', sheetHash: sheet.hash, startedAt: at, pausedBecause: undefined });
  writeResults(batchId);
  runLoop(batchId);
  spreadsheetStarted(picked.size);
}

// A batch set up but never started goes away with its rows. Once any row has
// run there's no discarding: those rows are the record of what reached the
// site, and unsure rows must never vanish. Stop is the way out then.
export function discardBatch(batchId: string): void {
  const batch = mustBatch(batchId);
  const ran = getBatchRows(batchId, true).some((r) => r.runId || r.status !== 'pending');
  if (batch.status !== 'setup' || ran || starting.has(batchId) || loops.has(batchId)) {
    throw new BatchError("This batch has started, so it can't be discarded. Stop it instead.");
  }
  deleteBatch(batchId);
}

export function pauseBatch(batchId: string): void {
  const b = mustBatch(batchId);
  if (b.status === 'running') updateBatch(batchId, { status: loops.has(batchId) ? 'pausing' : 'paused', pausedBecause: undefined });
}

export function stopBatch(batchId: string): void {
  const b = mustBatch(batchId);
  if (b.status === 'running' || b.status === 'pausing') updateBatch(batchId, { status: loops.has(batchId) ? 'stopping' : 'stopped' });
  else if (b.status === 'paused' || b.status === 'setup') updateBatch(batchId, { status: 'stopped' });
}

// Carry on: failed and waiting rows run (again); done and skipped rows don't;
// unsure rows wait for the person's answer. When the sheet changed since,
// rows are matched by their values; `newRows` is the person's answer for
// rows that match nothing: run them, or leave them out. Without an answer,
// the change is returned and nothing runs.
export async function resumeBatch(batchId: string, newRows?: 'run' | 'leave'): Promise<BatchSheetChange | undefined> {
  const batch = mustBatch(batchId);
  if (!['paused', 'stopped', 'finished'].includes(batch.status)) {
    if (batch.status === 'running' && !loops.has(batchId)) { runLoop(batchId); return undefined; }
    throw new BatchError(batch.status === 'setup' ? "This batch hasn't started yet." : 'This batch is already running.');
  }
  const other = getBatchesByWorkflow(batch.workflowId).find((b) => b.id !== batchId && ['running', 'pausing', 'stopping'].includes(b.status));
  if (other) throw new BatchError(`"${other.sheetName}" is running for this workflow now. Pause or stop it first, then resume this one.`);
  let sheet: Sheet;
  try {
    sheet = await loadSheet(batch, true);
  } catch (err) {
    throw new BatchError(err instanceof SheetError ? err.message : "NodeBrain couldn't read the spreadsheet again.");
  }
  const facts = fieldFacts(batch.workflowId);
  const fields = facts.map((f) => f.field);
  const current = getBatchRows(batchId);
  if (sheet.hash !== batch.sheetHash) {
    const change = matchChangedSheet(fields, batch, sheet, current);
    if (change.newRows.length && !newRows) {
      return { newRows: change.newRows.map((r) => ({ rowNumber: r.rowNumber, label: labelOf(batch, r) })), matched: change.matched.length };
    }
    const at = new Date().toISOString();
    const rows: NewBatchRow[] = [
      ...change.matched.map(({ row, old }) => ({
        rowNumber: row.rowNumber, rowHash: old.rowHash, status: old.status, outcome: old.outcome, runId: old.runId,
        reason: old.reason, startedAt: old.startedAt, finishedAt: old.finishedAt,
      })),
      ...change.newRows.map((row) => (newRows === 'run'
        ? { rowNumber: row.rowNumber, rowHash: rowHash(fields, batch.mapping, row), status: 'pending' as const }
        : { rowNumber: row.rowNumber, rowHash: rowHash(fields, batch.mapping, row), status: 'skipped' as const, outcome: 'changed' as const,
          reason: 'Left out: this row is new or changed in the sheet since the batch started, and you chose not to run it.', finishedAt: at })),
    ].sort((a, b) => a.rowNumber - b.rowNumber);
    const matchedIds = new Set(change.matched.map((m) => m.old.id));
    replaceBatchRows(batchId, rows, current.filter((r) => !matchedIds.has(r.id) && r.status !== 'pending').map((r) => r.id));
    updateBatch(batchId, { sheetHash: sheet.hash });
  }
  // Failed rows get another go; unsure ones wait for the person.
  for (const r of getBatchRows(batchId)) {
    if (r.status === 'failed') updateBatchRow(r.id, { status: 'pending', outcome: null });
  }
  lastFailure.delete(batchId);
  updateBatch(batchId, { status: 'running', pausedBecause: undefined, finishedAt: undefined });
  writeResults(batchId);
  runLoop(batchId);
  return undefined;
}

function matchChangedSheet(fields: WorkflowField[], batch: Batch, sheet: Sheet, current: BatchRow[]):
    { matched: Array<{ row: SheetRow; old: BatchRow }>; newRows: SheetRow[] } {
  const pool = new Map<string, BatchRow[]>();
  for (const r of current) pool.set(r.rowHash, [...(pool.get(r.rowHash) ?? []), r]);
  const matched: Array<{ row: SheetRow; old: BatchRow }> = [];
  const newRows: SheetRow[] = [];
  for (const row of sheet.rows) {
    const h = rowHash(fields, batch.mapping, row);
    const olds = pool.get(h);
    const old = olds?.shift();
    if (old) matched.push({ row, old });
    else newRows.push(row);
  }
  return { matched, newRows };
}

// The person's answer for a row NodeBrain was closed in the middle of.
export function decideUnsure(batchId: string, rowId: string, choice: unknown): void {
  mustBatch(batchId);
  const row = getBatchRows(batchId).find((r) => r.id === rowId);
  if (!row) throw new BatchError("That row isn't part of this batch anymore.");
  if (row.status !== 'unsure') throw new BatchError('That row has already been settled.');
  const at = new Date().toISOString();
  if (choice === 'went_through') {
    updateBatchRow(rowId, { status: 'done', outcome: 'went_through', reason: 'You checked: it went through.', finishedAt: at });
  } else if (choice === 'run_again') {
    updateBatchRow(rowId, { status: 'pending', outcome: null, reason: null, startedAt: null, finishedAt: null });
    const b = mustBatch(batchId);
    if (b.status === 'finished') updateBatch(batchId, { status: 'paused', pausedBecause: undefined });
  } else if (choice === 'skip') {
    updateBatchRow(rowId, { status: 'skipped', outcome: 'by_person', reason: 'You chose to skip this row.', finishedAt: at });
  } else {
    throw new BatchError('Choose what happened to this row.');
  }
  writeResults(batchId);
}

// ── The loop ────────────────────────────────────────────────────────────────

function runLoop(batchId: string): void {
  if (loops.has(batchId)) return;
  const since = new Date().toISOString();
  const p = loop(batchId)
    .catch((err) => {
      console.error('[batch] loop stopped:', err instanceof Error ? err.message : err);
      try {
        // A row it was in the middle of may have reached the site: unsure, as after a crash.
        for (const r of getBatchRows(batchId)) {
          if (r.status === 'running') {
            updateBatchRow(r.id, { status: 'unsure', outcome: null, reason: 'Something went wrong inside NodeBrain while this row was running, so it isn’t known whether the site got it.', finishedAt: new Date().toISOString() });
          }
        }
        updateBatch(batchId, { status: 'paused', pausedBecause: 'Something went wrong inside NodeBrain, so the batch paused. Resume it to carry on.' });
      } catch { /* gone */ }
    })
    .finally(() => { loops.delete(batchId); writeResults(batchId); batchStats(batchId, since); });
  loops.set(batchId, p);
}

// Anonymous statistics only; never in the way of the batch.
function batchStats(batchId: string, since: string): void {
  try {
    const batch = getBatch(batchId);
    if (batch) spreadsheetEnded(batch.workflowId, batch.status, getBatchRows(batchId), since);
  } catch { /* left out */ }
}

async function loop(batchId: string): Promise<void> {
  for (;;) {
    const batch = getBatch(batchId);
    if (!batch) return;
    if (batch.status === 'pausing') { updateBatch(batchId, { status: 'paused' }); return; }
    if (batch.status === 'stopping') { updateBatch(batchId, { status: 'stopped' }); return; }
    if (batch.status !== 'running') return;
    const next = getBatchRows(batchId).find((r) => r.status === 'pending');
    if (!next) {
      updateBatch(batchId, { status: 'finished', finishedAt: new Date().toISOString() });
      return;
    }
    const pauseBecause = await runRow(batch, next);
    writeResults(batchId);
    if (pauseBecause) {
      const now = getBatch(batchId);
      if (now && ['running', 'pausing'].includes(now.status)) updateBatch(batchId, { status: 'paused', pausedBecause: pauseBecause });
      else if (now?.status === 'stopping') updateBatch(batchId, { status: 'stopped', pausedBecause: pauseBecause });
      return;
    }
  }
}

// Runs one row. Returns why the batch should pause, if it should.
async function runRow(batch: Batch, row: BatchRow): Promise<string | undefined> {
  const at = () => new Date().toISOString();
  const sheet = await loadSheet(batch);
  const sheetRow = sheet.rows.find((r) => r.rowNumber === row.rowNumber);
  const fail = (outcome: BatchRowOutcome, reason: string) =>
    updateBatchRow(row.id, { status: 'failed', outcome, reason, finishedAt: at() });
  if (!sheetRow) {
    updateBatchRow(row.id, { status: 'skipped', outcome: 'not_in_sheet', reason: 'This row is no longer in the sheet.', finishedAt: at() });
    return undefined;
  }
  const facts = fieldFacts(batch.workflowId);
  const inputs: Record<string, RunInputValue> = {};
  const tokens: string[] = [];
  const problems: string[] = [];
  for (const f of facts) {
    const col = batch.mapping[f.field.key];
    const raw = col ? sheetRow.cells[col] ?? '' : '';
    if (!raw.trim()) {
      if (f.field.required) problems.push(`The "${col ?? f.field.label}" cell is empty, and "${f.field.label}" needs a value.`);
      continue;
    }
    const use = useCell(f, raw, batch.folder);
    if ('problem' in use) { problems.push(use.problem); continue; }
    if (use.file) {
      const picked = registerPickedFile(use.file.path);
      if (!picked.ok) { problems.push(`"${use.file.name}": ${picked.error}`); continue; }
      tokens.push(picked.token);
      inputs[f.field.key] = { fileToken: picked.token };
    } else {
      inputs[f.field.key] = use.value;
    }
  }
  if (problems.length) {
    for (const t of tokens) forgetPickedFile(t);
    fail('data', problems.join(' '));
    lastFailure.delete(batch.id); // not at a step: breaks a run of same-step failures
    return undefined;
  }

  // On disk before the run starts: a crash from here on leaves it 'unsure'.
  updateBatchRow(row.id, { status: 'running', outcome: null, reason: null, runId: null, startedAt: at(), finishedAt: null });
  let run: WorkflowRun;
  try {
    run = startRun(batch.workflowId, inputs, 'batch');
  } catch (err) {
    for (const t of tokens) forgetPickedFile(t);
    // It never started: back in the queue, and the batch waits for the person.
    updateBatchRow(row.id, { status: 'pending', startedAt: null });
    const why = err instanceof RunStartError ? err.message : "The workflow couldn't start.";
    return `Row ${row.rowNumber} couldn't start: ${why}`;
  }
  updateBatchRow(row.id, { runId: run.id });
  console.log(`[batch] ${batch.id} row ${row.rowNumber}: run ${run.id} started`);
  const end = await waitForRun(run.id);
  console.log(`[batch] ${batch.id} row ${row.rowNumber}: ${end.status}${end.dataProblem ? ' (data)' : ''}`);
  const reason = end.error;
  switch (end.status) {
    case 'completed':
      updateBatchRow(row.id, { status: 'done', outcome: 'completed', reason: null, finishedAt: at() });
      lastFailure.delete(batch.id);
      return undefined;
    case 'completed_with_fixes':
      updateBatchRow(row.id, { status: 'done', outcome: 'completed_with_fixes', reason: 'Finished after you fixed a step.', finishedAt: at() });
      lastFailure.delete(batch.id);
      return undefined;
    case 'completed_with_skips':
      updateBatchRow(row.id, { status: 'done', outcome: 'completed_with_skips', reason: 'Done, but some steps were left out.', finishedAt: at() });
      lastFailure.delete(batch.id);
      return undefined;
    case 'cancelled': {
      if (unsureIfSent(row, end, "You stopped this row's run.")) {
        noteFailure(batch.id, row, end);
        return `Row ${row.rowNumber}'s run was stopped, so the batch paused.`;
      }
      fail('stopped', reason === 'You stopped the run.' ? "You stopped this row's run." : reason ?? "This row's run was stopped.");
      noteFailure(batch.id, row, end);
      return `Row ${row.rowNumber}'s run was stopped, so the batch paused.`;
    }
    default: {
      // Stopped at or after a step that may have sent the form: the site may
      // have this row already. Unsure, never run again by itself.
      if (unsureIfSent(row, end, reason ?? "This row's run didn't finish.")) {
        const pause = noteFailure(batch.id, row, end);
        if (end.status === 'needs_attention' && !end.dataProblem) {
          return `Row ${row.rowNumber} stopped at a step that needs fixing, after it may have sent the form. Check the site, answer for that row, fix the step, then resume.`;
        }
        return pause;
      }
      if (end.dataProblem) {
        fail('data', reason ?? "The site didn't accept this row's values.");
        return noteFailure(batch.id, row, end);
      }
      if (end.status === 'needs_attention') {
        fail('needs_attention', reason ?? 'This row stopped at a step that needs you.');
        noteFailure(batch.id, row, end);
        return `Row ${row.rowNumber} stopped at a step that needs fixing. Open it to fix the step, then resume.`;
      }
      fail('failed', reason ?? "This row's run didn't finish.");
      return noteFailure(batch.id, row, end);
    }
  }
}

// A run that stopped at or after a step that may have sent the form
// (mayHaveSent.ts): the row becomes unsure with what happened, and waits for
// the person's answer. Returns false when nothing can have been sent.
function unsureIfSent(row: BatchRow, run: WorkflowRun, what: string): boolean {
  const verdict = sentBeforeStop(run);
  if (!verdict.sent) return false;
  const said = /[.!?]$/.test(what.trim()) ? what.trim() : `${what.trim()}.`;
  let why: string;
  if (verdict.step) {
    const fields = new Map(getFieldsByWorkflow(run.workflowId).map((f) => [f.id, f]));
    const n = verdict.steps.findIndex((s) => s.stepKey === verdict.step.stepKey) + 1;
    const did = didPhrase(verdict.step, describeStepTarget(verdict.step, undefined, verdict.steps, fields));
    why = `${said} This happened at or after step ${n}, where it ${did}, which may have sent the form. So the site may already have this row.`;
  } else {
    why = `${said} NodeBrain can't tell how far the run got, so the site may already have this row.`;
  }
  updateBatchRow(row.id, { status: 'unsure', outcome: 'may_have_sent', reason: why, finishedAt: new Date().toISOString() });
  console.log(`[batch] row ${row.rowNumber}: unsure, its run stopped after a step that may have sent the form`);
  return true;
}

// Remembers a failed row; two in a row at the same step pause the batch.
function noteFailure(batchId: string, row: BatchRow, run: WorkflowRun & { dataProblem?: boolean }): string | undefined {
  const stepKey = run.failedStepKey;
  const prev = lastFailure.get(batchId);
  lastFailure.set(batchId, { rowNumber: row.rowNumber, stepKey, error: run.error, data: !!run.dataProblem });
  if (!prev || prev.stepKey !== stepKey) return undefined;
  lastFailure.delete(batchId);
  if (!stepKey) {
    if (prev.error !== run.error) return undefined;
    return `Rows ${prev.rowNumber} and ${row.rowNumber} both stopped the same way before reaching a step: ${run.error ?? "The run didn't start."} The batch paused. Check what happened, then resume.`;
  }
  const steps = getStepsByVersion(run.versionId);
  const step = steps.find((s) => s.stepKey === stepKey);
  const fields = new Map(getFieldsByWorkflow(run.workflowId).map((f) => [f.id, f]));
  const where = step ? ` (step ${steps.indexOf(step) + 1}, where it would ${verbFor(step)} ${describeStepTarget(step, undefined, steps, fields)})` : '';
  // Both for their own values (two misspelt states): the sheet is the likelier cause.
  const cause = prev.data && run.dataProblem
    ? 'Their values may be written in a way the site doesn’t take, or something on the site may have changed'
    : 'Something on the site may have changed';
  return `Rows ${prev.rowNumber} and ${row.rowNumber} both stopped at the same step${where}. ${cause}, so the batch paused. Look at both rows, then resume.`;
}

function waitForRun(runId: string): Promise<WorkflowRun & { dataProblem?: boolean }> {
  return new Promise((resolve) => {
    const check = () => {
      const f = finished.get(runId);
      if (f && released.has(runId)) {
        waiters.delete(runId);
        finished.delete(runId);
        released.delete(runId);
        clearInterval(poll);
        resolve(f);
      }
    };
    waiters.set(runId, check);
    // run:released comes once the window is closed; a run that ended
    // without one (it never got going) is read from the database.
    const poll = setInterval(() => {
      if (!finished.has(runId)) {
        const r = getRunById(runId);
        if (r && ['completed', 'completed_with_skips', 'completed_with_fixes', 'failed', 'cancelled', 'needs_attention'].includes(r.status)
            && !getRepairHold(runId) && r.finishedAt && Date.now() - new Date(r.finishedAt).getTime() > 60_000) {
          finished.set(runId, r);
          released.add(runId);
        }
      }
      check();
    }, 1000);
    check();
  });
}

// ── The results file ────────────────────────────────────────────────────────

const RESULT_WORDS: Record<BatchRowStatus, string> = {
  pending: 'Waiting', running: 'Running', done: 'Done', failed: 'Failed', unsure: 'Unsure', skipped: 'Skipped',
};
const OUTCOME_WORDS: Partial<Record<BatchRowOutcome, string>> = {
  completed_with_skips: 'Done, but some steps were left out',
  completed_with_fixes: 'Done, after you fixed a step',
  went_through: 'Done (you checked)',
  needs_attention: 'Needs attention',
  data: 'Failed: check the row',
  not_picked: 'Not picked',
};

export function resultWord(r: Pick<BatchRow, 'status' | 'outcome'>): string {
  return (r.outcome && OUTCOME_WORDS[r.outcome]) || RESULT_WORDS[r.status];
}

function labelOf(batch: Batch, row: SheetRow | undefined): string | undefined {
  if (!row || !batch.idColumn) return undefined;
  const fields = getFieldsByWorkflow(batch.workflowId);
  if (secretColumns(fields, batch.mapping).has(batch.idColumn)) return undefined;
  return row.cells[batch.idColumn]?.trim() || undefined;
}

function writeResults(batchId: string): void {
  const batch = getBatch(batchId);
  if (!batch || !batch.startedAt) return;
  const sheet = sheets.get(batchId);
  const lines: ResultLine[] = getBatchRows(batchId).map((r) => ({
    rowNumber: r.rowNumber,
    label: labelOf(batch, sheet?.rows.find((s) => s.rowNumber === r.rowNumber)),
    result: resultWord(r),
    reason: r.reason,
    time: r.finishedAt ?? r.startedAt,
  }));
  const file = resultsFilePath(batch.sheetFile, batch.sheetName, new Date(batch.startedAt));
  const fields = getFieldsByWorkflow(batch.workflowId);
  const header = batch.idColumn && !secretColumns(fields, batch.mapping).has(batch.idColumn) ? batch.idColumn : undefined;
  const result = writeResultsFile(file, batch.sheetFile, resultsCsv(header, lines));
  const trouble = resultsTrouble.get(batchId);
  if (result.ok) {
    if (trouble?.timer) clearTimeout(trouble.timer);
    resultsTrouble.delete(batchId);
    return;
  }
  const name = path.basename(file);
  const problem = result.locked
    ? `"${name}" is open in another program, probably Excel, so NodeBrain couldn't update it. The batch keeps going, and NodeBrain will try again. Close the file to let it update. Every row's result is saved in NodeBrain either way.`
    : `NodeBrain couldn't write "${name}" next to your spreadsheet. The batch keeps going, and every row's result is saved in NodeBrain.`;
  if (trouble?.timer) clearTimeout(trouble.timer);
  const timer = setTimeout(() => writeResults(batchId), RESULTS_RETRY_MS);
  timer.unref?.();
  resultsTrouble.set(batchId, { problem, timer });
}

// At startup, after reconcileBatchRows: the results file of a batch that NodeBrain
// closed on still says "Running" for the row it cut off. Rewritten to say Unsure.
export async function rewriteResultsAfterRestart(batchIds: string[]): Promise<void> {
  for (const id of batchIds) {
    const batch = getBatch(id);
    if (!batch?.startedAt) continue;
    try { await loadSheet(batch); } catch { /* moved or open: written without row names */ }
    writeResults(id);
  }
}

// ── What the page sees ──────────────────────────────────────────────────────

export function getLatestBatch(workflowId: string): string | undefined {
  // The newest one, whatever its state: its rows and results stay to look at.
  return getBatchesByWorkflow(workflowId)[0]?.id;
}

export async function batchView(batchId: string): Promise<BatchView | null> {
  const batch = getBatch(batchId);
  if (!batch) return null;
  const facts = fieldFacts(batch.workflowId);
  const fields = facts.map((f) => f.field);
  let sheet: Sheet | undefined;
  let sheetProblem: string | undefined;
  try {
    sheet = await loadSheet(batch);
  } catch (err) {
    sheetProblem = err instanceof SheetError ? err.message : `NodeBrain couldn't read "${batch.sheetName}" just now.`;
  }
  const secret = secretColumns(fields, batch.mapping);
  const columns: BatchColumn[] = (sheet?.columns ?? []).map((name) => ({ name, secret: secret.has(name) }));
  const preview: BatchPreviewRow[] = !sheet ? [] : sheet.rows.slice(0, 3).map((r) => ({
    rowNumber: r.rowNumber,
    cells: facts.filter((f) => batch.mapping[f.field.key]).map((f) => {
      const raw = r.cells[batch.mapping[f.field.key]] ?? '';
      if (!raw.trim()) return { field: f.field.key, shown: '', ...(f.field.required ? { problem: 'Empty' } : {}) };
      const use = useCell(f, raw, batch.folder);
      return { field: f.field.key, shown: use.shown, ...('problem' in use ? { problem: use.problem } : {}) };
    }),
  }));
  const started = batch.status !== 'setup';
  const checked = sheet && !started ? sheet.rows.map((r) => checkRow(batch, facts, r)) : [];
  const fileBoxes = facts.filter((f) => f.field.kind === 'file');
  const fileCheck = checked.length && fileBoxes.length && batch.folder && fileBoxes.every((f) => batch.mapping[f.field.key])
    ? checked.reduce((t, r) => ({ found: t.found + r.files.found, missing: t.missing + r.files.missing, refused: t.refused + r.files.refused }), { found: 0, missing: 0, refused: 0 })
    : undefined;
  const rows = getBatchRows(batchId);
  const counts = { pending: 0, running: 0, done: 0, failed: 0, unsure: 0, skipped: 0 } as Record<BatchRowStatus, number>;
  for (const r of rows) counts[r.status]++;
  const rowViews: BatchRowView[] = rows.map((r) => {
    const view: BatchRowView = {
      id: r.id, rowNumber: r.rowNumber, label: labelOf(batch, sheet?.rows.find((s) => s.rowNumber === r.rowNumber)),
      status: r.status, outcome: r.outcome, reason: r.reason, runId: r.runId, startedAt: r.startedAt, finishedAt: r.finishedAt,
    };
    if (r.status === 'running' && r.runId && getRepairHold(r.runId)) view.waitingForFix = true;
    if (r.status === 'unsure' && r.runId) {
      view.lastStep = lastStepWords(r.runId);
      const pic = rowPicture(r.runId);
      view.picture = !!pic;
      view.pictureNote = pic?.note ?? 'There’s no picture of how far it got. Check the site itself before choosing Run it again.';
    }
    return view;
  });
  return {
    id: batch.id,
    workflowId: batch.workflowId,
    status: batch.status,
    sheetName: batch.sheetName,
    sheetTab: batch.sheetTab,
    sheetTabs: sheet?.tabs,
    folderName: batch.folder ? path.basename(batch.folder) || batch.folder : undefined,
    needsFolder: facts.some((f) => f.field.kind === 'file'),
    columns,
    mapping: batch.mapping,
    idColumn: batch.idColumn,
    rowCount: sheet?.rows.length ?? rows.length,
    preview,
    sheetRows: checked.map(({ files: _files, ...r }) => r),
    fileCheck,
    fileProblems: sheet && !started ? fileProblems(batch, facts, sheet) : [],
    blockers: sheet && !started ? blockers(batch, facts, sheet) : [],
    rows: rowViews,
    counts,
    pausedBecause: batch.pausedBecause,
    resultsFile: batch.startedAt ? resultsFileName(batch.sheetName, new Date(batch.startedAt)) : undefined,
    resultsProblem: resultsTrouble.get(batchId)?.problem,
    sheetProblem,
    startedAt: batch.startedAt,
    waitingElsewhere: waitingElsewhere(batch),
  };
}

// The workflow's other batches with unsure rows nobody has answered yet.
function waitingElsewhere(batch: Batch): BatchView['waitingElsewhere'] {
  const out = getBatchesByWorkflow(batch.workflowId)
    .filter((b) => b.id !== batch.id)
    .map((b) => ({ id: b.id, sheetName: b.sheetName, startedAt: b.startedAt, unsure: getBatchRows(b.id).filter((r) => r.status === 'unsure').length }))
    .filter((b) => b.unsure > 0);
  return out.length ? out : undefined;
}

// "Typed into the "Email" box": the last step the run got through.
function lastStepWords(runId: string): string | undefined {
  const run = getRunById(runId);
  if (!run) return undefined;
  const done = getRunSteps(runId).filter((s) => s.status === 'ok' || s.status === 'repaired');
  const last = done[done.length - 1];
  if (!last) return 'It hadn’t finished any step yet.';
  const steps = getStepsByVersion(run.versionId);
  const step = steps.find((s) => s.stepKey === last.stepKey);
  if (!step) return undefined;
  const fields = new Map(getFieldsByWorkflow(run.workflowId).map((f) => [f.id, f]));
  const n = steps.indexOf(step) + 1;
  return `The last step it finished was step ${n} of ${steps.length}: it ${didPhrase(step, describeStepTarget(step, undefined, steps, fields))}.`;
}

// The best picture of how far a row's run got, and what to say about it.
// First the one taken at the step where the run stopped (a run that ended
// with a failure has it), then the last progress picture (taken every few
// seconds, so it can be several steps behind: NodeBrain closing leaves only
// that one), then the picture of how the run ended. Whichever it is, the
// person is told to check the site itself before running the row again.
export function rowPicture(runId: string): { file: string; note: string } | undefined {
  const dir = path.join(getDataDir(), 'workflow-runs', runId);
  const run = getRunById(runId);
  const check = 'Check the site itself before choosing Run it again.';
  if (run?.failedStepKey) {
    const file = path.join(dir, `${run.failedStepKey}.png`);
    const n = getStepsByVersion(run.versionId).findIndex((s) => s.stepKey === run.failedStepKey) + 1;
    if (fs.existsSync(file)) return { file, note: `This picture is from ${n > 0 ? `step ${n}, ` : ''}where it stopped. ${check}` };
  }
  const progress = path.join(dir, PROGRESS_PICTURE);
  if (fs.existsSync(progress)) {
    let shown: number | undefined;
    try { shown = JSON.parse(fs.readFileSync(path.join(dir, PROGRESS_STEP), 'utf8')).step; } catch { /* no note */ }
    const note = typeof shown === 'number'
      ? `This picture is from step ${shown}, and may be from a few steps before NodeBrain stopped.`
      : 'This picture may be from a few steps before NodeBrain stopped.';
    return { file: progress, note: `${note} ${check}` };
  }
  const final = path.join(dir, 'final.png');
  if (fs.existsSync(final)) return { file: final, note: `This picture is from when the run ended. ${check}` };
  return undefined;
}
