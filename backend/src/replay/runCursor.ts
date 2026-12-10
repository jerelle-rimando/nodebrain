import type { Browser, BrowserContext, CDPSession, Locator, Page } from 'playwright-core';
import { CURSOR_FONT_WOFF2_BASE64 } from './cursorFont';

// The cursor NodeBrain draws on the page while a run's window is showing:
// a pointer with a "nodebrain" label, gliding to each element just before
// the step acts on it, so a person watching can follow the run.
//
// Drawn only while the window is showing. A run's window starts minimized
// and stays that way unless the person brings it up ("Show the browser", a
// pause, a repair), so for nearly every run (and every batch row) aim()
// returns at once: nothing is injected, nothing is waited for. Once the
// window has been up, each aim asks the browser whether it's minimized
// again (one DevTools call) and draws nothing if it is.
//
// It must never change a run:
//   - It lives in a closed shadow root under one element added to <html>
//     (not <body>, so nothing a locator counts there moves), with
//     pointer-events: none on everything and the highest z-index. Playwright
//     doesn't look into closed shadow roots, so locators, role queries and
//     aria snapshots never see it; the page's own querySelectorAll doesn't
//     either; the host has aria-hidden and no text, role or class.
//   - The glide and fades animate an element inside the shadow root, so the
//     page's MutationObservers (and pageActivity's quiet check) see only the
//     host going in once per page and out when it's hidden.
//   - It's taken out before every picture (suspend) and put back after.
//   - It's taken out while the person has the window (a pause, Take
//     Control, a repair) and back when the run carries on.
//   - Every call into the page is capped, so a busy page can't hold up a
//     step for long; anything that fails leaves the run as it would be
//     without a cursor.
//
// The label's font: Inter 600, subset to the letters of "nodebrain"
// (cursorFont.ts), added from memory with the FontFace API: nothing is
// fetched. Not an @font-face rule in the shadow root, as designed: Chrome
// ignores @font-face inside shadow roots (measured on Chrome 158: the label
// stayed system-ui width, 60.5 px; added through document.fonts, 63.7 px).
// If it doesn't load, the label falls back to system-ui.

const GLIDE_MS = 240;
const FADE_IN_MS = 120;
const FADE_OUT_MS = 200;
const EASING = 'cubic-bezier(0.22, 1, 0.36, 1)';
// Longest a call into the page may take before the run moves on without it.
const PAGE_CALL_CAP_MS = 1_500;
const SCROLL_CAP_MS = 2_000;

// Page-side. A string, not a function: the dev server wraps named inner
// functions in a helper that doesn't exist in the page (see finalPicture.ts).
// a.op: 'aim' (x, y: the target's centre; from: where it was, or null for
// the first appearance; reduce: never set, read here), 'remove', 'out'.
const PAGE_SCRIPT = `async (a) => {
  const KEY = '__nodebrainRunCursor';
  let c = window[KEY];
  if (a.op === 'remove') { if (c && c.host.isConnected) c.host.remove(); return 'removed'; }
  if (a.op === 'out') {
    if (!c || !c.host.isConnected) return 'none';
    if (!matchMedia('(prefers-reduced-motion: reduce)').matches) {
      const anim = c.el.animate([{ opacity: 1 }, { opacity: 0 }], { duration: ${FADE_OUT_MS}, easing: 'linear', fill: 'forwards' });
      await anim.finished.catch(() => {});
    }
    c.host.remove();
    return 'out';
  }
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const at = (p) => 'translate(' + (p.x - 3) + 'px, ' + (p.y - 2.5) + 'px)';
  let made = false;
  if (!c) {
    const host = document.createElement('nodebrain-cursor');
    host.setAttribute('aria-hidden', 'true');
    host.style.cssText = 'all: initial !important; display: block !important; position: fixed !important; top: 0 !important; left: 0 !important;'
      + ' width: 0 !important; height: 0 !important; overflow: visible !important; z-index: 2147483647 !important; pointer-events: none !important;';
    const root = host.attachShadow({ mode: 'closed' });
    const style = document.createElement('style');
    style.textContent = ':host { all: initial; } * { pointer-events: none !important; }'
      + ' .c { position: absolute; left: 0; top: 0; width: 24px; height: 24px; will-change: transform, opacity; }'
      + ' svg { display: block; position: absolute; left: 0; top: 0; overflow: visible; }'
      + ' .l { position: absolute; left: 18px; top: 22px; background: #1F6FD6; color: #FFFFFF;'
      + ' font-family: "NodeBrain Cursor Inter", system-ui; font-size: 13px; font-weight: 600; font-style: normal; white-space: nowrap;'
      + ' padding: 3px 10px; border-radius: 8px; box-shadow: 0 2px 6px rgba(0,0,0,0.18); }';
    const el = document.createElement('div');
    el.className = 'c';
    el.innerHTML = '<svg width="24" height="24" viewBox="0 0 24 24" aria-hidden="true">'
      + '<path d="M3 2.5L20.5 10.6L12.4 12.6L9.6 20.6Z" fill="#1F6FD6" stroke="#FFFFFF" stroke-width="1.6" stroke-linejoin="round"/></svg>'
      + '<div class="l">nodebrain</div>';
    root.append(style, el);
    c = { host, el };
    Object.defineProperty(window, KEY, { value: c, configurable: true });
    try {
      if (![...document.fonts].some((f) => f.family === '"NodeBrain Cursor Inter"' || f.family === 'NodeBrain Cursor Inter')) {
        const bytes = Uint8Array.from(atob(a.font), (ch) => ch.charCodeAt(0));
        const face = new FontFace('NodeBrain Cursor Inter', bytes.buffer, { weight: '600' });
        document.fonts.add(face);
        await Promise.race([face.load(), new Promise((r) => setTimeout(r, 150))]).catch(() => {});
      }
    } catch (e) { /* system-ui */ }
  }
  if (!c.host.isConnected) {
    made = true;
    c.el.getAnimations().forEach((x) => x.cancel());
    c.el.style.opacity = '1';
    c.el.style.transform = at(a.from || a);
    document.documentElement.appendChild(c.host);
  }
  const to = at(a);
  if (made && !a.from) {
    // The run's first target: fade in where it is, no glide.
    c.el.style.transform = to;
    c.at = { x: a.x, y: a.y };
    if (!reduce) {
      const anim = c.el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: ${FADE_IN_MS}, easing: 'linear' });
      await anim.finished.catch(() => {});
    }
    return 'in';
  }
  if (!a.glide) { c.el.style.transform = to; c.at = { x: a.x, y: a.y }; return 'placed'; }
  // Already there (typing into the box just clicked): nothing to wait for.
  const still = !made && c.at && Math.abs(c.at.x - a.x) < 0.5 && Math.abs(c.at.y - a.y) < 0.5;
  c.at = { x: a.x, y: a.y };
  if (still) return 'there';
  const from = getComputedStyle(c.el).transform;
  c.el.getAnimations().forEach((x) => x.cancel());
  c.el.style.transform = to;
  if (reduce) return 'jumped';
  const anim = c.el.animate([{ transform: from }, { transform: to }], { duration: ${GLIDE_MS}, easing: '${EASING}' });
  await anim.finished.catch(() => {});
  return 'glided';
}`;

// Made into a function from the string, as finalPicture.ts does: Playwright
// sends its source to the page and calls it with the argument.
// eslint-disable-next-line @typescript-eslint/no-implied-eval
const pageFn = new Function(`return ${PAGE_SCRIPT}`)() as (a: Record<string, unknown>) => Promise<string>;

type Point = { x: number; y: number };

function capped<T>(work: Promise<T>, ms: number, fallback: T): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  return Promise.race([
    work.catch(() => fallback),
    new Promise<T>((r) => { timer = setTimeout(() => r(fallback), ms); }),
  ]).finally(() => clearTimeout(timer));
}

export class RunCursor {
  // Where the tip last was, in the window's viewport (CSS px). Kept across
  // pages, so a page that navigated gets it back where it was.
  private point?: Point;
  // Pages whose document may have the cursor in it.
  private on = new Set<Page>();
  // > 0 while a picture is being taken: nothing is drawn.
  private suspended = 0;
  // The person has the window (pause, Take Control, repair).
  private away = false;
  private session?: CDPSession;
  private targets = new WeakMap<Page, string>();
  // Test hook: a log of every aim (timings, where the tip went).
  readonly log: Array<{ ms: number; drew: string; x?: number; y?: number }> = [];

  constructor(private ctx: { shown: () => boolean; browser: () => Browser | undefined; context: () => BrowserContext | undefined }) {}

  // Whether the window this page is in is up on the screen. Never asks the
  // browser for a window that was never brought up.
  private async showing(page: Page): Promise<boolean> {
    if (!this.ctx.shown() || page.isClosed()) return false;
    const browser = this.ctx.browser();
    const context = this.ctx.context();
    if (!browser || !context) return false;
    try {
      let targetId = this.targets.get(page);
      if (!targetId) {
        const s = await context.newCDPSession(page);
        targetId = (await s.send('Target.getTargetInfo')).targetInfo.targetId;
        await s.detach().catch(() => {});
        this.targets.set(page, targetId);
      }
      this.session ??= await browser.newBrowserCDPSession();
      const { windowId } = await this.session.send('Browser.getWindowForTarget', { targetId });
      const { bounds } = await this.session.send('Browser.getWindowBounds', { windowId });
      return bounds.windowState !== 'minimized';
    } catch {
      this.session = undefined;
      return false;
    }
  }

  // Before a step acts on `el`: scroll it into view, then move the tip to
  // its centre and wait until it's there. Returns at once when the window
  // isn't showing.
  async aim(page: Page, el: Locator): Promise<void> {
    if (!this.ctx.shown()) return;
    const started = Date.now();
    this.away = false;
    if (this.suspended > 0 || !(await this.showing(page))) {
      await this.takeOut(page);
      this.log.push({ ms: Date.now() - started, drew: 'not showing' });
      return;
    }
    await capped(el.scrollIntoViewIfNeeded({ timeout: SCROLL_CAP_MS }).catch(() => {}), SCROLL_CAP_MS + 200, undefined);
    const box = await capped(el.boundingBox({ timeout: 1_000 }), 1_200, null);
    if (!box || (box.width === 0 && box.height === 0)) {
      this.log.push({ ms: Date.now() - started, drew: 'no box' });
      return;
    }
    // The box is in the top page's viewport even for an element in a frame,
    // so the cursor is drawn in the top page, over the frame.
    const to = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    const drew = await this.draw(page, to, true);
    if (drew !== 'failed') this.point = to;
    this.log.push({ ms: Date.now() - started, drew, ...to });
  }

  private async draw(page: Page, to: Point, glide: boolean): Promise<string> {
    // Other windows (a pop-up) let theirs go: one cursor at a time.
    for (const other of [...this.on]) if (other !== page) await this.takeOut(other);
    this.on.add(page);
    return capped(
      page.evaluate(pageFn, { op: 'aim', x: to.x, y: to.y, from: this.point ?? null, glide, font: CURSOR_FONT_WOFF2_BASE64 }),
      PAGE_CALL_CAP_MS, 'failed',
    );
  }

  private async takeOut(page: Page): Promise<void> {
    if (!this.on.delete(page) || page.isClosed()) return;
    await capped(page.evaluate(pageFn, { op: 'remove' }), PAGE_CALL_CAP_MS, undefined);
  }

  // The person has the window: out until the run carries on.
  async personHasWindow(): Promise<void> {
    this.away = true;
    await Promise.all([...this.on].map((p) => this.takeOut(p)));
  }

  // The run carries on after a pause or repair: back where it was.
  async back(page: Page | undefined): Promise<void> {
    this.away = false;
    if (!page || !this.point || this.suspended > 0 || !(await this.showing(page))) return;
    await this.draw(page, this.point, false);
  }

  // Around every picture: out before, back after (unless the person has
  // the window, or the run has moved on to another page meanwhile).
  async suspend<T>(work: () => Promise<T>): Promise<T> {
    this.suspended++;
    const was = [...this.on];
    try {
      await Promise.all(was.map((p) => this.takeOut(p)));
      return await work();
    } finally {
      this.suspended--;
      if (this.suspended === 0 && !this.away && this.point && was.length === 1 && !was[0].isClosed() && this.on.size === 0) {
        await this.draw(was[0], this.point, false);
      }
    }
  }

  // The end of the run: fade out.
  async end(): Promise<void> {
    await Promise.all([...this.on].map(async (p) => {
      this.on.delete(p);
      if (!p.isClosed()) await capped(p.evaluate(pageFn, { op: 'out' }), FADE_OUT_MS + PAGE_CALL_CAP_MS, undefined);
    }));
  }
}
