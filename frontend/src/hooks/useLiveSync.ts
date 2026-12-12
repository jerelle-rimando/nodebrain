import { useEffect } from 'react';
import { useStore } from '../stores/appStore';
import type { ToolApprovalRequest, TakeControlRequest } from '../stores/appStore';
import type { TaskLog, Task, Agent, RecordingStatus, WorkflowRun } from '@shared/types';
import { api } from '../utils/api';
import { startLiveStream } from '../utils/liveStream';

// When the site's browser window closes (Done, discard, a run ending), the
// person should land back on NodeBrain rather than whatever window was behind
// the browser. Desktop app only; a no-op in a plain browser tab.
function bringAppForward(): void {
  (window as any).electronAPI?.bringToFront?.().catch(() => {});
}

const store = () => useStore.getState();

const handlers: Record<string, (data: string) => void> = {
  'log': (d) => store().addLog(JSON.parse(d) as TaskLog),
  'task:start': (d) => store().addTask(JSON.parse(d) as Task),
  'task:complete': (d) => store().updateTask(JSON.parse(d) as Task),
  'task:failed': (d) => store().updateTask(JSON.parse(d) as Task),
  'task:cancelled': (d) => store().updateTask(JSON.parse(d) as Task),
  'tool:approval_needed': (d) => store().addPendingApproval(JSON.parse(d) as ToolApprovalRequest),
  'browser:take_control_needed': (d) => store().addPendingTakeControl(JSON.parse(d) as TakeControlRequest),
  // Also fires when the run is stopped while waiting, so the dialog closes.
  'browser:take_control_resolved': (d) => {
    const { requestId } = JSON.parse(d) as { requestId: string };
    store().removePendingTakeControl(requestId);
  },
  'agent:created': (d) => store().addAgent(JSON.parse(d) as Agent),
  'agent:updated': (d) => store().updateAgent(JSON.parse(d) as Agent),
  'agent:deleted': (d) => store().removeAgent((JSON.parse(d) as { id: string }).id),

  // Workflow recorder: Done on the pill (or closing the recording
  // window) brings up the review screen; save or discard clears it.
  'recording:finished': (d) => {
    const status = JSON.parse(d) as RecordingStatus;
    if (status.state === 'review') store().setRecordingReview(status);
    bringAppForward();
  },
  'recording:browser_closed': (d) => {
    const status = JSON.parse(d) as RecordingStatus;
    // Closing the window counts as Done; the review screen still lets
    // the person discard.
    api.finishRecording(status.id)
      .then((s) => { if (s.state === 'review') store().setRecordingReview(s); })
      .catch(() => {});
  },
  'recording:saved': (d) => {
    clearReview(d);
    store().noteWorkflowsChanged();
  },
  'recording:discarded': (d) => {
    clearReview(d);
    bringAppForward();
  },

  // A run's browser opens minimized so the person can do something
  // else meanwhile; its end only pulls NodeBrain forward when that
  // window came up during the run (and so was covering it). Scheduled
  // runs never do.
  'run:finished': (d) => {
    const run = JSON.parse(d) as WorkflowRun | undefined;
    if (run && run.trigger !== 'schedule' && run.browserShown) bringAppForward();
  },
};

function clearReview(d: string): void {
  const { id } = JSON.parse(d) as RecordingStatus;
  if (store().recordingReview?.id === id) store().setRecordingReview(null);
}

export function useLiveSync() {
  useEffect(() => startLiveStream({
    url: '/api/events',
    handlers,
    setConnected: (connected) => store().setBackendConnected(connected),
  }), []);
}
