// The rules for which files a run may attach (backend/src/replay/uploadFiles.ts),
// run against the compiled backend. Needs `npm run build --prefix backend`
// first (test:electron does it). Files are made-up, in a temp folder.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { filtersForAccept, ALL_FILES } from '../uploadFilters';

const ROOT = path.resolve(__dirname, '../../..');
const MODULE = path.join(ROOT, 'backend/dist/backend/src/replay/uploadFiles.js');

type FileCheck = { ok: true; path: string; name: string; folder: string } | { ok: false; reason: string };
let uf: {
  checkFileName(raw: string): string | undefined;
  resolveInFolder(folder: string, cell: string): FileCheck;
  checkPickedFile(picked: string): FileCheck;
};

let tmp: string;
let batch: string; // the folder "picked for the batch"
let outside: string; // a sibling folder the sheet must not reach

before(() => {
  assert.ok(fs.existsSync(MODULE), `${MODULE} missing — run npm run build --prefix backend`);
  uf = require(MODULE);
  tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'nb-upload-')));
  batch = path.join(tmp, 'Invoices');
  outside = path.join(tmp, 'Private');
  fs.mkdirSync(batch);
  fs.mkdirSync(outside);
  fs.mkdirSync(path.join(batch, 'Sub'));
  fs.writeFileSync(path.join(batch, 'INV-0001.pdf'), '%PDF-1.4 fake test invoice\n');
  fs.writeFileSync(path.join(batch, 'INV..2026.pdf'), '%PDF-1.4 fake\n');
  fs.writeFileSync(path.join(batch, 'Sub', 'INV-0002.pdf'), '%PDF-1.4 fake\n');
  fs.writeFileSync(path.join(batch, 'shortcut.lnk'), 'not really a shortcut');
  fs.writeFileSync(path.join(outside, 'secret.txt'), 'fake private data');
  fs.mkdirSync(path.join(batch, 'folder.pdf'));
  // A junction inside the batch folder pointing outside it (no admin needed).
  fs.symlinkSync(outside, path.join(batch, 'Escape'), 'junction');
});
after(() => { fs.rmSync(tmp, { recursive: true, force: true }); });

test('a bare file name in the batch folder resolves to it', () => {
  const r = uf.resolveInFolder(batch, 'INV-0001.pdf');
  assert.equal(r.ok, true);
  if (r.ok) {
    assert.equal(r.name, 'INV-0001.pdf');
    assert.equal(path.dirname(r.path).toLowerCase(), batch.toLowerCase());
  }
});

test('a leading or trailing space, or a trailing dot, is refused (Windows would silently change the name)', () => {
  assert.equal(uf.checkFileName('INV-0001.pdf '), 'not-a-name');
  assert.equal(uf.checkFileName('INV-0001.pdf.'), 'not-a-name');
  assert.equal(uf.checkFileName(' INV-0001.pdf'), 'not-a-name');
});

test('the folder is compared without case', () => {
  const r = uf.resolveInFolder(batch.toUpperCase(), 'inv-0001.PDF');
  assert.equal(r.ok, true);
});

test('paths, "..", drives, shares and colons are refused', () => {
  for (const cell of [
    '../Private/secret.txt', '..\\Private\\secret.txt', '..', '.', 'Sub/INV-0002.pdf', 'Sub\\INV-0002.pdf',
    'C:\\Windows\\win.ini', 'C:win.ini', '\\\\server\\share\\x.pdf', '//server/share/x.pdf', '/etc/passwd',
    'INV-0001.pdf:hidden', 'INV..2026.pdf', 'a?.pdf', 'a*.pdf', 'a<b>.pdf', 'a|b.pdf', 'a"b.pdf', 'tab\there.pdf', '',
  ]) {
    const r = uf.resolveInFolder(batch, cell);
    assert.equal(r.ok, false, `should refuse ${JSON.stringify(cell)}`);
    if (!r.ok) assert.equal(r.reason, 'not-a-name', `reason for ${JSON.stringify(cell)}`);
  }
});

test('Windows device names are refused', () => {
  for (const cell of ['CON', 'nul.pdf', 'COM1.pdf', 'lpt9', 'Aux.txt', 'PRN.pdf', 'CONIN$']) {
    assert.equal(uf.checkFileName(cell), 'not-a-name', cell);
  }
  assert.equal(uf.checkFileName('CONTRACT.pdf'), undefined);
});

test('shortcuts are refused', () => {
  const r = uf.resolveInFolder(batch, 'shortcut.lnk');
  assert.deepEqual(r, { ok: false, reason: 'shortcut' });
  assert.equal(uf.checkFileName('site.URL'), 'shortcut');
});

test('a file reached through a junction that leads outside the folder is refused', () => {
  // The junction itself is a link, so it is refused as not an ordinary file
  // even before its target is considered.
  const r = uf.resolveInFolder(batch, 'Escape');
  assert.equal(r.ok, false);
});

test('a folder named like a file is refused', () => {
  assert.deepEqual(uf.resolveInFolder(batch, 'folder.pdf'), { ok: false, reason: 'not-a-file' });
});

test('a file that is not there is reported missing', () => {
  assert.deepEqual(uf.resolveInFolder(batch, 'INV-9999.pdf'), { ok: false, reason: 'missing' });
});

test('a folder that is not there, or not absolute, finds nothing', () => {
  assert.deepEqual(uf.resolveInFolder(path.join(tmp, 'Nope'), 'INV-0001.pdf'), { ok: false, reason: 'missing' });
  assert.equal(uf.resolveInFolder('Invoices', 'INV-0001.pdf').ok, false);
});

test('a batch folder that is itself a junction is followed, and files stay inside its target', () => {
  const link = path.join(tmp, 'InvoicesLink');
  fs.symlinkSync(batch, link, 'junction');
  const r = uf.resolveInFolder(link, 'INV-0001.pdf');
  assert.equal(r.ok, true);
  if (r.ok) assert.equal(path.dirname(r.path).toLowerCase(), batch.toLowerCase());
});

test('a file symlink inside the folder is refused, wherever it points', (t) => {
  const link = path.join(batch, 'linked.txt');
  try {
    fs.symlinkSync(path.join(outside, 'secret.txt'), link, 'file');
  } catch {
    t.skip('file symlinks need Developer Mode or admin on Windows');
    return;
  }
  assert.deepEqual(uf.resolveInFolder(batch, 'linked.txt'), { ok: false, reason: 'not-a-file' });
});

test('a picked file: an ordinary file anywhere is fine, even with ".." inside its name', () => {
  const r = uf.checkPickedFile(path.join(outside, 'secret.txt'));
  assert.equal(r.ok, true);
  assert.equal(uf.checkPickedFile(path.join(batch, 'INV..2026.pdf')).ok, true);
});

test('a picked file: missing, relative, a folder, a shortcut or a share is refused', () => {
  assert.deepEqual(uf.checkPickedFile(path.join(batch, 'gone.pdf')), { ok: false, reason: 'missing' });
  assert.equal(uf.checkPickedFile('INV-0001.pdf').ok, false);
  assert.deepEqual(uf.checkPickedFile(path.join(batch, 'Sub')), { ok: false, reason: 'not-a-file' });
  assert.deepEqual(uf.checkPickedFile(path.join(batch, 'shortcut.lnk')), { ok: false, reason: 'shortcut' });
  assert.equal(uf.checkPickedFile('\\\\server\\share\\x.pdf').ok, false);
});

test('picker filters: known types become extensions, anything else means all files', () => {
  assert.deepEqual(filtersForAccept('.pdf,application/pdf'), [{ name: 'PDF', extensions: ['pdf'] }]);
  assert.deepEqual(filtersForAccept('image/*'), [{ name: 'Image', extensions: ['jpg', 'jpeg', 'png', 'gif', 'webp', 'tif', 'tiff', 'heic', 'bmp'] }]);
  assert.deepEqual(filtersForAccept('.csv, .XLSX'), [{ name: 'CSV or Excel', extensions: ['csv', 'xlsx'] }]);
  assert.deepEqual(
    filtersForAccept('application/vnd.openxmlformats-officedocument.wordprocessingml.document'),
    [{ name: 'Word', extensions: ['docx'] }],
  );
  assert.deepEqual(filtersForAccept(undefined), [ALL_FILES]);
  assert.deepEqual(filtersForAccept(''), [ALL_FILES]);
  assert.deepEqual(filtersForAccept('application/x-made-up'), [ALL_FILES]);
  assert.deepEqual(filtersForAccept('.pdf,video/*'), [ALL_FILES]);
});
