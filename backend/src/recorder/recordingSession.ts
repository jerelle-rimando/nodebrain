import { EventEmitter } from 'events';
import fs from 'fs';
import path from 'path';
import { v4 as uuidv4 } from 'uuid';
import type { BrowserContext, ElementHandle, Frame, Locator, Page } from 'playwright-core';
import {
  SITE_LOGIN_PROVIDER, WORKFLOW_VALUE_PLACEHOLDER,
  type RecordingState, type RecordingStatus, type RecordingResult, type RecordingDraft,
  type RecordedValueChoice, type SaveRecordingRequest, type RecordedValue, type RecordedUpload,
  type WorkflowStepAction, type WorkflowStepFingerprint, type WorkflowSignal,
} from '../../shared-types';
import { getDataDir, dbTransaction } from '../db/database';
import {
  getSiteAgentBySiteKey, createSiteAgent, updateSiteAgent, createWorkflow, createVersion, createField,
  type StepInput,
} from '../db/workflowRepository';
import { createCredential, updateCredential, getCredentialById } from '../vault/credentialVault';
import { launchBrowser, closeBrowser, type LaunchedBrowser } from './browserLauncher';
import { siteBrowserHolder } from '../browser/siteBrowserLock';
import { PAGE_SCRIPT, RECORDER_BINDING, PILL_HOST_ID, SET_COUNT_FN } from './pageScript';
import { factsForRef, factsForSelector, fieldRefInside, redactSnapshot, roleAndName, type SnapshotFacts } from './ariaSnapshot';
import { escapeForSelector } from '../replay/elementFinder';
import { siteKeyFromUrl, siteNameFromKey, siteKeyToFolderName } from './siteIdentity';
import { captureSiteLook, isDefaultSiteName, siteIconUrl } from './siteLook';
import { looksGenerated, preferStable } from './stableLocator';
import { formatsOf, orderOf } from '../workflows/dateFormat';
import {
  guessName, valueRows, maybeOptional, repeatedSteps, templateLocator, templateFingerprint, fieldKeyFor, fieldLabel, type DraftStep,
} from './reviewDraft';

// One recording: the user does a task in a real browser window while
// Playwright's recorder reports each action. No model is involved.
//
// Per action NodeBrain keeps:
//   - Playwright's selector (primary locator; 27/29 re-found on fresh loads
//     and after a browser restart in the 2026-11 check),
//   - its own fingerprint, merged from the page's event-time record
//     (pageScript.ts) and the action's aria snapshot (ariaSnapshot.ts),
//   - the aria snapshot itself, written to disk on Done (redacted).
//
// Typed passwords never become step values: they go to the vault as a site
// login, and the step points at it (value_source 'credential').

export const recorderEvents = new EventEmitter();

// What Playwright's programmatic recorder ("api" mode) reports per action.
interface RecorderAction {
  name: string;
  selector?: string;
  ref?: string;
  ariaSnapshot?: string;
  url?: string;
  text?: string;
  key?: string;
  modifiers?: number;
  button?: string;
  clickCount?: number;
  position?: { x: number; y: number };
  options?: string[];
  files?: string[];
}

// What pageScript.ts sends at event time.
interface PageRecord {
  kind: 'click' | 'input' | 'change' | 'keydown';
  key?: string;
  detail?: number;
  docId: string;
  elementId: number;
  ts: number; // when NodeBrain received it
  pageTs: number; // when it happened, by the page's clock (same machine)
  fp: {
    tag?: string; inputType?: string; autocomplete?: string; nameAttr?: string; testId?: string;
    label?: string; placeholder?: string; urlPath?: string; origin?: string; framePath?: string[]; title?: string;
    names?: string[]; optionLabels?: string[]; fieldIndex?: number;
    // A box with no label of its own (pageScript.ts rowFactsOf).
    shownPlaceholder?: string; rowLabel?: string; rowBoxes?: number; rowIndex?: number;
    stable?: string; // a locator from ids and attributes only (pageScript.ts stableSelectorOf)
    accept?: string; multiple?: boolean; // a file box's own attributes
    wrapped?: boolean; // a click on a plain box around this field, re-aimed at the field
    choiceGroup?: ChoiceGroup; // a button answering a question (pageScript.ts choiceGroupOf)
    layer?: LayerFacts; // the click was inside a pop-up or banner (pageScript.ts layerOf)
  };
  // Set a moment after a click inside a layer: whether it put the layer away.
  layerGone?: boolean;
  page: Page;
  consumed: boolean;
  // Effects (navigation, dialog, popup) seen before the action arrived.
  pendingSignals?: WorkflowSignal[];
}

export interface ChoiceGroup { question: string; options: string[] }
export interface LayerFacts {
  unasked: boolean; consent: boolean; vendor: boolean; promo: boolean; dismissWord: boolean;
  // Page-clock times of the person's actions that made it look asked for.
  askedAt?: number[];
}

interface BoxChange {
  page: Page; docId: string; elementId: number;
  ts: number; // the page's clock, when the change was seen (polled every 200 ms)
  before: string; value: string;
  takesTyping: boolean; // not read-only, disabled or inputmode=none
}

interface CapturedStep {
  action: WorkflowStepAction;
  recorderName: string;
  locator?: string;
  fingerprint: WorkflowStepFingerprint;
  facts: SnapshotFacts;
  pageAlias: string;
  origin?: string;
  args: Record<string, unknown>;
  value?: string; // plaintext recorded value; never a password or saved username
  typed?: string; // a fill's value as Playwright read it, before the page formatted it
  usesSavedLogin?: 'username' | 'password';
  record?: PageRecord;
  signals: WorkflowSignal[];
  snapshot?: string;
  ref?: string;
  at: number;
  // When the person acted (page clock, same machine): orders mouse-down
  // picks, which are reported 500 ms late, among the other steps.
  eventTs: number;
  // Built from a mouse-down pick (pageScript.ts), not reported by Playwright.
  picked?: boolean;
  // A click on a plain box around a text field, recorded as a click on the
  // field (see reaim).
  reaimed?: boolean;
  opening?: boolean; // the page load NodeBrain did to start; not counted in the pill
}

type RecorderSink = {
  actionAdded: (page: Page, action: RecorderAction) => void;
  actionUpdated: (page: Page, action: RecorderAction) => void;
  signalAdded: (page: Page, signal: unknown) => void;
};
type RecordingContext = BrowserContext & {
  _startRecording?: (params: { language: string }, sink: RecorderSink) => Promise<void>;
  _stopRecording?: () => Promise<void>;
};

const PASSWORD_NAME = /\b(password|passcode|passphrase|pwd|pin)\b/i;
const USERNAME_HINT = /\b(user(name)?|e-?mail|login|account|user ?id|member ?id)\b/i;
const SAVED_RESULT_TTL_MS = 60 * 60 * 1000;
// Keys that change nothing on the page by themselves.
const INERT_KEYS = new Set(['CapsLock', 'NumLock', 'ScrollLock', 'Shift', 'Control', 'Alt', 'Meta', 'AltGraph', 'OS', 'Fn']);
// Keys that only move the caret inside a text field.
const CARET_KEYS = new Set(['ArrowLeft', 'ArrowRight', 'Home', 'End']);
// What a page reads from a file box once a file is picked: the browser's
// stand-in folder, then the file's name. Never the real folder.
const FAKEPATH = /^C:\\fakepath\\/i;

interface UploadFacts {
  fileName?: string;
  accept?: string;
  multiple?: boolean;
  checked: boolean; // the element was there and is a file box
}

const sessions = new Map<string, RecordingSession>();

export class RecordingError extends Error {}

export async function startRecording(url: string): Promise<RecordingStatus> {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new RecordingError("That doesn't look like a web address. Try something like https://example.com.");
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new RecordingError('Recording works on web pages only (addresses starting with http:// or https://).');
  }
  const siteKey = siteKeyFromUrl(parsed.href);
  pruneSessions();
  if (siteBrowserHolder(siteKey)) {
    throw new RecordingError(`A workflow is running on ${siteKey} right now. Wait for it to finish, then start recording.`);
  }
  for (const s of sessions.values()) {
    if (s.siteKey === siteKey && (s.state === 'recording' || s.state === 'saving')) {
      throw new RecordingError(`A recording for ${siteKey} is already open. Finish or throw away that one first.`);
    }
  }
  const session = new RecordingSession(parsed.href, siteKey);
  sessions.set(session.id, session);
  try {
    await session.start();
  } catch (err) {
    sessions.delete(session.id);
    throw err;
  }
  return session.status();
}

export function getRecording(id: string): RecordingStatus | null {
  return sessions.get(id)?.status() ?? null;
}

export function listRecordings(): RecordingStatus[] {
  pruneSessions();
  return [...sessions.values()].map((s) => s.status());
}

export async function finishRecording(id: string): Promise<RecordingStatus> {
  const s = sessions.get(id);
  if (!s) throw new RecordingError('That recording is no longer open.');
  await s.finish();
  return s.status();
}

// Saves a recording that's waiting on the review screen.
export async function saveRecording(id: string, req: SaveRecordingRequest): Promise<RecordingStatus> {
  const s = sessions.get(id);
  if (!s) throw new RecordingError('That recording is no longer open.');
  await s.saveReview(req);
  return s.status();
}

export async function discardRecording(id: string): Promise<RecordingStatus> {
  const s = sessions.get(id);
  if (!s) throw new RecordingError('That recording is no longer open.');
  await s.discard();
  return s.status();
}

function pruneSessions(): void {
  const now = Date.now();
  for (const [id, s] of sessions) {
    if (s.endedAt && now - s.endedAt > SAVED_RESULT_TTL_MS) sessions.delete(id);
  }
}

class RecordingSession {
  readonly id = uuidv4();
  siteName: string;
  readonly profileDir: string;
  state: RecordingState = 'recording';
  endedAt?: number;
  private error?: string;
  private result?: RecordingResult;
  private draft?: RecordingDraft;
  private launched?: LaunchedBrowser;
  private steps: CapturedStep[] = [];
  private records: PageRecord[] = [];
  // What a box showed once the page had formatted it, keyed by element
  // (pageScript.ts watchValue): the raw value Playwright read → the shown one.
  // Steps marked "doesn't always appear" on the review screen.
  private optionalKeys = new Set<string>();
  // Repeated steps the person chose to leave out (reviewDraft.ts repeatedSteps).
  private droppedKeys = new Set<string>();
  private settled = new Map<string, { page: Page; raw: string; value: string }>();
  // Boxes whose text the page changed on its own (pageScript.ts watchBox):
  // a date picker writing the clicked day. See foldCalendars.
  private boxChanges: BoxChange[] = [];
  // Dates picked on a calendar whose box doesn't take typing: kept as the
  // calendar clicks, and said so on the review screen.
  private calendarKept: Array<{ step: CapturedStep; value: string }> = [];
  private aliases = new Map<Page, string>();
  private queue: Promise<void> = Promise.resolve();
  private finishing?: Promise<void>;
  // Set the moment Done or discard is pressed: new pill commands are ignored.
  private stopping = false;
  private discarding = false;

  // Actions and page records already in flight when Done is pressed are
  // still processed while saving; discarding drops them.
  private accepting(): boolean {
    return !this.discarding && (this.state === 'recording' || this.state === 'saving');
  }
  // Sign-in typed during the recording. Held in memory only until Done
  // (then encrypted into the vault) or discard (then dropped).
  private password?: string;
  private username?: string;
  private secretRefs = new Set<string>();

  constructor(readonly startUrl: string, readonly siteKey: string) {
    this.siteName = getSiteAgentBySiteKey(siteKey)?.name ?? siteNameFromKey(siteKey);
    this.profileDir = path.join(getDataDir(), 'browser-profiles', siteKeyToFolderName(siteKey));
  }

  status(): RecordingStatus {
    return {
      id: this.id, siteKey: this.siteKey, siteName: this.siteName, siteIcon: siteIconUrl(this.siteKey), startUrl: this.startUrl,
      state: this.state, stepCount: this.stepCount(), error: this.error, draft: this.draft, result: this.result,
    };
  }

  private stepCount(): number {
    return this.steps.filter((s) => !s.opening).length;
  }

  async start(): Promise<void> {
    this.launched = await launchBrowser(this.profileDir, this.startUrl);
    const context = this.launched.context as RecordingContext;
    if (typeof context._startRecording !== 'function') {
      await closeBrowser(this.launched);
      throw new RecordingError("This copy of NodeBrain can't record yet: its browser library is too old.");
    }
    await context.exposeBinding(RECORDER_BINDING, (source, msg) => this.onPageMessage(source.page, msg, source.frame));
    await context.addInitScript(PAGE_SCRIPT);

    for (const p of context.pages()) this.watchPage(p);
    context.on('page', (p) => {
      this.watchPage(p);
      const opener = this.records.length ? this.records[this.records.length - 1].page : undefined;
      if (opener) this.signalFromInteraction(opener, { name: 'popup', popupAlias: this.aliasOf(p) });
    });
    this.launched.browser.on('disconnected', () => {
      if (this.state === 'recording' && !this.stopping) {
        this.state = 'browser_closed';
        recorderEvents.emit('recording:browser_closed', this.status());
      }
    });

    await context._startRecording({ language: 'playwright-test' }, {
      actionAdded: (page, action) => this.enqueue(() => this.onAction('added', page, action)),
      actionUpdated: (page, action) => this.enqueue(() => this.onAction('updated', page, action)),
      // Not seen over CDP in testing; navigation/popup/dialog signals are
      // collected from page events instead (watchPage).
      signalAdded: () => {},
    });

    // Brought forward before the site opens, not after it finishes loading.
    // Some sites take a minute to fire "load" (pieinsurance.com: 45–70 s);
    // raising the tab then pulled the person back to it from a quote form
    // they had opened in a second tab. Waiting only for the address to
    // commit also lets the recording start answer in a second or two.
    const page = context.pages()[0] ?? (await context.newPage());
    await page.bringToFront().catch(() => {});
    this.markNextNavigateAsOpening = true;
    await page.goto(this.startUrl, { waitUntil: 'commit', timeout: 60_000 }).catch(() => {
      // A slow site still opens; the user can wait or reload. The recorder
      // keeps listening either way.
    });
    void page.waitForLoadState('domcontentloaded', { timeout: 60_000 }).then(() => this.captureLook(page)).catch(() => {});
  }

  private markNextNavigateAsOpening = false;

  // The site's favicon and its own spelling of its name, read from the page
  // the person is on. Tried on the opening page and again on later pages of
  // the site until both are found (a sign-in page may have neither).
  private lookTries = 0;
  private iconFound = false;
  private nameFound = false;
  private async captureLook(page: Page): Promise<void> {
    if ((this.iconFound && this.nameFound) || this.lookTries >= 6 || this.discarding) return;
    this.lookTries++;
    const look = await captureSiteLook(page, this.siteKey, { icon: !this.iconFound, name: !this.nameFound });
    if (look.iconSaved) this.iconFound = true;
    if (look.name) {
      this.nameFound = true;
      if (isDefaultSiteName(this.siteKey, this.siteName)) this.siteName = look.name;
    }
  }

  private aliasOf(page: Page): string {
    let alias = this.aliases.get(page);
    if (!alias) {
      alias = this.aliases.size === 0 ? 'page' : `popup${this.aliases.size}`;
      this.aliases.set(page, alias);
    }
    return alias;
  }

  private watchPage(page: Page): void {
    this.aliasOf(page);
    page.on('load', () => { if (this.accepting()) void this.captureLook(page); });
    page.on('framenavigated', (frame) => {
      if (frame !== page.mainFrame() || !this.accepting()) return;
      this.signalFromInteraction(page, { name: 'navigation', url: frame.url() });
    });
    // A listener stops Playwright from auto-dismissing dialogs; the person
    // answers them in the window as usual.
    page.on('dialog', () => {
      if (this.accepting()) this.signalFromInteraction(page, { name: 'dialog' });
    });
  }

  // Navigations, dialogs and popups belong to the interaction that caused
  // them. The page's event-time record reaches NodeBrain before the effect
  // does (it's sent from the click listener, before the site's own handler
  // runs), while the recorder's action can arrive after it: a confirm()
  // blocks the page until it's answered. So the signal goes on the most
  // recent record from the last few seconds, and through it on the step
  // that record is (or will be) paired with. No recent record means the
  // person caused it some other way (typing an address, an alert on page
  // load), and the recorder logs that itself.
  private signalFromInteraction(page: Page, signal: WorkflowSignal): void {
    const cutoff = Date.now() - 3_000;
    let rec: PageRecord | undefined;
    for (let i = this.records.length - 1; i >= 0; i--) {
      const r = this.records[i];
      if (r.ts < cutoff) break;
      if (r.page === page && r.kind !== 'input') { rec = r; break; }
    }
    if (!rec) return;
    const step = this.steps.find((s) => s.record === rec);
    const target = step ? step.signals : (rec.pendingSignals ??= []);
    if (!target.some((s) => s.name === signal.name)) target.push(signal);
  }

  private enqueue(fn: () => Promise<void>): void {
    this.queue = this.queue.then(fn).catch((err) => {
      console.error('[recorder] could not process an action:', err);
    });
  }

  private onPageMessage(page: Page, msg: unknown, frame?: Frame): unknown {
    if (!msg || typeof msg !== 'object') return undefined;
    const m = msg as Record<string, unknown>;
    switch (m.type) {
      case 'hello':
        return { count: this.stepCount() };
      case 'done':
        void this.finish();
        return undefined;
      case 'discard':
        void this.discard();
        return undefined;
      case 'pick':
        if (this.accepting()) this.enqueue(() => this.onPick(page, m, frame));
        return undefined;
      case 'layerDone': {
        const docId = m.docId;
        const elementId = m.elementId;
        const rec = [...this.records].reverse().find((r) => r.kind === 'click' && r.page === page && r.docId === docId && r.elementId === elementId);
        if (rec) rec.layerGone = m.gone === true;
        return undefined;
      }
      case 'settled':
        if (this.accepting()) this.enqueue(async () => this.onSettled(page, m));
        return undefined;
      case 'boxChanged':
        if (this.accepting() && typeof m.docId === 'string' && typeof m.elementId === 'number' && typeof m.value === 'string'
            && typeof m.before === 'string' && typeof m.ts === 'number') {
          this.boxChanges.push({ page, docId: m.docId, elementId: m.elementId, ts: m.ts, before: m.before, value: m.value, takesTyping: m.takesTyping === true });
          if (this.boxChanges.length > 100) this.boxChanges.shift();
        }
        return undefined;
      case 'event': {
        if (!this.accepting()) return undefined;
        const kind = m.kind;
        if (kind !== 'click' && kind !== 'input' && kind !== 'change' && kind !== 'keydown') return undefined;
        this.records.push({
          kind, key: typeof m.key === 'string' ? m.key : undefined,
          detail: typeof m.detail === 'number' ? m.detail : undefined,
          docId: typeof m.docId === 'string' ? m.docId : '',
          elementId: typeof m.elementId === 'number' ? m.elementId : -1,
          ts: Date.now(), pageTs: typeof m.ts === 'number' ? m.ts : Date.now(),
          fp: (m.fp && typeof m.fp === 'object' ? m.fp : {}) as PageRecord['fp'],
          page, consumed: false,
        });
        const cutoff = Date.now() - 15_000;
        this.records = this.records.filter((r) => r.ts >= cutoff || !r.consumed).slice(-300);
        return undefined;
      }
      default:
        return undefined;
    }
  }

  // Pairs a recorder action with the page's event-time record for the same
  // element: same page, compatible event, preferring a record whose element
  // text matches the accessible name in the snapshot. Waits briefly, since
  // the two arrive over separate channels.
  private async matchRecord(page: Page, action: RecorderAction, facts: SnapshotFacts): Promise<PageRecord | undefined> {
    const kinds: Record<string, PageRecord['kind'][]> = {
      click: ['click'], check: ['click', 'change'], uncheck: ['click', 'change'],
      fill: ['input'], select: ['change'], setInputFiles: ['input', 'change'], press: ['keydown'],
    };
    const wanted = kinds[action.name];
    if (!wanted) return undefined;
    // A file box is often hidden, or gone by now (drop areas make a fresh
    // one), so the snapshot has no name for it; the selector still has the
    // name Playwright found ("Extra attachment" in internal:label="…").
    const name = (facts.name ?? (action.name === 'setInputFiles' ? selectorName(action.selector) : undefined))?.toLowerCase();
    const fits = (r: PageRecord): boolean => {
      const t = r.fp.inputType;
      switch (action.name) {
        case 'select': return r.fp.tag === 'select';
        case 'fill': return r.fp.tag !== 'select' && !['checkbox', 'radio', 'file', 'submit', 'button'].includes(t ?? '');
        case 'setInputFiles': return t === 'file';
        case 'check': case 'uncheck': return r.fp.tag !== 'input' || t === 'checkbox' || t === 'radio';
        case 'press': return r.key === action.key;
        // Playwright never reports a click on a native dropdown (it reports
        // the choice), but Chrome fires one after a choice is made in it.
        // Left over, it was paired with the next real click, which then got
        // the dropdown's time and was folded into a calendar (2026-12-09).
        case 'click': return r.fp.tag !== 'select';
        default: return true;
      }
    };
    const pick = (): PageRecord | undefined => {
      const recent = Date.now() - 10_000;
      const candidates = this.records.filter((r) => !r.consumed && r.page === page && r.ts >= recent
        && wanted.includes(r.kind) && fits(r));
      if (!candidates.length) return undefined;
      if (name) {
        const byName = candidates.find((r) => (r.fp.names ?? []).some((n) => {
          const t = n.toLowerCase();
          return t === name || t.includes(name) || name.includes(t);
        }));
        if (byName) return byName;
      }
      // Playwright reports actions in the order they happened, sometimes
      // well after the fact on large pages; the oldest unclaimed event is
      // this action's.
      return candidates[0];
    };
    let found = pick();
    for (let i = 0; i < 6 && !found; i++) {
      await new Promise((r) => setTimeout(r, 50));
      found = pick();
    }
    if (found) this.consume(found);
    return found;
  }

  // Uses up every earlier event from the same element, so a field's leftover
  // events (its change on leaving it) can't be paired with a later step.
  private consume(rec: PageRecord): void {
    for (const r of this.records) {
      if (sameElement(r, rec) && r.ts <= rec.ts) r.consumed = true;
    }
    rec.consumed = true;
  }

  private async onAction(kind: 'added' | 'updated', page: Page, action: RecorderAction): Promise<void> {
    if (!this.accepting()) return;
    if (action.selector?.includes(PILL_HOST_ID)) return; // a click on our own pill
    if (['openPage', 'closePage'].includes(action.name) || action.name.startsWith('assert')) return;
    // Caps Lock and friends change nothing on the page. Recorded, they also
    // split a field's typing in two: Playwright only merges back-to-back
    // fills, so "J", CapsLock, "ames" came out as a "J" step and a "James" step.
    if (action.name === 'press' && !action.modifiers && action.key && INERT_KEYS.has(action.key)) return;

    const last = this.steps[this.steps.length - 1];

    // Typing that resumes in the same field after a click or caret move
    // there arrives as a new fill. Only the field's final content counts, so
    // it replaces the earlier fill and the moves in between are dropped.
    if (action.name === 'fill') {
      const resumed = this.resumedFill(page, action);
      if (resumed) {
        const dropped = this.steps.splice(resumed.index + 1).length;
        await this.updateStep(resumed.step, page, action);
        if (dropped) {
          this.pushCount();
          recorderEvents.emit('recording:step', { id: this.id, stepCount: this.stepCount() });
        }
        return;
      }
    }

    // Typing arrives as one fill updated per keystroke. A mouse-down pick may
    // have been slotted in after the field being typed into; skip past it.
    const lastRecorded = [...this.steps].reverse().find((s) => !s.picked);
    if (kind === 'updated' && lastRecorded && lastRecorded.recorderName === action.name) {
      await this.updateStep(lastRecorded, page, action);
      return;
    }
    if (kind === 'updated' && last && last.recorderName === action.name) {
      await this.updateStep(last, page, action);
      return;
    }

    // Pressing Enter (or Space) on a form makes the browser fire a click on
    // the submit button with detail 0. Replaying both would submit twice.
    if (action.name === 'click' && action.clickCount === 0 && last?.action === 'press'
        && (last.args.key === 'Enter' || last.args.key === ' ') && Date.now() - last.at < 2000) {
      return;
    }

    const step = await this.buildStep(page, action);
    if (!step) return;
    // No page event to time it by: it follows the previous recorded step.
    let prevRecorded = [...this.steps].reverse().find((s) => !s.picked);
    // A click on the box around a field, re-aimed at the field, then a click
    // on that same field: the first adds nothing, so it goes.
    if (prevRecorded?.reaimed && prevRecorded.action === 'click' && step.action === 'click'
        && prevRecorded.locator === step.locator && prevRecorded.pageAlias === step.pageAlias
        && !prevRecorded.signals.length && prevRecorded.args.button === step.args.button) {
      this.steps.splice(this.steps.indexOf(prevRecorded), 1);
      prevRecorded = [...this.steps].reverse().find((s) => !s.picked);
    }
    if (step.action === 'upload') prevRecorded = this.absorbUploadOpeners(step);
    if (!step.record && prevRecorded) step.eventTs = Math.min(step.eventTs, prevRecorded.eventTs + 1);
    // Goes ahead of any mouse-down pick that happened after it (picks are
    // reported 500 ms late, so one may already be in the list).
    let at = this.steps.length;
    while (at > 0 && this.steps[at - 1].picked && this.steps[at - 1].eventTs > step.eventTs) at--;
    this.steps.splice(at, 0, step);
    this.pushCount();
    recorderEvents.emit('recording:step', { id: this.id, stepCount: this.stepCount() });
  }

  // The earlier fill of this same field, when nothing but clicks on it or
  // caret moves in it came after. Anything else in between (another field,
  // a picked option, Enter, a page change) keeps the steps apart, since what
  // happened there may have depended on the partial text.
  private resumedFill(page: Page, action: RecorderAction): { step: CapturedStep; index: number } | undefined {
    if (!action.selector) return undefined;
    const alias = this.aliasOf(page);
    for (let i = this.steps.length - 1; i >= 0; i--) {
      const s = this.steps[i];
      if (s.picked || s.pageAlias !== alias || s.locator !== action.selector || s.signals.length) return undefined;
      if (s.action === 'fill') return { step: s, index: i };
      const caretMove = s.action === 'press' && !s.args.modifiers && CARET_KEYS.has(String(s.args.key));
      if (s.action !== 'click' && !caretMove) return undefined;
    }
    return undefined;
  }

  // A file is only ever picked through the browser's file dialog, and that
  // opens from a click (or Enter or Space) on the page: on the file box, its
  // label, or a "Browse" button or drop area that opens it. That click is
  // recorded just before the pick. Replayed as a click, it would open
  // Windows' file dialog in the run's window with nobody there to answer
  // it. So it becomes part of the upload step, as its opener: replay clicks
  // it, with the dialog caught, only when the file box itself can't take
  // the file (replayEngine.ts attachFile).
  // A pick into the same box just before, with nothing else in between, was
  // replaced by this one: only the last file picked counts.
  //
  // Letters typed while the dialog was opening land on whatever was clicked
  // (a drop area, a button) and get recorded as key presses between the
  // click and the pick. Left there, they kept the click from being folded
  // in, and a replay clicked the area and opened a real file dialog nobody
  // answered (seen 2026-12-08: "s", "t", "i" after a click on a drop area).
  // So presses of a single printable character (Shift allowed, no Ctrl, Alt
  // or Windows key) on the clicked element itself, when it isn't something
  // you type into, are dropped along with the click: typing on a button or
  // a drop area does nothing on the page. Enter and Space are never skipped
  // (they activate things), nor Tab, arrows, Escape or any shortcut.
  // Returns the recorded step now before this one.
  private absorbUploadOpeners(step: CapturedStep): CapturedStep | undefined {
    const before = () => [...this.steps].reverse().find((s) => !s.picked);
    const leaves = (s: CapturedStep) => s.signals.some((g) => g.name === 'navigation' || g.name === 'popup');
    // A choice picked from a list never opens a file dialog (a menu item,
    // like "Upload file", can). When the file
    // box itself was clicked (not recorded), the click before it is often
    // one: demoqa's Subjects pick, absorbed here, was then never replayed
    // (2026-12-10).
    const choice = (s: CapturedStep) => s.fingerprint.role === 'option' || /(^|>> )internal:role=option\[/.test(s.locator ?? '');
    const opens = (s: CapturedStep) => (s.action === 'click' && !choice(s))
      || (s.action === 'press' && !s.args.modifiers && (s.args.key === 'Enter' || s.args.key === ' '));
    const recorded = this.steps.filter((s) => !s.picked);
    let i = recorded.length - 1;
    const stray: CapturedStep[] = [];
    while (i >= 0 && isStrayKey(recorded[i], step.pageAlias)) stray.push(recorded[i--]);
    const opener = recorded[i];
    const strayOnOpener = opener && stray.every((s) => !s.locator || s.locator === opener.locator);
    if (opener && strayOnOpener && opener.pageAlias === step.pageAlias && !leaves(opener) && opens(opener) && opener.locator
        && !typedInto(opener)) {
      step.args = { ...step.args, opener: { locator: opener.locator, fingerprint: opener.fingerprint } };
      for (const s of [...stray, opener]) this.steps.splice(this.steps.indexOf(s), 1);
      if (stray.length) console.log(`[recorder] dropped ${stray.length} key press(es) typed on the file dialog's opener`);
    }
    let prev = before();
    if (prev && prev.action === 'upload' && prev.pageAlias === step.pageAlias && prev.locator === step.locator && !leaves(prev)) {
      if (!step.args.opener && prev.args.opener) step.args = { ...step.args, opener: prev.args.opener };
      this.steps.splice(this.steps.indexOf(prev), 1);
      prev = before();
    }
    return prev;
  }

  // An option chosen on mouse-down (see pageScript.ts). Playwright reported
  // nothing for it, so NodeBrain builds the step: a role locator with the
  // option's exact name, which is how Playwright itself would name a
  // role=option element, plus nth when several options share that name.
  //
  // `frame`: the frame the pick was reported from. An option inside a frame
  // (HubSpot's Lead status list, in the Create Contact panel's iframe) gets
  // the same frame chain Playwright puts on every other step there
  // (`<iframe selector> >> internal:control=enter-frame >> …`). Without it
  // the step looked for the list on the main page and never found it (run
  // 7a2f6100 s19, 2026-11-23).
  //
  // The step also gets a page snapshot, which Playwright otherwise attaches
  // to each action it reports (it reports none for these). It's taken when
  // the pick arrives, 500 ms after the mouse-down, so it shows the page just
  // AFTER the choice: the list has gone and the control shows the choice.
  private async onPick(page: Page, m: Record<string, unknown>, frame?: Frame): Promise<void> {
    if (!this.accepting()) return;
    const str = (v: unknown) => (typeof v === 'string' && v ? v : undefined);
    const role = str(m.role);
    const name = str(m.name);
    if (!role || !name || !/^[a-z]+$/.test(role)) return;
    const ordinal = typeof m.ordinal === 'number' ? m.ordinal : 0;
    const sameCount = typeof m.sameCount === 'number' ? m.sameCount : 1;
    const fp = (m.fp && typeof m.fp === 'object' ? m.fp : {}) as PageRecord['fp'];
    const escaped = name.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
    const scope = m.inListbox === true ? 'internal:role=listbox >> ' : '';
    const inFrame = !!frame && frame !== page.mainFrame();
    const prefix = inFrame ? await this.frameChain(page, frame!, fp.framePath) : '';
    if (prefix === undefined) {
      console.log('[recorder] an option picked inside a frame: no way to name the frame was found; the step has no frame chain');
    }
    const locator = `${prefix ?? ''}${scope}internal:role=${role}[name="${escaped}"s]` + (sameCount > 1 ? ` >> nth=${ordinal}` : '');
    const snapshot = await (frame ?? page.mainFrame()).locator(':root')
      .ariaSnapshot({ mode: 'ai', timeout: 2_000 }).catch(() => undefined);
    // Lists are often appended at the end of the page (Select2), where the
    // nearest heading is unrelated; the opener's section heading is the right one.
    const opener = [...this.steps].reverse().find((s) => s.pageAlias === this.aliasOf(page) && !s.picked);
    const heading = (opener && opener.action !== 'navigate' ? opener.fingerprint.heading : undefined) ?? str(m.heading);
    const facts: SnapshotFacts = { role, name, heading, container: str(m.container), ordinal };
    const record: PageRecord = {
      kind: 'click', docId: str(m.docId) ?? '', elementId: typeof m.elementId === 'number' ? m.elementId : -1,
      ts: Date.now(), pageTs: typeof m.ts === 'number' ? m.ts : Date.now(), fp, page, consumed: true,
    };
    const step: CapturedStep = {
      action: 'click',
      recorderName: 'click',
      locator,
      fingerprint: this.fingerprintOf(facts, record),
      facts,
      record,
      pageAlias: this.aliasOf(page),
      origin: fp.origin ?? safeOrigin(page.url()),
      args: { button: 'left', modifiers: 0, clickCount: 1, selectsOn: 'mousedown' },
      signals: [],
      snapshot,
      at: Date.now(),
      eventTs: record.pageTs,
      picked: true,
    };
    // Reported 500 ms after the fact: put it back where it happened.
    let i = this.steps.length;
    while (i > 0 && this.steps[i - 1].eventTs > step.eventTs) i--;
    this.steps.splice(i, 0, step);
    this.pushCount();
    recorderEvents.emit('recording:step', { id: this.id, stepCount: this.stepCount() });
  }

  // The selector part that takes a locator from the main page into `frame`,
  // ending in "internal:control=enter-frame >> ". undefined when none can be
  // made.
  //   1. The chain on the latest step Playwright reported in the same frame
  //      (the control that opened the list, usually the step just before):
  //      Playwright's own wording, so the two steps agree.
  //   2. Else built from each frame's <iframe> element, outermost first: its
  //      test id, id, name or title, with nth= when that isn't unique.
  private async frameChain(page: Page, frame: Frame, framePath: string[] | undefined): Promise<string | undefined> {
    const ENTER = 'internal:control=enter-frame >> ';
    const here = framePath?.length ? framePath[framePath.length - 1] : frameAddress(frame.url());
    const alias = this.aliasOf(page);
    for (let i = this.steps.length - 1; i >= 0; i--) {
      const s = this.steps[i];
      if (s.picked || s.pageAlias !== alias || !s.locator) continue;
      const theirs = s.fingerprint.framePath;
      if (!theirs?.length || theirs[theirs.length - 1] !== here) continue;
      const at = s.locator.lastIndexOf(ENTER);
      if (at >= 0) return s.locator.slice(0, at + ENTER.length);
    }
    const parts: string[] = [];
    for (let f: Frame | null = frame; f && f.parentFrame(); f = f.parentFrame()) {
      const parent: Frame = f.parentFrame()!;
      const el = await f.frameElement().catch(() => null);
      if (!el) return undefined;
      // No named inner functions in here: under tsx (dev, the e2e harness)
      // they get wrapped in __name(), which doesn't exist in the page.
      const css = await el.evaluate((e: any) => {
        const tag = e.tagName.toLowerCase();
        for (const a of ['data-testid', 'data-test-id', 'data-test', 'id', 'name', 'title']) {
          const v = e.getAttribute(a);
          if (v) return `${tag}[${a}=${JSON.stringify(v)}]`;
        }
        return tag;
      }).catch(() => null);
      await el.dispose().catch(() => {});
      if (!css) return undefined;
      const all: Locator = parent.locator(css);
      const count = await all.count().catch(() => 0);
      let sel = css;
      if (count > 1) {
        let index = -1;
        for (let k = 0; k < count && index < 0; k++) {
          const h: ElementHandle | null = await all.nth(k).elementHandle({ timeout: 1_000 }).catch(() => null);
          const fr: Frame | null = h ? await h.contentFrame().catch(() => null) : null;
          await h?.dispose().catch(() => {});
          if (fr === f) index = k;
        }
        if (index < 0) return undefined;
        sel = `${css} >> nth=${index}`;
      }
      parts.unshift(`${sel} >> ${ENTER}`);
    }
    return parts.join('');
  }

  private async buildStep(page: Page, action: RecorderAction): Promise<CapturedStep | undefined> {
    const upload = await this.uploadOf(page, action);
    if (upload) return this.buildUpload(page, action, upload);
    let facts = this.factsOf(action);
    const record = await this.matchRecord(page, action, facts);
    let locator = preferStable(action.selector, record?.fp.stable);
    let reaimed = false;
    if (action.name === 'click' && record?.fp.wrapped) {
      const field = await this.reaim(page, action, record, facts);
      facts = field.facts;
      if (field.locator) locator = field.locator;
      reaimed = true;
    }
    const base = {
      recorderName: action.name,
      locator,
      reaimed,
      facts,
      record,
      fingerprint: this.fingerprintOf(facts, record),
      pageAlias: this.aliasOf(page),
      origin: record?.fp.origin ?? safeOrigin(page.url()),
      signals: [...(record?.pendingSignals ?? [])] as WorkflowSignal[],
      snapshot: action.ariaSnapshot,
      ref: action.ref,
      at: Date.now(),
      eventTs: record?.pageTs ?? Date.now(),
    };

    switch (action.name) {
      case 'navigate': {
        const opening = this.markNextNavigateAsOpening;
        this.markNextNavigateAsOpening = false;
        // The recorder logs typed addresses as their own step. If that page
        // load was also pinned on a recent interaction, it wasn't caused by it.
        for (const s of this.steps.slice(-3)) {
          s.signals = s.signals.filter((sig) => !(sig.name === 'navigation' && sig.url === action.url));
        }
        return { ...base, action: 'navigate', locator: undefined, origin: safeOrigin(action.url ?? ''), args: { url: action.url }, opening };
      }
      case 'click':
        return {
          ...base, action: 'click',
          args: { button: action.button ?? 'left', modifiers: action.modifiers ?? 0, clickCount: action.clickCount ?? 1,
                  ...(action.position ? { position: action.position } : {}) },
        };
      case 'press':
        return { ...base, action: 'press', args: { key: action.key, modifiers: action.modifiers ?? 0 } };
      case 'check':
      case 'uncheck':
        return { ...base, action: action.name, args: {} };
      case 'select': {
        const values = action.options ?? [];
        const labels = record?.fp.optionLabels ?? [];
        return {
          ...base, action: 'select',
          args: { optionValues: values, optionLabels: labels, matchBy: labels.length === values.length && labels.length ? 'label' : 'value' },
          value: labels.length === values.length && labels.length ? labels.join(', ') : values.join(', '),
        };
      }
      case 'fill': {
        const step: CapturedStep = { ...base, action: 'fill', args: {} };
        await this.applyFillValue(step, page, action);
        return step;
      }
      default:
        return undefined;
    }
  }

  // A file picked into a file box. Playwright's recorder (the mode NodeBrain
  // uses, with aria snapshots) treats a file box like any text box: it
  // reports a fill whose text is what the page sees, "C:\fakepath\<name>".
  // Its older recorder tool reports setInputFiles with the file names; that
  // shape is handled the same way in case a Playwright update brings it
  // back. Measured on 1.64.1 (2026-12-08): a fill, never setInputFiles.
  //
  // The element is checked to really be a file box: a text box that someone
  // typed "C:\fakepath\…" into stays a fill. A box gone by the time this
  // runs (drop-zone libraries often remove it after the pick) can't be
  // checked, and is kept as an upload: the browser writes that text only
  // for a picked file.
  private async uploadOf(page: Page, action: RecorderAction): Promise<UploadFacts | undefined> {
    let fileName: string | undefined;
    if (action.name === 'setInputFiles') fileName = action.files?.[0];
    else if (action.name === 'fill' && typeof action.text === 'string' && FAKEPATH.test(action.text)) {
      fileName = action.text.replace(FAKEPATH, '');
    } else return undefined;
    if (!action.selector) return undefined;
    const el = await page.locator(action.selector).first().evaluate(
      (e: any) => ({
        isFile: e.tagName === 'INPUT' && String(e.type).toLowerCase() === 'file',
        accept: (e.getAttribute('accept') ?? '').trim() || undefined,
        multiple: !!e.multiple,
      }),
      undefined, { timeout: 1_000 },
    ).catch(() => undefined);
    if (el && !el.isFile) return undefined;
    return { fileName: fileName || undefined, accept: el?.accept, multiple: el?.multiple, checked: !!el };
  }

  private async buildUpload(page: Page, action: RecorderAction, upload: UploadFacts): Promise<CapturedStep | undefined> {
    const facts = this.factsOf(action);
    // Paired as a file pick: the box's input/change, not a text box's input.
    const record = await this.matchRecord(page, { ...action, name: 'setInputFiles' }, facts);
    if (record) {
      // A pick fires input, then change. Both are this step's; left over,
      // the change was paired with the next pick (a different box), and each
      // later upload got the box before it (seen 2026-12-08). The change can
      // land a moment after this runs.
      const usedUp = () => { for (const r of this.records) if (sameElement(r, record)) r.consumed = true; };
      usedUp();
      setTimeout(usedUp, 1_000);
    }
    if (!upload.checked && record?.fp.inputType !== 'file') {
      // Neither the element nor the page's record says it's a file box.
      // Only the "C:\fakepath\" text does; that's still the browser's own
      // wording for a picked file, so it's kept as an upload.
      console.log('[recorder] a file pick whose box had gone; kept as an upload');
    }
    const fingerprint = this.fingerprintOf(facts, record);
    // No label element and no snapshot name (a hidden or vanished box): its
    // aria-label, which is what Playwright's selector named it by.
    if (!fingerprint.label && !fingerprint.name) {
      const own = record?.fp.names?.[0] ?? selectorName(action.selector);
      if (own) fingerprint.label = own;
    }
    const accept = record?.fp.accept ?? upload.accept;
    const multiple = record?.fp.multiple ?? upload.multiple;
    if (accept) fingerprint.accept = accept;
    if (multiple) fingerprint.multiple = true;
    fingerprint.inputType ??= 'file';
    return {
      recorderName: action.name,
      action: 'upload',
      locator: action.selector,
      reaimed: false,
      facts,
      record,
      fingerprint,
      pageAlias: this.aliasOf(page),
      origin: record?.fp.origin ?? safeOrigin(page.url()),
      signals: [...(record?.pendingSignals ?? [])] as WorkflowSignal[],
      snapshot: action.ariaSnapshot,
      ref: action.ref,
      at: Date.now(),
      eventTs: record?.pageTs ?? Date.now(),
      // Only the file's name: the page never says where the file was.
      args: { fileNames: upload.fileName ? [upload.fileName] : [] },
    };
  }

  private async updateStep(step: CapturedStep, page: Page, action: RecorderAction): Promise<void> {
    if (step.action === 'upload') {
      // Another file picked into the same box: the last pick counts.
      step.snapshot = action.ariaSnapshot ?? step.snapshot;
      step.ref = action.ref ?? step.ref;
      const name = action.name === 'setInputFiles' ? action.files?.[0]
        : typeof action.text === 'string' && FAKEPATH.test(action.text) ? action.text.replace(FAKEPATH, '') : undefined;
      if (name) step.args = { ...step.args, fileNames: [name] };
      return;
    }
    step.snapshot = action.ariaSnapshot ?? step.snapshot;
    step.ref = action.ref ?? step.ref;
    // A re-aimed click keeps the field's locator: Playwright's still names the box.
    if (action.selector && !step.reaimed) step.locator = preferStable(action.selector, step.record?.fp.stable);
    this.refreshFacts(step, action);
    if (action.name === 'navigate' && action.url) {
      step.args = { ...step.args, url: action.url };
      step.origin = safeOrigin(action.url);
    }
    if (action.name === 'fill') {
      // Drain the extra keystroke records for this element.
      if (step.record) {
        for (const r of this.records) {
          if (sameElement(r, step.record)) r.consumed = true;
        }
      }
      await this.applyFillValue(step, page, action);
    }
  }

  // The page formatted a box after Playwright read it. The fill step for
  // that box keeps what the box showed ("285,000"), which is what the person
  // saw and meant, not the half-formatted text Playwright read ("28,5000").
  // Arrives over a different channel from Playwright's fill, before or after
  // it, so it's also kept for applyFillValue.
  private onSettled(page: Page, m: Record<string, unknown>): void {
    const { docId, elementId, raw, value } = m;
    if (typeof docId !== 'string' || typeof elementId !== 'number' || typeof raw !== 'string' || typeof value !== 'string') return;
    // A box that emptied itself when a choice was picked from its list
    // (react-select): the typing still counts, so the pick can be paired
    // with it (reviewDraft.ts typeaheadPairs).
    if (value === '' && raw !== '' && m.afterPick === true) return;
    this.settled.set(`${docId}:${elementId}`, { page, raw, value });
    if (this.settled.size > 200) this.settled.delete(this.settled.keys().next().value!);
    const step = [...this.steps].reverse().find((s) => s.action === 'fill' && s.record?.page === page
      && s.record.docId === docId && s.record.elementId === elementId);
    if (!step || step.typed !== raw || step.usesSavedLogin === 'password') return;
    if (step.usesSavedLogin === 'username') this.username = value;
    else step.value = value;
  }

  private shownValue(step: CapturedStep, typed: string): string {
    const r = step.record;
    const s = r ? this.settled.get(`${r.docId}:${r.elementId}`) : undefined;
    return s && r && s.page === r.page && s.raw === typed ? s.value : typed;
  }

  private async applyFillValue(step: CapturedStep, page: Page, action: RecorderAction): Promise<void> {
    const typed = action.text ?? '';
    step.typed = typed;
    if (step.usesSavedLogin === 'password' || (await this.isPasswordField(step, page, action))) {
      step.usesSavedLogin = 'password';
      step.value = undefined;
      this.password = typed;
      if (action.ref) this.secretRefs.add(action.ref);
      if (step.ref) this.secretRefs.add(step.ref);
      this.markUsername(step);
      return;
    }
    const text = this.shownValue(step, typed);
    if (step.usesSavedLogin === 'username') {
      this.username = text;
      return;
    }
    step.value = text;
  }

  // Any one signal is enough: the field's own type attribute (read by
  // Playwright, outside the page's scripts), the page record's type or
  // autocomplete, or a password-like name. Errs toward treating it as one.
  private async isPasswordField(step: CapturedStep, page: Page, action: RecorderAction): Promise<boolean> {
    const fp = step.record?.fp;
    if (fp?.inputType === 'password') return true;
    if (fp?.autocomplete && /password/i.test(fp.autocomplete)) return true;
    const names = [step.facts.name, fp?.label, fp?.placeholder, fp?.nameAttr].filter(Boolean) as string[];
    if (names.some((n) => PASSWORD_NAME.test(n))) return true;
    if (action.selector) {
      const type = await page.locator(action.selector).first()
        .getAttribute('type', { timeout: 500 }).catch(() => null);
      if (type?.toLowerCase() === 'password') return true;
    }
    return false;
  }

  // When a password is typed, the closest earlier fill on the same page that
  // looks like a username or email becomes the saved login's username.
  private markUsername(passwordStep: CapturedStep): void {
    if (this.steps.some((s) => s.usesSavedLogin === 'username')) return;
    for (let i = this.steps.length - 1; i >= 0; i--) {
      const s = this.steps[i];
      if (s === passwordStep) continue;
      if (s.pageAlias !== passwordStep.pageAlias || s.action === 'navigate') break;
      if (s.action !== 'fill' || s.usesSavedLogin) continue;
      const fp = s.record?.fp;
      const looksLikeUser = fp?.inputType === 'email'
        || (fp?.autocomplete && /username|email/i.test(fp.autocomplete))
        || [s.facts.name, fp?.label, fp?.placeholder, fp?.nameAttr].some((n) => n && USERNAME_HINT.test(n));
      if (looksLikeUser) {
        s.usesSavedLogin = 'username';
        this.username = s.value;
        s.value = undefined;
      }
      return;
    }
  }

  private fingerprintOf(facts: SnapshotFacts, record?: PageRecord): WorkflowStepFingerprint {
    return fingerprintFromFacts(facts, record?.fp);
  }

  // The fingerprint is built from the first snapshot Playwright sends for an
  // action. If that didn't describe the element (Roblox's "Sign in" button
  // came out as just { tag: 'button' }: no role, no name, no heading), a
  // later snapshot for the same action that does is used instead. One that
  // already has a role and name is kept: the first snapshot is the one
  // closest to the moment of the click. Clicks rarely get a later snapshot
  // (none did in a whole recording, 2026-11-08), so factsOf's selector
  // fallback is what fills them in; this covers typing and anything else
  // Playwright updates.
  private refreshFacts(step: CapturedStep, action: RecorderAction): void {
    if (step.picked || !action.ariaSnapshot) return;
    if (step.facts.role && step.facts.name) return;
    const inner = step.reaimed ? fieldRefInside(action.ariaSnapshot, action.ref) : undefined;
    const facts = step.reaimed
      ? (inner ? factsForRef(action.ariaSnapshot, inner) : factsForSelector(action.ariaSnapshot, step.locator) ?? {})
      : this.factsOf(action);
    if (!facts.role) return;
    if (step.facts.role && (facts.role !== step.facts.role || !facts.name)) return;
    step.facts = facts;
    step.fingerprint = this.fingerprintOf(facts, step.record);
  }

  // The snapshot facts for an action's element: by its ref, else (the ref
  // isn't in its own snapshot) by the role and name in Playwright's selector.
  private factsOf(action: RecorderAction): SnapshotFacts {
    const byRef = factsForRef(action.ariaSnapshot, action.ref);
    if (byRef.role) return byRef;
    return factsForSelector(action.ariaSnapshot, action.selector) ?? byRef;
  }

  // A click the page re-aimed from a plain box to the one text field inside
  // it (pageScript.ts fieldInside). Playwright's selector and snapshot ref
  // still name the box, so the field is described and located on its own:
  //   - facts: the field's line under the box in the snapshot; or, when the
  //     box isn't in the snapshot (a wrapper with one child is left out),
  //     the field's role and name as the page reports them now (a click on a
  //     box doesn't navigate), then its line in the snapshot by those;
  //   - locator: by role and name, the way Playwright writes them, else by
  //     name attribute or placeholder.
  // A locator is kept only if it finds exactly one element on the page now;
  // otherwise the box's own selector stays, and the field's fingerprint is
  // what a replay falls back on.
  private async reaim(page: Page, action: RecorderAction, record: PageRecord, boxFacts: SnapshotFacts):
      Promise<{ facts: SnapshotFacts; locator?: string }> {
    const unique = async (sel: string) => (await page.locator(sel).count().catch(() => 0)) === 1;
    const roleSelector = (role: string, name: string, flag: 'i' | 's') =>
      `internal:role=${role}[name="${escapeForSelector(name)}"${flag}]`;
    // Where it sits still holds when nothing better is known; what it is was the box's.
    const where: SnapshotFacts = { heading: boxFacts.heading, landmark: boxFacts.landmark, frameRef: boxFacts.frameRef };

    const { tag, nameAttr, placeholder, stable } = record.fp;
    const plain: string[] = [];
    if (stable) plain.push(stable);
    if (nameAttr && tag && /^[a-z]+$/.test(tag)) plain.push(`${tag}[name="${escapeForSelector(nameAttr)}"]`);
    if (placeholder) plain.push(`internal:attr=[placeholder="${escapeForSelector(placeholder)}"s]`);
    let plainHit: string | undefined;
    for (const sel of plain) if (await unique(sel)) { plainHit = sel; break; }

    const inner = fieldRefInside(action.ariaSnapshot, action.ref);
    let facts: SnapshotFacts | undefined = inner ? factsForRef(action.ariaSnapshot, inner) : undefined;
    if (!facts?.role && plainHit) {
      const own = roleAndName(await page.locator(plainHit).ariaSnapshot({ timeout: 1_000 }).catch(() => undefined));
      if (own) facts = factsForSelector(action.ariaSnapshot, roleSelector(own.role, own.name, 's')) ?? { ...where, ...own };
    }
    facts ??= where;

    if (facts.role && facts.name) {
      for (const flag of ['i', 's'] as const) {
        const sel = roleSelector(facts.role, facts.name, flag);
        if (await unique(sel)) return { facts, locator: sel };
      }
    }
    return { facts, locator: plainHit };
  }

  // A date picked on a calendar: a click on a box, then clicks (and
  // dropdown choices, for the month and year) in its calendar, and the page
  // wrote a date into the box. Saved as those clicks, the date could never
  // change between runs, and a spreadsheet's date column would have nothing
  // to fill (demoqa's Date of Birth: a click on the box, the year, the
  // month, then the day). So when the box takes typing, the click on it and
  // the calendar steps become one step that types the date, in the format
  // the box showed (dateFormat.ts). When it doesn't, the clicks stay and the
  // review screen says so.
  //
  // The calendar steps are the ones after the click on the box up to the
  // change, all on the same page: clicks, dropdown choices and key presses,
  // none that typed, opened a page or attached a file, and none typing in
  // the box itself (a box the page formatted after typing isn't a calendar).
  private foldCalendars(): void {
    for (const ch of this.boxChanges) {
      if (ch.before === ch.value || !formatsOf(ch.value)) continue;
      const alias = this.aliasOf(ch.page);
      const isBox = (st: CapturedStep) => !!st.record && st.record.page === ch.page && st.record.docId === ch.docId && st.record.elementId === ch.elementId;
      let open = -1;
      for (let i = this.steps.length - 1; i >= 0; i--) {
        const st = this.steps[i];
        if (st.eventTs > ch.ts) continue;
        if (isBox(st) && st.action === 'click') { open = i; break; }
        if (isBox(st)) break; // typed into it since: not a calendar
      }
      if (open < 0) continue;
      let last = open;
      for (let j = open + 1; j < this.steps.length && this.steps[j].eventTs <= ch.ts; j++) {
        const st = this.steps[j];
        const leaves = st.signals.some((g) => g.name === 'navigation' || g.name === 'popup');
        if (st.pageAlias !== alias || !['click', 'select', 'press'].includes(st.action) || leaves || isBox(st)) { last = -1; break; }
        last = j;
      }
      if (last <= open) continue;
      const opener = this.steps[open];
      if (!ch.takesTyping) {
        this.calendarKept.push({ step: opener, value: ch.value });
        continue;
      }
      const dated: CapturedStep = {
        ...opener, action: 'fill', recorderName: 'fill', value: ch.value, typed: ch.value,
        args: { date: { formats: formatsOf(ch.value), calendar: true } }, signals: [], picked: false,
      };
      const folded = this.steps.splice(open, last - open + 1, dated).length;
      console.log(`[recorder] a date picked on a calendar: ${folded} steps saved as one date step`);
    }
  }

  private pushCount(): void {
    const n = this.stepCount();
    const context = this.launched?.context;
    if (!context) return;
    for (const p of context.pages()) {
      // A string expression: the backend's tsconfig has no DOM types.
      p.evaluate(`window[${JSON.stringify(SET_COUNT_FN)}] && window[${JSON.stringify(SET_COUNT_FN)}](${n})`).catch(() => {});
    }
  }

  private async stopWatching(browserOpen = this.state !== 'browser_closed'): Promise<void> {
    const context = this.launched?.context as RecordingContext | undefined;
    if (context && browserOpen) {
      await context._stopRecording?.().catch(() => {});
    }
    await this.queue;
  }

  // Done: stop watching, close the window, and hold everything for the
  // review screen. Nothing is written until saveReview().
  async finish(): Promise<void> {
    if (this.finishing) return this.finishing;
    if (this.state !== 'recording' && this.state !== 'browser_closed') return;
    this.stopping = true;
    this.finishing = (async () => {
      const browserOpen = this.state !== 'browser_closed';
      this.state = 'finishing';
      await this.stopWatching(browserOpen);
      if (this.launched && browserOpen) await closeBrowser(this.launched);
      if (this.stepCount() === 0) {
        this.state = 'empty';
        this.endedAt = Date.now();
        this.forgetSecrets();
      } else {
        this.foldCalendars();
        this.draft = this.buildDraft();
        this.state = 'review';
      }
      recorderEvents.emit('recording:finished', this.status());
    })();
    return this.finishing;
  }

  // The state becomes 'discarded' only once the window is closed, so a
  // caller that sees it can rely on the browser being gone. From review,
  // the window is already closed and nothing has been written.
  async discard(): Promise<void> {
    if (this.state === 'review') {
      this.discarding = true;
      this.clearAll();
      this.state = 'discarded';
      recorderEvents.emit('recording:discarded', this.status());
      return;
    }
    if (this.finishing) return this.finishing;
    if (this.state !== 'recording' && this.state !== 'browser_closed') return;
    this.stopping = true;
    this.discarding = true;
    this.finishing = (async () => {
      const browserOpen = this.state !== 'browser_closed';
      await this.stopWatching(browserOpen);
      if (this.launched && browserOpen) await closeBrowser(this.launched);
      this.clearAll();
      this.state = 'discarded';
      recorderEvents.emit('recording:discarded', this.status());
    })();
    return this.finishing;
  }

  private clearAll(): void {
    this.steps = [];
    this.records = [];
    this.draft = undefined;
    this.forgetSecrets();
    this.endedAt = Date.now();
  }

  private forgetSecrets(): void {
    this.password = undefined;
    this.username = undefined;
    this.secretRefs.clear();
    for (const s of this.steps) s.snapshot = undefined;
    this.records = [];
  }

  // A layer counts as asked for when one of the person's actions came just
  // before it (pageScript.ts layerOf). An action that opened another tab or
  // went to another page asked for that instead, so it doesn't count: on
  // pieinsurance.com the cookie banner came up 0.7 s after "Get a quote",
  // which opened the quote form in a new tab. A confirm dialog's click
  // stays on the page and still counts. An action with no record found
  // still counts.
  private layerFacts(rec: PageRecord): NonNullable<DraftStep['layer']> {
    const { askedAt, ...l } = rec.fp.layer!;
    let unasked = l.unasked;
    if (!unasked && askedAt?.length) {
      const known = [...this.steps.map((s) => s.record), ...this.records]
        .filter((r): r is PageRecord => !!r && r.page === rec.page && r !== rec && (r.kind === 'click' || r.kind === 'keydown'));
      unasked = askedAt.every((t) => {
        // The click record comes a moment after its mouse-down.
        const by = known.filter((r) => r.pageTs >= t && r.pageTs <= t + 1_500).sort((a, b) => a.pageTs - b.pageTs)[0];
        if (!by) return false;
        const signals = this.steps.find((s) => s.record === by)?.signals ?? by.pendingSignals ?? [];
        return signals.some((g) => g.name === 'popup' || g.name === 'navigation');
      });
    }
    return { ...l, unasked, gone: rec.layerGone === true };
  }

  private draftSteps(): DraftStep[] {
    return this.steps.map((s, i) => ({
      stepKey: `s${i + 1}`,
      action: s.action,
      locator: s.locator,
      fingerprint: s.fingerprint,
      value: s.value,
      usesSavedLogin: s.usesSavedLogin,
      opening: s.opening,
      pageAlias: s.pageAlias,
      pageTitle: s.record?.fp.title,
      snapshot: s.snapshot,
      // The clicked element's own text, last in the page record's names.
      optionText: s.action === 'click' ? s.record?.fp.names?.[s.record.fp.names.length - 1] : undefined,
      choiceGroup: s.action === 'click' ? s.record?.fp.choiceGroup : undefined,
      layer: s.action === 'click' && s.record?.fp.layer ? this.layerFacts(s.record) : undefined,
      navigates: s.signals.some((g) => g.name === 'navigation' || g.name === 'popup'),
      description: describe(s),
      // Only a time the page itself gave: a step with no page record has a
      // made-up one (see onAction), which says nothing about a pause.
      eventTs: s.record ? s.eventTs : undefined,
      dateFormats: dateFormatsOf(s),
    }));
  }

  private buildDraft(): RecordingDraft {
    const steps = this.draftSteps();
    return {
      siteKey: this.siteKey,
      stepCount: this.stepCount(),
      suggestedName: guessName(steps, this.siteName, this.siteKey, fallbackName()),
      values: valueRows(steps),
      maybeOptional: maybeOptional(steps),
      repeats: repeatedSteps(steps),
      calendarDates: this.calendarKept.flatMap(({ step, value }) => {
        const i = this.steps.indexOf(step);
        return i < 0 ? [] : [{ stepKey: steps[i].stepKey, label: fieldLabel(steps[i].fingerprint) ?? 'A date', value }];
      }),
      uploads: this.steps.flatMap((s, i) => (s.action === 'upload'
        ? [{ stepKey: steps[i].stepKey, label: uploadLabel(s.fingerprint, s.args.opener), fileName: (s.args.fileNames as string[] | undefined)?.[0] }]
        : [])),
      steps: this.steps.map((s, i) => ({
        stepKey: steps[i].stepKey,
        position: i,
        action: s.action,
        description: describe(s),
        value: s.usesSavedLogin ? undefined : s.value,
        usesSavedLogin: s.usesSavedLogin,
      })),
      usesSavedLogin: this.password !== undefined,
    };
  }

  // Save from the review screen. On failure the recording stays in review
  // so the person can try again; nothing partial is left behind.
  async saveReview(req: SaveRecordingRequest): Promise<void> {
    if (this.state !== 'review' || !this.draft) {
      throw new RecordingError(this.state === 'saved' ? 'This workflow is already saved.' : 'This recording is no longer waiting to be saved.');
    }
    const rows = new Map(this.draft.values.map((v) => [v.stepKey, v]));
    const choices = new Map<string, RecordedValueChoice>();
    for (const c of req.values) {
      const row = rows.get(c.stepKey);
      if (!row) throw new RecordingError(`Step ${c.stepKey} has no value to choose for.`);
      if (c.mode === 'changes' && !row.canChange) {
        throw new RecordingError(`"${row.value}" can't change between runs yet.`);
      }
      // A clicked option that can't become a value slot keeps its text in
      // the click itself, so it can't be stored encrypted either.
      if (c.secret && row.kind === 'option-click' && !row.canChange) {
        throw new RecordingError(`"${row.value}" can't be kept secret.`);
      }
      choices.set(c.stepKey, c);
    }
    // A date that changes between runs is typed the way the site writes
    // dates. When the recorded one didn't show whether that's day or month
    // first, the person said which; NodeBrain never guesses.
    for (const row of this.draft.values) {
      const c = choices.get(row.stepKey);
      const mode = c?.mode ?? row.defaultMode;
      if (row.date && row.date.formats.length > 1 && mode === 'changes' && c?.dateOrder !== 'day' && c?.dateOrder !== 'month') {
        throw new RecordingError(`Say whether this site writes the day or the month first in "${row.label}".`);
      }
    }
    const listed = new Set(this.draft.maybeOptional.map((m) => m.stepKey));
    for (const key of req.optional ?? []) {
      if (!listed.has(key)) throw new RecordingError(`Step ${key} can't be marked as not always appearing here.`);
    }
    // Left out: the pre-marked ones.
    this.optionalKeys = new Set(req.optional ?? this.draft.maybeOptional.filter((m) => m.preMarked).map((m) => m.stepKey));
    // Repeats: left out, every one offered (they start ticked).
    const repeats = new Map((this.draft.repeats ?? []).map((r) => [r.id, r]));
    for (const id of req.dropRepeats ?? []) {
      if (!repeats.has(id)) throw new RecordingError(`Step ${id} isn't a repeat that can be left out.`);
    }
    const dropping = req.dropRepeats ?? [...repeats.keys()];
    this.droppedKeys = new Set(dropping.flatMap((id) => repeats.get(id)!.stepKeys));
    const name = req.name.replace(/\s+/g, ' ').trim() || this.draft.suggestedName;
    this.state = 'saving';
    try {
      this.result = this.save(name, choices);
      this.state = 'saved';
      this.error = undefined;
      this.endedAt = Date.now();
      this.draft = undefined;
      this.forgetSecrets();
      recorderEvents.emit('recording:saved', this.status());
    } catch (err) {
      this.state = 'review';
      this.error = "The workflow couldn't be saved. Nothing was changed. Try again.";
      console.error('[recorder] save failed:', err);
      throw new RecordingError(this.error);
    }
  }

  // Writes everything in one transaction; snapshot files are written first
  // and removed again if the transaction fails.
  private save(name: string, choices: Map<string, RecordedValueChoice>): RecordingResult {
    const draft = this.draft!;
    const dsteps = this.draftSteps();
    const rows = new Map(draft.values.map((v) => [v.stepKey, v]));
    const choiceFor = (key: string): RecordedValueChoice => {
      const row = rows.get(key)!;
      return choices.get(key) ?? { stepKey: key, mode: row.defaultMode, secret: false };
    };

    // Values marked secret are redacted from every snapshot, like the
    // password. A username isn't secret, and replacing it everywhere would
    // also wipe matching page text ("Admin" menus).
    const secrets = this.password ? [this.password] : [];
    for (const row of draft.values) if (choiceFor(row.stepKey).secret && row.value) secrets.push(row.value);
    const secretRefs = [...this.secretRefs];

    const snapshotDir = path.join(getDataDir(), 'workflow-snapshots', uuidv4());
    fs.mkdirSync(snapshotDir, { recursive: true });
    const snapshotPaths: (string | undefined)[] = this.steps.map((s, i) => {
      if (!s.snapshot || this.droppedKeys.has(dsteps[i].stepKey)) return undefined;
      const file = path.join(snapshotDir, `${dsteps[i].stepKey}.yaml`);
      fs.writeFileSync(file, redactSnapshot(s.snapshot, secrets, secretRefs), 'utf8');
      return file;
    });

    try {
      return dbTransaction(() => {
        let siteAgent = getSiteAgentBySiteKey(this.siteKey)
          ?? createSiteAgent({ siteKey: this.siteKey, name: this.siteName, startUrl: this.startUrl, profileDir: this.profileDir });
        if (!siteAgent.profileDir) siteAgent = updateSiteAgent(siteAgent.id, { profileDir: this.profileDir }) ?? siteAgent;
        // A site saved before its page gave its name keeps the domain-made one
        // only until a recording finds better.
        if (siteAgent.name !== this.siteName && isDefaultSiteName(this.siteKey, siteAgent.name)) {
          siteAgent = updateSiteAgent(siteAgent.id, { name: this.siteName }) ?? siteAgent;
        }

        let savedLogin = false;
        if (this.password !== undefined) {
          const payload = JSON.stringify({ ...(this.username !== undefined ? { username: this.username } : {}), password: this.password });
          const existing = siteAgent.credentialId ? getCredentialById(siteAgent.credentialId) : null;
          if (existing && existing.provider === SITE_LOGIN_PROVIDER) {
            updateCredential(existing.id, payload);
          } else {
            const cred = createCredential(
              `${this.siteName} sign-in`, SITE_LOGIN_PROVIDER, payload,
              `Saved while recording on ${this.siteKey}`, safeOrigin(this.startUrl),
            );
            siteAgent = updateSiteAgent(siteAgent.id, { credentialId: cred.id }) ?? siteAgent;
          }
          savedLogin = true;
        }

        const workflow = createWorkflow({ siteAgentId: siteAgent.id, name });

        // Every value marked "Changes" becomes an input field, and so does
        // every file attached: a file is never "always this", since the page
        // never said where on the computer it was. In step order.
        const usedKeys = new Set<string>();
        const fieldIds = new Map<string, string>();
        const stepIndex = new Map(dsteps.map((d, i) => [d.stepKey, i]));
        const asks: Array<{ stepKey: string; row?: RecordedValue; upload?: RecordedUpload }> = [
          ...draft.values.filter((row) => choiceFor(row.stepKey).mode === 'changes').map((row) => ({ stepKey: row.stepKey, row })),
          ...(draft.uploads ?? []).filter((u) => !this.droppedKeys.has(u.stepKey)).map((upload) => ({ stepKey: upload.stepKey, upload })),
        ].sort((a, b) => (stepIndex.get(a.stepKey) ?? 0) - (stepIndex.get(b.stepKey) ?? 0));
        for (const ask of asks) {
          if (ask.upload) {
            const field = createField(workflow.id, {
              key: fieldKeyFor(ask.upload.label, usedKeys),
              label: ask.upload.label,
              kind: 'file',
              secret: false,
              recordedValue: ask.upload.fileName,
              required: true,
              position: fieldIds.size,
            });
            fieldIds.set(ask.stepKey, field.id);
            continue;
          }
          const row = ask.row!;
          const choice = choiceFor(row.stepKey);
          const field = createField(workflow.id, {
            key: fieldKeyFor(row.label, usedKeys),
            label: row.label,
            kind: row.kind === 'text' ? 'text' : 'option',
            secret: choice.secret,
            recordedValue: row.value,
            required: true,
            position: fieldIds.size,
            choices: row.choices,
          });
          fieldIds.set(row.stepKey, field.id);
        }

        // A typeahead row's click, keyed by the click's step.
        const pickRows = new Map(draft.values.filter((v) => v.pickStepKey).map((v) => [v.pickStepKey!, v]));

        const inputs: StepInput[] = this.steps.map((s, i) => {
          const key = dsteps[i].stepKey;
          const input: StepInput = {
            stepKey: key,
            position: i,
            action: s.action,
            locator: s.locator,
            fingerprint: s.fingerprint,
            pageAlias: s.pageAlias,
            origin: s.origin,
            args: s.args,
            signals: s.signals,
            snapshotPath: snapshotPaths[i],
            optional: this.optionalKeys.has(key),
          };
          if (s.action === 'upload' && fieldIds.has(key)) {
            return { ...input, valueSource: 'field', fieldId: fieldIds.get(key), valueTarget: 'file' };
          }
          if (s.usesSavedLogin) {
            input.valueSource = 'credential';
            input.valueTarget = 'text';
            input.credentialPart = s.usesSavedLogin;
            return input;
          }
          const paired = pickRows.get(key);
          if (paired) {
            // The click of a typeahead pick: it picks whatever choice the run
            // asks for, matched in the list the typing opened (replayEngine
            // pickTyped). "Always this" keeps it exactly as recorded.
            const choice = choiceFor(paired.stepKey);
            const fieldId = fieldIds.get(paired.stepKey);
            if (!fieldId && !choice.secret) return input;
            const fp = { ...s.fingerprint, role: 'option', name: paired.value };
            return {
              ...input,
              ...(fieldId ? { valueSource: 'field' as const, fieldId }
                : { valueSource: 'literal' as const, literalValue: paired.value, literalSecret: true }),
              valueTarget: 'locator', locator: `internal:role=option[name="${WORKFLOW_VALUE_PLACEHOLDER}"s]`,
              fingerprint: templateFingerprint(fp, paired.value),
              args: { ...s.args, picksTyped: true },
            };
          }
          const row = rows.get(key);
          if (!row) return input; // a click or navigation: nothing to vary
          const choice = choiceFor(key);
          const fieldId = fieldIds.get(key);
          const source: Partial<StepInput> = fieldId
            ? { valueSource: 'field', fieldId }
            : { valueSource: 'literal', literalValue: row.value, literalSecret: choice.secret };

          if (row.kind === 'typeahead') {
            // The typing of a typeahead pick. "Always this" types what was
            // typed when recording. Otherwise it types the run's choice; the
            // search text typed when recording is kept (unless secret) to
            // type instead when the run's choice is the recorded one, so
            // that run goes exactly as recorded.
            if (!fieldId && !choice.secret) return { ...input, valueSource: 'literal', literalValue: s.value, valueTarget: 'text' };
            const args = choice.secret ? { ...s.args, typeahead: true } : { ...s.args, typeahead: true, searchText: s.value };
            return { ...input, ...source, valueTarget: 'text', args };
          }
          if (row.kind === 'option-click') {
            // A clicked option carries its value in the locator. Plain
            // "Always this" keeps the click exactly as recorded; otherwise
            // the option's name becomes the value slot, so the value (secret
            // or not) isn't baked into the locator.
            if (!fieldId && !choice.secret) return input;
            const template = templateLocator(s.locator, s.fingerprint.name ?? '');
            if (!template) {
              throw new Error(`step ${key}: option can't be turned into a value slot`);
            }
            return {
              ...input, ...source, valueTarget: 'locator', locator: template,
              fingerprint: templateFingerprint(s.fingerprint, row.value),
            };
          }
          if (row.kind === 'option') {
            // A secret choice keeps none of the recorded option text in args.
            const args = choice.secret ? { matchBy: s.args.matchBy === 'label' ? 'label' : 'value' } : s.args;
            return { ...input, ...source, valueTarget: 'option', args };
          }
          // A date typed the way the site writes dates (replayEngine rewrites
          // the run's date into this format). Only for one that changes.
          // calendar: the box opens a calendar (it was picked on one when
          // recording); the run closes it after typing.
          const { date: recorded, ...args } = s.args;
          const format = fieldId && row.date ? dateFormatFor(row.date.formats, choice.dateOrder) : undefined;
          const calendar = (recorded as { calendar?: unknown } | undefined)?.calendar === true;
          const date = { ...(format ? { format } : {}), ...(calendar ? { calendar: true } : {}) };
          return { ...input, ...source, valueTarget: 'text', args: Object.keys(date).length ? { ...args, date } : args };
        });

        // A repeat the person chose to leave out isn't saved. The others keep
        // their keys (s16, s17, s20…), so the snapshots and the review
        // screen's keys still line up; positions close the gap.
        const kept = inputs.filter((s) => !this.droppedKeys.has(s.stepKey)).map((s, i) => ({ ...s, position: i }));
        const version = createVersion(workflow.id, { reason: 'recorded' }, kept);
        return {
          siteAgent,
          workflow: { ...workflow, currentVersionId: version.id },
          version,
          steps: draft.steps.filter((s) => !this.droppedKeys.has(s.stepKey)),
          savedLogin,
          fieldCount: fieldIds.size,
        };
      });
    } catch (err) {
      fs.rmSync(snapshotDir, { recursive: true, force: true });
      throw err;
    }
  }
}

// A step's fingerprint: the aria snapshot's facts merged with the page's own
// record of the element (pageScript.ts). Also used by workflow repair, so a
// repaired step is described the same way as a recorded one.
export function fingerprintFromFacts(facts: SnapshotFacts, fp?: PageRecord['fp']): WorkflowStepFingerprint {
  const out: WorkflowStepFingerprint = {
    role: facts.role,
    name: facts.name,
    label: fp?.label,
    placeholder: fp?.placeholder,
    nameAttr: fp?.nameAttr,
    testId: fp?.testId,
    tag: fp?.tag,
    inputType: fp?.inputType,
    autocomplete: fp?.autocomplete,
    heading: facts.heading,
    landmark: facts.landmark,
    container: facts.container,
    urlPath: fp?.urlPath,
    ordinal: facts.ordinal,
    framePath: fp?.framePath,
    fieldIndex: typeof fp?.fieldIndex === 'number' ? fp.fieldIndex : undefined,
    shownPlaceholder: fp?.shownPlaceholder,
    rowLabel: fp?.rowLabel,
    rowBoxes: typeof fp?.rowBoxes === 'number' ? fp.rowBoxes : undefined,
    rowIndex: typeof fp?.rowIndex === 'number' ? fp.rowIndex : undefined,
  };
  for (const k of Object.keys(out) as (keyof WorkflowStepFingerprint)[]) if (out[k] === undefined) delete out[k];
  return out;
}

export type PageElementFacts = PageRecord['fp'];

// The name a Playwright selector found its element by, from its last part:
// internal:label="Extra attachment"i, internal:role=button[name="Signed form"i].
function selectorName(selector: string | undefined): string | undefined {
  const last = selector?.split(' >> ').pop() ?? '';
  const m = /^internal:label="((?:[^"\\]|\\.)*)"[is]?$/.exec(last) ?? /\[name="((?:[^"\\]|\\.)*)"[is]?\]$/.exec(last);
  return m ? m[1].replace(/\\(.)/g, '$1') : undefined;
}

// A key press that can't have done anything on a button, label or drop area:
// one printable character, Shift at most (recorder modifier bits: 1 Alt,
// 2 Control, 4 Meta, 8 Shift).
function isStrayKey(s: CapturedStep, pageAlias: string): boolean {
  if (s.action !== 'press' || s.pageAlias !== pageAlias || s.signals.length) return false;
  const key = typeof s.args.key === 'string' ? s.args.key : '';
  const mods = typeof s.args.modifiers === 'number' ? s.args.modifiers : 0;
  return [...key].length === 1 && key !== ' ' && (mods & ~8) === 0;
}

// Something a person types into: typing there changes it, so key presses on
// it are never treated as stray.
function typedInto(s: CapturedStep): boolean {
  const fp = s.fingerprint;
  const role = fp.role ?? '';
  return ['textbox', 'searchbox', 'combobox', 'spinbutton'].includes(role)
    || fp.tag === 'textarea' || (fp.tag === 'input' && !['button', 'submit', 'reset', 'file', 'checkbox', 'radio', 'image'].includes(fp.inputType ?? 'text'));
}

// A file box's name on the run form: the page's own label for it. The
// browser's words on the button itself ("Choose File", "No file chosen")
// aren't a label; with nothing else, it's "Attachment".
export const UPLOAD_FALLBACK_LABEL = 'Attachment';
const CHOOSER_WORDS = /^(choose|select|browse|pick|add)( an?| your)? files?( to upload)?\W*$|^no files? (chosen|selected)$|^browse\W*$|^upload( an?)?( files?)?$/i;

// A box with no label of its own, opened from a drop area or button ("Drop a
// receipt here, or click to choose one"), is named by what opened it: that's
// the page's own wording for it.
export function uploadLabel(fp: WorkflowStepFingerprint, opener?: unknown): string {
  const by = (opener && typeof opener === 'object' ? (opener as { fingerprint?: WorkflowStepFingerprint }).fingerprint : undefined);
  for (const raw of [fp.label, fp.name, fp.placeholder, by?.label, by?.name, fp.rowLabel, by?.rowLabel]) {
    // Chrome can add the box's state to its name: "Invoice file: No file chosen".
    const t = raw?.replace(/\s+/g, ' ').replace(/:?\s*no files? (chosen|selected)$/i, '').trim();
    if (t && !CHOOSER_WORDS.test(t) && !t.includes(WORKFLOW_VALUE_PLACEHOLDER)) return t.length > 80 ? `${t.slice(0, 77).trimEnd()}…` : t;
  }
  return UPLOAD_FALLBACK_LABEL;
}

function dateFormatFor(formats: string[], order: 'day' | 'month' | undefined): string | undefined {
  if (formats.length === 1) return formats[0];
  return order ? formats.find((f) => orderOf(f) === order) : undefined;
}

// The formats a typed or calendar-picked date was written in (dateFormat.ts
// formatsOf): two when the shown date doesn't settle whether the day or the
// month comes first. Only for a box someone types a line of text or a date
// into, and only when its whole text is a date.
function dateFormatsOf(s: CapturedStep): string[] | undefined {
  if (s.action !== 'fill' || s.usesSavedLogin) return undefined;
  const folded = (s.args.date as { formats?: unknown } | undefined)?.formats;
  if (Array.isArray(folded) && folded.every((x) => typeof x === 'string')) return folded as string[];
  if (!s.value || s.fingerprint.tag === 'textarea') return undefined;
  const type = s.fingerprint.inputType;
  if (type && !['text', 'date', 'search'].includes(type)) return undefined;
  return formatsOf(s.value) ?? undefined;
}

function fallbackName(): string {
  return `Recorded ${new Date().toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' })}`;
}

// A frame's address as the page script writes it into framePath:
// origin + path, no query or fragment.
function frameAddress(url: string): string | undefined {
  try {
    const u = new URL(url);
    return u.origin + u.pathname;
  } catch {
    return undefined;
  }
}

function safeOrigin(url: string): string | undefined {
  try {
    const o = new URL(url).origin;
    return o === 'null' ? undefined : o;
  } catch {
    return undefined;
  }
}

function describe(s: CapturedStep): string {
  const unnamed: Record<string, string> = {
    combobox: 'a dropdown', listbox: 'a list', checkbox: 'a checkbox', radio: 'an option', switch: 'a switch',
    spinbutton: 'a number field', searchbox: 'a search box', textbox: 'a text field',
  };
  const what = s.fingerprint.name || fieldLabel(s.fingerprint)
    || (s.facts.role && unnamed[s.facts.role]) || 'a field';
  const roleWord: Record<string, string> = { button: 'button', link: 'link', checkbox: 'checkbox', radio: 'option', tab: 'tab', option: 'option', menuitem: 'menu item' };
  const kind = s.facts.role ? roleWord[s.facts.role] : undefined;
  switch (s.action) {
    case 'navigate': {
      const url = String(s.args.url ?? '');
      return s.opening ? `Opened ${shortUrl(url)}` : `Went to ${shortUrl(url)}`;
    }
    case 'click': {
      // A choice in a list whose name didn't reach the fingerprint (a <p>
      // inside the option was clicked): its text from the page record.
      const optionText = s.fingerprint.role === 'option' || /internal:role=option\[/.test(s.locator ?? '')
        ? s.record?.fp.names?.[s.record.fp.names.length - 1] : undefined;
      const name = s.fingerprint.name || optionText || fieldLabel(s.fingerprint);
      const word = kind ?? (optionText ? 'option' : undefined);
      return name ? `Clicked "${name}"${word ? ` ${word}` : ''}` : 'Clicked on the page';
    }
    case 'fill':
      if (s.usesSavedLogin === 'password') return `Typed your password into ${what}`;
      if (s.usesSavedLogin === 'username') return `Typed your saved sign-in name into ${what}`;
      return s.value ? `Typed "${s.value}" into ${what}` : `Cleared ${what}`;
    case 'select':
      return `Chose "${s.value ?? ''}" in ${what}`;
    case 'press':
      return `Pressed ${s.args.key === ' ' ? 'Space' : String(s.args.key)}`;
    case 'check':
      return `Ticked ${what}`;
    case 'uncheck':
      return `Unticked ${what}`;
    case 'upload': {
      const label = uploadLabel(s.fingerprint, s.args.opener);
      return label === UPLOAD_FALLBACK_LABEL ? 'Attaches a file' : `Attaches a file to "${label}"`;
    }
    default:
      return s.action;
  }
}

function shortUrl(url: string): string {
  try {
    const u = new URL(url);
    return u.host.replace(/^www\./, '') + (u.pathname === '/' ? '' : u.pathname);
  } catch {
    return url;
  }
}

function sameElement(a: PageRecord, b: PageRecord): boolean {
  return a.page === b.page && a.docId === b.docId && a.elementId === b.elementId;
}
