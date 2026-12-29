import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { AppWindow, Lock, Paperclip, X } from 'lucide-react';
import type { BatchRowView, BatchView, RunForm } from '@shared/types';
import { api } from '../../utils/api';
import { BackLink, WorkflowHeader } from './RunFormScreen';
import { C, FolderIcon, focusRing, PlainButton, PlayIcon, sectionLabel, TableIcon, TickIcon, WarningIcon } from './formDesign';

// Running a workflow once per row of a spreadsheet (backend/src/replay/
// batchRunner.ts), in the run form's design: the sheet and the folder its
// files are in, which column fills which box, the first three rows exactly
// as they'll be typed, then one line per row as it goes.

type PickAnswer = { token?: string; name?: string; canceled?: boolean; error?: string } | undefined;
type Picker = () => Promise<PickAnswer>;

function picker(which: 'pickBatchSheet' | 'pickBatchFolder'): Picker | undefined {
  const fn = (window as { electronAPI?: Record<string, unknown> }).electronAPI?.[which];
  return typeof fn === 'function' ? (fn as Picker) : undefined;
}

const messageOf = (err: unknown, fallback: string) =>
  err instanceof Error && err.message !== 'backend unreachable' ? err.message : fallback;

export function BatchScreen({ workflowId, onBack, onOpenRun }: {
  workflowId: string;
  onBack: () => void; // to the run form
  onOpenRun: (runId: string) => void;
}) {
  const [form, setForm] = useState<RunForm | null>(null);
  const [batch, setBatch] = useState<BatchView | null | undefined>(undefined);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [fresh, setFresh] = useState(false); // "Run another spreadsheet": set up a new one
  // Rows the person unticked. Every row that can run starts ticked, for each new sheet.
  const [unticked, setUnticked] = useState<Set<number>>(() => new Set());
  const [showMapping, setShowMapping] = useState(false);
  // …and for another tab of it, whose rows are read and columns matched afresh.
  useEffect(() => { setUnticked(new Set()); setShowMapping(false); }, [batch?.id, batch?.sheetTab]);

  useEffect(() => {
    api.getRunForm(workflowId).then(setForm).catch((e) => setProblem(messageOf(e, "Couldn't load this workflow. Try again in a moment.")));
    api.getCurrentBatch(workflowId).then(setBatch).catch(() => setBatch(null));
  }, [workflowId]);

  // A batch under way follows itself.
  const live = !!batch && batch.status !== 'setup' && !fresh;
  useEffect(() => {
    if (!live || !batch) return;
    let stop = false;
    let timer: ReturnType<typeof setTimeout>;
    const tick = async () => {
      try {
        const next = await api.getBatch(batch.id);
        if (!stop) setBatch((cur) => (cur && cur.sheetChange ? { ...next, sheetChange: cur.sheetChange } : next));
      } catch { /* the backend may be restarting */ }
      if (!stop) timer = setTimeout(tick, 1500);
    };
    timer = setTimeout(tick, 1500);
    return () => { stop = true; clearTimeout(timer); };
  }, [live, batch?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  async function act(fn: () => Promise<BatchView | null>) {
    setBusy(true);
    setProblem(null);
    try {
      const next = await fn();
      setBatch(next);
    } catch (e) {
      setProblem(messageOf(e, "Couldn't reach NodeBrain. Try again in a moment."));
    } finally {
      setBusy(false);
    }
  }

  // Another batch of this workflow, by id: one with rows still waiting for an answer.
  async function openBatch(id: string) {
    await act(async () => {
      const next = await api.getBatch(id);
      setFresh(false);
      return next;
    });
  }

  async function chooseSheet() {
    const pick = picker('pickBatchSheet');
    if (!pick) { setProblem('Choosing a spreadsheet works in the NodeBrain app, not in a web browser.'); return; }
    setProblem(null);
    const r = await pick().catch((): PickAnswer => ({ error: "The file picker didn't open. Try again." }));
    if (r?.error) { setProblem(r.error); return; }
    if (!r?.token) return;
    await act(async () => {
      const b = await api.createBatch(workflowId, r.token!);
      setFresh(false);
      return b;
    });
  }

  async function chooseFolder() {
    if (!batch) return;
    const pick = picker('pickBatchFolder');
    if (!pick) { setProblem('Choosing a folder works in the NodeBrain app, not in a web browser.'); return; }
    setProblem(null);
    const r = await pick().catch((): PickAnswer => ({ error: "The folder picker didn't open. Try again." }));
    if (r?.error) { setProblem(r.error); return; }
    if (!r?.token) return;
    await act(() => api.updateBatch(batch.id, { folderToken: r.token! }));
  }

  // Undoing a wrong pick. The sheet: the never-started batch made from it goes,
  // and the screen asks for a spreadsheet again (an older batch's waiting rows
  // still show). The folder: taken off, to choose another.
  async function clearSheet(b: BatchView) {
    await act(async () => {
      await api.discardBatch(b.id);
      const cur = await api.getCurrentBatch(workflowId).catch(() => null);
      if (cur && cur.status !== 'setup') { setFresh(true); return cur; }
      setFresh(false);
      return cur;
    });
  }

  async function clearFolder(b: BatchView) {
    await act(() => api.updateBatch(b.id, { folderToken: null }));
  }

  // "Discard this batch": only while nothing has run (the backend checks too).
  async function discard(b: BatchView) {
    setBusy(true);
    setProblem(null);
    try {
      await api.discardBatch(b.id);
      onBack();
    } catch (e) {
      setProblem(messageOf(e, "Couldn't reach NodeBrain. Try again in a moment."));
      setBusy(false);
    }
  }

  if (!form || batch === undefined) {
    return (
      <Frame onBack={onBack} form={form} footer={null}>
        {problem && <p role="alert" className="text-[14px] text-brain-error">{problem}</p>}
      </Frame>
    );
  }

  const showSetup = !batch || batch.status === 'setup' || fresh;
  if (showSetup) {
    const b = fresh ? null : batch;
    const waiting = [
      ...(fresh && batch && batch.counts.unsure > 0 ? [{ id: batch.id, sheetName: batch.sheetName, unsure: batch.counts.unsure }] : []),
      ...((fresh ? batch?.waitingElsewhere : b?.waitingElsewhere) ?? []),
    ];
    // Unanswered rows elsewhere stay in reach on every screen (never out of
    // reach because a new sheet was started).
    const notices = waiting.length > 0 && <WaitingElsewhere items={waiting} onOpen={openBatch} />;

    if (!b) {
      // Before a file is picked: one card, nothing else.
      return (
        <Frame onBack={onBack} form={form} footer={null}>
          {notices}
          <div className="grid grid-cols-2 gap-3.5">
            <button type="button" onClick={chooseSheet} disabled={busy}
              className={`flex flex-col items-start gap-2.5 rounded-[14px] border p-5 text-left disabled:opacity-60 ${focusRing}`}
              style={{ background: C.card, borderColor: C.strong }}>
              <TableIcon size={22} />
              <span className="text-[16px] font-semibold leading-tight text-[#F5F7FA]">Choose a spreadsheet</span>
              <span className="text-[14px] leading-[1.5] text-[#B9C3D1]">Excel or CSV. From Google Sheets, use File, then Download, then .xlsx.</span>
            </button>
          </div>
          {problem && <p role="alert" className="text-[13px] text-brain-error">{problem}</p>}
        </Frame>
      );
    }

    // Boxes NodeBrain couldn't match to a column, that have to have one.
    const unmatched = form.fields.filter((f) => !b.mapping[f.key] && (f.required || f.kind === 'file'));
    const matched = form.fields.filter((f) => b.mapping[f.key]).length;
    const runnable = b.sheetRows.filter((r) => !r.problem).map((r) => r.rowNumber);
    const selected = runnable.filter((n) => !unticked.has(n));
    const otherBlocker = b.blockers.find((x) => !/^Choose (a column|the column with the file names) for /.test(x));
    const hint = busy ? undefined
      : unmatched.length ? `Choose a column for ${unmatched[0].label} first.`
        : otherBlocker ?? (selected.length === 0 ? 'Pick at least one row.' : undefined);
    const ready = !busy && !hint;
    const setColumn = (key: string, col: string) => act(() => api.updateBatch(b.id, { mapping: { ...b.mapping, [key]: col || null } }));
    return (
      <Frame onBack={onBack} form={form} footer={(
        <>
          <MainButton ready={ready} onClick={() => act(() => api.startBatch(b.id, selected))}
            label={busy ? 'Starting…' : `Run ${selected.length} ${selected.length === 1 ? 'row' : 'rows'}`}
            hint={ready ? "Rows run one after another. Your spreadsheet isn't changed." : hint}
            error={problem} />
          <button type="button" onClick={() => discard(b)} disabled={busy}
            className={`mt-3 w-full text-center text-[14px] text-[#8E9BAE] disabled:opacity-60 ${focusRing}`}>
            Discard this batch
          </button>
        </>
      )}>
        {notices}
        <div className="grid grid-cols-2 gap-3.5">
          <Chip icon={<TableIcon size={20} />} name={b.sheetName}
            status={`${b.rowCount}\u00a0${b.rowCount === 1 ? 'row' : 'rows'}${b.sheetTab ? ` · ${b.sheetTab}` : ''}`}
            extra={b.sheetTabs && b.sheetTabs.length > 1 && (
              <label className="flex flex-shrink-0 flex-col gap-1">
                <span className="text-[12px] text-[#B9C3D1]">Tab</span>
                <select value={b.sheetTab ?? ''} disabled={busy} onChange={(e) => act(() => api.updateBatch(b.id, { tab: e.target.value }))}
                  className="h-[38px] w-[120px] rounded-[9px] border border-[#3A4860] px-3 text-[14px] text-[#F5F7FA] focus:border-[#4A9EFF] focus:outline-none"
                  style={{ background: C.card }}>
                  {b.sheetTabs.map((t) => <option key={t} value={t}>{t}</option>)}
                </select>
              </label>
            )}
            remove={<RemoveButton label="Remove this spreadsheet" onClick={() => clearSheet(b)} disabled={busy} />} />
          {b.needsFolder && (b.folderName ? (
            <Chip icon={<FolderIcon size={20} />} name={b.folderName} status={folderStatus(form, b)}
              remove={<RemoveButton label="Remove this folder" onClick={() => clearFolder(b)} disabled={busy} />} />
          ) : (
            <button type="button" onClick={chooseFolder} disabled={busy}
              className={`flex items-center gap-3 rounded-[12px] border py-3 pl-4 pr-[10px] text-left disabled:opacity-60 ${focusRing}`}
              style={{ background: C.card, borderColor: C.quiet }}>
              <FolderIcon size={20} />
              <span className="text-[15px] font-semibold leading-tight text-[#F5F7FA]">Choose the folder your files are in</span>
            </button>
          ))}
        </div>

        {unmatched.length === 0 ? (
          <div className="flex flex-wrap items-center gap-2 text-[14px] text-[#B9C3D1]">
            <TickIcon />
            <span>{matched === form.fields.length
              ? `All ${matched} ${matched === 1 ? 'box' : 'boxes'} matched a column.`
              : `${matched} of ${form.fields.length} boxes matched a column. The others are optional and stay empty.`}</span>
            <button type="button" aria-expanded={showMapping} onClick={() => setShowMapping((v) => !v)}
              className={`font-medium text-[#4A9EFF] ${focusRing}`}>Change</button>
          </div>
        ) : unmatched.map((f) => (
          <ColumnNotice key={f.key} label={f.label} matched={matched} columns={b.columns.map((c) => c.name)} busy={busy}
            onChoose={(col) => setColumn(f.key, col)} />
        ))}
        {showMapping && unmatched.length === 0 && (
          <Mapping form={form} batch={b} busy={busy} onChange={(changes) => act(() => api.updateBatch(b.id, changes))} />
        )}

        <RowPicker form={form} batch={b} selected={selected} runnable={runnable} busy={busy}
          onToggle={(n) => setUnticked((cur) => { const next = new Set(cur); if (next.has(n)) next.delete(n); else next.add(n); return next; })}
          onToggleAll={() => setUnticked(selected.length === runnable.length ? new Set(runnable) : new Set())} />
      </Frame>
    );
  }

  return (
    <Progress form={form} batch={batch} busy={busy} problem={problem} onBack={onBack} onOpenRun={onOpenRun}
      onAct={act} onNew={() => { setFresh(true); setProblem(null); }} onOpenBatch={openBatch} />
  );
}

// The spreadsheet screen's frame: a 960 px column, a part that scrolls with
// a fade at its bottom while there's more, and a footer that doesn't (the
// run form's pinned footer).
function Frame({ form, onBack, footer, children }: {
  form: RunForm | null; onBack: () => void; footer: React.ReactNode; children: React.ReactNode;
}) {
  const scroller = useRef<HTMLDivElement>(null);
  const [more, setMore] = useState(false);
  const measure = useCallback(() => {
    const el = scroller.current;
    if (el) setMore(el.scrollHeight - el.scrollTop - el.clientHeight > 1);
  }, []);
  useLayoutEffect(measure);
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    if (el.firstElementChild) ro.observe(el.firstElementChild);
    return () => ro.disconnect();
  }, [measure]);
  return (
    <div className="h-full flex flex-col font-sans" style={{ background: C.page }}>
      <div className="relative flex-1 min-h-0">
        <div ref={scroller} onScroll={measure} className="h-full overflow-y-auto px-4">
          <div className="mx-auto flex w-full max-w-[960px] flex-col gap-5 pt-[28px] pb-8">
            <BackLink onClick={onBack} to={form?.workflow.title ?? 'Back'} />
            <WorkflowHeader title="Run from a spreadsheet"
              subtitle={form ? [form.workflow.title, form.workflow.siteKey || form.workflow.siteName].filter(Boolean).join(' · ') : ''} />
            {children}
          </div>
        </div>
        {more && (
          <div aria-hidden="true" className="pointer-events-none absolute inset-x-0 bottom-0 px-4">
            <div className="mx-auto h-14 w-full max-w-[960px]" style={{ background: `linear-gradient(to bottom, transparent, ${C.page})` }} />
          </div>
        )}
      </div>
      {footer && (
        <footer className="flex-shrink-0 px-4" style={{ background: C.page }}>
          <div className="mx-auto w-full max-w-[960px] border-t border-[#1A2230] pt-4 pb-6">{footer}</div>
        </footer>
      )}
    </div>
  );
}

function MainButton({ ready, onClick, label, hint, error }: {
  ready: boolean; onClick: () => void; label: string; hint?: string; error?: string | null;
}) {
  return (
    <>
      {error && <p role="alert" className="mb-3 text-[13px] text-brain-error">{error}</p>}
      <button type="button" onClick={onClick} disabled={!ready}
        className={`flex min-h-[50px] w-full items-center justify-center gap-2.5 rounded-[12px] text-[16px] font-semibold ${focusRing}`}
        style={ready ? { background: C.accent, color: C.page } : { background: C.disabledBg, color: C.muted }}>
        <PlayIcon color={ready ? C.page : C.muted} />
        {label}
      </button>
      {hint && <p className="mt-2.5 text-center text-[13px] text-[#8E9BAE]">{hint}</p>}
    </>
  );
}

// The X beside a picked sheet or folder: takes that pick back off.
function RemoveButton({ label, onClick, disabled }: { label: string; onClick: () => void; disabled?: boolean }) {
  return (
    <button type="button" aria-label={label} title={label} onClick={onClick} disabled={disabled}
      className={`inline-flex h-8 min-h-[32px] w-8 min-w-[32px] flex-shrink-0 items-center justify-center rounded-[8px] hover:bg-[#1C2635] disabled:opacity-60 ${focusRing}`}>
      <X size={20} color={C.muted} strokeWidth={2} aria-hidden="true" />
    </button>
  );
}

const selectClass ='h-[42px] w-full min-w-0 rounded-[9px] border border-[#3A4860] px-3 text-[15px] text-[#F5F7FA] focus:border-[#4A9EFF] focus:outline-none';

function Mapping({ form, batch, busy, onChange }: {
  form: RunForm; batch: BatchView; busy: boolean;
  onChange: (changes: { mapping?: Record<string, string | null>; idColumn?: string | null }) => void;
}) {
  const set = (key: string, col: string) => onChange({ mapping: { ...batch.mapping, [key]: col || null } });
  return (
    <section className="flex flex-col gap-3.5">
      <h2 className={sectionLabel}>Columns</h2>
      <p className="text-[14px] leading-[1.5] text-[#B9C3D1]">Which column fills each box. Columns whose names fit were chosen already; change any of them.</p>
      <div className="grid grid-cols-2 gap-x-4 gap-y-3.5">
        {form.fields.map((f) => (
          <label key={f.key} className="flex min-w-0 flex-col gap-1.5">
            <span className="flex items-center gap-1.5 truncate text-[13px] leading-tight text-[#B9C3D1]">
              {f.secret && <Lock size={12} aria-hidden="true" className="flex-shrink-0" />}
              {f.kind === 'file' && <Paperclip size={12} aria-hidden="true" className="flex-shrink-0" />}
              <span className="truncate">{f.label}{f.required || f.kind === 'file' ? '' : ' (optional)'}</span>
            </span>
            <select value={batch.mapping[f.key] ?? ''} disabled={busy} onChange={(e) => set(f.key, e.target.value)}
              className={selectClass} style={{ background: C.card }}>
              <option value="">{f.kind === 'file' ? 'Choose the column of file names' : f.required ? 'Choose a column' : 'Leave it empty'}</option>
              {batch.columns.map((c) => <option key={c.name} value={c.name}>{c.name}</option>)}
            </select>
            {f.secret && <span className="text-[12px] text-[#8E9BAE]">Kept secret: never shown, saved or written to the results.</span>}
          </label>
        ))}
      </div>
      <IdColumn batch={batch} busy={busy} onChange={(c) => onChange({ idColumn: c })} />
    </section>
  );
}

function IdColumn({ batch, busy, onChange }: { batch: BatchView; busy: boolean; onChange: (col: string | null) => void }) {
  return (
    <label className="flex min-w-0 flex-col gap-1.5">
      <span className="text-[13px] leading-tight text-[#B9C3D1]">Name each row by</span>
      <select value={batch.idColumn ?? ''} disabled={busy} onChange={(e) => onChange(e.target.value || null)}
        className={`${selectClass} max-w-[332px]`} style={{ background: C.card }}>
        <option value="">Its row number only</option>
        {batch.columns.filter((c) => !c.secret).map((c) => <option key={c.name} value={c.name}>{c.name}</option>)}
      </select>
    </label>
  );
}

// A picked sheet or folder: its name over a status line, and the X.
function Chip({ icon, name, status, extra, remove }: {
  icon: React.ReactNode; name: string; status?: string; extra?: React.ReactNode; remove: React.ReactNode;
}) {
  return (
    <div className="flex min-w-0 items-center gap-3 rounded-[12px] border py-3 pl-4 pr-[10px]" style={{ background: C.card, borderColor: C.quiet }}>
      {icon}
      <div className="min-w-0 flex-1">
        <p className="truncate text-[15px] font-semibold leading-tight text-[#F5F7FA]">{name}</p>
        {status && <p className="mt-1 text-[13px] leading-snug text-[#8E9BAE]">{status}</p>}
      </div>
      {extra}
      {remove}
    </div>
  );
}

function folderStatus(form: RunForm, b: BatchView): string | undefined {
  const unmapped = form.fields.find((f) => f.kind === 'file' && !b.mapping[f.key]);
  if (unmapped) return `Files are checked once ${unmapped.label} has a column`;
  const fc = b.fileCheck;
  if (!fc) return undefined;
  const parts: string[] = [];
  if (fc.missing) parts.push(fc.missing === 1 ? '1 file is missing' : `${fc.missing} files are missing`);
  if (fc.refused) parts.push(fc.refused === 1 ? "1 file can't be attached" : `${fc.refused} files can't be attached`);
  if (parts.length) return parts.join(' · ');
  return fc.found === 1 ? '1 file found' : `All ${fc.found} files found`;
}

// A box that matched no column: what's wrong, and the column to use.
function ColumnNotice({ label, matched, columns, busy, onChoose }: {
  label: string; matched: number; columns: string[]; busy: boolean; onChoose: (col: string) => void;
}) {
  return (
    <div role="status" className="flex items-center gap-4 rounded-[12px] border px-4 py-3.5"
      style={{ background: C.attentionBg, borderColor: C.attentionBorder }}>
      <WarningIcon size={20} />
      <div className="min-w-0 flex-1">
        <p className="text-[15px] font-semibold leading-tight text-[#F5F7FA]">{label} needs a column</p>
        <p className="mt-1 text-[13px] leading-[1.45] text-[#B9C3D1]">
          No column in your sheet is called {label}.{matched > 0 ? ` The other ${matched} ${matched === 1 ? 'box' : 'boxes'} matched.` : ''}
        </p>
      </div>
      <label className="flex flex-shrink-0 flex-col gap-1">
        <span className="text-[12px] text-[#B9C3D1]">Column for {label}</span>
        <select value="" disabled={busy} onChange={(e) => e.target.value && onChoose(e.target.value)}
          className="h-[38px] min-w-[190px] rounded-[9px] border border-[#3A4860] px-3 text-[14px] text-[#F5F7FA] focus:border-[#4A9EFF] focus:outline-none"
          style={{ background: C.card }}>
          <option value="">Choose a column</option>
          {columns.map((c) => <option key={c} value={c}>{c}</option>)}
        </select>
      </label>
    </div>
  );
}

// Every row of the sheet, as it will be typed: the table is the preview.
// Rows that can't run are caught here, can't be ticked, and say why.
function RowPicker({ form, batch, selected, runnable, busy, onToggle, onToggleAll }: {
  form: RunForm; batch: BatchView; selected: number[]; runnable: number[]; busy: boolean;
  onToggle: (rowNumber: number) => void; onToggleAll: () => void;
}) {
  const fields = form.fields.filter((f) => batch.mapping[f.key]);
  const ticked = new Set(selected);
  const all = runnable.length > 0 && selected.length === runnable.length;
  const some = selected.length > 0 && !all;
  const allBox = useRef<HTMLInputElement>(null);
  useEffect(() => { if (allBox.current) allBox.current.indeterminate = some; }, [some]);

  // "Showing 7 of 11 columns": those wholly in view, while it scrolls sideways.
  const scroller = useRef<HTMLDivElement>(null);
  const [inView, setInView] = useState<number | null>(null);
  const measure = useCallback(() => {
    const el = scroller.current;
    if (!el) return;
    if (el.scrollWidth <= el.clientWidth + 1) { setInView(null); return; }
    const box = el.getBoundingClientRect();
    const heads = [...el.querySelectorAll<HTMLElement>('th[data-col]')];
    setInView(heads.filter((h) => { const r = h.getBoundingClientRect(); return r.left >= box.left - 1 && r.right <= box.right + 1; }).length);
  }, []);
  useLayoutEffect(measure, [measure, batch, fields.length]);
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [measure]);

  const box = 'h-[18px] w-[18px] cursor-pointer disabled:cursor-default';
  return (
    <section className="flex flex-col gap-3">
      <div className="flex items-baseline justify-between gap-3">
        <h2 className={sectionLabel}>Pick your rows</h2>
        <span className="text-[13px] text-[#8E9BAE]">{selected.length} of {batch.sheetRows.length} selected</span>
      </div>
      <div className="overflow-hidden rounded-[14px] border" style={{ background: C.card, borderColor: C.quiet }}>
        <div ref={scroller} onScroll={measure} className="overflow-x-auto">
          <table className="w-full border-collapse text-left">
            <thead>
              <tr>
                <th scope="col" className="w-12 min-w-[48px] p-3 text-center">
                  <input ref={allBox} type="checkbox" aria-label="Run every row that can run" className={box} style={{ accentColor: C.accent }}
                    checked={all} disabled={busy || runnable.length === 0} onChange={onToggleAll} />
                </th>
                {fields.map((f) => (
                  <th key={f.key} data-col scope="col" className="whitespace-nowrap p-3 text-[13px] font-semibold text-[#8E9BAE]">{f.label}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {batch.sheetRows.map((r) => {
                const on = ticked.has(r.rowNumber);
                const cells = new Map(r.cells.map((c) => [c.field, c]));
                return (
                  <tr key={r.rowNumber} className="border-t border-[#1A2230]" style={on ? { background: C.selectedRow } : undefined}>
                    <td className="w-12 min-w-[48px] px-3 py-3.5 text-center">
                      <input type="checkbox" aria-label={`Run row ${r.rowNumber}`} className={box} style={{ accentColor: C.accent }}
                        checked={on} disabled={busy || !!r.problem} onChange={() => onToggle(r.rowNumber)} />
                    </td>
                    {fields.map((f) => {
                      const c = cells.get(f.key);
                      const bad = !!r.problem && !!c?.problem;
                      return (
                        <td key={f.key} className="whitespace-nowrap px-3 py-3.5 text-[14px]"
                          style={{ color: bad ? C.attention : r.problem ? C.muted : C.text }}>
                          {bad ? (
                            <span className="inline-flex items-center gap-1.5"><WarningIcon size={14} />{c?.shown}</span>
                          ) : c?.shown}
                        </td>
                      );
                    })}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
      {inView !== null && (
        <p className="text-[13px] text-[#8E9BAE]">Showing {inView} of {fields.length} columns, as they'll be typed. Scroll sideways for the rest.</p>
      )}
      {batch.sheetRows.filter((r) => r.problem).map((r) => (
        <p key={r.rowNumber} className="text-[13px] leading-[1.5]" style={{ color: C.attention }}>Row {r.rowNumber} can't run: {r.problem}</p>
      ))}
    </section>
  );
}

// ── While it runs, and after ───────────────────────────────────────────────

const ROW_WORDS: Record<BatchRowView['status'], string> = {
  pending: 'Waiting', running: 'Running', done: 'Done', failed: 'Failed', unsure: 'Unsure', skipped: 'Skipped',
};
const ROW_TONE: Record<BatchRowView['status'], string> = {
  pending: 'text-[#8E9BAE]', running: 'text-[#4A9EFF]', done: 'text-brain-success', failed: 'text-brain-error',
  unsure: 'text-brain-warning', skipped: 'text-[#8E9BAE]',
};

function rowWord(r: BatchRowView): string {
  if (r.status === 'running' && r.waitingForFix) return 'Waiting for you';
  if (r.outcome === 'not_picked') return 'Not picked';
  if (r.outcome === 'completed_with_skips') return 'Done, but some steps were left out';
  if (r.outcome === 'needs_attention') return 'Needs attention';
  return ROW_WORDS[r.status];
}

function Progress({ form, batch, busy, problem, onBack, onOpenRun, onAct, onNew, onOpenBatch }: {
  form: RunForm; batch: BatchView; busy: boolean; problem: string | null; onBack: () => void;
  onOpenRun: (runId: string) => void; onAct: (fn: () => Promise<BatchView | null>) => void; onNew: () => void;
  onOpenBatch: (id: string) => void;
}) {
  const going = batch.status === 'running' || batch.status === 'pausing' || batch.status === 'stopping';
  const unsure = batch.rows.filter((r) => r.status === 'unsure');
  const current = batch.rows.find((r) => r.status === 'running');
  // Rows left unticked are listed, but aren't part of the count.
  const notPicked = batch.rows.filter((r) => r.outcome === 'not_picked').length;
  const c = { ...batch.counts, skipped: batch.counts.skipped - notPicked };
  const total = batch.rows.length - notPicked;
  const settled = c.done + c.failed + c.skipped;
  // A row held for a fix is opened from its own line below instead.
  const watchId = current && !current.waitingForFix ? current.runId : undefined;
  const [watchProblem, setWatchProblem] = useState<string | null>(null);
  useEffect(() => { setWatchProblem(null); }, [watchId]);
  async function watch() {
    if (!watchId) return;
    setWatchProblem(null);
    try {
      await api.raiseRunBrowser(watchId);
    } catch (e) {
      setWatchProblem(messageOf(e, "Couldn't bring the browser window forward. Look for it on your taskbar."));
    }
  }
  const canResume = !going && (c.pending > 0 || c.failed > 0);

  const status = batch.status === 'running' ? (current ? `Running row ${current.rowNumber}: ${settled} of ${total} finished` : 'Starting the next row…')
    : batch.status === 'pausing' ? 'Pausing once this row finishes…'
      : batch.status === 'stopping' ? 'Stopping once this row finishes…'
        : batch.status === 'paused' ? 'Paused'
          : batch.status === 'stopped' ? 'Stopped'
            : 'Finished';

  const footer = going ? (
    <>
      {problem && <p role="alert" className="mb-3 text-[13px] text-brain-error">{problem}</p>}
      {watchProblem && <p role="alert" className="mb-3 text-[13px] text-brain-warning">{watchProblem}</p>}
      <div className="mb-2.5 grid">
        <PlainButton onClick={() => { void watch(); }} disabled={!watchId}>
          <span className="flex w-full items-center justify-center gap-2"><AppWindow size={16} aria-hidden="true" />Watch this run</span>
        </PlainButton>
      </div>
      <div className="grid grid-cols-2 gap-2.5">
        <PlainButton onClick={() => onAct(() => api.pauseBatch(batch.id))} disabled={busy || batch.status !== 'running'}>
          <span className="w-full text-center">Pause</span>
        </PlainButton>
        <PlainButton onClick={() => onAct(() => api.stopBatch(batch.id))} disabled={busy || batch.status === 'stopping'}>
          <span className="w-full text-center">Stop</span>
        </PlainButton>
      </div>
      <p className="mt-2.5 text-center text-[13px] text-[#8E9BAE]">Pause and Stop both let the row that's running finish first.</p>
    </>
  ) : canResume ? (
    <>
      <MainButton ready={!busy} onClick={() => onAct(() => api.resumeBatch(batch.id))} label={busy ? 'Resuming…' : c.pending === 0 ? `Run the ${c.failed} failed ${c.failed === 1 ? 'row' : 'rows'} again` : 'Resume'} error={problem}
        hint={`Rows that are done or skipped won't run again.${unsure.length ? ' Unsure rows wait for your answer.' : ''}`} />
      <button type="button" onClick={onNew} className={`mt-3 w-full text-center text-[14px] text-[#8E9BAE] ${focusRing}`}>Run another spreadsheet instead</button>
    </>
  ) : (
    <>
      {problem && <p role="alert" className="mb-3 text-[13px] text-brain-error">{problem}</p>}
      <MainButton ready onClick={onNew} label="Run another spreadsheet" />
    </>
  );

  return (
    <Frame onBack={onBack} form={form} footer={footer}>
      <section className="flex flex-col gap-1.5" aria-live="polite">
        <h2 className={sectionLabel}>Spreadsheet</h2>
        <p className="text-[16px] font-semibold text-[#F5F7FA]">{status}</p>
        <p className="text-[14px] text-[#B9C3D1]">
          {[batch.sheetName, `${c.done} done`, c.failed ? `${c.failed} failed` : '', c.unsure ? `${c.unsure} unsure` : '', c.skipped ? `${c.skipped} skipped` : '', notPicked ? `${notPicked} not picked` : '',
            c.pending ? `${c.pending} waiting` : ''].filter(Boolean).join(' · ')}
        </p>
        {batch.pausedBecause && batch.status !== 'running' && (
          <p className="mt-1 text-[14px] leading-[1.5] text-brain-warning">{batch.pausedBecause}</p>
        )}
        {batch.sheetProblem && <p className="mt-1 text-[14px] leading-[1.5] text-brain-warning">{batch.sheetProblem}</p>}
      </section>

      {batch.waitingElsewhere && <WaitingElsewhere items={batch.waitingElsewhere} onOpen={onOpenBatch} />}

      {batch.sheetChange && (
        <SheetChanged batch={batch} busy={busy}
          onAnswer={(a) => onAct(() => api.resumeBatch(batch.id, a))} />
      )}

      {unsure.map((r) => (
        <UnsureRow key={r.id} batch={batch} row={r} busy={busy}
          onDecide={(choice) => onAct(() => api.decideBatchRow(batch.id, r.id, choice))} />
      ))}

      {batch.resultsFile && (
        <section className="flex flex-col gap-1.5">
          <p className="text-[14px] leading-[1.5] text-[#B9C3D1]">
            Results go to "{batch.resultsFile}", next to your spreadsheet. Your spreadsheet itself isn't changed.
          </p>
          {batch.resultsProblem && <p className="text-[14px] leading-[1.5] text-brain-warning">{batch.resultsProblem}</p>}
        </section>
      )}

      <IdColumn batch={batch} busy={busy} onChange={(col) => onAct(() => api.updateBatch(batch.id, { idColumn: col }))} />

      <section className="flex flex-col">
        <h2 className={`${sectionLabel} mb-3.5`}>Rows</h2>
        <ol className="flex flex-col">
          {batch.rows.map((r) => (
            <li key={r.id} className="flex items-start gap-3 border-t border-[#1A2230] py-3">
              <div className="min-w-0 flex-1">
                <p className="truncate text-[15px] text-[#F5F7FA]">
                  Row {r.rowNumber}{r.label ? <span className="text-[#B9C3D1]"> · {r.label}</span> : null}
                </p>
                {r.reason && <p className="mt-0.5 text-[13px] leading-[1.5] text-[#8E9BAE]">{r.reason}</p>}
                {r.waitingForFix && (
                  <p className="mt-0.5 text-[13px] leading-[1.5] text-brain-warning">It stopped at a step it couldn't do. Open it to fix the step; the rows after it will use the fix.</p>
                )}
              </div>
              <span className={`flex-shrink-0 text-[14px] ${ROW_TONE[r.status]}`}>{rowWord(r)}</span>
              {r.runId && r.status !== 'unsure' && (
                <button type="button" onClick={() => onOpenRun(r.runId!)} className={`flex-shrink-0 text-[14px] text-[#4A9EFF] ${focusRing}`}>Open</button>
              )}
            </li>
          ))}
        </ol>
      </section>
    </Frame>
  );
}

function UnsureRow({ batch, row, busy, onDecide }: {
  batch: BatchView; row: BatchRowView; busy: boolean; onDecide: (choice: 'went_through' | 'run_again' | 'skip') => void;
}) {
  return (
    <section className="flex flex-col gap-3 rounded-[14px] border border-[#3A4860] p-5" style={{ background: C.card }}>
      <p className="text-[16px] font-semibold text-[#F5F7FA]">Row {row.rowNumber}{row.label ? ` · ${row.label}` : ''}: did it go through?</p>
      <p className="text-[14px] leading-[1.5] text-[#B9C3D1]">
        {row.reason ?? "NodeBrain doesn't know whether the site got this row."} NodeBrain won't run it again unless you ask.
      </p>
      {row.lastStep && <p className="text-[14px] leading-[1.5] text-[#B9C3D1]">{row.lastStep}</p>}
      {row.pictureNote && <p className="text-[14px] font-semibold leading-[1.5] text-[#F5F7FA]">{row.pictureNote}</p>}
      {row.picture && (
        <img src={api.batchRowPictureUrl(batch.id, row.id)} alt={`How far row ${row.rowNumber} got`}
          className="w-full rounded-[9px] border border-[#222C3C]" />
      )}
      <div className="flex flex-wrap gap-2.5">
        <PlainButton surface="card" onClick={() => onDecide('went_through')} disabled={busy}>It went through</PlainButton>
        <PlainButton surface="card" onClick={() => onDecide('run_again')} disabled={busy}>Run it again</PlainButton>
        <PlainButton surface="card" onClick={() => onDecide('skip')} disabled={busy}>Skip it</PlainButton>
      </div>
    </section>
  );
}

// "10 Dec, 19:05": tells apart two batches from the same sheet.
const startedWords = (iso: string) => new Date(iso).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

// A batch of this workflow with unsure rows nobody has answered: never out
// of reach because a newer spreadsheet was started.
function WaitingElsewhere({ items, onOpen }: { items: NonNullable<BatchView['waitingElsewhere']>; onOpen: (id: string) => void }) {
  return (
    <>
      {items.map((w) => (
        <section key={w.id} role="status" className="flex flex-col gap-3 rounded-[14px] border border-[#3A4860] p-5" style={{ background: C.card }}>
          <p className="text-[16px] font-semibold text-[#F5F7FA]">
            {w.unsure === 1 ? 'A row' : `${w.unsure} rows`} from "{w.sheetName}"{w.startedAt ? ` (started ${startedWords(w.startedAt)})` : ''} {w.unsure === 1 ? 'is' : 'are'} still waiting for your answer
          </p>
          <p className="text-[14px] leading-[1.5] text-[#B9C3D1]">
            NodeBrain doesn't know whether the site got {w.unsure === 1 ? 'it' : 'them'}, and won't run {w.unsure === 1 ? 'it' : 'them'} again until you say. Starting another spreadsheet doesn't change that.
          </p>
          <div><PlainButton surface="card" onClick={() => onOpen(w.id)}>Open "{w.sheetName}"</PlainButton></div>
        </section>
      ))}
    </>
  );
}

function SheetChanged({ batch, busy, onAnswer }: { batch: BatchView; busy: boolean; onAnswer: (a: 'run' | 'leave') => void }) {
  const ch = batch.sheetChange!;
  const n = ch.newRows.length;
  return (
    <section className="flex flex-col gap-3 rounded-[14px] border border-[#3A4860] p-5" style={{ background: C.card }}>
      <p className="text-[16px] font-semibold text-[#F5F7FA]">Your spreadsheet changed since this batch started</p>
      <p className="text-[14px] leading-[1.5] text-[#B9C3D1]">
        NodeBrain matched {ch.matched} {ch.matched === 1 ? 'row' : 'rows'} to the ones it already knew, by what's in {ch.matched === 1 ? 'it' : 'them'}, so finished rows won't run twice.
        {' '}{n === 1 ? "This row doesn't" : `These ${n} rows don't`} match any row from before: {n === 1 ? 'it is' : 'they are'} new, or changed since.
      </p>
      <ul className="flex flex-col gap-1">
        {ch.newRows.slice(0, 20).map((r) => (
          <li key={r.rowNumber} className="text-[14px] text-[#F5F7FA]">Row {r.rowNumber}{r.label ? ` · ${r.label}` : ''}</li>
        ))}
        {n > 20 && <li className="text-[14px] text-[#8E9BAE]">and {n - 20} more</li>}
      </ul>
      <p className="text-[14px] text-[#B9C3D1]">Run {n === 1 ? 'it' : 'them'} too?</p>
      <div className="flex flex-wrap gap-2.5">
        <PlainButton surface="card" onClick={() => onAnswer('run')} disabled={busy}>Run {n === 1 ? 'it' : 'them'}</PlainButton>
        <PlainButton surface="card" onClick={() => onAnswer('leave')} disabled={busy}>Leave {n === 1 ? 'it' : 'them'} out</PlainButton>
      </div>
    </section>
  );
}

