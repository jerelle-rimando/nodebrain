// The Worker run locally (wrangler's own test server) on an empty database
// made for the test. Nothing here reaches Cloudflare.
//   npm test
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createTestHarness } from 'wrangler';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const KEY = 'made-up-test-key';
const MARK = 'zqxmarker';
const DAY = 24 * 60 * 60 * 1000;
const dayAgo = (n) => new Date(Date.now() - n * DAY).toISOString().slice(0, 10);

let server, db, schema, out;

before(async () => {
  out = fs.mkdtempSync(path.join(os.tmpdir(), 'nb-worker-'));
  execFileSync(process.execPath, [path.join(ROOT, 'node_modules/esbuild/bin/esbuild'), path.join(ROOT, 'src/statsSchema.ts'),
    '--format=esm', `--outfile=${path.join(out, 'statsSchema.mjs')}`], { stdio: 'pipe' });
  schema = await import('file://' + path.join(out, 'statsSchema.mjs').replaceAll('\\', '/'));
  server = createTestHarness({ workers: [{ configPath: path.join(ROOT, 'wrangler.jsonc'), secrets: { TELEMETRY_SECRETS: KEY } }] });
  await server.listen();
  await server.getWorker().applyD1Migrations('DB');
  db = (await server.getWorker().getEnv()).DB;
});

after(async () => {
  await server?.close();
  fs.rmSync(out, { recursive: true, force: true });
});

const first = (event) => Object.fromEntries(Object.entries(schema.STATS_EVENTS[event]).map(([k, v]) => [k, v[0]]));
const event = (name, over = {}) => ({
  id: randomUUID(), installId: '11111111-2222-4333-8444-555555555555', event: name, day: dayAgo(0),
  appVersion: '0.8.0', windows: '11', properties: first(name), ...over,
});
const oldEvent = (over = {}) => ({
  installId: '11111111-2222-4333-8444-555555555555', event: 'app_launched', ts: new Date().toISOString(),
  appVersion: '0.7.0', platform: 'win32', osRelease: '10.0.26200', properties: { daysSinceInstall: 3 }, ...over,
});
async function send(events, key = KEY) {
  const res = await server.fetch('/events', {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'x-nodebrain-telemetry-key': key }, body: JSON.stringify(events),
  });
  return { status: res.status, text: await res.text() };
}
const rows = async () => (await db.prepare('SELECT * FROM events').all()).results;
const clear = () => db.prepare('DELETE FROM events').run();

test('every value on the lists is accepted, and only the date received is stored', async () => {
  await clear();
  const all = [];
  for (const [name, fields] of Object.entries(schema.STATS_EVENTS)) {
    for (const [field, values] of Object.entries(fields)) {
      for (const v of values) all.push(event(name, { properties: { ...first(name), [field]: v } }));
    }
  }
  for (let i = 0; i < all.length; i += 100) {
    const batch = all.slice(i, i + 100);
    assert.deepEqual(JSON.parse((await send(batch)).text), { accepted: batch.length, inserted: batch.length });
  }
  assert.equal((await rows()).length, all.length);
  for (const r of await rows()) {
    assert.match(r.received_at, /^\d{4}-\d{2}-\d{2}$/);
    assert.match(r.ts, /^\d{4}-\d{2}-\d{2}$/);
  }
  // The same batch again (a lost reply) adds nothing.
  const again = all.slice(0, 100);
  assert.deepEqual(JSON.parse((await send(again)).text), { accepted: again.length, inserted: 0 });
});

test('content in any field, key or event name is turned away, and never echoed or logged', async () => {
  await clear();
  const bad = [];
  for (const [name, fields] of Object.entries(schema.STATS_EVENTS)) {
    for (const field of Object.keys(fields)) {
      for (const v of [MARK, `https://${MARK}.test/`, 987654321987, { a: MARK }, [MARK], null, true]) {
        bad.push(event(name, { properties: { ...first(name), [field]: v } }));
      }
    }
    bad.push(event(name, { properties: { ...first(name), [MARK]: MARK } }), event(name, { [MARK]: MARK }), event(name, { properties: {} }));
  }
  for (const over of [
    { id: MARK }, { installId: MARK }, { day: MARK }, { day: '2026-02-31' }, { day: new Date().toISOString() },
    { appVersion: `0.8.0-${MARK}` }, { windows: MARK }, { windows: '10.0.26200' }, { event: MARK }, { event: `${MARK} x` },
    { event: '__proto__' }, { event: 'constructor' }, { properties: MARK }, { properties: [MARK] },
  ]) bad.push(event('app_active', over));
  for (let i = 0; i < bad.length; i += 100) {
    const batch = bad.slice(i, i + 100);
    const res = await send(batch);
    assert.equal(res.status, 200);
    const reply = JSON.parse(res.text);
    assert.equal(reply.rejectedCount, batch.length);
    for (const { reason } of reply.rejected) {
      assert.ok(['unexpected fields', 'id', 'installId', 'day', 'day out of range', 'appVersion', 'windows', 'properties', 'unknown event', 'event'].includes(reason), reason);
    }
    assert.ok(!res.text.includes(MARK), 'reply echoes nothing');
  }
  assert.equal((await rows()).length, 0);
  assert.ok(!JSON.stringify(server.getLogs()).includes(MARK), 'log holds nothing');
});

test('0.7.0 events are still accepted', async () => {
  await clear();
  const res = await send([oldEvent(), oldEvent({ event: 'not_an_event' }), oldEvent({ properties: { [MARK + ' x']: 1 } })]);
  assert.equal(JSON.parse(res.text).inserted, 1);
  assert.ok(!res.text.includes(MARK));
  const [r] = await rows();
  assert.equal(r.event, 'app_launched');
  assert.match(r.received_at, /^\d{4}-\d{2}-\d{2}$/);
});

test('the daily cleanup deletes only what is older than 12 months', async () => {
  await clear();
  const insert = (day) => db.prepare(
    `INSERT INTO events (day, event, install_id, ts, dedup, received_at, app_version, platform, os_release, properties)
     VALUES (?, 'app_active', 'x', ?, ?, ?, '0.8.0', 'win32', '11', '{}')`).bind(day, day, day, day).run();
  for (const n of [0, 300, 360, 370, 800]) await insert(dayAgo(n));
  await server.getWorker().scheduled({ cron: '17 3 * * *' });
  assert.deepEqual((await rows()).map((r) => r.day).sort(), [360, 300, 0].map(dayAgo));
});

test('no key, no entry', async () => {
  await clear();
  assert.equal((await send([event('app_active')], 'wrong')).status, 401);
  assert.equal((await rows()).length, 0);
});

test('request logs, which would hold IP addresses, are off', () => {
  const config = fs.readFileSync(path.join(ROOT, 'wrangler.jsonc'), 'utf8');
  assert.match(config, /"invocation_logs": false/);
  assert.doesNotMatch(config, /"traces"/);
});

test('the saved queries give the right answers', async () => {
  await clear();
  const A = '11111111-2222-4333-8444-555555555555';
  const B = '66666666-2222-4333-8444-555555555555';
  const from = (installId, name, day, properties = {}) => event(name, { installId, day, properties: { ...first(name), ...properties } });
  await send([from(A, 'app_active', dayAgo(14)), from(A, 'app_active', dayAgo(0)),
    from(A, 'run_finished', dayAgo(0)),
    from(A, 'run_finished', dayAgo(0), { result: 'failed', reason: 'element_not_found' }),
    from(A, 'run_finished', dayAgo(0), { result: 'stopped', reason: 'stopped_by_person' }),
    from(A, 'spreadsheet_ended', dayAgo(0), { result: 'paused', failed: '2-10' }),
    from(A, 'spreadsheet_started', dayAgo(0), { rows: '11-50' }),
    from(A, 'spreadsheet_failures', dayAgo(0), { reason: 'element_not_found' }),
    from(A, 'feature_used', dayAgo(0), { feature: 'watch_run' }),
    from(A, 'workflow_recorded', dayAgo(0), { date_steps: 'yes' })]);
  await send([from(B, 'app_active', dayAgo(0))]);
  const sql = fs.readFileSync(path.join(ROOT, 'queries.sql'), 'utf8').replace(/--.*$/gm, '');
  const results = [];
  for (const q of sql.split(';').map((s) => s.trim()).filter(Boolean)) results.push((await db.prepare(q).all()).results);
  const [returning, runs, started, ended, reasons, features, recorded, ai] = results;
  assert.equal(results.length, 8);
  assert.deepEqual(returning.map((r) => [r.active_installs, r.returning_installs]), [[1, 0], [2, 1]]);
  const monday = new Date(`${returning[1].week_start}T00:00:00Z`);
  assert.equal(monday.getUTCDay(), 1);
  assert.ok(Date.now() - monday < 7 * DAY && Date.now() >= monday);
  assert.equal(runs.length, 3);
  assert.deepEqual(started.map((r) => r.size_in_rows), ['11-50']);
  assert.deepEqual(ended.map((r) => [r.result, r.times, r.with_failed_rows, r.with_unsure_rows]), [['paused', 1, 1, 0]]);
  assert.deepEqual(reasons, [{ reason: 'element_not_found', runs: 1, spreadsheets: 1, installs: 1 }]);
  assert.deepEqual(features, [{ feature: 'watch_run', times: 1, installs: 1 }]);
  assert.equal(recorded[0].with_dates, 1);
  assert.equal(ai[0].installs, 2);
});
