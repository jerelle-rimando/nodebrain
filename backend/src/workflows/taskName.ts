import type { SiteAgent, Workflow, WorkflowStep } from '../../shared-types';
import { getStepsByVersion, getVersionsByWorkflow } from '../db/workflowRepository';
import { guessAction } from '../recorder/reviewDraft';
import { siteNameFromKey } from '../recorder/siteIdentity';

// What a screen shows as a workflow's name: the task alone ("Student
// registration"). The site goes on the line under it, as its domain.
//
// Recordings saved before 2026-12-10 were named "<Site> — <action>" by
// guessName. That prefix is left out only when the whole name is exactly
// what NodeBrain generated:
//   - "<site name> — <action>", with NodeBrain's own " — " (an em dash with
//     a space each side; not a key on a keyboard), where
//   - <site name> is the site's name now or the name NodeBrain gives the
//     site from its address (siteNameFromKey: what the site was called
//     before its page title was read), and
//   - <action> is exactly the action guessName derives from the workflow's
//     first version, the steps as recorded.
// A name the person typed or changed in any way (another separator, other
// words, another case) fails one of those and is shown exactly as saved.
// Nothing is ever written back: the stored name stays as it is.

const cache = new Map<string, { name: string; site: string; title: string }>();

export function workflowTitle(wf: Pick<Workflow, 'id' | 'name'>, site: Pick<SiteAgent, 'name' | 'siteKey'> | null | undefined): string {
  if (!site) return wf.name;
  const hit = cache.get(wf.id);
  if (hit && hit.name === wf.name && hit.site === site.name) return hit.title;
  const title = generatedTask(wf, site) ?? wf.name;
  cache.set(wf.id, { name: wf.name, site: site.name, title });
  return title;
}

const SEP = ' — ';

function generatedTask(wf: Pick<Workflow, 'id' | 'name'>, site: Pick<SiteAgent, 'name' | 'siteKey'>): string | undefined {
  const names = new Set([site.name, siteNameFromKey(site.siteKey)].map((n) => n.replace(/\s+/g, ' ').trim()).filter(Boolean));
  for (const siteName of names) {
    const prefix = `${siteName}${SEP}`;
    if (!wf.name.startsWith(prefix)) continue;
    const task = wf.name.slice(prefix.length);
    if (task && task === recordedAction(wf.id)) return task;
  }
  return undefined;
}

// guessName's action for the steps as first recorded (version 1).
export function recordedAction(workflowId: string): string | undefined {
  const first = getVersionsByWorkflow(workflowId).find((v) => v.number === 1);
  if (!first) return undefined;
  return actionOf(getStepsByVersion(first.id));
}

export function actionOf(steps: WorkflowStep[]): string | undefined {
  return guessAction(steps.map((s) => ({
    action: s.action,
    fingerprint: s.fingerprint,
    usesSavedLogin: s.valueSource === 'credential' ? s.credentialPart : undefined,
  })));
}
