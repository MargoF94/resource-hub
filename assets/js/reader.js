// Reader conversion that keeps what the page's styling means.
//
// Many sites draw headings, bold text, code and note/warning panels with CSS classes instead of tags.
// toReader() (importer.js) strips all classes and styles, so those turn into plain text. toReaderAsync()
// first lays the page out in an invisible sandboxed frame (scripts stay blocked), then rebuilds the article
// from what is actually shown:
//   - text that is displayed larger than the body text becomes <h2>-<h4> (real <h1>-<h6> are kept)
//   - bold / italic / monospace / struck / highlighted runs become <strong> / <em> / <code> / <s> / <mark>
//   - note, info and warning panels become <aside data-tone="…">
//   - open shadow DOM (saved by SingleFile as declarative shadow roots) is read as the page shows it
// If anything goes wrong it falls back to toReader().
import { findArticle, tidyArticle, wrapReader, toReader } from './importer.js';

const RENDER_TIMEOUT = 6000;
const SKIP = new Set(['SCRIPT', 'STYLE', 'LINK', 'META', 'NOSCRIPT', 'TEMPLATE', 'IFRAME', 'FRAME', 'OBJECT', 'EMBED', 'BUTTON',
  'NAV', 'FORM', 'SELECT', 'TEXTAREA', 'OPTION', 'CANVAS', 'VIDEO', 'AUDIO', 'SOURCE', 'TRACK', 'MAP', 'DIALOG', 'HEAD', 'TITLE', 'BASE']);
// Tags kept as they are (attributes are filtered). B/I/STRIKE are normalized.
const KEEP = {
  P: 'p', H1: 'h1', H2: 'h2', H3: 'h3', H4: 'h4', H5: 'h5', H6: 'h6', UL: 'ul', OL: 'ol', LI: 'li', DL: 'dl', DT: 'dt', DD: 'dd',
  TABLE: 'table', THEAD: 'thead', TBODY: 'tbody', TFOOT: 'tfoot', TR: 'tr', TH: 'th', TD: 'td', CAPTION: 'caption',
  BLOCKQUOTE: 'blockquote', FIGURE: 'figure', FIGCAPTION: 'figcaption', DETAILS: 'details', SUMMARY: 'summary', ASIDE: 'aside',
  A: 'a', STRONG: 'strong', B: 'strong', EM: 'em', I: 'em', U: 'u', S: 's', STRIKE: 's', DEL: 'del', INS: 'ins', MARK: 'mark',
  SUB: 'sub', SUP: 'sup', CODE: 'code', KBD: 'kbd', SAMP: 'samp', Q: 'q', CITE: 'cite', ABBR: 'abbr', SMALL: 'small', TIME: 'time',
};
const PHRASING = new Set(['p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'dt', 'summary', 'caption', 'figcaption', 'a', 'strong', 'em', 'u', 's',
  'del', 'ins', 'mark', 'sub', 'sup', 'code', 'kbd', 'samp', 'q', 'cite', 'abbr', 'small', 'time']);
const BLOCK_TAGS = /^(ADDRESS|ARTICLE|ASIDE|BLOCKQUOTE|DETAILS|DD|DIV|DL|DT|FIELDSET|FIGCAPTION|FIGURE|FOOTER|H[1-6]|HEADER|HGROUP|HR|LI|MAIN|OL|P|PRE|SECTION|TABLE|UL|SUMMARY|TR|TD|TH|TBODY|THEAD|TFOOT|CAPTION)$/;
const UI_ROLES = /^(tooltip|menu|menubar|dialog|alertdialog|toolbar|navigation|search|banner|contentinfo)$/;
const UI_CLASS = /(^|[\s_-])(tooltip|popover|popup|modal|dropdown|toast|sr-only|visually-hidden|screen-reader)/i;
const PANEL_CLASS = /(^|[\s_-])(panel|callout|admonition|alert|notice|note|tip|warning|caution|info|information|important|hint|success|error|danger)([\s_-]|$)/i;

const weightOf = (s) => parseInt(s.fontWeight, 10) || 400;
const isMono = (s) => /mono|courier|consolas|menlo|monaco|sfmono/i.test(s.fontFamily);
const alphaOf = (c) => { const m = /rgba?\(([^)]+)\)/.exec(c || ''); if (!m) return 0; const p = m[1].split(/[\s,/]+/).filter(Boolean); return p.length > 3 ? parseFloat(p[3]) : 1; };
const hasBg = (s) => alphaOf(s.backgroundColor) > 0.15;
const clsOf = (el) => (typeof el.className === 'string' ? el.className : el.getAttribute?.('class') || '');

/** Lays `html` out in an invisible frame and returns a Reader document; falls back to toReader(). */
export async function toReaderAsync(html) {
  let f;
  try {
    f = document.createElement('iframe');
    f.setAttribute('sandbox', 'allow-same-origin');   // never allow-scripts: page scripts must not run
    f.setAttribute('aria-hidden', 'true'); f.tabIndex = -1;
    f.style.cssText = 'position:fixed;left:-20000px;top:0;width:1100px;height:900px;border:0;opacity:0;pointer-events:none';
    document.body.append(f);
    const src = html.replace(/<meta[^>]+http-equiv\s*=\s*["']?refresh[^>]*>/gi, '');
    await new Promise((resolve) => {
      const t = setTimeout(resolve, RENDER_TIMEOUT);   // slow images or fonts: work with what is laid out
      f.onload = () => { clearTimeout(t); resolve(); };
      f.srcdoc = src;
    });
    const doc = f.contentDocument;
    if (!doc?.body || doc.URL !== 'about:srcdoc') throw new Error('page did not render');
    const article = rebuild(doc);
    return article ? wrapReader(article.innerHTML) : toReader(html);
  } catch (e) {
    console.warn('Reader: falling back to the simple conversion', e);
    return toReader(html);
  } finally {
    f?.remove();
  }
}

function rebuild(doc) {
  const win = doc.defaultView;
  const css = (el) => win.getComputedStyle(el);
  const root = findArticle(doc);
  const atBody = root === doc.body;
  const out = document.implementation.createHTMLDocument('');   // inert: nothing in it loads
  const mk = (tag) => out.createElement(tag);

  const kids = (el) => {
    if (el.shadowRoot) return [...el.shadowRoot.childNodes];
    if (el.tagName === 'SLOT') { const a = el.assignedNodes({ flatten: true }); return a.length ? a : [...el.childNodes]; }
    return [...el.childNodes];
  };
  const isBlockish = (el, s = css(el)) => (s.display === 'none' ? BLOCK_TAGS.test(el.tagName) : !s.display.startsWith('inline') && s.display !== 'contents');
  const hasBlockChild = (el) => kids(el).some((c) => c.nodeType === 1 && !SKIP.has(c.tagName) && c.tagName !== 'BR' && (isBlockish(c) || (css(c).display === 'contents' && hasBlockChild(c))));

  // Body text size: the size most characters in the article are set in (headings and code excluded).
  const sizes = new Map();
  const tw = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let t = tw.nextNode(); t; t = tw.nextNode()) {
    const n = t.data.trim().length; const p = t.parentElement;
    if (!n || !p || p.closest('h1,h2,h3,h4,h5,h6,pre,code,script,style')) continue;
    const k = parseFloat(css(p).fontSize); sizes.set(k, (sizes.get(k) || 0) + n);
  }
  const base = [...sizes].sort((a, b) => b[1] - a[1])[0]?.[0] || 16;

  /** Size and weight most of the element's text is shown in. */
  function dominant(el) {
    const runs = new Map(); const w = doc.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let t = w.nextNode(); t; t = w.nextNode()) {
      const n = t.data.trim().length; if (!n || !t.parentElement) continue;
      const s = css(t.parentElement); const k = `${parseFloat(s.fontSize)}|${weightOf(s)}`;
      runs.set(k, (runs.get(k) || 0) + n);
    }
    const top = [...runs].sort((a, b) => b[1] - a[1])[0];
    if (!top) return null;
    const [size, weight] = top[0].split('|').map(Number);
    return { size, weight };
  }
  /** 2-4 when a block without block children looks like a heading, else 0. */
  function headingLevel(el) {
    if (el.closest('li,td,th,table,pre,figcaption,blockquote,summary,dt,dd') || hasBlockChild(el)) return 0;
    const text = el.textContent.replace(/\s+/g, ' ').trim();
    if (!text || text.length > 120) return 0;
    const d = dominant(el); if (!d) return 0;
    const r = d.size / base;
    if (r >= 1.6) return 2;
    if (r >= 1.25 && (d.weight >= 500 || text.length <= 60)) return 3;
    if (r >= 1.1 && d.weight >= 600 && text.length <= 100) return 4;
    return 0;
  }
  function panelTone(el, s) {
    const t = el.getAttribute('data-panel-type');
    if (t) return /^[a-z-]{1,20}$/i.test(t) ? t.toLowerCase() : 'info';
    if (el.getAttribute('role') === 'note') return 'note';
    const cls = clsOf(el);
    if (!PANEL_CLASS.test(cls) || (!hasBg(s) && parseFloat(s.borderLeftWidth) < 2)) return '';
    const m = cls.toLowerCase();
    return /warn|caution|important/.test(m) ? 'warning' : /error|danger/.test(m) ? 'error' : /success|tip|hint/.test(m) ? 'success' : /note/.test(m) ? 'note' : 'info';
  }
  const ctxOf = (s, extra = {}) => ({ weight: weightOf(s), italic: s.fontStyle === 'italic', mono: isMono(s), strike: /line-through/.test(s.textDecorationLine), under: /underline/.test(s.textDecorationLine), mark: false, inline: false, panel: false, ...extra });

  function copyAttrs(src, dst) {
    const tag = dst.tagName;
    const keep = (name, value) => { if (value != null && value !== '') dst.setAttribute(name, value); };
    if (tag === 'A') {
      const raw = src.getAttribute('href') || '';
      const href = raw.startsWith('#') ? raw : src.href;
      if (/^(https?:|mailto:|#)/i.test(href || '')) keep('href', href);
      keep('title', src.getAttribute('title'));
    } else if (tag === 'TD' || tag === 'TH') { keep('colspan', src.getAttribute('colspan')); keep('rowspan', src.getAttribute('rowspan')); }
    else if (tag === 'OL') { keep('start', src.getAttribute('start')); keep('type', src.getAttribute('type')); if (src.hasAttribute('reversed')) dst.setAttribute('reversed', ''); }
    else if (tag === 'LI') keep('value', src.getAttribute('value'));
    else if (tag === 'TIME') keep('datetime', src.getAttribute('datetime'));
    else if (tag === 'ABBR') keep('title', src.getAttribute('title'));
    else if (tag === 'DETAILS' && src.open) dst.setAttribute('open', '');
    if (/^H[1-6]$/.test(tag) && src.id && /^[\w\-.:% -￿]{1,200}$/.test(src.id)) dst.id = src.id;   // keeps "#section" links working
  }
  function image(el, o) {
    const r = el.getBoundingClientRect();
    if ((el.naturalWidth || r.width) <= 2 && (el.naturalHeight || r.height) <= 2) return;   // tracking pixels
    const src = el.currentSrc || el.src || '';
    if (!/^(https?:|data:image\/)/i.test(src)) return;
    const img = mk('img'); img.setAttribute('src', src);
    for (const a of ['alt', 'width', 'height', 'title']) if (el.getAttribute(a)) img.setAttribute(a, el.getAttribute(a));
    o.append(img);
  }
  function svg(el, o) {
    const r = el.getBoundingClientRect();
    if (r.width < 48 || r.height < 24) return;   // icons
    const c = out.importNode(el, true);
    c.querySelectorAll('script,foreignObject').forEach((x) => x.remove());
    [c, ...c.querySelectorAll('*')].forEach((x) => [...x.attributes].forEach((a) => { if (/^on/i.test(a.name) || /^\s*javascript:/i.test(a.value)) x.removeAttribute(a.name); }));
    o.append(c);
  }

  /** Children of a block: runs of inline content become paragraphs, blocks are converted on their own. */
  function flow(el, o, ctx) {
    if (ctx.inline) { kids(el).forEach((c) => walk(c, o, ctx)); return; }
    let p = null;
    const flush = () => { if (p && p.textContent.trim() || p?.querySelector('img,svg')) o.append(p); p = null; };
    for (const c of kids(el)) {
      const inlineNode = c.nodeType === 3 || (c.nodeType === 1 && !SKIP.has(c.tagName) && c.tagName !== 'BR' && !isBlockish(c) && !hasBlockChild(c));
      if (inlineNode) { p ||= mk('p'); walk(c, p, { ...ctx, inline: true }); }
      else if (c.nodeType === 1 && c.tagName === 'BR' && p) p.append(mk('br'));
      else { flush(); walk(c, o, ctx); }
    }
    flush();
  }

  function walk(node, o, ctx) {
    if (node.nodeType === 3) { o.append(out.createTextNode(node.data)); return; }
    if (node.nodeType !== 1) return;
    const el = node; const tag = el.tagName;
    if (tag === 'INPUT') { if (el.type === 'checkbox') o.append(out.createTextNode(el.checked ? '☑ ' : '☐ ')); return; }
    if (SKIP.has(tag)) return;
    if (el.hasAttribute('hidden') || el.getAttribute('aria-hidden') === 'true' || UI_ROLES.test(el.getAttribute('role') || '')) return;
    if (atBody && (tag === 'HEADER' || tag === 'FOOTER') && !el.closest('article,main,[role=main]')) return;   // site chrome
    const s = css(el);
    if (s.display !== 'none') {
      const r = el.getBoundingClientRect();
      if (s.position === 'absolute' && (r.width <= 1 || r.height <= 1)) return;   // screen-reader-only text
    } else if (UI_CLASS.test(clsOf(el))) return;
    const emoji = el.getAttribute('data-emoji-text');
    if (emoji) { o.append(out.createTextNode(emoji)); return; }
    if (tag === 'IMG') { image(el, o); return; }
    if (tag === 'SVG' || tag === 'svg') { svg(el, o); return; }
    if (tag === 'BR') { o.append(mk('br')); return; }
    if (tag === 'HR') { o.append(mk('hr')); return; }
    if (tag === 'PICTURE') { const img = el.querySelector('img'); if (img) image(img, o); return; }
    if (s.display === 'contents' && !KEEP[tag]) { kids(el).forEach((c) => walk(c, o, ctx)); return; }

    const block = isBlockish(el, s);
    // Code blocks: <pre>, or any monospace block that keeps its line breaks.
    if (tag === 'PRE' || (block && isMono(s) && /^pre/.test(s.whiteSpace) && !hasBlockChild(el))) {
      if (ctx.inline) { const c = mk('code'); c.textContent = el.textContent; o.append(c); return; }
      const pre = mk('pre'); const code = el.querySelector('code');
      pre.textContent = (code || el).textContent.replace(/\n$/, ''); o.append(pre); return;
    }
    const roleLevel = el.getAttribute('role') === 'heading' ? Math.min(6, Math.max(1, parseInt(el.getAttribute('aria-level'), 10) || 2)) : 0;
    let outTag = roleLevel ? `h${roleLevel}` : KEEP[tag] || '';
    if ((!outTag || outTag === 'p') && block && !ctx.inline) { const lvl = headingLevel(el); if (lvl) outTag = `h${lvl}`; }
    if (!outTag && block && !ctx.inline && !ctx.panel) { const tone = panelTone(el, s); if (tone) { const a = mk('aside'); a.setAttribute('data-tone', tone); flow(el, a, ctxOf(s, { panel: true })); if (a.textContent.trim()) o.append(a); return; } }

    if (outTag) {
      if (ctx.inline && !PHRASING.has(outTag)) {   // a block inside a paragraph: keep its text on a new line
        if (o.textContent.trim()) o.append(mk('br'));
        kids(el).forEach((c) => walk(c, o, ctx)); return;
      }
      const e = mk(outTag); copyAttrs(el, e); o.append(e);
      const inner = PHRASING.has(outTag);
      const next = ctxOf(s, { inline: inner, panel: ctx.panel || outTag === 'aside' });
      if (/^h\d$/.test(outTag)) next.weight = 700;   // no <strong> inside headings
      if (inner || /^(ul|ol|dl|table|thead|tbody|tfoot|tr)$/.test(outTag)) kids(el).forEach((c) => walk(c, e, next));
      else flow(el, e, next);
      return;
    }
    if (block) {   // non-semantic block (div, section, …)
      if (ctx.inline) { if (o.textContent.trim()) o.append(mk('br')); kids(el).forEach((c) => walk(c, o, ctx)); return; }
      if (hasBlockChild(el)) { flow(el, o, ctx); return; }
      const p = mk('p'); flow(el, p, ctxOf(s, { inline: true, panel: ctx.panel }));
      if (p.textContent.trim() || p.querySelector('img,svg')) o.append(p);
      return;
    }
    // An inline element wrapping blocks (e.g. a custom element with a shadow root): treat it as a block.
    if (!ctx.inline && hasBlockChild(el)) { flow(el, o, ctx); return; }
    // Non-semantic inline (span, font, …): keep what its style says.
    let target = o; const next = { ...ctx };
    const wrap = (t) => { const w = mk(t); target.append(w); target = w; };
    const w = weightOf(s); const deco = s.textDecorationLine || '';
    if (w >= 600 && ctx.weight < 600) { wrap('strong'); next.weight = w; }
    if (s.fontStyle === 'italic' && !ctx.italic) { wrap('em'); next.italic = true; }
    if (isMono(s) && !ctx.mono) { wrap('code'); next.mono = true; }
    if (/line-through/.test(deco) && !ctx.strike) { wrap('s'); next.strike = true; }
    if (/underline/.test(deco) && !ctx.under && !el.closest('a')) { wrap('u'); next.under = true; }
    if (hasBg(s) && !ctx.mark && !next.mono && el.textContent.trim()) { wrap('mark'); next.mark = true; }
    kids(el).forEach((c) => walk(c, target, next));
    if (target !== o && !target.textContent.trim() && !target.querySelector('img,svg,br')) {   // drop empty wrappers
      let x = target; while (x !== o && x.parentNode && !x.textContent.trim()) { const p = x.parentNode; x.remove(); x = p; }
    }
  }

  const article = mk('article');
  flow(root, article, ctxOf(css(root)));
  tidyArticle(article);
  // Safety net: if the rebuild lost most of the text, use the simple conversion instead.
  const before = root.innerText?.replace(/\s+/g, '').length || 0;
  const after = article.textContent.replace(/\s+/g, '').length;
  if (before > 200 && after < before * 0.5) return null;
  return article;
}
