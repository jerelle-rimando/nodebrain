import { app, BrowserWindow, ipcMain, Tray, Menu, dialog, nativeImage, MessageBoxReturnValue, powerMonitor, session } from 'electron';
import * as path from 'path';
import * as crypto from 'crypto';
import { spawn, spawnSync, ChildProcess } from 'child_process';
import Store from 'electron-store';
import * as http from 'http';
import * as https from 'https';
import * as fs from 'fs';
import * as os from 'os';
import { autoUpdater } from 'electron-updater';
import extractZip from 'extract-zip';
import { startTelemetrySender, TelemetrySender, TELEMETRY_CONFIG_FILE_NAME } from './telemetrySender';
import { resolveVaultSecret, CREDENTIAL_MANAGER_HELP, KeytarLike, ProbeResult } from './vaultKey';
import { filtersForAccept } from './uploadFilters';

interface TelemetryConsentState {
  installId: string;
  firstLaunchAt: string;
  consent: 'granted' | 'denied' | 'unset';
}

interface StoreSchema {
  setupComplete: boolean;
  // Legacy plaintext copy of the vault key (≤0.5.0). Only read so it can be
  // migrated to Credential Manager and deleted — never written.
  vaultSecret?: string;
  // One-way fingerprint of the vault key — see getOrCreateVaultSecret.
  vaultKeyCheck?: string;
  onboardingComplete: boolean;
  backendUrl?: string;
  telemetry: TelemetryConsentState;
  // Bounded launch history for retention metrics — local bookkeeping only,
  // never transmitted itself. What ships per launch is a single
  // daysSinceInstall number (see recordAppLaunch below).
  telemetryLaunchHistory?: string[];
  // Set once the upgrade consent prompt has been shown, whatever the answer,
  // so it is never shown again (see promptUpgraderForTelemetryConsent).
  telemetryConsentPrompted?: boolean;
  // What the person chose in the first-run wizard: 'assistant' (use AI) or
  // 'none' (just record and replay). Lets the app tell "chose no AI" from
  // "AI is broken". Unset on installs that finished setup before the choice
  // existed — treat those as AI users, which is how they were set up.
  aiMode?: AiMode;
}

type AiMode = 'assistant' | 'none';

// Whether AI is in use for the backend's boot-time work (embedding model,
// web-search tool). A first run hasn't chosen yet, so it's off until chosen.
function aiInUse(): boolean {
  const mode = store.get('aiMode');
  if (mode) return mode === 'assistant';
  return !!store.get('setupComplete');
}

const store = new Store<StoreSchema>({ name: 'nodebrain-store' });

// ── Single instance lock ──────────────────────────────────────────────────────
const gotTheLock = app.requestSingleInstanceLock();
if (!gotTheLock) {
  app.quit();
  process.exit(0);
}

// ── Logging (must be after app is referenced but path is safe here) ───────────
let logPath: string;

// Keep nodebrain-log.txt from growing without bound. Once it passes the cap we
// rename it to nodebrain-log.old.txt (replacing any previous .old) and start a
// fresh file, so on-disk usage stays bounded at ~2x LOG_MAX_BYTES. Purely local
// housekeeping — nothing here is transmitted anywhere.
const LOG_MAX_BYTES = 5 * 1024 * 1024; // 5 MB
let logWritesSinceSizeCheck = 0;

function rotateLogIfNeeded(): void {
  try {
    if (fs.statSync(logPath).size <= LOG_MAX_BYTES) return;
    const rotatedPath = logPath.replace(/\.txt$/, '.old.txt');
    try { fs.rmSync(rotatedPath, { force: true }); } catch { /* ignore */ }
    fs.renameSync(logPath, rotatedPath);
  } catch { /* file not created yet, or stat/rename failed — nothing to rotate */ }
}

function log(msg: string): void {
  if (!logPath) {
    logPath = path.join(app.getPath('userData'), 'nodebrain-log.txt');
    rotateLogIfNeeded();
  }
  if (++logWritesSinceSizeCheck >= 200) {
    logWritesSinceSizeCheck = 0;
    rotateLogIfNeeded();
  }
  const line = `[${new Date().toISOString()}] ${msg}\n`;
  try { fs.appendFileSync(logPath, line); } catch { /* ignore */ }
  console.log(msg);
}

// ── Global error capture (main process) ──────────────────────────────────────
// Local logging only — every line lands in nodebrain-log.txt and is never sent
// anywhere. The goal is that a main-process error can't vanish without a
// record, while keeping the app's existing crash/no-crash behavior.
process.on('uncaughtException', (err: Error) => {
  log(`[FATAL] uncaughtException (main): ${err?.stack || err}`);
  // Electron's built-in handler shows an error dialog and leaves the app
  // running; registering this listener suppresses that dialog, so we recreate
  // the visible feedback here and likewise do NOT force-exit.
  try {
    dialog.showErrorBox(
      'NodeBrain hit an unexpected error',
      `${err?.message || err}\n\nA record was written to the log.`,
    );
  } catch { /* dialog unavailable — the log line still stands */ }
});

process.on('unhandledRejection', (reason: unknown) => {
  const detail = reason instanceof Error ? (reason.stack || reason.message) : String(reason);
  log(`[ERROR] unhandledRejection (main): ${detail}`);
  // Node would normally escalate an unhandled rejection to a fatal
  // uncaughtException. We log and keep running instead, so a stray rejection
  // can't take the window down — change this to `throw reason` to restore the
  // hard failure.
});

let tray: Tray | null = null;
let mainWindow: BrowserWindow | null = null;
let backendProcess: ChildProcess | null = null;

// The backend's launch key (backend/src/security/apiGuard.ts): made fresh at
// every launch, handed to the backend over its private IPC channel, and added
// to the app's own /api requests by Electron (attachApiKeyToAppRequests).
// Never put in the environment, never logged, never readable by the page.
const API_KEY = crypto.randomBytes(32).toString('base64url');
const API_KEY_HEADER = 'x-nodebrain-key';

// The origins the app's own page is served from, for the backend's Origin
// check. In dev the page comes from Vite on FRONTEND_PORT.
function frontendOrigins(): string[] {
  const ports = new Set([ACTIVE_FRONTEND_PORT, ...(isDev ? [FRONTEND_PORT] : [])]);
  return [...ports].flatMap((p) => [`http://localhost:${p}`, `http://127.0.0.1:${p}`]);
}

// The app's own page reaches the backend through the frontend server's /api.
// Electron's network layer adds the launch key to those requests, so the
// page's scripts never see it (request headers added here aren't readable
// from the page), and images and the live event stream carry it too.
// Adding it in the frontend server instead would hand the key's power to
// any program that calls that server's port.
function attachApiKeyToAppRequests(): void {
  session.defaultSession.webRequest.onBeforeSendHeaders({ urls: ['*://*/*'] }, (details, callback) => {
    const headers = details.requestHeaders;
    let url: URL | null = null;
    try { url = new URL(details.url); } catch { /* not a URL we know */ }
    const fromApp = !!url && url.protocol === 'http:'
      && (url.hostname === 'localhost' || url.hostname === '127.0.0.1')
      && frontendOrigins().includes(url.origin)
      && url.pathname.startsWith('/api/');
    if (fromApp) headers[API_KEY_HEADER] = API_KEY;
    else delete headers[API_KEY_HEADER];
    callback({ requestHeaders: headers });
  });
}

function sendBackendConfig(proc: ChildProcess): void {
  try {
    proc.send({ type: 'nodebrain:app-config', key: API_KEY, origins: frontendOrigins() });
  } catch (err) {
    log(`[Backend] couldn't hand over the launch key: ${String((err as Error)?.message ?? err)}`);
  }
}
let isQuitting = false;
let suppressAutoRestart = false;

const BACKEND_PORT = 3001;
const FRONTEND_PORT = 5173;
const isDev = process.env.NODE_ENV === 'development';
let ACTIVE_FRONTEND_PORT = FRONTEND_PORT;

// ── Local AI engine (Ollama) ──────────────────────────────────────────────────
// Pinned deliberately — same reasoning as the MCP server version pinning in
// backend/src/mcp/toolRegistry.ts: an unpinned URL/version could silently start
// serving a different (potentially malicious) binary on a future release.
// This is a CPU-only repack of Ollama hosted on NodeBrain's own GitHub releases —
// NOT the ~1.46 GB upstream asset, which bundles CUDA/ROCm libraries we don't need.
// To upgrade: manually verify the new release, then update version/url/sha256/sizeBytes together.
const OLLAMA_ENGINE = {
  version: 'v0.33.2',
  url: 'https://github.com/jerelle-rimando/nodebrain/releases/download/ollama-engine-v0.33.2/ollama-windows-amd64-cpu-v0.33.2.zip',
  sha256: '00B12FBA422084996920C5DBF7A85B57520428573950DFBF259BBB8DD8A924F4',
  sizeBytes: 27199488, // ~26 MB
};
const LOCAL_MODEL = 'qwen3:4b-instruct-2507-q4_K_M';
const OLLAMA_PORT = 11434;

let ollamaProcess: ChildProcess | null = null;
let ollamaSpawnedByUs = false;

// Multi-GB engine + model data does not belong in userData (Roaming) — that's
// what dev-uninstall.ps1 wipes, and it's meant for small config, not this.
function getNodeBrainLocalDir(): string {
  return path.join(process.env.LOCALAPPDATA || app.getPath('userData'), 'NodeBrain');
}
function getEngineDir(): string {
  return path.join(getNodeBrainLocalDir(), 'engine');
}
function getModelsDir(): string {
  return path.join(getNodeBrainLocalDir(), 'models');
}

// ── Vault secret ──────────────────────────────────────────────────────────────
// Only in Windows Credential Manager; the ≤0.5.0 plaintext copy in the store is
// migrated out. All the decisions live in vaultKey.ts — this is the wiring.
let resolvedVaultSecret: string | null = null;

const VAULT_HELP_SUFFIX = 'Until it can, NodeBrain keeps using the copy in its settings file, which is less safe. It will try again next time it starts.';

// Runs backend/src/vault/probeVaultKeys in a child (it needs the backend's
// sql.js + crypto-js) to learn which candidate keys decrypt existing data.
// Candidates go in the env, not argv. Resolves null on any failure.
function runVaultKeyProbe(candidates: string[]): Promise<ProbeResult> {
  return new Promise((resolve) => {
    const entry = isDev
      ? path.join(__dirname, '../backend/src/vault/probeVaultKeys.ts')
      : path.join(process.resourcesPath, 'backend/dist/backend/src/vault/probeVaultKeys.js');
    const cwd = isDev ? path.join(__dirname, '../backend') : path.join(process.resourcesPath, 'backend');
    const args = isDev ? [path.join(cwd, 'node_modules/tsx/dist/cli.mjs'), entry] : [entry];
    let out = '';
    let settled = false;
    const done = (r: ProbeResult) => { if (!settled) { settled = true; resolve(r); } };
    let child: ChildProcess;
    try {
      child = spawn(process.execPath, args, {
        cwd,
        windowsHide: true,
        shell: false,
        env: {
          ...process.env,
          ELECTRON_RUN_AS_NODE: '1',
          NODEBRAIN_VAULT_PROBE_KEYS: JSON.stringify(candidates),
          ...(!isDev && { NODEBRAIN_DATA_DIR: path.join(app.getPath('userData'), 'data') }),
        },
      });
    } catch (err) {
      log(`vault key probe: spawn failed: ${err}`);
      return done(null);
    }
    const timer = setTimeout(() => { log('vault key probe: timed out'); child.kill(); done(null); }, 30_000);
    child.stdout?.on('data', (b: Buffer) => { out += b.toString(); });
    child.stderr?.on('data', (b: Buffer) => log(`vault key probe: ${b.toString().trim()}`));
    child.on('error', (err) => { clearTimeout(timer); log(`vault key probe: ${err}`); done(null); });
    child.on('exit', (code) => {
      clearTimeout(timer);
      if (code !== 0) { log(`vault key probe: exited ${code}`); return done(null); }
      try {
        const parsed = JSON.parse(out.trim().split('\n').pop() ?? '');
        if (typeof parsed.samples !== 'number' || !Array.isArray(parsed.works) || parsed.works.length !== candidates.length) throw new Error('bad shape');
        done({ samples: parsed.samples, works: parsed.works.map(Boolean) });
      } catch (err) {
        log(`vault key probe: unreadable output: ${err}`);
        done(null);
      }
    });
  });
}

async function getOrCreateVaultSecret(): Promise<string> {
  if (resolvedVaultSecret) return resolvedVaultSecret;

  let keytarLib: KeytarLike | null = null;
  let keytarLoadError: string | undefined;
  try {
    const keytar = await import('keytar');
    keytarLib = ('default' in keytar) ? (keytar as any).default : keytar;
  } catch (err) {
    keytarLoadError = String((err as Error)?.message ?? err);
    log(`vault key: keytar failed to load: ${keytarLoadError}`);
  }

  resolvedVaultSecret = await resolveVaultSecret({
    keytar: keytarLib,
    keytarLoadError,
    probeKeys: runVaultKeyProbe,
    store: {
      getLegacySecret: () => store.get('vaultSecret') as string | undefined,
      deleteLegacySecret: () => store.delete('vaultSecret'),
      getCheck: () => store.get('vaultKeyCheck') as string | undefined,
      setCheck: (check) => store.set('vaultKeyCheck', check),
      isSetupComplete: () => !!store.get('setupComplete'),
    },
    ui: {
      log,
      warnNotMigrated: (reason) => {
        // Not awaited: startup carries on with the legacy copy.
        void dialog.showMessageBox({
          type: 'warning',
          title: 'NodeBrain',
          message: "Couldn't move your saved-password key to Windows Credential Manager",
          detail: `${CREDENTIAL_MANAGER_HELP}\n\n${VAULT_HELP_SUFFIX}\n\nDetails: ${reason}`,
        });
      },
      warn: (message, detail) => {
        void dialog.showMessageBox({ type: 'warning', title: 'NodeBrain', message, detail });
      },
      stop: async (message, detail, continueLabel) => {
        const { response } = await dialog.showMessageBox({
          type: 'error', title: 'NodeBrain', message, detail,
          buttons: ['Quit', continueLabel], defaultId: 0, cancelId: 0, noLink: true,
        });
        if (response === 1) return;
        log('vault key: user chose Quit');
        app.exit(1);
        await new Promise<never>(() => {}); // never resolve: we're exiting
      },
    },
  });
  return resolvedVaultSecret;
}

// ── Telemetry: identity ───────────────────────────────────────────────────────
// installId/firstLaunchAt are minted once and persist across normal use;
// reset-all-data below decides deliberately whether they survive a data wipe.
function ensureTelemetryIdentity(): TelemetryConsentState {
  const existing = store.get('telemetry') as TelemetryConsentState | undefined;
  if (existing && existing.installId) return existing;
  const telemetry: TelemetryConsentState = {
    installId: crypto.randomUUID(),
    firstLaunchAt: new Date().toISOString(),
    consent: existing?.consent ?? 'unset',
  };
  store.set('telemetry', telemetry);
  // An identity minted after setup already completed means an upgrade from a
  // pre-telemetry build (v0.3.x), not a new install — it isn't their first
  // launch, and firstLaunchAt is only the upgrade date, so send nothing
  // rather than a wrong new-install signal.
  if (store.get('setupComplete')) return telemetry;
  // Consent doesn't exist yet at this point (this is the very first launch) —
  // queue it for emitConsentAwareTelemetry to flush once the wizard's consent
  // screen resolves, same as app_launched below.
  pendingPreConsentEvents.push({ event: 'first_launch', properties: {} });
  return telemetry;
}

// ── Telemetry: on-disk queue ──────────────────────────────────────────────────
// Append-only JSON-lines file, drained by the sender in telemetrySender.ts
// (see startTelemetryTransport below). Bounded the same way nodebrain-log.txt is bounded, so an
// unattended queue can't fill someone's disk: once it passes the cap we drop
// the oldest quarter of events rather than the whole file, since (unlike the
// log) losing everything here means losing real signal for no reason.
const TELEMETRY_QUEUE_MAX_BYTES = 5 * 1024 * 1024; // 5 MB

function getTelemetryQueuePath(): string {
  return path.join(app.getPath('userData'), 'telemetry-queue.jsonl');
}

function trimTelemetryQueueIfNeeded(queuePath: string): void {
  let size: number;
  try {
    size = fs.statSync(queuePath).size;
  } catch {
    return;
  }
  if (size <= TELEMETRY_QUEUE_MAX_BYTES) return;
  try {
    const lines = fs.readFileSync(queuePath, 'utf8').split('\n').filter(Boolean);
    const keepFrom = Math.floor(lines.length * 0.25);
    const kept = lines.slice(keepFrom);
    fs.writeFileSync(queuePath, kept.length ? kept.join('\n') + '\n' : '');
  } catch (err) {
    log(`[TELEMETRY] queue trim failed: ${err}`);
  }
}

function appendTelemetryEvent(event: Record<string, unknown>): void {
  const queuePath = getTelemetryQueuePath();
  try {
    fs.appendFileSync(queuePath, JSON.stringify(event) + '\n');
  } catch (err) {
    log(`[TELEMETRY] failed to append event (dropped): ${err}`);
    return;
  }
  trimTelemetryQueueIfNeeded(queuePath);
}

function clearTelemetryQueue(): void {
  try { fs.rmSync(getTelemetryQueuePath(), { force: true }); } catch { /* ignore */ }
}

// ── Telemetry: scrubbing layer ────────────────────────────────────────────────
// Allowlist, not blocklist: a key only reaches the queue if it is explicitly
// named as safe for that event type (or is one of the handful of generic
// metric shapes every event may carry). Everything else — including anything
// we simply didn't anticipate — is dropped and logged locally so mistakes are
// visible in nodebrain-log.txt instead of silently leaking later.
//
const TELEMETRY_COMMON_KEYS = new Set([
  'durationMs', 'count', 'success', 'errorType', 'reasonCode', 'value',
]);

// One entry per event this app actually emits. A key not listed here (or in
// TELEMETRY_COMMON_KEYS) is dropped even if the call site sends it.
const TELEMETRY_EVENT_ALLOWLIST: Record<string, Set<string>> = {
  first_agent_created: new Set([]),
  first_agent_run: new Set(['minutesSinceInstall']),
  task_started: new Set(['dryRun', 'approvalMode', 'providerType']),
  task_completed: new Set(['toolCallCount']),
  task_failed: new Set([]),
  task_cancelled: new Set([]),
  usage_snapshot: new Set([
    'agentCount', 'agentsNeverRun', 'runsLast7Days', 'successRatePct',
    'connectedIntegrations', 'localRuns', 'hostedRuns',
  ]),
  approval_resolved: new Set(['approved']),
  setup_failed: new Set(['stage']),
  onboarding_step: new Set(['step']),
  onboarding_completed: new Set([]),
  first_launch: new Set([]),
  app_launched: new Set(['daysSinceInstall']),
};

// Keys allowed to carry an array value — only ever short lists of safe,
// short strings (e.g. provider names). Every other key with an array/object
// value is dropped by scrubTelemetryPayload below.
const TELEMETRY_ARRAY_KEYS = new Set(['connectedIntegrations']);
const TELEMETRY_MAX_ARRAY_LEN = 30;

// Hard-blocked regardless of any allowlist entry — defense in depth against a
// future mistake that adds one of these to an event's allowlist. Based on a
// prior content audit: task rows / task_logs carry full prompt text and tool
// args (file paths, Telegram chat IDs) under these exact keys.
const TELEMETRY_BLOCKED_KEYS = new Set([
  'input', 'output', 'description', 'message',
  'name', 'systemPrompt', 'system_prompt', 'config',
]);

const TELEMETRY_MAX_STRING_LEN = 100;
const TELEMETRY_PATH_LIKE = /[\\/]/;
const TELEMETRY_URL_LIKE = /^[a-z][a-z0-9+.-]*:\/\/|www\./i;
const TELEMETRY_EMAIL_LIKE = /[^\s@]+@[^\s@]+\.[^\s@]+/;
// Known credential/token prefixes, or a long opaque-looking string — most
// tokens are also caught by the length cap above, this is belt-and-suspenders.
const TELEMETRY_TOKEN_LIKE = /^(sk-|gsk_|ghp_|gho_|xox[baprs]-|secret_|bearer\s|basic\s)/i;
const TELEMETRY_OPAQUE_LIKE = /^[A-Za-z0-9_-]{24,}$/;

function telemetryStringLooksLikeContent(value: string): boolean {
  if (value.length > TELEMETRY_MAX_STRING_LEN) return true;
  if (TELEMETRY_PATH_LIKE.test(value)) return true;
  if (TELEMETRY_URL_LIKE.test(value)) return true;
  if (TELEMETRY_EMAIL_LIKE.test(value)) return true;
  if (TELEMETRY_TOKEN_LIKE.test(value)) return true;
  if (TELEMETRY_OPAQUE_LIKE.test(value)) return true;
  return false;
}

function scrubTelemetryPayload(
  eventName: string,
  properties: Record<string, unknown>,
): { allowed: Record<string, unknown>; dropped: string[] } {
  const allowedKeys = new Set<string>([
    ...TELEMETRY_COMMON_KEYS,
    ...(TELEMETRY_EVENT_ALLOWLIST[eventName] ?? []),
  ]);
  const allowed: Record<string, unknown> = {};
  const dropped: string[] = [];

  for (const [key, value] of Object.entries(properties || {})) {
    if (TELEMETRY_BLOCKED_KEYS.has(key) || !allowedKeys.has(key)) {
      dropped.push(key);
      continue;
    }
    if (value === null) {
      allowed[key] = null;
    } else if (typeof value === 'number' || typeof value === 'boolean') {
      allowed[key] = value;
    } else if (typeof value === 'string') {
      if (telemetryStringLooksLikeContent(value)) { dropped.push(key); continue; }
      allowed[key] = value;
    } else if (Array.isArray(value)) {
      if (!TELEMETRY_ARRAY_KEYS.has(key) || value.length > TELEMETRY_MAX_ARRAY_LEN) { dropped.push(key); continue; }
      const items: string[] = [];
      let bad = false;
      for (const item of value) {
        if (typeof item !== 'string' || telemetryStringLooksLikeContent(item)) { bad = true; break; }
        items.push(item);
      }
      if (bad) { dropped.push(key); continue; }
      allowed[key] = items;
    } else {
      // Objects/anything else non-primitive is never a metric — drop.
      dropped.push(key);
    }
  }
  return { allowed, dropped };
}

// Environment metadata every event envelope carries, added centrally here
// rather than at each call site (a call site can't lie about appVersion/
// platform/osRelease, and it keeps that logic in exactly one place).
function buildTelemetryEnvelope(
  installId: string,
  eventName: string,
  properties: Record<string, unknown>,
): Record<string, unknown> {
  return {
    installId,
    event: eventName,
    ts: new Date().toISOString(),
    appVersion: app.getVersion(),
    platform: process.platform,
    osRelease: os.release(),
    properties,
  };
}

// Shared by the renderer IPC path (telemetry:event) and the backend's
// loopback HTTP path (startTelemetryListener below) — both funnel through
// this single consent-check → scrub → append pipeline so there's exactly one
// place that decides what reaches disk. Never throws.
function processTelemetryEvent(eventName: unknown, properties: unknown): void {
  try {
    const telemetry = store.get('telemetry') as TelemetryConsentState | undefined;
    if (!telemetry || telemetry.consent !== 'granted') return;
    if (typeof eventName !== 'string' || !eventName) return;

    const props = (properties && typeof properties === 'object') ? properties as Record<string, unknown> : {};
    const { allowed, dropped } = scrubTelemetryPayload(eventName, props);
    if (dropped.length > 0) {
      log(`[TELEMETRY] dropped unrecognized/unsafe keys for "${eventName}": ${dropped.join(', ')}`);
    }

    appendTelemetryEvent(buildTelemetryEnvelope(telemetry.installId, eventName, allowed));
  } catch (err) {
    // Never throw — telemetry failures must not affect the app.
    log(`[TELEMETRY] processTelemetryEvent failed (dropped): ${err}`);
  }
}

// ── Telemetry: pre-consent buffering ──────────────────────────────────────────
// Some events (first_launch, the day-0 app_launched, and a setup failure hit
// during the wizard's local-AI-setup screen) happen before the wizard's
// consent screen is ever reached — consent is still 'unset' at that point,
// and processTelemetryEvent above silently drops anything sent while unset.
// Buffered here in memory instead of dropped outright, and flushed by
// telemetry:set-consent once the user grants consent; a denial (or the
// wizard never being finished) discards the buffer, per the "no consent, no
// data" rule the rest of telemetry follows. Held only in memory — never
// written to disk — so it can't outlive this run of the app.
let pendingPreConsentEvents: Array<{ event: string; properties: Record<string, unknown> }> = [];

function emitConsentAwareTelemetry(eventName: string, properties: Record<string, unknown> = {}): void {
  const telemetry = store.get('telemetry') as TelemetryConsentState | undefined;
  if (!telemetry || telemetry.consent === 'unset') {
    pendingPreConsentEvents.push({ event: eventName, properties });
    return;
  }
  // Already decided (granted or denied) — processTelemetryEvent applies the
  // same consent check and drops it if denied, exactly like every other
  // post-onboarding event.
  processTelemetryEvent(eventName, properties);
}

// ── Telemetry: recording a consent decision ───────────────────────────────────
// The single place consent changes, shared by the wizard and Settings (via
// telemetry:set-consent) and the upgrade prompt below. Never throws.
function applyTelemetryConsent(value: 'granted' | 'denied'): 'granted' | 'denied' | 'unset' {
  try {
    const telemetry = ensureTelemetryIdentity();
    store.set('telemetry', { ...telemetry, consent: value });
    if (value === 'granted') {
      // Consent just resolved — replay anything minted before this point
      // (first_launch, day-0 app_launched, an early setup_failed) now that
      // there's somewhere safe for it to land.
      for (const evt of pendingPreConsentEvents) {
        processTelemetryEvent(evt.event, evt.properties);
      }
    } else {
      // Withdrawing (or never giving) consent means nothing queued should
      // survive — don't keep data staged for a send that won't happen.
      clearTelemetryQueue();
    }
    pendingPreConsentEvents = [];
    log(`[TELEMETRY] consent set to "${value}"`);
    return value;
  } catch (err) {
    log(`[TELEMETRY] set-consent failed: ${err}`);
    return 'unset';
  }
}

// ── Telemetry: one-time consent prompt for upgraders ──────────────────────────
// The wizard's consent screen only runs while setupComplete is false, so
// anyone who finished setup on a pre-telemetry build (v0.3.x) sits at 'unset'
// forever and is never asked. Ask them exactly once with the same wording,
// without re-running the wizard. The flag is set before the dialog opens, so
// quitting or crashing with it open still counts as asked. Only the explicit
// "Send" button grants; "Don't Send", Esc, and closing the dialog all resolve
// to the default-off answer.
async function promptUpgraderForTelemetryConsent(): Promise<void> {
  try {
    if (!store.get('setupComplete')) return; // new installs get the wizard's screen
    if (store.get('telemetryConsentPrompted')) return;
    const telemetry = store.get('telemetry') as TelemetryConsentState | undefined;
    if (telemetry && telemetry.consent !== 'unset') return;

    store.set('telemetryConsentPrompted', true);
    log('[TELEMETRY] showing one-time consent prompt (upgraded install, consent unset)');

    const options: Electron.MessageBoxOptions = {
      type: 'question',
      title: 'NodeBrain — Data Sharing',
      message: 'Help improve NodeBrain?',
      detail:
        'Help improve NodeBrain by sending anonymous data about features used, agents created and run, '
        + 'which integrations are connected, model provider type, error categories, and setup completion. '
        + 'Please note that this will not include personal data or any sensitive information, such as your '
        + 'prompts, agent names, file paths, message contents, or credentials. Nothing from your vault is ever sent.\n\n'
        + 'Data sharing is off by default. NodeBrain works fully offline either way.\n\n'
        + 'You can always change this in the Vault tab under Settings.',
      buttons: ["Don't Send", 'Send Anonymous Statistics'],
      // Enter, Esc, and the close button all land on "Don't Send".
      defaultId: 0,
      cancelId: 0,
      noLink: true,
    };
    const { response } = mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible()
      ? await dialog.showMessageBox(mainWindow, options)
      : await dialog.showMessageBox(options);

    applyTelemetryConsent(response === 1 ? 'granted' : 'denied');
  } catch (err) {
    log(`[TELEMETRY] upgrade consent prompt failed: ${err}`);
  }
}

// ── Telemetry: per-launch record (retention metrics) ───────────────────────────
// Local history is capped so it can never grow unbounded; only ever read to
// bound its own length, never transmitted. What ships per launch is a single
// daysSinceInstall number, which is enough for the server to derive D2/D7/D30
// without ever seeing a launch history.
const TELEMETRY_LAUNCH_HISTORY_MAX = 90;

function recordAppLaunch(telemetry: TelemetryConsentState): void {
  try {
    const history = (store.get('telemetryLaunchHistory') as string[] | undefined) ?? [];
    history.push(new Date().toISOString());
    if (history.length > TELEMETRY_LAUNCH_HISTORY_MAX) {
      history.splice(0, history.length - TELEMETRY_LAUNCH_HISTORY_MAX);
    }
    store.set('telemetryLaunchHistory', history);
  } catch (err) {
    log(`[TELEMETRY] recordAppLaunch: failed to persist launch history: ${err}`);
  }

  const daysSinceInstall = Math.floor(
    (Date.now() - new Date(telemetry.firstLaunchAt).getTime()) / (24 * 60 * 60 * 1000),
  );
  emitConsentAwareTelemetry('app_launched', { daysSinceInstall });
}

// ── Telemetry: loopback listener for the backend ──────────────────────────────
// A separate tiny HTTP server bound to 127.0.0.1, distinct from the frontend
// static-file proxy (serveStaticFrontend below) — the backend process (which
// has no access to `store` or the scrubber directly) POSTs events here and
// main re-runs consent + scrubbing before appending, so main stays the single
// writer of telemetry-queue.jsonl. Bound to an OS-assigned ephemeral port
// (0) rather than a fixed one to avoid any chance of colliding with
// BACKEND_PORT/FRONTEND_PORT/OLLAMA_PORT; the resolved port is handed to the
// backend at spawn time as an env var (see startBackend below) since main
// always starts this listener before spawning the backend.
let telemetryListenerPort: number | null = null;

function startTelemetryListener(): Promise<void> {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      if (req.method !== 'POST') {
        res.writeHead(404);
        res.end();
        return;
      }
      let body = '';
      req.on('data', (chunk) => {
        body += chunk;
        if (body.length > 64 * 1024) req.destroy(); // guard against a runaway body
      });
      req.on('end', () => {
        try {
          const parsed = JSON.parse(body || '{}') as { event?: unknown; properties?: unknown };
          processTelemetryEvent(parsed.event, parsed.properties);
        } catch (err) {
          log(`[TELEMETRY] loopback listener: bad request body: ${err}`);
        }
        try { res.writeHead(204); res.end(); } catch { /* client already gone */ }
      });
      req.on('error', () => {
        try { res.writeHead(400); res.end(); } catch { /* ignore */ }
      });
    });

    server.on('error', (err) => {
      log(`[TELEMETRY] loopback listener failed to start: ${err}`);
      telemetryListenerPort = null;
      resolve(); // never block app startup over telemetry
    });

    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      telemetryListenerPort = (addr && typeof addr === 'object') ? addr.port : null;
      log(`[TELEMETRY] loopback listener on 127.0.0.1:${telemetryListenerPort}`);
      resolve();
    });
  });
}

// ── Telemetry: transport ──────────────────────────────────────────────────────
// Starts the background sender. Synchronous and cheap — it only arms a timer;
// the first read of the queue happens a minute later, and only if consent is
// granted at that moment.
let telemetrySender: TelemetrySender | null = null;

function startTelemetryTransport(): void {
  try {
    telemetrySender = startTelemetrySender({
      queuePath: getTelemetryQueuePath(),
      isConsentGranted: () => {
        const telemetry = store.get('telemetry') as TelemetryConsentState | undefined;
        return telemetry?.consent === 'granted';
      },
      log,
      bundledConfigPath: app.isPackaged
        ? path.join(process.resourcesPath, TELEMETRY_CONFIG_FILE_NAME)
        : path.join(__dirname, '..', TELEMETRY_CONFIG_FILE_NAME),
      userConfigPath: path.join(app.getPath('userData'), TELEMETRY_CONFIG_FILE_NAME),
      isDevBuild: !app.isPackaged,
    });
  } catch (err) {
    log(`[TELEMETRY] sender failed to start: ${err}`);
  }
}

// ── Start backend ─────────────────────────────────────────────────────────────
async function startBackend(): Promise<void> {
  const vaultSecret = await getOrCreateVaultSecret();
  const telemetryIdentity = ensureTelemetryIdentity();

  const backendEntry = isDev
    ? path.join(__dirname, '../backend/src/index.ts')
    : path.join(process.resourcesPath, 'backend/dist/backend/src/index.js');

  const command = isDev
    ? (process.platform === 'win32' ? 'npx.cmd' : 'npx')
    : process.execPath;
  const args = isDev ? ['tsx', backendEntry] : [backendEntry];

  const cwd = isDev
    ? path.join(__dirname, '../backend')
    : path.join(process.resourcesPath, 'backend');

  log(`Backend command: ${command}`);
  log(`Backend entry: ${backendEntry}`);
  log(`Backend entry exists: ${fs.existsSync(backendEntry)}`);
  log(`Backend cwd: ${cwd}`);
  log(`process.execPath: ${process.execPath}`);

  // The pinned npm and node shim the built-in MCP servers run on, so they work
  // without a system Node.js install (see backend/src/mcp/nodeRuntime.ts).
  const resourcesRoot = isDev ? path.join(__dirname, '../vendor') : process.resourcesPath;
  const npxCli = isDev
    ? path.join(resourcesRoot, 'npm-runtime/node_modules/npm/bin/npx-cli.js')
    : path.join(resourcesRoot, 'npm/bin/npx-cli.js');
  const nodeShimDir = path.join(resourcesRoot, 'node-shim');
  const hasBundledNpm = fs.existsSync(npxCli);
  log(`Bundled npx: ${npxCli} (exists: ${hasBundledNpm})`);

  backendProcess = spawn(command, args, {
    env: {
      ...process.env,
      VAULT_SECRET: vaultSecret,
      PORT: String(BACKEND_PORT),
      NODE_ENV: 'production',
      ELECTRON_RUN_AS_NODE: '1',
      ELECTRON_RUN: 'true',
      ...(telemetryListenerPort && { NODEBRAIN_TELEMETRY_PORT: String(telemetryListenerPort) }),
      NODEBRAIN_FIRST_LAUNCH_AT: telemetryIdentity.firstLaunchAt,
      NODEBRAIN_AI_IN_USE: aiInUse() ? '1' : '0',
      ...(!isDev && { NODEBRAIN_DATA_DIR: path.join(app.getPath('userData'), 'data') }),
      ...(hasBundledNpm && { NODEBRAIN_NPX_CLI: npxCli, NODEBRAIN_NODE_SHIM_DIR: nodeShimDir }),
    },
    shell: false,
    // stdin/stdout/stderr as before, plus Node's private IPC channel. Files
    // the person picks for a run reach the backend only over this channel
    // (see pick-upload-file): no other program can send on it, unlike an
    // HTTP endpoint on localhost.
    stdio: ['pipe', 'pipe', 'pipe', 'ipc'],
    // On Windows this sets CREATE_NEW_PROCESS_GROUP, giving the backend its own
    // console/process group instead of implicitly sharing whatever console this
    // (GUI, normally console-less) Electron process is attached to. A console
    // control event (close/logoff/shutdown) delivered to a shared console is
    // broadcast to every process still attached to it; detaching removes the
    // backend from that blast radius. windowsHide additionally suppresses any
    // console window Windows would otherwise flash for it.
    // Trade-off: a detached child does NOT die automatically when this process
    // does. Every intentional-quit path below now calls killBackendProcess()
    // explicitly instead of relying on OS cascade — see that function.
    detached: true,
    windowsHide: true,
    cwd,
  });

  // The backend says hello once it's listening on the channel; it gets the
  // launch key and the frontend's origins in answer. Until then it refuses
  // every API request, and its health check says it's still starting.
  const started = backendProcess;
  started.on('message', (msg: unknown) => {
    if ((msg as { type?: unknown } | null)?.type === 'nodebrain:hello') sendBackendConfig(started);
  });

  backendProcess.stdout?.on('data', (data: Buffer) => log(`[Backend] ${data.toString().trim()}`));
  backendProcess.stderr?.on('data', (data: Buffer) => log(`[Backend Error] ${data.toString().trim()}`));
  backendProcess.on('exit', (code: number | null) => {
    log(`[Backend] exited with code ${code}`);
    if (code !== 0 && !isQuitting && !suppressAutoRestart) {
      log('[Backend] crashed, restarting in 3s...');
      setTimeout(() => startBackend().catch(err => log(`[Backend] restart failed: ${err}`)), 3000);
    }
  });
}

// ── Kill the backend process (and, on Windows, its process tree) ─────────────
// Now that backendProcess is spawned with detached: true, plain .kill() only
// guarantees termination of that single process — it does not cascade to the
// process group, and on Windows it never killed grandchildren (the cmd.exe /
// npx / node chain behind each MCP server) to begin with. taskkill /T walks
// the whole tree rooted at the backend's PID, which is strictly more reliable
// for the "must not survive us" requirement than a bare kill() ever was.
function killBackendProcess(): void {
  const proc = backendProcess;
  if (!proc || proc.pid == null) return;

  if (process.platform === 'win32') {
    try {
      spawnSync('taskkill', ['/pid', String(proc.pid), '/t', '/f']);
      return;
    } catch (err) {
      log(`killBackendProcess: taskkill failed, falling back to kill(): ${err}`);
    }
  } else {
    // detached:true on POSIX makes the child the leader of a new process
    // group (pgid === pid); killing -pid takes the whole group with it.
    try {
      process.kill(-proc.pid, 'SIGKILL');
      return;
    } catch {
      // Not a group leader, or already dead — fall through to a direct kill.
    }
  }

  try { proc.kill(); } catch { /* already dead */ }
}

// ── Wait for backend to be ready ──────────────────────────────────────────────
function waitForBackend(timeoutMs = 60000): Promise<void> {
  return new Promise((resolve, reject) => {
    const start = Date.now();
    let attempts = 0;
    function check() {
      attempts++;
      if (attempts % 10 === 0) {
        log(`Still waiting for backend... attempt ${attempts}`);
      }
      http.get(`http://localhost:${BACKEND_PORT}/api/health`, (res) => {
        if (res.statusCode === 200) {
          log(`Backend ready after ${attempts} attempts`);
          resolve();
        } else {
          retry();
        }
      }).on('error', () => {
        retry();
      });
    }
    function retry() {
      if (Date.now() - start > timeoutMs) {
        reject(new Error(`Backend did not start after ${attempts} attempts in ${timeoutMs}ms`));
        return;
      }
      setTimeout(check, 500);
    }
    check();
  });
}

// ── Local AI setup: download / verify / unpack / run / pull ──────────────────
function sha256File(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('error', reject);
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

function downloadWithProgress(
  url: string,
  destPath: string,
  onProgress: (received: number, total: number, bytesPerSec: number) => void,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const attempt = (currentUrl: string, redirectsLeft: number) => {
      const req = https.get(currentUrl, (res) => {
        const status = res.statusCode || 0;

        if ([301, 302, 303, 307, 308].includes(status) && res.headers.location) {
          res.resume();
          if (redirectsLeft <= 0) {
            reject(new Error('The download link redirected too many times.'));
            return;
          }
          attempt(res.headers.location, redirectsLeft - 1);
          return;
        }

        if (status !== 200) {
          res.resume();
          reject(new Error(`The download server responded with an error (status ${status}).`));
          return;
        }

        const total = parseInt(res.headers['content-length'] || '0', 10);
        let received = 0;
        let windowStart = Date.now();
        let windowStartBytes = 0;
        const file = fs.createWriteStream(destPath);

        res.on('data', (chunk: Buffer) => {
          received += chunk.length;
          const elapsed = Date.now() - windowStart;
          if (elapsed >= 250) {
            onProgress(received, total, ((received - windowStartBytes) / elapsed) * 1000);
            windowStart = Date.now();
            windowStartBytes = received;
          }
        });
        res.on('error', (err) => {
          file.close();
          fs.unlink(destPath, () => { /* ignore */ });
          reject(err);
        });

        res.pipe(file);
        file.on('finish', () => {
          onProgress(received, total || received, 0);
          file.close(() => resolve());
        });
        file.on('error', (err) => {
          fs.unlink(destPath, () => { /* ignore */ });
          reject(err);
        });
      });
      req.on('error', () => {
        reject(new Error("Couldn't connect to download the engine. Check your internet connection and try again."));
      });
    };
    attempt(url, 5);
  });
}

// Recursively looks for ollama.exe under the unpacked engine directory — the
// zip's internal layout isn't guaranteed, so we don't hardcode a subpath.
function findEnginePath(engineDir: string): string | null {
  if (!fs.existsSync(engineDir)) return null;
  const stack: string[] = [engineDir];
  while (stack.length > 0) {
    const dir = stack.pop() as string;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        stack.push(full);
      } else if (entry.isFile() && entry.name.toLowerCase() === 'ollama.exe') {
        return full;
      }
    }
  }
  return null;
}

function httpGetText(url: string, timeoutMs = 3000): Promise<{ status: number; body: string } | null> {
  return new Promise((resolve) => {
    const req = http.get(url, { timeout: timeoutMs }, (res) => {
      let body = '';
      res.on('data', (chunk) => { body += chunk; });
      res.on('end', () => resolve({ status: res.statusCode || 0, body }));
    });
    req.on('timeout', () => { req.destroy(); resolve(null); });
    req.on('error', () => resolve(null));
  });
}

async function isOllamaRunning(): Promise<boolean> {
  const res = await httpGetText(`http://127.0.0.1:${OLLAMA_PORT}/api/version`, 1500);
  return !!res && res.status === 200;
}

function waitForOllamaReady(timeoutMs = 30000): Promise<void> {
  return new Promise((resolve, reject) => {
    const start = Date.now();
    function check() {
      http.get(`http://localhost:${OLLAMA_PORT}/`, (res) => {
        let body = '';
        res.on('data', (chunk) => { body += chunk; });
        res.on('end', () => {
          if (body.includes('Ollama is running')) resolve();
          else retry();
        });
      }).on('error', retry);
    }
    function retry() {
      if (Date.now() - start > timeoutMs) {
        reject(new Error('The local AI engine did not start in time. Please try again.'));
        return;
      }
      setTimeout(check, 500);
    }
    check();
  });
}

async function ensureEngineRunning(enginePath: string, modelsDir: string): Promise<void> {
  if (await isOllamaRunning()) {
    log('Local AI engine already running on 11434 — reusing it instead of spawning a second copy.');
    return;
  }
  log(`Starting local AI engine: ${enginePath}`);
  ollamaProcess = spawn(enginePath, ['serve'], {
    windowsHide: true,
    shell: false,
    env: { ...process.env, OLLAMA_HOST: `127.0.0.1:${OLLAMA_PORT}`, OLLAMA_MODELS: modelsDir },
  });
  ollamaSpawnedByUs = true;
  ollamaProcess.stdout?.on('data', (data: Buffer) => log(`[Ollama] ${data.toString().trim()}`));
  ollamaProcess.stderr?.on('data', (data: Buffer) => log(`[Ollama Error] ${data.toString().trim()}`));
  ollamaProcess.on('exit', (code: number | null) => {
    log(`[Ollama] exited with code ${code}`);
    ollamaProcess = null;
  });
  await waitForOllamaReady(30000);
  log('Local AI engine: spawned our own instance and it is ready.');
}

// Called once at app launch (in addition to the first-run setup wizard's own
// call into ensureEngineRunning) so the engine also comes back up on every
// later launch, not just the one where the wizard ran. Probes before touching
// installation state so an already-running Ollama (ours or the user's own
// system install) is always reused rather than double-spawned. Deliberately
// not awaited by the caller — must never delay window creation.
async function startEngineAtLaunch(): Promise<void> {
  if (await isOllamaRunning()) {
    log('Local AI engine: reused existing instance already running on 11434.');
    return;
  }
  const enginePath = findEnginePath(getEngineDir());
  if (!enginePath) {
    log('Local AI engine: not installed — skipping startup (likely using a cloud provider).');
    return;
  }
  try {
    await ensureEngineRunning(enginePath, getModelsDir());
  } catch (err) {
    log(`Local AI engine: failed to start: ${err}`);
  }
}

// Streams POST /api/pull's newline-delimited JSON progress. Layer `completed`
// may be absent early (treated as 0); aggregate across all layers seen so far
// since Ollama pulls model layers one at a time within a single stream.
function pullModel(onProgress: (received: number, total: number, bytesPerSec: number) => void): Promise<void> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (err?: Error) => {
      if (settled) return;
      settled = true;
      if (err) reject(err); else resolve();
    };

    const body = JSON.stringify({ model: LOCAL_MODEL, stream: true });
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port: OLLAMA_PORT,
        path: '/api/pull',
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) },
      },
      (res) => {
        let buffer = '';
        const layerTotals = new Map<string, number>();
        const layerCompleted = new Map<string, number>();
        let windowStart = Date.now();
        let windowStartBytes = 0;

        res.setEncoding('utf8');
        res.on('data', (chunk: string) => {
          buffer += chunk;
          let idx: number;
          while ((idx = buffer.indexOf('\n')) >= 0) {
            const line = buffer.slice(0, idx).trim();
            buffer = buffer.slice(idx + 1);
            if (!line) continue;

            let obj: { status?: string; digest?: string; total?: number; completed?: number; error?: string };
            try {
              obj = JSON.parse(line);
            } catch {
              continue;
            }

            if (obj.error) {
              finish(new Error(obj.error));
              return;
            }

            if (obj.digest) {
              if (typeof obj.total === 'number') layerTotals.set(obj.digest, obj.total);
              layerCompleted.set(obj.digest, obj.completed || 0);
            }

            const totalSum = Array.from(layerTotals.values()).reduce((a, b) => a + b, 0);
            const completedSum = Array.from(layerCompleted.values()).reduce((a, b) => a + b, 0);
            const elapsed = Date.now() - windowStart;
            if (elapsed >= 250) {
              onProgress(completedSum, totalSum, ((completedSum - windowStartBytes) / elapsed) * 1000);
              windowStart = Date.now();
              windowStartBytes = completedSum;
            }

            if (obj.status === 'success') {
              onProgress(totalSum || completedSum, totalSum || completedSum, 0);
              finish();
              return;
            }
          }
        });
        res.on('end', () => finish());
        res.on('error', (err) => finish(err));
      },
    );
    req.on('error', () => finish(new Error("Couldn't reach the local AI engine to download the model.")));
    req.write(body);
    req.end();
  });
}

// ── Serve static frontend ─────────────────────────────────────────────────────
function serveStaticFrontend(): Promise<void> {
  return new Promise((resolve) => {
    if (isDev) { resolve(); return; }

    const frontendPath = path.join(process.resourcesPath, 'frontend/dist');
    log(`Serving frontend from: ${frontendPath}`);
    log(`Frontend dist exists: ${fs.existsSync(frontendPath)}`);

    const rawBackendUrl = (store.get('backendUrl') as string | undefined) || 'http://localhost:3001';
    let backendHost: string;
    let backendProxyPort: number;
    try {
      const parsed = new URL(rawBackendUrl);
      backendHost = parsed.hostname || '127.0.0.1';
      backendProxyPort = parseInt(parsed.port, 10) || BACKEND_PORT;
    } catch {
      backendHost = '127.0.0.1';
      backendProxyPort = BACKEND_PORT;
    }
    log(`Proxy target: ${backendHost}:${backendProxyPort}`);

    // The launch key only ever goes to a backend on this computer.
    const backendIsLocal = backendHost === 'localhost' || backendHost === '127.0.0.1';

    const server = http.createServer((req, res) => {
      // Only requests addressed to this server by its own name: a web page
      // that points its hostname at 127.0.0.1 (DNS rebinding) sends another Host.
      const host = String(req.headers.host ?? '').toLowerCase();
      if (host !== `localhost:${port}` && host !== `127.0.0.1:${port}`) {
        res.writeHead(403, { 'Content-Type': 'text/plain' });
        res.end('Forbidden');
        return;
      }
      if (req.url?.startsWith('/api')) {
        // Forwarded as sent. The app's own page carries the launch key, put on
        // its requests by Electron (attachApiKeyToAppRequests), so anything
        // else that calls this port gets no further than it would at the
        // backend's. A backend elsewhere (Servers page) never gets the key.
        const headers: http.OutgoingHttpHeaders = { ...req.headers, host: `${backendHost}:${backendProxyPort}` };
        if (!backendIsLocal) delete headers[API_KEY_HEADER];
        const proxyReq = http.request(
          {
            hostname: backendHost,
            port: backendProxyPort,
            path: req.url,
            method: req.method,
            headers,
          },
          (proxyRes) => {
            res.writeHead(proxyRes.statusCode ?? 200, proxyRes.headers);
            res.flushHeaders();
            proxyRes.pipe(res);
          },
        );
        proxyReq.on('error', () => {
          if (!res.headersSent) {
            res.writeHead(502, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ success: false, error: 'backend not ready' }));
          }
        });
        req.pipe(proxyReq);
        return;
      }

      const rawUrl = req.url === '/' ? '/index.html' : (req.url ?? '/index.html');
      const decodedUrl = decodeURIComponent(rawUrl.split('?')[0].split('#')[0]);
      
      let filePath: string;
      
      // Reject path traversal attempts and null bytes
      if (decodedUrl.includes('..') || decodedUrl.includes('\0')) {
        filePath = path.join(frontendPath, 'index.html');
      } else {
        const resolvedFrontend = path.resolve(frontendPath);
        const candidate = path.resolve(resolvedFrontend, '.' + decodedUrl);
        
        // Strict containment check
        if (candidate === resolvedFrontend || candidate.startsWith(resolvedFrontend + path.sep)) {
          filePath = candidate;
        } else {
          filePath = path.join(frontendPath, 'index.html');
        }
      }
      
      if (!fs.existsSync(filePath)) {
        const requestedExt = path.extname(decodedUrl);
        if (requestedExt) {
          res.writeHead(404, { 'Content-Type': 'text/plain' });
          res.end('Not found');
          return;
        }
        filePath = path.join(frontendPath, 'index.html');
      }
      const ext = path.extname(filePath);
      const mimeTypes: Record<string, string> = {
        '.html': 'text/html',
        '.js': 'application/javascript',
        '.css': 'text/css',
        '.png': 'image/png',
        '.svg': 'image/svg+xml',
        '.ico': 'image/x-icon',
        '.wasm': 'application/wasm',
      };
      const contentType = mimeTypes[ext] ?? 'application/octet-stream';
      fs.readFile(filePath, (err, data) => {
        if (err) { res.writeHead(404, { 'Content-Type': 'text/plain' }); res.end('Not found'); return; }
        res.writeHead(200, { 'Content-Type': contentType });
        res.end(data);
      });
    });

    let port = FRONTEND_PORT;

    function tryListen() {
      server.removeAllListeners('error');
      server.listen(port, '127.0.0.1', () => {
        ACTIVE_FRONTEND_PORT = port;
        log(`Frontend server running at http://localhost:${ACTIVE_FRONTEND_PORT}`);
        resolve();
      });
      server.on('error', (err: NodeJS.ErrnoException) => {
        if (err.code === 'EADDRINUSE') {
          log(`Port ${port} in use, trying ${port + 1}`);
          port += 1;
          tryListen();
        } else {
          log(`Frontend server error: ${err.message}`);
          resolve();
        }
      });
    }

    tryListen();
  });
}

// ── Auto updater ──────────────────────────────────────────────────────────────
function setupAutoUpdater(): void {
  if (isDev) return;
  // Only check for updates if current version has a published release with latest.yml
try {
  autoUpdater.checkForUpdatesAndNotify().catch(err => {
    log(`Auto-update check skipped: ${err.message?.split('\n')[0]}`);
  });
} catch (err) {
  log(`Auto-updater init failed: ${err}`);
}
  autoUpdater.on('update-available', () => {
    log('Update available — downloading...');
  });
  autoUpdater.on('update-downloaded', () => {
    log('Update downloaded');
    dialog.showMessageBox({
      type: 'info',
      title: 'Update Ready',
      message: 'A new version of NodeBrain has been downloaded. Restart to apply the update.',
      buttons: ['Restart Now', 'Later'],
    }).then((result: MessageBoxReturnValue) => {
      if (result.response === 0) autoUpdater.quitAndInstall();
    });
  });
}

// ── Create window ─────────────────────────────────────────────────────────────
async function createWindow(): Promise<void> {
  log('createWindow called');

  const iconPath = isDev
    ? path.join(__dirname, '../electron/assets/icon.ico')
    : path.join(process.resourcesPath, 'electron/assets/icon.ico');

  mainWindow = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 960,
    minHeight: 600,
    icon: iconPath,
    title: 'NodeBrain',
    backgroundColor: '#0a0a0f',
    frame: false,
    titleBarStyle: 'hidden',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
    show: false,
  });

  log('BrowserWindow created');

  // ── Renderer error capture ────────────────────────────────────────────────
  // Local logging only. Catches the failure modes that never reach the main
  // process's exception handlers: a dead render process, a hung renderer, a
  // failed asset load, or a blank/black window from a renderer-side throw.
  mainWindow.webContents.on('render-process-gone', (_event, details) => {
    if (details.reason === 'clean-exit') return;
    log(`[RENDERER] render-process-gone — reason: ${details.reason}, exitCode: ${details.exitCode}`);
  });

  mainWindow.webContents.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
    // -3 is ERR_ABORTED — fired for superseded/cancelled navigations, which the
    // backend-recovery poller below triggers routinely. Not a real failure.
    if (errorCode === -3) return;
    log(`[RENDERER] did-fail-load — code: ${errorCode}, desc: "${errorDescription}", url: ${validatedURL}, mainFrame: ${isMainFrame}`);
  });

  let unresponsiveSince = 0;
  mainWindow.webContents.on('unresponsive', () => {
    unresponsiveSince = Date.now();
    log('[RENDERER] unresponsive — window stopped responding to input');
  });
  mainWindow.webContents.on('responsive', () => {
    const downFor = unresponsiveSince ? `${Date.now() - unresponsiveSince}ms` : 'unknown duration';
    log(`[RENDERER] responsive again — was unresponsive for ${downFor}`);
    unresponsiveSince = 0;
  });

  // Renderer-side console.error output. The window only ever runs our own
  // bundled app, so error-level volume is low; this is a backstop for throws
  // that the window.onerror / React error-boundary path doesn't already wrap.
  mainWindow.webContents.on('console-message', (event) => {
    if (event.level !== 'error') return;
    const where = event.sourceId ? ` (${event.sourceId}:${event.lineNumber})` : '';
    log(`[RENDERER console.error] ${event.message}${where}`);
  });

  const isFirstRun = !store.get('setupComplete');
  log(`isFirstRun: ${isFirstRun}`);

  mainWindow.once('ready-to-show', () => {
    log('ready-to-show fired');
    mainWindow?.show();
  });

  setTimeout(() => {
    if (mainWindow && !mainWindow.isVisible()) {
      log('Force showing window after timeout');
      mainWindow.show();
    }
  }, 4000);

  if (isFirstRun) {
    const wizardPath = isDev
      ? path.join(__dirname, '../electron/wizard/index.html')
      : path.join(process.resourcesPath, 'electron/wizard/index.html');
    log(`Loading wizard from: ${wizardPath}`);
    log(`Wizard exists: ${fs.existsSync(wizardPath)}`);
    await mainWindow.loadFile(wizardPath);
    log('Wizard loaded');
  } else {
    // Show a backend-independent splash immediately instead of leaving the
    // window invisible for the full waitForBackend() wait (previously 24-56s).
    const splashPath = isDev
      ? path.join(__dirname, '../electron/splash/index.html')
      : path.join(process.resourcesPath, 'electron/splash/index.html');
    log(`Loading splash from: ${splashPath}`);
    await mainWindow.loadFile(splashPath);
    mainWindow.show();
    log('Splash shown');

    log('Waiting for backend...');
    try {
      await waitForBackend(120000);
      log(`Loading frontend at http://localhost:${ACTIVE_FRONTEND_PORT}`);
      await mainWindow.loadURL(`http://localhost:${ACTIVE_FRONTEND_PORT}`);
      log('Frontend loaded');
    } catch (err) {
      log(`Backend wait failed: ${err}`);
      // Backend is still coming up — show a waiting page and recover automatically once it's ready
      await mainWindow.loadURL(
        `data:text/html,<body style="background:#0a0a0f;color:#e2e8f0;font-family:sans-serif;padding:40px">` +
        `<h2>NodeBrain is still starting…</h2>` +
        `<p>The backend is taking longer than usual. The app will load automatically once it's ready.</p>` +
        `<p style="color:#94a3b8;font-size:0.875rem">If this persists, check the log at AppData/Roaming/NodeBrain/nodebrain-log.txt</p></body>`
      );
      log('Backend wait timed out — starting recovery poller');
      const recoveryInterval = setInterval(() => {
        http.get(`http://localhost:${BACKEND_PORT}/api/health`, (res) => {
          if (res.statusCode === 200) {
            clearInterval(recoveryInterval);
            log('Backend became ready after wait timeout — loading app');
            if (mainWindow && !mainWindow.isDestroyed()) {
              mainWindow.loadURL(`http://localhost:${ACTIVE_FRONTEND_PORT}`)
                .catch(e => log(`Recovery loadURL failed: ${e}`));
            }
          }
        }).on('error', () => { /* backend not yet ready */ });
      }, 2000);
    }
  }

  mainWindow.on('close', (e: Electron.Event) => {
    e.preventDefault();
    mainWindow?.hide();
  });
}

// ── Quit ──────────────────────────────────────────────────────────────────────
// Tray Quit is the app's real exit path (closing the window only hides it).
// Child processes die first and synchronously, exactly as before, so nothing
// below can leave them running. Then one capped telemetry send, so a short
// first session from someone who never relaunches isn't stuck on disk forever.
// It returns immediately when consent isn't granted or the queue is empty.
const TELEMETRY_QUIT_FLUSH_TIMEOUT_MS = 2000;
let quitStarted = false;

async function quitFromTray(): Promise<void> {
  if (quitStarted) return;
  quitStarted = true;
  // Must precede the kill: the backend's exit handler auto-restarts it on a
  // non-zero exit unless we're quitting, and we now stay alive for the flush.
  isQuitting = true;
  killBackendProcess();
  if (ollamaSpawnedByUs) ollamaProcess?.kill();
  // Look gone immediately; the flush happens out of sight.
  mainWindow?.hide();
  try { tray?.destroy(); } catch { /* ignore */ }
  tray = null;
  try {
    await telemetrySender?.flushBeforeQuit(TELEMETRY_QUIT_FLUSH_TIMEOUT_MS);
  } catch (err) {
    log(`[TELEMETRY] quit flush threw: ${err}`);
  }
  app.exit(0);
}

// ── System tray ───────────────────────────────────────────────────────────────
function createTray(): void {
  const trayIconPath = isDev
    ? path.join(__dirname, '../electron/assets/tray-icon.png')
    : path.join(process.resourcesPath, 'electron/assets/tray-icon.png');

  const icon = nativeImage.createFromPath(trayIconPath);
  tray = new Tray(icon.isEmpty() ? nativeImage.createEmpty() : icon);

  const contextMenu = Menu.buildFromTemplate([
    { label: 'Open NodeBrain', click: () => { mainWindow?.show(); } },
    {
      label: 'Restart Backend',
      click: () => {
        suppressAutoRestart = true;
        killBackendProcess();
        setTimeout(() => {
          startBackend().catch(console.error).finally(() => { suppressAutoRestart = false; });
        }, 500);
      },
    },
    { type: 'separator' },
    { label: 'Quit', click: () => { void quitFromTray(); } },
  ]);

  tray.setToolTip('NodeBrain');
  tray.setContextMenu(contextMenu);
  tray.on('double-click', () => { mainWindow?.show(); });
}

// ── IPC handlers ─────────────────────────────────────────────────────────────
function registerIpcHandlers(): void {
  ipcMain.handle('is-first-run', () => !store.get('setupComplete'));

  ipcMain.handle('complete-setup', () => {
    store.set('setupComplete', true);
    log('Setup marked complete');
  });

  // ── Telemetry ────────────────────────────────────────────────────────────
  // Every branch is wrapped so a telemetry failure can never surface to (or
  // affect) the app.
  ipcMain.handle('telemetry:get-consent', () => {
    try {
      return ensureTelemetryIdentity().consent;
    } catch {
      return 'unset';
    }
  });

  ipcMain.handle('telemetry:set-consent', (_event: Electron.IpcMainInvokeEvent, consent: unknown) => {
    return applyTelemetryConsent(consent === 'granted' ? 'granted' : 'denied');
  });

  ipcMain.handle('telemetry:event', (_event: Electron.IpcMainInvokeEvent, eventName: unknown, properties: unknown) => {
    processTelemetryEvent(eventName, properties);
  });

  ipcMain.handle('select-folder', async () => {
    const result = await dialog.showOpenDialog(mainWindow!, {
      properties: ['openDirectory'],
      title: 'Select folder for filesystem access',
    });
    return result.canceled ? null : result.filePaths[0];
  });

  // The run form's "Choose file" for a step that attaches a file. The path
// the person picks never goes to the page: it goes to the backend over the
// private IPC channel set up when this process started it, and the page
// gets back only a single-use token and the file's name. The run is started
// with the token (backend/src/replay/pickedFiles.ts).
const PICK_FILE_WAIT_MS = 10_000;

function registerPickedFile(filePath: string): Promise<{ token: string; name: string } | { error: string }> {
  const proc = backendProcess;
  const unavailable = { error: "NodeBrain's background service isn't answering, so the file can't be used. Restart NodeBrain and try again." };
  if (!proc || !proc.connected || typeof proc.send !== 'function') return Promise.resolve(unavailable);
  const id = crypto.randomUUID();
  return new Promise((resolve) => {
    const done = (value: { token: string; name: string } | { error: string }) => {
      clearTimeout(timer);
      proc.off('message', onMessage);
      resolve(value);
    };
    const onMessage = (msg: unknown) => {
      const m = msg as { type?: string; id?: string; ok?: boolean; token?: unknown; name?: unknown; error?: unknown } | null;
      if (!m || m.type !== 'nodebrain:pick-file:result' || m.id !== id) return;
      if (m.ok && typeof m.token === 'string' && typeof m.name === 'string') done({ token: m.token, name: m.name });
      else done({ error: typeof m.error === 'string' ? m.error : "That file can't be used. Choose another one." });
    };
    const timer = setTimeout(() => done(unavailable), PICK_FILE_WAIT_MS);
    proc.on('message', onMessage);
    try {
      proc.send({ type: 'nodebrain:pick-file', id, path: filePath });
    } catch {
      done(unavailable);
    }
  });
}

ipcMain.handle('pick-upload-file', async (_event: Electron.IpcMainInvokeEvent, accept: unknown) => {
  const result = await dialog.showOpenDialog(mainWindow!, {
    title: 'Choose the file to attach',
    properties: ['openFile'],
    // Advisory: what the page's file box says it takes. The site decides.
    filters: filtersForAccept(typeof accept === 'string' ? accept.slice(0, 1000) : undefined),
  });
  if (result.canceled || !result.filePaths[0]) return { canceled: true };
  return registerPickedFile(result.filePaths[0]);
});

// A spreadsheet batch's sheet and the folder its files are in: the same
// handover as a picked file. The path goes to the backend on the private
// channel (backend/src/batch/pickedPaths.ts); the page gets a token and the name.
function registerBatchPath(kind: 'sheet' | 'folder', chosen: string): Promise<{ token: string; name: string } | { error: string }> {
  const proc = backendProcess;
  const unavailable = { error: "NodeBrain's background service isn't answering, so this can't be used. Restart NodeBrain and try again." };
  if (!proc || !proc.connected || typeof proc.send !== 'function') return Promise.resolve(unavailable);
  const id = crypto.randomUUID();
  return new Promise((resolve) => {
    const done = (value: { token: string; name: string } | { error: string }) => {
      clearTimeout(timer);
      proc.off('message', onMessage);
      resolve(value);
    };
    const onMessage = (msg: unknown) => {
      const m = msg as { type?: string; id?: string; ok?: boolean; token?: unknown; name?: unknown; error?: unknown } | null;
      if (!m || m.type !== 'nodebrain:pick-batch-path:result' || m.id !== id) return;
      if (m.ok && typeof m.token === 'string' && typeof m.name === 'string') done({ token: m.token, name: m.name });
      else done({ error: typeof m.error === 'string' ? m.error : "That can't be used. Choose another one." });
    };
    const timer = setTimeout(() => done(unavailable), PICK_FILE_WAIT_MS);
    proc.on('message', onMessage);
    try {
      proc.send({ type: 'nodebrain:pick-batch-path', id, kind, path: chosen });
    } catch {
      done(unavailable);
    }
  });
}

ipcMain.handle('pick-batch-sheet', async () => {
  const result = await dialog.showOpenDialog(mainWindow!, {
    title: 'Choose the spreadsheet',
    properties: ['openFile'],
    // .xls is listed so it can be turned down with a way forward, not hidden.
    filters: [{ name: 'Spreadsheets', extensions: ['xlsx', 'csv', 'xls'] }, { name: 'All files', extensions: ['*'] }],
  });
  if (result.canceled || !result.filePaths[0]) return { canceled: true };
  return registerBatchPath('sheet', result.filePaths[0]);
});

ipcMain.handle('pick-batch-folder', async () => {
  const result = await dialog.showOpenDialog(mainWindow!, {
    title: 'Choose the folder the files are in',
    properties: ['openDirectory'],
  });
  if (result.canceled || !result.filePaths[0]) return { canceled: true };
  return registerBatchPath('folder', result.filePaths[0]);
});

ipcMain.handle('get-app-version', () => app.getVersion());

  // Renderer-side global error hooks (window.onerror, unhandledrejection, and
  // the React error boundary) forward here so their details land in
  // nodebrain-log.txt. Local logging only — never transmitted.
  ipcMain.handle('log-renderer-error', (_event, payload: unknown) => {
    const p = (payload && typeof payload === 'object') ? payload as Record<string, unknown> : {};
    const kind = typeof p.kind === 'string' ? p.kind : 'error';
    const message = typeof p.message === 'string' ? p.message : String(p.message ?? '(no message)');
    const stack = typeof p.stack === 'string' && p.stack ? `\n${p.stack}` : '';
    const source = typeof p.source === 'string' && p.source ? ` @ ${p.source}` : '';
    log(`[RENDERER ${kind}] ${message}${source}${stack}`);
  });

  ipcMain.handle('test-api-key', async (_event: Electron.IpcMainInvokeEvent, provider: string, key: string) => {
    const baseURLs: Record<string, string> = {
      openai: 'https://api.openai.com/v1/models',
      anthropic: 'https://api.anthropic.com/v1/models',
      groq: 'https://api.groq.com/openai/v1/models',
    };
    const url = baseURLs[provider];
    if (!url) return { success: true };
    try {
      const headers: Record<string, string> = provider === 'anthropic'
        ? { 'x-api-key': key, 'anthropic-version': '2023-06-01' }
        : { Authorization: `Bearer ${key}` };
      const res = await fetch(url, { headers });
      return { success: res.ok };
    } catch {
      return { success: false };
    }
  });

  ipcMain.handle('save-credential', async (_event: Electron.IpcMainInvokeEvent, payload: unknown) => {
    try {
      await waitForBackend(30000);
    } catch {
      log('save-credential: backend did not become ready in time');
      return { success: false, error: "Couldn't reach NodeBrain's backend." };
    }

    try {
      const res = await fetch(`http://localhost:${BACKEND_PORT}/api/credentials`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', [API_KEY_HEADER]: API_KEY },
        body: JSON.stringify(payload),
      });
      if (!res.ok) {
        const text = await res.text().catch(() => '');
        log(`save-credential: backend responded ${res.status}: ${text}`);
        return { success: false, error: `Backend responded with ${res.status}` };
      }
      log('save-credential: credential saved');
      return { success: true };
    } catch (err) {
      log(`save-credential: request failed: ${err}`);
      return { success: false, error: String(err) };
    }
  });

  ipcMain.handle('reset-all-data', async () => {
    log('reset-all-data: starting');
    killBackendProcess();
    await new Promise(r => setTimeout(r, 500));

    const dataDir = path.join(app.getPath('userData'), 'data');
    try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch (err) { log(`reset-all-data: rmSync failed: ${err}`); }

    try {
      const keytar = await import('keytar');
      const keytarLib = ('default' in keytar) ? (keytar as any).default : keytar;
      await keytarLib.deletePassword('NodeBrain', 'vault-secret');
    } catch { /* ignore */ }

    // A reset is still the same install for retention purposes — it's not a
    // new user — but consent does not survive a wipe: someone deliberately
    // erasing their data shouldn't come back to find they're silently still
    // opted in. Capture identity before store.clear() wipes it, then restore
    // it with consent forced back to 'unset'.
    const preservedTelemetry = store.get('telemetry') as TelemetryConsentState | undefined;

    try { store.clear(); } catch { /* ignore */ }

    try {
      store.set('telemetry', {
        installId: preservedTelemetry?.installId ?? crypto.randomUUID(),
        firstLaunchAt: preservedTelemetry?.firstLaunchAt ?? new Date().toISOString(),
        consent: 'unset',
      });
    } catch { /* ignore */ }
    clearTelemetryQueue();

    app.relaunch();
    app.exit(0);
  });

  ipcMain.handle('get-launch-on-startup', () => app.getLoginItemSettings().openAtLogin);

  ipcMain.handle('set-launch-on-startup', (_event: Electron.IpcMainInvokeEvent, enabled: boolean) => {
    app.setLoginItemSettings({ openAtLogin: enabled });
    return app.getLoginItemSettings().openAtLogin;
  });

  ipcMain.handle('window-minimize', () => { mainWindow?.minimize(); });
  ipcMain.handle('window-maximize', () => {
    if (mainWindow?.isMaximized()) mainWindow.unmaximize();
    else mainWindow?.maximize();
  });
  ipcMain.handle('window-close', () => { mainWindow?.hide(); });
  // The recorder, a run and a discard all close the site's browser window.
  // Windows then activates whatever was behind it, which is often not
  // NodeBrain. Going topmost for a moment puts NodeBrain above the other
  // windows; dropping it straight away leaves it an ordinary window.
  // Measured on Windows 11 (2026-11): this raises the window, but Windows
  // doesn't let a background app take keyboard focus, so the window that
  // Windows activated keeps it until the person clicks in NodeBrain.
  ipcMain.handle('window-bring-to-front', () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.setAlwaysOnTop(true);
    mainWindow.focus();
    mainWindow.setAlwaysOnTop(false);
  });

  ipcMain.handle('get-ai-mode', () => store.get('aiMode') ?? null);

  // Records the choice and tells the running backend, so turning AI on
  // starts its background downloads now rather than at the next launch.
  ipcMain.handle('set-ai-mode', async (_event: Electron.IpcMainInvokeEvent, mode: unknown) => {
    if (mode !== 'assistant' && mode !== 'none') return { success: false };
    store.set('aiMode', mode);
    log(`AI mode set to ${mode}`);
    try {
      await fetch(`http://localhost:${BACKEND_PORT}/api/ai-mode`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', [API_KEY_HEADER]: API_KEY },
        body: JSON.stringify({ mode }),
      });
    } catch (err) {
      log(`set-ai-mode: backend not told (${err}); it picks the mode up at next launch`);
    }
    return { success: true };
  });

  ipcMain.handle('is_onboarding_complete', () => store.get('onboardingComplete') ?? false);

  ipcMain.handle('complete_onboarding', () => {
    store.set('onboardingComplete', true);
  });

  ipcMain.handle('get-backend-url', () => {
    return (store.get('backendUrl') as string | undefined) || 'http://localhost:3001';
  });

  ipcMain.handle('set-backend-url', (_event: Electron.IpcMainInvokeEvent, url: string) => {
    store.set('backendUrl', url || 'http://localhost:3001');
  });

  ipcMain.handle('start-local-setup', async (event: Electron.IpcMainInvokeEvent) => {
    const sender = event.sender;
    const emit = (fn: string, ...args: unknown[]) => {
      if (!sender.isDestroyed()) sender.send('local-setup-event', { fn, args });
    };

    const engineDir = getEngineDir();
    const modelsDir = getModelsDir();
    try {
      fs.mkdirSync(engineDir, { recursive: true });
      fs.mkdirSync(modelsDir, { recursive: true });
    } catch (err) {
      log(`start-local-setup: could not create data folders: ${err}`);
      emit('setSetupFailed', 'engine', "Couldn't create the folders needed for setup. Please try again.");
      emitConsentAwareTelemetry('setup_failed', { stage: 'engine', reasonCode: 'folder_create_failed' });
      return { success: false };
    }

    let enginePath = findEnginePath(engineDir);

    if (!enginePath) {
      const zipPath = path.join(app.getPath('temp'), `nodebrain-ollama-engine-${OLLAMA_ENGINE.version}.zip`);

      log(`start-local-setup: downloading engine from ${OLLAMA_ENGINE.url}`);
      try {
        await downloadWithProgress(OLLAMA_ENGINE.url, zipPath, (received, total, bytesPerSec) => {
          emit('setStepProgress', 'engine', received, total || OLLAMA_ENGINE.sizeBytes, bytesPerSec);
        });
      } catch (err) {
        log(`start-local-setup: engine download failed: ${err}`);
        emit('setSetupFailed', 'engine', "Couldn't download the engine. Check your internet connection and try again.");
        emitConsentAwareTelemetry('setup_failed', { stage: 'engine', reasonCode: 'download_failed' });
        return { success: false };
      }

      let actualHash: string;
      try {
        actualHash = await sha256File(zipPath);
      } catch (err) {
        log(`start-local-setup: hashing the download failed: ${err}`);
        try { fs.unlinkSync(zipPath); } catch { /* ignore */ }
        emit('setSetupFailed', 'engine', "Couldn't verify the downloaded file. Please try again.");
        emitConsentAwareTelemetry('setup_failed', { stage: 'engine', reasonCode: 'checksum_failed' });
        return { success: false };
      }

      // Case-insensitive on purpose: hex hashes are case-insensitive, and a
      // case mismatch must never cause a false rejection of a good download.
      if (actualHash.toLowerCase() !== OLLAMA_ENGINE.sha256.toLowerCase()) {
        log(`start-local-setup: SHA256 mismatch — expected ${OLLAMA_ENGINE.sha256}, got ${actualHash}`);
        try { fs.unlinkSync(zipPath); } catch { /* ignore */ }
        emit('setSetupFailed', 'engine', "The downloaded file didn't match what we expected, so it was deleted for safety. Please try again.");
        emitConsentAwareTelemetry('setup_failed', { stage: 'engine', reasonCode: 'checksum_mismatch' });
        return { success: false };
      }

      log('start-local-setup: engine verified, unpacking...');
      try {
        await extractZip(zipPath, { dir: engineDir });
        fs.unlinkSync(zipPath);
      } catch (err) {
        log(`start-local-setup: unzip failed: ${err}`);
        emit('setSetupFailed', 'engine', "Couldn't unpack the engine. Please try again.");
        emitConsentAwareTelemetry('setup_failed', { stage: 'engine', reasonCode: 'unzip_failed' });
        return { success: false };
      }

      enginePath = findEnginePath(engineDir);
      if (!enginePath) {
        log('start-local-setup: ollama.exe not found after unpacking');
        emit('setSetupFailed', 'engine', "The engine didn't unpack as expected. Please try again.");
        emitConsentAwareTelemetry('setup_failed', { stage: 'engine', reasonCode: 'unzip_failed' });
        return { success: false };
      }
    } else {
      log(`start-local-setup: engine already present at ${enginePath}, skipping download`);
    }

    emit('setStepComplete', 'engine');

    try {
      await ensureEngineRunning(enginePath, modelsDir);
    } catch (err) {
      log(`start-local-setup: engine failed to start: ${err}`);
      emit('setSetupFailed', 'engine', 'The local AI engine failed to start. Please try again.');
      emitConsentAwareTelemetry('setup_failed', { stage: 'engine', reasonCode: 'spawn_failed' });
      return { success: false };
    }

    log(`start-local-setup: pulling model ${LOCAL_MODEL}`);
    try {
      await pullModel((received, total, bytesPerSec) => {
        emit('setStepProgress', 'model', received, total, bytesPerSec);
      });
    } catch (err) {
      log(`start-local-setup: model pull failed: ${err}`);
      emit('setSetupFailed', 'model', "Couldn't download the AI model. Check your internet connection and try again.");
      emitConsentAwareTelemetry('setup_failed', { stage: 'model', reasonCode: 'pull_failed' });
      return { success: false };
    }

    emit('setStepComplete', 'model');
    emit('setSetupComplete');
    return { success: true };
  });

  ipcMain.handle('check-existing-ollama', async () => {
    const version = await httpGetText(`http://127.0.0.1:${OLLAMA_PORT}/api/version`, 1500);
    if (!version || version.status !== 200) {
      return { running: false, hasModel: false };
    }
    const tags = await httpGetText(`http://127.0.0.1:${OLLAMA_PORT}/api/tags`, 1500);
    let hasModel = false;
    if (tags && tags.status === 200) {
      try {
        const parsed = JSON.parse(tags.body);
        hasModel = Array.isArray(parsed.models) && parsed.models.length > 0;
      } catch { /* ignore */ }
    }
    return { running: true, hasModel };
  });

  ipcMain.handle('load-main-app', async () => {
    log('load-main-app called');
    try {
      await waitForBackend(120000);
      log(`Loading main app at http://localhost:${ACTIVE_FRONTEND_PORT}`);
      await mainWindow?.loadURL(`http://localhost:${ACTIVE_FRONTEND_PORT}`);
      log('Main app loaded');
    } catch (err) {
      log(`load-main-app failed: ${err}`);
    }
  });
}

ipcMain.handle('open-external', (_event, url: string) => {
  let protocol: string;
  try {
    protocol = new URL(url).protocol;
  } catch {
    log(`open-external rejected (malformed URL): ${url}`);
    return;
  }
  if (protocol !== 'http:' && protocol !== 'https:') {
    log(`open-external rejected (disallowed scheme "${protocol}"): ${url}`);
    return;
  }
  const { shell } = require('electron');
  shell.openExternal(url);
});

// ── Second instance handler ───────────────────────────────────────────────────
app.on('second-instance', () => {
  if (mainWindow) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  }
});

// ── Power/session diagnostics ─────────────────────────────────────────────────
// Purely observational — records suspend/resume/lock/shutdown events to
// nodebrain-log.txt so a backend death can be correlated against them after
// the fact. 'user-did-become-active' / 'user-did-resign-active' are
// macOS-only; registering them is harmless on other platforms since Electron
// simply never emits events it doesn't support.
function registerPowerMonitorListeners(): void {
  powerMonitor.on('suspend', () => log('[POWER] suspend'));
  powerMonitor.on('resume', () => log('[POWER] resume'));
  powerMonitor.on('lock-screen', () => log('[POWER] lock-screen'));
  powerMonitor.on('unlock-screen', () => log('[POWER] unlock-screen'));
  powerMonitor.on('shutdown', () => log('[POWER] shutdown'));
  powerMonitor.on('user-did-become-active', () => log('[POWER] user-did-become-active'));
  powerMonitor.on('user-did-resign-active', () => log('[POWER] user-did-resign-active'));
}

// ── App lifecycle ─────────────────────────────────────────────────────────────

app.whenReady().then(async () => {
  process.env.ELECTRON_DISABLE_SECURITY_WARNINGS = 'true';
  log('App ready');
  recordAppLaunch(ensureTelemetryIdentity());
  await startTelemetryListener();
  registerPowerMonitorListeners();
  registerIpcHandlers();
  log('IPC handlers registered');
  await serveStaticFrontend();
  log('Frontend server ready');
  attachApiKeyToAppRequests();
  await startBackend();
  log('Backend started');
  startEngineAtLaunch().catch((err) => log(`Local AI engine: unexpected error: ${err}`));
  createTray();
  log('Tray created');
  Menu.setApplicationMenu(null);
  await createWindow();
  log('Window created');
  // Not awaited: the dialog waits on the user, startup shouldn't. The sender's
  // first flush is a minute out and re-checks consent when it runs.
  void promptUpgraderForTelemetryConsent();
  setupAutoUpdater();
  startTelemetryTransport();
});

app.on('window-all-closed', () => {
  // Stay in tray
});

app.on('before-quit', () => {
  isQuitting = true;
  telemetrySender?.stop();
  killBackendProcess();
  if (ollamaSpawnedByUs) ollamaProcess?.kill();
});

app.on('activate', () => {
  mainWindow?.show();
});