// The frontend server's /api proxy (electron/apiProxy.ts) against a stand-in
// backend on a free local port: what the page sees when the backend goes away
// mid-reply or isn't there, what the backend sees when the page hangs up, and
// what lands in the log.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import * as http from 'http';
import type { AddressInfo } from 'net';
import { proxyApiRequest } from '../apiProxy';

const SECRET = 'launch-key-that-must-never-be-logged-0123456789';
const logs: string[] = [];
let backend: http.Server;
let front: http.Server;
let backendPort = 0;
let frontPort = 0;
const backendSaw: { streamClosed: number; lastHeaders?: http.IncomingHttpHeaders } = { streamClosed: 0 };
const streams = new Set<http.ServerResponse>();

function listen(server: http.Server): Promise<number> {
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve((server.address() as AddressInfo).port)));
}

before(async () => {
  backend = http.createServer((req, res) => {
    backendSaw.lastHeaders = req.headers;
    if (req.url?.startsWith('/api/events')) {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.flushHeaders();
      res.write('event: heartbeat\ndata: {}\n\n');
      streams.add(res);
      req.on('close', () => { backendSaw.streamClosed++; streams.delete(res); });
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end('{"success":true,"data":1}');
  });
  backendPort = await listen(backend);
  front = http.createServer((req, res) => {
    req.headers['x-nodebrain-key'] = SECRET; // as Electron's webRequest would
    proxyApiRequest(req, res, { host: '127.0.0.1', port: backendPort, log: (m) => logs.push(m) });
  });
  frontPort = await listen(front);
});

after(() => {
  for (const s of streams) s.destroy();
  front.close();
  backend.close();
});

function openStream(path: string): Promise<{ res: http.IncomingMessage; req: http.ClientRequest }> {
  return new Promise((resolve, reject) => {
    const req = http.get({ host: '127.0.0.1', port: frontPort, path, agent: false }, (res) => {
      res.once('data', () => resolve({ res, req }));
    });
    req.on('error', reject);
  });
}

const until = async (cond: () => boolean, ms = 3000) => {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 20));
  }
};

test('a normal reply passes through, key forwarded to a local backend', async () => {
  const body = await new Promise<string>((resolve, reject) => {
    http.get({ host: '127.0.0.1', port: frontPort, path: '/api/x', agent: false }, (res) => {
      let b = ''; res.on('data', (c) => { b += c; }); res.on('end', () => resolve(b));
    }).on('error', reject);
  });
  assert.equal(body, '{"success":true,"data":1}');
  assert.equal(backendSaw.lastHeaders?.['x-nodebrain-key'], SECRET);
});

test('backend dying mid-stream closes the page connection and logs code and path only', async () => {
  logs.length = 0;
  const { res } = await openStream('/api/events?name=Jane%20Doe');
  const ended = new Promise<void>((resolve) => { res.on('close', () => resolve()); });
  for (const s of streams) s.socket?.destroy(); // the backend going away
  await ended; // before the fix this never happened: the page waited forever
  await until(() => logs.length > 0);
  assert.equal(logs.length, 1, logs.join('\n'));
  assert.match(logs[0], /^\[Proxy\] GET \/api\/events: .*mid-reply; closed the page's connection$/);
  assert.ok(!logs[0].includes('Jane'), 'query string must not be logged');
  assert.ok(!logs[0].includes(SECRET), 'launch key must not be logged');
});

test('page hanging up ends the backend request too, without logging an error', async () => {
  logs.length = 0;
  const before = backendSaw.streamClosed;
  const { req } = await openStream('/api/events');
  req.destroy();
  await until(() => backendSaw.streamClosed === before + 1);
  await new Promise((r) => setTimeout(r, 100));
  assert.deepEqual(logs, []);
});

test('backend not listening: 502 and one log line with the error code', async () => {
  logs.length = 0;
  const dead = http.createServer();
  const deadPort = await listen(dead);
  await new Promise<void>((r) => dead.close(() => r()));
  const deadFront = http.createServer((req, res) => {
    proxyApiRequest(req, res, { host: '127.0.0.1', port: deadPort, stripHeader: 'x-nodebrain-key', log: (m) => logs.push(m) });
  });
  const port = await listen(deadFront);
  const status = await new Promise<number>((resolve, reject) => {
    http.get({ host: '127.0.0.1', port, path: '/api/workflows?q=1', agent: false }, (res) => { res.resume(); resolve(res.statusCode ?? 0); })
      .on('error', reject);
  });
  deadFront.close();
  assert.equal(status, 502);
  assert.deepEqual(logs, ['[Proxy] GET /api/workflows: backend request failed (ECONNREFUSED); answered 502']);
});
