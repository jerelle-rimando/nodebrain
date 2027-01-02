// Every event and value anonymous statistics can hold. Nothing else can be
// sent or stored: no field takes free text or an exact number.
//
// This file exists twice, in electron/ and in telemetry-worker/src/, and the
// two must be identical (electron/test/stats.test.ts checks it, and that
// PRIVACY.md lists the same). Change both, and deploy the Worker before
// releasing an app that sends something new.

const YES_NO = ['yes', 'no'] as const;

export const STEP_BUCKETS = ['1-5', '6-10', '11-20', '21-50', '51+'] as const;
export const ROW_BUCKETS = ['1', '2-10', '11-50', '51-200', '201-1000', '1001+'] as const;
export const COUNT_BUCKETS = ['0', ...ROW_BUCKETS] as const;

// Why a run didn't finish. Set where the failure happens, never worked out
// from a message.
export const FAILURE_REASONS = [
  'browser_not_found', 'browser_did_not_open', 'site_unreachable', 'window_missing',
  'element_not_found', 'element_ambiguous', 'action_failed', 'choice_not_found',
  'value_not_kept', 'date_unreadable', 'file_problem', 'unexpected_file_dialog',
  'site_showed_error', 'saved_value_unavailable', 'needs_person', 'window_closed',
  'stopped_by_person', 'no_steps', 'internal_error', 'none',
] as const;

const RUN_KINDS = ['manual', 'other'] as const;
const KINDS_OF_STEP = { uploads: YES_NO, optional_steps: YES_NO, date_steps: YES_NO } as const;

export const STATS_EVENTS = {
  app_active: { ai_on: YES_NO },
  workflow_recorded: { steps: STEP_BUCKETS, ...KINDS_OF_STEP },
  run_started: { kind: RUN_KINDS },
  run_finished: {
    kind: RUN_KINDS,
    result: ['finished', 'finished_with_skips', 'finished_with_fixes', 'failed', 'stopped'],
    reason: FAILURE_REASONS,
    ...KINDS_OF_STEP,
  },
  spreadsheet_started: { rows: ROW_BUCKETS },
  spreadsheet_ended: {
    result: ['finished', 'paused', 'stopped'],
    done: COUNT_BUCKETS, failed: COUNT_BUCKETS, unsure: COUNT_BUCKETS,
    ...KINDS_OF_STEP,
  },
  spreadsheet_failures: { reason: FAILURE_REASONS, rows: ROW_BUCKETS },
  feature_used: { feature: ['repair_by_pointing', 'repair_mark_optional', 'watch_run'] },
} as const satisfies Record<string, Record<string, readonly string[]>>;

export type StatsEventName = keyof typeof STATS_EVENTS;
export type FailureReason = (typeof FAILURE_REASONS)[number];
// What an event must be given: the compiler takes only values on its lists.
export type StatsProperties<E extends StatsEventName> = {
  [F in keyof (typeof STATS_EVENTS)[E]]: (typeof STATS_EVENTS)[E][F] extends readonly (infer V)[] ? V : never;
};

// Sent with every event, next to its own fields.
export const WINDOWS_VERSIONS = ['10', '11', 'other'] as const;
export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
export const APP_VERSION_RE = /^\d{1,3}\.\d{1,3}\.\d{1,3}$/;
export const ENVELOPE_KEYS = ['id', 'installId', 'event', 'day', 'appVersion', 'windows', 'properties'] as const;

// The properties rebuilt from the lists above: each value is the list's own
// constant, never the one passed in. Null when the event isn't one of ours,
// or a field is missing or isn't on its list. Fields we don't know are left
// out.
export function buildProperties(event: unknown, input: unknown): { event: StatsEventName; properties: Record<string, string> } | null {
  const name = (Object.keys(STATS_EVENTS) as StatsEventName[]).find((n) => n === event);
  if (!name || typeof input !== 'object' || input === null) return null;
  const fields: Record<string, readonly string[]> = STATS_EVENTS[name];
  const properties: Record<string, string> = {};
  for (const field of Object.keys(fields)) {
    if (!Object.prototype.hasOwnProperty.call(input, field)) return null;
    const given = (input as Record<string, unknown>)[field];
    const constant = fields[field].find((v) => v === given);
    if (constant === undefined) return null;
    properties[field] = constant;
  }
  return { event: name, properties };
}
