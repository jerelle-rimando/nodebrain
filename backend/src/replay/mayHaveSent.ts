import type { WorkflowRun, WorkflowStep } from '../../shared-types';
import { getCurrentSteps, getRunSteps, getStepsByVersion } from '../db/workflowRepository';
import { submitLike } from './repair';

// Could a stopped run have sent this row to the site already? A spreadsheet
// row whose run failed after the form went in must not be run again by
// itself (demoqa: Submit works, then closing the summary fails; running the
// row again would submit it twice). So it comes back unsure, like a row cut
// off by NodeBrain closing, and the person says what happened.
//
// A step counts as one that may have sent the form when:
//   - repair.ts submitLike says so: a click on something named Submit, Save,
//     Confirm, Pay, Order, Send, Apply, Finish, Place…, an <input
//     type=submit>, or Enter pressed (Enter in a box sends most forms);
//   - or, when it was recorded, it took the browser to another page, opened a
//     new tab or window, or brought up a browser dialog;
//   - or it's a click on a button or a link at all, unless its name says it
//     only moves around or closes something (Close, Cancel, Back, Menu…).
//     "Next" and "Continue" count: many sites save each page of a wizard.
// Typing, ticking, choosing from a list, clicking into a box, opening a
// dropdown and attaching a file never count.
//
// The run "got to" every step it has a record for, and the step it stopped
// at. Any counting step up to and including that one → it may have sent.
// When NodeBrain can't tell how far the run got (a step it recorded isn't in
// the workflow any more), that's treated as "may have sent" too.

const ONLY_MOVES = /^(close|cancel|back|go back|previous|prev|menu|open menu|dismiss|show more|show less|learn more|more|less|expand|collapse|choose files?|browse|x|×|✕)$/i;
const BUTTONS = new Set(['button', 'link', 'menuitem', 'tab']);

export function mayHaveSent(step: WorkflowStep): boolean {
  if (submitLike(step)) return true;
  if (step.action !== 'click') return false;
  if (step.signals.some((s) => s.name === 'navigation' || s.name === 'popup' || s.name === 'dialog')) return true;
  const fp = step.fingerprint;
  const buttonLike = BUTTONS.has(fp.role ?? '') || fp.tag === 'button' || fp.tag === 'a'
    || (fp.tag === 'input' && ['button', 'image'].includes(fp.inputType ?? ''));
  if (!buttonLike) return false;
  const name = (fp.name ?? fp.label ?? '').replace(/\s+/g, ' ').trim();
  return !ONLY_MOVES.test(name);
}

export type SentVerdict =
  | { sent: false }
  | { sent: true; step: WorkflowStep; steps: WorkflowStep[] } // the last step that may have sent it
  | { sent: true; step?: undefined; steps?: undefined }; // can't tell how far it got

export function sentBeforeStop(run: WorkflowRun): SentVerdict {
  const reached = new Set(getRunSteps(run.id).map((r) => r.stepKey));
  if (run.failedStepKey) reached.add(run.failedStepKey);
  if (reached.size === 0) return { sent: false }; // no step began: nothing went to the site
  const steps = getStepsByVersion(run.versionId);
  // A step fixed during the run can live in a newer version only.
  const current = getCurrentSteps(run.workflowId);
  let furthest = -1;
  const extra: WorkflowStep[] = [];
  for (const key of reached) {
    const at = steps.findIndex((s) => s.stepKey === key);
    if (at >= 0) { furthest = Math.max(furthest, at); continue; }
    const later = current.find((s) => s.stepKey === key);
    if (!later) return { sent: true }; // can't tell
    extra.push(later);
  }
  const counted = [...steps.slice(0, furthest + 1), ...extra].filter(mayHaveSent);
  if (!counted.length) return { sent: false };
  return { sent: true, step: counted[counted.length - 1], steps };
}
