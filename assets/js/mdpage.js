// Markdown file → a page written in the hub (body.rh-doc, see compose.js), for "Add resource" uploads of .md files.
// CommonMark-style blocks (headings, paragraphs, nested lists, task lists, quotes, fenced code, rules) plus GitHub
// tables and alerts. Alerts become hub panels: [!NOTE]/[!INFO] info, [!TIP]/[!SUCCESS] success, [!IMPORTANT] note,
// [!WARNING] warning, [!CAUTION]/[!ERROR]/[!DANGER] error.
// Raw HTML is shown as text (everything is escaped). Links may be http(s), mailto, tel, #anchors or relative paths;
// images may also be data:image URIs. Relative image paths are inlined later from the uploaded folder or .zip.
// Headings get ids from slug() (the table of contents uses the same ids), so [text](#slug) jumps to them.
import { esc } from './util.js';
import { newDocHtml, slug } from './compose.js';

const ALERTS = { note: 'info', info: 'info', tip: 'success', success: 'success', important: 'note', warning: 'warning', caution: 'error', error: 'error', danger: 'error' };

/* ---------- inline ---------- */
const PUNCT = /[!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~]/;
const safeHref = (u) => {
  u = String(u || '').trim();
  if (/^(https?:|mailto:|tel:)/i.test(u) || u.startsWith('#')) return u;
  return /^[a-z][a-z0-9+.-]*:/i.test(u) || u.startsWith('//') ? '' : u;   // other schemes (javascript: …) are dropped
};
const safeSrc = (u) => (/^data:image\/(png|jpe?g|gif|webp|avif|svg\+xml);/i.test(String(u).trim()) ? String(u).trim() : safeHref(u));

/** Finds the ](…) part of a link that starts at `i` (just after "]"): { href, title, end } or null. */
function linkTarget(s, i) {
  if (s[i] !== '(') return null;
  let j = i + 1; while (s[j] === ' ') j++;
  let href = '';
  if (s[j] === '<') { const k = s.indexOf('>', j); if (k < 0) return null; href = s.slice(j + 1, k); j = k + 1; }
  else {
    let depth = 0; const st = j;
    while (j < s.length && !/\s/.test(s[j])) {
      if (s[j] === '\\') { j += 2; continue; }
      if (s[j] === '(') depth++;
      else if (s[j] === ')') { if (!depth) break; depth--; }
      j++;
    }
    href = s.slice(st, j);
  }
  while (s[j] === ' ') j++;
  let title = '';
  const q = s[j];
  if (q === '"' || q === "'") { const k = s.indexOf(q, j + 1); if (k < 0) return null; title = s.slice(j + 1, k); j = k + 1; while (s[j] === ' ') j++; }
  if (s[j] !== ')') return null;
  return { href: href.replace(/\\(.)/g, '$1'), title, end: j + 1 };
}
/** Index of the "]" closing the "[" at `i`, or -1. */
function closeBracket(s, i) {
  let depth = 0;
  for (let j = i; j < s.length; j++) {
    if (s[j] === '\\') { j++; continue; }
    if (s[j] === '`') { const k = s.indexOf('`', j + 1); if (k > 0) j = k; continue; }
    if (s[j] === '[') depth++;
    else if (s[j] === ']' && --depth === 0) return j;
  }
  return -1;
}

export function inline(src, links = true) {
  const slots = [];
  const put = (html) => `\u0000${slots.push(html) - 1}\u0000`;
  let out = '';
  const s = String(src);
  for (let i = 0; i < s.length;) {
    const c = s[i];
    if (c === '\\' && PUNCT.test(s[i + 1] || '')) { out += put(esc(s[i + 1])); i += 2; continue; }
    if (c === '\\' && s[i + 1] === '\n') { out += put('<br>'); i += 2; continue; }
    if (c === '`') {
      const run = s.slice(i).match(/^`+/)[0];
      const k = s.indexOf(run, i + run.length);
      if (k > 0) { let code = s.slice(i + run.length, k).replace(/\n/g, ' '); if (/^ .* $/.test(code)) code = code.slice(1, -1); out += put(`<code>${esc(code)}</code>`); i = k + run.length; continue; }
      out += run; i += run.length; continue;
    }
    if (c === '!' && s[i + 1] === '[') {
      const e = closeBracket(s, i + 1); const t = e > 0 && linkTarget(s, e + 1);
      if (t) {
        const alt = s.slice(i + 2, e).replace(/\\(.)/g, '$1');
        const src = safeSrc(t.href);
        out += put(src ? `<img src="${esc(src)}" alt="${esc(alt)}"${t.title ? ` title="${esc(t.title)}"` : ''}>` : esc(alt));
        i = t.end; continue;
      }
    }
    if (c === '[' && links) {
      const e = closeBracket(s, i); const t = e > 0 && linkTarget(s, e + 1);
      if (t) {
        const text = inline(s.slice(i + 1, e), false); const href = safeHref(t.href);
        out += put(href ? `<a href="${esc(href)}"${t.title ? ` title="${esc(t.title)}"` : ''}>${text}</a>` : text);
        i = t.end; continue;
      }
    }
    if (c === '<') {
      const m = s.slice(i).match(/^<((?:https?:\/\/|mailto:)[^\s<>]+)>/i);
      if (m) { out += put(links ? `<a href="${esc(m[1])}">${esc(m[1])}</a>` : esc(m[1])); i += m[0].length; continue; }
    }
    if (links && (c === 'h' || c === 'w') && (i === 0 || /[\s(*_~]/.test(s[i - 1]))) {
      const m = s.slice(i).match(/^(?:https?:\/\/|www\.)[^\s<]*[^\s<.,:;"')\]*_~!?]/i);
      if (m) { const u = m[0].startsWith('www.') ? 'https://' + m[0] : m[0]; out += put(`<a href="${esc(u)}">${esc(m[0])}</a>`); i += m[0].length; continue; }
    }
    if (c === '\n') {   // two spaces at the end of a line: hard break; otherwise a space
      if (/ {2,}$/.test(out)) out = out.replace(/ +$/, '') + put('<br>'); else out += '\n';
      i++; continue;
    }
    out += c; i++;
  }
  // Emphasis on what is left (escaped text with placeholders for code, links and images).
  let h = esc(out);
  const em = (re, tag) => { h = h.replace(re, (m, a, b) => `${a}<${tag}>${b}</${tag}>`); };
  em(/(^|[^\w*])\*\*\*(?=\S)([\s\S]*?\S)\*\*\*(?!\*)/g, 'strong><em');
  em(/(^|[^\w_])___(?=\S)([\s\S]*?\S)___(?![\w_])/g, 'strong><em');
  em(/(^|[^*])\*\*(?=\S)([\s\S]*?\S)\*\*(?!\*)/g, 'strong');
  em(/(^|[^\w_])__(?=\S)([\s\S]*?\S)__(?![\w_])/g, 'strong');
  em(/(^|[^*])\*(?=[^\s*])([\s\S]*?[^\s*])\*(?!\*)/g, 'em');
  em(/(^|[^\w_])_(?=[^\s_])([\s\S]*?[^\s_])_(?![\w_])/g, 'em');
  em(/(^|[^~])~~(?=\S)([\s\S]*?\S)~~(?!~)/g, 'del');
  em(/(^|[^=])==(?=\S)([\s\S]*?\S)==(?!=)/g, 'mark');
  h = h.replace(/<strong><em>([\s\S]*?)<\/strong><em>/g, '<strong><em>$1</em></strong>');   // the *** cases above
  h = h.replace(/\n/g, ' ');
  return h.replace(/\u0000(\d+)\u0000/g, (m, n) => slots[+n]);
}

/* ---------- blocks ---------- */
const expandTabs = (l) => l.replace(/^[ \t]+/, (w) => w.replace(/\t/g, '    '));
const indentOf = (l) => l.match(/^ */)[0].length;
const RE = {
  fence: /^ {0,3}(`{3,}|~{3,})\s*([^`\s]*)[^`]*$/,
  heading: /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?(?:[ \t]+#+)?[ \t]*$/,
  hr: /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/,
  quote: /^ {0,3}>/,
  bullet: /^( {0,3})([-*+])([ \t]+|$)/,
  ordered: /^( {0,3})(\d{1,9})([.)])([ \t]+|$)/,
  tableSep: /^ *\|? *:?-+:? *(\| *:?-+:? *)*\|? *$/,
};
const listStart = (l) => l.match(RE.bullet) || l.match(RE.ordered);
const startsBlock = (l, inPara = false) => RE.fence.test(l) || RE.heading.test(l) || RE.hr.test(l) || RE.quote.test(l)
  || (inPara ? RE.bullet.test(l) && l.replace(RE.bullet, '').trim() || /^ {0,3}1[.)][ \t]+\S/.test(l) : !!listStart(l));
const splitRow = (l) => {
  const cells = []; let cur = ''; let code = false;
  l = l.trim().replace(/^\|/, '').replace(/(?<!\\)\|$/, '');
  for (let i = 0; i < l.length; i++) {
    if (l[i] === '\\' && l[i + 1] === '|') { cur += '|'; i++; continue; }
    if (l[i] === '`') code = !code;
    if (l[i] === '|' && !code) { cells.push(cur.trim()); cur = ''; continue; }
    cur += l[i];
  }
  cells.push(cur.trim());
  return cells;
};

class Doc {
  constructor() { this.ids = new Set(); }
  id(text) {
    const base = slug(text.replace(/<[^>]+>/g, '').replace(/&[a-z]+;|&#\d+;/g, ' ')); let id = base; let n = 2;
    while (this.ids.has(id)) id = `${base}-${n++}`;
    this.ids.add(id); return id;
  }
  /** Lines (already de-indented for this container) → HTML. */
  blocks(lines) {
    const out = []; let i = 0;
    while (i < lines.length) {
      const line = lines[i];
      if (!line.trim()) { i++; continue; }
      let m;
      if ((m = line.match(RE.fence))) {
        const fence = m[1]; const ind = indentOf(line); const buf = []; i++;
        while (i < lines.length && !new RegExp(`^ {0,3}${fence[0]}{${fence.length},}\\s*$`).test(lines[i])) buf.push(lines[i++].replace(new RegExp(`^ {0,${ind}}`), ''));
        i++;
        out.push(`<pre class="rh-code"><code${m[2] ? ` data-lang="${esc(m[2])}"` : ''}>${esc(buf.join('\n'))}</code></pre>`);
        continue;
      }
      if ((m = line.match(RE.heading))) { out.push(this.heading(m[1].length, m[2] || '')); i++; continue; }
      if (RE.hr.test(line)) { out.push('<hr class="rh-divider">'); i++; continue; }
      if (RE.quote.test(line)) {
        const buf = [];
        while (i < lines.length && (RE.quote.test(lines[i]) || (lines[i].trim() && buf.length && buf[buf.length - 1].trim() && !startsBlock(lines[i])))) {
          buf.push(RE.quote.test(lines[i]) ? lines[i].replace(/^ {0,3}> ?/, '') : lines[i]); i++;
        }
        const a = buf[0].match(/^\s*\[!(\w+)\]\s*(.*)$/);
        const type = a && ALERTS[a[1].toLowerCase()];
        if (type) {
          const rest = [a[2], ...buf.slice(1)]; if (!rest[0].trim()) rest.shift();
          out.push(`<div class="rh-panel" data-type="${type}">${this.blocks(rest) || '<p><br></p>'}</div>`);
        } else out.push(`<blockquote>${this.blocks(buf)}</blockquote>`);
        continue;
      }
      if (listStart(line)) { i = this.list(lines, i, out); continue; }
      if (line.includes('|') && i + 1 < lines.length && RE.tableSep.test(lines[i + 1]) && lines[i + 1].includes('-')) {
        const head = splitRow(line); const align = splitRow(lines[i + 1]).map((c) => (/^:-+:$/.test(c) ? 'center' : /-:$/.test(c) ? 'right' : ''));
        i += 2;
        const rows = [];
        while (i < lines.length && lines[i].trim() && lines[i].includes('|')) rows.push(splitRow(lines[i++]));
        const cell = (tag, t, k) => `<${tag}${align[k] ? ` style="text-align:${align[k]}"` : ''}>${inline(t)}</${tag}>`;
        out.push(`<table class="rh-table"><tbody><tr>${head.map((t, k) => cell('th', t, k)).join('')}</tr>${rows.map((r) => `<tr>${head.map((_, k) => cell('td', r[k] || '', k)).join('')}</tr>`).join('')}</tbody></table>`);
        continue;
      }
      // paragraph (a setext underline turns it into a heading)
      const buf = [line.replace(/^\s+/, '')]; i++;
      let level = 0;
      while (i < lines.length && lines[i].trim()) {
        if (/^ {0,3}=+\s*$/.test(lines[i])) { level = 1; i++; break; }
        if (/^ {0,3}-+\s*$/.test(lines[i])) { level = 2; i++; break; }
        if (startsBlock(lines[i], true)) break;
        buf.push(lines[i++].replace(/^\s+/, ''));
      }
      const text = buf.join('\n').replace(/\s+$/, '');
      out.push(level ? this.heading(level, text) : `<p>${inline(text)}</p>`);
    }
    return out.join('\n');
  }
  heading(level, text) {
    const html = inline(text.trim());
    return `<h${level} id="${this.id(html)}">${html}</h${level}>`;
  }
  /** A list starting at lines[i]; pushes its HTML and returns the index after it. */
  list(lines, i, out) {
    const first = listStart(lines[i]); const ordered = !!lines[i].match(RE.ordered);
    const marker = ordered ? first[3] : first[2]; const base = first[1].length;
    const items = []; let loose = false; let gap = false;
    while (i < lines.length) {
      const m = listStart(lines[i]);
      const same = m && m[1].length === base && (ordered ? !!lines[i].match(RE.ordered) && m[3] === marker : !lines[i].match(RE.ordered) && m[2] === marker);
      if (!same) break;
      if (gap) loose = true;   // a blank line between items
      const content = m[0].length + (lines[i].length === m[0].length ? 1 : 0);   // where the item's text starts
      const need = Math.min(content, base + 2);   // nested lines may be indented by only 2, even under "1."
      const body = [lines[i].slice(m[0].length)]; i++;
      gap = false;
      while (i < lines.length) {
        const l = lines[i];
        if (!l.trim()) { gap = true; body.push(''); i++; continue; }
        if (indentOf(l) >= need) {
          if (gap) loose = true;   // a blank line inside the item
          gap = false; body.push(l.slice(Math.min(indentOf(l), content))); i++; continue;
        }
        if (!gap && !startsBlock(l)) { body.push(l.trim()); i++; continue; }   // lazy continuation of the text
        break;
      }
      while (body.length && !body[body.length - 1].trim()) body.pop();
      items.push({ body, start: ordered ? +m[2] : 0 });
    }
    const html = items.map(({ body }) => {
      const task = body[0].match(/^\[([ xX])\][ \t]+(.*)$/);
      if (task) body[0] = task[2];
      let inner = this.blocks(body);
      if (!loose) inner = inner.replace(/^<p>([\s\S]*?)<\/p>(?=\n|$)/, '$1').replace(/\n<p>([\s\S]*?)<\/p>(?=\n|$)/g, '\n$1');
      return task ? `<li class="rh-task"><span class="rh-check" aria-hidden="true">${task[1] === ' ' ? '☐' : '☑'}</span>${inner}</li>` : `<li>${inner}</li>`;
    }).join('');
    const start = ordered && items[0].start !== 1 ? ` start="${items[0].start}"` : '';
    out.push(ordered ? `<ol${start}>${html}</ol>` : `<ul>${html}</ul>`);
    return i;
  }
}

/** Reads "---" front matter (title, source, tags) from the top of the file. */
function frontMatter(text) {
  const m = text.match(/^---[ \t]*\n([\s\S]*?)\n---[ \t]*(\n|$)/);
  if (!m || !/^[\w-]+\s*:/m.test(m[1])) return { meta: {}, text };
  const meta = {};
  for (const line of m[1].split('\n')) {
    const kv = line.match(/^([\w-]+)\s*:\s*(.*)$/); if (!kv) continue;
    const v = kv[2].trim().replace(/^(["'])(.*)\1$/, '$2');
    meta[kv[1].toLowerCase()] = v;
  }
  if (meta.tags) meta.tags = meta.tags.replace(/^\[|\]$/g, '').split(',').map((t) => t.trim().replace(/^(["'])(.*)\1$/, '$2')).filter(Boolean);
  return { meta, text: text.slice(m[0].length) };
}

/**
 * Markdown text → { title, html (a complete page file), sourceUrl, tags }.
 * The title comes from front matter, else from a leading "# Heading" (which is then left out, the hub shows the title).
 */
export function markdownToPage(md, fallbackTitle = 'Untitled page') {
  const { meta, text } = frontMatter(String(md || '').replace(/^﻿/, '').replace(/\r\n?/g, '\n'));
  const lines = text.split('\n').map(expandTabs);
  let title = meta.title || '';
  const k = lines.findIndex((l) => l.trim());
  const h1 = k >= 0 && lines[k].match(/^ {0,3}#[ \t]+(.+?)(?:[ \t]+#+)?[ \t]*$/);
  if (h1 && (!title || title === h1[1].trim())) { title = h1[1].trim(); lines.splice(k, 1); }
  const doc = new Doc();
  const body = doc.blocks(lines) || '<p><br></p>';
  // The title is plain text: Markdown in it (emphasis, escapes, links) is rendered and its text kept.
  title = new DOMParser().parseFromString(inline(title, false), 'text/html').body.textContent.replace(/\s+/g, ' ').trim() || fallbackTitle;
  return { title, html: newDocHtml(title, body), sourceUrl: meta.source || meta.url || '', tags: meta.tags || [] };
}
