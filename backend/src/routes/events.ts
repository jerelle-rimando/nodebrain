import { Router, Request, Response } from 'express';
import { agentEvents } from '../agents/agentEngine';
import { recorderEvents } from '../recorder/recordingSession';
import { replayEvents } from '../replay/replayEngine';
import { takeControlEvents } from '../browser/takeControl';
import type { TaskLog, Task, Agent } from '../../shared-types';

const router = Router();

// Keep well under the page's watchdog (STALL_TIMEOUT_MS, 40 s) so a missed
// beat or two never trips it.
const HEARTBEAT_INTERVAL_MS = 15_000;

// GET /api/events — SSE stream for real-time updates
router.get('/', (req: Request, res: Response) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.flushHeaders();
  // Small SSE writes (e.g. single chat tokens) can otherwise sit in the
  // kernel's Nagle buffer waiting to coalesce or for a delayed ACK, which
  // produces bursty, stuttering streaming instead of a smooth per-token flow.
  res.socket?.setNoDelay(true);

  const sendEvent = (event: string, data: unknown) => {
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  };

  // A heartbeat every 15 s keeps the connection alive. It's a named event,
  // not an SSE comment, because comments never reach the page's JavaScript:
  // the page's watchdog (frontend/src/utils/liveStream.ts) needs to see it to
  // tell a quiet stream from a dead one.
  const heartbeat = setInterval(() => {
    res.write('event: heartbeat\ndata: {}\n\n');
  }, HEARTBEAT_INTERVAL_MS);

  const onLog = (log: TaskLog) => sendEvent('log', log);
  const onTaskStart = (task: Task) => sendEvent('task:start', task);
  const onTaskComplete = (task: Task) => sendEvent('task:complete', task);
  const onTaskFailed = (task: Task) => sendEvent('task:failed', task);
  const onTaskCancelled = (task: Task) => sendEvent('task:cancelled', task);
  const onApprovalNeeded = (payload: unknown) => sendEvent('tool:approval_needed', payload);
  const onAgentCreated = (agent: Agent) => sendEvent('agent:created', agent);
  const onAgentUpdated = (agent: Agent) => sendEvent('agent:updated', agent);
  const onAgentDeleted = (payload: { id: string }) => sendEvent('agent:deleted', payload);

  agentEvents.on('log', onLog);
  agentEvents.on('task:start', onTaskStart);
  agentEvents.on('task:complete', onTaskComplete);
  agentEvents.on('task:failed', onTaskFailed);
  agentEvents.on('task:cancelled', onTaskCancelled);
  agentEvents.on('tool:approval_needed', onApprovalNeeded);
  agentEvents.on('agent:created', onAgentCreated);
  agentEvents.on('agent:updated', onAgentUpdated);
  agentEvents.on('agent:deleted', onAgentDeleted);

  // Workflow recorder (backend/src/recorder/recordingSession.ts).
  const recorderListeners: Array<[string, (payload: unknown) => void]> = [
    'recording:step', 'recording:finished', 'recording:saved', 'recording:discarded', 'recording:browser_closed',
  ].map((name) => [name, (payload: unknown) => sendEvent(name, payload)]);
  for (const [name, fn] of recorderListeners) recorderEvents.on(name, fn);

  // Workflow runs (backend/src/replay/replayEngine.ts) and Take Control pauses.
  const replayListeners: Array<[string, (payload: unknown) => void]> = [
    'run:started', 'run:step', 'run:finished',
  ].map((name) => [name, (payload: unknown) => sendEvent(name, payload)]);
  for (const [name, fn] of replayListeners) replayEvents.on(name, fn);
  const takeControlListeners: Array<[string, (payload: unknown) => void]> = [
    'browser:take_control_needed', 'browser:take_control_resolved',
  ].map((name) => [name, (payload: unknown) => sendEvent(name, payload)]);
  for (const [name, fn] of takeControlListeners) takeControlEvents.on(name, fn);

  req.on('close', () => {
    clearInterval(heartbeat);
    agentEvents.off('log', onLog);
    agentEvents.off('task:start', onTaskStart);
    agentEvents.off('task:complete', onTaskComplete);
    agentEvents.off('task:failed', onTaskFailed);
    agentEvents.off('task:cancelled', onTaskCancelled);
    agentEvents.off('tool:approval_needed', onApprovalNeeded);
    agentEvents.off('agent:created', onAgentCreated);
    agentEvents.off('agent:updated', onAgentUpdated);
    agentEvents.off('agent:deleted', onAgentDeleted);
    for (const [name, fn] of recorderListeners) recorderEvents.off(name, fn);
    for (const [name, fn] of replayListeners) replayEvents.off(name, fn);
    for (const [name, fn] of takeControlListeners) takeControlEvents.off(name, fn);
  });
});

export default router;
