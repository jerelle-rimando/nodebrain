// Anonymous statistics about workflows: counts and categories only. Every
// value is a constant from electron/statsSchema.ts. Counts become ranges
// here, so no exact number leaves this file, and the functions take what
// happened, never a message, a name, an address or anything typed.
//
// Electron main decides whether anything is kept (only with consent) and
// checks every event against the same lists again. Nothing here throws or
// waits: a run must never be affected by its statistics.
import {
  COUNT_BUCKETS, ROW_BUCKETS, STEP_BUCKETS,
  type FailureReason, type StatsEventName, type StatsProperties,
} from '../../../electron/statsSchema';
import type { WorkflowRun, WorkflowRunStatus, WorkflowStep } from '../../shared-types';
import type { BatchRow } from '../db/batchRepository';
import { getStepsByVersion, getWorkflowById } from '../db/workflowRepository';

export type { FailureReason };

// To Electron main, over the private channel it opened when it started this
// process. Nothing else can send on it: there is no address to reach. A
// backend started any other way has no channel, and sends nothing.
function send<E extends StatsEventName>(event: E, properties: StatsProperties<E>): void {
  process.send?.({ type: 'nodebrain:stats', event, properties }, undefined, undefined, () => { /* main went away */ });
}

function quietly(work: () => void): void {
  try {
    work();
  } catch {
    console.warn('[stats] an event was left out');
  }
}

export function stepBucket(n: number): (typeof STEP_BUCKETS)[number] {
  return n <= 5 ? '1-5' : n <= 10 ? '6-10' : n <= 20 ? '11-20' : n <= 50 ? '21-50' : '51+';
}

export function rowBucket(n: number): (typeof ROW_BUCKETS)[number] {
  return n <= 1 ? '1' : n <= 10 ? '2-10' : n <= 50 ? '11-50' : n <= 200 ? '51-200' : n <= 1000 ? '201-1000' : '1001+';
}

export function countBucket(n: number): (typeof COUNT_BUCKETS)[number] {
  return n <= 0 ? '0' : rowBucket(n);
}

const yesNo = (b: boolean) => (b ? 'yes' : 'no');

function kindsOfStep(steps: WorkflowStep[]) {
  return {
    uploads: yesNo(steps.some((s) => s.action === 'upload')),
    optional_steps: yesNo(steps.some((s) => !!s.optional)),
    date_steps: yesNo(steps.some((s) => !!s.args.date)),
  } as const;
}

export function workflowRecorded(versionId: string | undefined): void {
  quietly(() => {
    if (!versionId) return;
    const steps = getStepsByVersion(versionId);
    send('workflow_recorded', { steps: stepBucket(steps.length), ...kindsOfStep(steps) });
  });
}

export function featureUsed(feature: StatsProperties<'feature_used'>['feature']): void {
  quietly(() => send('feature_used', { feature }));
}

// ── Runs ────────────────────────────────────────────────────────────────────

// A spreadsheet's rows aren't sent one by one. Why each one stopped is kept
// here, by run, until the spreadsheet's summary is made.
const rowReasons = new Map<string, FailureReason>();

const kindOf = (run: WorkflowRun) => (run.trigger === 'manual' ? 'manual' : 'other');

const RESULTS: Partial<Record<WorkflowRunStatus, StatsProperties<'run_finished'>['result']>> = {
  completed: 'finished',
  completed_with_skips: 'finished_with_skips',
  completed_with_fixes: 'finished_with_fixes',
  failed: 'failed',
  needs_attention: 'failed',
  cancelled: 'stopped',
};

export function runStarted(run: WorkflowRun): void {
  quietly(() => {
    if (run.trigger !== 'batch') send('run_started', { kind: kindOf(run) });
  });
}

export function runEnded(run: WorkflowRun, status: WorkflowRunStatus, reason: FailureReason, steps: WorkflowStep[]): void {
  quietly(() => {
    if (run.trigger === 'batch') {
      if (reason !== 'none') rowReasons.set(run.id, reason);
      return;
    }
    const result = RESULTS[status];
    if (result) send('run_finished', { kind: kindOf(run), result, reason, ...kindsOfStep(steps) });
  });
}

// ── Spreadsheets ────────────────────────────────────────────────────────────

export function spreadsheetStarted(rows: number): void {
  quietly(() => send('spreadsheet_started', { rows: rowBucket(rows) }));
}

// When a spreadsheet finishes, pauses or stops. Counts only the rows that
// ran since it was last started or resumed, so a spreadsheet paused halfway
// isn't counted twice.
export function spreadsheetEnded(workflowId: string, status: string, rows: BatchRow[], since: string): void {
  quietly(() => {
    if (status !== 'finished' && status !== 'paused' && status !== 'stopped') return;
    const ran = rows.filter((r) => !!r.finishedAt && r.finishedAt >= since && r.outcome !== 'went_through');
    const versionId = getWorkflowById(workflowId)?.currentVersionId;
    const count = (s: BatchRow['status']) => countBucket(ran.filter((r) => r.status === s).length);
    send('spreadsheet_ended', {
      result: status, done: count('done'), failed: count('failed'), unsure: count('unsure'),
      ...kindsOfStep(versionId ? getStepsByVersion(versionId) : []),
    });
    // A row that never got as far as a run has no reason of its own: 'none'.
    const byReason = new Map<FailureReason, number>();
    for (const r of ran) {
      if (r.status !== 'failed' && r.status !== 'unsure') continue;
      const reason = (r.runId && rowReasons.get(r.runId)) || 'none';
      if (r.runId) rowReasons.delete(r.runId);
      byReason.set(reason, (byReason.get(reason) ?? 0) + 1);
    }
    for (const [reason, n] of byReason) send('spreadsheet_failures', { reason, rows: rowBucket(n) });
  });
}
