import { Router, Request, Response } from 'express';
import { z } from 'zod';
import { getWorkflowById, getRunsByWorkflow, getFieldsByWorkflow, getRunById, getSiteAgentById } from '../db/workflowRepository';
import { fileFieldFacts } from '../workflows/runPlan';
import { startRun, cancelRun, getRunDetail, isRunActive, markRunBrowserShown, RunStartError } from '../replay/replayEngine';
import { resolveTakeControl, listTakeControlRequests } from '../browser/takeControl';
import { raiseSiteWindow } from '../browser/raiseWindow';
import { featureUsed } from '../telemetry/workflowStats';
import {
  repairStatus, stoppedScreenshot, finalScreenshot, startRepair, cancelRepair, releaseRun, markOptional, takeStoppedPicture,
  doByHand, runSkips, RepairError,
} from '../replay/repair';

// Replaying saved workflows. A run starts here and goes on in the
// background; progress arrives on /api/events as run:started, run:step and
// run:finished, and a pause for the person as browser:take_control_needed.
export const workflowRunsRouter = Router();

// A file input's value is never a path: a token from the app's file picker
// (Electron main registered the path on the backend's private channel), or
// "the person attaches it" (Attach it later). A plain string for a file input is refused by
// startRun, whoever sends it (the form, the chat, anything local).
const fileChoice = z.union([
  z.object({ fileToken: z.string().min(1).max(200) }).strict(),
  z.object({ attachMyself: z.literal(true) }).strict(),
]);

const startSchema = z.object({
  inputs: z.record(z.string(), z.union([z.string().max(10_000), fileChoice])).default({}),
  trigger: z.enum(['manual', 'chat', 'schedule']).default('manual'),
});

// GET /api/workflows/:id/inputs → what the run asks for (never recorded secret values)
workflowRunsRouter.get('/workflows/:id/inputs', (req: Request, res: Response) => {
  if (!getWorkflowById(req.params.id)) {
    res.status(404).json({ success: false, error: "That workflow doesn't exist anymore." });
    return;
  }
  const files = fileFieldFacts(req.params.id);
  const fields = getFieldsByWorkflow(req.params.id).map((f) => ({
    key: f.key, label: f.label, kind: f.kind, secret: f.secret, required: f.required,
    recordedValue: f.secret || f.kind === 'file' ? undefined : f.recordedValue,
    ...(f.choices && !f.secret ? { choices: f.choices } : {}),
    ...(files.get(f.id) ?? {}),
  }));
  res.json({ success: true, data: fields });
});

// POST /api/workflows/:id/runs { inputs: { [fieldKey]: value } } → the new run
workflowRunsRouter.post('/workflows/:id/runs', (req: Request, res: Response) => {
  const parsed = startSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ success: false, error: 'The values for this run were not in the expected shape.' });
    return;
  }
  try {
    const run = startRun(req.params.id, parsed.data.inputs, parsed.data.trigger);
    res.status(201).json({ success: true, data: run });
  } catch (err) {
    if (err instanceof RunStartError) {
      res.status(400).json({ success: false, error: err.message });
      return;
    }
    console.error('[workflow-runs] start failed:', err instanceof Error ? err.message : err);
    res.status(500).json({ success: false, error: "The workflow couldn't start." });
  }
});

workflowRunsRouter.get('/workflows/:id/runs', (req: Request, res: Response) => {
  res.json({ success: true, data: getRunsByWorkflow(req.params.id) });
});

// GET /api/workflow-runs/:id → { run, steps, active, repair? }
workflowRunsRouter.get('/workflow-runs/:id', (req: Request, res: Response) => {
  const detail = getRunDetail(req.params.id);
  if (!detail) {
    res.status(404).json({ success: false, error: "That run doesn't exist." });
    return;
  }
  res.json({ success: true, data: {
    ...detail, active: isRunActive(req.params.id), repair: repairStatus(req.params.id), skips: runSkips(req.params.id),
  } });
});

// The picture taken where the run stopped.
workflowRunsRouter.get('/workflow-runs/:id/screenshot', (req: Request, res: Response) => {
  const file = stoppedScreenshot(req.params.id);
  if (!file) {
    res.status(404).json({ success: false, error: 'There is no picture for this run.' });
    return;
  }
  res.sendFile(file);
});

// The picture of the page as it stood when the run ended.
workflowRunsRouter.get('/workflow-runs/:id/final-picture', (req: Request, res: Response) => {
  const file = finalScreenshot(req.params.id);
  if (!file) {
    res.status(404).json({ success: false, error: 'There is no picture for this run.' });
    return;
  }
  res.sendFile(file);
});

// "Show me where it is": the browser comes forward (or opens, if the run's
// window has closed) with a pill asking the person to point at the element.
workflowRunsRouter.post('/workflow-runs/:id/repair', async (req: Request, res: Response) => {
  try {
    await startRepair(req.params.id);
    res.json({ success: true, data: repairStatus(req.params.id) ?? null });
  } catch (err) {
    if (err instanceof RepairError) {
      res.status(400).json({ success: false, error: err.message });
      return;
    }
    console.error('[workflow-runs] repair failed to start:', err instanceof Error ? err.message : err);
    res.status(500).json({ success: false, error: "Couldn't start fixing this step." });
  }
});

// "Show the page": the picture of where a waiting run stopped, taken now
// with its window brought forward.
workflowRunsRouter.post('/workflow-runs/:id/picture', async (req: Request, res: Response) => {
  try {
    await takeStoppedPicture(req.params.id);
    res.json({ success: true, data: repairStatus(req.params.id) ?? null });
  } catch (err) {
    if (err instanceof RepairError) {
      res.status(400).json({ success: false, error: err.message });
      return;
    }
    console.error('[workflow-runs] picture failed:', err instanceof Error ? err.message : err);
    res.status(500).json({ success: false, error: "Couldn't take a picture of the page." });
  }
});

// "This doesn't always appear": the stopped step becomes optional. A run
// still waiting skips it and carries on.
workflowRunsRouter.post('/workflow-runs/:id/optional', (req: Request, res: Response) => {
  try {
    markOptional(req.params.id);
    res.json({ success: true, data: repairStatus(req.params.id) ?? null });
  } catch (err) {
    if (err instanceof RepairError) {
      res.status(400).json({ success: false, error: err.message });
      return;
    }
    console.error('[workflow-runs] marking optional failed:', err instanceof Error ? err.message : err);
    res.status(500).json({ success: false, error: "Couldn't save that. Nothing was changed." });
  }
});

// "I'll do this step myself": a step that was found but couldn't be clicked
// or typed into. The waiting run hands its window over (Take Control) and
// carries on from the next step on Done.
workflowRunsRouter.post('/workflow-runs/:id/by-hand', (req: Request, res: Response) => {
  try {
    doByHand(req.params.id);
    res.json({ success: true, data: repairStatus(req.params.id) ?? null });
  } catch (err) {
    if (err instanceof RepairError) {
      res.status(400).json({ success: false, error: err.message });
      return;
    }
    console.error('[workflow-runs] hand-over failed:', err instanceof Error ? err.message : err);
    res.status(500).json({ success: false, error: "Couldn't hand the browser over." });
  }
});

workflowRunsRouter.post('/workflow-runs/:id/repair/cancel', (req: Request, res: Response) => {
  if (!cancelRepair(req.params.id)) {
    res.status(404).json({ success: false, error: "Nothing is being fixed for this run." });
    return;
  }
  res.json({ success: true, data: { runId: req.params.id } });
});

// "Fix it later": a run waiting for a repair closes its window and ends.
workflowRunsRouter.post('/workflow-runs/:id/release', (req: Request, res: Response) => {
  if (!releaseRun(req.params.id)) {
    res.status(404).json({ success: false, error: "This run isn't waiting for you." });
    return;
  }
  res.json({ success: true, data: { runId: req.params.id } });
});

workflowRunsRouter.post('/workflow-runs/:id/cancel', (req: Request, res: Response) => {
  if (!cancelRun(req.params.id)) {
    res.status(404).json({ success: false, error: "That run isn't going right now." });
    return;
  }
  res.json({ success: true, data: { runId: req.params.id } });
});

// "Watch this run": brings the run's window to the front.
workflowRunsRouter.post('/workflow-runs/:id/raise', async (req: Request, res: Response) => {
  const run = getRunById(req.params.id);
  const site = run ? getSiteAgentById(run.siteAgentId) : null;
  if (!run || !site || !isRunActive(run.id)) {
    res.status(404).json({ success: false, error: "This run's browser window isn't open." });
    return;
  }
  if (!(await raiseSiteWindow(site))) {
    res.status(409).json({ success: false, error: "Couldn't bring the browser window forward. Look for it on your taskbar." });
    return;
  }
  markRunBrowserShown(run.id);
  featureUsed('watch_run');
  res.json({ success: true, data: { runId: run.id } });
});

// Take Control, for runs and (once the agent engine uses this module) tasks.
workflowRunsRouter.get('/take-control', (_req: Request, res: Response) => {
  res.json({ success: true, data: listTakeControlRequests() });
});

// POST /api/take-control/:requestId { done } — done: the person finished in
// the browser; false: they want the run to stop.
workflowRunsRouter.post('/take-control/:requestId', (req: Request, res: Response) => {
  const { done } = (req.body ?? {}) as { done?: unknown };
  if (typeof done !== 'boolean') {
    res.status(400).json({ success: false, error: 'Say whether you are done (true) or want to stop (false).' });
    return;
  }
  if (!resolveTakeControl(req.params.requestId, done)) {
    res.status(404).json({ success: false, error: 'That pause has already ended.' });
    return;
  }
  res.json({ success: true, data: { requestId: req.params.requestId, done } });
});
