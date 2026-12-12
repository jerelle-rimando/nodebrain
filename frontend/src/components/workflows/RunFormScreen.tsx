import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { RunForm, RunFormField, RunInputValue } from '@shared/types';
import { api } from '../../utils/api';
import { manualCount, runSubtitle } from './runFormUtils';
import {
  C, ChevronIcon, DocumentIcon, focusRing, PlayIcon, sectionLabel, TableIcon, UploadBox, type FileChoice,
} from './formDesign';

// The run form (design of 2026-12-10, simplified 2026-12-12): one 680 px
// column. The ways to fill it at the top (a spreadsheet, one row per run;
// documents, coming later), then the boxes themselves, folded away until wanted. The Run
// button sits in a footer that never scrolls. Nothing runs until Run.
export function RunFormScreen({ workflowId, initialError, onBack, onStarted, onBatch }: {
  workflowId: string;
  initialError?: string; // Run on the list tried to start it and couldn't
  onBack: () => void;
  onStarted: (runId: string) => void;
  onBatch: () => void;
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
      <div className="h-full px-4 pt-8" style={{ background: C.page }}>
        <div className="mx-auto w-full max-w-[680px]">
          <BackLink onClick={onBack} />
          <p role="alert" className="text-sm text-brain-error mt-6">{loadError}</p>
        </div>
      </div>
    );
  }
  if (!form) return <div className="h-full" style={{ background: C.page }} />;
  return <Loaded form={form} initialError={initialError} onBack={onBack} onStarted={onStarted} onBatch={onBatch} />;
}

export function BackLink({ onClick, to = 'Your workflows' }: { onClick: () => void; to?: string }) {
  return (
    <button type="button" onClick={onClick} className={`self-start text-[14px] leading-tight text-[#8E9BAE] no-underline ${focusRing}`}>
      ← {to}
    </button>
  );
}

// The title and the line under it: the task, then where and how long.
export function WorkflowHeader({ title, subtitle }: { title: string; subtitle: string }) {
  return (
    <header className="flex flex-col gap-1.5">
      <h1 className="text-[26px] font-semibold tracking-[-0.3px] leading-tight text-[#F5F7FA] break-words">{title}</h1>
      <p className="text-[14px] leading-snug text-[#8E9BAE]">{subtitle}</p>
    </header>
  );
}

type PickResult = { token?: string; name?: string; canceled?: boolean; error?: string } | undefined;

function Loaded({ form, initialError, onBack, onStarted, onBatch }: {
  form: RunForm;
  initialError?: string;
  onBack: () => void;
  onStarted: (runId: string) => void;
  onBatch: () => void;
}) {
  // Previous run's values; secret boxes always start empty. File boxes
  // always start empty too: a file is chosen for each run.
  const [values, setValues] = useState<Record<string, string>>(() =>
    Object.fromEntries(form.fields.map((f) => [f.key, f.secret || f.kind === 'file' ? '' : (f.previousValue ?? '')])));
  const [files, setFiles] = useState<Record<string, FileChoice>>({});
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(initialError ?? null);
  const [starting, setStarting] = useState(false);
  const inputs = useRef<Record<string, HTMLInputElement | HTMLButtonElement | null>>({});
  const typedFields = form.fields.filter((f) => f.kind !== 'file');
  const fileFields = form.fields.filter((f) => f.kind === 'file');
  const missing = form.fields.find((f) => f.required && (f.kind === 'file' ? !files[f.key] : !values[f.key]?.trim()));
  const ready = !missing && !starting;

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
    setError(null);
  };

  async function run() {
    if (!ready) return;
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

  // The fade over the bottom of the scrolling part: only while there's more.
  const scroller = useRef<HTMLDivElement>(null);
  const [more, setMore] = useState(false);
  const measure = useCallback(() => {
    const el = scroller.current;
    if (el) setMore(el.scrollHeight - el.scrollTop - el.clientHeight > 1);
  }, []);
  useLayoutEffect(measure, [measure, open, values, files, error]);
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    if (el.firstElementChild) ro.observe(el.firstElementChild);
    return () => ro.disconnect();
  }, [measure]);

  const nothing = form.fields.length === 0;
  const gap = open ? 'gap-5' : 'gap-6';

  return (
    <div className="h-full flex flex-col font-sans" style={{ background: C.page }}>
      <div className="relative flex-1 min-h-0">
        <div ref={scroller} onScroll={measure} className="h-full overflow-y-auto px-4">
          <div className={`mx-auto flex w-full max-w-[680px] flex-col pt-8 pb-8 ${gap}`}>
            <BackLink onClick={onBack} />
            <WorkflowHeader title={form.workflow.title} subtitle={runSubtitle(form)} />

            {nothing ? (
              <p className="text-[14px] text-[#B9C3D1]">Nothing to fill in. This workflow does the same thing every time it runs.</p>
            ) : (
              <>
                <section aria-labelledby="run-ways" className="flex flex-col gap-3.5">
                  <h2 id="run-ways" className={sectionLabel}>Workflow details</h2>
                  <div className="grid grid-cols-2 gap-3.5">
                    <WayCard compact={open} title="Run from a spreadsheet" text="Works with Excel, Google Sheets or CSV."
                      icon={<TableIcon size={open ? 20 : 22} />} border={open ? C.quiet : C.strong} onClick={onBatch} />
                    <ComingSoonCard compact={open} title="Run from a document" />
                  </div>
                </section>

                <button
                  type="button"
                  aria-expanded={open}
                  aria-controls="run-boxes"
                  onClick={() => setOpen((o) => !o)}
                  className={`flex w-full items-center justify-between border-t border-[#1A2230] bg-transparent pt-5 text-left ${focusRing}`}
                >
                  <span className="flex flex-col gap-1.5">
                    <span className={sectionLabel}>Or do it manually</span>
                    {!open && <span className="text-[14px] text-[#B9C3D1]">{manualCount(typedFields.length, fileFields.length)}</span>}
                  </span>
                  <ChevronIcon up={open} />
                </button>

                {open && (
                  <div id="run-boxes" className="grid grid-cols-2 gap-x-4 gap-y-3.5">
                    {form.fields.map((f) => (f.kind === 'file' ? (
                      <FileBox key={f.key} field={f} choice={files[f.key]} onChoose={(c) => setFile(f.key, c)}
                        buttonRef={(el) => { inputs.current[f.key] = el; }} />
                    ) : (
                      <TextBox key={f.key} field={f} value={values[f.key] ?? ''} onChange={(v) => setValue(f.key, v)}
                        inputRef={(el) => { inputs.current[f.key] = el; }} />
                    )))}
                  </div>
                )}
              </>
            )}
          </div>
        </div>
        {more && (
          <div aria-hidden="true" className="pointer-events-none absolute inset-x-0 bottom-0 px-4">
            <div className="mx-auto h-14 w-full max-w-[680px]" style={{ background: `linear-gradient(to bottom, transparent, ${C.page})` }} />
          </div>
        )}
      </div>

      <footer className="flex-shrink-0 px-4" style={{ background: C.page }}>
        <div className="mx-auto w-full max-w-[680px] border-t border-[#1A2230] pt-4 pb-6">
          {error && <p role="alert" className="mb-3 text-[13px] text-brain-error">{error}</p>}
          <button
            type="button"
            onClick={run}
            disabled={!ready}
            className={`flex min-h-[50px] w-full items-center justify-center gap-2.5 rounded-[12px] text-[16px] font-semibold ${focusRing}`}
            style={ready ? { background: C.accent, color: C.page } : { background: C.disabledBg, color: C.muted }}
          >
            <PlayIcon color={ready ? C.page : C.muted} />
            {starting ? 'Starting…' : 'Run'}
          </button>
          {missing && !starting && (
            <p className="mt-2.5 text-center text-[13px] text-[#8E9BAE]">Pick a spreadsheet, or fill in the details yourself.</p>
          )}
        </div>
      </footer>
    </div>
  );
}

function WayCard({ compact, title, text, icon, border, onClick }: {
  compact: boolean; title: string; text: string; icon: React.ReactNode; border: string; onClick: () => void;
}) {
  if (compact) {
    return (
      <button type="button" onClick={onClick}
        className={`flex items-center gap-2.5 rounded-[12px] border px-4 py-3.5 text-left ${focusRing}`}
        style={{ background: C.card, borderColor: border }}>
        {icon}
        <span className="text-[15px] font-semibold leading-tight text-[#F5F7FA]">{title}</span>
      </button>
    );
  }
  return (
    <button type="button" onClick={onClick}
      className={`flex flex-col items-start gap-2.5 rounded-[14px] border p-5 text-left ${focusRing}`}
      style={{ background: C.card, borderColor: border }}>
      {icon}
      <span className="text-[16px] font-semibold leading-tight text-[#F5F7FA]">{title}</span>
      <span className="text-[14px] leading-[1.5] text-[#B9C3D1]">{text}</span>
    </button>
  );
}

// A way that isn't built yet: not a button, not focusable, dimmed.
function ComingSoonCard({ compact, title }: { compact: boolean; title: string }) {
  if (compact) {
    return (
      <div className="flex items-center gap-2.5 rounded-[12px] border border-dashed px-4 py-3.5"
        style={{ background: C.cardButton, borderColor: C.quiet }}>
        <DocumentIcon size={20} />
        <span className="text-[15px] font-semibold leading-tight text-[#B9C3D1]">{title}</span>
        <span className="text-[14px] leading-tight text-[#8E9BAE]">Coming soon</span>
      </div>
    );
  }
  return (
    <div className="flex flex-col items-start gap-2.5 rounded-[14px] border border-dashed p-5"
      style={{ background: C.cardButton, borderColor: C.quiet }}>
      <DocumentIcon size={22} />
      <span className="text-[16px] font-semibold leading-tight text-[#B9C3D1]">{title}</span>
      <span className="text-[14px] leading-[1.5] text-[#8E9BAE]">Coming soon</span>
    </div>
  );
}

function TextBox({ field, value, onChange, inputRef }: {
  field: RunFormField;
  value: string;
  onChange: (v: string) => void;
  inputRef: (el: HTMLInputElement | null) => void;
}) {
  const id = `run-field-${field.key}`;
  return (
    <label className="flex min-w-0 flex-col gap-1.5">
      <span className="truncate text-[13px] leading-tight text-[#B9C3D1]">{field.label}{field.required ? '' : ' (optional)'}</span>
      <input
        id={id}
        ref={inputRef}
        type={field.secret ? 'password' : 'text'}
        autoComplete={field.secret ? 'new-password' : 'off'}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        list={field.choices?.length ? `${id}-choices` : undefined}
        placeholder={field.secret ? 'Kept secret: type it each time'
          : field.choices?.length ? `One of: ${field.choices.join(', ')}`
            : field.kind === 'option' ? 'The choice as the site shows it'
              : field.dateExample ? `A date, like ${field.dateExample}` : undefined}
        className="h-[42px] w-full min-w-0 rounded-[9px] border border-[#3A4860] px-3 text-[15px] text-[#F5F7FA] placeholder-[#8E9BAE] focus:border-[#4A9EFF] focus:outline-none"
        style={{ background: C.card }}
      />
      {/* A question's buttons, offered as you type (the value must be one of them). */}
      {field.choices?.length ? (
        <datalist id={`${id}-choices`}>
          {field.choices.map((c) => <option key={c} value={c} />)}
        </datalist>
      ) : null}
    </label>
  );
}

function FileBox({ field, choice, onChoose, buttonRef }: {
  field: RunFormField;
  choice?: FileChoice;
  onChoose: (choice: FileChoice | null) => void;
  buttonRef: (el: HTMLButtonElement | null) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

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

  return (
    <UploadBox
      label={field.label}
      optional={!field.required}
      choice={choice}
      busy={busy}
      problem={problem}
      note={field.multiple ? 'The site takes several files here. NodeBrain attaches one: the file you choose.' : undefined}
      onChooseFile={choose}
      onAttachLater={() => { setProblem(null); onChoose({ attachMyself: true }); }}
      buttonRef={buttonRef}
    />
  );
}
