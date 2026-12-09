// Script injected into every frame of the recording window (addInitScript).
//
// 1. Fingerprint capture. At each user event it reads the target element's
//    DOM facts (label, placeholder, name attribute, test id, input type, URL
//    path, frame) and sends them to NodeBrain through the exposed binding.
//    It runs at event time because by the time Playwright's recorder reports
//    a click, a submit may already have navigated the page away.
// 2. The pill (top frame only): red dot, "Recording", live step count, Done,
//    and an X that asks once before throwing the recording away.
//
// It touches the page as little as it can: one custom element in a closed
// shadow root, marked aria-hidden so it stays out of accessibility snapshots.
// The binding and two window properties are visible to the site's own
// scripts; a hostile page could end the recording or send bad fingerprints,
// so NodeBrain never trusts these messages for anything security-relevant
// (password detection also checks the field itself; see recordingSession.ts).

export const RECORDER_BINDING = '__nodebrainRecorder';
export const PILL_HOST_ID = 'nodebrain-recorder';
export const SET_COUNT_FN = '__nodebrainRecorderSetCount';

// The element facts the recorder captures at event time (label, name
// attribute, test id, input type, page path, frame…), as page-side source.
// Shared with workflow repair (replay/repair.ts), which reads the same facts
// from the element a person points at, so a repaired step's fingerprint is
// built exactly like a recorded one. Defines clean, textOf, labelOf,
// interactive and fingerprint; expects `document`, `location` and `window`.
export const ELEMENT_FACTS_SOURCE = `  const clean = (s, max = 120) => (s || '').replace(/\\s+/g, ' ').trim().slice(0, max) || undefined;
  const textOf = (el) => clean(el && (el.innerText || el.textContent));

  function labelOf(el) {
    try {
      if (el.labels && el.labels.length) return textOf(el.labels[0]);
      const by = el.getAttribute('aria-labelledby');
      if (by) {
        // An element inside the control is its content (Select2 points at
        // the shown value), not its label.
        const t = by.split(/\\s+/).map((id) => document.getElementById(id)).filter((n) => n && !el.contains(n)).map(textOf).join(' ');
        if (t) return clean(t);
      }
      const wrap = el.closest('label');
      if (wrap) return textOf(wrap);
    } catch {}
    return undefined;
  }

  // Same retargeting Playwright's selector generator applies to clicks, so
  // both describe the same element.
  function interactive(el) {
    if (el.matches('input,textarea,select') || el.isContentEditable) return el;
    return el.closest('button,select,input,[role=button],[role=checkbox],[role=radio],a,[role=link]') || el;
  }

  function fingerprint(el) {
    const tag = el.tagName.toLowerCase();
    const attr = (n) => clean(el.getAttribute(n), 200);
    const isButtonLike = tag === 'button' || (tag === 'input' && /^(submit|button|reset)$/i.test(el.type));
    const fp = {
      tag,
      inputType: tag === 'input' ? (el.type || 'text').toLowerCase() : undefined,
      autocomplete: attr('autocomplete'),
      nameAttr: attr('name'),
      testId: attr('data-testid') || attr('data-test-id') || attr('data-test') || attr('data-qa') || attr('data-cy'),
      label: labelOf(el),
      placeholder: attr('placeholder'),
      urlPath: location.pathname,
      title: clean(document.title, 200),
      origin: location.origin,
      framePath: window === top ? undefined : [location.origin + location.pathname],
      // Strings the accessible name might have been computed from; used only
      // to pair this record with the recorder's action.
      names: [attr('aria-label'), labelOf(el), attr('placeholder'), attr('title'), attr('alt'),
              isButtonLike ? clean(el.value) : undefined, textOf(el)].filter(Boolean),
    };
    if (tag === 'select') fp.optionLabels = Array.from(el.selectedOptions || []).map((o) => clean(o.label || o.text));
    // A file box: which types it takes and whether it takes several. Only
    // its attributes; the page never sees where the file was on the computer.
    if (fp.inputType === 'file') {
      fp.accept = attr('accept');
      if (el.multiple) fp.multiple = true;
    }
    if (!isButtonLike) fp.fieldIndex = fieldIndexOf(el);
    try { Object.assign(fp, rowFactsOf(el)); } catch {}
    try { const s = stableSelectorOf(el); if (s) fp.stable = s; } catch {}
    return fp;
  }

  // Where a box sits among the page's boxes a person would count, from 1:
  // boxes to type in and dropdowns. Radio buttons, checkboxes and file
  // boxes aren't counted (demoqa's Subjects box came out "9th" because its
  // three gender radios were). Pages often label fields uselessly ("Input:
  // Text"); the position still tells two of them apart.
  const UNCOUNTED = /^(hidden|submit|button|reset|image|radio|checkbox|file|range|color)$/i;
  const counted = (f) => !UNCOUNTED.test(f.type || '') && f.getClientRects().length > 0;
  function fieldIndexOf(el) {
    try {
      if (!el.matches('input,textarea,select')) return undefined;
      const fields = Array.from(document.querySelectorAll('input,textarea,select')).filter((f) => f === el || counted(f));
      const i = fields.indexOf(el);
      return i >= 0 ? i + 1 : undefined;
    } catch { return undefined; }
  }

  // ── A box's name when it has no label of its own ────────────────────
  // The box's frame: what a person sees as the box. A plain input is its
  // own frame; a custom dropdown's tiny input (react-select's is 2 px wide,
  // with no border) sits in a bordered control that also draws its
  // placeholder, its chosen value and its tags. The frame is the nearest
  // ancestor-or-self, up to 4 levels, with a border, holding no other
  // field. Text inside the frame is the box's own, never its name.
  const FIELDS = 'input:not([type=hidden]),textarea,select';
  const isBordered = (n) => {
    const s = getComputedStyle(n);
    return ['Top', 'Right', 'Bottom', 'Left'].filter((k) => parseFloat(s['border' + k + 'Width']) > 0 && s['border' + k + 'Style'] !== 'none').length >= 2
      || (s.boxShadow && s.boxShadow !== 'none');
  };
  function frameOf(el) {
    let n = el;
    for (let d = 0; n && d <= 4 && n !== document.body; d++, n = n.parentElement) {
      if (n !== el && Array.from(n.querySelectorAll(FIELDS)).some((f) => f !== el && f.getClientRects().length > 0)) break;
      if (n.matches('label')) break;
      if (n === el ? !/^(radio|checkbox)$/i.test(el.type || '') && isBordered(el) : isBordered(n)) return n;
    }
    return el;
  }

  // Text the control draws where a placeholder goes (react-select's "Select
  // State"): an element in the frame marked as a placeholder by its class,
  // id or a data attribute, or the box's aria-placeholder.
  function shownPlaceholderOf(el, frame) {
    const ap = clean(el.getAttribute('aria-placeholder'));
    if (ap) return ap;
    if (frame === el) return undefined;
    for (const n of frame.querySelectorAll('*')) {
      const marks = (typeof n.className === 'string' ? n.className : '') + ' ' + (n.id || '') + ' ' + Array.from(n.attributes).map((a) => a.name).join(' ');
      if (/placeholder/i.test(marks) && n.getClientRects().length > 0) { const t = textOf(n); if (t && t.length <= 80) return t; }
    }
    return undefined;
  }

  // Labels that belong to some other box: a <label for> naming another
  // element, or a <label> wrapping another field.
  function labelOfOther(n, el) {
    const lab = n.closest('label');
    if (!lab) return false;
    if (lab.htmlFor) return lab.htmlFor !== el.id;
    const f = lab.querySelector(FIELDS);
    return !!f && f !== el;
  }

  // The row's visible label: the first container around the box that holds
  // other text, and in it the nearest text before the box. Skipped: the
  // box's own text (inside its frame: placeholder, chosen value, tags), text
  // inside other boxes' frames and other controls, labels that belong to
  // other boxes, and the box's own labels. With several boxes in that
  // container, which one this is (rowBoxes, rowIndex) goes along.
  function outOfFlow(p, a) {
    const r = p.getBoundingClientRect();
    if (r.width <= 2 || r.height <= 2) return true;
    return inPopup(p, a);
  }
  function inPopup(p, a) {
    for (let n = p; n && n !== a; n = n.parentElement) {
      const pos = getComputedStyle(n).position;
      if (pos === 'absolute' || pos === 'fixed') return true;
    }
    return false;
  }
  const OTHER_CONTROL = 'button,select,textarea,input,option,[role=button],[role=option],[role=listbox],[role=menu],[role=combobox],script,style,noscript,template';
  function rowFactsOf(el) {
    if (!el.matches('input,textarea,select')) return {};
    const frame = frameOf(el);
    const out = {};
    const ph = shownPlaceholderOf(el, frame);
    if (ph) out.shownPlaceholder = ph;
    const own = el.labels ? Array.from(el.labels) : [];
    for (let a = frame.parentElement, d = 0; a && d < 6 && a !== document.documentElement; a = a.parentElement, d++) {
      // Boxes in a pop-up (a calendar's month and year) aren't the row's.
      const boxes = Array.from(a.querySelectorAll(FIELDS)).filter((f) => f === el || (counted(f) && !inPopup(f, a)));
      if (boxes.length > 12) break; // a whole form: its text isn't this row's
      const frames = boxes.filter((f) => f !== el).map(frameOf);
      const walker = document.createTreeWalker(a, NodeFilter.SHOW_TEXT);
      let before;
      let any = false;
      let seen = 0;
      for (let t = walker.nextNode(); t && seen < 600; t = walker.nextNode(), seen++) {
        const p = t.parentElement;
        if (!p || !t.textContent.trim() || frame.contains(p) || p.closest(OTHER_CONTROL)) continue;
        if (frames.some((f) => f.contains(p)) || own.some((l) => l.contains(p)) || labelOfOther(p, el)) continue;
        if (!p.getClientRects().length || p.closest('[aria-live],[role=status],[role=log],[role=alert],[role=dialog],[role=grid],[role=tooltip]')) continue;
        // Text in a pop-up the click just opened (a list, a calendar) or a
        // screen-reader-only message ("3 results available"): drawn out of
        // the page's flow, or in a box of a pixel or two. Measured on
        // demoqa: react-select's message and the open calendar took the
        // place of "Subjects" and "Date of Birth".
        if (outOfFlow(p, a)) continue;
        any = true;
        if (frame.compareDocumentPosition(t) & Node.DOCUMENT_POSITION_PRECEDING) before = t;
      }
      if (!any) continue;
      if (before) {
        // The whole block the text is in ("Mobile" + "(10 Digits)"), when
        // that block holds no box.
        let block = before.parentElement;
        while (block.parentElement && block.parentElement !== a && !block.parentElement.contains(frame)
               && !block.parentElement.querySelector(FIELDS)) block = block.parentElement;
        const t = (!block.querySelector(FIELDS) && textOf(block)) || clean(before.textContent);
        if (t && t.length <= 80) {
          out.rowLabel = t;
          const counting = boxes.filter((f) => counted(f) || f === el);
          if (counting.length > 1) { out.rowBoxes = counting.length; out.rowIndex = counting.indexOf(el) + 1; }
        }
      }
      break;
    }
    return out;
  }

  // ── A locator that doesn't depend on generated class names ───────────
  // CSS-in-JS libraries name classes after a hash of the style, so the
  // class changes when the state does (demoqa's react-select: css-t3ipsp-
  // control when focused, css-13cymwt-control when not), and every
  // dropdown in the same state shares it. Playwright's selector generator
  // falls back on such classes when an element has nothing better. This is
  // the locator NodeBrain uses instead (recordingSession.ts): built only
  // from ids, test ids, name attributes and tag positions under the nearest
  // ancestor that has one of those; unique on the page when made.
  const LIB_ID = /^(react-select|downshift|headlessui|radix|mui|rc[-_]|select2|ember|ext-gen|yui|ui-id|aria-|cdk-|mat-|:r|\\u00ab)/i;
  const hashy = (s) => s.split(/[-_]+/).some((seg) => seg.length >= 5 && /[0-9]/.test(seg) && /[a-z]/i.test(seg));
  const stableId = (id) => !!id && id.length <= 60 && !LIB_ID.test(id) && !hashy(id) && !/^[0-9]/.test(id) && !/[0-9]{4,}/.test(id);
  const TEST_ATTRS = ['data-testid', 'data-test-id', 'data-test', 'data-qa', 'data-cy'];
  function selfSelectorOf(n) {
    const tag = n.tagName.toLowerCase();
    if (stableId(n.id)) return '#' + CSS.escape(n.id);
    for (const a of TEST_ATTRS) { const v = n.getAttribute(a); if (v && !hashy(v)) return tag + '[' + a + '=' + JSON.stringify(v) + ']'; }
    const nm = n.getAttribute('name');
    if (nm && /^(input|select|textarea|button)$/.test(tag) && !hashy(nm)) return tag + '[name=' + JSON.stringify(nm) + ']';
    return undefined;
  }
  function stableSelectorOf(el) {
    const only = (sel) => { try { const all = document.querySelectorAll(sel); return all.length === 1 && all[0] === el; } catch { return false; } };
    const own = selfSelectorOf(el);
    if (own && only(own)) return own;
    for (let a = el.parentElement, d = 0; a && d < 8 && a !== document.body; a = a.parentElement, d++) {
      const anchor = selfSelectorOf(a);
      if (!anchor) continue;
      const tag = el.tagName.toLowerCase();
      const typed = tag === 'input' ? tag + '[type=' + JSON.stringify((el.getAttribute('type') || 'text').toLowerCase()) + ']' : tag;
      for (const sel of [anchor + ' ' + tag, anchor + ' ' + typed]) if (only(sel)) return sel;
      const chain = [];
      for (let n = el; n && n !== a; n = n.parentElement) {
        const same = Array.from(n.parentElement.children).filter((c) => c.tagName === n.tagName);
        chain.unshift(n.tagName.toLowerCase() + (same.length > 1 ? ':nth-of-type(' + (same.indexOf(n) + 1) + ')' : ''));
      }
      const sel = anchor + ' > ' + chain.join(' > ');
      return only(sel) ? sel : undefined;
    }
    return undefined;
  }

`;

export const PAGE_SCRIPT = `(() => {
  const BINDING = ${JSON.stringify(RECORDER_BINDING)};
  const HOST_ID = ${JSON.stringify(PILL_HOST_ID)};
  const SET_COUNT = ${JSON.stringify(SET_COUNT_FN)};
  if (window.__nodebrainRecorderInstalled) return;
  Object.defineProperty(window, '__nodebrainRecorderInstalled', { value: true });
  // Keep our own reference: page scripts run after this and could replace it.
  const send = window[BINDING];
  if (typeof send !== 'function') return;

  // ── Fingerprint capture ──────────────────────────────────────────────
  const ids = new WeakMap();
  // Element ids restart on every page load; docId tells documents apart.
  const docId = Math.random().toString(36).slice(2) + Date.now().toString(36);
  let nextId = 1;
  const idOf = (el) => { if (!ids.has(el)) ids.set(el, nextId++); return ids.get(el); };
${ELEMENT_FACTS_SOURCE}  function targetOf(e) {
    const path = e.composedPath ? e.composedPath() : [e.target];
    for (const n of path) if (n && n.id === HOST_ID) return null; // our pill
    let t = path[0];
    if (t && t.nodeType !== 1) t = t.parentElement;
    return t && t.nodeType === 1 ? t : null;
  }

  // A click on a plain box drawn around one text field (Roblox's
  // div[data-testid=text-input-container] around its password input) is
  // about the field: the box has nothing to find it by on a redesigned page.
  // Only text-entry fields count (a checkbox's wrapper is often the real
  // control), only a field at most three levels down, and only when the
  // field fills a good part of the box, so a click on a big container that
  // happens to hold one field stays a click on that container.
  const TEXT_FIELD = 'input:not([type]),input[type=text],input[type=password],input[type=email],input[type=tel],' +
    'input[type=url],input[type=search],input[type=number],input[type=date],input[type=datetime-local],' +
    'input[type=month],input[type=time],input[type=week],textarea,select,[contenteditable=""],[contenteditable=true]';
  function fieldInside(el) {
    try {
      if (el.matches('input,textarea,select,button,a,label,[role],[contenteditable]')) return null;
      const fields = Array.from(el.querySelectorAll(TEXT_FIELD)).filter((f) => f.getClientRects().length > 0);
      if (fields.length !== 1) return null;
      const f = fields[0];
      let depth = 0;
      for (let p = f.parentElement; p && p !== el; p = p.parentElement) depth++;
      if (depth > 2) return null;
      const a = el.getBoundingClientRect();
      const b = f.getBoundingClientRect();
      if (b.width * b.height <= 0 || a.width * a.height > 4 * b.width * b.height) return null;
      return f;
    } catch { return null; }
  }

  // A click inside a custom dropdown's control, on the part around its text
  // box (react-select's value area, its placeholder, its chosen value): the
  // click is about the box. Saved as a click on the box, it's found by the
  // box's own locator, and a replay reads whether the list is open from the
  // box's aria-expanded, not from whichever dropdown has focus. Only a
  // control holding exactly one box that offers a list (role=combobox, or
  // aria-autocomplete / aria-haspopup=listbox), and not a click on a part
  // hidden from assistive tech (the clear and arrow buttons are drawn
  // that way: clearing isn't opening) or on a chosen tag's remove button.
  const OFFERS_LIST = (f) => f.matches('input,textarea') && (f.getAttribute('role') === 'combobox'
    || /^(list|both)$/i.test(f.getAttribute('aria-autocomplete') || '') || f.getAttribute('aria-haspopup') === 'listbox');
  function comboboxInside(raw, el) {
    try {
      if (el.matches('input,textarea,select,button,a,label,[role=button],[role=option],[role=link]')) return null;
      if (raw.closest('[aria-hidden=true]')) return null;
      for (let a = el, d = 0; a && d < 5 && a !== document.body; a = a.parentElement, d++) {
        const fields = Array.from(a.querySelectorAll('input:not([type=hidden]),textarea,select,button'))
          .filter((f) => f.getClientRects().length > 0 || f.matches('input:disabled'));
        if (!fields.length) continue;
        if (fields.length > 1 || !OFFERS_LIST(fields[0])) return null;
        // A section that happens to hold one such box isn't its control.
        if (a.getBoundingClientRect().height > 100) return null;
        return fields[0];
      }
    } catch {}
    return null;
  }

  // ── A box whose text the page changed on its own ─────────────────────
  // A date picker writes the date into its box when a day is clicked on its
  // calendar; nothing is typed, so no input event. Boxes the person
  // clicked are watched (the last 8), and a change that didn't come from
  // their typing is reported with whether the box takes typing. NodeBrain
  // folds the calendar clicks into one date step (recordingSession.ts
  // foldCalendars). Never a password box.
  const watched = new Map();
  function watchBox(el) {
    if ((el.type || '').toLowerCase() === 'password' || typeof el.value !== 'string') return;
    watched.delete(el);
    watched.set(el, el.value);
    while (watched.size > 8) watched.delete(watched.keys().next().value);
  }
  setInterval(() => {
    for (const [el, last] of watched) {
      if (!el.isConnected) { watched.delete(el); continue; }
      const now = el.value;
      if (now === last) continue;
      watched.set(el, now);
      try {
        send({ type: 'boxChanged', docId, elementId: idOf(el), ts: Date.now(), before: last, value: now,
               takesTyping: !el.readOnly && !el.disabled && (el.getAttribute('inputmode') || '').toLowerCase() !== 'none'
                 && el.getAttribute('aria-readonly') !== 'true' });
      } catch {}
    }
  }, 200);

  // ── Pop-ups and banners: when each appeared ───────────────────────────
  // A cookie banner or "what's new" box shows up on its own; a confirm
  // dialog shows up because the person just clicked something. Which one a
  // clicked layer was decides whether its step may be marked "doesn't always
  // appear" (reviewDraft.ts maybeOptional). So: the times of the person's
  // own mouse-downs and key presses, and the first time each candidate layer
  // was seen showing (checked every 250 ms). Candidates: the page's
  // top-level boxes (where banners are put) and anything marked as a dialog.
  const actTimes = [];
  const seenAt = new WeakMap();
  const noteAct = (e) => {
    if (!e.isTrusted || !targetOf(e)) return;
    actTimes.push(Date.now());
    if (actTimes.length > 50) actTimes.shift();
  };
  window.addEventListener('mousedown', noteAct, true);
  window.addEventListener('keydown', noteAct, true);
  const up = (n) => n.parentElement || (n.parentNode && n.parentNode.host) || null;
  const styleOf = (n) => { try { return getComputedStyle(n); } catch { return null; } };
  function showing(n) {
    const r = n.getBoundingClientRect();
    if (r.width * r.height <= 0) return false;
    const s = styleOf(n);
    return !!s && s.visibility !== 'hidden' && s.display !== 'none' && Number(s.opacity) > 0.05;
  }
  // The box or something inside it: a banner's host is often empty itself,
  // with its content fixed to the screen (or in a shadow root).
  function showingDeep(n) {
    if (showing(n)) return true;
    const queue = [n];
    let looked = 0;
    while (queue.length && looked < 80) {
      const x = queue.shift();
      looked++;
      const kids = [...(x.children || []), ...(x.shadowRoot ? x.shadowRoot.children : [])];
      for (const k of kids) { if (showing(k)) return true; queue.push(k); }
    }
    return false;
  }
  function scanLayers() {
    const now = Date.now();
    const candidates = [...(document.body ? document.body.children : [])];
    for (const n of document.querySelectorAll('dialog,[role=dialog],[role=alertdialog],[aria-modal=true]')) candidates.push(n);
    for (const n of candidates) {
      if (seenAt.has(n)) continue;
      try { if (showingDeep(n)) seenAt.set(n, now); } catch {}
    }
  }
  setInterval(scanLayers, 250);

  const DIALOG = 'dialog,[role=dialog],[role=alertdialog],[aria-modal=true]';
  const CONSENT = /cookie|consent|privacy (settings|preferences|choices|center|centre)|tracking technolog|personal data|gdpr|ccpa|do not sell/i;
  const VENDOR = /onetrust|usercentrics|cookiebot|didomi|trustarc|truste|quantcast|cookieyes|osano|termly|iubenda|cookielaw|(^|[^a-z])uc-|(^|[^a-z])cmp([^a-z]|$)/i;
  const PROMO = /newsletter|subscribe|what'?s new|special offer|\\d+ ?% off|discount|limited time|new feature|sign up for (our|email)/i;
  const DISMISS = /^(accept( all)?( cookies)?|allow( all)?( cookies)?|agree|i agree|ok(ay)?|got it|close|close layer|dismiss|no,? thanks|not now|maybe later|reject( all)?|deny|decline|skip|continue without accepting|×|✕|x)$/i;

  // The layer a clicked element sits in: the nearest dialog, or the nearest
  // box fixed or stuck to the screen. Undefined for ordinary page content.
  function layerOf(el) {
    let layer = null;
    let top = null;
    for (let n = el; n && n !== document.body && n !== document.documentElement; n = up(n)) {
      const s = styleOf(n);
      if (!layer && (n.matches(DIALOG) || (s && (s.position === 'fixed' || s.position === 'sticky')))) layer = n;
      top = n;
    }
    if (!layer) return undefined;
    // When it appeared: the layer's own time, else its top-level box's,
    // but only a box that is a layer itself (fixed, or with no size of its
    // own around fixed content), not the page's main container.
    let appeared = seenAt.get(layer);
    if (appeared === undefined && top && top !== layer) {
      const s = styleOf(top);
      const r = top.getBoundingClientRect();
      if (s && (s.position === 'fixed' || s.position === 'absolute' || r.width * r.height <= 0)) appeared = seenAt.get(top);
    }
    // Asked for: one of the person's own actions in the 1.75 s before it
    // was first seen (the scan runs every 250 ms). Not known: not counted
    // as unasked. The times of those actions go along: NodeBrain excuses
    // one that opened another tab or went to another page, since that
    // action asked for something else (recordingSession.ts layerFacts).
    const askedAt = appeared === undefined ? [] : actTimes.filter((t) => t <= appeared && t >= appeared - 1750);
    const unasked = appeared !== undefined && !askedAt.length;
    const words = String(layer.innerText || layer.textContent || '').slice(0, 4000);
    const marks = [];
    for (let n = layer; n && n !== document.documentElement; n = up(n)) {
      marks.push(n.id || '', typeof n.className === 'string' ? n.className : '', n.getAttribute('data-testid') || '', n.tagName.toLowerCase());
    }
    for (let n = el; n && n !== layer; n = up(n)) marks.push(n.id || '', n.getAttribute('data-testid') || '');
    const name = clean(el.getAttribute('aria-label') || el.innerText || el.textContent || el.value, 60) || '';
    return {
      node: layer,
      facts: {
        unasked,
        askedAt,
        consent: CONSENT.test(words),
        vendor: VENDOR.test(marks.join(' ')) || /usercentrics|onetrust|cookiebot|didomi|trustarc/i.test(words),
        promo: PROMO.test(words),
        dismissWord: DISMISS.test(name),
      },
    };
  }

  // ── Buttons that answer a question ────────────────────────────────────
  // Yes / No under "Does your business currently have workers' comp?" is a
  // choice, like picking from a list. A clicked button counts when it sits
  // in a group of 2–6 buttons with no boxes to fill, none of which moves
  // the form along (Next, Back, Submit…), under a question: a heading or
  // label ending in "?", or a fieldset / radio group's own label.
  const MOVER = /^(next|continue|back|previous|prev|submit|save|cancel|close|skip|done|finish|get (a|my) quote|sign ?in|log ?in|sign ?up|search|go|apply|ok|okay|start|start over|edit|delete|remove|add|more|less|show more|learn more)$/i;
  const BUTTONS = 'button,[role=button],input[type=button],input[type=submit]';
  const buttonName = (n) => clean(n.getAttribute('aria-label') || n.innerText || n.textContent || n.value, 80);
  function questionFor(box) {
    for (let n = box, d = 0; n && d < 4; n = n.parentElement, d++) {
      if (n.matches('fieldset')) { const lg = n.querySelector('legend'); if (lg && textOf(lg)) return textOf(lg); }
      if (n.matches('[role=radiogroup],[role=group]')) { const l = n.getAttribute('aria-label'); if (l) return clean(l); }
      let p = n.previousElementSibling;
      for (let i = 0; p && i < 3; i++, p = p.previousElementSibling) {
        if (p.matches('h1,h2,h3,h4,h5,h6,[role=heading],legend,label,p,span,div') && !p.querySelector(BUTTONS + ',input,select,textarea')) {
          const t = textOf(p);
          if (t && t.length <= 200 && /\\?\\s*$/.test(t)) return t;
        }
      }
    }
    return undefined;
  }
  function choiceGroupOf(el) {
    if (!el.matches(BUTTONS)) return undefined;
    let box = el.parentElement;
    for (let d = 0; d < 3 && box && box !== document.body; d++, box = box.parentElement) {
      const buttons = Array.from(box.querySelectorAll(BUTTONS)).filter((b) => showing(b));
      if (buttons.length < 2) continue;
      if (buttons.length > 6 || box.querySelector('input:not([type=button]):not([type=submit]):not([type=hidden]):not([type=radio]):not([type=checkbox]),select,textarea')) return undefined;
      const names = buttons.map(buttonName);
      if (names.some((n) => !n || MOVER.test(n)) || new Set(names).size !== names.length) return undefined;
      const question = questionFor(box);
      return question ? { question, options: names } : undefined;
    }
    return undefined;
  }

  function capture(kind, e) {
    const raw = targetOf(e);
    if (!raw) return;
    let el = kind === 'click' ? interactive(raw) : raw;
    let wrapped = false;
    if (kind === 'click') {
      const inner = fieldInside(el) || comboboxInside(raw, el);
      if (inner) { el = inner; wrapped = true; }
      if (el.matches(TEXT_FIELD)) watchBox(el);
    }
    try {
      const fp = fingerprint(el);
      if (wrapped) fp.wrapped = true;
      let layer;
      if (kind === 'click') {
        try { fp.choiceGroup = choiceGroupOf(el); } catch {}
        try { layer = layerOf(el); } catch {}
        if (layer) fp.layer = layer.facts;
      }
      const elementId = idOf(el);
      send({ type: 'event', kind, key: e.key, detail: e.detail, docId, elementId, ts: Date.now(), fp });
      // Did the click put the layer away, with the page staying where it
      // was? Checked a moment later; a page that navigated never answers.
      if (layer) {
        const href = location.href;
        setTimeout(() => {
          let gone = false;
          try { gone = location.href === href && (!layer.node.isConnected || !showingDeep(layer.node)); } catch {}
          try { send({ type: 'layerDone', docId, elementId, gone }); } catch {}
        }, 900);
      }
    } catch {}
  }

  // ── What a box shows once the page has formatted it ──────────────────
  // Playwright's recorder reads a box's value on the input event, at the
  // window, before the page's own listener runs. A page that formats as you
  // type ("285000" → "285,000") rewrites the value after that read, and no
  // further input event follows, so the recorder keeps the raw value with
  // the last keystroke added to the previous formatting: "28,500" + "0" =
  // "28,5000". So shortly after each keystroke, and when the box loses focus,
  // the value is read again and sent when the page changed it. Never for a
  // password box.
  //
  // A box that offers a list may empty itself once a choice is picked from
  // it (react-select puts the choice in a tag beside the box). Read on
  // leaving, that empty box would replace what was typed, and the typing
  // and the pick couldn't be paired (demoqa's Subjects, 2026-12-09). So the
  // re-read on leaving says whether a choice was picked from the box's list
  // since the last typing; NodeBrain then ignores an empty re-read. Someone
  // who types and then clears the box themselves keeps the empty value.
  const rawSeen = new WeakMap();
  const pickedSinceTyping = new WeakSet();
  function settledValue(el, raw, leaving) {
    const now = el.value;
    if (typeof now === 'string' && now !== raw) {
      const afterPick = !!leaving && pickedSinceTyping.has(el);
      try { send({ type: 'settled', docId, elementId: idOf(el), raw, value: now, afterPick }); } catch {}
    }
  }
  // The typed box a pick is being made from: the box that has focus, was
  // typed into, and offers a list.
  function notePickFrom() {
    const box = document.activeElement;
    if (box && rawSeen.has(box) && OFFERS_LIST(box)) pickedSinceTyping.add(box);
  }
  function watchValue(e) {
    const el = targetOf(e);
    if (!el || typeof el.value !== 'string' || (el.type || '').toLowerCase() === 'password') return;
    const raw = el.value;
    rawSeen.set(el, raw);
    pickedSinceTyping.delete(el);
    if (watched.has(el)) watched.set(el, raw);
    setTimeout(() => { if (rawSeen.get(el) === raw) settledValue(el, raw); }, 60);
  }

  window.addEventListener('click', (e) => capture('click', e), true);
  window.addEventListener('input', (e) => { capture('input', e); watchValue(e); }, true);
  window.addEventListener('change', (e) => capture('change', e), true);
  window.addEventListener('focusout', (e) => {
    const el = targetOf(e);
    if (el && rawSeen.has(el)) settledValue(el, rawSeen.get(el), true);
  }, true);
  window.addEventListener('keydown', (e) => {
    if (e.key && (e.key.length > 1 || e.ctrlKey || e.metaKey || e.altKey)) capture('keydown', e);
    // Enter in an open list picks its highlighted choice.
    if (e.key === 'Enter' && e.isTrusted) {
      const box = document.activeElement;
      if (box && box.getAttribute && box.getAttribute('aria-expanded') === 'true') notePickFrom();
    }
  }, true);

  // ── Options picked on mouse-down ─────────────────────────────────────
  // Many custom dropdowns (OrangeHRM, vue-select) choose the option on
  // mousedown and remove the list at once, so no click ever reaches it and
  // Playwright's recorder logs nothing. Measured on OrangeHRM: mousedown on
  // the option, the list removed ~2 ms later, mouseup on whatever was
  // underneath, no click. A dismissal (clicking elsewhere) has the same
  // shape except the mousedown is outside any option.
  //
  // So: on a mousedown inside an element with an explicit option-like role,
  // read it now, while it still exists. If a click reaches it within 500 ms
  // the list selects on click and the recorder logs that as usual; report
  // nothing. If it's gone or hidden by then, it was picked; report it. If
  // it's still showing (the person dragged off it), nothing was picked.
  // Native <option>s have no role attribute and never match.
  const PICKABLE = '[role=option],[role=menuitem],[role=menuitemradio],[role=menuitemcheckbox],[role=treeitem]';
  let pending = null;

  const shown = (el) => el.isConnected && el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden';
  const accName = (el) => clean(el.getAttribute('aria-label'), 200) || textOf(el);
  const textOfId = (ids) => clean((ids || '').split(/\\s+/).map((id) => document.getElementById(id)).filter(Boolean).map(textOf).join(' '));

  // The list's own label, else the form label next to it ("Employment
  // Status" above OrangeHRM's select), else the control that owns the list.
  function listLabel(opt) {
    const list = opt.closest('[role=listbox],[role=menu],[role=tree],[role=grid],[role=dialog]') || opt.parentElement;
    if (!list) return undefined;
    const own = clean(list.getAttribute('aria-label')) || textOfId(list.getAttribute('aria-labelledby'));
    if (own) return own;
    if (list.id) {
      const owner = document.querySelector('[aria-controls="' + CSS.escape(list.id) + '"],[aria-owns="' + CSS.escape(list.id) + '"]');
      // Only a real <label>: the owner's aria name is often its current
      // value (Select2's shows "Alaska"), which would read as the field's name.
      const real = owner && ((owner.labels && owner.labels[0]) || owner.closest('label'));
      if (real) { const l = textOf(real); if (l) return l; }
    }
    let a = list.parentElement;
    for (let i = 0; a && i < 6; i++, a = a.parentElement) {
      const lab = a.querySelector(':scope > label, :scope > * > label, :scope > legend');
      if (lab && !list.contains(lab)) return textOf(lab);
    }
    return undefined;
  }

  function nearestHeading(el) {
    const hs = Array.from(document.querySelectorAll('h1,h2,h3,h4,h5,h6,[role=heading]'));
    let found;
    for (const h of hs) { if (h.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING) found = h; else break; }
    // Drop permalink marks docs sites append to headings (¶ # §).
    return found ? clean((textOf(found) || '').replace(/\\s*[¶#§]\\s*$/, '')) : undefined;
  }

  window.addEventListener('mousedown', (e) => {
    if (e.button !== 0) return;
    const raw = targetOf(e);
    const opt = raw && raw.closest(PICKABLE);
    if (!opt) return;
    if (opt.getAttribute('role') === 'option') notePickFrom();
    const role = opt.getAttribute('role');
    const name = accName(opt);
    if (!name) return;
    // Options in an explicit listbox are located through it, which leaves
    // out the native <select> some widgets keep hidden but readable
    // (Select2: its <option>s also have the role "option"). The ordinal
    // counts the same set the locator will match.
    const inListbox = !!opt.closest('[role=listbox]');
    const pool = inListbox ? '[role=listbox] [role="' + role + '"]' : '[role="' + role + '"]';
    const same = Array.from(document.querySelectorAll(pool)).filter((o) => accName(o) === name);
    pending = {
      el: opt, clicked: false,
      msg: { type: 'pick', ts: Date.now(), docId, elementId: idOf(opt), role, name, inListbox, ordinal: Math.max(0, same.indexOf(opt)),
             sameCount: same.length, container: listLabel(opt), heading: nearestHeading(opt), fp: fingerprint(opt) },
    };
    const p = pending;
    setTimeout(() => {
      if (pending === p) pending = null;
      if (!p.clicked && !shown(p.el)) { try { send(p.msg); } catch {} }
    }, 500);
  }, true);
  window.addEventListener('click', (e) => {
    const t = targetOf(e);
    if (pending && t && pending.el.contains(t)) pending.clicked = true;
  }, true);

  if (window !== top) return;

  // ── Hide Playwright's recorder toolbar ───────────────────────────────
  // In the programmatic "api" recording mode Playwright still shows its own
  // toolbar (record / pick locator / assert buttons) in an <x-pw-glass>
  // element, and there's no option to turn it off in that mode. In this mode
  // the glass carries only that toolbar (hover highlights are off), so it is
  // hidden. x-pw-glass is a Playwright-internal tag name (playwright-core is
  // pinned); if a future version renames it, the toolbar just reappears.
  try {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync('x-pw-glass { display: none !important; }');
    const adopt = () => {
      if (!document.adoptedStyleSheets.includes(sheet)) document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
    };
    adopt();
    setInterval(adopt, 1000);
  } catch {}

  // ── Pill ─────────────────────────────────────────────────────────────
  let count = 0;
  let host, countEl, mainRow, confirmRow, savingRow;

  const css = \`
    .pill { display: flex; align-items: center; gap: 10px; padding: 8px 8px 8px 14px; border-radius: 999px;
      background: #1d2026; color: #f4f5f7; font: 500 14px/1.2 "Segoe UI", system-ui, -apple-system, sans-serif;
      box-shadow: 0 6px 24px rgba(0,0,0,.28), 0 0 0 1px rgba(255,255,255,.06); user-select: none; }
    .row { display: flex; align-items: center; gap: 10px; }
    .hidden { display: none; }
    .dot { width: 10px; height: 10px; border-radius: 50%; background: #e5484d; animation: pulse 1.6s ease-in-out infinite; }
    @keyframes pulse { 0%,100% { opacity: 1 } 50% { opacity: .35 } }
    @media (prefers-reduced-motion: reduce) { .dot { animation: none; } }
    .count { color: #a9afba; font-variant-numeric: tabular-nums; }
    button { all: unset; cursor: pointer; border-radius: 999px; font: inherit; }
    button:focus-visible { outline: 2px solid #7aa7ff; outline-offset: 2px; }
    .done { background: #f4f5f7; color: #1d2026; padding: 6px 14px; font-weight: 600; }
    .done:hover { background: #ffffff; }
    .x { width: 28px; height: 28px; display: grid; place-items: center; color: #a9afba; font-size: 18px; line-height: 1; }
    .x:hover { background: rgba(255,255,255,.1); color: #f4f5f7; }
    .danger { background: #e5484d; color: #fff; padding: 6px 14px; font-weight: 600; }
    .plain { padding: 6px 12px; color: #d5d8de; }
    .plain:hover { background: rgba(255,255,255,.1); }
  \`;

  const stepsText = (n) => n === 1 ? '1 step' : n + ' steps';
  function setCount(n) { count = n; if (countEl) countEl.textContent = stepsText(n); }
  Object.defineProperty(window, SET_COUNT, { value: setCount });

  function show(row) { for (const r of [mainRow, confirmRow, savingRow]) r.classList.toggle('hidden', r !== row); }

  function build() {
    host = document.createElement(HOST_ID);
    host.id = HOST_ID;
    host.setAttribute('aria-hidden', 'true');
    // The browser's top layer (popover) draws above every z-index, so site
    // overlays (cookie bars, bottom ads) can't cover the pill. The inline
    // !important styles undo the popover's default box and place it.
    host.setAttribute('popover', 'manual');
    host.style.cssText = [
      'all: initial', 'position: fixed', 'inset: auto', 'left: 50%', 'bottom: 20px', 'transform: translateX(-50%)',
      'margin: 0', 'padding: 0', 'border: 0', 'background: transparent', 'overflow: visible', 'display: block',
      'z-index: 2147483647',
    ].map((d) => d + ' !important').join(';');
    const root = host.attachShadow({ mode: 'closed' });
    root.innerHTML = '<style>' + css + '</style>' +
      '<div class="pill">' +
        '<div class="row main"><span class="dot"></span><span>Recording</span><span class="count"></span>' +
          '<button class="done" type="button">Done</button>' +
          '<button class="x" type="button" title="Throw away this recording">\\u00d7</button></div>' +
        '<div class="row confirm hidden"><span>Throw away this recording?</span>' +
          '<button class="danger" type="button">Delete</button>' +
          '<button class="plain" type="button">Keep recording</button></div>' +
        '<div class="row saving hidden"><span class="dot"></span><span class="saving-text">Finishing\\u2026</span></div>' +
      '</div>';
    mainRow = root.querySelector('.main');
    confirmRow = root.querySelector('.confirm');
    savingRow = root.querySelector('.saving');
    countEl = root.querySelector('.count');
    setCount(count);
    root.querySelector('.done').addEventListener('click', () => { show(savingRow); send({ type: 'done' }); });
    root.querySelector('.x').addEventListener('click', () => show(confirmRow));
    root.querySelector('.plain').addEventListener('click', () => show(mainRow));
    root.querySelector('.danger').addEventListener('click', () => {
      show(savingRow); root.querySelector('.saving-text').textContent = 'Deleting workflow\\u2026'; send({ type: 'discard' });
    });
    // Keep clicks on the pill from reaching the site's own handlers
    // (e.g. "click outside closes the menu").
    for (const t of ['click', 'mousedown', 'mouseup', 'pointerdown', 'pointerup']) {
      root.addEventListener(t, (e) => e.stopPropagation());
    }
  }

  function mount() {
    if (!document.body) return;
    if (!host) build();
    if (!host.isConnected) document.documentElement.appendChild(host);
    // Re-enter the top layer if something (a re-render, a light-dismiss)
    // closed it. A site modal opened later can still sit above the pill.
    try {
      if (!host.matches(':popover-open')) host.showPopover();
    } catch {}
  }
  document.addEventListener('DOMContentLoaded', mount);
  // Single-page apps sometimes replace the whole document body.
  setInterval(mount, 1000);
  mount();
  send({ type: 'hello' }).then((r) => { if (r && typeof r.count === 'number') setCount(r.count); }).catch(() => {});
})();`;
