// Anonymous statistics: makes the events, and checks each queued one again
// before it is sent. Both build a new event out of the constants in
// statsSchema.ts; what came in is only ever compared with them.
import * as crypto from 'crypto';
import { APP_VERSION_RE, buildProperties, DAY_RE, ENVELOPE_KEYS, UUID_RE, WINDOWS_VERSIONS } from './statsSchema';

const MAX_AGE_MS = 90 * 24 * 60 * 60 * 1000; // the Worker refuses older ones
const MAX_AHEAD_MS = 2 * 24 * 60 * 60 * 1000;

// Windows 11 still calls itself 10.0; its builds start at 22000.
export function windowsVersion(osRelease: string): (typeof WINDOWS_VERSIONS)[number] {
  const build = /^10\.0\.(\d+)/.exec(osRelease);
  if (!build) return 'other';
  return Number(build[1]) >= 22000 ? '11' : '10';
}

export const dayOf = (at: Date): string => at.toISOString().slice(0, 10);

export interface StatsContext { installId: string; appVersion: string; osRelease: string; now: Date }

// One queue line, or null when the event or any of its values isn't on the
// lists.
export function buildLine(event: unknown, input: unknown, ctx: StatsContext): string | null {
  const built = buildProperties(event, input);
  if (!built || !UUID_RE.test(ctx.installId) || !APP_VERSION_RE.test(ctx.appVersion)) return null;
  return JSON.stringify({
    id: crypto.randomUUID(),
    installId: ctx.installId,
    event: built.event,
    day: dayOf(ctx.now),
    appVersion: ctx.appVersion,
    windows: windowsVersion(ctx.osRelease),
    properties: built.properties,
  });
}

// A line from the queue file, made again from the lists. Null (not sent, and
// removed from the file) for anything else: an older version's events, a line
// someone edited, another install ID, a date out of range.
export function rebuildLine(line: string, installId: string, now: Date): string | null {
  let e: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(line);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null;
    e = parsed as Record<string, unknown>;
  } catch {
    return null;
  }
  if (Object.keys(e).some((k) => !(ENVELOPE_KEYS as readonly string[]).includes(k))) return null;
  if (typeof e.id !== 'string' || !UUID_RE.test(e.id) || e.installId !== installId || !UUID_RE.test(installId)) return null;
  if (typeof e.day !== 'string' || !DAY_RE.test(e.day)) return null;
  const at = Date.parse(`${e.day}T00:00:00.000Z`);
  if (!Number.isFinite(at) || dayOf(new Date(at)) !== e.day || at < now.getTime() - MAX_AGE_MS || at > now.getTime() + MAX_AHEAD_MS) return null;
  if (typeof e.appVersion !== 'string' || !APP_VERSION_RE.test(e.appVersion)) return null;
  const windows = WINDOWS_VERSIONS.find((v) => v === e.windows);
  const built = buildProperties(e.event, e.properties);
  if (!windows || !built) return null;
  return JSON.stringify({
    id: e.id, installId, event: built.event, day: e.day, appVersion: e.appVersion, windows, properties: built.properties,
  });
}
