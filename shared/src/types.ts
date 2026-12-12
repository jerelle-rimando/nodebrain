// Shared types between frontend and backend

export type AgentStatus = 'idle' | 'running' | 'error' | 'stopped';
export type TaskStatus = 'pending' | 'running' | 'completed' | 'failed' | 'cancelled';
export type ModelProvider = 'openai' | 'anthropic' | 'groq' | 'gemini' | 'ollama' | 'mistral' | 'together' | 'fireworks' | 'custom';
export type LogLevel = 'info' | 'warn' | 'error' | 'debug';

export interface Agent {
  id: string;
  name: string;
  description: string;
  provider: ModelProvider;
  model: string;
  systemPrompt: string;
  schedule?: string; // cron expression
  emoji?: string; // visual identity, derived deterministically from name/description
  toolPermissions: string[];
  status: AgentStatus;
  createdAt: string;
  updatedAt: string;
  config: AgentConfig;
}

export interface AgentConfig {
  temperature?: number;
  maxTokens?: number;
  credentialIds?: string[];
  approvalMode?: boolean;
  approvedToolTypes?: string[];
  dryRun?: boolean;
  telegramChatId?: string;
  // Model turns per run before the run is stopped as failed. Each turn resends
  // the whole conversation, so cost grows faster than linearly with this.
  maxToolIterations?: number;
}

export const DEFAULT_MAX_TOOL_ITERATIONS = 30;
export const MAX_TOOL_ITERATIONS_LIMIT = 100;

// PATCH isn't schema-validated, so anything stored in config can be any shape;
// every reader goes through this.
export function resolveMaxToolIterations(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return DEFAULT_MAX_TOOL_ITERATIONS;
  return Math.min(MAX_TOOL_ITERATIONS_LIMIT, Math.max(1, Math.floor(value)));
}

export interface Task {
  id: string;
  agentId: string;
  name: string;
  description: string;
  input?: string;
  output?: string;
  status: TaskStatus;
  createdAt: string;
  completedAt?: string;
  error?: string;
}

export interface TaskLog {
  id: string;
  taskId: string;
  agentId: string;
  level: LogLevel;
  message: string;
  timestamp: string;
  metadata?: Record<string, unknown>;
}

export interface Credential {
  id: string;
  name: string;
  provider: string;
  description?: string;
  createdAt: string;
  baseUrl?: string;
  // raw value never sent to frontend
}

export interface CredentialWithValue extends Credential {
  value: string;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  timestamp: string;
  agentId?: string;
}

export interface GraphNode {
  id: string;
  type: 'agent' | 'task';
  label: string;
  status: AgentStatus | TaskStatus;
  data: Agent | Task;
  position: { x: number; y: number };
}

export interface GraphEdge {
  id: string;
  source: string;
  target: string;
  label?: string;
}

export interface ApiResponse<T> {
  success: boolean;
  data?: T;
  error?: string;
}

export interface AgentConnection {
  id: string;
  sourceAgentId: string;
  targetAgentId: string;
  createdAt: string;
}
// Broad-access assessment for a custom MCP server, derived from its command,
// args, and env vars by backend/src/utils/mcpAccessRisk.ts. Tiers are ordered
// most to least broad; `tier` on the warning is the broadest finding.
export type McpAccessTier = 'system' | 'profile' | 'unscoped';

export interface McpAccessFinding {
  tier: McpAccessTier;
  path?: string;
  description: string;
}

export interface McpAccessWarning {
  tier: McpAccessTier;
  findings: McpAccessFinding[];
}

// ── Recorded browser workflows ────────────────────────────────────────────
// A site agent owns workflows for one site; a workflow is a chain of
// immutable versions; a run executes one version with one set of inputs.
// Secret values are never part of these objects: secret literals and secret
// recorded field values expose only a flag, and are read through
// getStepLiteralValue / getFieldRecordedValue in workflowRepository.ts.

export interface SiteAgent {
  id: string;
  siteKey: string; // registrable domain, e.g. "jimcor.com"; the identity
  name: string; // derived display name, e.g. "Jimcor"; not unique
  emoji?: string;
  startUrl: string;
  credentialId?: string; // credentials.id holding the site login
  profileDir?: string; // per-site persistent browser profile
  createdAt: string;
  updatedAt: string;
}

export interface Workflow {
  id: string;
  siteAgentId: string;
  name: string;
  description: string;
  currentVersionId?: string; // unset only between createWorkflow and the first version
  createdAt: string;
  updatedAt: string;
}

// 'optional': the person said a step that couldn't be found doesn't always
// appear (repairedStepKey is that step, fromRunId the run it stopped).
export type WorkflowVersionReason = 'recorded' | 'repair' | 'optional' | 'edit' | 'rollback';

export interface WorkflowVersion {
  id: string;
  workflowId: string;
  number: number;
  parentVersionId?: string;
  reason: WorkflowVersionReason;
  repairedStepKey?: string;
  fromRunId?: string;
  createdAt: string;
}

export type WorkflowStepAction =
  | 'navigate' | 'click' | 'fill' | 'press' | 'select'
  | 'check' | 'uncheck' | 'upload' | 'hover' | 'handoff';

// Where a step's value comes from.
export type WorkflowValueSource = 'none' | 'literal' | 'field' | 'credential';

// Where the value goes when the step runs:
//   text    → the typed text (fill)
//   option  → the option(s) chosen in a native <select>
//   locator → substituted for WORKFLOW_VALUE_PLACEHOLDER in `locator` (and in
//             fingerprint strings), e.g. a click on role=option[name="{{value}}"]
//   file    → the file the run attaches (upload). The run's input names the
//             file; its path never leaves the backend (replay/pickedFiles.ts).
export type WorkflowValueTarget = 'text' | 'option' | 'locator' | 'file';

export const WORKFLOW_VALUE_PLACEHOLDER = '{{value}}';

// What NodeBrain captured about the element at record time; the fallback when
// `locator` stops matching. All optional: capture what the element has.
export interface WorkflowStepFingerprint {
  role?: string;
  name?: string; // accessible name
  label?: string;
  placeholder?: string;
  nameAttr?: string;
  testId?: string;
  tag?: string;
  inputType?: string;
  heading?: string; // nearest heading or landmark text
  urlPath?: string;
  ordinal?: number; // index among elements matching role+name
  framePath?: string[];
  landmark?: string; // nearest enclosing landmark or dialog, e.g. 'form "Login"'
  container?: string; // name of the list or group an option sits in, e.g. 'State'
  autocomplete?: string;
  fieldIndex?: number; // position among the page's visible boxes and dropdowns (not radios or checkboxes), from 1
  // For a box with no label of its own: the placeholder text its control
  // draws ("Select State"), the visible label of the row it sits in, and,
  // when that row holds several boxes, how many and which one this is.
  shownPlaceholder?: string;
  rowLabel?: string;
  rowBoxes?: number;
  rowIndex?: number;
  // A file input's own accept and multiple attributes, as recorded. The run
  // form's file picker offers those types (advisory: the site decides).
  accept?: string;
  multiple?: boolean;
}

export type WorkflowSignal =
  | { name: 'navigation'; url?: string }
  | { name: 'popup'; popupAlias?: string }
  | { name: 'download'; downloadAlias?: string }
  | { name: 'dialog'; dialogAlias?: string };

export interface WorkflowStep {
  id: string;
  versionId: string;
  stepKey: string; // stable across versions
  position: number;
  action: WorkflowStepAction;
  locator?: string;
  fingerprint: WorkflowStepFingerprint;
  pageAlias: string;
  origin?: string;
  args: Record<string, unknown>; // key, modifiers, button, clickCount, option labels+values
  valueSource: WorkflowValueSource;
  valueTarget?: WorkflowValueTarget;
  literalValue?: string; // only for non-secret literals
  literalSecret: boolean;
  fieldId?: string;
  credentialPart?: 'username' | 'password';
  signals: WorkflowSignal[];
  requiresConfirmation: boolean;
  // Only happens sometimes (a consent dialog, a cookie banner): when its
  // element isn't on the page the run skips it; when it is, the step runs.
  // Set only by the person, from the Fix screen.
  optional: boolean;
  snapshotPath?: string;
}

export type WorkflowFieldKind = 'text' | 'option' | 'file';

export interface WorkflowField {
  id: string;
  workflowId: string;
  key: string;
  label: string;
  kind: WorkflowFieldKind;
  secret: boolean;
  recordedValue?: string; // only for non-secret fields
  required: boolean;
  position: number;
  createdAt: string;
  choices?: string[]; // a question's choices when recorded (Yes / No): the run form offers these
}

// batch: one row of a spreadsheet batch (backend/src/replay/batchRunner.ts).
export type WorkflowRunTrigger = 'manual' | 'schedule' | 'chat' | 'batch';
export type WorkflowRunStatus =
  | 'pending' | 'running' | 'completed' | 'completed_with_skips' | 'completed_with_fixes' | 'failed' | 'cancelled' | 'needs_attention';

export interface WorkflowRun {
  id: string;
  workflowId: string;
  versionId: string;
  siteAgentId: string;
  trigger: WorkflowRunTrigger;
  status: WorkflowRunStatus;
  inputs: Record<string, string>; // non-secret field values only, by field key
  failedStepKey?: string;
  error?: string;
  startedAt: string;
  finishedAt?: string;
  browserShown?: boolean; // run:finished only: its window came forward during the run
  finalPicture?: boolean; // a picture of the page when the run ended is kept (GET /workflow-runs/:id/final-picture)
}

// A run that stopped because a step's element couldn't be found, and what
// can be done about it. Plain words only: never a locator or step key.
export interface WorkflowRunRepair {
  // 'missing': the step's element wasn't found (or more than one matched).
  // 'action': it was found, but clicking or typing into it failed (greyed
  // out, covered…). Marking it optional wouldn't help there: it would be
  // found again and fail the same way.
  kind: 'missing' | 'action';
  live: boolean; // the run's window is still open, waiting at the stopped step
  // "I'll do this step myself": Take Control on the held window, and the run
  // carries on from the next step when the person presses Done.
  canDoByHand: boolean;
  fixed: boolean; // a repair from this run has been saved
  fixedBy?: 'pointing' | 'optional'; // how: shown where it is, or marked as not always appearing
  canFix: boolean; // "Show me where it is"
  // The step picks a choice from a list: the list has to be opened in the
  // browser before pointing at the choice.
  inList?: boolean;
  whyNot?: string; // when it can't be fixed from here
  canMarkOptional: boolean; // "This doesn't always appear"
  // Said before marking a step that looks like it sends the form: a run
  // where it's missing would finish without sending.
  optionalCaution?: string;
  // Where "Show me where it is" has got to; unset when nothing is happening.
  phase?: 'opening' | 'browsing' | 'picking' | 'checking' | 'saving' | 'failed';
  problem?: string; // the last thing that went wrong while pointing
  explanation: string; // what it got as far as, what it couldn't find, what didn't happen
  askText: string; // what "Ask the agent" puts in the chat
  hasScreenshot: boolean;
  // No picture yet, but the run's window is still open: "Show the page" can
  // take one (a run in its minimized window can't take it when it stops).
  canTakePicture: boolean;
}

// What a run left out because it wasn't on the page, for the run view: a
// run that skipped steps shouldn't look the same as one that did them all.
export interface WorkflowRunSkips {
  // Steps left out: optional, not there, and nothing done in their place (a
  // step and the alternatives a repair added for it count as one). Sign-in
  // steps not counted. Above 0, the run's status is 'completed_with_skips'.
  count: number;
  // Steps skipped because another way was taken: an alternative the person
  // showed NodeBrain (this run or before) was done instead.
  replaced: number;
  // Steps the person put right during this run (pointed at, or did by hand
  // after a stop). Above 0 with count 0, the status is 'completed_with_fixes'.
  fixed: number;
  // Plain sentences, one per step shown in a repair as an alternative to
  // another step, where neither showed up this run.
  neither: string[];
}

export type WorkflowRunStepStatus = 'ok' | 'failed' | 'skipped' | 'repaired';
export type WorkflowStepResolvedBy = 'primary' | 'fallback' | 'human';

export interface WorkflowRunStep {
  id: string;
  runId: string;
  stepKey: string;
  position: number;
  status: WorkflowRunStepStatus;
  resolvedBy?: WorkflowStepResolvedBy;
  durationMs?: number;
  url?: string;
  error?: string;
  screenshotPath?: string;
  createdAt: string;
}

// ── Workflow recorder ─────────────────────────────────────────────────────

// Credentials of this provider hold a site sign-in captured while recording:
// encrypted JSON { username?: string, password: string }.
export const SITE_LOGIN_PROVIDER = 'site_login';

// recording → (Done) → review → (Save) → saved, or → discarded at any point
// before saving. 'empty' is a Done with no steps; nothing is shown or saved.
export type RecordingState =
  | 'recording' | 'browser_closed' | 'finishing' | 'review' | 'saving' | 'saved' | 'empty' | 'discarded' | 'failed';

export interface RecordingStatus {
  id: string;
  siteKey: string;
  siteName: string;
  siteIcon?: string; // the site's favicon, once the recording has read it
  startUrl: string;
  state: RecordingState;
  stepCount: number; // steps the user took; the opening page load isn't counted
  error?: string;
  draft?: RecordingDraft; // set while state is 'review'
  result?: RecordingResult; // set once saved
}

// What the review screen shows before anything is saved.
export interface RecordingDraft {
  siteKey: string;
  stepCount: number;
  suggestedName: string; // from the page's heading or title; a dated fallback otherwise
  values: RecordedValue[]; // steps carrying a value the person chose; never sign-in steps
  steps: RecordedStepSummary[]; // every step, including the opening page load
  usesSavedLogin: boolean; // a sign-in was typed; it's saved to the Vault, not listed
  maybeOptional: MaybeOptionalStep[]; // clicks that put away a pop-up or banner nobody asked for
  repeats: RepeatedSteps[]; // steps done twice in a row with the page unchanged in between
  uploads?: RecordedUpload[]; // files attached: each run asks for the file
  // Dates picked on a calendar whose box doesn't take typing: saved as the
  // calendar clicks, so every run picks the same date.
  calendarDates?: CalendarDateNote[];
}

export interface CalendarDateNote {
  stepKey: string; // the click that opened the calendar
  label: string;
  value: string; // the date the box showed
}

// A file the person attached while recording. It can't be "always this"
// (the page never says where on the computer the file was), so each one
// becomes a file input on the run form.
export interface RecordedUpload {
  stepKey: string;
  label: string; // the page's label for the field, else "Attachment"
  fileName?: string; // the name of the file picked while recording
}

// Steps the person did twice in a row (usually because the first click
// seemed not to work), with the page the same both times. Offered on the
// review screen, ticked, to leave the repeat out; nothing is dropped unless
// the save says so.
export interface RepeatedSteps {
  id: string; // the first repeated step's key
  stepKeys: string[]; // the repeat, which would be left out
  description: string; // 'Clicked "Add contacts", then "Create new"'
}

// A click that dismissed a layer which appeared on its own (a cookie banner,
// a "what's new" box). Such a layer may not appear on the next run, so the
// step can be marked "doesn't always appear" before the first run.
export interface MaybeOptionalStep {
  stepKey: string;
  description: string; // 'Clicked "Close Layer"'
  reason: string; // 'looks like a cookie or privacy banner'
  preMarked: boolean; // starts ticked: cookie / consent wording or a known consent tool
}

// 'typeahead': typing into a box, then clicking one of the choices it
// offered, shown and saved as one value (the choice).
export type RecordedValueKind = 'text' | 'option' | 'option-click' | 'typeahead';
export type RecordedValueMode = 'changes' | 'fixed';

export interface RecordedValue {
  stepKey: string; // for 'typeahead', the typing step; pickStepKey is the click
  pickStepKey?: string;
  kind: RecordedValueKind; // typed text, a dropdown choice, a clicked option in a list, or a typeahead pick
  value: string;
  label: string; // the field's label from the page
  defaultMode: RecordedValueMode; // typed text: changes; choices: fixed
  canChange: boolean; // false when the step can't take a different value at run time
  choices?: string[]; // a question's buttons (Yes / No): what else it could be
  // A date. formats: how the site wrote it ("DD/MM/YYYY"); two when the
  // recorded date doesn't settle whether the day or the month comes first,
  // and the review screen asks. examples: each format applied to 15 March 2001.
  date?: { formats: string[]; examples: string[] };
}

export interface RecordedValueChoice {
  stepKey: string;
  mode: RecordedValueMode;
  secret: boolean;
  dateOrder?: 'day' | 'month'; // which comes first in the site's dates, when the recording didn't show it
}

export interface SaveRecordingRequest {
  name: string;
  values: RecordedValueChoice[]; // rows left out keep their default, not secret
  // Steps marked "doesn't always appear". Left out: the pre-marked ones.
  optional?: string[];
  // Repeats (RepeatedSteps.id) to leave out. Left out: every one offered.
  dropRepeats?: string[];
}

// One captured step, as the review screen shows it.
export interface RecordedStepSummary {
  stepKey: string;
  position: number;
  action: WorkflowStepAction;
  description: string; // plain words, e.g. 'Typed "ABC Roofing" into Insured name'
  value?: string; // the recorded value; never set for passwords or saved usernames
  usesSavedLogin?: 'username' | 'password';
}

export interface RecordingResult {
  siteAgent: SiteAgent;
  workflow: Workflow;
  version: WorkflowVersion;
  steps: RecordedStepSummary[];
  savedLogin: boolean; // a password was typed and stored in the vault
  fieldCount: number; // inputs created from the values marked "Changes"
}

// ── Run form ──────────────────────────────────────────────────────────────
// What the run form shows: the inputs to fill and the steps in plain words,
// grouped into phases. Built from the saved steps (no model). Field keys and
// step keys are here only to connect things; the screen never shows them.

// The Workflows list: one row per workflow, each with one line of state and
// the one thing to do next.
//   paused  → a run is waiting for the person (a code, a check)  → Continue
//   running → a run is going                                      → Open
//   stopped → the last run couldn't find something on the page   → Fix
//   idle    → nothing going on                                    → Run
export type WorkflowRowState = 'paused' | 'running' | 'stopped' | 'idle';

export interface WorkflowRow {
  id: string;
  siteAgentId: string;
  name: string; // workflows/taskName.ts: a site prefix NodeBrain generated is left out
  // No icon of its own: a row shows its site's favicon (SiteSummary.favicon).
  state: WorkflowRowState;
  stateText: string; // "Running now, step 4 of 9"
  // The run Continue / Open / Fix goes to; on an idle row, a last run that
  // didn't finish, which the row opens to show why.
  runId?: string;
}

// A site in the picker. attention replaces the domain when something there
// needs the person ("Needs you: type the code from your email").
export interface SiteSummary {
  id: string;
  siteKey: string; // the domain shown under the name
  name: string;
  icon: string; // emoji, shown when there's no favicon
  favicon?: string; // URL of the site's own icon, stored locally
  startUrl: string;
  workflowCount: number;
  attention?: string;
  lastActivity?: string; // newest run or workflow change, ISO
}

export interface WorkflowsOverview {
  sites: SiteSummary[];
  workflows: WorkflowRow[];
}

export interface RunFormField {
  key: string;
  label: string;
  kind: WorkflowFieldKind;
  secret: boolean;
  required: boolean;
  // The previous run's value, else the value used while recording. Never
  // set for secret fields: those are never stored or sent back.
  previousValue?: string;
  choices?: string[]; // a question's buttons when recorded (Yes / No)
  // A date field: 15 March 2001 written the way the site writes dates.
  dateExample?: string;
  // File fields: the page's accept attribute (the picker's filter) and
  // whether it takes several files. Never set for other kinds.
  accept?: string;
  multiple?: boolean;
}

// A file field's value on POST /workflows/:id/runs. Never a path: a token
// from the app's file picker, or "the person attaches it in the browser".
export type RunFileChoice = { fileToken: string } | { attachMyself: true };
export type RunInputValue = string | RunFileChoice;

// A step sentence: plain text, with the run's value dropped in where a
// field's value lands.
export type PlanSegment = { text: string } | { field: string };

export interface PlanStep {
  stepKey: string;
  segments: PlanSegment[];
  pause?: 'handoff' | 'confirm'; // stops and waits for the person
  optional?: boolean; // skipped when it isn't on the page
}

export interface PlanPhase {
  title: string;
  note?: string; // e.g. "Skipped when you're already signed in"
  steps: PlanStep[];
}

export interface RunForm {
  // name: as stored. title: what a screen shows as the workflow's name
  // (workflows/taskName.ts: the site prefix NodeBrain itself put in front
  // of older names is left out; a name the person typed is shown as typed).
  workflow: { id: string; name: string; title: string; siteName: string; siteKey: string; stepCount: number };
  lastRun?: { startedAt: string; finishedAt?: string; status: WorkflowRunStatus };
  fields: RunFormField[];
  phases: PlanPhase[];
}

// ── Spreadsheet batches ───────────────────────────────────────────────────
// A workflow run once per row of a spreadsheet (backend/src/replay/
// batchRunner.ts). Where the sheet and the folder are stays in the backend:
// the page only ever sees their names.

// setup: choosing the sheet, folder and columns. pausing / stopping: asked
// for, and the current row is still finishing.
export type BatchStatus = 'setup' | 'running' | 'pausing' | 'paused' | 'stopping' | 'stopped' | 'finished';
export type BatchRowStatus = 'pending' | 'running' | 'done' | 'failed' | 'unsure' | 'skipped';
// More about how a row ended than its status says.
//   done: completed, completed_with_fixes, completed_with_skips, went_through
//     (it was unsure, and the person said it went through)
//   failed: data (the row's own values: the batch carries on), needs_attention
//     (held for a fix that didn't come: the batch paused), failed (anything
//     else), stopped (the person stopped that row's run)
//   skipped: by_person, changed (the sheet changed and the person left it out),
//     not_in_sheet (no longer in the sheet), not_picked (left unticked when it
//     started, or a row that couldn't run: its reason says why)
export type BatchRowOutcome =
  | 'completed' | 'completed_with_fixes' | 'completed_with_skips' | 'went_through'
  | 'data' | 'needs_attention' | 'failed' | 'stopped'
  | 'by_person' | 'changed' | 'not_in_sheet' | 'not_picked'
  // Its run stopped at or after a step that may have sent the form: unsure,
  // never run again by itself (batchRunner.ts, mayHaveSent.ts).
  | 'may_have_sent';

// Which sheet column each box takes its value from, by field key. A box not
// in the map stays empty (allowed only for boxes that aren't required).
export type BatchMapping = Record<string, string>;

export interface BatchColumn {
  name: string; // the header as the sheet has it ("Column C" for an empty one)
  secret: boolean; // mapped to a secret box: its values are never shown or written
}

// One cell as the run will use it. shown: exactly what will be typed (a date
// already written the site's way), or the file's name; dots for a secret.
export interface BatchPreviewCell {
  field: string;
  shown: string;
  problem?: string;
}

export interface BatchPreviewRow {
  rowNumber: number; // the sheet's own row number (2 is the first under the header)
  cells: BatchPreviewCell[];
  // Why this row can't run, found before anything runs (a date that can't be
  // read, a file missing or turned down, a required cell left empty), with
  // what to do about it. Such a row can't be picked.
  problem?: string;
}

// The files the sheet names, checked in the chosen folder (every file box has
// a column and the folder is chosen).
export interface BatchFileCheck {
  found: number;
  missing: number; // not in the folder
  refused: number; // there, but can't be attached (a shortcut, a folder…)
}

// A file cell that can't be attached, found before the first row runs.
export interface BatchFileProblem {
  rowNumber: number;
  field: string;
  name: string; // the cell's text
  problem: string;
}

export interface BatchRowView {
  id: string;
  rowNumber: number;
  label?: string; // the identifying column's value in this row
  status: BatchRowStatus;
  outcome?: BatchRowOutcome;
  reason?: string;
  runId?: string;
  startedAt?: string;
  finishedAt?: string;
  waitingForFix?: boolean; // running, and its run is held for the person to fix a step
  // unsure: how far its run got, whether there's a picture of it, and which
  // step the picture shows (it can be from a few steps before the stop).
  lastStep?: string;
  picture?: boolean;
  pictureNote?: string;
}

// The sheet changed since the batch started: rows whose values match none
// of the rows already there. Nothing runs until the person answers.
export interface BatchSheetChange {
  newRows: Array<{ rowNumber: number; label?: string }>;
  matched: number;
}

export interface BatchView {
  id: string;
  workflowId: string;
  status: BatchStatus;
  sheetName: string; // the file's name only
  sheetTab?: string; // the worksheet read, when the file has more than one
  sheetTabs?: string[]; // the visible worksheets, when there's more than one: the person can switch
  folderName?: string; // the folder's own name only
  needsFolder: boolean; // the workflow has file boxes
  columns: BatchColumn[];
  mapping: BatchMapping;
  idColumn?: string;
  rowCount: number;
  preview: BatchPreviewRow[];
  // While setting up: every row of the sheet, as it will be typed. The
  // person picks which of them run.
  sheetRows: BatchPreviewRow[];
  fileCheck?: BatchFileCheck;
  fileProblems: BatchFileProblem[];
  blockers: string[]; // what keeps it from starting, in plain words
  rows: BatchRowView[];
  counts: Record<BatchRowStatus, number>;
  pausedBecause?: string;
  resultsFile?: string; // its name
  resultsProblem?: string; // the results file couldn't be written just now
  sheetChange?: BatchSheetChange;
  // Other batches of this workflow with unsure rows still waiting for the
  // person's answer: starting a new sheet never puts those out of reach.
  waitingElsewhere?: Array<{ id: string; sheetName: string; unsure: number; startedAt?: string }>;
  sheetProblem?: string; // the sheet can't be read now (moved, deleted)
  startedAt?: string;
}
