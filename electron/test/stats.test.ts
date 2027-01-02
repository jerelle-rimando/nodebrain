// Anonymous statistics: what can get into the queue, and out of it. Every
// name and value here is made up.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'fs';
import * as path from 'path';
import { STATS_EVENTS, UUID_RE, WINDOWS_VERSIONS } from '../statsSchema';
import { buildLine, rebuildLine, windowsVersion } from '../statsEvents';

const ROOT = path.resolve(__dirname, '../../..');
const MARK = 'zqxmarker';
const ID = '11111111-2222-4333-8444-555555555555';
const now = new Date('2027-01-02T15:04:05.678Z');
const ctx = { installId: ID, appVersion: '0.8.0', osRelease: '10.0.26300', now };
const LISTS: Record<string, Record<string, readonly string[]>> = STATS_EVENTS;

const first = (event: string): Record<string, unknown> =>
  Object.fromEntries(Object.entries(LISTS[event]).map(([field, values]) => [field, values[0]]));

// Everything a line may hold, checked from the outside.
function assertOnLists(line: string): void {
  const e = JSON.parse(line);
  assert.deepEqual(Object.keys(e), ['id', 'installId', 'event', 'day', 'appVersion', 'windows', 'properties']);
  assert.match(e.id, UUID_RE);
  assert.equal(e.installId, ID);
  assert.equal(e.day, '2027-01-02');
  assert.equal(e.appVersion, '0.8.0');
  assert.ok(WINDOWS_VERSIONS.includes(e.windows));
  assert.deepEqual(Object.keys(e.properties), Object.keys(LISTS[e.event]));
  for (const [field, value] of Object.entries(e.properties)) {
    assert.ok(LISTS[e.event][field].includes(value as string), `${e.event}.${field}`);
  }
}

const PLANTED: unknown[] = [
  MARK, `https://${MARK}.test/a?b=${MARK}`, `C:\\Users\\${MARK}\\clients.xlsx`, `yes ${MARK}`, 'YES', '', ' yes',
  5551234567, 1e308, -1, 0, NaN, Infinity, 7, true, false, null, undefined,
  { [MARK]: MARK }, { toString: () => 'yes' }, [MARK], ['yes'], [['yes']], new String('yes'), () => MARK,
];

test('every value on the lists goes through, with a date and no time', () => {
  for (const event of Object.keys(LISTS)) {
    for (const [field, values] of Object.entries(LISTS[event])) {
      for (const v of values) {
        const line = buildLine(event, { ...first(event), [field]: v }, ctx);
        assert.ok(line, `${event}.${field}=${v}`);
        assertOnLists(line);
        assert.ok(!line.includes('15:04'));
        assert.equal(rebuildLine(line, ID, now), line);
      }
    }
  }
});

test('planted content in any field stops the event', () => {
  for (const event of Object.keys(LISTS)) {
    for (const field of Object.keys(LISTS[event])) {
      for (const planted of PLANTED) {
        assert.equal(buildLine(event, { ...first(event), [field]: planted }, ctx), null, `${event}.${field}`);
      }
    }
  }
});

test('planted fields are left out, whatever they are called', () => {
  for (const event of Object.keys(LISTS)) {
    const extra = JSON.parse(`{"${MARK}":"${MARK}","__proto__":{"x":"${MARK}"},"constructor":"${MARK}","url":"${MARK}","nested":{"deep":["${MARK}"]}}`);
    const line = buildLine(event, { ...extra, ...first(event) }, ctx);
    assert.ok(line);
    assertOnLists(line);
    assert.ok(!line.includes(MARK));
  }
  // A value that isn't the event's own doesn't count as given.
  assert.equal(buildLine('app_active', Object.create({ ai_on: 'yes' }), ctx), null);
});

test('planted event names, and the events of 0.7.0 and before, make nothing', () => {
  const old = ['first_launch', 'app_launched', 'onboarding_step', 'onboarding_completed', 'setup_failed', 'first_agent_created',
    'first_agent_run', 'task_started', 'task_completed', 'task_failed', 'task_cancelled', 'approval_resolved', 'usage_snapshot'];
  for (const name of [...PLANTED, ...old, '__proto__', 'constructor', 'toString', `app_active ${MARK}`]) {
    for (const input of [{}, first('app_active'), { errorType: MARK, reasonCode: MARK, value: MARK }]) {
      assert.equal(buildLine(name, input, ctx), null);
    }
  }
  for (const input of PLANTED) assert.equal(buildLine('app_active', input, ctx), null);
});

test('a queue line that was edited, or is from before, is never sent', () => {
  const good = JSON.parse(buildLine('run_finished', first('run_finished'), ctx)!);
  const bad: unknown[] = [
    { ...good, [MARK]: MARK }, { ...good, event: MARK }, { ...good, id: MARK }, { ...good, day: `2027-01-02 ${MARK}` },
    { ...good, day: '2026-02-31' }, { ...good, day: '2026-01-02' }, { ...good, day: '2027-02-02' }, { ...good, appVersion: `0.8.0 ${MARK}` },
    { ...good, windows: MARK }, { ...good, properties: { ...good.properties, reason: MARK } }, { ...good, properties: MARK }, { ...good, properties: null },
    { ...good, installId: '99999999-2222-4333-8444-555555555555' },
    { installId: ID, event: 'task_failed', ts: now.toISOString(), appVersion: '0.7.0', platform: 'win32', osRelease: '10.0.1', properties: { errorType: MARK } },
    [good], MARK, 42, null,
  ];
  for (const line of bad) assert.equal(rebuildLine(JSON.stringify(line), ID, now), null, JSON.stringify(line));
  assert.equal(rebuildLine(`{${MARK}`, ID, now), null);
  // An extra property is left out of the rebuilt line.
  const rebuilt = rebuildLine(JSON.stringify({ ...good, properties: { ...good.properties, [MARK]: MARK } }), ID, now);
  assert.ok(rebuilt && !rebuilt.includes(MARK));
});

test('Windows 10, 11 or other', () => {
  for (const [release, expected] of [['10.0.19045', '10'], ['10.0.21999', '10'], ['10.0.22000', '11'], ['10.0.26300', '11'], ['6.1.7601', 'other'], [MARK, 'other'], ['', 'other']]) {
    assert.equal(windowsVersion(release), expected);
  }
});

test('the app and the Worker have the same lists', () => {
  const read = (f: string) => fs.readFileSync(path.join(ROOT, f), 'utf8').replace(/\r\n/g, '\n');
  assert.equal(read('electron/statsSchema.ts'), read('telemetry-worker/src/statsSchema.ts'));
});

test('PRIVACY.md lists exactly the same events, fields and values', () => {
  const text = fs.readFileSync(path.join(ROOT, 'PRIVACY.md'), 'utf8');
  const listed = [...text.matchAll(/^\| `(\w+)` \| `(\w+)` \| (.+) \|\r?$/gm)]
    .map(([, event, field, values]) => [event, field, ...[...values.matchAll(/`([^`]+)`/g)].map((m) => m[1])]);
  const real = Object.entries(LISTS).flatMap(([event, fields]) => Object.entries(fields).map(([field, values]) => [event, field, ...values]));
  assert.deepEqual(listed, real);
});
