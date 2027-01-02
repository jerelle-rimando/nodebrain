// Consent for anonymous statistics, and the real sender against a stand-in
// server on this computer.
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'fs';
import * as http from 'http';
import * as os from 'os';
import * as path from 'path';
import type { AddressInfo } from 'net';
import { Statistics } from '../statistics';
import { startTelemetrySender } from '../telemetrySender';
import { UUID_RE } from '../statsSchema';

const MARK = 'zqxmarker';
let tmp: string;
let queuePath: string;
let server: http.Server;
let requests: string[] = [];
let onRequest: (() => void) | undefined;

class FakeStore {
  data: Record<string, any> = {};
  failWrites = false;
  get(key: string) { return this.data[key] === undefined ? undefined : structuredClone(this.data[key]); }
  set(key: string, value: unknown) { if (this.failWrites) throw new Error('EPERM'); this.data[key] = structuredClone(value); }
  delete(key: string) { if (this.failWrites) throw new Error('EPERM'); delete this.data[key]; }
}

let store: FakeStore;
const make = (now?: () => Date) => new Statistics({
  store, queuePath, appVersion: '0.8.0', osRelease: '10.0.26300', aiOn: () => false, log: () => {}, now,
});
const queue = () => (fs.existsSync(queuePath) ? fs.readFileSync(queuePath, 'utf8').split('\n').filter(Boolean) : []);
const event = (s: Statistics) => s.record('run_started', { kind: 'manual' });

// One send, as at quit: the same code and the same checks as the timed ones.
async function flush(s: Statistics): Promise<void> {
  const sender = startTelemetrySender({
    queuePath, isConsentGranted: () => s.isOn(), beforeFlush: () => s.recordActive(), rebuilder: () => s.rebuilder(),
    log: () => {}, bundledConfigPath: path.join(tmp, 'none.json'), userConfigPath: path.join(tmp, 'none2.json'), isDevBuild: false,
  });
  await sender.flushBeforeQuit(5000);
}

before(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nb-stats-'));
  queuePath = path.join(tmp, 'telemetry-queue.jsonl');
  server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => { requests.push(body); onRequest?.(); res.writeHead(200, { 'Content-Type': 'application/json' }); res.end('{}'); });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  process.env.NODEBRAIN_TELEMETRY_ENDPOINT = `http://127.0.0.1:${(server.address() as AddressInfo).port}/events`;
  process.env.NODEBRAIN_TELEMETRY_KEY = 'made-up';
});
after(() => { server.close(); server.closeAllConnections(); fs.rmSync(tmp, { recursive: true, force: true }); });
beforeEach(() => { store = new FakeStore(); requests = []; onRequest = undefined; fs.rmSync(queuePath, { force: true }); });

test('not asked yet, or no: no install ID, no queue file, no request', async () => {
  for (const no of [false, true]) {
    const s = make();
    s.migrate();
    if (no) s.setConsent(false);
    assert.equal(event(s), false);
    s.recordActive();
    await flush(s);
    assert.equal(fs.existsSync(queuePath), false);
    assert.equal(requests.length, 0);
    assert.ok(!JSON.stringify(store.data).includes('installId'));
  }
});

test('a queue left on disk is not sent without a yes', async () => {
  fs.writeFileSync(queuePath, `{"event":"${MARK}"}\n`);
  await flush(make());
  assert.equal(requests.length, 0);
});

test('yes: an install ID is made, and events go out once a day for app_active', async () => {
  let day = new Date('2027-01-02T10:00:00Z');
  const s = make(() => day);
  s.migrate();
  assert.deepEqual(s.setConsent(true), { consent: 'granted', saved: true });
  const id = store.data.statistics.installId;
  assert.match(id, UUID_RE);
  event(s);
  await flush(s);
  await flush(s);
  day = new Date('2027-01-03T10:00:00Z');
  await flush(s);
  const sent = requests.flatMap((b) => JSON.parse(b));
  assert.deepEqual(sent.map((e) => [e.event, e.day]), [['run_started', '2027-01-02'], ['app_active', '2027-01-02'], ['app_active', '2027-01-03']]);
  assert.deepEqual(sent[1].properties, { ai_on: 'no' });
  assert.ok(sent.every((e) => e.installId === id));
  assert.equal(queue().length, 0);
  // Yes again changes nothing.
  s.setConsent(true);
  assert.equal(store.data.statistics.installId, id);
});

test('lines planted in the queue file are removed and never sent', async () => {
  const s = make();
  s.setConsent(true);
  event(s);
  const good = JSON.parse(queue()[0]);
  fs.appendFileSync(queuePath, [
    JSON.stringify({ ...good, properties: { kind: MARK } }), JSON.stringify({ ...good, note: MARK }), MARK,
    JSON.stringify({ installId: good.installId, event: 'task_failed', ts: 'x', appVersion: '0.7.0', platform: 'win32', osRelease: '10', properties: { errorType: MARK } }),
    JSON.stringify({ ...good, properties: { kind: 'other', [MARK]: MARK } }),
  ].join('\n') + '\n');
  await flush(s);
  assert.ok(requests.length > 0);
  assert.ok(!requests.join('').includes(MARK));
  assert.equal(queue().length, 0);
});

test('turning it off midway stops the next batch and deletes the queue', async () => {
  const s = make();
  s.setConsent(true);
  for (let i = 0; i < 250; i++) event(s);
  onRequest = () => { s.setConsent(false); };
  await flush(s);
  assert.equal(requests.length, 1);
  assert.equal(JSON.parse(requests[0]).length, 100);
  assert.equal(fs.existsSync(queuePath), false);
  assert.equal(store.data.statistics.installId, undefined);
});

test('off then on again makes a new install ID', () => {
  const s = make();
  s.setConsent(true);
  const a = store.data.statistics.installId;
  event(s);
  s.setConsent(false);
  assert.equal(JSON.stringify(store.data.statistics), '{"consent":"denied","asked":true}');
  assert.equal(fs.existsSync(queuePath), false);
  s.setConsent(true);
  assert.notEqual(store.data.statistics.installId, a);
});

test('reset deletes the choice, the install ID and the queue', () => {
  const s = make();
  s.setConsent(true);
  event(s);
  s.reset();
  assert.deepEqual(store.data, {});
  assert.equal(fs.existsSync(queuePath), false);
  assert.equal(event(s), false);
});

test('an "off" that cannot be saved: the saved yes is reported, and nothing more is kept or sent', async () => {
  const s = make();
  s.setConsent(true);
  event(s);
  store.failWrites = true;
  assert.deepEqual(s.setConsent(false), { consent: 'granted', saved: false });
  assert.equal(event(s), false);
  await flush(s);
  assert.equal(requests.length, 0);
  store.failWrites = false;
  assert.deepEqual(s.setConsent(false), { consent: 'denied', saved: true });
});

test('a "yes" that cannot be saved stays off', () => {
  const s = make();
  store.failWrites = true;
  assert.deepEqual(s.setConsent(true), { consent: 'unset', saved: false });
  assert.equal(event(s), false);
});

const OLD_ID = '99999999-2222-4333-8444-555555555555';
const older = (consent: string, prompted?: boolean) => {
  store.data = { setupComplete: true, telemetry: { installId: OLD_ID, firstLaunchAt: 'x', consent }, telemetryLaunchHistory: ['x'], ...(prompted ? { telemetryConsentPrompted: true } : {}) };
  fs.writeFileSync(queuePath, `{"event":"task_failed","installId":"${OLD_ID}"}\n`);
};

test('an earlier yes: nothing is sent until they answer, and they are asked once', async () => {
  older('granted');
  let s = make();
  s.migrate();
  assert.equal(s.consent(), 'unset');
  assert.ok(!JSON.stringify(store.data).includes(OLD_ID), 'the old install ID is gone');
  assert.equal(event(s), false);
  await flush(s);
  assert.equal(requests.length, 0);
  assert.equal(fs.existsSync(queuePath), false);
  assert.equal(s.takeQuestion(true), true);
  assert.equal(s.takeQuestion(true), false);
  // NodeBrain closed with the question open: a no, and not asked again.
  s = make();
  s.migrate();
  assert.equal(s.takeQuestion(true), false);
  assert.equal(event(s), false);
  // Answering yes starts afresh.
  s.setConsent(true);
  assert.notEqual(store.data.statistics.installId, OLD_ID);
});

test('an earlier no, or a question closed without an answer, is not asked again', () => {
  for (const [consent, prompted] of [['denied', false], ['denied', true], ['unset', true]] as const) {
    older(consent, prompted);
    const s = make();
    s.migrate();
    assert.equal(s.consent(), 'denied');
    assert.equal(s.takeQuestion(true), false);
    assert.equal(store.data.telemetry, undefined);
  }
});

test('never asked: set up already means asked once, a new install is left to the wizard', () => {
  older('unset');
  const s = make();
  s.migrate();
  assert.equal(s.takeQuestion(true), true);
  store.data = {};
  const fresh = make();
  fresh.migrate();
  assert.equal(fresh.takeQuestion(false), false);
  fresh.setConsent(false); // the wizard's answer
  assert.equal(fresh.takeQuestion(true), false);
});
