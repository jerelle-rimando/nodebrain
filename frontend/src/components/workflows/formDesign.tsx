import type { ReactNode } from 'react';
import { Paperclip } from 'lucide-react';

// The run form's design (2026-12-10), shared with the spreadsheet batch
// screens: colours, type, icons and the upload box. Values are the design's
// own; none of them matched an existing token in tailwind.config.js.
export const C = {
  page: '#0B0E14',
  card: '#141A24',
  cardButton: '#0E131C',
  divider: '#1A2230',
  quiet: '#222C3C',
  strong: '#3A4860',
  accent: '#4A9EFF',
  text: '#F5F7FA',
  text2: '#B9C3D1',
  muted: '#8E9BAE',
  disabledBg: '#1C2635',
  selectedBg: 'rgba(74,158,255,0.12)',
  selectedRow: 'rgba(74,158,255,0.08)', // a ticked row in the spreadsheet screen's table
  attention: '#F5B84C', // something the person needs to do (the app's warning token is #f59e0b)
  attentionBg: 'rgba(245,184,76,0.08)',
  attentionBorder: 'rgba(245,184,76,0.45)',
} as const;

// Keyboard focus: the accent, outside the element. The design doesn't set
// one; a focus mark is needed for keyboard use.
export const focusRing = 'focus:outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#4A9EFF]';

export const sectionLabel = 'text-[12px] font-semibold tracking-[1.4px] text-[#8E9BAE] uppercase leading-none';

// ── Icons: inline stroke SVGs, round caps and joins ─────────────────────────

function Svg({ size, color, width = 2, children }: { size: number; color: string; width?: number; children: ReactNode }) {
  return (
    <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={width}
      strokeLinecap="round" strokeLinejoin="round" className="flex-shrink-0">
      {children}
    </svg>
  );
}

export const TableIcon = ({ size = 22, color: c = C.accent }: { size?: number; color?: string }) => (
  <Svg size={size} color={c}><rect x="3" y="4" width="18" height="16" rx="2" /><path d="M3 10h18M3 15h18M9 4v16" /></Svg>
);
export const DocumentIcon = ({ size = 22, color: c = C.muted }: { size?: number; color?: string }) => (
  <Svg size={size} color={c}><path d="M14 3H7a2 2 0 00-2 2v14a2 2 0 002 2h10a2 2 0 002-2V8z" /><path d="M14 3v5h5M9 13h6M9 17h4" /></Svg>
);
export const FolderIcon = ({ size = 20, color: c = C.muted }: { size?: number; color?: string }) => (
  <Svg size={size} color={c}><path d="M3 7a2 2 0 012-2h4l2 2h8a2 2 0 012 2v8a2 2 0 01-2 2H5a2 2 0 01-2-2z" /></Svg>
);
export const WarningIcon = ({ size = 20, color: c = C.attention }: { size?: number; color?: string }) => (
  <Svg size={size} color={c}><path d="M12 3l9.5 17h-19z" /><path d="M12 10v4M12 17.5v.01" /></Svg>
);
export const ChevronIcon = ({ up }: { up: boolean }) => (
  <Svg size={20} color={C.muted} width={2.5}><path d={up ? 'M6 15l6-6 6 6' : 'M6 9l6 6 6-6'} /></Svg>
);
export const TickIcon = () => (
  <Svg size={16} color={C.accent} width={2.5}><path d="M20 6L9 17l-5-5" /></Svg>
);
export const PlayIcon = ({ color: c }: { color: string }) => (
  <Svg size={16} color={c}><path d="M7 4l12 8-12 8z" /></Svg>
);

// ── Buttons ─────────────────────────────────────────────────────────────────

// An equal-weight button: the upload box's two, and the batch screen's.
export function PlainButton({ selected, surface = 'form', onClick, disabled, children, id, buttonRef, title, ariaPressed }: {
  selected?: boolean;
  surface?: 'form' | 'card';
  onClick: () => void;
  disabled?: boolean;
  children: ReactNode;
  id?: string;
  buttonRef?: (el: HTMLButtonElement | null) => void;
  title?: string;
  ariaPressed?: boolean;
}) {
  const bg = selected ? C.selectedBg : surface === 'card' ? C.cardButton : C.card;
  return (
    <button
      id={id}
      ref={buttonRef}
      type="button"
      title={title}
      onClick={onClick}
      disabled={disabled}
      aria-pressed={ariaPressed}
      className={`inline-flex min-h-[42px] min-w-0 items-center gap-2 rounded-[9px] border px-[18px] text-[15px] font-medium text-[#F5F7FA] disabled:opacity-60 ${focusRing}`}
      style={{ background: bg, borderColor: selected ? C.accent : C.strong }}
    >
      {children}
    </button>
  );
}

// ── The upload box ──────────────────────────────────────────────────────────

// A file box's choice: a file picked in the app (the page only ever holds a
// token and the name, never where the file is), or "Attach it later": the
// person attaches it in the browser when the run gets there.
export type FileChoice = { token: string; name: string } | { attachMyself: true };

export function UploadBox({ label, optional, choice, surface = 'form', busy, problem, note, onChooseFile, onAttachLater, buttonRef }: {
  label: string;
  optional?: boolean;
  choice?: FileChoice;
  surface?: 'form' | 'card';
  busy?: boolean;
  problem?: string | null;
  note?: string; // under the buttons, e.g. "the site takes several files"
  onChooseFile: () => void;
  onAttachLater?: () => void; // left out where "Attach it later" isn't offered (a batch)
  buttonRef?: (el: HTMLButtonElement | null) => void;
}) {
  const later = !!choice && 'attachMyself' in choice;
  const picked = choice && 'token' in choice ? choice : undefined;
  return (
    <div role="group" aria-label={label} className="col-span-2">
      <p className="flex items-center gap-1.5 text-[13px] text-[#B9C3D1] leading-tight">
        <Paperclip size={13} aria-hidden="true" className="flex-shrink-0" />
        <span className="truncate">{label}{optional ? ' (optional)' : ''}</span>
      </p>
      <div className="mt-1.5 flex flex-wrap gap-2.5">
        <PlainButton surface={surface} selected={!!picked} ariaPressed={!!picked} onClick={onChooseFile} disabled={busy}
          buttonRef={buttonRef} title={picked ? `${picked.name}. Click to choose a different file.` : undefined}>
          {picked && <TickIcon />}
          <span className="truncate">{busy ? 'Choosing…' : picked ? picked.name : 'Choose file'}</span>
        </PlainButton>
        {onAttachLater && (
          <PlainButton surface={surface} selected={later} ariaPressed={later} onClick={onAttachLater}>
            {later && <TickIcon />}
            <span>Attach it later</span>
          </PlainButton>
        )}
      </div>
      {later && <p className="mt-2.5 text-[14px] text-[#B9C3D1]">You'll attach it in the browser when the run gets there.</p>}
      {note && !later && <p className="mt-2 text-[13px] text-[#8E9BAE]">{note}</p>}
      {problem && <p role="alert" className="mt-2 text-[13px] text-brain-error">{problem}</p>}
    </div>
  );
}
