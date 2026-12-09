import { useState } from 'react';
import { CheckCircle2, ChevronDown, ChevronRight, Paperclip } from 'lucide-react';
import type { RecordedValue, RecordedValueMode, RecordingStatus } from '@shared/types';
import { useStore } from '../../stores/appStore';
import { api } from '../../utils/api';
import { toast } from '../shared/Toast';

// The review screen that opens after a recording's Done (sketch G). The
// recording is held by the backend until Save workflow or Discard; nothing
// is written before Save.
export function RecordingReview() {
  const review = useStore((s) => s.recordingReview);
  if (!review?.draft) return null;
  // Keyed by recording so a new recording starts with fresh choices.
  return <ReviewDialog key={review.id} status={review} />;
}

interface RowChoice {
  mode: RecordedValueMode;
  secret: boolean;
  dateOrder?: 'day' | 'month';
}

// A date whose recorded text didn't show whether the site writes the day or
// the month first (03/12/2001), and that will change between runs: the
// person has to say which before saving. NodeBrain never guesses.
const needsOrder = (v: RecordedValue, c: RowChoice | undefined) =>
  (v.date?.formats.length ?? 0) > 1 && c?.mode === 'changes' && !c.dateOrder;

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

function ReviewDialog({ status }: { status: RecordingStatus }) {
  const draft = status.draft!;
  const setRecordingReview = useStore((s) => s.setRecordingReview);
  const noteWorkflowsChanged = useStore((s) => s.noteWorkflowsChanged);
  const [name, setName] = useState(draft.suggestedName);
  const [choices, setChoices] = useState<Record<string, RowChoice>>(() =>
    Object.fromEntries(draft.values.map((v) => [v.stepKey, { mode: v.canChange ? v.defaultMode : 'fixed', secret: false }])),
  );
  // Steps ticked "doesn't always appear": the pre-marked ones to begin with.
  const [optional, setOptional] = useState<Record<string, boolean>>(() =>
    Object.fromEntries((draft.maybeOptional ?? []).map((m) => [m.stepKey, m.preMarked])),
  );
  // Repeats to leave out: all of them to begin with.
  const [drop, setDrop] = useState<Record<string, boolean>>(() =>
    Object.fromEntries((draft.repeats ?? []).map((r) => [r.id, true])),
  );
  const [showAll, setShowAll] = useState(false);
  const [busy, setBusy] = useState<'save' | 'discard' | null>(null);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [error, setError] = useState<string | null>(status.error ?? null);

  const setChoice = (stepKey: string, patch: Partial<RowChoice>) =>
    setChoices((c) => ({ ...c, [stepKey]: { ...c[stepKey], ...patch } }));

  const trimmedName = name.trim();
  // Every file attached is asked for on each run (it can't be "always this").
  const uploads = draft.uploads ?? [];
  const changingCount = draft.values.filter((v) => choices[v.stepKey]?.mode === 'changes').length + uploads.length;
  const orderMissing = draft.values.some((v) => needsOrder(v, choices[v.stepKey]));

  async function save() {
    if (!trimmedName || busy || orderMissing) return;
    setBusy('save');
    setError(null);
    try {
      const saved = await api.saveRecording(status.id, {
        name: trimmedName,
        values: draft.values.map((v) => ({ stepKey: v.stepKey, ...choices[v.stepKey] })),
        optional: Object.keys(optional).filter((k) => optional[k]),
        dropRepeats: Object.keys(drop).filter((k) => drop[k]),
      });
      const asks = saved.result?.fieldCount ?? 0;
      toast.success(asks
        ? `Saved "${trimmedName}". Each time it runs, it will ask you for ${plural(asks, 'thing', 'things')}.`
        : `Saved "${trimmedName}".`);
      setRecordingReview(null);
      // The list behind this dialog shows the new workflow right away.
      noteWorkflowsChanged();
    } catch (err) {
      setError(err instanceof Error && err.message !== 'backend unreachable'
        ? err.message
        : "Couldn't reach NodeBrain to save. Try again in a moment.");
      setBusy(null);
    }
  }

  async function discard() {
    if (busy) return;
    if (!confirmDiscard) {
      setConfirmDiscard(true);
      return;
    }
    setBusy('discard');
    try {
      await api.discardRecording(status.id);
      setRecordingReview(null);
    } catch {
      setError("Couldn't reach NodeBrain to discard. Try again in a moment.");
      setBusy(null);
    }
  }

  const userSteps = draft.steps.filter((s) => s.position > 0 || s.action !== 'navigate');
  const opening = draft.steps.length > userSteps.length ? draft.steps[0] : undefined;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center">
      <div className="absolute inset-0 bg-black/60 backdrop-blur-sm" />

      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="recording-review-title"
        className="relative w-full max-w-xl mx-4 max-h-[90vh] flex flex-col bg-brain-surface border border-brain-border rounded-xl shadow-2xl animate-slide-up"
      >
        {/* Header */}
        <div className="flex items-start gap-2.5 px-5 py-4 border-b border-brain-border">
          <CheckCircle2 size={18} className="text-brain-success flex-shrink-0 mt-px" />
          <div className="min-w-0">
            <p id="recording-review-title" className="text-[15px] leading-snug font-medium text-brain-text">
              Got it — {plural(draft.stepCount, 'step', 'steps')} on {draft.siteKey}
            </p>
            <p className="text-[13px] text-brain-text-dim mt-0.5">Tick anything you'll type differently next time</p>
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-5">
          <div>
            <label htmlFor="recording-review-name" className="block text-xs font-medium text-brain-text-dim mb-1.5">
              Call this workflow
            </label>
            <input
              id="recording-review-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              maxLength={120}
              placeholder="For example: Get a quote"
              className="w-full bg-brain-bg border border-brain-border rounded-lg px-3 py-2 text-sm text-brain-text placeholder-brain-text-dim focus:outline-none focus:border-brain-accent transition-colors"
            />
            {!trimmedName && <p className="text-xs text-brain-warning mt-1.5">Give it a name so you can find it later.</p>}
          </div>

          <div>
            <p className="text-xs font-medium text-brain-text-dim uppercase tracking-wider mb-2">What you entered</p>
            {draft.values.length === 0 ? (
              <div className="rounded-lg border border-dashed border-brain-border px-4 py-3 text-sm text-brain-text-dim">
                Nothing you entered needs to change. Each time this runs, it will do exactly what you just did.
              </div>
            ) : (
              <>
                <ul className="space-y-2">
                  {draft.values.map((v) => (
                    <ValueRow key={v.stepKey} value={v} choice={choices[v.stepKey]} onChange={(p) => setChoice(v.stepKey, p)} />
                  ))}
                </ul>
                <p className="text-xs text-brain-text-muted mt-2">
                  Hidden entries are encrypted and never shown again. Good for confidential details.
                </p>
                {(draft.calendarDates ?? []).map((d) => (
                  <p key={d.stepKey} className="text-xs text-brain-text-dim mt-2">
                    {d.label}: {d.value} was picked on a calendar, and that box doesn’t take typing, so it’s saved as those calendar clicks. Every run picks this same date.
                  </p>
                ))}
              </>
            )}
          </div>

          {uploads.length > 0 && (
            <div>
              <p className="text-xs font-medium text-brain-text-dim uppercase tracking-wider mb-1">Files it attaches</p>
              <p className="text-xs text-brain-text-muted mb-2">
                Each time this runs, you choose the file, or attach it yourself in the browser when the run gets there.
              </p>
              <ul className="space-y-2">
                {uploads.map((u) => (
                  <li key={u.stepKey} className="flex items-center gap-3 rounded-lg border border-brain-border bg-brain-bg px-3 py-2.5">
                    <Paperclip size={14} className="flex-shrink-0 text-brain-text-dim" />
                    <div className="min-w-0 flex-1">
                      <p className="text-sm text-brain-text truncate" title={u.label}>Attaches a file{u.label === 'Attachment' ? '' : ` to "${u.label}"`}</p>
                      {u.fileName && (
                        <p className="text-xs text-brain-text-dim truncate" title={u.fileName}>You attached {u.fileName} this time</p>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {(draft.maybeOptional ?? []).length > 0 && (
            <div>
              <p className="text-xs font-medium text-brain-text-dim uppercase tracking-wider mb-1">Might not show up every time</p>
              <p className="text-xs text-brain-text-muted mb-2">
                Pop-ups and banners you closed. Ticked ones are skipped when they don't appear; unticked ones stop the run if they're missing.
              </p>
              <ul className="space-y-2">
                {draft.maybeOptional.map((m) => (
                  <li key={m.stepKey} className="flex items-center gap-3 rounded-lg border border-brain-border bg-brain-bg px-3 py-2.5">
                    <div className="min-w-0 flex-1">
                      <p className="text-sm text-brain-text truncate" title={m.description}>{m.description}</p>
                      <p className="text-xs text-brain-text-dim truncate">{m.reason.charAt(0).toUpperCase() + m.reason.slice(1)}</p>
                    </div>
                    <label className="flex flex-shrink-0 items-center gap-1.5 text-xs text-brain-text-dim cursor-pointer">
                      <input
                        type="checkbox"
                        checked={!!optional[m.stepKey]}
                        onChange={(e) => setOptional((o) => ({ ...o, [m.stepKey]: e.target.checked }))}
                        className="accent-brain-accent"
                      />
                      Doesn't always appear
                    </label>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {(draft.repeats ?? []).length > 0 && (
            <div>
              <p className="text-xs font-medium text-brain-text-dim uppercase tracking-wider mb-1">Done twice</p>
              <p className="text-xs text-brain-text-muted mb-2">
                You did this twice and the page didn't change in between. Drop the repeat? Untick it if you meant to do it twice.
              </p>
              <ul className="space-y-2">
                {draft.repeats.map((r) => (
                  <li key={r.id} className="flex items-center gap-3 rounded-lg border border-brain-border bg-brain-bg px-3 py-2.5">
                    <p className="min-w-0 flex-1 text-sm text-brain-text truncate" title={r.description}>{r.description}</p>
                    <label className="flex flex-shrink-0 items-center gap-1.5 text-xs text-brain-text-dim cursor-pointer">
                      <input
                        type="checkbox"
                        checked={!!drop[r.id]}
                        onChange={(e) => setDrop((d) => ({ ...d, [r.id]: e.target.checked }))}
                        className="accent-brain-accent"
                      />
                      Drop the repeat
                    </label>
                  </li>
                ))}
              </ul>
            </div>
          )}

          <div>
            <button
              type="button"
              onClick={() => setShowAll((s) => !s)}
              aria-expanded={showAll}
              className="flex items-center gap-1 text-xs text-brain-accent hover:text-brain-text transition-colors"
            >
              {showAll ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
              {showAll ? 'Hide the steps' : `See all ${plural(draft.stepCount, 'step', 'steps')}`}
            </button>
            {showAll && (
              <div className="mt-2 rounded-lg border border-brain-border bg-brain-bg px-3 py-2">
                {opening && <p className="text-xs text-brain-text-muted py-1">{opening.description}</p>}
                <ol className="space-y-1">
                  {userSteps.map((s, i) => (
                    <li key={s.stepKey} className="flex gap-2 text-xs text-brain-text py-0.5">
                      <span className="w-5 text-right text-brain-text-muted font-mono flex-shrink-0">{i + 1}</span>
                      <span className="min-w-0 break-words">{s.description}</span>
                    </li>
                  ))}
                </ol>
              </div>
            )}
          </div>

          {error && <p role="alert" className="text-xs text-brain-error">{error}</p>}
        </div>

        {/* Footer */}
        <div className="flex items-center gap-2 px-5 py-4 border-t border-brain-border">
          <p className="text-xs text-brain-text-muted mr-auto">
            {changingCount > 0 ? `Will ask for ${plural(changingCount, 'thing', 'things')} each run` : 'Runs the same way every time'}
          </p>
          <button
            type="button"
            onClick={discard}
            onBlur={() => setConfirmDiscard(false)}
            disabled={busy !== null}
            className="px-4 py-2 text-sm border border-brain-error/40 text-brain-error hover:bg-brain-error/10 disabled:opacity-40 rounded-lg transition-colors"
          >
            {busy === 'discard' ? 'Discarding…' : confirmDiscard ? 'Yes, discard it' : 'Discard'}
          </button>
          <button
            type="button"
            onClick={save}
            disabled={busy !== null || !trimmedName || orderMissing}
            title={orderMissing ? 'Say which comes first in this site’s dates.' : undefined}
            className="px-4 py-2 text-sm bg-brain-accent hover:bg-brain-accent-dim disabled:opacity-40 text-white rounded-lg transition-colors"
          >
            {busy === 'save' ? 'Saving…' : 'Save workflow'}
          </button>
        </div>
      </div>
    </div>
  );
}

function ValueRow({ value, choice, onChange }: {
  value: RecordedValue;
  choice: RowChoice;
  onChange: (patch: Partial<RowChoice>) => void;
}) {
  // A clicked option the recorder pinned some other way (not by its name)
  // can't take a different value, or be locked away, yet.
  const locked = value.kind === 'option-click' && !value.canChange;
  const shown = readable(value.value);
  return (
    <li className="rounded-lg border border-brain-border bg-brain-bg px-3 py-2.5">
      <div className="flex items-center gap-3">
      <div className="min-w-0 flex-1">
        {!value.value ? (
          <p className="text-sm italic text-brain-text-dim">Left empty</p>
        ) : choice.secret ? (
          <p className="text-sm text-brain-text-dim tracking-widest" aria-label="Hidden">••••••</p>
        ) : (
          <p className="text-sm text-brain-text truncate" title={shown}>{shown}</p>
        )}
        <p className="text-xs text-brain-text-dim truncate" title={value.label}>
          {value.label}
          {value.date?.formats.length === 1 && <span className="text-brain-text-muted"> · a date, typed like {value.date.examples[0]}</span>}
          {/* Typing, then clicking a choice the box offered: one value, the choice. */}
          {value.kind === 'typeahead' && <span className="text-brain-text-muted"> · typed, then picked from its list</span>}
          {/* A question's buttons: say what else it could be, so Changes reads as a real option. */}
          {value.choices && value.choices.length > 1 && (
            <span className="text-brain-text-muted"> · could also be {value.choices.filter((c) => c !== value.value).map((c) => `"${c}"`).join(' or ')}</span>
          )}
        </p>
      </div>

      <div role="radiogroup" aria-label={`${value.label}: does it change each run?`}
        className="inline-flex flex-shrink-0 rounded-lg border border-brain-border bg-brain-elevated p-0.5 text-xs">
        {(['changes', 'fixed'] as const).map((mode) => {
          const active = choice.mode === mode;
          const disabled = mode === 'changes' && !value.canChange;
          return (
            <button
              key={mode}
              type="button"
              role="radio"
              aria-checked={active}
              disabled={disabled}
              title={disabled ? "NodeBrain can't swap in a different choice here yet." : undefined}
              onClick={() => onChange({ mode })}
              className={`px-2.5 py-1 rounded-md transition-colors disabled:opacity-40 disabled:cursor-not-allowed ${
                active ? 'bg-brain-accent/20 text-brain-accent' : 'text-brain-text-dim hover:text-brain-text'
              }`}
            >
              {mode === 'changes' ? 'Changes' : 'Always this'}
            </button>
          );
        })}
      </div>

      <button
        type="button"
        role="switch"
        aria-checked={choice.secret}
        aria-label={`Hide ${value.label}`}
        disabled={locked}
        onClick={() => onChange({ secret: !choice.secret })}
        title={locked ? "This one can't be hidden." : undefined}
        className="flex flex-shrink-0 items-center gap-1.5 text-xs text-brain-text-dim hover:text-brain-text disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
      >
        <span className={`relative inline-flex w-7 h-4 rounded-full transition-colors ${choice.secret ? 'bg-brain-accent' : 'bg-brain-border'}`}>
          <span className={`absolute top-0.5 left-0.5 w-3 h-3 rounded-full bg-white transition-transform ${choice.secret ? 'translate-x-3' : 'translate-x-0'}`} />
        </span>
        Hide
      </button>
      </div>
      {value.date && value.date.formats.length > 1 && choice.mode === 'changes' && (
        <DateOrder value={value} order={choice.dateOrder} onChange={(dateOrder) => onChange({ dateOrder })} />
      )}
    </li>
  );
}

// "03/12/2001" could be 3 December or 12 March. Each run's date is typed the
// way the site writes dates, so the person says which way that is. The
// first format is the day-first one (backend dateFormat.ts formatsOf).
function DateOrder({ value, order, onChange }: {
  value: RecordedValue;
  order: 'day' | 'month' | undefined;
  onChange: (order: 'day' | 'month') => void;
}) {
  const [dayFirst, monthFirst] = value.date!.examples;
  return (
    <div className="mt-2 border-t border-brain-border pt-2">
      <p className="text-xs text-brain-text">
        Does this site write the day or the month first? From “{value.value}” NodeBrain can’t tell.
      </p>
      <div role="radiogroup" aria-label={`${value.label}: day or month first?`} className="mt-1.5 flex flex-wrap gap-2 text-xs">
        {([['day', `Day first, like ${dayFirst} for 15 March 2001`], ['month', `Month first, like ${monthFirst} for 15 March 2001`]] as const).map(([o, text]) => (
          <button key={o} type="button" role="radio" aria-checked={order === o} onClick={() => onChange(o)}
            className={`px-2.5 py-1 rounded-md border transition-colors ${
              order === o ? 'border-brain-accent bg-brain-accent/20 text-brain-accent' : 'border-brain-border text-brain-text-dim hover:text-brain-text'
            }`}>
            {text}
          </button>
        ))}
      </div>
    </div>
  );
}

// "2026-11-06" → "6 November 2026"; "2026-11-06T14:30" → "6 November 2026, 14:30".
// Anything else is shown as typed.
function readable(raw: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}:\d{2}))?$/.exec(raw.trim());
  if (!m || Number(m[1]) < 1000) return raw;
  const date = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  if (date.getUTCMonth() !== Number(m[2]) - 1) return raw; // not a real day
  const day = date.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
  return m[4] ? `${day}, ${m[4]}` : day;
}
