import crypto from 'crypto';
import fs from 'fs';
import path from 'path';

// The spreadsheet and the folder of files a person picks for a batch.
//
// Same path as a file picked for a single run (replay/pickedFiles.ts):
// Electron main shows the dialog and hands the path over the backend's
// private IPC channel, never over HTTP and never through the page. The page
// gets a single-use token and the name. The batch that takes the token keeps
// the path in the database (it must read the sheet again to resume, and
// write its results file next to it); the API only ever returns names.

export type BatchPathKind = 'sheet' | 'folder';

interface Picked { kind: BatchPathKind; path: string; name: string; at: number }

const UNUSED_TTL_MS = 2 * 60 * 60_000;
const picked = new Map<string, Picked>();

function sweep(now = Date.now()): void {
  for (const [token, p] of picked) if (now - p.at > UNUSED_TTL_MS) picked.delete(token);
}

export type PickPathResult = { ok: true; token: string; name: string } | { ok: false; error: string };

export function registerBatchPath(kind: BatchPathKind, raw: unknown): PickPathResult {
  sweep();
  if (typeof raw !== 'string' || !path.isAbsolute(raw) || raw.startsWith('\\\\')) {
    return { ok: false, error: kind === 'sheet'
      ? "NodeBrain can't use a spreadsheet from there. Copy it to a folder on this computer and choose it from there."
      : "NodeBrain can't use a folder from there. Choose a folder on this computer." };
  }
  let real: string;
  try {
    real = fs.realpathSync.native(raw);
  } catch {
    return { ok: false, error: kind === 'sheet' ? "That spreadsheet isn't there anymore. Choose it again." : "That folder isn't there anymore. Choose it again." };
  }
  // A mapped drive can resolve to its network share.
  if (real.startsWith('\\\\')) {
    return { ok: false, error: 'That is on a network drive. Copy it to a folder on this computer and choose it from there.' };
  }
  let st: fs.Stats;
  try { st = fs.statSync(real); } catch { return { ok: false, error: "NodeBrain couldn't open that. Choose it again." }; }
  if (kind === 'sheet' && !st.isFile()) return { ok: false, error: "That isn't a spreadsheet file. Choose the .xlsx or .csv file itself." };
  if (kind === 'folder' && !st.isDirectory()) return { ok: false, error: "That isn't a folder. Choose the folder the files are in." };
  const token = crypto.randomBytes(18).toString('base64url');
  const name = path.basename(real) || real;
  picked.set(token, { kind, path: real, name, at: Date.now() });
  return { ok: true, token, name };
}

// Uses the token up. Undefined when it's unknown, expired or of the other kind.
export function takeBatchPath(token: unknown, kind: BatchPathKind): { path: string; name: string } | undefined {
  sweep();
  if (typeof token !== 'string') return undefined;
  const p = picked.get(token);
  if (!p || p.kind !== kind) return undefined;
  picked.delete(token);
  return { path: p.path, name: p.name };
}

// ── The private channel from Electron main ─────────────────────────────────

const PICK = 'nodebrain:pick-batch-path';

export function listenForBatchPaths(): boolean {
  if (typeof process.send !== 'function') return false;
  process.on('message', (msg: unknown) => {
    const m = msg as { type?: unknown; id?: unknown; kind?: unknown; path?: unknown } | null;
    if (!m || m.type !== PICK || typeof m.id !== 'string') return;
    const result = m.kind === 'sheet' || m.kind === 'folder'
      ? registerBatchPath(m.kind, m.path)
      : { ok: false as const, error: "NodeBrain couldn't tell what you chose. Try again." };
    try {
      process.send?.({ type: `${PICK}:result`, id: m.id, ...result });
    } catch {
      // Main went away; it no longer waits for the answer.
    }
  });
  return true;
}
