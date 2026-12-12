import type { WorkflowRunStatus } from '@shared/types';

// Pure helpers for the run form and run view. No React here.

// "11 details and 1 file", "1 detail", "2 files". No file part when there
// are no file boxes.
export function manualCount(details: number, files: number): string {
  const d = `${details} ${details === 1 ? 'detail' : 'details'}`;
  const f = `${files} ${files === 1 ? 'file' : 'files'}`;
  if (!files) return d;
  if (!details) return f;
  return `${d} and ${f}`;
}

// The line under a workflow's name: "demoqa.com · 26 steps · last ran 20
// minutes ago".
export function runSubtitle(form: { workflow: { siteKey: string; siteName: string; stepCount: number }; lastRun?: { startedAt: string } },
                            now = Date.now()): string {
  const parts = [form.workflow.siteKey || form.workflow.siteName];
  parts.push(`${form.workflow.stepCount} ${form.workflow.stepCount === 1 ? 'step' : 'steps'}`);
  if (form.lastRun) {
    const ago = timeAgo(form.lastRun.startedAt, now);
    parts.push(/ago$|^just now$/.test(ago) ? `last ran ${ago}` : `last ran on ${ago}`);
  } else {
    parts.push("hasn't run yet");
  }
  return parts.filter(Boolean).join(' · ');
}

export function timeAgo(iso: string, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - new Date(iso).getTime()) / 1000));
  if (s < 60) return 'just now';
  const m = Math.round(s / 60);
  if (m < 60) return `${m} minute${m === 1 ? '' : 's'} ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} hour${h === 1 ? '' : 's'} ago`;
  const d = Math.round(h / 24);
  if (d < 7) return `${d} day${d === 1 ? '' : 's'} ago`;
  return new Date(iso).toLocaleDateString(undefined, { dateStyle: 'medium' });
}

export const STATUS_WORDS: Record<WorkflowRunStatus, string> = {
  pending: 'Starting',
  running: 'Running',
  completed: 'Finished',
  completed_with_skips: 'Finished — steps left out',
  completed_with_fixes: 'Finished — you fixed steps',
  failed: "Didn't finish",
  cancelled: 'Stopped',
  needs_attention: 'Stopped — needs you',
};

export const STATUS_TONE: Record<WorkflowRunStatus, string> = {
  pending: 'text-brain-text-dim',
  running: 'text-brain-accent',
  completed: 'text-brain-success',
  completed_with_skips: 'text-brain-warning',
  completed_with_fixes: 'text-brain-warning',
  failed: 'text-brain-error',
  cancelled: 'text-brain-text-dim',
  needs_attention: 'text-brain-warning',
};
