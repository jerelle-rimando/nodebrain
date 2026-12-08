import fs from 'fs';
import path from 'path';

// Which files a run may attach to a page, and nothing else.
//
// A run attaches only files the person chose:
//   - a single run: the file they picked in NodeBrain's own file picker
//     (checkPickedFile). Never a path typed into a box or sent in a request.
//   - a batch (later): a file named in a spreadsheet cell, found only inside
//     the folder the person picked for that batch (resolveInFolder). A sheet
//     can come from anyone, so a cell is a bare file name and nothing more:
//     no folders, no "..", no drive letters, no network paths.
//
// Everything is checked again just before the file is attached (a file can
// be moved or deleted between picking and running). Only file names are
// ever logged or stored; the contents are never read here.

export type FileCheck =
  | { ok: true; path: string; name: string; folder: string }
  | { ok: false; reason: FileProblem };

// Why a file can't be used. The caller turns these into words.
export type FileProblem =
  | 'not-a-name' // a cell held a path, "..", a drive, a share or odd characters
  | 'shortcut' // a .lnk or .url: a pointer to some other file
  | 'missing' // not there (moved, deleted, renamed)
  | 'not-a-file' // a folder, a link or a device
  | 'outside-folder'; // resolves to somewhere outside the batch folder

// Windows device names: "CON", "nul.txt", "COM1.pdf" all mean the device.
const RESERVED = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³]|conin\$|conout\$)(\..*)?$/i;
const SHORTCUT = /\.(lnk|url)$/i;
// Characters Windows doesn't allow in a name, control characters, and the
// separators of both path styles. ":" also covers drive letters ("C:x.pdf")
// and alternate data streams ("invoice.pdf:hidden").
const BAD_CHARS = /[<>:"/\\|?*\u0000-\u001f]/;

// A bare file name, as a spreadsheet cell would give it: "INV-0001.pdf".
// Returns the problem, or undefined when it's fine.
export function checkFileName(raw: string): FileProblem | undefined {
  const name = raw.trim();
  if (!name || name === '.' || name === '..' || name.includes('..')) return 'not-a-name';
  if (BAD_CHARS.test(name)) return 'not-a-name';
  // Windows drops trailing dots and spaces, so "a.pdf." is a different
  // spelling of "a.pdf": refused rather than guessed.
  if (/[. ]$/.test(raw) || /^ /.test(raw)) return 'not-a-name';
  if (RESERVED.test(name)) return 'not-a-name';
  if (SHORTCUT.test(name)) return 'shortcut';
  if (name.length > 255) return 'not-a-name';
  return undefined;
}

function sameDir(a: string, b: string): boolean {
  // Windows paths don't care about case; elsewhere they do.
  return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
}

// A regular file at this real path (links already resolved by realpath).
function regularFile(real: string): boolean {
  try {
    const st = fs.lstatSync(real);
    return st.isFile();
  } catch {
    return false;
  }
}

// A file named in a batch's sheet, inside the folder the person picked for
// the batch. The name must be bare (checkFileName); the file must really be
// in that folder once every link and junction is followed, not just look
// like it; and it must be an ordinary file.
export function resolveInFolder(folder: string, cell: string): FileCheck {
  const problem = checkFileName(cell);
  if (problem) return { ok: false, reason: problem };
  if (!path.isAbsolute(folder)) return { ok: false, reason: 'outside-folder' };
  let realFolder: string;
  try {
    realFolder = fs.realpathSync.native(folder);
  } catch {
    return { ok: false, reason: 'missing' };
  }
  const name = cell.trim();
  const joined = path.join(realFolder, name);
  // A link inside the folder is refused even when it points back inside:
  // only plain files the person put there.
  try {
    if (fs.lstatSync(joined).isSymbolicLink()) return { ok: false, reason: 'not-a-file' };
  } catch {
    return { ok: false, reason: 'missing' };
  }
  let real: string;
  try {
    real = fs.realpathSync.native(joined);
  } catch {
    return { ok: false, reason: 'missing' };
  }
  if (!sameDir(path.dirname(real), realFolder)) return { ok: false, reason: 'outside-folder' };
  if (!regularFile(real)) return { ok: false, reason: 'not-a-file' };
  return { ok: true, path: real, name: path.basename(real), folder: realFolder };
}

// A file the person picked in NodeBrain's file picker (Electron main hands
// the path over its private channel, never through the page). Checked when
// it's picked and again when the run attaches it.
export function checkPickedFile(picked: string): FileCheck {
  if (typeof picked !== 'string' || !path.isAbsolute(picked) || picked.startsWith('\\\\')) {
    // A network share would send the file over the network first; the
    // picker can still offer one, so it's refused here.
    return { ok: false, reason: 'not-a-name' };
  }
  let real: string;
  try {
    real = fs.realpathSync.native(picked);
  } catch {
    return { ok: false, reason: 'missing' };
  }
  // A mapped drive can resolve to its network share.
  if (real.startsWith('\\\\')) return { ok: false, reason: 'not-a-name' };
  const name = path.basename(real);
  // The person chose this file in the picker, so its name only has to be a
  // file's own: not a shortcut, not a device. "a..b.pdf" is fine here; a
  // name with no separators can't point anywhere else.
  if (SHORTCUT.test(name)) return { ok: false, reason: 'shortcut' };
  if (RESERVED.test(name)) return { ok: false, reason: 'not-a-file' };
  if (!regularFile(real)) return { ok: false, reason: 'not-a-file' };
  return { ok: true, path: real, name, folder: path.dirname(real) };
}

// In plain words, for the person. `label` is the field's name on the form.
export function describeFileProblem(problem: FileProblem, name: string | undefined, label: string): string {
  const file = name ? `"${name}"` : 'The file';
  switch (problem) {
    case 'missing':
      return `${file} for "${label}" isn't there anymore. It may have been moved, renamed or deleted. Choose it again, then start the run.`;
    case 'shortcut':
      return `${file} for "${label}" is a shortcut, not the file itself. Choose the file it points to.`;
    case 'not-a-file':
      return `${file} for "${label}" isn't an ordinary file NodeBrain can attach. Choose the file itself.`;
    case 'outside-folder':
      return `${file} for "${label}" isn't in the folder you chose. Only files from that folder can be attached.`;
    case 'not-a-name':
    default:
      return `${file} for "${label}" can't be attached from where it is. Copy it to a folder on this computer and choose it from there.`;
  }
}
