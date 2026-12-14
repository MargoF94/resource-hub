// Turns what the user dropped (a SingleFile .html, an .html + _files folder, a .zip, or a Markdown .md file)
// into ONE self-contained HTML string. It also detects the title and source URL, and
// extracts Reader-mode HTML and plain text for search. Markdown becomes a page written in the hub (mdpage.js).
import { markdownToPage } from './mdpage.js';

const JSZIP_URL = 'https://cdnjs.cloudflare.com/ajax/libs/jszip/3.10.1/jszip.min.js';

const MIME = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif',
  svg: 'image/svg+xml', ico: 'image/x-icon', bmp: 'image/bmp', css: 'text/css', js: 'text/javascript', mjs: 'text/javascript',
  woff: 'font/woff', woff2: 'font/woff2', ttf: 'font/ttf', otf: 'font/otf', eot: 'application/vnd.ms-fontobject',
  mp4: 'video/mp4', webm: 'video/webm', mp3: 'audio/mpeg', ogg: 'audio/ogg', wav: 'audio/wav', json: 'application/json',
};
const extOf = (p) => (p.match(/\.([a-z0-9]+)$/i)?.[1] || '').toLowerCase();
const mimeOf = (p) => MIME[extOf(p)] || 'application/octet-stream';
const isHtml = (p) => /\.(html?|xhtml)$/i.test(p);
const isMarkdown = (p) => /\.(md|markdown|mdown|mkd)$/i.test(p);
const isZip = (p) => /\.zip$/i.test(p);
const dirname = (p) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/') + 1) : '');

function normalize(path) {
  const out = [];
  for (const seg of path.split('/')) {
    if (seg === '..') out.pop();
    else if (seg && seg !== '.') out.push(seg);
  }
  return out.join('/');
}

function bytesToB64(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

/* ------------------------------------------------------------------ */
/* 1. Collecting files                                                  */
/* ------------------------------------------------------------------ */
// An "entry" is { path, size, read: () => Promise<Uint8Array> }.

const fromFile = (file, path) => ({ path: path || file.webkitRelativePath || file.name, size: file.size, read: async () => new Uint8Array(await file.arrayBuffer()) });

export function entriesFromFileList(files) {
  return [...files].map((f) => fromFile(f));
}

/** Must be called synchronously inside the drop handler (the item list expires after the event). */
export function entriesFromDataTransfer(dt) {
  const roots = [...(dt.items || [])].map((i) => i.webkitGetAsEntry?.()).filter(Boolean);
  const plainFiles = [...(dt.files || [])];
  return (async () => {
    if (!roots.length || roots.every((r) => r.isFile)) return plainFiles.map((f) => fromFile(f));
    const out = [];
    const walk = async (entry, prefix) => {
      if (entry.isFile) {
        const file = await new Promise((res, rej) => entry.file(res, rej));
        out.push(fromFile(file, prefix + entry.name));
      } else if (entry.isDirectory) {
        const reader = entry.createReader();
        let batch;
        do {
          batch = await new Promise((res, rej) => reader.readEntries(res, rej));
          for (const e of batch) await walk(e, prefix + entry.name + '/');
        } while (batch.length);
      }
    };
    for (const r of roots) await walk(r, '');
    return out;
  })();
}

let jszipPromise;
function loadJSZip() {
  if (window.JSZip) return Promise.resolve(window.JSZip);
  jszipPromise ||= new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = JSZIP_URL; s.onload = () => resolve(window.JSZip);
    s.onerror = () => reject(new Error('Could not load the zip library from cdnjs.'));
    document.head.appendChild(s);
  });
  return jszipPromise;
}

async function expandZips(entries) {
  const out = [];
  for (const e of entries) {
    if (!isZip(e.path)) { out.push(e); continue; }
    const JSZip = await loadJSZip();
    const zip = await JSZip.loadAsync(await e.read());
    zip.forEach((path, zf) => {
      if (zf.dir || /(^|\/)(__MACOSX|\.DS_Store)/.test(path)) return;
      out.push({ path, size: zf._data?.uncompressedSize ?? 0, read: () => zf.async('uint8array') });
    });
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* 2. Decoding (handles Shift_JIS, EUC-JP, etc.)                       */
/* ------------------------------------------------------------------ */
export function decodeHtml(bytes) {
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return new TextDecoder('utf-8').decode(bytes.subarray(3));
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes);
  const head = new TextDecoder('latin1').decode(bytes.subarray(0, 4096));
  const declared = head.match(/<meta[^>]+charset\s*=\s*["']?\s*([\w-]+)/i)?.[1]?.toLowerCase();
  let text;
  let used = declared || 'utf-8';
  if (declared && declared !== 'utf-8' && declared !== 'utf8') {
    try { text = new TextDecoder(declared).decode(bytes); } catch { used = 'utf-8'; }
  }
  if (text == null) {
    try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); used = 'utf-8'; } catch {
      // Not valid UTF-8 and no declaration: Japanese pages are most likely Shift_JIS.
      text = new TextDecoder('shift_jis').decode(bytes); used = 'shift_jis';
    }
  }
  if (used !== 'utf-8') text = text.replace(/(<meta[^>]+charset\s*=\s*["']?\s*)[\w-]+/i, '$1utf-8');
  return text;
}

/* ------------------------------------------------------------------ */
/* 3. Inlining local assets as data: URIs                              */
/* ------------------------------------------------------------------ */
async function replaceAsync(str, re, fn) {
  const jobs = [];
  str.replace(re, (...m) => { jobs.push(fn(...m)); return m[0]; });
  const results = await Promise.all(jobs);
  let i = 0;
  return str.replace(re, () => results[i++]);
}

async function inlineAssets(html, htmlPath, entries) {
  const files = new Map();
  for (const e of entries) files.set(normalize(e.path), e);
  const lower = new Map([...files].map(([k, v]) => [k.toLowerCase(), v]));
  const cache = new Map();
  const missing = new Set();
  let inlined = 0;

  const resolve = (ref, fromDir) => {
    if (!ref) return null;
    let r = ref.trim();
    if (!r || /^(data:|https?:|\/\/|#|mailto:|tel:|javascript:|blob:|about:)/i.test(r)) return null;
    r = r.split('#')[0].split('?')[0];
    try { r = decodeURIComponent(r); } catch { /* keep as is */ }
    return normalize(r.startsWith('/') ? r : fromDir + r);
  };
  const getEntry = (path) => files.get(path) || lower.get(path.toLowerCase());
  const readBytes = async (path) => {
    const e = getEntry(path);
    if (!e) { missing.add(path); return null; }
    return e.read();
  };
  const dataUri = async (ref, fromDir) => {
    const path = resolve(ref, fromDir);
    if (!path) return null;
    if (!cache.has(path)) {
      cache.set(path, readBytes(path).then((b) => {
        if (!b) return null;
        inlined++;
        return `data:${mimeOf(path)};base64,${bytesToB64(b)}`;
      }));
    }
    return cache.get(path);
  };
  const inlineCss = async (css, fromDir, depth = 0) => {
    if (depth < 5) {
      css = await replaceAsync(css, /@import\s+(?:url\(\s*)?["']?([^"')\s;]+)["']?\s*\)?([^;]*);/gi, async (m, ref, media) => {
        const path = resolve(ref, fromDir);
        const bytes = path && await readBytes(path);
        if (!bytes) return m;
        inlined++;
        const inner = await inlineCss(new TextDecoder().decode(bytes), dirname(path), depth + 1);
        return media.trim() ? `@media ${media.trim()}{${inner}}` : inner;
      });
    }
    return replaceAsync(css, /url\(\s*(["']?)([^"')]+)\1\s*\)/gi, async (m, q, ref) => {
      const uri = await dataUri(ref, fromDir);
      return uri ? `url("${uri}")` : m;
    });
  };
  const srcset = async (value, fromDir) => {
    const parts = await Promise.all(value.split(',').map(async (part) => {
      const [url, ...desc] = part.trim().split(/\s+/);
      const uri = await dataUri(url, fromDir);
      return [uri || url, ...desc].join(' ');
    }));
    return parts.join(', ');
  };

  const doc = new DOMParser().parseFromString(html, 'text/html');
  const baseDir = dirname(normalize(htmlPath));
  const jobs = [];

  for (const link of doc.querySelectorAll('link[rel~="stylesheet" i][href]')) {
    jobs.push((async () => {
      const path = resolve(link.getAttribute('href'), baseDir);
      const bytes = path && await readBytes(path);
      if (!bytes) return;
      inlined++;
      const style = doc.createElement('style');
      if (link.media) style.media = link.media;
      style.textContent = await inlineCss(new TextDecoder().decode(bytes), dirname(path));
      link.replaceWith(style);
    })());
  }
  for (const st of doc.querySelectorAll('style')) jobs.push(inlineCss(st.textContent, baseDir).then((c) => { st.textContent = c; }));
  for (const el of doc.querySelectorAll('[style]')) jobs.push(inlineCss(el.getAttribute('style'), baseDir).then((c) => el.setAttribute('style', c)));

  const attrJobs = [
    ['img[src], source[src], video[src], audio[src], track[src], input[type=image][src], embed[src]', 'src'],
    ['video[poster]', 'poster'],
    ['link[rel~="icon" i][href], link[rel~="apple-touch-icon" i][href]', 'href'],
    ['image[href], use[href]', 'href'],
    ['image, use', 'xlink:href'],
    ['img[data-src]', 'data-src'],
  ];
  for (const [sel, attr] of attrJobs) {
    for (const el of doc.querySelectorAll(sel)) {
      const v = el.getAttribute(attr);
      if (!v) continue;
      jobs.push(dataUri(v, baseDir).then((uri) => {
        if (!uri) return;
        el.setAttribute(attr, uri);
        if (attr === 'data-src' && !el.getAttribute('src')) el.setAttribute('src', uri);
      }));
    }
  }
  for (const el of doc.querySelectorAll('img[srcset], source[srcset]')) {
    jobs.push(srcset(el.getAttribute('srcset'), baseDir).then((v) => el.setAttribute('srcset', v)));
  }
  for (const s of doc.querySelectorAll('script[src]')) {
    jobs.push((async () => {
      const path = resolve(s.getAttribute('src'), baseDir);
      const bytes = path && await readBytes(path);
      if (!bytes) return;
      inlined++;
      s.removeAttribute('src');
      s.textContent = new TextDecoder().decode(bytes).replace(/<\/script/gi, '<\\/script');
    })());
  }
  await Promise.all(jobs);

  // Keep the "saved from url" comment (Chrome / Edge) so the source can still be detected later.
  const savedFrom = html.slice(0, 2000).match(/<!--\s*saved from url=[^>]*-->/i)?.[0] || '';
  const out = `<!DOCTYPE html>\n${savedFrom}${doc.documentElement.outerHTML}`;
  return { html: out, inlined, missing: [...missing] };
}

/* ------------------------------------------------------------------ */
/* 4. Detection and analysis                                           */
/* ------------------------------------------------------------------ */
const SITE_SUFFIX = /^(confluence|notion|medium|wiki|wikipedia|google docs|github|qiita|zenn|note|jira|sharepoint|dev\.to|stack overflow)$/i;

export function cleanTitle(t) {
  t = String(t || '').replace(/\s+/g, ' ').trim();
  const parts = t.split(/\s+[-|–—]\s+/);
  if (parts.length >= 2 && SITE_SUFFIX.test(parts[parts.length - 1].trim())) return parts[0].trim();
  if (parts.length === 2 && /\s\|\s/.test(t)) return parts[0].trim();
  return t;
}

export function detectSource(html, doc) {
  const head = html.slice(0, 3000);
  const m = head.match(/Page saved with SingleFile[\s\S]*?url:\s*(\S+)/i) || head.match(/saved from url=\(\d+\)(\S+?)\s*-->/i);
  if (m) return m[1];
  return doc.querySelector('link[rel=canonical]')?.getAttribute('href')
    || doc.querySelector('meta[property="og:url"]')?.getAttribute('content') || '';
}

export function analyze(html) {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const text = extractText(html, doc);
  return {
    title: cleanTitle(doc.title),
    sourceUrl: detectSource(html, doc),
    isSingleFile: /Page saved with SingleFile/i.test(html.slice(0, 3000)),
    scripts: doc.querySelectorAll('script:not([type]), script[type*="javascript" i], script[type="module"]').length,
    inlineImages: (html.match(/data:image\//g) || []).length,
    remoteImages: [...doc.querySelectorAll('img[src]')].filter((i) => /^(https?:)?\/\//i.test(i.getAttribute('src'))).length,
    brokenImages: [...doc.querySelectorAll('img[src]')].filter((i) => !/^(data:|https?:|\/\/)/i.test(i.getAttribute('src').trim())).length,
    words: text ? text.split(/\s+/).length : 0,
    text,
  };
}

/* ------------------------------------------------------------------ */
/* 5. Reader mode + plain text                                         */
/* ------------------------------------------------------------------ */
const ARTICLE_SELECTORS = ['.ak-renderer-document', '#main-content article', '#main-content', '.wiki-content', 'article', 'main', '[role=main]', '#content', '.content', '.post', '.entry-content'];

export function findArticle(doc) {
  for (const s of ARTICLE_SELECTORS) {
    const el = doc.querySelector(s);
    if (el && el.textContent.trim().length > 150) return el;
  }
  return doc.body;
}

// Stylesheet of Reader view and of "Clean article" pages. Follows the system light/dark setting like the hub;
// data-theme="light|dark" on <html> (set by the hub's Light/Dark/System switch) overrides it.
// Clean articles keep a copy of it in the stored file; restyleReader() swaps in the current one when shown.
const READER_DARK = `--bg:#1d2125;--text:#dee4ea;--heading:#f1f2f4;--muted:#9fadbc;--border:#38414a;--sunken:#22272b;--code:#2c333a;--link:#579dff;--link-line:rgba(87,157,255,.4);--link-bg:#1c2b41;--mark:#5c4b00;--info:#579dff;--info-bg:#1c2b41;--note:#9f8fef;--note-bg:#2b273f;--ok:#4bce97;--ok-bg:#164b35;--warn:#f5cd47;--warn-bg:#533f04;--err:#f87168;--err-bg:#5d1f1a`;
export const READER_CSS = `:root{color-scheme:light dark;--bg:#fff;--text:#2c3e5d;--heading:#172b4d;--muted:#626f86;--border:#dcdfe4;--sunken:#f7f8f9;--code:#f1f2f4;--link:#0c66e4;--link-line:rgba(12,102,228,.35);--link-bg:#e9f2ff;--mark:#fff59d;--info:#0c66e4;--info-bg:#e9f2ff;--note:#6e5dc6;--note-bg:#f3f0ff;--ok:#22a06b;--ok-bg:#dcfff1;--warn:#cf9f02;--warn-bg:#fff7d6;--err:#c9372c;--err-bg:#ffeceb}
@media (prefers-color-scheme:dark){:root:not([data-theme=light]){${READER_DARK}}}
:root[data-theme=dark]{${READER_DARK}}
:root[data-theme=light]{color-scheme:light}:root[data-theme=dark]{color-scheme:dark}
html{background:var(--bg)}
body{margin:0;background:var(--bg);color:var(--text);font:16px/1.8 -apple-system,BlinkMacSystemFont,"Segoe UI",system-ui,Roboto,"Helvetica Neue","Hiragino Sans","Hiragino Kaku Gothic ProN","Yu Gothic UI",Meiryo,"Noto Sans JP",sans-serif;-webkit-font-smoothing:antialiased;text-rendering:optimizeLegibility;line-break:strict;overflow-wrap:break-word}
article{max-width:48em;margin:0 auto;padding:40px 36px 80px}
article>:first-child{margin-top:0}
h1,h2,h3,h4,h5,h6{color:var(--heading);font-weight:700;line-height:1.35;margin:1.9em 0 .5em}
h1{font-size:2em;line-height:1.25;margin-top:.4em}h2{font-size:1.5em}h3{font-size:1.25em}h4{font-size:1.1em}h5,h6{font-size:1em}
p{margin:0 0 .85em}
ul,ol{margin:0 0 1.1em;padding-left:1.6em}
li{margin:.4em 0;padding-left:.25em}
li>ul,li>ol{margin:.4em 0 0}
li::marker{color:var(--heading)}
li>p{margin:0 0 .4em}
li>:first-child{margin-top:0}li>:last-child{margin-bottom:0}
p:empty{display:none}
strong,b{color:var(--heading);font-weight:700}
a{color:var(--link);text-decoration:underline;text-decoration-color:var(--link-line);text-decoration-thickness:1px;text-underline-offset:.22em;border-radius:3px}
a:hover{text-decoration-color:currentColor;background:var(--link-bg)}
img{max-width:100%;height:auto;vertical-align:middle;border-radius:4px}
p>img:only-child,figure img,article>img{display:block;margin:1.4em 0;border:1px solid var(--border);border-radius:12px}
figure{margin:1.5em 0}figcaption{color:var(--muted);font-size:.875em;margin-top:.5em}
blockquote{margin:1.4em 0;padding:.7em 1.1em;border-left:3px solid var(--link);background:var(--sunken);border-radius:0 8px 8px 0}
blockquote>:last-child{margin-bottom:0}
table{border-collapse:collapse;margin:1.5em 0;font-size:.9375em;line-height:1.6;display:block;max-width:100%;overflow-x:auto}
th,td{border:1px solid var(--border);padding:.6em .85em;text-align:left;vertical-align:top}
th{background:var(--sunken);color:var(--heading);font-weight:600}
td>:last-child,th>:last-child{margin-bottom:0}
code,kbd,samp,pre{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}
code{font-size:.875em;background:var(--code);border-radius:4px;padding:.15em .4em}
pre{background:var(--code);border:1px solid var(--border);border-radius:8px;padding:14px 16px;overflow:auto;font-size:.875em;line-height:1.6;margin:1.3em 0}
pre code{background:none;padding:0;font-size:1em}
hr{border:0;border-top:1px solid var(--border);margin:2.5em 0}
mark{background:var(--mark);color:inherit;border-radius:2px;padding:0 .1em}
aside{--tone:var(--info);--tone-bg:var(--info-bg);margin:1.4em 0;padding:.75em 1.1em;border-left:4px solid var(--tone);background:var(--tone-bg);border-radius:0 8px 8px 0}
aside>:last-child{margin-bottom:0}aside>:first-child{margin-top:0}
aside[data-tone=note]{--tone:var(--note);--tone-bg:var(--note-bg)}aside[data-tone=success]{--tone:var(--ok);--tone-bg:var(--ok-bg)}
aside[data-tone=warning]{--tone:var(--warn);--tone-bg:var(--warn-bg)}aside[data-tone=error]{--tone:var(--err);--tone-bg:var(--err-bg)}
@media (max-width:640px){body{font-size:15px}article{padding:24px 18px 60px}}`;
// The stylesheet clean articles were saved with before Dec 2026; recognized so they get the current one.
const LEGACY_READER_CSS = `body{margin:0;background:#fff;color:#172b4d;font:16px/1.7 -apple-system,"Segoe UI",system-ui,Roboto,"Hiragino Sans","Yu Gothic UI",sans-serif}
article{max-width:780px;margin:0 auto;padding:32px 28px 60px}
h1,h2,h3,h4{line-height:1.3;margin:1.6em 0 .5em}h1{font-size:28px}h2{font-size:22px}h3{font-size:18px}
p,ul,ol{margin:0 0 1em}img{max-width:100%;height:auto;border-radius:4px}
table{border-collapse:collapse;width:100%;margin:1em 0;font-size:14px;display:block;overflow-x:auto}td,th{border:1px solid #dcdfe4;padding:8px 10px;text-align:left;vertical-align:top}th{background:#f7f8f9}
blockquote{margin:1em 0;padding:4px 16px;border-left:3px solid #0c66e4;color:#44546f}
code,pre{font-family:ui-monospace,Consolas,monospace;background:#f1f2f4;border-radius:4px}code{padding:1px 5px;font-size:.9em}pre{padding:12px;overflow:auto}pre code{padding:0;background:none}
a{color:#0c66e4}hr{border:0;border-top:1px solid #dcdfe4;margin:2em 0}`;
const readerStyle = () => `<style data-rh-reader>${READER_CSS}</style>`;
/** A Reader document around already cleaned article HTML. */
export const wrapReader = (inner) => `<!DOCTYPE html><html><head><meta charset="utf-8"><base target="_blank">${readerStyle()}</head><body><article>${inner}</article></body></html>`;

/** Replaces the Reader stylesheet stored in a clean article with the current one. Other pages are returned unchanged. */
export function restyleReader(html) {
  const legacy = `<style>${LEGACY_READER_CSS}</style>`;
  const current = /<style data-rh-reader(?:="")?>[\s\S]*?<\/style>/;
  let out;
  if (html.includes(legacy)) out = html.replace(legacy, readerStyle);
  else if (current.test(html)) out = html.replace(current, readerStyle);
  else return html;
  // Older clean articles were saved before tidyArticle() existed.
  const doc = new DOMParser().parseFromString(out, 'text/html');
  tidyArticle(doc.querySelector('body > article') || doc.body);
  return '<!DOCTYPE html>' + doc.documentElement.outerHTML;
}

/* ---------- tidying article markup for reading ---------- */
const MEDIA = 'img,svg,video,audio,iframe,canvas,table,hr,picture,object,embed,math';
const isBlankText = (t) => !t.replace(/[\s\u00a0\u200b-\u200d\u2060\ufeff]+/g, '');
/** True for nodes that show nothing: whitespace (incl. &nbsp; and zero-width spaces), <br>, comments, empty elements. */
function isBlank(node) {
  if (node.nodeType === 3) return isBlankText(node.data);
  if (node.nodeType === 8) return true;
  if (node.nodeType !== 1) return false;
  return !node.matches(MEDIA) && !node.querySelector(MEDIA) && isBlankText(node.textContent);
}
/** Removes blank nodes at the start (or end) of an element, descending into its first (or last) child. */
function trimEdge(el, first) {
  for (let node = el; node && node.nodeType === 1 && !node.matches(MEDIA);) {
    const edge = () => (first ? node.firstChild : node.lastChild);
    while (edge() && isBlank(edge())) edge().remove();
    node = edge();
  }
}
/**
 * Wiki exports often start list items with &nbsp;, a zero-width space, <br> or an empty paragraph, which puts the
 * bullet on a line of its own. This trims those, unwraps a lone paragraph inside a list item, and drops empty
 * paragraphs used as spacers. Safe to run more than once.
 */
export function tidyArticle(root) {
  root.querySelectorAll('li').forEach((li) => {
    trimEdge(li, true); trimEdge(li, false);
    const only = li.firstElementChild;
    if (only && only.tagName === 'P' && li.childNodes.length === 1) only.replaceWith(...only.childNodes);
  });
  root.querySelectorAll('p').forEach((el) => { if (el.isConnected && isBlank(el)) el.remove(); });
}

/** Simple, synchronous Reader conversion (keeps tags, drops all styling). See toReaderAsync() in reader.js. */
export function toReader(html) {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const root = findArticle(doc);
  root.querySelectorAll('script,noscript,style,link,iframe,button,nav,form,input,select,textarea,[aria-hidden="true"],[hidden]').forEach((e) => e.remove());
  root.querySelectorAll('*').forEach((e) => {
    e.removeAttribute('style'); e.removeAttribute('class'); e.removeAttribute('id');
    for (const a of [...e.attributes]) if (/^on/i.test(a.name)) e.removeAttribute(a.name);
  });
  tidyArticle(root);
  return wrapReader(root.innerHTML);
}

export function extractText(html, doc) {
  doc ||= new DOMParser().parseFromString(html, 'text/html');
  const root = findArticle(doc).cloneNode(true);
  root.querySelectorAll('script,style,noscript,svg,nav,button').forEach((e) => e.remove());
  root.querySelectorAll('p,div,li,h1,h2,h3,h4,h5,h6,td,th,br,tr,section,article,pre,blockquote').forEach((e) => e.append(' '));
  return root.textContent.replace(/\s+/g, ' ').trim();
}

/** Adds <base target="_blank"> so links open outside the hub. */
export function withBase(html) {
  if (/<head[^>]*>/i.test(html)) return html.replace(/<head([^>]*)>/i, '<head$1><base target="_blank">');
  return '<base target="_blank">' + html;
}

/* ------------------------------------------------------------------ */
/* 6. Main entry point                                                 */
/* ------------------------------------------------------------------ */
/**
 * entries: from entriesFromFileList / entriesFromDataTransfer.
 * Returns { name, html, originalSize, size, kind, inlined, missing, otherHtml, ...analyze() }
 */
export async function importEntries(entries) {
  entries = await expandZips(entries);
  let htmls = entries.filter((e) => isHtml(e.path));
  const markdown = !htmls.length && entries.some((e) => isMarkdown(e.path));   // an .html wins over a README.md next to it
  if (markdown) htmls = entries.filter((e) => isMarkdown(e.path));
  if (!htmls.length) throw new Error('No .html or .md file found. Drop an .html file, a Markdown file, a .zip, or a folder that contains one.');
  // Pick the main page: the shallowest one, then index.html (README.md), then the largest.
  const isIndex = (p) => /(^|\/)(index\.html?|readme\.md)$/i.test(p);
  htmls.sort((a, b) => (a.path.split('/').length - b.path.split('/').length) || (isIndex(b.path) - isIndex(a.path)) || (b.size - a.size));
  const main = htmls[0];
  const bytes = await main.read();
  const name = main.path.split('/').pop();
  const page = markdown ? markdownToPage(new TextDecoder('utf-8').decode(bytes), name.replace(/\.[^.]+$/, '')) : null;
  let html = page ? page.html : decodeHtml(bytes);
  const assets = entries.filter((e) => e !== main && !isHtml(e.path) && !isMarkdown(e.path));
  let inlined = 0; let missing = [];
  let kind = 'single';
  if (assets.length) {
    kind = 'bundle';
    const res = await inlineAssets(html, main.path, assets);
    html = res.html; inlined = res.inlined; missing = res.missing;
  }
  const info = analyze(html);
  return {
    name,
    html,
    kind,
    markdown,
    originalSize: bytes.length + assets.reduce((s, e) => s + (e.size || 0), 0),
    size: new TextEncoder().encode(html).length,
    fileCount: entries.length,
    inlined,
    missing,
    otherHtml: htmls.slice(1).map((e) => e.path),
    ...info,
    title: page?.title || info.title || name.replace(/\.(html?|xhtml)$/i, ''),
    sourceUrl: page ? page.sourceUrl : info.sourceUrl,
    tags: page?.tags || [],
    ...(page ? { inlineImages: (html.match(/<img[^>]+src="data:image\//g) || []).length } : {}),   // not the stylesheet's icons
  };
}
