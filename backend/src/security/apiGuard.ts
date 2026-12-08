import crypto from 'crypto';
import type { NextFunction, Request, Response } from 'express';

// Who may use the backend's API.
//
// The backend listens on 127.0.0.1 only, but that alone lets in:
//   - any program on the computer, from any Windows account;
//   - any web page served from localhost on another port;
//   - a web page that points its own hostname at 127.0.0.1 (DNS rebinding).
// So every request must:
//   1. be addressed to this backend by name (hostGuard): Host is
//      127.0.0.1:<port> or localhost:<port>. A rebound hostname isn't.
//   2. come from no page at all, or from NodeBrain's own page (originGuard):
//      an Origin header, when there is one, is exactly the app's frontend.
//   3. carry the launch key, header x-nodebrain-key (keyGuard). Electron main
//      makes a random key at every launch and gives it to this process over
//      the private IPC channel it opened when starting it, never through the
//      environment. Electron's network layer adds it to the app page's own
//      /api requests, so the page's scripts never hold it; anything else that
//      reaches the backend, directly or through Electron's frontend server,
//      arrives without it. /api/health is the only route without it.
//
// Packaged or dev: the packaged app runs this backend as compiled JavaScript
// (backend/dist), and so does `npm start`; development runs the TypeScript
// source through tsx. So this file's own name decides: apiGuard.ts means
// dev, anything else counts as packaged. A packaged backend without the key
// refuses every API request (fail closed), and no setting, variable or
// argument changes that. Only the dev source run, which has no channel to
// receive a key, skips the key check, and says so in its log.
//
// What it can't stop: a program already running as this Windows user can
// read NodeBrain's memory or files (the database, the vault key in Credential
// Manager) directly. Nothing inside the app can prevent that.

export const API_KEY_HEADER = 'x-nodebrain-key';
const CONFIG_MESSAGE = 'nodebrain:app-config';
const HELLO_MESSAGE = 'nodebrain:hello';

export const IS_DEV_SOURCE = __filename.endsWith('.ts');

// The frontend's own origin while developing (Vite's dev server).
const DEV_ORIGINS = ['http://localhost:5173', 'http://127.0.0.1:5173'];

let apiKey: Buffer | null = null;
let allowedOrigins = new Set<string>(IS_DEV_SOURCE ? DEV_ORIGINS : []);
let allowedHosts = new Set<string>();

function refuse(res: Response, status: number, error: string): void {
  res.status(status).json({ success: false, error });
}

// ── 1. Host ─────────────────────────────────────────────────────────────────

export function setPort(port: number): void {
  allowedHosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`]);
}

export function hostGuard(req: Request, res: Response, next: NextFunction): void {
  if (!allowedHosts.has(String(req.headers.host ?? '').toLowerCase())) {
    refuse(res, 403, 'This address is not NodeBrain.');
    return;
  }
  next();
}

// ── 2. Origin ───────────────────────────────────────────────────────────────

export function isAllowedOrigin(origin: string): boolean {
  return allowedOrigins.has(origin);
}

export function originGuard(req: Request, res: Response, next: NextFunction): void {
  const origin = req.headers.origin;
  if (origin !== undefined && !allowedOrigins.has(String(origin))) {
    refuse(res, 403, 'Only the NodeBrain app can use this.');
    return;
  }
  next();
}

// ── 3. Launch key ───────────────────────────────────────────────────────────

// Ready to answer the app: in dev always; packaged once the key has come.
export function isConfigured(): boolean {
  return IS_DEV_SOURCE || apiKey !== null;
}

export function keyGuard(req: Request, res: Response, next: NextFunction): void {
  if (req.path === '/api/health') { next(); return; }
  if (apiKey === null) {
    if (IS_DEV_SOURCE) { next(); return; }
    refuse(res, 401, 'NodeBrain is still starting, or was not started by the NodeBrain app.');
    return;
  }
  const given = req.headers[API_KEY_HEADER];
  const got = Buffer.from(typeof given === 'string' ? given : '', 'utf8');
  if (got.length !== apiKey.length || !crypto.timingSafeEqual(got, apiKey)) {
    refuse(res, 401, 'Only the NodeBrain app can use this.');
    return;
  }
  next();
}

// ── Settings from Electron main ─────────────────────────────────────────────

interface ConfigMessage { type: typeof CONFIG_MESSAGE; key?: unknown; origins?: unknown }

// Takes the launch key and the frontend's origins from Electron main over the
// IPC channel, asking for them once this process is listening (a message sent
// before that would be lost). Returns false when there is no channel: the
// backend wasn't started by the NodeBrain app.
export function listenForAppConfig(): boolean {
  if (typeof process.send !== 'function') {
    console.warn(IS_DEV_SOURCE
      ? "⚠️  Development run: API requests are not checked for the app's launch key."
      : '⚠️  Not started by the NodeBrain app: every API request will be refused.');
    return false;
  }
  process.on('message', (msg: unknown) => {
    const m = msg as Partial<ConfigMessage> | null;
    if (!m || m.type !== CONFIG_MESSAGE) return;
    if (typeof m.key === 'string' && m.key.length >= 32) apiKey = Buffer.from(m.key, 'utf8');
    if (Array.isArray(m.origins)) {
      const origins = m.origins.filter((o): o is string => typeof o === 'string' && /^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(o));
      allowedOrigins = new Set(IS_DEV_SOURCE ? [...DEV_ORIGINS, ...origins] : origins);
    }
  });
  try { process.send({ type: HELLO_MESSAGE }); } catch { /* main went away */ }
  return true;
}

// ── Bind address ────────────────────────────────────────────────────────────

// NODEBRAIN_BIND_HOST may only name this computer. Anything else would put
// the API on the network; it's ignored with a warning rather than refusing to
// start, since an app that won't open gives the person no way to tell why.
export function loopbackBindHost(requested: string | undefined): string {
  if (requested === undefined || requested.trim() === '') return '127.0.0.1';
  const h = requested.trim().toLowerCase();
  if (h === 'localhost' || h === '::1' || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(h)) return requested.trim();
  console.warn(`⚠️  NODEBRAIN_BIND_HOST="${requested}" is not this computer's own address; ignoring it and listening on 127.0.0.1 only.`);
  return '127.0.0.1';
}
