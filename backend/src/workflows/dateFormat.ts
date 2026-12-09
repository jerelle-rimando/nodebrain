// Dates a site's box shows, and how to write any date the same way.
//
// A date box that takes typing is recorded as one step whose value comes
// from the run form (or a spreadsheet's date column). The run's date can be
// written however the person likes ("2001-03-15", "15 March 2001"); it is
// typed into the box in the format the box showed when recorded.
//
// A format is a pattern string made of these tokens, everything else kept
// as written:
//   YYYY 2001 · YY 01 · MMMM March · MMM Mar · MM 03 · M 3 · DD 05 · D 5
// "DD MMM YYYY" → "15 Mar 2001"; "MM/DD/YYYY" → "03/15/2001".
//
// Nothing is guessed. A shown date whose numbers don't settle whether the
// site writes the day or the month first ("03/12/2001") gives two formats,
// and the review screen asks which one the site uses.

export interface CalendarDate { y: number; m: number; d: number } // m: 1–12

const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
const SHORT = MONTHS.map((m) => m.slice(0, 3));

function monthOf(word: string): { m: number; full: boolean } | undefined {
  const w = word.toLowerCase().replace(/\.$/, '');
  const full = MONTHS.indexOf(w);
  if (full >= 0) return { m: full + 1, full: w.length > 3 }; // "May" reads as the short form
  const short = SHORT.indexOf(w);
  if (short >= 0) return { m: short + 1, full: false };
  if (w === 'sept') return { m: 9, full: false };
  return undefined;
}

function realDay(y: number, m: number, d: number): boolean {
  if (m < 1 || m > 12 || d < 1 || d > 31) return false;
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
}

type Part = { kind: 'num'; text: string } | { kind: 'word'; text: string } | { kind: 'sep'; text: string };

function split(s: string): Part[] {
  const parts: Part[] = [];
  for (const m of s.matchAll(/(\d+)|([A-Za-z]+\.?)|([^\dA-Za-z]+)/g)) {
    if (m[1]) parts.push({ kind: 'num', text: m[1] });
    else if (m[2]) parts.push({ kind: 'word', text: m[2] });
    else parts.push({ kind: 'sep', text: m[3] });
  }
  return parts;
}

const dayToken = (t: string) => (t.length === 2 ? 'DD' : 'D');
const monthToken = (t: string) => (t.length === 2 ? 'MM' : 'M');

// The format(s) a box's text is written in, or null when it isn't a whole
// date. One format: settled. Two: day-first and month-first both fit (the
// day-first one first); the person must say which the site uses.
export function formatsOf(shown: string): string[] | null {
  const text = shown.trim();
  if (!text || text.length > 40) return null;
  const parts = split(text);
  const nums = parts.filter((p) => p.kind === 'num');
  const words = parts.filter((p) => p.kind === 'word');
  if (nums.length < 2 || nums.length > 3 || words.length > 1) return null;
  if (parts.some((p) => p.kind === 'sep' && !/^[\s/.,-]+$/.test(p.text))) return null;
  const build = (tokens: Map<Part, string>) => parts.map((p) => tokens.get(p) ?? p.text).join('');

  if (words.length === 1) {
    if (nums.length !== 2) return null;
    const month = monthOf(words[0].text);
    if (!month) return null;
    const [a, b] = nums;
    // The year: the four-digit one, else the last number.
    const yearPart = a.text.length === 4 ? a : b.text.length === 4 ? b : b.text.length === 2 ? b : undefined;
    if (!yearPart) return null;
    const dayPart = yearPart === a ? b : a;
    if (dayPart.text.length > 2) return null;
    const y = yearPart.text.length === 4 ? Number(yearPart.text) : 2000 + Number(yearPart.text);
    if (!realDay(y, month.m, Number(dayPart.text))) return null;
    return [build(new Map<Part, string>([
      [yearPart, yearPart.text.length === 4 ? 'YYYY' : 'YY'],
      [dayPart, dayToken(dayPart.text)],
      [words[0], month.full ? 'MMMM' : 'MMM'],
    ]))];
  }

  if (nums.length !== 3) return null;
  const [a, b, c] = nums;
  if (parts.filter((p) => p.kind === 'sep').length !== 2) return null; // "15032001" or "15/03 2001 extra"
  if (a.text.length === 4) {
    // Year first: always year, month, day.
    if (b.text.length > 2 || c.text.length > 2 || !realDay(Number(a.text), Number(b.text), Number(c.text))) return null;
    return [build(new Map<Part, string>([[a, 'YYYY'], [b, monthToken(b.text)], [c, dayToken(c.text)]]))];
  }
  if ((c.text.length !== 4 && c.text.length !== 2) || a.text.length > 2 || b.text.length > 2) return null;
  const y = c.text.length === 4 ? Number(c.text) : 2000 + Number(c.text);
  const yearTok = c.text.length === 4 ? 'YYYY' : 'YY';
  const out: string[] = [];
  if (realDay(y, Number(b.text), Number(a.text))) out.push(build(new Map<Part, string>([[a, dayToken(a.text)], [b, monthToken(b.text)], [c, yearTok]])));
  if (realDay(y, Number(a.text), Number(b.text))) out.push(build(new Map<Part, string>([[a, monthToken(a.text)], [b, dayToken(b.text)], [c, yearTok]])));
  // 05/05/2001 fits both ways too, and still says nothing about the order.
  return out.length ? out : null;
}

// Which of a format's numbers comes first, for the review screen's question.
export function orderOf(format: string): 'day' | 'month' | 'year' {
  const d = format.search(/D/);
  const m = format.search(/M/);
  const y = format.search(/Y/);
  if (y >= 0 && y < d && y < m) return 'year';
  return d < m ? 'day' : 'month';
}

const pad = (n: number) => String(n).padStart(2, '0');

export function formatDate(format: string, date: CalendarDate): string {
  return format.replace(/YYYY|YY|MMMM|MMM|MM|M|DD|D/g, (tok) => {
    switch (tok) {
      case 'YYYY': return String(date.y).padStart(4, '0');
      case 'YY': return pad(date.y % 100);
      case 'MMMM': return MONTHS[date.m - 1].charAt(0).toUpperCase() + MONTHS[date.m - 1].slice(1);
      case 'MMM': return SHORT[date.m - 1].charAt(0).toUpperCase() + SHORT[date.m - 1].slice(1);
      case 'MM': return pad(date.m);
      case 'M': return String(date.m);
      case 'DD': return pad(date.d);
      default: return String(date.d);
    }
  });
}

// How the run form shows the format: the format applied to a day that
// can't be read two ways (15 March 2001).
export function exampleOf(format: string): string {
  return formatDate(format, { y: 2001, m: 3, d: 15 });
}

export type ReadDate =
  | { ok: true; date: CalendarDate }
  | { ok: false; why: 'not a date' | 'two-digit year' | 'either order' };

// A run's date, written any common way:
//   - year first with numbers (2001-03-15, 2001/3/15): year, month, day;
//   - with the month as a word (15 March 2001, Mar 15, 2001);
//   - numbers only with the year last (15/03/2001): when one of the first
//     two can't be a month, that settles it; otherwise they're read in the
//     order the site itself writes them, which the run form shows. With a
//     site that writes the month as a word there is no such order, and the
//     date isn't read.
// The year must have four digits: "01" could be 1901 or 2001.
export function readDate(value: string, siteFormat: string): ReadDate {
  const parts = split(value.trim());
  const nums = parts.filter((p) => p.kind === 'num');
  const words = parts.filter((p) => p.kind === 'word');
  if (parts.some((p) => p.kind === 'sep' && !/^[\s/.,-]+$/.test(p.text))) return { ok: false, why: 'not a date' };
  const done = (y: number, m: number, d: number): ReadDate => (realDay(y, m, d) ? { ok: true, date: { y, m, d } } : { ok: false, why: 'not a date' });
  if (words.length === 1 && nums.length === 2) {
    const month = monthOf(words[0].text);
    if (!month) return { ok: false, why: 'not a date' };
    const [a, b] = nums;
    const yearPart = a.text.length === 4 ? a : b.text.length === 4 ? b : undefined;
    if (!yearPart) return { ok: false, why: b.text.length === 2 ? 'two-digit year' : 'not a date' };
    const dayPart = yearPart === a ? b : a;
    if (dayPart.text.length > 2) return { ok: false, why: 'not a date' };
    return done(Number(yearPart.text), month.m, Number(dayPart.text));
  }
  if (words.length || nums.length !== 3) return { ok: false, why: 'not a date' };
  const [a, b, c] = nums.map((p) => p.text);
  if (a.length === 4) return b.length <= 2 && c.length <= 2 ? done(Number(a), Number(b), Number(c)) : { ok: false, why: 'not a date' };
  if (a.length > 2 || b.length > 2) return { ok: false, why: 'not a date' };
  if (c.length !== 4) return { ok: false, why: c.length === 2 ? 'two-digit year' : 'not a date' };
  const x = Number(a);
  const z = Number(b);
  const y = Number(c);
  if (x > 12 && z <= 12) return done(y, z, x);
  if (z > 12 && x <= 12) return done(y, x, z);
  if (x === z) return done(y, x, z);
  const order = /MMM/.test(siteFormat) ? undefined : orderOf(siteFormat);
  if (order === 'day') return done(y, z, x);
  if (order === 'month') return done(y, x, z);
  return { ok: false, why: 'either order' };
}

// The run's date written the way the site writes it, or why it can't be.
export function rewriteDate(value: string, siteFormat: string): { ok: true; text: string } | { ok: false; why: string } {
  const r = readDate(value, siteFormat);
  if (r.ok) return { ok: true, text: formatDate(siteFormat, r.date) };
  const example = exampleOf(siteFormat);
  if (r.why === 'two-digit year') return { ok: false, why: `"${value}" has a two-digit year, which could be 19… or 20…. Write the year in full, like ${example} or 2001-03-15.` };
  if (r.why === 'either order') return { ok: false, why: `"${value}" could be read with the day first or the month first. Write it like ${example} or 2001-03-15.` };
  return { ok: false, why: `"${value}" isn't a date NodeBrain can read. Write it like ${example} or 2001-03-15.` };
}
