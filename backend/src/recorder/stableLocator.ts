// Whether a Playwright selector leans on class names or ids that a page
// generates, so it won't find the same element next time.
//
// CSS-in-JS libraries (Emotion, styled-components, JSS, CSS modules) name
// classes after a hash of the style. The style depends on the state, so the
// class does too: on demoqa's react-select, css-t3ipsp-control is whichever
// dropdown has focus and css-13cymwt-control any other, and every dropdown in
// the same state shares the class. A run that clicked
// ".css-t3ipsp-control > .css-hlgwow > .css-19bb58m" for City clicked State,
// which still had focus (run 534ab1b4, 2026-12-09). Libraries also number
// their ids by mount order (react-select-3-input, :r5:, headlessui-…-12).
//
// The page script builds a locator from ids, test ids and name attributes
// instead (pageScript.ts stableSelectorOf); the recorder uses it in place of
// any selector this flags. Mirrors the page script's own tests.

const LIB_ID = /^(react-select|downshift|headlessui|radix|mui|rc[-_]|select2|ember|ext-gen|yui|ui-id|aria-|cdk-|mat-|:r|«)/i;
const STATE_WORD = /(^|[-_])(is|has)[-_]|(^|[-_])(focus(ed)?|active|open(ed)?|selected|disabled|hover(ed)?|checked|expanded|invalid|error|dirty|touched|pristine)([-_]|$)/i;

export function hashy(s: string): boolean {
  return s.split(/[-_]+/).some((seg) => seg.length >= 5 && /[0-9]/.test(seg) && /[a-z]/i.test(seg));
}

export function generatedClass(c: string): boolean {
  return /^(css|sc|jsx|emotion|jss|makeStyles|svelte|tw)-/i.test(c) || /^jss\d+$/i.test(c) || hashy(c) || STATE_WORD.test(c)
    || /^[a-z0-9]+_[a-z0-9]+__[a-z0-9]{5}$/i.test(c); // CSS modules: Button_root__a1b2c
}

export function generatedId(id: string): boolean {
  return LIB_ID.test(id) || hashy(id) || /^[0-9]/.test(id) || /[0-9]{4,}/.test(id);
}

// The CSS parts of a selector (Playwright's internal:… parts and anything in
// quotes are left out), and whether one of their classes or ids looks made up.
export function looksGenerated(selector: string | undefined): boolean {
  if (!selector) return false;
  for (const part of selector.split(' >> ')) {
    const p = part.trim();
    if (/^(internal:|role=|text=|aria-ref=|nth=|xpath=|id=|data-testid=)/.test(p)) continue;
    const bare = p.replace(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/g, '""').replace(/^css=/, '');
    for (const m of bare.matchAll(/\.(-?[_a-zA-Z][\w-]*)/g)) if (generatedClass(m[1])) return true;
    for (const m of bare.matchAll(/#(-?[_a-zA-Z][\w-]*)/g)) if (generatedId(m[1])) return true;
  }
  return false;
}

// The selector to keep: Playwright's, unless it leans on generated names
// and the page script found a stable one for the same element.
export function preferStable(selector: string | undefined, stable: string | undefined): string | undefined {
  return stable && looksGenerated(selector) ? stable : selector;
}
