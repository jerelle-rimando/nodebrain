import { v4 as uuidv4 } from 'uuid';
import { dbAll, dbGet, dbRun, dbTransaction } from './database';
import type { BatchMapping, BatchRowOutcome, BatchRowStatus, BatchStatus } from '../../shared-types';

// Spreadsheet batches and their rows (tables in workflowSchema.ts). Every
// write here goes to disk before the call returns (dbRun persists), which
// the runner relies on: a row is 'running' on disk before its run starts.

const BATCH_STATUSES: readonly BatchStatus[] = ['setup', 'running', 'pausing', 'paused', 'stopping', 'stopped', 'finished'];
const ROW_STATUSES: readonly BatchRowStatus[] = ['pending', 'running', 'done', 'failed', 'unsure', 'skipped'];
const OUTCOMES: readonly BatchRowOutcome[] = [
  'completed', 'completed_with_fixes', 'completed_with_skips', 'went_through',
  'data', 'needs_attention', 'failed', 'stopped', 'by_person', 'changed', 'not_in_sheet', 'not_picked', 'may_have_sent',
];

function assertOneOf<T extends string>(value: unknown, allowed: readonly T[], what: string): asserts value is T {
  if (!allowed.includes(value as T)) throw new Error(`Invalid ${what}: ${String(value)}`);
}

const now = () => new Date().toISOString();

export interface Batch {
  id: string;
  workflowId: string;
  sheetFile: string; // full path: never sent to the page
  sheetName: string;
  sheetHash: string;
  sheetTab?: string;
  folder?: string; // full path: never sent to the page
  mapping: BatchMapping;
  idColumn?: string;
  status: BatchStatus;
  pausedBecause?: string;
  createdAt: string;
  startedAt?: string;
  finishedAt?: string;
}

export interface BatchRow {
  id: string;
  batchId: string;
  rowNumber: number;
  rowHash: string;
  status: BatchRowStatus;
  outcome?: BatchRowOutcome;
  runId?: string;
  reason?: string;
  startedAt?: string;
  finishedAt?: string;
  superseded: boolean;
}

interface BatchDbRow {
  id: string; workflow_id: string; sheet_file: string; sheet_name: string; sheet_hash: string; sheet_tab: string | null;
  folder: string | null; mapping: string; id_column: string | null; status: string; paused_because: string | null;
  created_at: string; started_at: string | null; finished_at: string | null;
}

interface RowDbRow {
  id: string; batch_id: string; row_number: number; row_hash: string; status: string; outcome: string | null;
  run_id: string | null; reason: string | null; started_at: string | null; finished_at: string | null; superseded: number;
}

function toBatch(r: BatchDbRow): Batch {
  let mapping: BatchMapping = {};
  try {
    const m = JSON.parse(r.mapping) as unknown;
    if (m && typeof m === 'object') mapping = Object.fromEntries(Object.entries(m).filter(([, v]) => typeof v === 'string')) as BatchMapping;
  } catch { /* an unreadable mapping is an empty one */ }
  return {
    id: r.id, workflowId: r.workflow_id, sheetFile: r.sheet_file, sheetName: r.sheet_name, sheetHash: r.sheet_hash,
    sheetTab: r.sheet_tab ?? undefined, folder: r.folder ?? undefined, mapping, idColumn: r.id_column ?? undefined,
    status: r.status as BatchStatus, pausedBecause: r.paused_because ?? undefined, createdAt: r.created_at,
    startedAt: r.started_at ?? undefined, finishedAt: r.finished_at ?? undefined,
  };
}

function toRow(r: RowDbRow): BatchRow {
  return {
    id: r.id, batchId: r.batch_id, rowNumber: r.row_number, rowHash: r.row_hash, status: r.status as BatchRowStatus,
    outcome: (r.outcome ?? undefined) as BatchRowOutcome | undefined, runId: r.run_id ?? undefined, reason: r.reason ?? undefined,
    startedAt: r.started_at ?? undefined, finishedAt: r.finished_at ?? undefined, superseded: r.superseded === 1,
  };
}

// ── Batches ─────────────────────────────────────────────────────────────────

export function createBatch(input: { workflowId: string; sheetFile: string; sheetName: string; sheetHash: string; sheetTab?: string }): Batch {
  const id = uuidv4();
  dbRun(
    `INSERT INTO workflow_batches (id, workflow_id, sheet_file, sheet_name, sheet_hash, sheet_tab, folder, mapping, id_column, status, paused_because, created_at, started_at, finished_at)
     VALUES (?, ?, ?, ?, ?, ?, NULL, '{}', NULL, 'setup', NULL, ?, NULL, NULL)`,
    [id, input.workflowId, input.sheetFile, input.sheetName, input.sheetHash, input.sheetTab ?? null, now()],
  );
  return getBatch(id)!;
}

export function getBatch(id: string): Batch | null {
  const r = dbGet<BatchDbRow>('SELECT * FROM workflow_batches WHERE id = ?', [id]);
  return r ? toBatch(r) : null;
}

export function getBatchesByWorkflow(workflowId: string): Batch[] {
  return dbAll<BatchDbRow>('SELECT * FROM workflow_batches WHERE workflow_id = ? ORDER BY created_at DESC', [workflowId]).map(toBatch);
}

export function getAllBatches(): Batch[] {
  return dbAll<BatchDbRow>('SELECT * FROM workflow_batches ORDER BY created_at DESC').map(toBatch);
}

export function updateBatch(id: string, changes: Partial<Pick<Batch,
  'sheetFile' | 'sheetName' | 'sheetHash' | 'sheetTab' | 'folder' | 'mapping' | 'idColumn' | 'status' | 'pausedBecause' | 'startedAt' | 'finishedAt'>>): void {
  const sets: string[] = [];
  const params: (string | null)[] = [];
  const set = (col: string, v: string | null) => { sets.push(`${col} = ?`); params.push(v); };
  const has = (k: keyof typeof changes) => Object.prototype.hasOwnProperty.call(changes, k);
  if (has('status')) { assertOneOf(changes.status, BATCH_STATUSES, 'batch status'); set('status', changes.status!); }
  if (has('sheetFile')) set('sheet_file', changes.sheetFile!);
  if (has('sheetName')) set('sheet_name', changes.sheetName!);
  if (has('sheetHash')) set('sheet_hash', changes.sheetHash!);
  if (has('sheetTab')) set('sheet_tab', changes.sheetTab ?? null);
  if (has('folder')) set('folder', changes.folder ?? null);
  if (has('mapping')) set('mapping', JSON.stringify(changes.mapping ?? {}));
  if (has('idColumn')) set('id_column', changes.idColumn ?? null);
  if (has('pausedBecause')) set('paused_because', changes.pausedBecause ?? null);
  if (has('startedAt')) set('started_at', changes.startedAt ?? null);
  if (has('finishedAt')) set('finished_at', changes.finishedAt ?? null);
  if (!sets.length) return;
  dbRun(`UPDATE workflow_batches SET ${sets.join(', ')} WHERE id = ?`, [...params, id]);
}

export function deleteBatch(id: string): void {
  dbTransaction(() => {
    dbRun('DELETE FROM workflow_batch_rows WHERE batch_id = ?', [id]);
    dbRun('DELETE FROM workflow_batches WHERE id = ?', [id]);
  });
}

// ── Rows ────────────────────────────────────────────────────────────────────

export function getBatchRows(batchId: string, includeSuperseded = false): BatchRow[] {
  return dbAll<RowDbRow>(
    `SELECT * FROM workflow_batch_rows WHERE batch_id = ?${includeSuperseded ? '' : ' AND superseded = 0'} ORDER BY row_number ASC`,
    [batchId],
  ).map(toRow);
}

export function getBatchRow(id: string): BatchRow | null {
  const r = dbGet<RowDbRow>('SELECT * FROM workflow_batch_rows WHERE id = ?', [id]);
  return r ? toRow(r) : null;
}

export function getBatchRowByRun(runId: string): BatchRow | null {
  const r = dbGet<RowDbRow>('SELECT * FROM workflow_batch_rows WHERE run_id = ?', [runId]);
  return r ? toRow(r) : null;
}

export interface NewBatchRow {
  rowNumber: number;
  rowHash: string;
  status?: BatchRowStatus;
  outcome?: BatchRowOutcome;
  runId?: string;
  reason?: string;
  startedAt?: string;
  finishedAt?: string;
}

// Replaces the batch's current rows (superseded ones stay) in one write.
// `supersede`: ids of current rows to keep as history instead of deleting.
export function replaceBatchRows(batchId: string, rows: NewBatchRow[], supersede: string[] = []): void {
  dbTransaction(() => {
    for (const id of supersede) dbRun('UPDATE workflow_batch_rows SET superseded = 1 WHERE id = ? AND batch_id = ?', [id, batchId]);
    dbRun('DELETE FROM workflow_batch_rows WHERE batch_id = ? AND superseded = 0', [batchId]);
    for (const r of rows) {
      const status = r.status ?? 'pending';
      assertOneOf(status, ROW_STATUSES, 'batch row status');
      if (r.outcome !== undefined) assertOneOf(r.outcome, OUTCOMES, 'batch row outcome');
      dbRun(
        `INSERT INTO workflow_batch_rows (id, batch_id, row_number, row_hash, status, outcome, run_id, reason, started_at, finished_at, superseded)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)`,
        [uuidv4(), batchId, r.rowNumber, r.rowHash, status, r.outcome ?? null, r.runId ?? null, r.reason ?? null,
         r.startedAt ?? null, r.finishedAt ?? null],
      );
    }
  });
}

export function updateBatchRow(id: string, changes: {
  status?: BatchRowStatus; outcome?: BatchRowOutcome | null; runId?: string | null; reason?: string | null;
  startedAt?: string | null; finishedAt?: string | null;
}): void {
  const sets: string[] = [];
  const params: (string | null)[] = [];
  const has = (k: keyof typeof changes) => Object.prototype.hasOwnProperty.call(changes, k);
  if (has('status')) { assertOneOf(changes.status, ROW_STATUSES, 'batch row status'); sets.push('status = ?'); params.push(changes.status!); }
  if (has('outcome')) {
    if (changes.outcome !== null) assertOneOf(changes.outcome, OUTCOMES, 'batch row outcome');
    sets.push('outcome = ?'); params.push(changes.outcome ?? null);
  }
  if (has('runId')) { sets.push('run_id = ?'); params.push(changes.runId ?? null); }
  if (has('reason')) { sets.push('reason = ?'); params.push(changes.reason ?? null); }
  if (has('startedAt')) { sets.push('started_at = ?'); params.push(changes.startedAt ?? null); }
  if (has('finishedAt')) { sets.push('finished_at = ?'); params.push(changes.finishedAt ?? null); }
  if (!sets.length) return;
  dbRun(`UPDATE workflow_batch_rows SET ${sets.join(', ')} WHERE id = ?`, [...params, id]);
}

// ── Startup ─────────────────────────────────────────────────────────────────

// Run at startup, before reconcileOrphanedRuns. A row still 'running' was
// cut off by NodeBrain closing: whether the site got it isn't known, so it
// becomes 'unsure', which nothing ever runs again by itself; the person
// says what happened. A batch that was going is paused. Returns how many
// rows became unsure.
// The batches the last reconcileBatchRows paused, for their results files.
let lastReconciled: string[] = [];
export const batchesPausedAtStartup = (): string[] => lastReconciled;

export function reconcileBatchRows(): number {
  const stale = dbAll<{ id: string }>("SELECT id FROM workflow_batch_rows WHERE status = 'running' AND superseded = 0");
  lastReconciled = dbAll<{ id: string }>("SELECT id FROM workflow_batches WHERE status IN ('running', 'pausing', 'stopping')").map((b) => b.id);
  dbTransaction(() => {
    dbRun(
      "UPDATE workflow_batch_rows SET status = 'unsure', outcome = NULL, reason = ?, finished_at = ? WHERE status = 'running'",
      ['NodeBrain closed while this row was running, so it isn’t known whether the site got it.', now()],
    );
    dbRun(
      "UPDATE workflow_batches SET status = 'paused', paused_because = ? WHERE status IN ('running', 'pausing', 'stopping')",
      ['NodeBrain closed while this batch was running.'],
    );
  });
  return stale.length;
}
