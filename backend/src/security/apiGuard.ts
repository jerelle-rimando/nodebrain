import type { NextFunction, Request, Response } from 'express';

// Who may use the backend's API.
//
// The backend listens on 127.0.0.1 only, but that alone lets in a web page
// that points its own hostname at 127.0.0.1 (DNS rebinding). So every
// request must be addressed to this backend by name (hostGuard): Host is
// 127.0.0.1:<port> or localhost:<port>.

// It must also come from no page at all, or from NodeBrain's own page
// (originGuard): an Origin header, when there is one, is exactly the app's
// frontend. Electron main says which origin that is, over the private IPC
// channel it opened when starting this process. The packaged app runs this
// backend as compiled JavaScript; development runs the TypeScript source
// through tsx, with Vite's dev server as the page (IS_DEV_SOURCE).

const CONFIG_MESSAGE = 'nodebrain:app-config';
const HELLO_MESSAGE = 'nodebrain:hello';

export const IS_DEV_SOURCE = __filename.endsWith('.ts');

// The frontend's own origin while developing (Vite's dev server).
const DEV_ORIGINS = ['http://localhost:5173', 'http://127.0.0.1:5173'];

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

// ── Settings from Electron main ─────────────────────────────────────────────

interface ConfigMessage { type: typeof CONFIG_MESSAGE; origins?: unknown }

// Takes the frontend's origins from Electron main over the IPC channel,
// asking for them once this process is listening (a message sent before that
// would be lost). Returns false when there is no channel: the
// backend wasn't started by the NodeBrain app.
export function listenForAppConfig(): boolean {
  if (typeof process.send !== 'function') {
    if (!IS_DEV_SOURCE) console.warn('⚠️  Not started by the NodeBrain app: requests from any web page will be refused.');
    return false;
  }
  process.on('message', (msg: unknown) => {
    const m = msg as Partial<ConfigMessage> | null;
    if (!m || m.type !== CONFIG_MESSAGE) return;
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
