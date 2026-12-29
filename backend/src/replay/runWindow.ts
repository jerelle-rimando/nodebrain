import type { Browser, BrowserContext, CDPSession, Page } from 'playwright-core';

// Whether a run's window is up on the screen, asked from the browser itself
// (DevTools), so it's right however the window got there: "Watch this run",
// a pause, or the person restoring it from the taskbar. Not minimized counts
// as showing, also behind other windows. The run cursor (runCursor.ts) asks
// before each step acts, the engine when a site opens another window.
//
// Costs about 2 ms a look, about 20 ms the first time. Every run asks, so a
// look is capped: a browser that doesn't answer can't hold up a step.

const LOOK_CAP_MS = 1_500;

export interface WindowLook { windowId: number; showing: boolean }

export class RunWindow {
  private session?: CDPSession;
  private targets = new WeakMap<Page, string>();
  // What showing() last answered: just before the last step acted.
  lastShowing = false;

  constructor(private ctx: { browser: () => Browser | undefined; context: () => BrowserContext | undefined }) {}

  // The window this page is in; undefined when the browser can't say.
  async look(page: Page): Promise<WindowLook | undefined> {
    let timer: NodeJS.Timeout | undefined;
    try {
      return await Promise.race([
        this.ask(page),
        new Promise<undefined>((r) => { timer = setTimeout(() => r(undefined), LOOK_CAP_MS); }),
      ]);
    } catch {
      this.session = undefined;
      return undefined;
    } finally {
      clearTimeout(timer);
    }
  }

  async showing(page: Page): Promise<boolean> {
    this.lastShowing = (await this.look(page))?.showing ?? false;
    return this.lastShowing;
  }

  private async ask(page: Page): Promise<WindowLook | undefined> {
    const browser = this.ctx.browser();
    const context = this.ctx.context();
    if (!browser || !context || page.isClosed()) return undefined;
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
    return { windowId, showing: bounds.windowState !== 'minimized' };
  }

  // The person has the window (a pause, a held fix): a tab they open there
  // isn't put away. The next step's look takes over again.
  personHasWindow(): void {
    this.lastShowing = true;
  }

  // Whether a window or tab the site just opened should go to the taskbar:
  // yes, unless the run's own window is showing. That's the first of
  // `others` (the run's other open pages, oldest first) the browser knows;
  // not any of them, since another one just opened shows for a moment too.
  // `broughtUp`: NodeBrain brought the window up itself. Undefined when
  // there's no page left to ask about.
  async opensHidden(opened: Page, others: Page[], broughtUp: boolean): Promise<boolean | undefined> {
    // Read before anything is waited for: how it was when the step acted.
    const before = this.lastShowing || broughtUp;
    const own = await this.look(opened);
    for (const other of others) {
      const w = await this.look(other);
      if (!w) continue;
      // A new tab is in the run's own window, and opening it may be what
      // brought that window up. So how the window was before decides.
      return !(w.windowId === own?.windowId ? before : w.showing);
    }
    return undefined;
  }
}
