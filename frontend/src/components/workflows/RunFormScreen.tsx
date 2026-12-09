import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, ChevronDown, ChevronRight, ClipboardPaste, FileText, Lock, Paperclip, PauseCircle, Play } from 'lucide-react';
import { useBackLabel } from '../../utils/aiSetup';
import type { PlanPhase, PlanStep, RunForm, RunFormField, RunInputValue } from '@shared/types';
import { api } from '../../utils/api';
import { fillFromRow, STATUS_TONE, STATUS_WORDS, timeAgo, type PastedRow } from './runFormUtils';

// The run form: this run's details on the left, what the run will do on the
// right with those details shown where they land. Nothing runs until Run.
export function RunFormScreen({ workflowId, initialError, onBack, onStarted }: {
  workflowId: string;
  initialError?: string; // Run on the list tried to start it and couldn't
  onBack: () => void;
  onStarted: (runId: string) => void;
}) {
  const [form, setForm] = useState<RunForm | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  useEffect(() => {
    api.getRunForm(workflowId)
      .then(setForm)
      .catch((err) => setLoadError(err instanceof Error && err.message !== 'backend unreachable'
        ? err.message : "Couldn't load this workflow. Try again in a moment."));
  }, [workflowId]);

  if (loadError) {
    return (
      <div className="h-full p-6">
        <BackButton onClick={onBack} />
        <p role="alert" className="text-sm text-brain-error mt-4">{loadError}</p>
      </div>
    );
  }
  if (!form) return null;
  return <Loaded form={form} initialError={initialError} onBack={onBack} onStarted={onStarted} />;
}

function BackButton({ onClick }: { onClick: () => void }) {
  const label = useBackLabel();
  return (
    <button type="button" onClick={onClick}
      className="flex items-center gap-1 text-xs text-brain-text-dim hover:text-brain-text transition-colors">
      <ArrowLeft size={13} /> {label}
    </button>
  );
}

function Loaded({ form, initialError, onBack, onStarted }: {
  form: RunForm;
  initialError?: string;
  onBack: () => void;
  onStarted: (runId: string) => void;
}) {
  // Previous run's values; secret boxes always start empty. File boxes
  // always start empty too: a file is chosen for each run.
  const [values, setValues] = useState<Record<string, string>>(() =>
    Object.fromEntries(form.fields.map((f) => [f.key, f.secret || f.kind === 'file' ? '' : (f.previousValue ?? '')])));
  const [files, setFiles] = useState<Record<string, FileChoice>>({});
  const [focused, setFocused] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(initialError ?? null);
  const [starting, setStarting] = useState(false);
  const inputs = useRef<Record<string, HTMLInputElement | HTMLButtonElement | null>>({});
  const typedFields = form.fields.filter((f) => f.kind !== 'file');

  const setValue = (key: string, v: string) => {
    setValues((s) => ({ ...s, [key]: v }));
    setError(null);
  };
  const setFile = (key: string, choice: FileChoice | null) => {
    setFiles((s) => {
      const next = { ...s };
      if (choice) next[key] = choice; else delete next[key];
      return next;
    });
    // Shown where the file lands in "What it will do".
    setValues((s) => ({ ...s, [key]: !choice ? '' : 'attachMyself' in choice ? ATTACH_MYSELF_MARK : choice.name }));
    setError(null);
  };

  async function run() {
    if (starting) return;
    const missing = form.fields.find((f) => f.required && (f.kind === 'file' ? !files[f.key] : !values[f.key]?.trim()));
    if (missing) {
      setError(missing.kind === 'file'
        ? `Choose a file for "${missing.label}", or choose to attach it yourself, before running.`
        : `Fill in "${missing.label}" before running.`);
      inputs.current[missing.key]?.focus();
      return;
    }
    setStarting(true);
    setError(null);
    try {
      const body: Record<string, RunInputValue> = {};
      for (const f of form.fields) {
        if (f.kind !== 'file') { body[f.key] = values[f.key] ?? ''; continue; }
        const choice = files[f.key];
        if (choice) body[f.key] = 'attachMyself' in choice ? { attachMyself: true } : { fileToken: choice.token };
      }
      const started = await api.startWorkflowRun(form.workflow.id, body);
      onStarted(started.id);
    } catch (err) {
      setError(err instanceof Error && err.message !== 'backend unreachable'
        ? err.message : "Couldn't reach NodeBrain to start the run. Try again in a moment.");
      setStarting(false);
    }
  }

  return (
    <div className="h-full flex flex-col">
      {/* Header */}
      <div className="px-6 pt-4 pb-3 border-b border-brain-border bg-brain-surface flex-shrink-0">
        <BackButton onClick={onBack} />
        <h1 className="text-base font-semibold text-brain-text mt-2 truncate">{form.workflow.name}</h1>
        <p className="text-xs text-brain-text-dim mt-0.5">
          {form.workflow.siteName || form.workflow.siteKey}
          {' · '}
          {form.lastRun
            ? <>Last ran {timeAgo(form.lastRun.startedAt)} — <span className={STATUS_TONE[form.lastRun.status]}>{STATUS_WORDS[form.lastRun.status]}</span></>
            : "Hasn't run yet"}
        </p>
      </div>

      <div className="flex-1 grid grid-cols-2 min-h-0">
        {/* Left: this run's details */}
        <section aria-label="This run's details" className="overflow-y-auto border-r border-brain-border px-6 py-5">
          <p className="text-xs font-medium text-brain-text-dim uppercase tracking-wider mb-3">This run's details</p>

          {form.fields.length === 0 ? (
            <div className="rounded-lg border border-dashed border-brain-border px-4 py-3 text-sm text-brain-text-dim">
              Nothing to fill in. This workflow does the same thing every time it runs.
            </div>
          ) : (
            <div className="space-y-3">
              {form.fields.map((f) => (f.kind === 'file' ? (
                <FileRow
                  key={f.key}
                  field={f}
                  choice={files[f.key]}
                  onChoose={(choice) => setFile(f.key, choice)}
                  onFocus={() => setFocused(f.key)}
                  onBlur={() => setFocused((k) => (k === f.key ? null : k))}
                  buttonRef={(el) => { inputs.current[f.key] = el; }}
                />
              ) : (
                <FieldRow
                  key={f.key}
                  field={f}
                  value={values[f.key] ?? ''}
                  onChange={(v) => setValue(f.key, v)}
                  onFocus={() => setFocused(f.key)}
                  onBlur={() => setFocused((k) => (k === f.key ? null : k))}
                  inputRef={(el) => { inputs.current[f.key] = el; }}
                />
              )))}
            </div>
          )}

          {error && <p role="alert" className="text-xs text-brain-error mt-4">{error}</p>}

          <button
            type="button"
            onClick={run}
            disabled={starting}
            className="mt-5 w-full flex items-center justify-center gap-2 py-2.5 text-sm bg-brain-accent hover:bg-brain-accent-dim disabled:opacity-40 text-white rounded-lg transition-colors"
          >
            <Play size={14} />
            {starting ? 'Starting…' : 'Run'}
          </button>

          {/* A pasted row fills the typed boxes; a file is never a cell. */}
          {typedFields.length > 0 && (
            <PasteRow
              labels={typedFields.map((f) => f.label)}
              onFill={(cells) => setValues((s) => {
                const next = { ...s };
                cells.forEach((v, i) => { next[typedFields[i].key] = v; });
                return next;
              })}
              onFilled={() => setError(null)}
            />
          )}
        </section>

        {/* Right: what it will do */}
        <section aria-label="What it will do" className="overflow-y-auto px-6 py-5 bg-brain-bg">
          <p className="text-xs font-medium text-brain-text-dim uppercase tracking-wider mb-3">What it will do</p>
          <ol className="space-y-2">
            {form.phases.map((p, i) => (
              <PhaseRow key={i} index={i} phase={p} fields={form.fields} values={values} focused={focused} />
            ))}
          </ol>
          {form.phases.some((p) => p.steps.some((s) => s.pause)) && (
            <p className="flex items-center gap-1.5 text-xs text-brain-text-muted mt-3">
              <PauseCircle size={12} className="text-brain-warning" />
              Marked steps stop and wait for you in the browser.
            </p>
          )}
        </section>
      </div>
    </div>
  );
}

function FieldRow({ field, value, onChange, onFocus, onBlur, inputRef }: {
  field: RunFormField;
  value: string;
  onChange: (v: string) => void;
  onFocus: () => void;
  onBlur: () => void;
  inputRef: (el: HTMLInputElement | null) => void;
}) {
  const id = `run-field-${field.key}`;
  return (
    <div>
      <label htmlFor={id} className="flex items-center gap-1.5 text-xs font-medium text-brain-text-dim mb-1.5">
        {field.secret && <Lock size={11} className="flex-shrink-0" />}
        <span className="truncate">{field.label}</span>
        {!field.required && <span className="text-brain-text-muted font-normal">(optional)</span>}
      </label>
      <input
        id={id}
        ref={inputRef}
        type={field.secret ? 'password' : 'text'}
        autoComplete={field.secret ? 'new-password' : 'off'}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onFocus={onFocus}
        onBlur={onBlur}
        list={field.choices?.length ? `${id}-choices` : undefined}
        placeholder={field.secret ? 'Kept secret — type it each time'
          : field.choices?.length ? `One of: ${field.choices.join(', ')}`
            : field.kind === 'option' ? 'The choice exactly as the site shows it'
              : field.dateExample ? `A date, like ${field.dateExample} or 2001-03-15` : undefined}
        className="w-full bg-brain-bg border border-brain-border rounded-lg px-3 py-2 text-sm text-brain-text placeholder-brain-text-muted focus:outline-none focus:border-brain-accent transition-colors"
      />
      {/* A question's buttons, offered as you type (the value must be one of them). */}
      {field.choices?.length ? (
        <datalist id={`${id}-choices`}>
          {field.choices.map((c) => <option key={c} value={c} />)}
        </datalist>
      ) : null}
    </div>
  );
}

// A file input's choice for this run: a file picked in the app (the page
// only ever holds a token and the name, never where the file is), or the
// person attaches it in the browser when the run gets there.
type FileChoice = { token: string; name: string } | { attachMyself: true };

// What "What it will do" shows for a file the person attaches themselves.
const ATTACH_MYSELF_MARK = '\u0000attach-myself';

type PickResult = { token?: string; name?: string; canceled?: boolean; error?: string } | undefined;

function FileRow({ field, choice, onChoose, onFocus, onBlur, buttonRef }: {
  field: RunFormField;
  choice?: FileChoice;
  onChoose: (choice: FileChoice | null) => void;
  onFocus: () => void;
  onBlur: () => void;
  buttonRef: (el: HTMLButtonElement | null) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const id = `run-field-${field.key}`;
  const byHand = !!choice && 'attachMyself' in choice;
  const picked = choice && 'token' in choice ? choice : undefined;

  async function choose() {
    setProblem(null);
    const pick = (window as { electronAPI?: { pickUploadFile?: (accept?: string) => Promise<PickResult> } }).electronAPI?.pickUploadFile;
    if (typeof pick !== 'function') {
      setProblem('Choosing a file works in the NodeBrain app, not in a web browser.');
      return;
    }
    setBusy(true);
    try {
      const r = await pick(field.accept);
      if (r?.token && r.name) onChoose({ token: r.token, name: r.name });
      else if (r?.error) setProblem(r.error);
    } catch {
      setProblem("The file picker didn't open. Try again.");
    } finally {
      setBusy(false);
    }
  }

  const link = 'text-xs text-brain-accent hover:text-brain-text underline-offset-2 hover:underline transition-colors';
  return (
    <div role="group" aria-labelledby={`${id}-label`}>
      <p id={`${id}-label`} className="flex items-center gap-1.5 text-xs font-medium text-brain-text-dim mb-1.5">
        <Paperclip size={11} className="flex-shrink-0" />
        <span className="truncate">{field.label}</span>
        {!field.required && <span className="text-brain-text-muted font-normal">(optional)</span>}
      </p>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5">
        {picked && (
          <span title={picked.name}
            className="inline-flex min-w-0 max-w-full items-center gap-1.5 rounded-lg border border-brain-border bg-brain-bg px-2.5 py-1.5 text-sm text-brain-text">
            <FileText size={13} className="flex-shrink-0 text-brain-text-dim" />
            <span className="truncate">{picked.name}</span>
          </span>
        )}
        {byHand ? (
          <>
            <span className="text-sm text-brain-text">You'll attach it in the browser when the run gets there.</span>
            <button type="button" onClick={() => onChoose(null)} className={link}>Choose a file instead</button>
          </>
        ) : (
          <>
            <button
              id={id}
              ref={buttonRef}
              type="button"
              onClick={choose}
              onFocus={onFocus}
              onBlur={onBlur}
              disabled={busy}
              className="px-3 py-1.5 text-sm border border-brain-border hover:border-brain-accent bg-brain-bg text-brain-text rounded-lg disabled:opacity-40 transition-colors"
            >
              {busy ? 'Choosing…' : picked ? 'Choose another' : 'Choose file'}
            </button>
            <span className="text-xs text-brain-text-muted">or</span>
            <button type="button" onClick={() => { setProblem(null); onChoose({ attachMyself: true }); }} className={link}>
              Attach it myself when the run gets there
            </button>
          </>
        )}
      </div>
      {field.multiple && !byHand && (
        <p className="text-xs text-brain-text-muted mt-1.5">The site takes several files here. NodeBrain attaches one: the file you choose.</p>
      )}
      {problem && <p role="alert" className="text-xs text-brain-error mt-1.5">{problem}</p>}
    </div>
  );
}

function PasteRow({ labels, onFill, onFilled }: {
  labels: string[];
  onFill: (cells: string[]) => void;
  onFilled: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  const [result, setResult] = useState<PastedRow | null>(null);

  function apply(raw: string) {
    const r = fillFromRow(raw, labels);
    setResult(r.message ? r : null);
    if (r.values) {
      onFill(r.values);
      onFilled();
      setText('');
    }
  }

  if (!open) {
    return (
      <button type="button" onClick={() => setOpen(true)}
        className="mt-3 flex items-center gap-1.5 text-xs text-brain-accent hover:text-brain-text transition-colors">
        <ClipboardPaste size={13} /> Or paste a spreadsheet row
      </button>
    );
  }
  return (
    <div className="mt-4">
      <label htmlFor="run-paste-row" className="block text-xs text-brain-text-dim mb-1.5">
        Copy one row from your spreadsheet and paste it here. The cells fill the boxes above in order, left to right.
      </label>
      <input
        id="run-paste-row"
        autoFocus
        value={text}
        onChange={(e) => setText(e.target.value)}
        onPaste={(e) => { e.preventDefault(); apply(e.clipboardData.getData('text')); }}
        onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); apply(text); } }}
        placeholder="Paste a row"
        className="w-full bg-brain-bg border border-dashed border-brain-border rounded-lg px-3 py-2 text-sm text-brain-text placeholder-brain-text-muted focus:outline-none focus:border-brain-accent transition-colors"
      />
      {result && (
        <p role="status" className={`text-xs mt-1.5 ${result.tone === 'ok' ? 'text-brain-text-dim' : 'text-brain-warning'}`}>
          {result.message}
        </p>
      )}
    </div>
  );
}

function PhaseRow({ index, phase, fields, values, focused }: {
  index: number;
  phase: PlanPhase;
  fields: RunFormField[];
  values: Record<string, string>;
  focused: string | null;
}) {
  const fieldKeys = useMemo(
    () => phase.steps.flatMap((s) => s.segments.flatMap((g) => ('field' in g ? [g.field] : []))),
    [phase],
  );
  // Phases where your details land, or where the run stops for you, start open.
  const [open, setOpen] = useState(() => fieldKeys.length > 0 || phase.steps.some((s) => s.pause));
  const pauses = phase.steps.filter((s) => s.pause).length;
  const byKey = useMemo(() => new Map(fields.map((f) => [f.key, f])), [fields]);
  const highlighted = focused !== null && fieldKeys.includes(focused);

  return (
    <li className={`rounded-lg border bg-brain-surface transition-colors ${highlighted ? 'border-brain-accent/50' : 'border-brain-border'}`}>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className="w-full flex items-start gap-2 px-3 py-2.5 text-left"
      >
        <span className="mt-0.5 text-brain-text-muted flex-shrink-0">{open ? <ChevronDown size={13} /> : <ChevronRight size={13} />}</span>
        <span className="w-4 text-xs text-brain-text-muted font-mono mt-0.5 flex-shrink-0">{index + 1}</span>
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-2">
            <span className="text-sm text-brain-text truncate">{phase.title}</span>
            {pauses > 0 && (
              <span title="Stops and waits for you" className="flex items-center gap-1 text-xs text-brain-warning flex-shrink-0">
                <PauseCircle size={12} />{pauses > 1 ? pauses : ''}
              </span>
            )}
          </span>
          <span className="block text-xs text-brain-text-dim mt-0.5">
            {phase.steps.length} {phase.steps.length === 1 ? 'step' : 'steps'}
            {phase.note ? ` · ${phase.note}` : ''}
          </span>
          {!open && fieldKeys.length > 0 && (
            <span className="flex flex-wrap gap-1 mt-1.5">
              {fieldKeys.map((k) => <ValueMark key={k} field={byKey.get(k)} value={values[k] ?? ''} active={focused === k} />)}
            </span>
          )}
        </span>
      </button>
      {open && (
        <ol className="px-3 pb-2.5 pl-10 space-y-1">
          {phase.steps.map((s) => <StepLine key={s.stepKey} step={s} byKey={byKey} values={values} focused={focused} />)}
        </ol>
      )}
    </li>
  );
}

function StepLine({ step, byKey, values, focused }: {
  step: PlanStep;
  byKey: Map<string, RunFormField>;
  values: Record<string, string>;
  focused: string | null;
}) {
  // "Attach it myself": this step waits for the person, like a hand-off.
  const attachYourself = step.segments.some((g) => 'field' in g && values[g.field] === ATTACH_MYSELF_MARK);
  return (
    <li className="flex gap-2 text-xs text-brain-text leading-relaxed">
      <span className="w-3 flex-shrink-0 mt-0.5">
        {(step.pause || attachYourself) && (
          <PauseCircle size={12} className="text-brain-warning"
            aria-label={step.pause === 'confirm' ? 'Stops so you can check first' : 'You do this step'} />
        )}
      </span>
      <span className="min-w-0 break-words">
        {step.segments.map((g, i) => ('field' in g
          ? <ValueMark key={i} field={byKey.get(g.field)} value={values[g.field] ?? ''} active={focused === g.field} />
          : <span key={i}>{g.text}</span>))}
        {step.pause && (
          <span className="text-brain-warning">
            {step.pause === 'handoff' ? ' — waits for you to do this' : ' — waits for you to check first'}
          </span>
        )}
        {attachYourself && !step.pause && <span className="text-brain-warning"> — waits for you to attach it</span>}
        {step.optional && <span className="text-brain-text-muted"> — only if it appears</span>}
      </span>
    </li>
  );
}

// The run's value where it lands. Secrets show as dots, never the value.
function ValueMark({ field, value, active }: { field?: RunFormField; value: string; active: boolean }) {
  const label = field?.label ?? 'a value';
  const ring = active ? 'ring-1 ring-brain-accent' : '';
  if (value === ATTACH_MYSELF_MARK) {
    return (
      <span title={label} className={`inline-block rounded px-1 border border-dashed border-brain-warning/60 text-brain-warning ${ring}`}>
        the file you attach
      </span>
    );
  }
  if (!value.trim()) {
    return (
      <span className={`inline-block rounded px-1 border border-dashed border-brain-border-bright text-brain-text-muted italic ${ring}`}>
        {label}
      </span>
    );
  }
  return (
    <mark title={label} className={`rounded px-1 bg-brain-accent/15 text-brain-accent ${ring}`}>
      {field?.secret ? '••••••' : value}
    </mark>
  );
}
