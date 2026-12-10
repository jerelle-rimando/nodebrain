// Spreadsheet batches and workflow names, run against the compiled backend
// (backend/dist). Needs `npm run build --prefix backend` first (test:electron
// does it). Every sheet and file here is made up, in a temp folder.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

const ROOT = path.resolve(__dirname, '../../..');
const DIST = path.join(ROOT, 'backend/dist/backend/src');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const ExcelJS = require(path.join(ROOT, 'backend/node_modules/exceljs'));

type Sheet = { name: string; tab?: string; columns: string[]; rows: Array<{ rowNumber: number; cells: Record<string, string> }>; hash: string };
let sheet: { readSheet(file: string): Promise<Sheet>; SheetError: new (...a: unknown[]) => Error };
let review: {
  looksLikeExample(s: string): boolean;
  fieldLabel(fp: Record<string, unknown>): string | undefined;
  guessName(steps: unknown[], siteName: string, siteKey: string, fallback: string): string;
};
let results: {
  resultsCsv(header: string | undefined, lines: unknown[]): string;
  resultsFileName(sheetName: string, d: Date): string;
  writeResultsFile(file: string, sheetFile: string, text: string): { ok: boolean; locked?: boolean };
};

let tmp: string;

before(() => {
  assert.ok(fs.existsSync(path.join(DIST, 'batch/sheet.js')), 'backend/dist missing — run npm run build --prefix backend');
  tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'nb-batch-')));
  // database.ts reads the data folder when it's first loaded.
  process.env.NODEBRAIN_DATA_DIR = path.join(tmp, 'data');
  process.env.VAULT_SECRET = 'batch-test-secret-' + 'x'.repeat(40);
  sheet = require(path.join(DIST, 'batch/sheet.js'));
  review = require(path.join(DIST, 'recorder/reviewDraft.js'));
  results = require(path.join(DIST, 'batch/resultsFile.js'));
});

after(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

// ── Reading sheets ──────────────────────────────────────────────────────────

test('CSV cells stay exactly as written: zeros, dates, numbers', async () => {
  const file = path.join(tmp, 'clients.csv');
  fs.writeFileSync(file, '﻿Name,Policy,ZIP,Born,Amount\r\nAna Cruz,00123,02134,03/15/2001,1e3\r\n,,,,\r\nBo Li,"0042, A",90210,2001-03-15,0.10\r\n');
  const s = await sheet.readSheet(file);
  assert.deepEqual(s.columns, ['Name', 'Policy', 'ZIP', 'Born', 'Amount']);
  assert.equal(s.rows.length, 2, 'the empty row is left out');
  assert.equal(s.rows[0].rowNumber, 2);
  assert.equal(s.rows[1].rowNumber, 4, 'rows keep their own numbers');
  assert.deepEqual(s.rows[0].cells, { Name: 'Ana Cruz', Policy: '00123', ZIP: '02134', Born: '03/15/2001', Amount: '1e3' });
  assert.equal(s.rows[1].cells.Policy, '0042, A');
  assert.equal(s.rows[1].cells.Born, '2001-03-15');
  assert.equal(s.rows[1].cells.Amount, '0.10');
  assert.match(s.hash, /^[0-9a-f]{64}$/);
});

test('CSV saved with semicolons (Excel where the comma is the decimal mark)', async () => {
  const file = path.join(tmp, 'semi.csv');
  fs.writeFileSync(file, 'Name;ZIP\nAna;00501\n');
  const s = await sheet.readSheet(file);
  assert.deepEqual(s.columns, ['Name', 'ZIP']);
  assert.equal(s.rows[0].cells.ZIP, '00501');
});

test('.xlsx: dates as 2001-03-15, zero-padded numbers, formulas, rich text, duplicate headers', async () => {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Clients');
  wb.addWorksheet('Notes');
  ws.addRow(['Name', 'Born', 'ZIP', 'Total', 'Name', 'Done', 'Note']);
  ws.addRow(['Ana', new Date(Date.UTC(2001, 2, 15)), 2134, { formula: 'A1&"x"', result: 'Namex' }, 'second', true,
    { richText: [{ text: 'big ' }, { text: 'deal' }] }]);
  ws.getCell('C2').numFmt = '00000';
  ws.addRow([]);
  ws.addRow(['Bo', new Date(Date.UTC(1999, 11, 31, 14, 30)), 90210, 0.1 + 0.2, '', false, '']);
  const file = path.join(tmp, 'clients.xlsx');
  await wb.xlsx.writeFile(file);
  const s = await sheet.readSheet(file);
  assert.equal(s.tab, 'Clients');
  assert.deepEqual(s.columns, ['Name', 'Born', 'ZIP', 'Total', 'Name (2)', 'Done', 'Note']);
  assert.equal(s.rows.length, 2);
  assert.deepEqual(s.rows[0].cells, { Name: 'Ana', Born: '2001-03-15', ZIP: '02134', Total: 'Namex', 'Name (2)': 'second', Done: 'TRUE', Note: 'big deal' });
  assert.equal(s.rows[1].rowNumber, 4);
  assert.equal(s.rows[1].cells.Born, '1999-12-31 14:30');
  assert.equal(s.rows[1].cells.Total, '0.3');
});

test('.xls is turned down in plain words', async () => {
  const file = path.join(tmp, 'old.xls');
  fs.writeFileSync(file, 'not really excel');
  await assert.rejects(sheet.readSheet(file), (err: Error) => {
    assert.ok(err instanceof sheet.SheetError);
    assert.match(err.message, /older Excel file \(\.xls\).*Save As.*\.xlsx/);
    return true;
  });
});

test('a sheet with names but no rows, and one that is empty', async () => {
  const header = path.join(tmp, 'header.csv');
  fs.writeFileSync(header, 'Name,Email\n');
  const s = await sheet.readSheet(header);
  assert.equal(s.rows.length, 0);
  const empty = path.join(tmp, 'empty.csv');
  fs.writeFileSync(empty, '');
  await assert.rejects(sheet.readSheet(empty), /is empty/);
});

// ── Names ───────────────────────────────────────────────────────────────────

test('placeholders that are example values', () => {
  for (const s of ['name@example.com', '(555) 123-4567', '12345', '03/15/2001', '15 Mar 2001', 'DD/MM/YYYY', 'https://site.com', 'www.site.com', 'example.com']) {
    assert.ok(review.looksLikeExample(s), s);
  }
  for (const s of ['First Name', 'Email', 'Mobile Number', 'Current Address', 'Select State', 'Address line 2']) {
    assert.ok(!review.looksLikeExample(s), s);
  }
});

test("demoqa's Email box is named by its row, not its example placeholder", () => {
  // As recorded: no <label>, accessible name = placeholder, row label "Email".
  const email = { tag: 'input', inputType: 'text', name: 'name@example.com', placeholder: 'name@example.com', rowLabel: 'Email' };
  assert.equal(review.fieldLabel(email), 'Email');
  // A real label always wins, even an odd one; with no row label the example stays.
  assert.equal(review.fieldLabel({ ...email, label: 'Work email' }), 'Work email');
  assert.equal(review.fieldLabel({ tag: 'input', name: 'name@example.com', placeholder: 'name@example.com' }), 'name@example.com');
  // Not an example: the placeholder is the name, as before.
  assert.equal(review.fieldLabel({ tag: 'input', name: 'Mobile Number', placeholder: 'Mobile Number', rowLabel: 'Mobile(10 Digits)' }), 'Mobile Number');
});

test('new recordings are named after the task only', () => {
  const click = (name: string) => ({ stepKey: 's', action: 'click', pageAlias: 'page', fingerprint: { role: 'button', name } });
  const fill = { stepKey: 'f', action: 'fill', pageAlias: 'page', fingerprint: { role: 'textbox' }, value: 'x' };
  assert.equal(review.guessName([fill, click('Next'), click('Get a quote')], 'Demoqa', 'demoqa.com', 'Recorded'), 'Get a quote');
  assert.equal(review.guessName([fill, click('Submit')], 'Demoqa', 'demoqa.com', 'Recorded'), 'Fill in form');
  assert.equal(review.guessName([click('Next')], 'Demoqa', 'demoqa.com', 'Recorded'), 'Recorded');
});

// ── Results file ────────────────────────────────────────────────────────────

test('results file: name, columns, formula-looking cells made plain', () => {
  assert.equal(results.resultsFileName('clients.xlsx', new Date(2026, 11, 10, 9)), 'clients – NodeBrain results 2026-12-10.csv');
  const csv = results.resultsCsv('Name', [
    { rowNumber: 2, label: 'Ana', result: 'Done', time: '2026-12-10T09:05:00.000Z' },
    { rowNumber: 3, label: '=HYPERLINK("x")', result: 'Failed', reason: 'Said "no", twice' },
    { rowNumber: 4, label: '-12.5', result: 'Done' },
  ]);
  const lines = csv.replace(/^﻿/, '').trim().split('\r\n');
  assert.equal(lines[0], 'Row,Name,Result,Reason,Time');
  assert.match(lines[1], /^2,Ana,Done,,\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
  assert.equal(lines[2], `3,"'=HYPERLINK(""x"")",Failed,"Said ""no"", twice",`);
  assert.equal(lines[3], '4,-12.5,Done,,');
});

test('results file is written whole, never over the sheet', () => {
  const sheetFile = path.join(tmp, 'clients.xlsx');
  const out = path.join(tmp, 'out.csv');
  assert.deepEqual(results.writeResultsFile(out, sheetFile, 'a\r\n'), { ok: true });
  assert.equal(fs.readFileSync(out, 'utf8'), 'a\r\n');
  assert.deepEqual(results.writeResultsFile(out, sheetFile, 'b\r\n'), { ok: true });
  assert.equal(fs.readFileSync(out, 'utf8'), 'b\r\n');
  const before = fs.readFileSync(sheetFile);
  assert.equal(results.writeResultsFile(sheetFile, sheetFile, 'x').ok, false);
  assert.deepEqual(fs.readFileSync(sheetFile), before);
  assert.deepEqual(fs.readdirSync(tmp).filter((n) => n.endsWith('.tmp')), [], 'no temporary file left');
});

// ── Mapping, hashing, and NodeBrain closing mid-row ─────────────────────────

test('columns are matched to boxes by name; secret values never in a row hash', async () => {
  const db = require(path.join(DIST, 'db/database.js'));
  await db.initDb();
  const runner = require(path.join(DIST, 'replay/batchRunner.js'));
  const f = (key: string, label: string, extra: Record<string, unknown> = {}) => ({ id: key, workflowId: 'w', key, label, kind: 'text', secret: false, required: true, position: 0, createdAt: '', ...extra });
  const fields = [
    f('first_name', 'First Name'), f('email', 'Email'), f('state', 'State and City · Select State'),
    f('city', 'Select City'), f('password', 'Password', { secret: true }), f('picture', 'Picture', { kind: 'file' }),
  ];
  const map = runner.autoMap(fields, ['first name', 'E-mail', 'State', 'City', 'Password', 'Photo file', 'Notes']);
  assert.deepEqual(map, { first_name: 'first name', email: 'E-mail', state: 'State', city: 'City', password: 'Password' });
  const row = { rowNumber: 2, cells: { 'first name': 'Ana', 'E-mail': 'a@x.com', State: 'NCR', City: 'Delhi', Password: 'hunter2' } };
  const other = { rowNumber: 9, cells: { ...row.cells, Password: 'different' } };
  assert.equal(runner.rowHash(fields, map, row), runner.rowHash(fields, map, other), 'the secret column is left out');
  assert.notEqual(runner.rowHash(fields, map, row), runner.rowHash(fields, map, { ...row, cells: { ...row.cells, City: 'Agra' } }));
  assert.deepEqual([...runner.secretColumns(fields, map)], ['Password']);
});

test('which steps may have sent the form', () => {
  const { mayHaveSent } = require(path.join(DIST, 'replay/mayHaveSent.js'));
  const step = (action: string, fingerprint: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
    ({ stepKey: 's', action, fingerprint, args: {}, signals: [], ...extra });
  // Sends, or may have.
  assert.ok(mayHaveSent(step('click', { role: 'button', tag: 'button', name: 'Submit' })));
  assert.ok(mayHaveSent(step('click', { tag: 'input', inputType: 'submit', name: 'Go' })));
  assert.ok(mayHaveSent(step('press', {}, { args: { key: 'Enter' } })));
  assert.ok(mayHaveSent(step('click', { role: 'button', name: 'Next' })), 'a wizard may save each page');
  assert.ok(mayHaveSent(step('click', { role: 'link', name: 'Get a quote' })));
  assert.ok(mayHaveSent(step('click', { tag: 'div', name: 'Done' }, { signals: [{ name: 'navigation' }] })), 'it took the browser elsewhere');
  // Never.
  assert.ok(!mayHaveSent(step('click', { role: 'button', tag: 'button', name: 'Close' })));
  assert.ok(!mayHaveSent(step('click', { role: 'button', name: 'Cancel' })));
  assert.ok(!mayHaveSent(step('fill', { role: 'textbox', name: 'Email' })));
  assert.ok(!mayHaveSent(step('click', { role: 'textbox', tag: 'input', name: 'First Name' })));
  assert.ok(!mayHaveSent(step('click', { role: 'option', tag: 'div', name: 'NCR' })));
  assert.ok(!mayHaveSent(step('check', { role: 'radio', name: 'Male' })));
  assert.ok(!mayHaveSent(step('press', {}, { args: { key: 'Tab' } })));
});

test('a row stopped at or after Submit may have reached the site; before it, nothing was sent', () => {
  const wr = require(path.join(DIST, 'db/workflowRepository.js'));
  const { sentBeforeStop } = require(path.join(DIST, 'replay/mayHaveSent.js'));
  const site = wr.createSiteAgent({ siteKey: 'form.test', name: 'Form', startUrl: 'https://form.test/' });
  const wf = wr.createWorkflow({ siteAgentId: site.id, name: 'Register' });
  const lit = { valueSource: 'literal', valueTarget: 'text', literalValue: 'x' };
  wr.createVersion(wf.id, { reason: 'recorded' }, [
    { stepKey: 's1', position: 0, action: 'navigate', args: { url: 'https://form.test/' } },
    { stepKey: 's2', position: 1, action: 'fill', ...lit, fingerprint: { role: 'textbox', name: 'Name' } },
    { stepKey: 's3', position: 2, action: 'click', fingerprint: { role: 'button', tag: 'button', name: 'Submit' } },
    { stepKey: 's4', position: 3, action: 'click', fingerprint: { role: 'button', tag: 'button', name: 'Close' } },
  ]);
  const ran = (records: Array<[string, number, string]>, failedStepKey?: string) => {
    const run = wr.createRun(wf.id, 'batch', {});
    for (const [stepKey, position, status] of records) wr.addRunStep(run.id, { stepKey, position, status });
    wr.updateRunStatus(run.id, 'failed', { error: 'x', failedStepKey });
    return wr.getRunById(run.id);
  };
  // Stopped while typing: nothing sent.
  assert.equal(sentBeforeStop(ran([['s1', 0, 'ok'], ['s2', 1, 'failed']], 's2')).sent, false);
  // Never got going.
  assert.equal(sentBeforeStop(ran([])).sent, false);
  // At Submit itself: the click may have gone through.
  const atSubmit = sentBeforeStop(ran([['s1', 0, 'ok'], ['s2', 1, 'ok'], ['s3', 2, 'failed']], 's3'));
  assert.equal(atSubmit.sent, true);
  assert.equal(atSubmit.step.stepKey, 's3');
  // Closing the summary after Submit: the demoqa case.
  const afterSubmit = sentBeforeStop(ran([['s1', 0, 'ok'], ['s2', 1, 'ok'], ['s3', 2, 'ok'], ['s4', 3, 'failed']], 's4'));
  assert.equal(afterSubmit.sent, true);
  assert.equal(afterSubmit.step.stepKey, 's3');
  // A step NodeBrain can't place: can't tell how far it got → may have sent.
  const unknown = sentBeforeStop(ran([['s1', 0, 'ok'], ['gone', 1, 'failed']], 'gone'));
  assert.equal(unknown.sent, true);
  assert.equal(unknown.step, undefined);
});

test('a row cut off by NodeBrain closing comes back unsure, not retried; its run is not called plainly interrupted', async () => {
  const db = require(path.join(DIST, 'db/database.js'));
  const repo = require(path.join(DIST, 'db/batchRepository.js'));
  const wr = require(path.join(DIST, 'db/workflowRepository.js'));
  // A fake workflow with one version, to hang a batch-triggered run on.
  const site = wr.createSiteAgent({ siteKey: 'example.test', name: 'Example', startUrl: 'https://example.test/' });
  const wf = wr.createWorkflow({ siteAgentId: site.id, name: 'Example — Fill in form' });
  wr.createVersion(wf.id, { reason: 'recorded' }, [{ stepKey: 's1', position: 0, action: 'navigate', args: { url: 'https://example.test/' } }]);
  const run = wr.createRun(wf.id, 'batch', {});
  wr.updateRunStatus(run.id, 'running');
  const manual = wr.createRun(wf.id, 'manual', {});
  wr.updateRunStatus(manual.id, 'running');
  const b = repo.createBatch({ workflowId: wf.id, sheetFile: path.join(tmp, 'clients.csv'), sheetName: 'clients.csv', sheetHash: 'h' });
  repo.replaceBatchRows(b.id, [
    { rowNumber: 2, rowHash: 'a', status: 'done', outcome: 'completed' },
    { rowNumber: 3, rowHash: 'b', status: 'running', runId: run.id },
    { rowNumber: 4, rowHash: 'c', status: 'pending' },
  ]);
  repo.updateBatch(b.id, { status: 'running' });

  assert.equal(repo.reconcileBatchRows(), 1);
  assert.equal(wr.reconcileOrphanedRuns(), 2);
  const rows = repo.getBatchRows(b.id);
  assert.deepEqual(rows.map((r: { status: string }) => r.status), ['done', 'unsure', 'pending']);
  assert.match(rows[1].reason, /closed while this row was running/);
  assert.equal(repo.getBatch(b.id).status, 'paused');
  assert.match(wr.getRunById(run.id).error, /isn't known whether the site got it/);
  assert.match(wr.getRunById(manual.id).error, /^Interrupted/);
  // A second start changes nothing.
  assert.equal(repo.reconcileBatchRows(), 0);
  assert.equal(repo.getBatchRows(b.id)[1].status, 'unsure');

  // Old names: the site prefix NodeBrain made is left out on screen; a typed one isn't.
  const { workflowTitle } = require(path.join(DIST, 'workflows/taskName.js'));
  wr.createVersion(wf.id, { reason: 'edit' }, [{ stepKey: 's1', position: 0, action: 'fill', valueSource: 'literal', valueTarget: 'text', literalValue: 'x', fingerprint: { role: 'textbox' } }]);
  // The action comes from version 1 (a navigate only): nothing generated matches.
  assert.equal(workflowTitle(wf, site), 'Example — Fill in form');
  const wf2 = wr.createWorkflow({ siteAgentId: site.id, name: 'Example — Fill in form' });
  wr.createVersion(wf2.id, { reason: 'recorded' }, [{ stepKey: 's1', position: 0, action: 'fill', valueSource: 'literal', valueTarget: 'text', literalValue: 'x', fingerprint: { role: 'textbox' } }]);
  assert.equal(workflowTitle(wf2, site), 'Fill in form');
  assert.equal(workflowTitle({ ...wf2, name: 'Example - Fill in form' }, site), 'Example - Fill in form', 'a hyphen typed by hand stays');
  assert.equal(workflowTitle({ ...wf2, name: 'Example — Fill in the form' }, site), 'Example — Fill in the form', 'an edited task stays');
  assert.equal(workflowTitle({ ...wf2, name: 'Renewals' }, site), 'Renewals');
  db.closeDb();
});
