// The file picker's type filter for a page's file box, from the box's own
// accept attribute (recorded with the step). Windows' dialog filters by
// extension only, so MIME types are turned into extensions from a small
// table of what portals usually take. Anything not in the table, or no
// accept at all, means all files: the filter only helps the person find the
// right file; the site still decides what it takes.

export interface PickerFilter { name: string; extensions: string[] }

const BY_MIME: Record<string, { name: string; extensions: string[] }> = {
  'application/pdf': { name: 'PDF', extensions: ['pdf'] },
  'image/jpeg': { name: 'JPEG image', extensions: ['jpg', 'jpeg'] },
  'image/png': { name: 'PNG image', extensions: ['png'] },
  'image/gif': { name: 'GIF image', extensions: ['gif'] },
  'image/webp': { name: 'WebP image', extensions: ['webp'] },
  'image/tiff': { name: 'TIFF image', extensions: ['tif', 'tiff'] },
  'image/heic': { name: 'HEIC image', extensions: ['heic'] },
  'image/bmp': { name: 'BMP image', extensions: ['bmp'] },
  'text/csv': { name: 'CSV', extensions: ['csv'] },
  'application/vnd.ms-excel': { name: 'Excel', extensions: ['xls', 'csv'] },
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': { name: 'Excel', extensions: ['xlsx'] },
  'application/msword': { name: 'Word', extensions: ['doc'] },
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': { name: 'Word', extensions: ['docx'] },
  'text/plain': { name: 'Text', extensions: ['txt'] },
};
const IMAGES = ['jpg', 'jpeg', 'png', 'gif', 'webp', 'tif', 'tiff', 'heic', 'bmp'];
const EXT_NAMES: Record<string, string> = {
  pdf: 'PDF', jpg: 'JPEG image', jpeg: 'JPEG image', png: 'PNG image', gif: 'GIF image', webp: 'WebP image',
  tif: 'TIFF image', tiff: 'TIFF image', heic: 'HEIC image', bmp: 'BMP image', csv: 'CSV', xls: 'Excel', xlsx: 'Excel',
  doc: 'Word', docx: 'Word', txt: 'Text',
};

export const ALL_FILES: PickerFilter = { name: 'All files', extensions: ['*'] };

// "application/pdf,.png" → [{ name: 'PDF or PNG image', extensions: ['pdf', 'png'] }].
// One combined filter, so every type the page takes shows at once. An
// accept with anything unknown in it gives all files instead: a filter
// that hides a file the page would take is worse than none.
export function filtersForAccept(accept: unknown): PickerFilter[] {
  if (typeof accept !== 'string' || !accept.trim()) return [ALL_FILES];
  const extensions: string[] = [];
  const names: string[] = [];
  const add = (exts: string[], name: string) => {
    for (const e of exts) if (!extensions.includes(e)) extensions.push(e);
    if (!names.includes(name)) names.push(name);
  };
  for (const raw of accept.split(',')) {
    const part = raw.trim().toLowerCase();
    if (!part) continue;
    if (/^\.[a-z0-9]{1,10}$/.test(part)) {
      const ext = part.slice(1);
      add([ext], EXT_NAMES[ext] ?? `.${ext}`);
    } else if (part === 'image/*') {
      add(IMAGES, 'Image');
    } else if (BY_MIME[part]) {
      add(BY_MIME[part].extensions, BY_MIME[part].name);
    } else {
      return [ALL_FILES];
    }
  }
  if (!extensions.length) return [ALL_FILES];
  const name = names.length > 3 ? 'Files this site takes' : names.join(' or ');
  return [{ name, extensions }];
}
