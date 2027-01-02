// Anonymous statistics on this computer: whether the person said yes, the
// random install ID, and the queue of events waiting to be sent
// (telemetrySender.ts sends them). Nothing is written without a yes. The
// install ID is made when they say yes and deleted when they turn it off.
import * as crypto from 'crypto';
import * as fs from 'fs';
import { buildLine, dayOf, rebuildLine } from './statsEvents';

const QUEUE_MAX_BYTES = 5 * 1024 * 1024;
const KEY = 'statistics';

export type Consent = 'unset' | 'granted' | 'denied';

export interface StatisticsState {
  consent: Consent;
  installId?: string; // only while consent is 'granted'
  asked?: boolean; // the one-time question has been shown, whatever came of it
  lastActiveDay?: string; // app_active goes out at most once a day
}

// electron-store, or a stand-in in tests.
export interface StateStore {
  get(key: string): unknown;
  set(key: string, value: unknown): void;
  delete(key: string): void;
}

export interface StatisticsOptions {
  store: StateStore;
  queuePath: string;
  appVersion: string;
  osRelease: string;
  aiOn: () => boolean;
  log: (msg: string) => void;
  now?: () => Date;
}

export class Statistics {
  // They turned it off and that couldn't be saved: nothing is kept or sent
  // for as long as NodeBrain runs, whatever the saved choice still says.
  private offUnsaved = false;

  constructor(private o: StatisticsOptions) {}

  private now(): Date { return this.o.now?.() ?? new Date(); }

  private state(): StatisticsState {
    try {
      const s = this.o.store.get(KEY) as StatisticsState | undefined;
      if (s && ['unset', 'granted', 'denied'].includes(s.consent)) return s;
    } catch { /* unreadable: as if never asked */ }
    return { consent: 'unset' };
  }

  consent(): Consent { return this.state().consent; }

  isOn(): boolean {
    const s = this.state();
    return s.consent === 'granted' && !!s.installId && !this.offUnsaved;
  }

  // Versions up to 0.7.0 asked about different statistics. A no stays a no,
  // and so does a question that was shown and never answered. A yes was to
  // something else, so it counts as not asked yet. Their install ID and
  // anything not yet sent are deleted.
  migrate(): void {
    try {
      const { store } = this.o;
      if (store.get(KEY) !== undefined) return;
      const old = store.get('telemetry') as { consent?: unknown } | undefined;
      const no = old?.consent === 'denied' || (old?.consent !== 'granted' && store.get('telemetryConsentPrompted') === true);
      this.clearQueue();
      store.set(KEY, { consent: no ? 'denied' : 'unset' });
      for (const key of ['telemetry', 'telemetryConsentPrompted', 'telemetryLaunchHistory']) store.delete(key);
    } catch (err) {
      this.o.log(`[STATS] couldn't carry over the earlier choice: ${err}`);
    }
  }

  // Whether to show the one-time question to someone already set up (new
  // installs answer it in the wizard). Marked as shown before it's shown, so
  // closing NodeBrain with it open counts as a no.
  takeQuestion(setupComplete: boolean): boolean {
    const s = this.state();
    if (!setupComplete || s.consent !== 'unset' || s.asked) return false;
    try {
      this.o.store.set(KEY, { ...s, asked: true });
      return this.state().asked === true;
    } catch (err) {
      this.o.log(`[STATS] question not shown, its flag couldn't be saved: ${err}`);
      return false;
    }
  }

  // The one place the choice changes. Returns what is really saved, read
  // back: when saving fails that's the earlier choice, and `saved` is false.
  setConsent(on: boolean): { consent: Consent; saved: boolean } {
    const wanted: Consent = on ? 'granted' : 'denied';
    const before = this.state();
    if (!on) this.offUnsaved = true;
    if (!(on && before.consent === 'granted' && before.installId)) {
      this.clearQueue();
      try {
        this.o.store.set(KEY, on
          ? { consent: 'granted', installId: crypto.randomUUID(), asked: true }
          : { consent: 'denied', asked: true });
      } catch (err) {
        this.o.log(`[STATS] the choice couldn't be saved: ${err}`);
      }
    }
    const consent = this.consent();
    const saved = consent === wanted;
    if (saved) this.offUnsaved = false;
    this.o.log(`[STATS] sharing ${saved ? (on ? 'on' : 'off') : 'unchanged, saving failed'}`);
    return { consent, saved };
  }

  // Reset all data: the choice, the install ID and the queue all go.
  reset(): void {
    this.offUnsaved = true;
    this.clearQueue();
    try { this.o.store.delete(KEY); } catch (err) { this.o.log(`[STATS] reset failed: ${err}`); }
  }

  // Keeps an event for sending. Never throws: statistics must not affect the app.
  record(event: unknown, properties: unknown): boolean {
    try {
      const { installId } = this.state();
      if (!this.isOn() || !installId) return false;
      const line = buildLine(event, properties, {
        installId, appVersion: this.o.appVersion, osRelease: this.o.osRelease, now: this.now(),
      });
      if (!line) {
        this.o.log("[STATS] an event that isn't on the lists was dropped");
        return false;
      }
      fs.appendFileSync(this.o.queuePath, line + '\n');
      this.trimQueue();
      return true;
    } catch (err) {
      this.o.log(`[STATS] an event was dropped: ${err}`);
      return false;
    }
  }

  // NodeBrain was open today. Called before every send.
  recordActive(): void {
    const today = dayOf(this.now());
    const s = this.state();
    if (!this.isOn() || s.lastActiveDay === today) return;
    if (!this.record('app_active', { ai_on: this.o.aiOn() ? 'yes' : 'no' })) return;
    try { this.o.store.set(KEY, { ...s, lastActiveDay: today }); } catch { /* may go out twice today */ }
  }

  // For the sender: makes a queued line again from the lists, or null.
  rebuilder(): (line: string) => string | null {
    const installId = this.state().installId ?? '';
    const now = this.now();
    return (line) => rebuildLine(line, installId, now);
  }

  private clearQueue(): void {
    try {
      fs.rmSync(this.o.queuePath, { force: true });
    } catch (err) {
      // What's left carries the old install ID, so it's never sent (rebuildLine).
      this.o.log(`[STATS] the queue couldn't be deleted: ${err}`);
    }
  }

  // A queue nobody empties (offline for months) loses its oldest quarter.
  private trimQueue(): void {
    if (fs.statSync(this.o.queuePath).size <= QUEUE_MAX_BYTES) return;
    const lines = fs.readFileSync(this.o.queuePath, 'utf8').split('\n').filter(Boolean);
    fs.writeFileSync(this.o.queuePath, lines.slice(Math.floor(lines.length / 4)).join('\n') + '\n');
  }
}
