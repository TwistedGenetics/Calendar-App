// Accessibility audits for the end-to-end harness (ISS-061). No dependencies: the checks
// run inside the page (page.evaluate) or on Playwright's aria snapshot, so the same code
// runs under Chromium and WebKit.
//
//   auditNames(page)       every interactive element has an accessible name (aria snapshot)
//   auditStructure(page)   one main landmark, an h1, no skipped heading levels
//   auditMotion(page)      with prefers-reduced-motion: reduce, nothing animates or transitions
//   auditContrast(page)    WCAG AA contrast of every visible text node, from computed styles
//   focusInfo(page)        what has focus, and whether a focus indicator is drawn
//
// Each returns plain data; scripts/e2e.mjs turns it into checks and test-results/a11y-report.json.

/** Roles a user operates; each needs an accessible name (WCAG 4.1.2). */
const INTERACTIVE = ['button', 'link', 'textbox', 'searchbox', 'checkbox', 'radio', 'switch', 'combobox', 'listbox', 'slider', 'spinbutton', 'menuitem', 'menuitemcheckbox', 'menuitemradio', 'tab', 'option', 'treeitem'];
const UNNAMED = new RegExp(`^\\s*- (${INTERACTIVE.join('|')})(\\s*\\[[^\\]]*\\])*\\s*:?\\s*$`);

/** Interactive elements without an accessible name, from Playwright's aria snapshot (lines quoted for the report). */
export async function auditNames(page) {
  const snapshot = await page.locator('body').ariaSnapshot();
  const unnamed = snapshot.split('\n').filter((line) => UNNAMED.test(line)).map((l) => l.trim());
  // Where they are: a DOM-side approximation of the accessible name, only to point at a selector.
  const candidates = unnamed.length ? await page.evaluate(unnamedCandidatesInPage) : [];
  return { unnamed, candidates };
}

function unnamedCandidatesInPage() {
  const sel = 'button, a[href], input:not([type=hidden]), select, textarea, [role=button], [role=link], [role=switch], [role=checkbox], [role=tab], [role=menuitem], [role=option]';
  const path = (el) => {
    const parts = [];
    for (let e = el; e && e !== document.body && parts.length < 4; e = e.parentElement) {
      parts.unshift(e.id ? `#${e.id}` : `${e.tagName.toLowerCase()}${[...e.classList].slice(0, 2).map((c) => `.${c}`).join('')}`);
      if (e.id) break;
    }
    return parts.join(' > ');
  };
  const text = (el) => (el.getAttribute('aria-label') || el.getAttribute('title') || el.getAttribute('alt') || el.textContent || '').trim();
  return [...document.querySelectorAll(sel)]
    .filter((el) => el.checkVisibility?.() !== false && !el.closest('[aria-hidden="true"], [inert]'))
    .filter((el) => {
      const by = el.getAttribute('aria-labelledby');
      if (by && by.split(/\s+/).some((id) => document.getElementById(id)?.textContent?.trim())) return false;
      if (el.labels?.length && [...el.labels].some((l) => l.textContent.trim())) return false;
      if (text(el)) return false;
      return ![...el.querySelectorAll('img[alt], svg title')].some((x) => (x.getAttribute('alt') ?? x.textContent ?? '').trim());
    })
    .map(path);
}

/** Landmarks and headings of the current screen. */
export function auditStructure(page) {
  return page.evaluate(() => {
    const visible = (el) => el.checkVisibility?.() !== false && el.getClientRects().length > 0;
    const scope = document.querySelector('dialog[open], [role=dialog][aria-modal=true]') ?? document.body;
    const mains = [...document.querySelectorAll('main, [role=main]')].filter(visible);
    const headings = [...scope.querySelectorAll('h1, h2, h3, h4, h5, h6, [role=heading]')]
      .filter((h) => visible(h) || h.classList.contains('sr-only'))
      .map((h) => ({ level: h.getAttribute('aria-level') ? Number(h.getAttribute('aria-level')) : Number(h.tagName[1]), text: h.textContent.trim().slice(0, 50) }));
    const issues = [];
    if (mains.length !== 1) issues.push(`${mains.length} main landmarks (expected 1)`);
    if (scope === document.body && !headings.some((h) => h.level === 1)) issues.push('no h1');
    for (let i = 1; i < headings.length; i++) {
      if (headings[i].level > headings[i - 1].level + 1) issues.push(`heading level skips from h${headings[i - 1].level} "${headings[i - 1].text}" to h${headings[i].level} "${headings[i].text}"`);
    }
    return { mains: mains.length, headings, issues, dialog: scope !== document.body };
  });
}

/** With reduced motion requested, report elements that still animate, transition or scroll smoothly. */
export function auditMotion(page) {
  return page.evaluate(() => {
    const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
    const seconds = (list) => Math.max(0, ...list.split(',').map((v) => (v.trim().endsWith('ms') ? parseFloat(v) / 1000 : parseFloat(v)) || 0));
    const moving = [];
    for (const el of document.querySelectorAll('*')) {
      const cs = getComputedStyle(el);
      const anim = cs.animationName !== 'none' && seconds(cs.animationDuration) > 0.02;
      const trans = seconds(cs.transitionDuration) > 0.02;
      const smooth = cs.scrollBehavior === 'smooth';
      if (anim || trans || smooth) moving.push(`${el.tagName.toLowerCase()}${[...el.classList].slice(0, 2).map((c) => `.${c}`).join('')}: ${anim ? `animation ${cs.animationName} ${cs.animationDuration}` : trans ? `transition ${cs.transitionDuration}` : 'smooth scrolling'}`);
    }
    return { reduce, moving: [...new Set(moving)] };
  });
}

/**
 * WCAG 2.2 AA contrast (1.4.3) of every visible text node, from computed styles.
 * Background: the element's and its ancestors' background colours composited (with
 * alpha) over the page; a gradient counts as each of its colour stops (worst case).
 * Exempt: disabled controls, hidden or screen-reader-only text, text inside SVG images
 * (the synthetic rota "photos"), and content behind an open modal dialog.
 */
export function auditContrast(page) {
  return page.evaluate(contrastInPage);
}

function contrastInPage() {
  const parse = (c) => {
    if (!c || c === 'transparent') return { r: 0, g: 0, b: 0, a: 0 };
    let m = /^rgba?\(([^)]+)\)$/.exec(c);
    if (m) {
      const t = m[1].split(/[\s,/]+/).filter(Boolean);
      const ch = (x) => (x.endsWith('%') ? (parseFloat(x) / 100) * 255 : Number(x));
      const alpha = t[3] === undefined ? 1 : t[3].endsWith('%') ? parseFloat(t[3]) / 100 : Number(t[3]);
      return { r: ch(t[0]), g: ch(t[1]), b: ch(t[2]), a: alpha };
    }
    m = /^color\(srgb ([^)]+)\)$/.exec(c);
    if (m) {
      const [rgb, alpha] = m[1].split('/');
      const p = rgb.trim().split(/\s+/).map(Number);
      return { r: p[0] * 255, g: p[1] * 255, b: p[2] * 255, a: alpha === undefined ? 1 : Number(alpha) };
    }
    return null;
  };
  const colorsIn = (image) => [...image.matchAll(/(rgba?\([^)]+\)|color\(srgb [^)]+\))/g)].map((x) => parse(x[1])).filter(Boolean);
  const over = (top, bottom) => {
    const a = top.a + bottom.a * (1 - top.a);
    if (a === 0) return { r: 0, g: 0, b: 0, a: 0 };
    const ch = (k) => (top[k] * top.a + bottom[k] * bottom.a * (1 - top.a)) / a;
    return { r: ch('r'), g: ch('g'), b: ch('b'), a };
  };
  const lum = (c) => {
    const f = (v) => {
      const s = v / 255;
      return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    };
    return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b);
  };
  const ratio = (a, b) => {
    const [l1, l2] = [lum(a), lum(b)].sort((x, y) => y - x);
    return (l1 + 0.05) / (l2 + 0.05);
  };
  const hex = (c) => `#${[c.r, c.g, c.b].map((v) => Math.round(v).toString(16).padStart(2, '0')).join('')}${c.a < 1 ? `/${c.a.toFixed(2)}` : ''}`;
  const path = (el) => {
    const parts = [];
    for (let e = el; e && e !== document.body && parts.length < 4; e = e.parentElement) {
      parts.unshift(e.id ? `#${e.id}` : `${e.tagName.toLowerCase()}${[...e.classList].slice(0, 2).map((c) => `.${c}`).join('')}`);
      if (e.id) break;
    }
    return parts.join(' > ');
  };
  /** Candidate backgrounds behind `el` (several when a gradient is involved). */
  const backgrounds = (el) => {
    const layers = [];
    for (let e = el; e; e = e.parentElement) {
      const cs = getComputedStyle(e);
      const bg = parse(cs.backgroundColor);
      const stops = cs.backgroundImage && cs.backgroundImage !== 'none' ? colorsIn(cs.backgroundImage) : [];
      if (stops.length) layers.push(stops);
      if (bg && bg.a > 0) layers.push([bg]);
      if (bg && bg.a >= 1 && !stops.length) break;
    }
    let bases = [{ r: 255, g: 255, b: 255, a: 1 }];
    for (const layer of layers.reverse()) {
      const next = [];
      for (const base of bases) for (const c of layer) next.push(over(c, base));
      bases = next.slice(0, 64);
    }
    return bases;
  };
  const modal = document.querySelector('dialog[open]:modal, [role=dialog][aria-modal=true]');
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  const seen = new Map();
  let checked = 0;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const text = node.textContent.replace(/\s+/g, ' ').trim();
    if (!text) continue;
    const el = node.parentElement;
    if (!el || el.closest('script, style, noscript, svg, [aria-hidden="true"], .sr-only')) continue;
    if (modal && !modal.contains(el)) continue;
    if (el.closest('button:disabled, input:disabled, select:disabled, textarea:disabled, fieldset:disabled, [aria-disabled="true"]')) continue;
    if (el.checkVisibility && !el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) continue;
    const range = document.createRange();
    range.selectNodeContents(node);
    const rect = range.getBoundingClientRect();
    if (rect.width < 2 || rect.height < 2) continue;
    const cs = getComputedStyle(el);
    const fg0 = parse(cs.color);
    if (!fg0) continue;
    let opacity = 1;
    for (let e = el; e; e = e.parentElement) opacity *= Number(getComputedStyle(e).opacity);
    const size = parseFloat(cs.fontSize);
    const weight = Number(cs.fontWeight) || 400;
    const large = size >= 24 || (size >= 18.66 && weight >= 700);
    const required = large ? 3 : 4.5;
    let worst = Infinity;
    let worstBg = null;
    for (const bg of backgrounds(el)) {
      const fg = over({ ...fg0, a: fg0.a * opacity }, bg);
      const r = ratio(fg, bg);
      if (r < worst) {
        worst = r;
        worstBg = bg;
      }
    }
    checked++;
    if (worst + 1e-9 >= required) continue;
    const key = `${path(el)}|${cs.color}|${hex(worstBg)}`;
    const prev = seen.get(key);
    if (prev) {
      prev.count++;
      continue;
    }
    seen.set(key, { selector: path(el), text: text.slice(0, 40), ratio: Math.round(worst * 100) / 100, required, fg: hex(fg0), bg: hex(worstBg), fontSize: size, fontWeight: weight, opacity: Math.round(opacity * 100) / 100, box: [Math.round(rect.x), Math.round(rect.y), Math.round(rect.width), Math.round(rect.height)], count: 1 });
  }
  return { checked, failures: [...seen.values()] };
}

/**
 * Second opinion for a contrast failure, from the screenshot: the most common colour in the
 * text box (the background) against the text colour. Computed styles cannot see siblings
 * painted behind the text; pixels can.
 */
export function pixelBackground(png, box, decodePng) {
  const img = decodePng(png);
  const [x0, y0, w, h] = box;
  const counts = new Map();
  for (let y = Math.max(0, y0); y < Math.min(img.height, y0 + h); y++) {
    for (let x = Math.max(0, x0); x < Math.min(img.width, x0 + w); x++) {
      const i = (y * img.width + x) * 4;
      const key = (img.data[i] << 16) | (img.data[i + 1] << 8) | img.data[i + 2];
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
  }
  let best = 0;
  let n = -1;
  for (const [k, c] of counts) if (c > n) [best, n] = [k, c];
  return `#${best.toString(16).padStart(6, '0')}`;
}

/** WCAG relative-luminance contrast of two #rrggbb colours (for the pixel second opinion). */
export function contrastOfHex(a, b) {
  const lum = (h) => {
    const v = [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255).map((s) => (s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4));
    return 0.2126 * v[0] + 0.7152 * v[1] + 0.0722 * v[2];
  };
  const [l1, l2] = [lum(a), lum(b)].sort((x, y) => y - x);
  return Math.round(((l1 + 0.05) / (l2 + 0.05)) * 100) / 100;
}

/**
 * The focused element, and whether it draws a visible focus indicator (outline or box-shadow).
 * Finite animations (a sheet fading in, 0.01 ms under reduced motion) finish first, so an
 * element is judged as the user sees it, not in the frame before it appears.
 */
export function focusInfo(page) {
  return page.evaluate(async () => {
    await Promise.all(document.getAnimations().filter((a) => a.effect?.getComputedTiming().endTime !== Infinity).map((a) => a.finished.catch(() => undefined)));
    const el = document.activeElement;
    if (!el || el === document.body) return { tag: 'body', label: '', visible: false, indicator: false };
    const cs = getComputedStyle(el);
    const outline = cs.outlineStyle !== 'none' && parseFloat(cs.outlineWidth) > 0;
    const shadow = cs.boxShadow && cs.boxShadow !== 'none';
    const rect = el.getBoundingClientRect();
    const visible = rect.width > 2 && rect.height > 2 && el.checkVisibility?.({ checkOpacity: true, checkVisibilityCSS: true }) !== false;
    const label = (el.getAttribute('aria-label') || el.textContent || el.getAttribute('placeholder') || el.id || '').replace(/\s+/g, ' ').trim().slice(0, 40);
    const path = [];
    for (let e = el; e && e !== document.body && path.length < 3; e = e.parentElement) path.unshift(`${e.tagName.toLowerCase()}${[...e.classList].slice(0, 2).map((c) => `.${c}`).join('')}`);
    return { tag: el.tagName.toLowerCase(), label, selector: path.join(' > '), visible, indicator: outline || shadow, inDialog: !!el.closest('dialog[open], [role=dialog][aria-modal=true]') };
  });
}
