import crypto from 'crypto';
import { checkPickedFile, type FileProblem } from './uploadFiles';

// Files the person picked in the app's file picker, for a single run.
//
// The path is handed over by Electron main on the backend's private IPC
// channel (the one Node sets up when main spawns the backend with an 'ipc'
// stdio slot), never over HTTP: only the process that started the backend
// can send on it. The page (renderer) only ever sees a token and the file's
// name. A run's POST names the token; the path stays here.
//
// A token is single-use: the run that takes it owns the path until the run
// ends, and it's gone after that. One that's never used is dropped after
// UNUSED_TTL_MS. Nothing here is written to disk, and the path is never
// logged; the name may be.

interface Picked { path: string; name: string; folder: string; at: number }

const UNUSED_TTL_MS = 2 * 60 * 60_000;
const picked = new Map<string, Picked>();

function sweep(now = Date.now()): void {
  for (const [token, p] of picked) if (now - p.at > UNUSED_TTL_MS) picked.delete(token);
}

export type PickResult = { ok: true; token: string; name: string } | { ok: false; error: string };

export function registerPickedFile(filePath: string): PickResult {
  sweep();
  const check = checkPickedFile(filePath);
  if (!check.ok) return { ok: false, error: pickProblem(check.reason) };
  const token = crypto.randomBytes(18).toString('base64url');
  picked.set(token, { path: check.path, name: check.name, folder: check.folder, at: Date.now() });
  return { ok: true, token, name: check.name };
}

// Looks without using it up: a run that fails to start leaves it usable.
export function peekPickedFile(token: string): Picked | undefined {
  sweep();
  return typeof token === 'string' ? picked.get(token) : undefined;
}

// Uses it up: the run that starts with it is the only one that gets it.
export function takePickedFile(token: string): Picked | undefined {
  const p = peekPickedFile(token);
  if (p) picked.delete(token);
  return p;
}

export function forgetPickedFile(token: string): void {
  picked.delete(token);
}

function pickProblem(reason: FileProblem): string {
  switch (reason) {
    case 'missing': return "That file isn't there anymore. Choose it again.";
    case 'shortcut': return 'That is a shortcut, not the file itself. Choose the file it points to.';
    case 'not-a-file': return "That isn't an ordinary file NodeBrain can attach. Choose the file itself.";
    default: return "NodeBrain can't attach a file from there. Copy it to a folder on this computer and choose it from there.";
  }
}

// ── The private channel from Electron main ─────────────────────────────────

const PICK = 'nodebrain:pick-file';

interface PickMessage { type: typeof PICK; id: string; path: string }

// Answers main's "the person picked this file" with a token. Only listens
// when the backend has an IPC channel, i.e. Electron main started it with
// one. Started any other way (npm run dev, pm2), there's no channel, and
// the run form's picker reports that it needs the NodeBrain app.
export function listenForPickedFiles(): boolean {
  if (typeof process.send !== 'function') return false;
  process.on('message', (msg: unknown) => {
    const m = msg as Partial<PickMessage> | null;
    if (!m || m.type !== PICK || typeof m.id !== 'string') return;
    const result = typeof m.path === 'string' ? registerPickedFile(m.path) : { ok: false as const, error: "NodeBrain couldn't read which file you chose. Try again." };
    try {
      process.send?.({ type: `${PICK}:result`, id: m.id, ...result });
    } catch {
      // Main went away; it no longer waits for the answer.
    }
  });
  return true;
}
