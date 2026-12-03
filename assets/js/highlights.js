// Highlights on saved pages. A highlight is stored as the quoted text plus a little context before and after it
// (like the W3C "text quote" selector), never as a change to the page file. When a page is shown, each quote is
// found again in the frame's text and wrapped in <mark>, so the same highlight appears in Original and Reader view.
const SKIP = 'script,style,noscript,template,textarea,select,option,svg,canvas,iframe,object';
const CONTEXT = 32;
const BLOCKS = 'p,div,li,h1,h2,h3,h4,h5,h6,td,th,blockquote,pre,section,article,dd,dt,figcaption,caption,header,footer,main,aside,nav,summary,tr,figure';
const isSpace = (c) => c === ' ' || c === '\n' || c === '\t' || c === '\r' || c === '\f' || c === ' ' || c === '　';
const accept = (n) => (n.parentElement && n.parentElement.closest(SKIP) ? 2 /* REJECT */ : 1 /* ACCEPT */);

/**
 * The document's visible-ish text with runs of whitespace collapsed to one space, plus a map from each character
 * back to its text node and offset. `dense` is the same text without any whitespace, for matching across views
 * whose line breaks differ.
 */
export function textIndex(doc) {
  const nodes = [];
  const map = [];        // two entries per character: node index, offset
  const parts = [];
  const dense = []; const denseMap = [];
  let len = 0; let prevSpace = true; let prevBlock = null;
  const w = doc.createTreeWalker(doc.body || doc.documentElement, 4 /* SHOW_TEXT */, { acceptNode: accept });
  for (let n = w.nextNode(); n; n = w.nextNode()) {
    const ni = nodes.length;
    // A new paragraph, cell or list item reads as a space, so quotes across blocks don't run words together.
    const block = n.parentElement && n.parentElement.closest(BLOCKS);
    if (prevBlock && block !== prevBlock && !prevSpace) { parts.push(' '); map.push(ni, 0); len++; prevSpace = true; }
    prevBlock = block;
    nodes.push({ node: n, base: len, prevSpace });
    const s = n.data;
    for (let k = 0; k < s.length; k++) {
      const c = s[k];
      if (isSpace(c)) { if (prevSpace) continue; parts.push(' '); prevSpace = true; }
      else { parts.push(c); prevSpace = false; dense.push(c); denseMap.push(len); }
      map.push(ni, k); len++;
    }
  }
  return { text: parts.join(''), nodes, map, dense: dense.join(''), denseMap, byNode: null };
}

/** Index in idx.text of a DOM boundary point. */
function position(idx, container, offset) {
  if (!idx.byNode) idx.byNode = new Map(idx.nodes.map((x, i) => [x.node, i]));
  const i = container.nodeType === 3 ? idx.byNode.get(container) : undefined;
  if (i !== undefined) {
    const { base, node } = idx.nodes[i]; let { prevSpace } = idx.nodes[i]; let count = 0;
    for (let k = 0; k < offset && k < node.data.length; k++) {
      if (isSpace(node.data[k])) { if (!prevSpace) { count++; prevSpace = true; } } else { count++; prevSpace = false; }
    }
    return base + count;
  }
  // An element boundary (or text we don't index): the start of the first indexed text node after it.
  const r = container.ownerDocument.createRange();
  r.setStart(container, offset);
  let lo = 0; let hi = idx.nodes.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (r.comparePoint(idx.nodes[mid].node, 0) < 0) lo = mid + 1; else hi = mid; }
  return lo < idx.nodes.length ? idx.nodes[lo].base : idx.text.length;
}

/** { quote, prefix, suffix, start, end } for a selected range, or null if it holds no text. */
export function describe(idx, range) {
  let start = position(idx, range.startContainer, range.startOffset);
  let end = position(idx, range.endContainer, range.endOffset);
  while (start < end && idx.text[start] === ' ') start++;
  while (end > start && idx.text[end - 1] === ' ') end--;
  if (end <= start) return null;
  return { quote: idx.text.slice(start, end), prefix: idx.text.slice(Math.max(0, start - CONTEXT), start), suffix: idx.text.slice(end, end + CONTEXT), start, end };
}

function occurrences(hay, needle, max = 200) {
  const out = [];
  for (let i = hay.indexOf(needle); i >= 0 && out.length < max; i = hay.indexOf(needle, i + 1)) out.push(i);
  return out;
}
const sharedEnd = (a, b) => { let k = 0; while (k < a.length && k < b.length && a[a.length - 1 - k] === b[b.length - 1 - k]) k++; return k; };
const sharedStart = (a, b) => { let k = 0; while (k < a.length && k < b.length && a[k] === b[k]) k++; return k; };

/** [start, end] in idx.text where a stored highlight is, or null when the text isn't on this page/view. */
export function locate(idx, h) {
  const q = String(h.quote || '').replace(/\s+/g, ' ').trim();
  if (!q) return null;
  let hits = occurrences(idx.text, q).map((i) => [i, i + q.length]);
  if (!hits.length) {   // line breaks differ between Original and Reader: match ignoring whitespace
    const dq = q.replace(/\s+/g, '');
    hits = occurrences(idx.dense, dq).map((i) => [idx.denseMap[i], idx.denseMap[i + dq.length - 1] + 1]);
  }
  if (hits.length <= 1) return hits[0] || null;
  let best = hits[0]; let score = -1;
  for (const [s, e] of hits) {
    const sc = sharedEnd(idx.text.slice(Math.max(0, s - CONTEXT), s), h.prefix || '') + sharedStart(idx.text.slice(e, e + CONTEXT), h.suffix || '');
    if (sc > score) { score = sc; best = [s, e]; }
  }
  return best;
}

/** DOM range for idx.text[start, end). */
export function toRange(doc, idx, start, end) {
  const r = doc.createRange();
  r.setStart(idx.nodes[idx.map[start * 2]].node, idx.map[start * 2 + 1]);
  r.setEnd(idx.nodes[idx.map[(end - 1) * 2]].node, idx.map[(end - 1) * 2 + 1] + 1);
  return r;
}

const STYLE = `mark[data-rh-hl]{background:rgba(255,212,0,.45)!important;color:inherit!important;border-radius:2px;padding:0 1px;cursor:pointer;-webkit-box-decoration-break:clone;box-decoration-break:clone}
mark[data-rh-hl][data-c=green]{background:rgba(52,199,89,.36)!important}
mark[data-rh-hl][data-c=blue]{background:rgba(64,156,255,.34)!important}
mark[data-rh-hl][data-c=pink]{background:rgba(255,92,168,.32)!important}
mark[data-rh-hl][data-note]{text-decoration:underline dotted;text-underline-offset:3px}
mark[data-rh-hl].rh-flash{outline:2px solid #579dff;outline-offset:2px}`;
function ensureStyle(doc) {
  if (doc.querySelector('style[data-rh-hl-style]')) return;
  const st = doc.createElement('style'); st.setAttribute('data-rh-hl-style', ''); st.textContent = STYLE;
  (doc.head || doc.documentElement).appendChild(st);
}
/** Applies colour and note of `h` to <mark> elements. */
export function decorate(m, h) {
  m.setAttribute('data-c', h.color || 'yellow');
  if (h.note) { m.setAttribute('title', h.note); m.setAttribute('data-note', '1'); } else { m.removeAttribute('title'); m.removeAttribute('data-note'); }
}

/** Wraps the text inside `range` in <mark data-rh-hl="id"> elements (one per text node). */
export function wrap(doc, range, h, id) {
  ensureStyle(doc);
  const root = range.commonAncestorContainer;
  const texts = [];
  if (root.nodeType === 3) texts.push(root);
  else {
    const w = doc.createTreeWalker(root, 4, { acceptNode: (n) => (accept(n) === 1 && range.intersectsNode(n) ? 1 : 2) });
    for (let n = w.nextNode(); n; n = w.nextNode()) texts.push(n);
  }
  // Work out every piece before changing the DOM: splitting and moving nodes would shift the live range.
  const pieces = texts.map((node) => ({ node, s: node === range.startContainer ? range.startOffset : 0, e: node === range.endContainer ? range.endOffset : node.data.length }))
    .filter((p) => p.e > p.s && (texts.length === 1 || p.node.data.slice(p.s, p.e).trim()));
  const marks = [];
  for (let { node, s, e } of pieces) {
    if (s > 0) { node = node.splitText(s); e -= s; }
    if (e < node.data.length) node.splitText(e);
    const m = doc.createElement('mark');
    m.setAttribute('data-rh-hl', id); decorate(m, h);
    node.parentNode.insertBefore(m, node); m.appendChild(node);
    marks.push(m);
  }
  return marks;
}
export function unwrap(doc, id) {
  doc.querySelectorAll(`mark[data-rh-hl="${id}"]`).forEach((m) => {
    const p = m.parentNode;
    while (m.firstChild) p.insertBefore(m.firstChild, m);
    m.remove(); p.normalize();
  });
}
/** Finds and marks every stored highlight; returns the ids that weren't found on this page or view. */
export function applyAll(doc, list, idOf) {
  const first = textIndex(doc);
  const spots = list.map((h, i) => ({ h, id: idOf(h, i), at: locate(first, h) }));
  const missing = [];
  for (const { h, id, at } of spots) {
    if (!at) { missing.push(id); continue; }
    const idx = textIndex(doc);   // wrapping splits text nodes; positions in the text stay the same
    wrap(doc, toRange(doc, idx, at[0], at[1]), h, id);
  }
  return missing;
}
