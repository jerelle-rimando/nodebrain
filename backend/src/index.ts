import 'dotenv/config';
import rateLimit from 'express-rate-limit';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import express from 'express';
import cors from 'cors';
import { initDb, getDataDir } from './db/database';
import { reconcileOrphanedTasks } from './db/taskRepository';
import { reconcileOrphanedAgents, repairInvalidAgentModels } from './db/agentRepository';
import { startScheduler } from './scheduler/scheduler';
import { initRag, preloadEmbeddingModel } from './rag/ragEngine';
import { initializeToolRegistry, connectDeferredServers } from './mcp/toolRegistry';
import { disconnectAll } from './mcp/mcpClient';
import { initVaultKey } from './vault/credentialVault';
import agentRouter from './routes/agents';
import { taskRouter, logsRouter } from './routes/tasks';
import credentialRouter from './routes/credentials';
import chatRouter from './routes/chat';
import eventsRouter from './routes/events';
import integrationsRouter from './routes/integrations';
import { parseNaturalSchedule } from './utils/parseSchedule';
import { AVAILABLE_MODELS, DEFAULT_MODELS, resolveDefaultProvider } from './agents/agentEngine';
import { getLocalEngineStatus } from './agents/localEngine';
import mcpServersRouter from './routes/mcpServers';
import agentConnectionsRouter from './routes/agentConnections';
import analyticsRouter from './routes/analytics';
import telemetryRouter from './routes/telemetry';
import recordingsRouter from './routes/recordings';
import { workflowRunsRouter } from './routes/workflowRuns';
import { workflowsRouter } from './routes/workflows';
import { batchesRouter } from './routes/batches';
import { batchesPausedAtStartup, reconcileBatchRows } from './db/batchRepository';
import { rewriteResultsAfterRestart } from './replay/batchRunner';
import { listenForBatchPaths } from './batch/pickedPaths';
import { reconcileOrphanedRuns } from './db/workflowRepository';
import { removeLeftoverCopies } from './replay/finalPicture';
import { listenForPickedFiles } from './replay/pickedFiles';
import { hostGuard, originGuard, keyGuard, isAllowedOrigin, isConfigured, listenForAppConfig, loopbackBindHost, setPort } from './security/apiGuard';
import { registerTelemetrySubscribers } from './telemetry/subscribers';
import { emitUsageSnapshot } from './telemetry/usageSnapshot';

// Windows: the MCP SDK only sets windowsHide when it detects Electron
// (via 'type' in process). This backend runs as a standalone Node process,
// so that check fails and a cmd.exe window flashes on every MCP server spawn.
// Mimicking Electron's process.type here flips windowsHide on. Verified
// side-effect-free in this process (no live consumer reads process.type
// except the `debug` package, which checks === 'renderer').
if (process.platform === 'win32') {
  (process as any).type = 'browser';
}

// ── Fatal error capture (backend process) ───────────────────────────────────
// The Electron main process already captures our stderr line-by-line into
// nodebrain-log.txt, but process.exit() can truncate a final async console
// write, so the reason gets lost. fs.writeSync(2, …) is synchronous — the
// parent always receives the detail before the pipe closes. Local logging
// only; nothing here is transmitted.
function writeFatalToStderr(context: string, err: unknown): void {
  const detail = err instanceof Error ? (err.stack ?? err.message) : String(err);
  try {
    fs.writeSync(2, `[Backend Fatal] ${context}: ${detail}\n`);
  } catch {
    console.error(`[Backend Fatal] ${context}:`, err); // last resort (async)
  }
}

process.on('uncaughtException', (err) => {
  writeFatalToStderr('uncaughtException', err);
  process.exit(1);
});

process.on('unhandledRejection', (reason) => {
  // Log but keep serving — a stray rejection shouldn't kill the backend and
  // trigger a user-visible restart. Change to process.exit(1) to make it fatal.
  writeFatalToStderr('unhandledRejection', reason);
});

const PORT = Number(process.env.PORT) || 3001;
// This computer only: a NODEBRAIN_BIND_HOST that isn't loopback is ignored.
const BIND_HOST = loopbackBindHost(process.env.NODEBRAIN_BIND_HOST);
setPort(PORT);

// Whether the person uses AI, as Electron knew it when it started this
// process ('0': chose no AI, or hasn't chosen yet). Unset (dev, older
// Electron) keeps the old behaviour. When it's off, boot downloads nothing:
// the embedding model and the web-search tool wait until AI is turned on.
let aiInUse = process.env.NODEBRAIN_AI_IN_USE !== '0';
let aiWorkStarted = false;
function startAiBackgroundWork(): void {
  if (aiWorkStarted) return;
  aiWorkStarted = true;
  connectDeferredServers().catch(err => console.warn('[ToolRegistry] Deferred servers failed:', err));
  preloadEmbeddingModel().catch(err => console.warn('[RAG] Embedding model failed to load:', (err as Error).message ?? err));
}
const app = express();

// Only NodeBrain's own app may use the API (security/apiGuard.ts): the right
// Host, no page or the app's own page, and the launch key.
app.use(hostGuard);
app.use(originGuard);
app.use(cors({
  origin(origin, callback) {
    callback(null, !origin || isAllowedOrigin(origin));
  },
  credentials: true,
}));
app.use(keyGuard);
app.use(express.json());

// Not ready until the app has handed over the launch key (packaged builds):
// Electron waits for this before showing the app, so the page never meets a
// backend that would refuse it.
app.get('/api/health', (_req, res) => {
  if (!isConfigured()) {
    res.status(503).json({ success: false, data: { status: 'starting' } });
    return;
  }
  res.json({ success: true, data: { status: 'ok', timestamp: new Date().toISOString() } });
});

// Electron tells the backend when the person turns AI on (or off) after
// this process started, e.g. by choosing it in the first-run wizard.
app.post('/api/ai-mode', (req, res) => {
  const mode = (req.body ?? {}).mode;
  if (mode !== 'assistant' && mode !== 'none') {
    res.status(400).json({ success: false, error: 'mode must be assistant or none' });
    return;
  }
  aiInUse = mode === 'assistant';
  if (aiInUse) startAiBackgroundWork();
  res.json({ success: true, data: { aiInUse } });
});

app.get('/api/models', (_req, res) => {
  res.json({ success: true, data: AVAILABLE_MODELS });
});

// Whether the bundled local engine + model are installed. The frontend uses
// this to seed its default provider/model (local when available, else cloud).
app.get('/api/models/local', async (_req, res) => {
  try {
    res.json({ success: true, data: await getLocalEngineStatus() });
  } catch (err) {
    res.status(500).json({ success: false, error: String(err) });
  }
});

// The provider/model a newly created agent should get when nothing more
// specific applies: local engine when available, otherwise the first cloud
// provider that has a stored credential (openai when none do — ollama is left
// out of the list so "no local, no key" doesn't resolve to a dead local pick).
app.get('/api/models/default', async (_req, res) => {
  try {
    const { provider } = await resolveDefaultProvider(
      ['openai', 'anthropic', 'groq', 'gemini', 'mistral', 'together', 'fireworks'],
    );
    res.json({ success: true, data: { provider, model: DEFAULT_MODELS[provider] } });
  } catch (err) {
    res.status(500).json({ success: false, error: String(err) });
  }
});

app.get('/api/schedule/parse', (req, res) => {
  const { input } = req.query as { input?: string };
  if (!input) return res.status(400).json({ success: false, error: 'input required' });
  const result = parseNaturalSchedule(input);
  res.json({ success: true, data: result });
});

const limiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 100,
  message: { success: false, error: 'Too many requests, please try again later.' },
});

app.use('/api/agents', agentRouter);
app.use('/api/tasks', taskRouter);
app.use('/api/logs', logsRouter);
app.use('/api/credentials', credentialRouter);
app.use('/api/chat', chatRouter);
app.use('/api/events', eventsRouter);
app.use('/api/integrations', limiter, integrationsRouter);
app.use('/api/mcp-servers', mcpServersRouter);
app.use('/api/agent-connections', agentConnectionsRouter);
app.use('/api/analytics', analyticsRouter);
app.use('/api/telemetry', telemetryRouter);
app.use('/api/recordings', recordingsRouter);
app.use('/api', workflowRunsRouter);
app.use('/api', workflowsRouter);
app.use('/api', batchesRouter);

async function main() {
  try {
    if (!process.env.VAULT_SECRET) {
      const secret = crypto.randomBytes(32).toString('hex');
      process.env.VAULT_SECRET = secret;

      const envPath = path.resolve(process.cwd(), '.env');
      let envContents = '';
      try {
        envContents = fs.readFileSync(envPath, 'utf8');
      } catch {
        // .env doesn't exist yet — appendFileSync will create it
      }

      if (/^VAULT_SECRET=/m.test(envContents)) {
        // Line exists but dotenv didn't populate it (blank or invalid value)
        console.warn(
          '⚠️ VAULT_SECRET is defined in .env but was not loaded — check for a blank or invalid value. ' +
          'Credentials encrypted in this session will not survive a restart until it is fixed.'
        );
      } else {
        const line = envContents.length > 0 ? `\nVAULT_SECRET=${secret}\n` : `VAULT_SECRET=${secret}\n`;
        fs.appendFileSync(envPath, line, 'utf8');
        console.log(`✅ VAULT_SECRET generated and written to ${envPath}`);
      }
    }

    // Cache the raw vault secret and remove it from process.env here — before initDb(),
    // startScheduler(), or initializeToolRegistry() runs. This is the proven-safe point:
    // VAULT_SECRET is guaranteed present (generated above if missing), nothing has been
    // spawned yet, and no MCP server can inherit it from the environment after this line.
    // NODEBRAIN_DATA_DIR is deleted for the same reason; database.ts and ragEngine.ts
    // already captured it into module-level constants at import time.
    initVaultKey();
    delete process.env.NODEBRAIN_DATA_DIR;

    // Files picked in the app arrive from Electron main on the IPC channel
    // it opened when it started this process (replay/pickedFiles.ts). There
    // is no HTTP way in for a path.
    if (!listenForPickedFiles()) console.log('ℹ️  No app channel: choosing files for a run needs the NodeBrain app');
    // A batch's spreadsheet and folder, the same way (batch/pickedPaths.ts).
    listenForBatchPaths();
    // The launch key and the app's own origin, on the same channel.
    listenForAppConfig();

    // /api/health has no DB/scheduler/vault dependency beyond what's already
    // done above, so open the port here — before await initDb() — instead of
    // after. Electron's readiness poll can then succeed as soon as the process
    // is alive, without waiting on DB init. Nothing else can reach the server
    // before that poll succeeds (the frontend isn't loaded until it does), so
    // no other route is exposed to a pre-initDb() request in practice.
    app.listen(PORT, BIND_HOST, () => {
      console.log(`\n🧠 NodeBrain backend running at http://${BIND_HOST}:${PORT}`);
      console.log(`📡 SSE events at http://localhost:${PORT}/api/events`);
      console.log(`💾 SQLite database at ./data/nodebrain.db\n`);
    });

    await initDb();
    console.log('✅ Database ready');

    // Reconcile state left behind by an unclean shutdown (e.g. the backend
    // dying with STATUS_CONTROL_C_EXIT). Runs before anything else touches
    // tasks/agents, so any row still 'running' here is necessarily orphaned.
    const orphanedTasks = reconcileOrphanedTasks();
    const orphanedAgents = reconcileOrphanedAgents();
    // Batch rows first: a row cut off mid-run becomes 'unsure' (never run
    // again by itself) before its run is marked as interrupted below.
    const unsureRows = reconcileBatchRows();
    if (unsureRows > 0) console.log(`♻️  Marked ${unsureRows} spreadsheet row(s) unsure: NodeBrain closed while they ran`);
    void rewriteResultsAfterRestart(batchesPausedAtStartup()).catch(() => {});
    const orphanedRuns = reconcileOrphanedRuns();
    if (orphanedRuns > 0) console.log(`♻️  Marked ${orphanedRuns} workflow run(s) interrupted by the last shutdown`);
    // Page copies for final pictures that a shutdown left on disk.
    const leftoverCopies = removeLeftoverCopies(path.join(getDataDir(), 'workflow-runs'));
    if (leftoverCopies > 0) console.log(`🧹 Deleted ${leftoverCopies} leftover page cop${leftoverCopies === 1 ? 'y' : 'ies'} from workflow runs`);
    if (orphanedTasks > 0 || orphanedAgents > 0) {
      console.log(`♻️  Reconciled ${orphanedTasks} orphaned task(s) and ${orphanedAgents} orphaned agent(s) left running from a previous shutdown`);
    } else {
      console.log('✅ No orphaned tasks or agents from a previous shutdown');
    }

    const repairedModels = repairInvalidAgentModels();
    if (repairedModels > 0) {
      console.log(`🔧 Repaired ${repairedModels} agent(s) with an unrecognized model`);
    }

    startScheduler();
    console.log('✅ Scheduler ready');

    registerTelemetrySubscribers();

    // A few minutes after startup, not immediately — snapshot collection
    // shouldn't compete with the slow boot path above (DB init, scheduler,
    // tool registry, RAG). One-shot per process lifetime, which is also one
    // per app launch since this only runs through main().
    setTimeout(() => {
      emitUsageSnapshot().catch((err) => console.warn('[Telemetry] usage snapshot failed:', err));
    }, 3 * 60 * 1000);

    initializeToolRegistry({ deferCredentialFree: !aiInUse })
      .then(() => console.log('✅ Tool registry ready'))
      .catch(err => console.warn('[ToolRegistry] Failed to initialize:', err));

    initRag(aiInUse)
      .then(() => console.log(aiInUse ? '✅ RAG engine ready' : '✅ RAG index ready (embedding model loads when first needed)'))
      .catch(err => console.warn('[RAG] Failed to initialize:', (err as Error).message ?? err));

  } catch (err) {
    writeFatalToStderr('fatal error during startup', err);
    process.exit(1);
  }
}

main().catch((err) => {
  writeFatalToStderr('unhandled error in main()', err);
  process.exit(1);
});

process.on('SIGINT', async () => {
  console.log('\nShutting down NodeBrain...');
  try {
    await disconnectAll();
  } catch (e) {
    console.error('Error during shutdown:', e);
  }
  process.exit(0);
});

// SIGTERM, SIGHUP, and SIGBREAK previously had no listener at all, so Node's
// default disposition (silent termination) applied and none of them left any
// trace in the log. On Windows, SIGHUP is how Node surfaces
// CTRL_CLOSE_EVENT / CTRL_LOGOFF_EVENT / CTRL_SHUTDOWN_EVENT and SIGBREAK is
// CTRL_BREAK_EVENT — exactly the console-control-event family suspected of
// causing the unexplained STATUS_CONTROL_C_EXIT deaths. If one of these fires
// and this log line appears before the process disappears, that confirms a
// signal reached the process (and, for SIGHUP/SIGBREAK, narrows the cause to
// a console-control event). If the backend still dies with no line at all,
// that rules signals out entirely and confirms it's a direct TerminateProcess
// call, which no in-process handler can intercept.
// Logged synchronously (writeFatalToStderr uses fs.writeSync) and exits
// immediately without awaiting async cleanup — Windows gives very little grace
// period for SIGHUP/SIGBREAK before force-killing, so a slow async shutdown
// could easily lose the very log line this exists to capture.
function handleTerminationSignal(signal: NodeJS.Signals): void {
  writeFatalToStderr(`received ${signal}`, `process received ${signal} — exiting`);
  process.exit(0);
}

process.on('SIGTERM', () => handleTerminationSignal('SIGTERM'));
process.on('SIGHUP', () => handleTerminationSignal('SIGHUP'));
process.on('SIGBREAK', () => handleTerminationSignal('SIGBREAK'));

export default app;