// Pages written in the hub ("New page" in Add resource). Such a page is an ordinary self-contained HTML file
// (node.importMode = 'authored') whose look comes from DOC_CSS, kept in <style data-rh-doc> inside the file.
// The page editor (main.js) uses the helpers below to insert Confluence-style building blocks: panels, expands,
// cards, tables, columns, a table of contents, status labels, buttons, code, dividers, images and emoji.
//
// Block helpers change the DOM directly (execCommand('insertHTML') rewrites or drops classed elements) and return
// an { undo, redo } operation for the editor's own undo stack (Picker.record in editor.js).
import { esc } from './util.js';

/* ---------- stylesheet ---------- */
// Icons are drawn with CSS masks so they take the panel's colour in light and dark mode.
const mask = (d) => `url("data:image/svg+xml,${encodeURIComponent(`<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16'><path fill-rule='evenodd' d='${d}'/></svg>`)}")`;
export const ICON_PATHS = {
  info: 'M8 0a8 8 0 1 0 0 16A8 8 0 0 0 8 0zM7 3.6h2v2H7zm0 3.2h2v5.6H7z',
  note: 'M2.6 1h10.8c.9 0 1.6.7 1.6 1.6v10.8c0 .9-.7 1.6-1.6 1.6H2.6c-.9 0-1.6-.7-1.6-1.6V2.6C1 1.7 1.7 1 2.6 1zM4 4.2v1.6h8V4.2zm0 3.1v1.6h8V7.3zm0 3.1V12h5v-1.6z',
  success: 'M8 0a8 8 0 1 0 0 16A8 8 0 0 0 8 0zM4.1 8.3l1.2-1.2L7 8.8l3.8-3.9L12 6.1 7 11.2z',
  warning: 'M8 .7l7.7 14.1H.3zM7.1 5.5h1.8v4.6H7.1zm0 5.7h1.8V13H7.1z',
  error: 'M8 0a8 8 0 1 0 0 16A8 8 0 0 0 8 0zM5.2 4.1L8 6.9l2.8-2.8 1.1 1.1L9.1 8l2.8 2.8-1.1 1.1L8 9.1l-2.8 2.8-1.1-1.1L6.9 8 4.1 5.2z',
  chevron: 'M5.5 3.1L10.4 8l-4.9 4.9-1.2-1.2L8 8 4.3 4.3z',
};
export const PANEL_TYPES = [['info', 'Info'], ['note', 'Note'], ['success', 'Success'], ['warning', 'Warning'], ['error', 'Error']];
export const STATUS_COLORS = [['grey', 'Grey'], ['blue', 'Blue'], ['green', 'Green'], ['yellow', 'Yellow'], ['red', 'Red'], ['purple', 'Purple']];
export const LAYOUTS = [['2-1', 'Wide + narrow'], ['1-1', 'Two equal'], ['1-2', 'Narrow + wide'], ['1-1-1', 'Three equal']];

const LIGHT = '--rh-bg:#fff;--rh-text:#172b4d;--rh-subtle:#44546f;--rh-muted:#626f86;--rh-border:#dcdfe4;--rh-link:#0c66e4;--rh-code:#f1f2f4;--rh-th:#f7f8f9;'
  + '--rh-info:#e9f2ff;--rh-info-i:#1d7afc;--rh-note:#f3f0ff;--rh-note-i:#8270db;--rh-success:#dcfff1;--rh-success-i:#22a06b;--rh-warning:#fff7d6;--rh-warning-i:#e56910;--rh-error:#ffeceb;--rh-error-i:#e2483d;'
  + '--rh-s-grey:#dcdfe4;--rh-s-grey-t:#44546f;--rh-s-blue:#cce0ff;--rh-s-blue-t:#0055cc;--rh-s-green:#baf3db;--rh-s-green-t:#216e4e;--rh-s-yellow:#f8e6a0;--rh-s-yellow-t:#7f5f01;--rh-s-red:#ffd5d2;--rh-s-red-t:#ae2e24;--rh-s-purple:#dfd8fd;--rh-s-purple-t:#5e4db2;'
  + '--rh-btn:#1f845a;--rh-btn-t:#fff';
const DARK = '--rh-bg:#1d2125;--rh-text:#dee4ea;--rh-subtle:#b6c2cf;--rh-muted:#8c9bab;--rh-border:#38414a;--rh-link:#579dff;--rh-code:#2c333a;--rh-th:#22272b;'
  + '--rh-info:#092957;--rh-info-i:#579dff;--rh-note:#2b273f;--rh-note-i:#9f8fef;--rh-success:#164b35;--rh-success-i:#4bce97;--rh-warning:#533f04;--rh-warning-i:#fea362;--rh-error:#5d1f1a;--rh-error-i:#f87168;'
  + '--rh-s-grey:#454f59;--rh-s-grey-t:#dee4ea;--rh-s-blue:#09326c;--rh-s-blue-t:#85b8ff;--rh-s-green:#164b35;--rh-s-green-t:#7ee2b8;--rh-s-yellow:#533f04;--rh-s-yellow-t:#f5cd47;--rh-s-red:#5d1f1a;--rh-s-red-t:#fd9891;--rh-s-purple:#352c63;--rh-s-purple-t:#b8acf6;'
  + '--rh-btn:#4bce97;--rh-btn-t:#1d2125';

// Typography is scoped to body.rh-doc (pages written here); the block classes also work when a block is inserted
// into an uploaded page. Dark colours apply only to body.rh-doc, so a block in an uploaded light page stays light.
const FIRST = '.rh-doc>:first-child,.rh-col>:first-child,.rh-panel>:first-child,.rh-expand-body>:first-child,.rh-table td>:first-child,.rh-table th>:first-child,.rh-doc td>:first-child,.rh-doc th>:first-child,.rh-doc li>:first-child';
export const DOC_CSS = `:root{${LIGHT}}
@media (prefers-color-scheme:dark){:root:not([data-theme=light]) body.rh-doc{${DARK};color-scheme:dark}}
:root[data-theme=dark] body.rh-doc{${DARK};color-scheme:dark}
body.rh-doc{box-sizing:border-box;max-width:960px;margin:0 auto;padding:6px 32px 48px;background:var(--rh-bg);color:var(--rh-text);font:16px/1.714 -apple-system,BlinkMacSystemFont,"Segoe UI",system-ui,Roboto,"Noto Sans","Helvetica Neue",Arial,"Hiragino Sans","Noto Sans JP",sans-serif,"Apple Color Emoji","Segoe UI Emoji","Noto Color Emoji";overflow-wrap:break-word;-webkit-font-smoothing:antialiased}
.rh-doc h1,.rh-doc h2,.rh-doc h3,.rh-doc h4,.rh-doc h5,.rh-doc h6{color:var(--rh-text);font-weight:600;line-height:1.25;letter-spacing:-.008em;margin:1.6em 0 .45em}
.rh-doc h1{font-size:1.75em}.rh-doc h2{font-size:1.45em}.rh-doc h3{font-size:1.2em}.rh-doc h4{font-size:1em}.rh-doc h5{font-size:.875em}.rh-doc h6{font-size:.8em;color:var(--rh-subtle)}
.rh-doc p{margin:.75em 0}
.rh-doc ul,.rh-doc ol{margin:.75em 0;padding-left:1.6em}
.rh-doc li{margin:.2em 0}.rh-doc li>p{margin:.2em 0}.rh-doc li>ul,.rh-doc li>ol{margin:.2em 0}
.rh-doc li.rh-task{list-style:none;position:relative}.rh-doc li.rh-task>.rh-check{position:absolute;left:-1.3em;user-select:none}
.rh-doc a{color:var(--rh-link);text-decoration:none}.rh-doc a:hover{text-decoration:underline}
.rh-doc strong,.rh-doc b{font-weight:700}
.rh-doc blockquote{margin:.75em 0;padding:0 0 0 16px;border-left:2px solid var(--rh-border);color:var(--rh-subtle)}
.rh-doc img{max-width:100%;height:auto;border-radius:3px}
.rh-doc :not(pre)>code{font:.875em/1.5 ui-monospace,SFMono-Regular,"SF Mono",Menlo,Consolas,monospace;background:var(--rh-code);border-radius:3px;padding:2px 4px;overflow-wrap:anywhere;-webkit-box-decoration-break:clone;box-decoration-break:clone}
.rh-doc pre,pre.rh-code{margin:.75em 0;padding:12px 16px;border-radius:3px;background:var(--rh-code);color:var(--rh-text);font:13.5px/1.6 ui-monospace,SFMono-Regular,"SF Mono",Menlo,Consolas,monospace;white-space:pre;overflow:auto;tab-size:4}
.rh-doc pre code,pre.rh-code code{font:inherit;background:none;padding:0}
.rh-doc hr,hr.rh-divider{border:0;height:2px;background:var(--rh-border);border-radius:1px;margin:1.6em 0}
.rh-doc table,table.rh-table{border-collapse:collapse;width:100%;margin:.75em 0;font-size:inherit}
.rh-doc th,.rh-doc td,.rh-table th,.rh-table td{border:1px solid var(--rh-border);padding:8px 10px;text-align:left;vertical-align:top;min-width:48px}
.rh-doc th,.rh-table th{background:var(--rh-th);font-weight:600}
table.rh-card th{background:transparent;padding:8px 12px}
table.rh-card td{padding:10px 12px}
table.rh-card th>h1,table.rh-card th>h2,table.rh-card th>h3,table.rh-card th>h4{margin:0}
${FIRST}{margin-top:0}
${FIRST.replace(/first-child/g, 'last-child')}{margin-bottom:0}
.rh-panel{position:relative;margin:.75em 0;padding:8px 16px 8px 44px;border-radius:3px;background:var(--rh-info);--rh-i:var(--rh-info-i);--rh-m:${mask(ICON_PATHS.info)}}
.rh-panel::before{content:"";position:absolute;left:14px;top:13px;width:18px;height:18px;background:var(--rh-i);-webkit-mask:var(--rh-m) center/contain no-repeat;mask:var(--rh-m) center/contain no-repeat}
.rh-panel>p,.rh-panel>ul,.rh-panel>ol{margin:.4em 0}
${PANEL_TYPES.map(([t]) => `.rh-panel[data-type=${t}]{background:var(--rh-${t});--rh-i:var(--rh-${t}-i);--rh-m:${mask(ICON_PATHS[t])}}`).join('\n')}
details.rh-expand{margin:.4em 0;padding:1px 8px;border:1px solid transparent;border-radius:4px}
details.rh-expand[open]{border-color:var(--rh-border);padding-bottom:8px}
details.rh-expand>summary{display:flex;align-items:center;gap:6px;list-style:none;cursor:pointer;padding:4px 0;font-size:.875em;line-height:1.5;color:var(--rh-subtle)}
details.rh-expand>summary::-webkit-details-marker{display:none}
details.rh-expand>summary::before{content:"";flex:none;width:16px;height:16px;background:currentColor;-webkit-mask:${mask(ICON_PATHS.chevron)} center/contain no-repeat;mask:${mask(ICON_PATHS.chevron)} center/contain no-repeat;transition:transform .15s}
details.rh-expand[open]>summary::before{transform:rotate(90deg)}
details.rh-expand>summary:hover{color:var(--rh-text)}
.rh-expand-body{padding:2px 4px 0 22px}
.rh-cols{display:grid;grid-template-columns:2fr 1fr;gap:32px;margin:1em 0}
.rh-cols[data-layout="1-1"]{grid-template-columns:1fr 1fr}
.rh-cols[data-layout="1-2"]{grid-template-columns:1fr 2fr}
.rh-cols[data-layout="1-1-1"]{grid-template-columns:1fr 1fr 1fr}
.rh-col{min-width:0}
@media (max-width:760px){.rh-cols,.rh-cols[data-layout]{grid-template-columns:1fr;gap:4px}}
nav.rh-toc{margin:.5em 0}
nav.rh-toc ul{list-style:none;margin:0;padding:0}
nav.rh-toc li{margin:.15em 0;line-height:1.5}
${[1, 2, 3].map((k) => `nav.rh-toc li[data-depth="${k}"]{padding-left:${k * 18}px}`).join('')}
.rh-status{display:inline-block;padding:0 4px;border-radius:3px;background:var(--rh-s-grey);color:var(--rh-s-grey-t);font-size:11px;font-weight:700;line-height:16px;letter-spacing:.02em;text-transform:uppercase;vertical-align:2px;white-space:nowrap}
${STATUS_COLORS.slice(1).map(([c]) => `.rh-status[data-color=${c}]{background:var(--rh-s-${c});color:var(--rh-s-${c}-t)}`).join('')}
a.rh-button{display:inline-block;padding:5px 18px;border-radius:999px;background:var(--rh-btn);color:var(--rh-btn-t)!important;font-weight:600;line-height:1.5;text-decoration:none!important}
a.rh-button:hover{filter:brightness(1.08)}
time.rh-date{padding:1px 5px;border-radius:3px;background:var(--rh-code);white-space:nowrap}
.rh-center{text-align:center}
@media (max-width:600px){body.rh-doc{padding:4px 16px 32px}}`;

/** Extra rule set that forces the light or dark colours (the page editor uses it for the hub's Light/Dark choice). */
export const docThemeCss = (mode) => (mode === 'dark' || mode === 'light'
  ? `body.rh-doc{${(mode === 'dark' ? DARK : LIGHT).replace(/;/g, '!important;')}!important;color-scheme:${mode}}` : '');

/** Shown only while editing (a data-rh-editor style, never saved). */
export const EDITOR_CSS = `.rh-col{outline:1px dashed rgba(128,140,160,.55);outline-offset:6px}
details.rh-expand{border-color:var(--rh-border,#dcdfe4)}
details>summary{cursor:text}
details[data-rh-closed]>summary::after{content:"collapsed";margin-left:8px;padding:0 5px;border-radius:3px;font-size:10px;line-height:16px;letter-spacing:.04em;text-transform:uppercase;background:rgba(128,140,160,.22)}
nav.rh-toc{outline:1px dashed rgba(128,140,160,.55);outline-offset:4px;cursor:default}
nav.rh-toc:empty::before{content:"Table of contents: fills in from the headings on this page";color:var(--rh-muted,#626f86);font-size:.875em}
[data-rh-active]{outline:2px solid #388bff!important;outline-offset:3px}
body.rh-doc>p:only-child:has(>br:only-child)::before{content:"Type / to insert a panel, table, expand, columns…";position:absolute;color:var(--rh-muted,#626f86);pointer-events:none}`;

/* ---------- documents ---------- */
export const isDoc = (doc) => !!doc?.body?.classList.contains('rh-doc');

/** A complete page file around `body` (HTML). */
export function newDocHtml(title, body) {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="generator" content="Resource Hub">
<title>${esc(title)}</title>
<style data-rh-doc="">
${DOC_CSS}
</style>
</head>
<body class="rh-doc">
${body}
</body>
</html>
`;
}
const STYLE_RE = /<style\b[^>]*\bdata-rh-doc\b[^>]*>[\s\S]*?<\/style>/i;
/** Swaps the stored copy of the stylesheet for the current one, so style fixes reach older pages. */
export function restyleDoc(html) {
  return STYLE_RE.test(html) ? html.replace(STYLE_RE, () => `<style data-rh-doc="">\n${DOC_CSS}\n</style>`) : html;
}
/** Adds the block stylesheet to a page that doesn't have it yet (an uploaded page that gets its first panel). */
export function ensureDocStyle(doc) {
  if (doc.querySelector('style[data-rh-doc]')) return;
  const st = doc.createElement('style'); st.setAttribute('data-rh-doc', ''); st.textContent = `\n${DOC_CSS}\n`;
  (doc.head || doc.documentElement).appendChild(st);
}

const today = () => {
  const d = new Date();
  return { iso: d.toISOString().slice(0, 10), text: d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }) };
};
const dateHtml = () => { const t = today(); return `<time class="rh-date" datetime="${t.iso}">${esc(t.text)}</time>`; };

/* ---------- templates for a new page ---------- */
const expand = (title, body) => `<details class="rh-expand"><summary>${title}</summary><div class="rh-expand-body">${body}</div></details>`;
const card = (title, body) => `<table class="rh-table rh-card"><tbody><tr><th><h2>${title}</h2></th></tr><tr><td>${body}</td></tr></tbody></table>`;
export const TEMPLATES = [
  {
    id: 'blank', name: 'Blank page', desc: 'Start from an empty page.',
    body: () => '<p><br></p>',
  },
  {
    id: 'guide', name: 'Guide with sections', desc: 'Overview, table of contents, notes and topic cards with expandable details.',
    body: () => `<div class="rh-cols" data-layout="2-1">
<div class="rh-col">
<h2>Overview</h2>
<p>This guide explains <strong>what</strong> this is about and <strong>who</strong> it is for. Replace this text with your own.</p>
<p>It includes the main steps and answers to common questions.</p>
<div class="rh-panel" data-type="info"><p>Note: this is a living page. Add new cases as they come up.</p></div>
</div>
<div class="rh-col">
<h3>📑 Table of contents</h3>
<nav class="rh-toc" aria-label="Table of contents"></nav>
</div>
</div>
<hr class="rh-divider">
<h2>🧭 Before you start</h2>
<div class="rh-panel" data-type="warning"><p>When you enter more than one value, do <strong>not</strong> put a space after the comma.</p><p>✅ Correct: <code>de_de,fr_fr</code></p><p>❌ Incorrect: <code>de_de, fr_fr</code></p></div>
${card('✅ First topic', `<p>One or two sentences that introduce this topic. Link to <a href="https://example.com">related pages</a>.</p>
${expand('How to set it up', '<p><strong>Path:</strong> <code>Settings &gt; Section &gt; Field</code></p>')}
${expand('Common questions', '<p>Short answer. Add as many expandable sections as you need.</p>')}`)}
${card('🌐 Second topic', `<div class="rh-panel" data-type="warning"><p>You <strong>must</strong> use lower case. The system will <strong>not</strong> correct you.</p></div>
${expand('How to add it', '<p><strong>Path:</strong> <code>Section &gt; Subsection</code></p><p><strong>Field:</strong> <code>Field name</code></p>')}
${expand('Example', '<pre class="rh-code"><code>value_one|value_two</code></pre>')}`)}
<h2>📚 Resources</h2>
<ul><li><a href="https://example.com">A useful link</a></li><li><a href="https://example.com">Another reference</a></li></ul>`,
  },
  {
    id: 'meeting', name: 'Meeting notes', desc: 'Date, status, goals, a discussion table and action items.',
    body: () => `<p><strong>Date:</strong> ${dateHtml()} &nbsp; <strong>Status:</strong> <span class="rh-status" data-color="blue">In progress</span></p>
<h2>👥 Participants</h2>
<ul><li>Name</li><li>Name</li></ul>
<h2>🎯 Goals</h2>
<ul><li>What should this meeting achieve?</li></ul>
<h2>🗒️ Discussion</h2>
<table class="rh-table"><tbody><tr><th>Time</th><th>Item</th><th>Who</th><th>Notes</th></tr>
<tr><td><p>10 min</p></td><td><p><br></p></td><td><p><br></p></td><td><p><br></p></td></tr>
<tr><td><p>15 min</p></td><td><p><br></p></td><td><p><br></p></td><td><p><br></p></td></tr></tbody></table>
<h2>✅ Action items</h2>
<ul><li>Who does what, by when</li></ul>
<div class="rh-panel" data-type="success"><p><strong>Decisions:</strong> what was agreed.</p></div>`,
  },
];

/* ---------- blocks the editor can insert ---------- */
// data-rh-select: select the contents after inserting ("text": from the first letter, skipping a leading emoji);
// data-rh-caret: put the caret at its start.
export const BLOCK = {
  panel: (type = 'info') => `<div class="rh-panel" data-type="${type}"><p data-rh-caret><br></p></div>`,
  expand: () => '<details class="rh-expand" open data-rh-closed><summary data-rh-select>Click to see more</summary><div class="rh-expand-body"><p><br></p></div></details>',
  card: () => `<table class="rh-table rh-card"><tbody><tr><th><h2 data-rh-select="text">📌 Card title</h2></th></tr><tr><td><p><br></p></td></tr></tbody></table>`,
  table: (rows = 3, cols = 3) => `<table class="rh-table"><tbody>${Array.from({ length: rows }, (_, r) => `<tr>${Array.from({ length: cols }, (_, c) => (r === 0 ? `<th><p${c === 0 ? ' data-rh-caret' : ''}><br></p></th>` : '<td><p><br></p></td>')).join('')}</tr>`).join('')}</tbody></table>`,
  code: () => '<pre class="rh-code"><code data-rh-caret><br></code></pre>',
  cols: (layout = '2-1') => `<div class="rh-cols" data-layout="${layout}">${layout.split('-').map((_, i) => `<div class="rh-col"><p${i ? '' : ' data-rh-caret'}><br></p></div>`).join('')}</div>`,
  toc: () => '<nav class="rh-toc" aria-label="Table of contents"></nav>',
  divider: () => '<hr class="rh-divider">',
  image: (src, alt) => `<p><img src="${esc(src)}" alt="${esc(alt || '')}"></p>`,
};
export const INLINE = {
  status: () => '<span class="rh-status" data-color="blue" data-rh-select>To do</span>',
  button: (label, url) => `<a class="rh-button" href="${esc(url)}">${esc(label)}</a>`,
  date: dateHtml,
  code: () => '<code data-rh-select>code</code>',
};

/* ---------- where things go ---------- */
const FLOW = 'td,th,li,blockquote,.rh-panel,.rh-expand-body,.rh-col,body';
const RH_BLOCKS = '.rh-panel,details.rh-expand,table.rh-table,.rh-cols,pre.rh-code,hr.rh-divider,nav.rh-toc';
// Blocks after which the editor keeps an empty paragraph, so there is always somewhere to type below them.
const trailSel = (doc) => (isDoc(doc) ? `${RH_BLOCKS},table,pre,hr,details` : RH_BLOCKS);
const TYPABLE = /^(P|H[1-6]|UL|OL|BLOCKQUOTE)$/;
const elOf = (n) => (n?.nodeType === 1 ? n : n?.parentElement);

export function selRange(doc) {
  const s = doc.getSelection();
  if (!s?.rangeCount) return null;
  const r = s.getRangeAt(0);
  return doc.body?.contains(r.startContainer) ? r : null;
}
/** An empty paragraph-like block (only <br> or spaces) that a new block may take the place of. */
export function isBlank(el) {
  return el?.nodeType === 1 && /^(P|H[1-6]|DIV)$/.test(el.tagName) && (el.tagName !== 'DIV' || !el.attributes.length)
    && !el.textContent.replace(/[\s​ ]/g, '') && !el.querySelector('img,video,iframe,table,hr,input,svg,object,embed,canvas');
}
const blankP = (doc) => { const p = doc.createElement('p'); p.appendChild(doc.createElement('br')); return p; };
function fragment(doc, html) { const t = doc.createElement('template'); t.innerHTML = html; return doc.importNode(t.content, true); }
function expandBody(details) {
  let b = details.querySelector(':scope > .rh-expand-body');
  if (!b) { b = details.ownerDocument.createElement('div'); b.className = 'rh-expand-body'; details.appendChild(b); }
  return b;
}
/** The top of a container, taking the place of its only (blank) paragraph. */
function intoTop(box) {
  const only = box.children.length === 1 && !box.textContent.trim() ? box.firstElementChild : null;
  return isBlank(only) ? { parent: box, before: only, replace: only } : { parent: box, before: box.firstChild, replace: null };
}
/** Where a block goes: after the block holding the caret, or instead of it when that block is empty. */
function spot(doc, { outsideCols = false } = {}) {
  const r = selRange(doc);
  if (!r) return { parent: doc.body, before: null, replace: null };
  const el = elOf(r.startContainer);
  const sum = el.closest('summary');
  if (sum?.parentElement?.matches('details')) return intoTop(expandBody(sum.parentElement));
  let box = el.closest(FLOW) || doc.body;
  if (box.matches('th') && box.closest('table.rh-card') && box.parentElement.rowIndex === 0) {   // a card's title
    const below = box.closest('table').rows[1]?.cells[0];
    if (below) return intoTop(below);
  }
  if (outsideCols) {
    const cols = box.closest('.rh-cols');
    if (cols) return { parent: cols.parentNode, before: cols.nextSibling, replace: null };
  }
  if (r.startContainer === box) return { parent: box, before: box.childNodes[r.startOffset] || null, replace: null };
  let block = r.startContainer;
  while (block.parentNode && block.parentNode !== box) block = block.parentNode;
  if (isBlank(block)) return { parent: box, before: block, replace: block };
  return { parent: box, before: block.nextSibling, replace: null };
}
const needsTrail = (el, sel) => el?.nodeType === 1 && el.matches(sel) && !(el.nextElementSibling && TYPABLE.test(el.nextElementSibling.tagName));

/** Selection after inserting: [data-rh-select] contents, [data-rh-caret], or the first place to type. */
function focusIn(doc, nodes) {
  const all = nodes.filter((n) => n.nodeType === 1);
  const find = (q) => { for (const n of all) { const x = n.matches(q) ? n : n.querySelector(q); if (x) return x; } return null; };
  const sel = doc.getSelection(); const r = doc.createRange();
  const s = find('[data-rh-select]'); const c = find('[data-rh-caret]');
  if (s) {
    const mode = s.getAttribute('data-rh-select');
    r.selectNodeContents(s);
    if (mode === 'text') {   // keep a leading emoji: select from the first letter
      const w = doc.createTreeWalker(s, 4);
      for (let t = w.nextNode(); t; t = w.nextNode()) { const i = t.data.search(/[\p{L}\p{N}]/u); if (i >= 0) { r.setStart(t, i); break; } }
    }
  } else if (c) {
    r.setStart(c, 0); r.collapse(true);
  } else {
    const first = all[0];
    const w = first ? doc.createTreeWalker(first, 4) : null;
    const t = w?.nextNode();
    if (t) r.setStart(t, 0); else if (first) r.setStart(first, 0); else return;
    r.collapse(true);
  }
  doc.querySelectorAll('[data-rh-select],[data-rh-caret]').forEach((x) => { x.removeAttribute('data-rh-select'); x.removeAttribute('data-rh-caret'); });
  sel.removeAllRanges(); sel.addRange(r);
}

/* ---------- operations (undo / redo) ---------- */
/** Inserted nodes, optionally in place of a removed one. */
function nodesOp(nodes, replaced) {
  let parent = nodes[0].parentNode; let next = null;
  return {
    undo() {
      parent = nodes[0].parentNode; next = nodes[nodes.length - 1].nextSibling;
      if (replaced && parent) parent.insertBefore(replaced, nodes[0]);
      nodes.forEach((n) => n.remove());
    },
    redo() {
      const ref = replaced?.parentNode === parent ? replaced : next?.parentNode === parent ? next : null;
      nodes.forEach((n) => parent.insertBefore(n, ref));
      replaced?.remove();
    },
  };
}
/** Runs `mutate(el)` and records the element before and after; undo/redo swap in copies. */
export function snapshotOp(el, mutate) {
  const before = el.cloneNode(true);
  if (mutate(el) === false) return null;
  const after = el.cloneNode(true);
  let live = el;
  const swap = (tpl) => { const n = tpl.cloneNode(true); live.replaceWith(n); live = n; };
  return { undo: () => swap(before), redo: () => swap(after) };
}
/** Sets (value: string), or removes (value: null) an attribute. */
export function attrOp(el, name, value) {
  const old = el.getAttribute(name);
  const set = (v) => { if (v == null) el.removeAttribute(name); else el.setAttribute(name, v); };
  set(value);
  return { undo: () => set(old), redo: () => set(value) };
}

/** Moves an element to (parent, before). */
export function moveOp(el, parent, before) {
  const from = { parent: el.parentNode, next: el.nextSibling };
  const to = { parent, next: before };
  const put = (at) => at.parent.insertBefore(el, at.next?.parentNode === at.parent ? at.next : null);
  put(to);
  return { undo: () => put(from), redo: () => put(to) };
}

/** Inserts a block (HTML) at the caret. Returns the undo operation. */
export function insertBlock(doc, html, opts = {}) {
  ensureDocStyle(doc);
  const at = spot(doc, opts);
  const nodes = [...fragment(doc, html).childNodes].filter((n) => n.nodeType === 1 || n.data.trim());
  if (!nodes.length) return null;
  const ref = at.before?.parentNode === at.parent ? at.before : null;
  nodes.forEach((n) => at.parent.insertBefore(n, ref));
  at.replace?.remove();
  const last = nodes[nodes.length - 1];
  if (needsTrail(last, trailSel(doc))) { const p = blankP(doc); last.after(p); nodes.push(p); }
  refreshTocs(doc);
  focusIn(doc, nodes);
  return nodesOp(nodes, at.replace);
}
/** Inserts an inline element (status, button, date…) at the caret, followed by a space to keep typing after it. */
export function insertInline(doc, html) {
  ensureDocStyle(doc);
  let r = selRange(doc);
  if (!r) {   // no caret yet: the end of the last paragraph
    const host = [...doc.body.querySelectorAll('p')].pop() || doc.body.appendChild(blankP(doc));
    r = doc.createRange(); r.selectNodeContents(host); r.collapse(false);
  }
  r.collapse(false);
  const nodes = [...fragment(doc, html).childNodes];
  const space = doc.createTextNode(' ');
  nodes.push(space);
  const frag = doc.createDocumentFragment(); nodes.forEach((n) => frag.appendChild(n));
  r.insertNode(frag);
  // A lone <br> after the new content would add an empty line.
  const br = space.nextSibling; if (br?.nodeName === 'BR' && !br.nextSibling) br.remove();
  const sel = doc.getSelection();
  if (nodes.some((n) => n.nodeType === 1 && (n.matches('[data-rh-select]') || n.querySelector('[data-rh-select]')))) focusIn(doc, nodes);
  else { const c = doc.createRange(); c.setStart(space, 1); c.collapse(true); sel.removeAllRanges(); sel.addRange(c); }
  return nodesOp(nodes, null);
}
/** Inline code: wraps the selected text in <code>, or unwraps the code around the caret. */
export function toggleCode(doc) {
  const r = selRange(doc); if (!r) return null;
  const el = elOf(r.commonAncestorContainer);
  const code = el.closest('code');
  if (code && !code.closest('pre')) return snapshotOp(code.parentElement, () => { code.replaceWith(...code.childNodes); });
  if (code) return null;   // inside a code block
  if (r.collapsed) return insertInline(doc, INLINE.code());
  const BLOCKY = 'p,li,td,th,h1,h2,h3,h4,h5,h6,blockquote,summary,div,body';
  const host = el.closest(BLOCKY);
  if (elOf(r.startContainer).closest(BLOCKY) !== host || elOf(r.endContainer).closest(BLOCKY) !== host) return false;   // across blocks
  return snapshotOp(host, () => {
    const frag = r.extractContents();
    frag.querySelectorAll('code').forEach((c) => c.replaceWith(...c.childNodes));
    const c = doc.createElement('code'); c.appendChild(frag);
    r.insertNode(c);
    const s = doc.getSelection(); const after = doc.createRange(); after.selectNodeContents(c); s.removeAllRanges(); s.addRange(after);
  });
}

/* ---------- tables ---------- */
function newCell(doc, tag, like) {
  const c = doc.createElement(tag);
  if (like?.colSpan > 1) c.colSpan = like.colSpan;
  c.appendChild(blankP(doc));
  return c;
}
const isHeadRow = (tr) => tr.rowIndex === 0 && [...tr.cells].every((c) => c.tagName === 'TH');
/** act: rowAbove | rowBelow | colLeft | colRight | delRow | delCol | header. Returns the operation, or null. */
export function changeTable(cell, act) {
  const doc = cell.ownerDocument; const table = cell.closest('table'); const row = cell.parentElement;
  const ci = cell.cellIndex; const rows = [...table.rows];
  if (act === 'delRow' && rows.length < 2) return null;
  if (act === 'delCol' && Math.max(...rows.map((r) => r.cells.length)) < 2) return null;
  let focus = null;
  const op = snapshotOp(table, () => {
    if (act === 'rowAbove' || act === 'rowBelow') {
      const tr = doc.createElement('tr');
      const head = isHeadRow(row);
      [...row.cells].forEach((c) => tr.appendChild(newCell(doc, head ? 'td' : c.tagName.toLowerCase(), c)));
      row.parentNode.insertBefore(tr, act === 'rowAbove' && !head ? row : row.nextSibling);
      focus = tr.cells[Math.min(ci, tr.cells.length - 1)];
    } else if (act === 'colLeft' || act === 'colRight') {
      rows.forEach((r) => {
        const ref = r.cells[Math.min(ci, r.cells.length - 1)];
        const c = newCell(doc, ref?.tagName === 'TH' ? 'th' : 'td');
        if (!ref) r.appendChild(c); else r.insertBefore(c, act === 'colLeft' ? ref : ref.nextSibling);
        if (r === row) focus = c;
      });
    } else if (act === 'delRow') {
      const i = row.rowIndex; row.remove();
      const left = table.rows[Math.min(i, table.rows.length - 1)]; focus = left?.cells[Math.min(ci, left.cells.length - 1)];
    } else if (act === 'delCol') {
      rows.forEach((r) => r.cells[Math.min(ci, r.cells.length - 1)]?.remove());
      [...table.rows].filter((r) => !r.cells.length).forEach((r) => r.remove());
      focus = row.isConnected ? row.cells[Math.min(ci, row.cells.length - 1)] : null;
    } else if (act === 'header') {
      const first = table.rows[0];
      const toTh = [...first.cells].some((c) => c.tagName !== 'TH');
      [...first.cells].forEach((c) => {
        const n = doc.createElement(toTh ? 'th' : 'td');
        [...c.attributes].forEach((a) => n.setAttribute(a.name, a.value));
        n.append(...c.childNodes); c.replaceWith(n);
        if (c === cell) focus = n;
      });
    } else return false;
  });
  if (op && focus?.isConnected) caretInto(focus);
  return op;
}
/** Puts the caret at the start of the first text position inside `el`. */
export function caretInto(el, atEnd = false) {
  const doc = el.ownerDocument; const r = doc.createRange();
  const w = doc.createTreeWalker(el, 4); let t = null;
  for (let n = w.nextNode(); n; n = w.nextNode()) { t = n; if (!atEnd) break; }
  if (t) r.setStart(t, atEnd ? t.data.length : 0);
  else { const p = el.querySelector('p,h1,h2,h3,h4,h5,h6,li,summary') || el; r.setStart(p, 0); }
  r.collapse(true);
  const s = doc.getSelection(); s.removeAllRanges(); s.addRange(r);
}

/* ---------- columns ---------- */
/** Changes the column layout; going from three columns to two moves the third column's content into the second. */
export function setLayout(cols, layout) {
  return snapshotOp(cols, () => {
    const doc = cols.ownerDocument;
    const want = layout.split('-').length;
    const have = [...cols.children].filter((c) => c.classList.contains('rh-col'));
    for (let i = have.length; i < want; i++) { const c = doc.createElement('div'); c.className = 'rh-col'; c.appendChild(blankP(doc)); cols.appendChild(c); }
    for (let i = have.length - 1; i >= want; i--) {
      const dest = have[want - 1];
      [...have[i].childNodes].forEach((n) => { if (!(n.nodeType === 1 && isBlank(n))) dest.appendChild(n); });
      have[i].remove();
    }
    cols.setAttribute('data-layout', layout);
  });
}
/** Removes the column layout but keeps everything written in the columns, one column after the other. */
export function unwrapCols(cols) {
  const parent = cols.parentNode;
  const kids = [...cols.children].flatMap((c) => [...c.childNodes]);
  const map = [...cols.children].map((c) => [c, [...c.childNodes]]);
  const apply = () => { kids.forEach((k) => parent.insertBefore(k, cols)); cols.remove(); };
  apply();
  return {
    undo() { parent.insertBefore(cols, kids[0] || null); map.forEach(([c, ks]) => ks.forEach((k) => c.appendChild(k))); },
    redo: apply,
  };
}

/* ---------- what the caret is in ---------- */
// The innermost block the toolbar above the caret is for.
export function activeBlock(doc) {
  const r = selRange(doc); if (!r) return null;
  if (r.startContainer === r.endContainer && r.startContainer.nodeType === 1 && r.endOffset - r.startOffset === 1) {
    const n = r.startContainer.childNodes[r.startOffset];
    if (n?.nodeType === 1 && n.matches('img,.rh-status,a.rh-button,hr')) return kindOf(n);
  }
  const el = elOf(r.startContainer);
  const hit = el?.closest('.rh-status,a.rh-button,nav.rh-toc,pre,td,th,.rh-panel,details,.rh-cols');
  return hit ? kindOf(hit) : null;
}
function kindOf(el) {
  if (el.matches('td,th')) return { kind: 'table', el: el.closest('table'), cell: el };
  if (el.matches('img')) return { kind: 'image', el };
  if (el.matches('hr')) return { kind: 'divider', el };
  if (el.matches('.rh-status')) return { kind: 'status', el };
  if (el.matches('a.rh-button')) return { kind: 'button', el };
  if (el.matches('nav.rh-toc')) return { kind: 'toc', el };
  if (el.matches('pre')) return { kind: 'code', el };
  if (el.matches('.rh-panel')) return { kind: 'panel', el };
  if (el.matches('details')) return { kind: 'expand', el };
  if (el.matches('.rh-cols')) return { kind: 'cols', el };
  return null;
}

/* ---------- editing session helpers ---------- */
/** Before editing: open every expand (remembering which start collapsed) and add places to type after blocks. */
export function prepareEditing(doc) {
  doc.querySelectorAll('details:not([open])').forEach((d) => { d.setAttribute('open', ''); d.setAttribute('data-rh-closed', ''); });
  const sel = trailSel(doc);
  doc.querySelectorAll(sel).forEach((el) => { if (needsTrail(el, sel) && !el.closest('[data-rh-editor]')) el.after(blankP(doc)); });
}
/** Before serializing: undoes prepareEditing() (and the active outline). Returns a function that puts it back. */
export function prepareSave(doc) {
  refreshTocs(doc);
  const sel = trailSel(doc);
  const trails = [...doc.body.querySelectorAll('p')].filter((p) => !p.attributes.length && isBlank(p)
    && p.previousElementSibling?.matches(sel) && (!p.nextElementSibling || p.nextElementSibling.matches(sel)))
    .map((p) => [p, p.parentNode, p.nextSibling]);
  trails.forEach(([p]) => p.remove());
  const closed = [...doc.querySelectorAll('details[data-rh-closed]')];
  closed.forEach((d) => { d.removeAttribute('open'); d.removeAttribute('data-rh-closed'); });
  const active = [...doc.querySelectorAll('[data-rh-active]')];
  active.forEach((e) => e.removeAttribute('data-rh-active'));
  return () => {
    active.forEach((e) => e.setAttribute('data-rh-active', ''));
    closed.forEach((d) => { d.setAttribute('open', ''); d.setAttribute('data-rh-closed', ''); });
    trails.reverse().forEach(([p, parent, next]) => parent.insertBefore(p, next?.parentNode === parent ? next : null));
  };
}

/* ---------- table of contents ---------- */
export const slug = (s) => s.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'section';
/** Rebuilds every nav.rh-toc from the page's headings (h1–h4), giving headings ids where they have none. */
export function refreshTocs(doc) {
  const tocs = [...doc.querySelectorAll('nav.rh-toc')]; if (!tocs.length) return;
  const hs = [...doc.body.querySelectorAll('h1,h2,h3,h4')].filter((h) => !h.closest('nav.rh-toc,[data-rh-editor]') && h.textContent.trim());
  const used = new Set([...doc.querySelectorAll('[id]')].map((e) => e.id));
  // Ids made here start with "h-" and follow the heading's text; ids the page already had are kept.
  for (const h of hs) {
    const base = 'h-' + slug(h.textContent);
    if (h.id && !(h.id.startsWith('h-') && h.id !== base && !h.id.startsWith(base + '-'))) continue;
    if (h.id) used.delete(h.id);
    let id = base; let k = 2;
    while (used.has(id)) id = `${base}-${k++}`;
    used.add(id); h.id = id;
  }
  const level = (h) => +h.tagName[1];
  const min = Math.min(...hs.map(level));
  const html = hs.length ? `<ul>${hs.map((h) => `<li data-depth="${level(h) - min}"><a href="#${encodeURIComponent(h.id)}">${esc(h.textContent.replace(/\s+/g, ' ').trim())}</a></li>`).join('')}</ul>` : '';
  tocs.forEach((t) => { if (t.innerHTML !== html) t.innerHTML = html; });
}

/* ---------- emoji ---------- */
// [emoji, search words]
export const EMOJI = [
  ['✅', 'check done yes correct tick'], ['❌', 'cross no wrong incorrect error'], ['⚠️', 'warning caution alert'], ['ℹ️', 'info information'], ['❗', 'exclamation important'], ['❓', 'question help'],
  ['💡', 'idea tip light bulb'], ['📌', 'pin pinned important'], ['📍', 'location pin place'], ['⭐', 'star favourite'], ['🔥', 'fire hot trending'], ['🚀', 'rocket launch fast'],
  ['🎯', 'target goal aim'], ['🧭', 'compass direction guide'], ['🗺️', 'map plan'], ['📝', 'memo note write'], ['🗒️', 'notepad notes'], ['📄', 'page document file'],
  ['📑', 'bookmark tabs contents index'], ['📚', 'books library resources learn'], ['📖', 'book read open'], ['🔖', 'bookmark tag'], ['🏷️', 'label tag'], ['📎', 'paperclip attachment'],
  ['🔗', 'link chain url'], ['📂', 'folder open files'], ['🗂️', 'dividers index cards'], ['📦', 'package box'], ['🧩', 'puzzle piece component'], ['🛠️', 'tools build fix'],
  ['🔧', 'wrench settings fix'], ['⚙️', 'gear settings config'], ['🔍', 'search magnifier find'], ['🔎', 'search zoom find'], ['🔒', 'lock secure private'], ['🔑', 'key access password'],
  ['🧪', 'test lab experiment'], ['🧬', 'dna science'], ['🧠', 'brain think ai'], ['🤖', 'robot ai bot'], ['💻', 'laptop computer code'], ['🖥️', 'desktop computer screen'],
  ['📱', 'phone mobile'], ['⌨️', 'keyboard type'], ['🗄️', 'cabinet archive database'], ['💾', 'save disk'], ['☁️', 'cloud'], ['🌐', 'globe web internet language international'],
  ['🌍', 'earth world europe africa country'], ['🌎', 'earth world americas country'], ['🌏', 'earth world asia country'], ['🗣️', 'speak language talk'], ['💬', 'chat comment message'], ['📣', 'announcement megaphone'],
  ['📢', 'loudspeaker announcement'], ['✉️', 'email envelope mail'], ['📧', 'email e-mail'], ['📨', 'incoming mail'], ['📮', 'postbox mail'], ['📞', 'phone call'],
  ['📅', 'calendar date'], ['🗓️', 'calendar schedule'], ['⏰', 'alarm clock time'], ['⏱️', 'stopwatch timer'], ['⌛', 'hourglass wait'], ['🕒', 'clock time'],
  ['📊', 'chart bar data stats'], ['📈', 'chart up growth increase'], ['📉', 'chart down decrease'], ['💰', 'money bag revenue'], ['💵', 'money dollar'], ['💳', 'card payment billing'],
  ['🧾', 'receipt invoice'], ['🏦', 'bank'], ['🏢', 'office building company'], ['🏭', 'factory industry'], ['🏠', 'house home'], ['🏷', 'price tag'],
  ['💼', 'briefcase work job business'], ['👔', 'shirt tie job'], ['👕', 'tshirt shirt size'], ['👥', 'people group team users'], ['👤', 'person user'], ['🧑‍💻', 'developer coder'],
  ['🙋', 'raise hand question'], ['👋', 'wave hello'], ['👍', 'thumbs up good yes'], ['👎', 'thumbs down bad no'], ['👏', 'clap applause'], ['🙏', 'thanks please'],
  ['🤝', 'handshake deal agree'], ['💪', 'strong muscle'], ['👀', 'eyes look see'], ['🎉', 'party celebrate tada'], ['🏆', 'trophy win award'], ['🥇', 'gold medal first'],
  ['❤️', 'heart love red'], ['💙', 'heart blue'], ['💚', 'heart green'], ['😀', 'smile happy grin'], ['🙂', 'smile slight'], ['😉', 'wink'],
  ['😅', 'sweat smile relief'], ['🤔', 'thinking hmm'], ['😮', 'surprised wow'], ['😢', 'sad cry'], ['😡', 'angry'], ['🤯', 'mind blown'],
  ['🟢', 'green circle ok'], ['🟡', 'yellow circle'], ['🔴', 'red circle stop'], ['🔵', 'blue circle'], ['🟣', 'purple circle'], ['⚪', 'white circle'],
  ['✔️', 'check mark'], ['✖️', 'multiply x'], ['➕', 'plus add'], ['➖', 'minus remove'], ['➡️', 'right arrow next'], ['⬅️', 'left arrow back'],
  ['⬆️', 'up arrow'], ['⬇️', 'down arrow'], ['↩️', 'return back'], ['🔁', 'repeat loop'], ['🔄', 'refresh sync update'], ['⏩', 'fast forward skip'],
  ['🛑', 'stop sign'], ['🚧', 'construction wip work in progress'], ['🚫', 'forbidden no prohibited'], ['⛔', 'no entry blocked'], ['🔔', 'bell notification'], ['🔕', 'mute'],
  ['🅰️', 'a letter advertiser'], ['🔤', 'abc letters'], ['🔢', 'numbers 1234'], ['#️⃣', 'hash number'], ['🆕', 'new'], ['🆗', 'ok'],
  ['🎓', 'graduation learn course'], ['🧑‍🏫', 'teacher training'], ['🔬', 'microscope research'], ['🧮', 'abacus calculate'], ['📐', 'ruler design'], ['🎨', 'palette design art'],
  ['🎬', 'video film clapper'], ['🎥', 'camera video'], ['🎧', 'headphones audio listen'], ['📷', 'camera photo'], ['🖼️', 'picture image'], ['🎵', 'music note'],
  ['☕', 'coffee break'], ['🍕', 'pizza food'], ['🌱', 'seedling new growth'], ['🌟', 'glowing star'], ['⚡', 'lightning fast power'], ['🌈', 'rainbow'],
];
