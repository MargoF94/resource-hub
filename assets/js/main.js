// Resource Hub: app controller (state, routing, rendering, actions).
import { $, $$, esc, ic, newId, fmtSize, fmtDate, fmtDateTime, initials, byteLength, store, session } from './util.js';
import { GitHubBackend, MANIFEST, SEARCH_INDEX, PAGES_DIR } from './github.js';
import { DemoBackend } from './demo.js';
import { importEntries, entriesFromFileList, entriesFromDataTransfer, toReader, withBase, extractText } from './importer.js';
import { KINDS, STATUS_KEYS, kindOf, statusText, colorsFor, detectLink, titleFromUrl, fetchOEmbed, fallbackThumb, embedUrl, urlAt, parseTime, fmtTime, linkText } from './links.js';
import { renderMarkdown } from './markdown.js';

const K = { config: 'rh.config', token: 'rh.token', starred: 'rh.starred', recent: 'rh.recent', expanded: 'rh.expanded', prefs: 'rh.prefs', opens: 'rh.opens' };
const MAX_TEXT = 20000;          // characters of plain text kept per page in search-index.json
const WARN_SIZE = 25 * 1048576;  // warn above 25 MB
const MAX_SIZE = 95 * 1048576;   // GitHub blobs are limited to 100 MB

const S = {
  backend: null, me: null,
  manifest: { version: 1, nodes: [] },
  searchIndex: null,
  view: 'home', current: null, version: null, mode: 'original', detailsTab: 'info', flash: null,
  linkTab: 'overview', player: null, editing: null,
  starred: new Set(store.get(K.starred, [])),
  recent: store.get(K.recent, []),
  expanded: new Set(store.get(K.expanded, [])),
  prefs: { defaultView: 'original', ...store.get(K.prefs, {}) },
  opens: store.get(K.opens, {}),
  cache: new Map(),
  details: new Map(),
};
S.mode = S.prefs.defaultView;

/* ================================================================== */
/* Manifest helpers                                                    */
/* ================================================================== */
const nodes = () => S.manifest.nodes;
const byId = (id) => nodes().find((n) => n.id === id);
const isItem = (n) => n?.type === 'page' || n?.type === 'link';
const sortNodes = (a, b) => (a.order ?? 0) - (b.order ?? 0) || a.title.localeCompare(b.title);
const kidsIn = (list, parent) => list.filter((n) => (n.parent ?? null) === (parent ?? null)).sort(sortNodes);
const kids = (parent) => kidsIn(nodes(), parent);
const nextOrderIn = (list, parent) => Math.max(-1, ...kidsIn(list, parent).map((k) => k.order ?? 0)) + 1;
function pathOf(id) {
  const out = []; const seen = new Set(); let n = byId(id);
  while (n && !seen.has(n.id)) { seen.add(n.id); out.unshift(n); n = byId(n.parent); }
  return out;
}
function descendants(id) {
  const out = []; const walk = (p) => kids(p).forEach((k) => { out.push(k); walk(k.id); });
  walk(id); return out;
}
const pages = () => nodes().filter((n) => n.type === 'page');
const items = () => nodes().filter(isItem);
const locationText = (n) => pathOf(n.parent).map((p) => p.title).join(' / ') || 'Top level';
const parseTags = (s) => [...new Set(String(s || '').split(',').map((t) => t.trim()).filter(Boolean))];
const safeUrl = (u) => (/^https?:\/\//i.test(u || '') ? u : '#');
function nodeIcon(n) {
  if (n.type === 'folder') return 'folder';
  if (n.type === 'link') return kindOf(n).icon;
  return 'file';
}
const filesOf = (n) => [n.file, n.data].filter(Boolean);

/* ================================================================== */
/* Feedback: toast, busy bar, errors                                   */
/* ================================================================== */
function toast(msg, isError = false) {
  const t = $('#toast');
  t.innerHTML = ic(isError ? 'warn' : 'check') + `<span>${esc(msg)}</span>`;
  t.style.background = isError ? '#ae2e24' : '';
  t.classList.add('show');
  clearTimeout(t._h); t._h = setTimeout(() => t.classList.remove('show'), isError ? 6000 : 2600);
}
let busyCount = 0;
function setBusy(d) { busyCount += d; $('#busy').classList.toggle('on', busyCount > 0); }
function fail(e) {
  console.error(e);
  toast(e?.message || String(e), true);
  if (e?.status === 401) { forgetToken(); showConnect('Your token is invalid or has expired. Paste a new one.'); }
}

/* ================================================================== */
/* Saving: every change is one commit (files + manifest + index)       */
/* ================================================================== */
let chain = Promise.resolve();
async function ensureIndex() {
  if (!S.searchIndex) {
    const t = await S.backend.readFile(SEARCH_INDEX);
    try { S.searchIndex = t ? JSON.parse(t) : {}; } catch { S.searchIndex = {}; }
  }
  return S.searchIndex;
}
function save({ message, mutate, files = [], index }) {
  const run = async () => {
    setBusy(1);
    try {
      const draft = structuredClone(S.manifest);
      mutate?.(draft);
      const changes = [...files, { path: MANIFEST, content: JSON.stringify(draft, null, 2) + '\n' }];
      let nextIndex = null;
      if (index) {
        nextIndex = { ...(await ensureIndex()) };
        index(nextIndex);
        changes.push({ path: SEARCH_INDEX, content: JSON.stringify(nextIndex) });
      }
      await S.backend.commit(changes, message);
      S.manifest = draft;
      if (nextIndex) S.searchIndex = nextIndex;
    } finally { setBusy(-1); }
  };
  const p = chain.then(run);
  chain = p.catch(() => {});
  return p;
}

/* ---------- link details (pages/<id>.json) ---------- */
const EMPTY_DETAILS = () => ({ description: '', notes: '', moments: [], highlights: [], howto: [] });
function getDetails(n) {
  if (!n?.data) return Promise.resolve(EMPTY_DETAILS());
  if (!S.details.has(n.id)) {
    const p = S.backend.readFile(n.data).then((t) => {
      try { return { ...EMPTY_DETAILS(), ...(t ? JSON.parse(t) : {}) }; } catch { return EMPTY_DETAILS(); }
    });
    S.details.set(n.id, p);
    p.catch(() => S.details.delete(n.id));
  }
  return S.details.get(n.id);
}
/** Saves pages/<id>.json (and optionally manifest changes) in one commit. */
async function saveDetails(n, details, message, mutate) {
  const now = new Date().toISOString();
  await save({
    message,
    files: [{ path: n.data, content: JSON.stringify(details, null, 2) + '\n' }],
    mutate: (d) => { const x = d.nodes.find((y) => y.id === n.id); x.updatedAt = now; mutate?.(x, d); },
    index: (idx) => { idx[n.id] = linkText(n, details).slice(0, MAX_TEXT); },
  });
  S.details.set(n.id, Promise.resolve(details));
}

/* ================================================================== */
/* Connect / token handling                                            */
/* ================================================================== */
function getToken() { return store.get(K.token) || session.get(K.token); }
function saveToken(token, remember) {
  forgetToken();
  if (remember) store.set(K.token, token); else session.set(K.token, token);
}
function forgetToken() { store.remove(K.token); session.remove(K.token); }

function showConnect(msg = '') {
  const cfg = store.get(K.config, {});
  $('#cRepo').value = cfg.repo || '';
  $('#cBranch').value = cfg.branch || 'main';
  $('#cToken').value = '';
  $('#cError').textContent = msg;
  $('#cChecks').innerHTML = '';
  $('#cInit').hidden = true;
  $('#connect').classList.add('open');
  $$('.scrim').forEach((s) => s.classList.remove('open'));
}
function setChecks(list) {
  $('#cChecks').innerHTML = list.map(([ok, html]) =>
    `<li class="${ok ? 'ok' : ''}"><span class="st">${ok ? ic('check') : ''}</span><span>${html}</span></li>`).join('');
}

async function connect(cfg, token, remember) {
  const be = new GitHubBackend({ ...cfg, token });
  const checks = [];
  $('#cError').textContent = '';
  $('#cConnect').disabled = true;
  setChecks([[false, 'Connecting…']]);
  try {
    const me = await be.connect();
    checks.push([true, `Signed in as <b>@${esc(me.login)}</b>`]);
    checks.push([true, `Repository <b>${esc(be.label)}</b> found` + (me.isPrivate ? ' (private)' : ' <b style="color:var(--danger)">(warning: this repository is PUBLIC)</b>')]);
    checks.push([me.canWrite, me.canWrite ? 'Write access' : 'No write access: give the token <b>Contents: Read and write</b>']);
    setChecks(checks);
    const manifest = await be.loadManifest();
    store.set(K.config, cfg);
    saveToken(token, remember);
    S.backend = be; S.me = me;
    if (!manifest) { $('#cInit').hidden = false; return; }
    checks.push([true, `<code>manifest.json</code> found: ${manifest.nodes.filter(isItem).length} resources`]);
    setChecks(checks);
    start(manifest);
  } catch (e) {
    setChecks(checks);
    $('#cError').textContent = e.message;
    if (e.status === 401) forgetToken();
  } finally {
    $('#cConnect').disabled = false;
  }
}

const CONTENT_README = `# Resource Hub content

This private repository stores the resources shown in Resource Hub.

- \`manifest.json\`: the sidebar tree and metadata
- \`search-index.json\`: plain text of each resource, used for search
- \`pages/<id>.html\`: saved pages (one self-contained HTML file each)
- \`pages/<id>.json\`: details and notes of link resources

Edit through the Resource Hub app so the manifest stays in sync.
`;

async function initRepo() {
  $('#cInitBtn').disabled = true;
  try {
    const manifest = { version: 1, nodes: [] };
    await S.backend.init([
      { path: MANIFEST, content: JSON.stringify(manifest, null, 2) + '\n' },
      { path: SEARCH_INDEX, content: '{}' },
      { path: 'README.md', content: CONTENT_README },
    ], 'Initialize Resource Hub');
    S.searchIndex = {};
    start(manifest);
    toast('Repository initialized');
  } catch (e) { $('#cError').textContent = e.message; } finally { $('#cInitBtn').disabled = false; }
}

async function startDemo() {
  S.backend = new DemoBackend();
  S.me = await S.backend.connect();
  S.searchIndex = null;
  start(await S.backend.loadManifest());
  // Build the demo search index from the sample files.
  const idx = {};
  for (const n of items()) {
    if (n.type === 'page') idx[n.id] = extractText(await S.backend.readFile(n.file) || '').slice(0, MAX_TEXT);
    else idx[n.id] = linkText(n, await getDetails(n));
  }
  S.searchIndex = idx;
  toast('Demo mode: changes are kept in this tab only');
}

function start(manifest) {
  S.manifest = manifest;
  S.cache.clear(); S.details.clear();
  if (S.backend.kind === 'github') S.searchIndex = null;
  $('#connect').classList.remove('open');
  const demo = S.backend.kind === 'demo';
  $('#repoName').textContent = demo ? 'Demo mode (not saved)' : S.backend.label;
  $('#repoPill .dot').style.background = demo ? '#ff8b00' : '';
  const av = $('#avatar');
  av.title = '@' + S.me.login;
  av.innerHTML = S.me.avatar ? `<img src="${esc(S.me.avatar)}" alt="">` : esc(initials(S.me.name));
  route();
}

/* ================================================================== */
/* Routing (#/, #/recent, #/starred, #/p/<id>)                         */
/* ================================================================== */
function route() {
  if (!S.backend) return;
  const [a, b] = location.hash.replace(/^#\/?/, '').split('/');
  const id = b && decodeURIComponent(b);
  const changed = id !== S.current;
  S.version = null;
  if (changed) { S.player = null; S.editing = null; S.linkTab = 'overview'; }
  if (a === 'p' && id && isItem(byId(id))) {
    S.view = 'page'; S.current = id;
    S.recent = [id, ...S.recent.filter((x) => x !== id)].slice(0, 30); store.set(K.recent, S.recent);
    pathOf(id).slice(0, -1).forEach((n) => S.expanded.add(n.id)); store.set(K.expanded, [...S.expanded]);
  } else if (a === 'recent' || a === 'starred') {
    S.view = a; S.current = null;
  } else {
    S.view = 'home'; S.current = null;
  }
  if (S.view !== 'page') closeDetails();
  render();
  $('#main').scrollTop = 0;
  closeMobileSide();
}
function go(hash) { if (location.hash === hash) route(); else location.hash = hash; }
const openPage = (id) => go('#/p/' + encodeURIComponent(id));
addEventListener('hashchange', route);

function render() {
  renderTree();
  const c = $('#content');
  const n = S.view === 'page' && byId(S.current);
  if (n?.type === 'link') { c.innerHTML = renderLinkPage(n); fillLink(n); }
  else if (n) { c.innerHTML = renderPage(); loadFrame(); }
  else if (S.view === 'recent' || S.view === 'starred') c.innerHTML = renderList(S.view);
  else c.innerHTML = renderHome();
  if ($('#details').classList.contains('open')) renderDetails();
}

/* ================================================================== */
/* Sidebar tree                                                        */
/* ================================================================== */
function renderTree() {
  const build = (parent) => kids(parent).map((n) => {
    const ch = kids(n.id); const open = S.expanded.has(n.id);
    return `<li><div class="node ${S.current === n.id && S.view === 'page' ? 'active' : ''} ${S.flash === n.id ? 'new' : ''}" data-id="${esc(n.id)}" draggable="true">
      <span class="twisty ${ch.length ? '' : 'leaf'} ${open ? 'open' : ''}" data-tw>${ic('chev')}</span>
      <span class="kind">${ic(nodeIcon(n))}</span>
      <span class="label" title="${esc(n.title)}">${esc(n.title)}</span>
      <button class="btn subtle icon more" data-more="${esc(n.id)}" title="More actions" aria-label="More actions">${ic('more')}</button></div>
      ${ch.length && open ? `<ul class="tree">${build(n.id)}</ul>` : ''}</li>`;
  }).join('');
  $('#tree').innerHTML = nodes().length ? build(null)
    : '<li style="padding:8px 10px;color:var(--text-muted);font-size:13px">Nothing here yet</li>';
  S.flash = null;
  $$('.nav-item').forEach((el) => el.classList.toggle('active', el.dataset.nav === S.view));
  const starCount = [...S.starred].filter(byId).length;
  $('#starCount').textContent = starCount || '';
}

$('#tree').addEventListener('click', (e) => {
  const more = e.target.closest('[data-more]');
  if (more) { e.stopPropagation(); openMenu(more.dataset.more, more); return; }
  const el = e.target.closest('.node'); if (!el) return;
  const n = byId(el.dataset.id);
  if (e.target.closest('[data-tw]') || n.type === 'folder') {
    S.expanded.has(n.id) ? S.expanded.delete(n.id) : S.expanded.add(n.id);
    store.set(K.expanded, [...S.expanded]);
    renderTree();
    return;
  }
  openPage(n.id);
});

// Drag and drop inside the tree moves items.
const NODE_MIME = 'application/x-rh-node';
const isNodeDrag = (e) => [...(e.dataTransfer?.types || [])].includes(NODE_MIME);
$('#tree').addEventListener('dragstart', (e) => {
  const el = e.target.closest('.node'); if (!el) return;
  e.dataTransfer.setData(NODE_MIME, el.dataset.id);
  e.dataTransfer.effectAllowed = 'move';
});
for (const zone of [$('#tree'), $('#contentHeader')]) {
  zone.addEventListener('dragover', (e) => {
    if (!isNodeDrag(e)) return;
    const target = e.target.closest('.node') || (zone.id === 'contentHeader' ? zone : null);
    if (!target) return;
    e.preventDefault();
    $$('.drop-target').forEach((x) => x !== target && x.classList.remove('drop-target'));
    target.classList.add('drop-target');
  });
  zone.addEventListener('dragleave', (e) => { e.target.closest?.('.drop-target')?.classList.remove('drop-target'); });
  zone.addEventListener('drop', (e) => {
    if (!isNodeDrag(e)) return;
    e.preventDefault();
    $$('.drop-target').forEach((x) => x.classList.remove('drop-target'));
    const id = e.dataTransfer.getData(NODE_MIME);
    const target = e.target.closest('.node');
    moveNode(id, target ? target.dataset.id : null);
  });
}

/* ================================================================== */
/* Context menu                                                        */
/* ================================================================== */
function openMenu(id, anchor) {
  const n = byId(id); if (!n) return;
  const m = $('#menu'); const r = anchor.getBoundingClientRect();
  let head = '';
  if (n.type === 'page') {
    head = `<button data-a="open">${ic('file')}Open</button>
       <button data-a="replace">${ic('replace')}Replace with new version…</button>
       <button data-a="download">${ic('download')}Download HTML</button><hr>`;
  } else if (n.type === 'link') {
    head = `<button data-a="open">${ic(nodeIcon(n))}Open in hub</button>
       <button data-a="openlink">${ic('ext')}Open link in new tab</button>
       <button data-a="copy">${ic('copy')}Copy URL</button>
       <button data-a="attach">${ic('upload')}${n.file ? 'Replace saved copy…' : 'Attach saved HTML copy…'}</button>
       ${n.file ? `<button data-a="unattach">${ic('trash')}Remove saved copy</button>` : ''}<hr>`;
  }
  m.innerHTML = head
    + `<button data-a="upload">${ic('plus')}Add resource inside…</button>
       <button data-a="folder">${ic('folder-plus')}New folder inside…</button><hr>
       <button data-a="edit">${ic('pencil')}${isItem(n) ? 'Edit details / move…' : 'Rename / move…'}</button>
       <button data-a="up">${ic('up')}Move up</button>
       <button data-a="down">${ic('down')}Move down</button>`
    + (isItem(n) ? `<button data-a="star">${ic('star')}${S.starred.has(id) ? 'Unstar' : 'Star'}</button>` : '')
    + `<hr><button data-a="delete" class="danger">${ic('trash')}Delete…</button>`;
  m.classList.add('open');
  m.style.left = Math.max(8, Math.min(r.left, innerWidth - m.offsetWidth - 8)) + 'px';
  m.style.top = Math.max(8, Math.min(r.bottom + 4, innerHeight - m.offsetHeight - 8)) + 'px';
  m.onclick = (ev) => {
    const a = ev.target.closest('[data-a]')?.dataset.a; if (!a) return;
    m.classList.remove('open');
    ({
      open: () => openPage(id),
      replace: () => openUpload({ replace: n }),
      download: () => downloadPage(n),
      openlink: () => { recordOpen(n); window.open(safeUrl(n.url), '_blank', 'noopener,noreferrer'); },
      copy: () => copyUrl(n),
      attach: () => openUpload({ attachTo: n }),
      unattach: () => removeCopy(n),
      upload: () => openUpload({ parent: id }),
      folder: () => openEdit({ parent: id }),
      edit: () => openEdit({ node: n }),
      up: () => reorder(id, -1),
      down: () => reorder(id, 1),
      star: () => toggleStar(id),
      delete: () => deleteNode(id),
    })[a]?.();
  };
}
document.addEventListener('click', (e) => {
  if (!e.target.closest('#menu') && !e.target.closest('[data-more]')) $('#menu').classList.remove('open');
  if (!e.target.closest('.search')) $('#sr').classList.remove('open');
});

/* ================================================================== */
/* Home and lists                                                      */
/* ================================================================== */
function rowHtml(n, right) {
  return `<div class="row" data-open="${esc(n.id)}"><div class="thumb">${ic(nodeIcon(n))}</div>
    <div class="t"><b>${esc(n.title)}</b><small>${esc(locationText(n))}</small></div>
    <span class="when">${right ?? esc(fmtDate(n.updatedAt))}</span></div>`;
}
const statusHtml = (n) => (statusText(n) ? `<span class="st-dot st-${esc(n.status)}"></span>${esc(statusText(n))}` : '');
function greeting() {
  const h = new Date().getHours();
  const part = h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening';
  const first = String(S.me?.name || '').split(' ')[0];
  return first && !/^demo$/i.test(first) ? `${part}, ${esc(first)}` : part;
}
function renderHome() {
  if (!nodes().length) {
    return `<div class="empty"><div class="thumb">${ic('plus')}</div><h2>Nothing here yet</h2>
      <p>Upload a saved HTML page or save a link. You can also drop a file or paste a URL anywhere in this window.</p>
      <div style="display:flex;gap:8px;justify-content:center;margin-top:18px;flex-wrap:wrap">
        <button class="btn primary" data-act="upload">${ic('upload')}Upload a page</button>
        <button class="btn" data-act="addlink">${ic('link')}Save a link</button>
        <button class="btn" data-act="folder">${ic('folder-plus')}Create a folder</button></div></div>`;
  }
  const all = items();
  const total = pages().reduce((s, p) => s + (p.size || 0), 0) + nodes().filter((n) => n.type === 'link' && n.file).reduce((s, p) => s + (p.size || 0), 0);
  const latest = [...all].sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
  const starred = [...S.starred].map(byId).filter(isItem);
  const upNext = nodes().filter((n) => n.type === 'link' && (n.status === 'todo' || n.status === 'doing'))
    .sort((a, b) => (a.status === 'doing' ? -1 : 0) - (b.status === 'doing' ? -1 : 0) || String(b.createdAt).localeCompare(String(a.createdAt)));
  return `<div class="hero"><div><h1>${greeting()}</h1><p>All your saved articles and resources in one place.</p></div>
      <button class="btn primary" data-act="upload">${ic('plus')}Add resource</button></div>
    <div class="stats">
      <div class="stat"><b>${pages().length}</b><span>Saved pages</span></div>
      <div class="stat"><b>${nodes().filter((n) => n.type === 'link').length}</b><span>Links</span></div>
      <div class="stat"><b>${nodes().filter((n) => n.type === 'folder').length}</b><span>Folders</span></div>
      <div class="stat"><b>${fmtSize(total) || '0 KB'}</b><span>Stored</span></div></div>
    <div class="home-grid">
      <div class="card"><h2>${ic('history')}Recently updated</h2>${latest.slice(0, 8).map((n) => rowHtml(n)).join('') || '<div class="home-empty-row">Nothing yet</div>'}</div>
      <div style="display:flex;flex-direction:column;gap:24px">
        <div class="card"><h2>${ic('playfill', 'style="fill:currentColor;stroke:none;width:12px;height:12px"')}Up next <span style="font-weight:400;color:var(--text-muted)">· to watch / read</span></h2>${upNext.slice(0, 6).map((n) => rowHtml(n, statusHtml(n))).join('') || '<div class="home-empty-row">Links marked "to watch / read" show up here</div>'}</div>
        <div class="card"><h2>${ic('star')}Starred</h2>${starred.map((n) => rowHtml(n, '')).join('') || '<div class="home-empty-row">Star resources to keep them here</div>'}</div>
        <div class="dropzone" data-act="upload">${ic('upload')}<b>Quick add</b>Drop an .html file, or paste a link (Ctrl+V), anywhere in this window</div>
      </div></div>`;
}
function renderList(kind) {
  const ids = kind === 'recent' ? S.recent : [...S.starred];
  const list = ids.map(byId).filter(isItem);
  return `<div class="hero"><div><h1>${kind === 'recent' ? 'Recently viewed' : 'Starred'}</h1>
    <p>${kind === 'recent' ? 'Resources you opened in this browser.' : 'Resources you starred in this browser.'}</p></div></div>
    <div class="card">${list.map((n) => rowHtml(n)).join('') || '<div class="home-empty-row">Nothing here yet</div>'}</div>`;
}

/* ================================================================== */
/* HTML page view                                                      */
/* ================================================================== */
function crumbsHtml(n) {
  return `<div class="crumbs"><a href="#/">Content</a>${pathOf(n.parent).map((c) => `<span class="sep">/</span>${isItem(c) ? `<a href="#/p/${encodeURIComponent(c.id)}">${esc(c.title)}</a>` : `<a data-crumb="${esc(c.id)}">${esc(c.title)}</a>`}`).join('')}</div>`;
}
function starBtn(n) {
  const on = S.starred.has(n.id);
  return `<button class="btn subtle icon" data-act="star" title="${on ? 'Unstar' : 'Star'}" style="${on ? 'color:#e2b203' : ''}">${ic('star', on ? 'style="fill:currentColor"' : '')}</button>`;
}
function frameHtml(n) {
  return `<div class="frame-wrap"><iframe id="pageFrame" title="${esc(n.title)}" referrerpolicy="no-referrer"
      sandbox="${n.allowScripts ? 'allow-scripts allow-popups allow-popups-to-escape-sandbox allow-forms allow-modals' : 'allow-same-origin allow-popups allow-popups-to-escape-sandbox'}"></iframe></div>
    <div class="frame-note">${ic('lock')}${n.allowScripts ? 'Page scripts are allowed in an isolated frame with no access to the hub or your token.' : 'Shown in a sandboxed frame: page scripts are blocked; styles and images work.'}</div>`;
}
const modeSeg = () => `<div class="seg" title="Display mode"><button class="${S.mode === 'original' ? 'on' : ''}" data-mode="original">Original</button><button class="${S.mode === 'reader' ? 'on' : ''}" data-mode="reader">Reader</button></div>`;
function versionBanner() {
  return S.version ? `<div class="version-banner">${ic('history')}<span>You are viewing an older version: <b>${esc(S.version.message)}</b> · ${esc(fmtDateTime(S.version.date))} · <code>${esc(S.version.sha.slice(0, 7))}</code></span>
      <button class="btn primary" data-act="restore">Restore this version</button><button class="btn" data-act="current">Back to current</button></div>` : '';
}
function renderPage() {
  const n = byId(S.current);
  return `${versionBanner()}
    <div class="page-top">${crumbsHtml(n)}
      <div class="toolbar">${modeSeg()}${starBtn(n)}
        ${n.sourceUrl ? `<a class="btn subtle icon hide-mobile" href="${esc(safeUrl(n.sourceUrl))}" target="_blank" rel="noopener noreferrer" title="Open original URL">${ic('ext')}</a>` : ''}
        <button class="btn subtle icon hide-mobile" data-act="download" title="Download HTML">${ic('download')}</button>
        <button class="btn subtle hide-mobile" data-act="replace">${ic('replace')}Replace</button>
        <button class="btn subtle icon" data-act="details" title="Details and history">${ic('info')}</button>
        <button class="btn subtle icon" data-more="${esc(n.id)}" title="More actions">${ic('more')}</button>
      </div></div>
    <h1 class="page-title">${esc(n.title)}</h1>
    <div class="meta">
      <span>Updated ${esc(fmtDate(n.updatedAt))}</span>
      ${n.size ? `<span>${esc(fmtSize(n.size))}</span>` : ''}
      ${n.importMode === 'clean' ? '<span class="tag">Clean article</span>' : ''}
      <span>${(n.tags || []).map((t) => `<span class="tag">${esc(t)}</span>`).join('')}</span></div>
    ${frameHtml(n)}`;
}

/* ---------- page frame (HTML pages and saved copies of links) ---------- */
async function getPageHtml(n, ref) {
  const key = ref ? `${ref}:${n.file}` : `${n.file}@${n.copiedAt || n.updatedAt}`;
  if (!S.cache.has(key)) {
    const p = S.backend.readFile(n.file, ref);
    S.cache.set(key, p);
    p.catch(() => S.cache.delete(key));
  }
  return S.cache.get(key);
}
let frameSeq = 0;
async function loadFrame() {
  const n = byId(S.current); const f = $('#pageFrame'); if (!n?.file || !f) return;
  const seq = ++frameSeq;
  fitFrame(f);
  f.srcdoc = '<p style="font:14px system-ui,sans-serif;color:#626f86;padding:40px;text-align:center">Loading…</p>';
  let html;
  try { setBusy(1); html = await getPageHtml(n, n.type === 'page' ? S.version?.sha : undefined); } catch (e) { fail(e); return; } finally { setBusy(-1); }
  if (seq !== frameSeq || !document.contains(f)) return;
  if (html == null) {
    f.srcdoc = `<p style="font:14px system-ui,sans-serif;color:#c9372c;padding:40px">The file <code>${esc(n.file)}</code> was not found in the repository.</p>`;
    return;
  }
  f.onload = () => { fitFrame(f); wireAnchors(f); setTimeout(() => fitFrame(f), 700); };
  f.srcdoc = S.mode === 'reader' ? toReader(html) : withBase(html);
}
function fitFrame(f) {
  const main = $('#main');
  const top = f.getBoundingClientRect().top - main.getBoundingClientRect().top + main.scrollTop;
  const fill = Math.max(480, main.clientHeight - top - 40);
  let h = fill;
  try { const d = f.contentDocument; if (d?.documentElement) h = Math.max(fill, d.documentElement.scrollHeight); } catch { /* isolated frame */ }
  f.style.height = h + 'px';
}
// In-page "#anchor" links would otherwise open a new tab because of <base target=_blank>.
function wireAnchors(f) {
  let d; try { d = f.contentDocument; } catch { return; }
  if (!d) return;
  d.addEventListener('click', (e) => {
    const a = e.target.closest?.('a[href^="#"]'); if (!a) return;
    e.preventDefault();
    const id = decodeURIComponent(a.getAttribute('href').slice(1));
    const el = id && (d.getElementById(id) || d.getElementsByName(id)[0]);
    el?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });
}
addEventListener('resize', () => { const f = $('#pageFrame'); if (f) fitFrame(f); });

/* ================================================================== */
/* Link page view                                                      */
/* ================================================================== */
const grad = (n) => { const [a, b] = n.colors || colorsFor(n.domain); return `linear-gradient(135deg, ${a}, ${b})`; };
const favHtml = (n) => `<span class="fav" style="background:${(n.colors || colorsFor(n.domain))[0]}">${esc((n.domain || '?')[0].toUpperCase())}</span>`;

function renderLinkPage(n) {
  return `<div class="page-top">${crumbsHtml(n)}
      <div class="toolbar">
        ${S.linkTab === 'copy' ? modeSeg() : ''}
        ${starBtn(n)}
        <button class="btn subtle icon" data-act="copy" title="Copy URL">${ic('copy')}</button>
        <button class="btn subtle" data-act="editlink">${ic('pencil')}Edit</button>
        <button class="btn subtle icon" data-act="details" title="Details and history">${ic('info')}</button>
        <button class="btn subtle icon" data-more="${esc(n.id)}" title="More actions">${ic('more')}</button>
      </div></div>
    <div id="lpBody"><div class="loading">Loading…</div></div>`;
}
let linkSeq = 0;
async function fillLink(n) {
  const seq = ++linkSeq;
  let d;
  try { d = await getDetails(n); } catch (e) { fail(e); d = EMPTY_DETAILS(); }
  if (seq !== linkSeq || S.current !== n.id || !$('#lpBody')) return;
  $('#lpBody').innerHTML = linkBody(n, d, {});
  if (S.linkTab === 'copy' && n.file) loadFrame();
  focusInlineForm();
}
const refreshLink = () => { const n = byId(S.current); if (n?.type === 'link') fillLink(n); };
// Re-renders only the notes/moments/highlights area so a playing video keeps playing.
async function refreshSections() {
  const n = byId(S.current); if (n?.type !== 'link') return;
  const d = await getDetails(n);
  const el = $('#lpSections');
  if (!el || S.current !== n.id) { refreshLink(); return; }
  el.innerHTML = linkSections(n, d, {});
  focusInlineForm();
}
function focusInlineForm() {
  const ta = $('#lpBody .inline-form textarea, #lpBody .inline-form input');
  if (ta) { ta.focus(); if (ta.setSelectionRange && ta.value) ta.setSelectionRange(ta.value.length, ta.value.length); }
}

function linkHero(n, opts) {
  const k = kindOf(n);
  if (n.embed && !opts.preview && S.player?.id === n.id) {
    return `<div class="player"><iframe src="${esc(embedUrl(n.embed, S.player.start))}" title="${esc(n.title)}"
      allow="autoplay; encrypted-media; picture-in-picture; fullscreen" allowfullscreen referrerpolicy="strict-origin-when-cross-origin"
      sandbox="allow-scripts allow-same-origin allow-popups allow-presentation"></iframe></div>`;
  }
  const thumb = n.thumb ? `<img class="thumb-img" src="${esc(n.thumb)}" alt="" referrerpolicy="no-referrer" onerror="this.remove()">` : '';
  if ((n.kind === 'video' || n.kind === 'course') && n.embed) {
    return `<div class="lp-hero ${thumb ? 'has-img' : ''}" data-act="play" title="Play here" style="background:${grad(n)}">${thumb}<div class="play">${ic('playfill')}</div>
      <div class="cap"><span>${esc(n.provider)} · plays here (privacy-enhanced embed)</span><span>${esc(n.byline || '')}</span></div></div>`;
  }
  if (n.kind === 'video' || n.kind === 'course') {
    return `<a class="lp-hero ${thumb ? 'has-img' : ''}" href="${esc(safeUrl(n.url))}" target="_blank" rel="noopener noreferrer" data-act="openlink" style="background:${grad(n)}">${thumb}<div class="play">${ic('playfill')}</div>
      <div class="cap"><span>Opens on ${esc(n.domain)}</span><span>${esc(n.byline || '')}</span></div></a>`;
  }
  if (n.kind === 'article' || n.kind === 'doc') {
    return `<a class="lp-card" href="${esc(safeUrl(n.url))}" target="_blank" rel="noopener noreferrer" data-act="openlink"><div class="img" style="background:${grad(n)}">${thumb}</div>
      <div class="txt"><small>${favHtml(n)}${esc(n.domain)}</small><b>${esc(n.title)}</b>${n.byline ? `<p>${esc(n.byline)}</p>` : ''}
      <small style="margin-top:10px;color:var(--brand)">${ic('ext')}Read on ${esc(n.domain)}</small></div></a>`;
  }
  return `<a class="lp-hero cover" href="${esc(safeUrl(n.url))}" target="_blank" rel="noopener noreferrer" data-act="openlink" style="background:${grad(n)}"><div style="text-align:center">
      <div class="tile" style="color:${(n.colors || colorsFor(n.domain))[0]}">${esc((n.domain || '?')[0].toUpperCase())}</div>
      <div style="font-weight:600">${esc(n.domain)}</div><div style="font-size:12px;opacity:.85">${n.internal ? 'Internal · ' : ''}Opens in a new tab</div></div></a>`;
}

function notesSection(n, d, opts) {
  if (S.editing === 'notes' && !opts.preview) {
    return `<div class="inline-form" data-form="notes"><textarea id="edNotes" placeholder="Markdown: **bold**, *italic*, - lists, ## headings, [links](https://…)">${esc(d.notes || '')}</textarea>
      <div class="acts"><span class="hint">Markdown supported · Ctrl+Enter to save</span><button class="btn subtle" data-act="cancel">Cancel</button><button class="btn primary" data-act="savenotes">Save notes</button></div></div>`;
  }
  if (d.notes?.trim()) return `<div class="notes">${renderMarkdown(d.notes)}</div>`;
  const chips = ['Why I saved this', 'Key takeaways', 'Action items'];
  if (n.kind === 'video' || n.kind === 'course') chips.push('Transcript');
  if (n.kind === 'tool') chips.splice(0, 3, 'Access', 'Who to ask', 'Gotchas');
  return `<div class="prompt">${ic('note')} No notes yet. A few lines now save you from re-watching or re-reading later.
    <div class="chips">${chips.map((c) => `<button data-prompt="${esc(c)}">+ ${esc(c)}</button>`).join('')}</div></div>`;
}
function typeSection(n, d, opts) {
  const editing = !opts.preview && S.editing;
  if (n.kind === 'video' || n.kind === 'course') {
    const list = [...(d.moments || [])].sort((a, b) => a.t - b.t);
    const form = editing === 'moment' ? `<div class="inline-form" data-form="moment" style="margin-bottom:8px"><div class="row2">
        <input id="edTime" placeholder="12:30" value="${S.player?.id === n.id && S.player.start ? fmtTime(S.player.start) : ''}"><input id="edText" placeholder="What happens here?"></div>
        <div class="acts"><span class="hint">Time as mm:ss or h:mm:ss</span><button class="btn subtle" data-act="cancel">Cancel</button><button class="btn primary" data-act="savemoment">Add</button></div></div>` : '';
    return `<div class="lp-sec"><h3>${ic('clock')}Key moments${opts.preview ? '' : `<button class="btn subtle" data-act="addmoment">${ic('plus')}Add moment</button>`}</h3>${form}
      ${list.length ? list.map((m) => `<div class="moment"><button class="ts" data-ts="${m.t}">${esc(fmtTime(m.t))}</button><span>${esc(m.text)}</span>${opts.preview ? '' : `<button class="del" data-del="moments:${d.moments.indexOf(m)}" title="Remove">${ic('x')}</button>`}</div>`).join('')
        : (form ? '' : `<div class="prompt">Bookmark timestamps worth coming back to. Clicking one ${n.embed ? 'jumps the player to that moment' : 'opens the video at that time'}.</div>`)}</div>`;
  }
  if (n.kind === 'article' || n.kind === 'doc') {
    const form = editing === 'highlight' ? `<div class="inline-form" data-form="highlight" style="margin-bottom:8px"><textarea id="edQuote" style="min-height:70px;font-family:inherit" placeholder="Paste a quote worth remembering"></textarea>
        <input id="edWhere" placeholder="Where (section, page…) - optional" style="margin-top:6px">
        <div class="acts"><button class="btn subtle" data-act="cancel">Cancel</button><button class="btn primary" data-act="savehl">Add</button></div></div>` : '';
    const list = d.highlights || [];
    return `<div class="lp-sec"><h3>${ic('pencil')}Highlights${opts.preview ? '' : `<button class="btn subtle" data-act="addhl">${ic('plus')}Add highlight</button>`}</h3>${form}
      ${list.length ? list.map((h, i) => `<div class="hl"><div>${esc(h.quote)}${h.where ? `<small>${esc(h.where)}</small>` : ''}</div>${opts.preview ? '' : `<button class="del" data-del="highlights:${i}" title="Remove">${ic('x')}</button>`}</div>`).join('')
        : (form ? '' : '<div class="prompt">Paste quotes worth remembering.</div>')}</div>`;
  }
  if (n.kind === 'tool') {
    const form = editing === 'step' ? `<div class="inline-form" data-form="step" style="margin-bottom:8px"><input id="edStep" placeholder="e.g. Set the Region filter before exporting">
        <div class="acts"><button class="btn subtle" data-act="cancel">Cancel</button><button class="btn primary" data-act="savestep">Add</button></div></div>` : '';
    const list = d.howto || [];
    return `<div class="lp-sec"><h3>${ic('check')}How I use it${opts.preview ? '' : `<button class="btn subtle" data-act="addstep">${ic('plus')}Add step</button>`}</h3>${form}
      ${list.length ? `<ol class="steps-list">${list.map((s, i) => `<li>${esc(s)}${opts.preview ? '' : `<button class="del" data-del="howto:${i}" title="Remove">${ic('x')}</button>`}</li>`).join('')}</ol>`
        : (form ? '' : '<div class="prompt">Write down the steps you always forget.</div>')}</div>`;
  }
  return '';
}

function linkSections(n, d, opts) {
  return `${d.description ? `<div class="lp-sec"><h3>${ic('info')}About</h3><p class="lp-desc">${esc(d.description)}<small>${d.descriptionSource ? `From ${esc(d.descriptionSource)}` : 'Written by you'}</small></p></div>` : ''}
    <div class="lp-sec"><h3>${ic('note')}My notes${opts.preview || S.editing === 'notes' ? '' : `<button class="btn subtle" data-act="notes">${ic('pencil')}${d.notes?.trim() ? 'Edit' : 'Add notes'}</button>`}</h3>${notesSection(n, d, opts)}</div>
    ${typeSection(n, d, opts)}`;
}
function linkBody(n, d, opts) {
  const k = kindOf(n);
  const stats = S.opens[n.id] || {};
  const related = opts.preview ? [] : items().filter((x) => x.id !== n.id && ((x.tags || []).some((t) => (n.tags || []).includes(t)) || (x.parent && x.parent === n.parent))).slice(0, 5);
  const statusCard = k.status ? `<h4 style="margin-top:16px">Status</h4><div class="status-seg">${k.status.map((s, i) => `<button data-status="${STATUS_KEYS[i]}" class="${n.status === STATUS_KEYS[i] ? 'on' : ''}">${esc(s)}</button>`).join('')}</div>` : '';
  let copyCard;
  if (n.file) copyCard = `<p style="margin:0 0 10px;font-size:13px;color:var(--text-muted)">Saved ${esc(fmtDate(n.copiedAt))} · ${esc(fmtSize(n.size))}</p><button class="btn wide" data-ltab="copy">${ic('file')}View saved copy</button>`;
  else if (n.kind === 'video' || n.kind === 'course') copyCard = '<p style="margin:0;font-size:13px;color:var(--text-muted)">Videos can\'t be saved as HTML. Tip: paste the transcript into your notes to make the video searchable.</p>';
  else if (n.kind === 'tool') copyCard = '<p style="margin:0;font-size:13px;color:var(--text-muted)">Live tools have nothing to save offline. Keep access info and how-tos in your notes.</p>';
  else copyCard = `<p style="margin:0 0 10px;font-size:13px;color:var(--text-muted)">No offline copy. Attach a SingleFile copy so you can still read it if the link breaks or changes.</p>${opts.preview ? '' : `<button class="btn wide" data-act="attach">${ic('upload')}Attach saved HTML copy</button>`}`;

  const tabs = n.file && !opts.preview ? `<div class="lp-tabs"><button class="${S.linkTab !== 'copy' ? 'on' : ''}" data-ltab="overview">Overview</button><button class="${S.linkTab === 'copy' ? 'on' : ''}" data-ltab="copy">Saved copy</button></div>` : '';
  const head = `<div class="lp-type"><span class="chip ${k.cls}">${ic(k.icon)}${esc(k.label)}</span>${favHtml(n)}<span>${esc(n.domain || '')}</span>${n.byline ? `<span>· ${esc(n.byline)}</span>` : ''}${n.internal ? '<span class="tag">Internal</span>' : ''}</div>
    <h1 class="page-title">${esc(n.title || 'Untitled')}</h1>
    <div class="meta"><span>Added ${esc(fmtDate(n.createdAt))}</span>${n.updatedAt && fmtDate(n.updatedAt) !== fmtDate(n.createdAt) ? `<span>Updated ${esc(fmtDate(n.updatedAt))}</span>` : ''}<span>${(n.tags || []).map((t) => `<span class="tag">${esc(t)}</span>`).join('')}</span></div>${tabs}`;
  if (S.linkTab === 'copy' && n.file && !opts.preview) return head + `<div style="margin-top:16px">${frameHtml(n)}</div>`;

  return `${head}
    <div class="lp-grid">
      <div>
        ${linkHero(n, opts)}
        <div id="${opts.preview ? '' : 'lpSections'}">${linkSections(n, d, opts)}</div>
      </div>
      <aside>
        <div class="side-card"><h4>Resource</h4>
          <a class="btn primary wide" href="${esc(safeUrl(n.url))}" target="_blank" rel="noopener noreferrer" data-act="openlink">${ic('ext')}${n.kind === 'video' ? `Watch on ${esc(n.provider || n.domain)}` : n.kind === 'tool' ? 'Open tool' : 'Open resource'}</a>
          <div class="urlrow"><code title="${esc(n.url)}">${esc(n.url)}</code><button class="btn subtle icon" data-act="copy" title="Copy URL">${ic('copy')}</button></div>
          ${statusCard}
          <dl class="side-kv"><dt>Added</dt><dd>${esc(fmtDate(n.createdAt))}</dd><dt>Last opened</dt><dd id="${opts.preview ? '' : 'lpLast'}">${stats.last ? esc(fmtDate(stats.last)) : 'Never'}</dd><dt>Opened</dt><dd id="${opts.preview ? '' : 'lpCount'}">${openCount(stats.count)}</dd></dl>
        </div>
        <div class="side-card"><h4>Offline copy</h4>${copyCard}</div>
        ${opts.preview ? '' : `<div class="side-card"><h4>Related in your hub</h4>${related.map((r) => `<div class="rel" data-open="${esc(r.id)}">${ic(nodeIcon(r))}<span>${esc(r.title)}</span></div>`).join('') || '<span style="font-size:13px;color:var(--text-muted)">Add tags to see related resources</span>'}</div>`}
      </aside>
    </div>`;
}

const openCount = (c) => `${c || 0} time${c === 1 ? '' : 's'} <span style="color:var(--text-muted)">(this browser)</span>`;
function recordOpen(n) {
  const s = S.opens[n.id] || { count: 0 };
  S.opens[n.id] = { count: (s.count || 0) + 1, last: new Date().toISOString() };
  store.set(K.opens, S.opens);
  if (S.current === n.id && $('#lpCount')) { $('#lpCount').innerHTML = openCount(S.opens[n.id].count); $('#lpLast').textContent = fmtDate(S.opens[n.id].last); }
}
async function copyUrl(n) {
  try { await navigator.clipboard.writeText(n.url); toast('URL copied'); } catch { prompt('Copy the URL:', n.url); }
}

/* ---------- link actions ---------- */
async function setStatus(n, status) {
  const next = n.status === status ? '' : status;
  // Update the buttons right away (and don't re-render, so a playing video keeps playing).
  $$('#content [data-status]').forEach((b) => b.classList.toggle('on', b.dataset.status === next));
  try {
    await save({ message: `Mark "${n.title}" as ${statusText({ ...n, status: next }) || 'no status'}`, mutate: (d) => { d.nodes.find((x) => x.id === n.id).status = next; } });
  } catch (e) { fail(e); $$('#content [data-status]').forEach((b) => b.classList.toggle('on', b.dataset.status === n.status)); }
}
async function updateDetails(n, change, message) {
  try {
    const d = structuredClone(await getDetails(n));
    change(d);
    await saveDetails(n, d, message);
    S.editing = null;
    refreshSections();
  } catch (e) { fail(e); }
}

/* ---------- content clicks ---------- */
$('#content').addEventListener('click', (e) => {
  const more = e.target.closest('[data-more]');
  if (more) { e.stopPropagation(); openMenu(more.dataset.more, more); return; }
  const row = e.target.closest('[data-open]'); if (row) { openPage(row.dataset.open); return; }
  const crumb = e.target.closest('[data-crumb]');
  if (crumb) { S.expanded.add(crumb.dataset.crumb); store.set(K.expanded, [...S.expanded]); renderTree(); return; }
  const m = e.target.closest('[data-mode]');
  if (m) { S.mode = m.dataset.mode; render(); return; }
  const n = byId(S.current);
  const st = e.target.closest('[data-status]'); if (st && n) { setStatus(n, st.dataset.status); return; }
  const lt = e.target.closest('[data-ltab]'); if (lt && n) { S.linkTab = lt.dataset.ltab; render(); return; }
  const ts = e.target.closest('[data-ts]');
  if (ts && n) {
    const t = +ts.dataset.ts;
    if (n.embed) {
      const live = S.player?.id === n.id && $('#lpBody .player iframe');
      S.player = { id: n.id, start: t };
      if (live) live.src = embedUrl(n.embed, t); else refreshLink();
      $('#main').scrollTo({ top: 0, behavior: 'smooth' });
    }
    else { recordOpen(n); window.open(urlAt(n, t), '_blank', 'noopener,noreferrer'); }
    return;
  }
  const pr = e.target.closest('[data-prompt]');
  if (pr && n) {
    getDetails(n).then((d) => {
      d.notes = (d.notes ? d.notes.trimEnd() + '\n\n' : '') + `## ${pr.dataset.prompt}\n- `;
      S.editing = 'notes'; refreshSections();
    });
    return;
  }
  const del = e.target.closest('[data-del]');
  if (del && n) {
    const [field, i] = del.dataset.del.split(':');
    updateDetails(n, (d) => { d[field].splice(+i, 1); }, `Edit ${field} of "${n.title}"`);
    return;
  }
  const actEl = e.target.closest('[data-act]'); const a = actEl?.dataset.act; if (!a) return;
  if (a === 'openlink') { recordOpen(n); return; } // the <a> itself opens the new tab
  ({
    upload: () => openUpload({}),
    addlink: () => openUpload({ kind: 'link' }),
    folder: () => openEdit({ parent: null }),
    star: () => toggleStar(n.id),
    details: () => toggleDetails(),
    replace: () => openUpload({ replace: n }),
    download: () => downloadPage(n),
    restore: () => restoreVersion(n, S.version),
    current: () => { S.version = null; render(); },
    copy: () => copyUrl(n),
    editlink: () => openEdit({ node: n }),
    attach: () => openUpload({ attachTo: n }),
    play: () => { S.player = { id: n.id, start: 0 }; refreshLink(); },
    notes: () => { S.editing = 'notes'; refreshSections(); },
    addmoment: () => { S.editing = 'moment'; refreshSections(); },
    addhl: () => { S.editing = 'highlight'; refreshSections(); },
    addstep: () => { S.editing = 'step'; refreshSections(); },
    cancel: () => { S.editing = null; S.details.delete(n.id); refreshSections(); },
    savenotes: () => { const v = $('#edNotes').value; updateDetails(n, (d) => { d.notes = v; }, `Edit notes of "${n.title}"`); },
    savemoment: () => {
      const t = parseTime($('#edTime').value); const text = $('#edText').value.trim();
      if (!Number.isFinite(t) || !text) { toast('Enter a time (mm:ss) and a description', true); return; }
      updateDetails(n, (d) => { d.moments = [...(d.moments || []), { t, text }]; }, `Add moment to "${n.title}"`);
    },
    savehl: () => {
      const quote = $('#edQuote').value.trim(); const where = $('#edWhere').value.trim();
      if (!quote) return;
      updateDetails(n, (d) => { d.highlights = [...(d.highlights || []), { quote, where }]; }, `Add highlight to "${n.title}"`);
    },
    savestep: () => {
      const s = $('#edStep').value.trim(); if (!s) return;
      updateDetails(n, (d) => { d.howto = [...(d.howto || []), s]; }, `Add step to "${n.title}"`);
    },
  })[a]?.();
});
$('#content').addEventListener('keydown', (e) => {
  const form = e.target.closest('.inline-form'); if (!form) return;
  const map = { notes: 'savenotes', moment: 'savemoment', highlight: 'savehl', step: 'savestep' };
  if (e.key === 'Escape') { e.stopPropagation(); form.querySelector('[data-act=cancel]').click(); }
  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey || e.target.tagName === 'INPUT')) { e.preventDefault(); form.querySelector(`[data-act=${map[form.dataset.form]}]`)?.click(); }
});

function toggleStar(id) {
  S.starred.has(id) ? S.starred.delete(id) : S.starred.add(id);
  store.set(K.starred, [...S.starred]);
  render();
}
async function downloadPage(n) {
  try {
    const html = await getPageHtml(n, S.version?.sha);
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([html], { type: 'text/html' }));
    a.download = (n.title.replace(/[\\/:*?"<>|]+/g, ' ').trim() || 'page') + '.html';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  } catch (e) { fail(e); }
}

/* ================================================================== */
/* Details panel                                                       */
/* ================================================================== */
function toggleDetails() { $('#details').classList.toggle('open'); renderDetails(); }
function closeDetails() { $('#details').classList.remove('open'); }
$('#closeDetails').onclick = closeDetails;
$$('#details .tabs button').forEach((b) => { b.onclick = () => { S.detailsTab = b.dataset.tab; renderDetails(); }; });

async function renderDetails() {
  const n = byId(S.current);
  if (!n || S.view !== 'page') { closeDetails(); return; }
  $$('#details .tabs button').forEach((b) => b.classList.toggle('on', b.dataset.tab === S.detailsTab));
  const body = $('#detailsBody');
  const historyFile = n.type === 'link' ? n.data : n.file;
  if (S.detailsTab === 'info') {
    const gh = S.backend.fileUrl(historyFile);
    const rows = n.type === 'link'
      ? `<dt>Title</dt><dd>${esc(n.title)}</dd>
        <dt>Type</dt><dd>Link · ${esc(kindOf(n).label)}</dd>
        <dt>URL</dt><dd><a href="${esc(safeUrl(n.url))}" target="_blank" rel="noopener noreferrer">${esc(n.url)}</a></dd>
        <dt>Player</dt><dd>${n.embed ? `${esc(n.provider)} embed` : 'None (opens in a new tab)'}</dd>
        <dt>Status</dt><dd>${esc(statusText(n) || '–')}</dd>
        <dt>Location</dt><dd>${esc(locationText(n))}</dd>
        <dt>Repo files</dt><dd><code>${esc(n.data)}</code>${n.file ? `<br><code>${esc(n.file)}</code> (saved copy)` : ''}</dd>`
      : `<dt>Title</dt><dd>${esc(n.title)}</dd>
        <dt>Location</dt><dd>${esc(locationText(n))}</dd>
        <dt>Repo file</dt><dd><code>${esc(n.file)}</code></dd>
        <dt>Size</dt><dd>${esc(fmtSize(n.size))}</dd>
        <dt>Stored as</dt><dd>${n.importMode === 'clean' ? 'Clean article' : 'Original page'}</dd>
        <dt>Scripts</dt><dd>${n.allowScripts ? '<span class="badge warn">Allowed (isolated)</span>' : '<span class="badge">Blocked</span>'}</dd>
        <dt>Source</dt><dd>${n.sourceUrl ? `<a href="${esc(safeUrl(n.sourceUrl))}" target="_blank" rel="noopener noreferrer">${esc(n.sourceUrl)}</a>` : '–'}</dd>`;
    body.innerHTML = `<dl class="kv">${rows}
      <dt>Tags</dt><dd>${(n.tags || []).map((t) => `<span class="tag">${esc(t)}</span>`).join('') || '–'}</dd>
      <dt>Created</dt><dd>${esc(fmtDateTime(n.createdAt))}</dd>
      <dt>Updated</dt><dd>${esc(fmtDateTime(n.updatedAt))}</dd></dl>
      <div style="padding:0 16px 16px;display:flex;gap:8px;flex-wrap:wrap">
        <button class="btn" id="dEdit">${ic('pencil')}Edit details</button>
        ${gh ? `<a class="btn" href="${esc(gh)}" target="_blank" rel="noopener">${ic('git')}View on GitHub</a>` : ''}</div>`;
    $('#dEdit').onclick = () => openEdit({ node: n });
    return;
  }
  body.innerHTML = '<div class="loading">Loading history…</div>';
  try {
    const list = await S.backend.history(historyFile);
    if (S.current !== n.id || S.detailsTab !== 'history') return;
    const isPage = n.type === 'page';
    body.innerHTML = `<div style="padding:12px 16px 4px;font-size:12px;color:var(--text-muted)">${isPage ? 'Every change to this page is a git commit.' : 'Changes to the notes and details of this link. Status and moves are recorded in manifest.json.'}</div>`
      + list.map((c, i) => `<div class="commit ${(S.version ? S.version.sha === c.sha : i === 0) ? 'current' : ''}">
        <span class="avatar">${esc(initials(c.author))}</span><div><b>${esc(c.message)}</b>
        <small>${esc(c.author)} · ${esc(fmtDateTime(c.date))} · <code>${esc(c.sha.slice(0, 7))}</code></small>
        ${i === 0 ? '<span class="badge" style="margin-top:6px">Current version</span>'
          : isPage ? `<button class="btn" data-view="${i}">View</button> <button class="btn subtle" data-restore="${i}">Restore</button>`
            : `<button class="btn subtle" data-restore="${i}">Restore</button>`}</div></div>`).join('')
      || '<div class="home-empty-row">No history found.</div>';
    body.onclick = (e) => {
      const v = e.target.closest('[data-view]'); const r = e.target.closest('[data-restore]');
      if (v) { S.version = list[+v.dataset.view]; render(); $('#main').scrollTop = 0; }
      if (r) (isPage ? restoreVersion : restoreLinkVersion)(n, list[+r.dataset.restore]);
    };
  } catch (e) { body.innerHTML = `<div class="home-empty-row">${esc(e.message)}</div>`; }
}

async function restoreVersion(n, version) {
  if (!version || !confirm(`Restore "${n.title}" to the version from ${fmtDateTime(version.date)}?\nThis saves it as a new version; nothing is lost.`)) return;
  try {
    const html = await S.backend.readFile(n.file, version.sha);
    if (html == null) throw new Error('That version of the file could not be read.');
    const now = new Date().toISOString();
    await save({
      message: `Restore "${n.title}" to ${version.sha.slice(0, 7)}`,
      files: [{ path: n.file, content: html }],
      mutate: (d) => Object.assign(d.nodes.find((x) => x.id === n.id), { updatedAt: now, size: byteLength(html) }),
      index: (idx) => { idx[n.id] = extractText(html).slice(0, MAX_TEXT); },
    });
    S.cache.set(`${n.file}@${now}`, Promise.resolve(html));
    S.version = null; render(); toast('Version restored');
  } catch (e) { fail(e); }
}
async function restoreLinkVersion(n, version) {
  if (!version || !confirm(`Restore the notes and details of "${n.title}" to ${fmtDateTime(version.date)}?`)) return;
  try {
    const text = await S.backend.readFile(n.data, version.sha);
    if (text == null) throw new Error('That version could not be read.');
    await saveDetails(n, { ...EMPTY_DETAILS(), ...JSON.parse(text) }, `Restore details of "${n.title}" to ${version.sha.slice(0, 7)}`);
    render(); toast('Version restored');
  } catch (e) { fail(e); }
}

/* ================================================================== */
/* Tree mutations                                                      */
/* ================================================================== */
async function moveNode(id, parent) {
  const n = byId(id); if (!n || id === parent) return;
  if (parent && pathOf(parent).some((p) => p.id === id)) { toast('An item cannot be moved inside itself', true); return; }
  if ((n.parent ?? null) === (parent ?? null)) return;
  const target = parent ? byId(parent).title : 'top level';
  try {
    await save({
      message: `Move "${n.title}" to ${parent ? `"${target}"` : 'top level'}`,
      mutate: (d) => { const x = d.nodes.find((y) => y.id === id); x.order = nextOrderIn(d.nodes, parent); x.parent = parent; },
    });
    if (parent) S.expanded.add(parent);
    render(); toast(`Moved to ${target}`);
  } catch (e) { fail(e); }
}
async function reorder(id, dir) {
  const n = byId(id); const sibs = kids(n.parent); const i = sibs.findIndex((s) => s.id === id); const j = i + dir;
  if (j < 0 || j >= sibs.length) return;
  const ids = sibs.map((s) => s.id); [ids[i], ids[j]] = [ids[j], ids[i]];
  try {
    await save({ message: `Reorder "${n.title}"`, mutate: (d) => ids.forEach((sid, k) => { d.nodes.find((x) => x.id === sid).order = k; }) });
    render();
  } catch (e) { fail(e); }
}
async function deleteNode(id) {
  const n = byId(id); if (!n) return;
  const all = [n, ...descendants(id)];
  const itemCount = all.filter(isItem).length;
  const extra = all.length > 1 ? `\n\nThis also deletes ${all.length - 1} item(s) inside it (${itemCount} resource(s) in total).` : '';
  if (!confirm(`Delete "${n.title}"?${extra}\n\nIt disappears from the hub. Old versions remain in the repository's git history.`)) return;
  const ids = new Set(all.map((x) => x.id));
  try {
    await save({
      message: `Delete "${n.title}"`,
      files: all.flatMap(filesOf).map((path) => ({ path, content: null })),
      mutate: (d) => { d.nodes = d.nodes.filter((x) => !ids.has(x.id)); },
      index: (idx) => ids.forEach((x) => delete idx[x]),
    });
    ids.forEach((x) => { S.starred.delete(x); S.details.delete(x); }); store.set(K.starred, [...S.starred]);
    toast('Deleted');
    if (ids.has(S.current)) go('#/'); else render();
  } catch (e) { fail(e); }
}
async function removeCopy(n) {
  if (!n.file || !confirm(`Remove the saved HTML copy of "${n.title}"? The link and notes stay. The copy remains in git history.`)) return;
  try {
    const d = structuredClone(await getDetails(n)); delete d.copyText;
    await save({
      message: `Remove saved copy of "${n.title}"`,
      files: [{ path: n.file, content: null }, { path: n.data, content: JSON.stringify(d, null, 2) + '\n' }],
      mutate: (m) => { const x = m.nodes.find((y) => y.id === n.id); delete x.file; delete x.size; delete x.copiedAt; delete x.importMode; delete x.allowScripts; },
      index: (idx) => { idx[n.id] = linkText(n, d).slice(0, MAX_TEXT); },
    });
    S.details.set(n.id, Promise.resolve(d));
    S.linkTab = 'overview'; render(); toast('Saved copy removed');
  } catch (e) { fail(e); }
}

/* ================================================================== */
/* Location picker                                                     */
/* ================================================================== */
function locationOptions(selected, exclude) {
  const banned = new Set(exclude ? [exclude, ...descendants(exclude).map((d) => d.id)] : []);
  const out = ['<option value="">Top level</option>'];
  const walk = (parent, depth) => kids(parent).forEach((n) => {
    if (banned.has(n.id)) return;
    out.push(`<option value="${esc(n.id)}" ${n.id === selected ? 'selected' : ''}>${'    '.repeat(depth)}${n.type === 'folder' ? '📁' : n.type === 'link' ? '🔗' : '📄'} ${esc(n.title)}</option>`);
    walk(n.id, depth + 1);
  });
  walk(null, 0);
  return out.join('');
}

/* ================================================================== */
/* Edit details / new folder                                           */
/* ================================================================== */
let editing = null; // { node } or { parent }
async function openEdit({ node, parent }) {
  editing = { node, parent };
  const isPage = node?.type === 'page'; const isLink = node?.type === 'link';
  $('#editTitle').textContent = node ? (isLink ? 'Edit link' : isPage ? 'Edit page details' : 'Edit folder') : 'New folder';
  $('#eTitle').value = node?.title || '';
  $('#eParent').innerHTML = locationOptions(node ? node.parent : parent, node?.id);
  $('#ePageOnly').hidden = !isPage;
  $('#eLinkOnly').hidden = !isLink;
  $('#eTagsWrap').hidden = !isItem(node);
  $('#eTags2').value = (node?.tags || []).join(', ');
  $('#eSource').value = node?.sourceUrl || '';
  $('#eScripts').checked = !!node?.allowScripts;
  if (isLink) {
    $('#eUrl').value = node.url; $('#eKind').value = node.kind || 'other'; $('#eByline').value = node.byline || '';
    $('#eDesc').value = '';
    getDetails(node).then((d) => { if (editing.node === node) $('#eDesc').value = d.description || ''; }).catch(fail);
  }
  $('#eSave').textContent = node ? 'Save' : 'Create folder';
  $('#editScrim').classList.add('open');
  setTimeout(() => $('#eTitle').focus(), 30);
}
$('#editForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const title = $('#eTitle').value.trim(); if (!title) return;
  const parent = $('#eParent').value || null;
  const { node } = editing;
  $('#eSave').disabled = true;
  const moveTo = (x, d) => { if ((x.parent ?? null) !== parent) { x.order = nextOrderIn(d.nodes, parent); x.parent = parent; } };
  try {
    if (node?.type === 'link') {
      const url = $('#eUrl').value.trim();
      const info = detectLink(url);
      if (!info) { toast('Enter a valid URL starting with https://', true); return; }
      const d = structuredClone(await getDetails(node));
      const desc = $('#eDesc').value.trim();
      if (desc !== (d.description || '')) { d.description = desc; delete d.descriptionSource; }
      const fields = { title, url: info.url, kind: $('#eKind').value, byline: $('#eByline').value.trim(), tags: parseTags($('#eTags2').value) };
      if (info.url !== node.url) Object.assign(fields, { domain: info.domain, provider: info.provider, embed: info.embed, internal: info.internal, colors: colorsFor(info.domain), thumb: info.embed ? (node.embed?.id === info.embed.id ? node.thumb : fallbackThumb(info.embed)) : '' });
      if (!KINDS[fields.kind].status && node.status) fields.status = '';
      await saveDetails({ ...node, ...fields }, d, `Edit "${title}"`, (x, m) => { moveTo(x, m); Object.assign(x, fields); });
      toast('Saved');
    } else if (node) {
      const fields = { title };
      if (node.type === 'page') Object.assign(fields, { tags: parseTags($('#eTags2').value), sourceUrl: $('#eSource').value.trim(), allowScripts: $('#eScripts').checked });
      await save({ message: `Edit "${title}"`, mutate: (d) => { const x = d.nodes.find((y) => y.id === node.id); moveTo(x, d); Object.assign(x, fields); } });
      toast('Saved');
    } else {
      const id = newId('f');
      await save({ message: `Create folder "${title}"`, mutate: (d) => d.nodes.push({ id, type: 'folder', title, parent, order: nextOrderIn(d.nodes, parent) }) });
      S.flash = id; toast('Folder created');
    }
    if (parent) S.expanded.add(parent);
    store.set(K.expanded, [...S.expanded]);
    $('#editScrim').classList.remove('open');
    render();
  } catch (err) { fail(err); } finally { $('#eSave').disabled = false; }
});

/* ================================================================== */
/* Add resource dialog                                                 */
/* ================================================================== */
const U = { res: null, replace: null, attachTo: null, pv: 'original', seq: 0, kind: 'html', link: null, linkSeq: 0, titleDirty: false, descDirty: false };

function openUpload({ parent, replace, attachTo, entries, kind, url } = {}) {
  if (!S.backend) return;
  Object.assign(U, { res: null, replace: replace || null, attachTo: attachTo || null, pv: 'original', link: null, titleDirty: false, descDirty: false });
  const fixed = replace || attachTo;
  $('#upTitle').textContent = replace ? `Replace "${replace.title}" with a new version` : attachTo ? `Attach a saved copy to "${attachTo.title}"` : 'Add resource';
  $('#kindSwitch').hidden = !!fixed;
  $('#upMeta').hidden = !!attachTo;
  // HTML side
  $('#drop').hidden = false; $('#upFields').hidden = true; $('#upProgress').hidden = true; $('#upLoading').hidden = true;
  $('#upError').textContent = '';
  $('#pvFrame').hidden = true; $('#pvPh').hidden = false; $('#pvFrame').srcdoc = '';
  const defParent = replace ? replace.parent : parent !== undefined ? parent : (S.view === 'page' ? byId(S.current)?.parent : null);
  $('#fParent').innerHTML = locationOptions(defParent ?? null, replace?.id);
  $$('input[name=mode]').forEach((r) => { r.checked = r.value === ((replace || attachTo)?.importMode || 'original'); });
  $('#fScripts').checked = !!(replace || attachTo)?.allowScripts;
  $$('[data-pv]').forEach((x) => x.classList.toggle('on', x.dataset.pv === 'original'));
  // Link side
  $('#lParent').innerHTML = locationOptions(defParent ?? null);
  $('#lUrl').value = ''; $('#lDetect').innerHTML = ''; $('#lFields').hidden = true; $('#lPreview').hidden = true; $('#lPh').hidden = false;
  ['#lTitle', '#lDesc', '#lTags', '#lNotes', '#lByline'].forEach((s) => { $(s).value = ''; });
  $('#upFoot span').innerHTML = S.backend.kind === 'demo' ? 'Demo mode: saved in this tab only'
    : `Saved as one commit to <code>${esc(S.backend.branch)}</code> in <code>${esc(S.backend.label)}</code>`;
  setKind(fixed ? 'html' : (kind || 'html'));
  $('#uploadScrim').classList.add('open');
  if (entries) processEntries(entries);
  if (url) { $('#lUrl').value = url; onLinkInput(); }
  else if (U.kind === 'link') setTimeout(() => $('#lUrl').focus(), 30);
}
function setKind(k) {
  U.kind = k;
  $$('#kindSwitch .kind').forEach((b) => b.classList.toggle('on', b.dataset.kind === k));
  $('#linkForm').hidden = k !== 'link'; $('#linkPv').hidden = k !== 'link';
  $('#htmlForm').hidden = k === 'link'; $('#htmlPv').hidden = k === 'link';
  $('#doUpload').textContent = k === 'link' ? 'Add link' : U.replace || U.attachTo ? 'Save' : 'Upload';
  $('#doUpload').disabled = k === 'link' ? !U.link : !U.res || U.res.size > MAX_SIZE;
}
$$('#kindSwitch .kind').forEach((b) => { b.onclick = () => { setKind(b.dataset.kind); if (b.dataset.kind === 'link') $('#lUrl').focus(); }; });

/* ---------- HTML page upload ---------- */
async function processEntries(entriesOrPromise) {
  const seq = ++U.seq;
  if (U.kind !== 'html') setKind('html');
  $('#drop').hidden = true; $('#upFields').hidden = true; $('#upLoading').hidden = false; $('#upError').textContent = '';
  try {
    const res = await importEntries(await entriesOrPromise);
    if (seq !== U.seq) return;
    U.res = res;
    fillUploadForm(res);
  } catch (e) {
    if (seq !== U.seq) return;
    console.error(e);
    $('#drop').hidden = false;
    $('#upError').textContent = e.message || String(e);
  } finally {
    if (seq === U.seq) $('#upLoading').hidden = true;
  }
}

function fillUploadForm(res) {
  $('#upFields').hidden = false;
  $('#fName').textContent = res.name;
  $('#fSize').textContent = `${fmtSize(res.size)}${res.kind === 'bundle' ? ` (from ${res.fileCount} files)` : ''} · ${res.words.toLocaleString()} words`;
  const b = (cls, text, icon = '') => `<span class="badge ${cls}">${icon ? ic(icon) : ''}${esc(text)}</span>`;
  const badges = [];
  if (res.kind === 'bundle') badges.push(b('', `Bundled into one file: ${res.inlined} assets inlined`, 'check'));
  else if (res.isSingleFile) badges.push(b('', 'Saved with SingleFile (self-contained)', 'check'));
  if (res.inlineImages && res.kind !== 'bundle') badges.push(b('', `${res.inlineImages} inline images`));
  if (res.kind === 'single' && res.brokenImages) badges.push(b('warn', `${res.brokenImages} local images missing: also add the _files folder (or upload a .zip)`, 'warn'));
  if (res.remoteImages) badges.push(b('warn', `${res.remoteImages} images load from the web`));
  if (res.scripts) badges.push(b('warn', `${res.scripts} scripts (blocked unless allowed)`));
  if (res.otherHtml.length) badges.push(b('warn', `${res.otherHtml.length} other .html file(s) ignored`));
  if (res.size > MAX_SIZE) badges.push(b('warn', 'Too large for GitHub (max ~95 MB)', 'warn'));
  else if (res.size > WARN_SIZE) badges.push(b('warn', 'Large file: may be slow to load', 'warn'));
  $('#detected').innerHTML = badges.join('');
  $('#missingBox').innerHTML = res.missing.length
    ? `<div style="font-size:12px;color:var(--warn);margin:-6px 0 4px">${res.missing.length} referenced file(s) were not found and will not show:</div><ul class="missing">${res.missing.slice(0, 30).map((m) => `<li>${esc(m)}</li>`).join('')}</ul>` : '';
  $('#fTitle').value = U.replace ? U.replace.title : res.title;
  $('#fTags').value = (U.replace?.tags || []).join(', ');
  $('#fSource').value = res.sourceUrl || U.replace?.sourceUrl || '';
  updateCommitMsg();
  const dup = !U.replace && !U.attachTo && res.sourceUrl && pages().find((p) => p.sourceUrl && p.sourceUrl === res.sourceUrl);
  $('#dupAlert').innerHTML = dup ? `<div class="alert">${ic('warn')}<div>A page from this source already exists: <b>${esc(dup.title)}</b>.
    <div class="acts"><button class="btn primary" type="button" data-dup="replace">Replace it (new version)</button><button class="btn" type="button" data-dup="new">Upload as a new page</button></div></div></div>` : '';
  if (dup) {
    $('#dupAlert').onclick = (e) => {
      const a = e.target.closest('[data-dup]')?.dataset.dup; if (!a) return;
      if (a === 'replace') {
        U.replace = dup;
        $('#upTitle').textContent = `Replace "${dup.title}" with a new version`;
        $('#doUpload').textContent = 'Save';
        $('#fTitle').value = dup.title; $('#fTags').value = (dup.tags || []).join(', ');
        $('#fParent').innerHTML = locationOptions(dup.parent, dup.id);
        updateCommitMsg();
      }
      $('#dupAlert').innerHTML = '';
    };
  }
  $('#doUpload').disabled = res.size > MAX_SIZE;
  U.pv = $('input[name=mode]:checked').value === 'clean' ? 'reader' : 'original';
  $$('[data-pv]').forEach((x) => x.classList.toggle('on', x.dataset.pv === U.pv));
  showPreview();
}
function updateCommitMsg() {
  $('#fCommit').value = U.attachTo ? `Attach saved copy to "${U.attachTo.title}"` : `${U.replace ? 'Replace' : 'Upload'} "${$('#fTitle').value.trim()}"`;
}
$('#fTitle').addEventListener('input', updateCommitMsg);
$$('[data-pv]').forEach((b) => { b.onclick = () => { U.pv = b.dataset.pv; $$('[data-pv]').forEach((x) => x.classList.toggle('on', x === b)); showPreview(); }; });
$$('input[name=mode]').forEach((r) => { r.onchange = () => { U.pv = r.value === 'clean' ? 'reader' : 'original'; $$('[data-pv]').forEach((x) => x.classList.toggle('on', x.dataset.pv === U.pv)); showPreview(); }; });
function showPreview() {
  if (!U.res) return;
  const f = $('#pvFrame'); f.hidden = false; $('#pvPh').hidden = true;
  f.srcdoc = U.pv === 'reader' ? toReader(U.res.html) : withBase(U.res.html);
  $('#pvLabel').textContent = `Preview · ${U.pv === 'reader' ? 'Reader (article only)' : 'Original as saved'} · scripts blocked`;
}

// File pickers and the drop zone.
$('#pickFilesBtn').onclick = (e) => { e.stopPropagation(); $('#pickFiles').click(); };
$('#pickFolderBtn').onclick = (e) => { e.stopPropagation(); $('#pickFolder').click(); };
$('#drop').onclick = () => $('#pickFiles').click();
$('#changeFile').onclick = () => { $('#upFields').hidden = true; $('#drop').hidden = false; U.res = null; $('#doUpload').disabled = true; };
for (const id of ['#pickFiles', '#pickFolder']) {
  $(id).onchange = (e) => { if (e.target.files.length) processEntries(entriesFromFileList(e.target.files)); e.target.value = ''; };
}
const drop = $('#drop');
['dragover', 'dragenter'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add('over'); }));
['dragleave', 'drop'].forEach((ev) => drop.addEventListener(ev, () => drop.classList.remove('over')));
drop.addEventListener('drop', (e) => { e.preventDefault(); processEntries(entriesFromDataTransfer(e.dataTransfer)); });

// Dropping files anywhere in the window opens the dialog.
const isFileDrag = (e) => [...(e.dataTransfer?.types || [])].includes('Files');
let dragDepth = 0;
addEventListener('dragenter', (e) => { if (isFileDrag(e) && S.backend && !$('#uploadScrim').classList.contains('open')) { dragDepth++; document.body.classList.add('drop-over'); } });
addEventListener('dragleave', (e) => { if (isFileDrag(e) && dragDepth) { dragDepth--; if (!dragDepth) document.body.classList.remove('drop-over'); } });
addEventListener('dragover', (e) => { if (isFileDrag(e)) e.preventDefault(); });
addEventListener('drop', (e) => {
  if (!isFileDrag(e)) return;
  e.preventDefault(); dragDepth = 0; document.body.classList.remove('drop-over');
  if (e.target.closest?.('#drop') || !S.backend || $('#connect').classList.contains('open')) return;
  const entries = entriesFromDataTransfer(e.dataTransfer);
  if ($('#uploadScrim').classList.contains('open')) processEntries(entries); else openUpload({ entries });
});
// Pasting a URL anywhere (outside text fields) opens Add resource → Link.
document.addEventListener('paste', (e) => {
  if (!S.backend || $('#connect').classList.contains('open') || /INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName || '')) return;
  const t = (e.clipboardData?.getData('text') || '').trim();
  if (!/^https?:\/\/\S+$/i.test(t)) return;
  e.preventDefault();
  openUpload({ kind: 'link', url: t });
});

/* ---------- link form ---------- */
let linkTimer;
$('#lUrl').addEventListener('input', () => { clearTimeout(linkTimer); linkTimer = setTimeout(onLinkInput, 250); });
$('#lTitle').addEventListener('input', () => { U.titleDirty = true; updateLinkPreview(); });
$('#lDesc').addEventListener('input', () => { U.descDirty = true; updateLinkPreview(); });
['#lKind', '#lStatus', '#lTags', '#lNotes', '#lByline', '#lParent'].forEach((s) => $(s).addEventListener('input', updateLinkPreview));
$('#lKind').addEventListener('change', () => { if (!KINDS[$('#lKind').value].status) $('#lStatus').value = ''; else if (!$('#lStatus').value) $('#lStatus').value = 'todo'; updateLinkPreview(); });
$('#lPreview').addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); });

function detectCard(info, state) {
  if (info.embed) {
    const how = state === 'loading' ? 'Looking up the title…' : state === 'ok' ? `Title, channel and thumbnail were filled in from ${esc(info.provider)}'s public oEmbed service.` : `${esc(info.provider)} didn't return details (private or removed video?). Fill in the title yourself.`;
    return `<div class="detect">${ic(state === 'fail' ? 'warn' : 'check')}<div><b>${esc(info.provider)} video · can play inside the hub</b><small>${how}</small></div></div>`;
  }
  if (info.internal) return `<div class="detect">${ic('lock')}<div><b>Internal link (${esc(info.domain)})</b><small>Nothing is fetched from this address, so private URLs never leave your browser. The title is guessed from the URL; edit it if needed.</small></div></div>`;
  return `<div class="detect">${ic('info')}<div><b>Web page (${esc(info.domain)}) · shown as a preview card</b><small>Browsers don't let the hub read other sites, so add a title and description yourself. You can attach a saved HTML copy later.</small></div></div>`;
}
async function onLinkInput() {
  const raw = $('#lUrl').value.trim();
  const info = detectLink(raw);
  const seq = ++U.linkSeq;
  if (!info) {
    U.link = null; $('#lFields').hidden = true; $('#lPreview').hidden = true; $('#lPh').hidden = false; $('#doUpload').disabled = true;
    $('#lDetect').innerHTML = raw ? `<div class="detect" style="color:var(--danger)">${ic('warn')}<div><b>That doesn't look like a web address</b><small>Paste a full URL starting with https://</small></div></div>` : '';
    return;
  }
  const dup = nodes().find((n) => n.type === 'link' && n.url === info.url);
  const dupHtml = dup ? `<div class="alert">${ic('warn')}<div>Already in your hub: <b>${esc(dup.title)}</b><div class="acts"><button class="btn" type="button" data-opendup="${esc(dup.id)}">Open it</button></div></div></div>` : '';
  U.link = { ...info, colors: colorsFor(info.domain), thumb: fallbackThumb(info.embed), descriptionSource: '' };
  $('#lDetect').innerHTML = detectCard(info, info.oembed ? 'loading' : 'none') + dupHtml;
  $('#lFields').hidden = false;
  if (!U.titleDirty) $('#lTitle').value = titleFromUrl(info.url);
  $('#lKind').value = info.kind;
  $('#lStatus').value = KINDS[info.kind].status ? 'todo' : '';
  $('#lDescHint').textContent = 'Shown under "About"';
  $('#doUpload').disabled = false;
  updateLinkPreview();
  if (info.oembed) {
    const meta = await fetchOEmbed(info);
    if (seq !== U.linkSeq) return;
    $('#lDetect').innerHTML = detectCard(info, meta ? 'ok' : 'fail') + dupHtml;
    if (meta) {
      if (!U.titleDirty && meta.title) $('#lTitle').value = meta.title;
      if (!$('#lByline').value && meta.byline) $('#lByline').value = meta.byline;
      if (meta.thumb) U.link.thumb = meta.thumb;
      if (!U.descDirty && meta.description) { $('#lDesc').value = meta.description; U.link.descriptionSource = info.provider; $('#lDescHint').textContent = `From ${info.provider}`; }
      updateLinkPreview();
    }
  }
}
$('#lDetect').addEventListener('click', (e) => {
  const b = e.target.closest('[data-opendup]'); if (!b) return;
  $('#uploadScrim').classList.remove('open'); openPage(b.dataset.opendup);
});
function linkDraft() {
  const l = U.link;
  const now = new Date().toISOString();
  const node = {
    type: 'link', title: $('#lTitle').value.trim() || titleFromUrl(l.url), url: l.url, domain: l.domain, provider: l.provider, kind: $('#lKind').value,
    embed: l.embed, thumb: l.thumb || '', byline: $('#lByline').value.trim(), internal: l.internal, colors: l.colors,
    status: $('#lStatus').value, tags: parseTags($('#lTags').value), createdAt: now, updatedAt: now,
  };
  const desc = $('#lDesc').value.trim();
  const details = { ...EMPTY_DETAILS(), description: desc, notes: $('#lNotes').value.trim() };
  if (desc && l.descriptionSource && !U.descDirty) details.descriptionSource = l.descriptionSource;
  if (l.start) details.moments = [{ t: l.start, text: 'Starting point from the shared link' }];
  return { node, details };
}
function updateLinkPreview() {
  if (!U.link) return;
  const { node, details } = linkDraft();
  $('#lPh').hidden = true; $('#lPreview').hidden = false;
  $('#lPreview').innerHTML = `<div class="lp-scale">${linkBody({ ...node, id: '_preview' }, details, { preview: true })}</div>`;
}

/* ---------- save (both kinds) ---------- */
function progress(steps) {
  $('#htmlForm').hidden = false; $('#linkForm').hidden = true;
  $('#drop').hidden = true; $('#upFields').hidden = true; $('#upProgress').hidden = false; $('#doUpload').disabled = true;
  $('#progList').innerHTML = steps.map((s) => `<li><span class="st"></span>${esc(s)}</li>`).join('');
  const lis = $$('#progList li');
  return (i) => lis.forEach((li, k) => {
    li.className = k < i ? 'done' : k === i ? 'run' : '';
    li.querySelector('.st').innerHTML = k < i ? ic('check') : '';
  });
}
function restoreForm() {
  $('#upProgress').hidden = true;
  if (U.kind === 'link') { $('#htmlForm').hidden = true; $('#linkForm').hidden = false; } else { $('#upFields').hidden = false; }
  $('#doUpload').disabled = false;
}

async function saveLink() {
  const { node, details } = linkDraft();
  const id = newId('l');
  const parent = $('#lParent').value || null;
  Object.assign(node, { id, parent, data: `${PAGES_DIR}${id}.json`, createdBy: S.me.login });
  const step = progress(['Preparing the link', `Committing ${node.data}, manifest and search index`, 'Updating the sidebar']);
  step(1);
  try {
    await save({
      message: `Add link "${node.title}"`,
      files: [{ path: node.data, content: JSON.stringify(details, null, 2) + '\n' }],
      mutate: (d) => d.nodes.push({ ...node, order: nextOrderIn(d.nodes, parent) }),
      index: (idx) => { idx[id] = linkText(node, details).slice(0, MAX_TEXT); },
    });
    S.details.set(id, Promise.resolve(details));
    step(3);
    S.flash = id;
    $('#uploadScrim').classList.remove('open');
    openPage(id);
    toast('Link added');
  } catch (e) { fail(e); restoreForm(); }
}

$('#doUpload').onclick = async () => {
  if (U.kind === 'link') { if (U.link) saveLink(); return; }
  const res = U.res; if (!res) return;
  const mode = $('input[name=mode]:checked').value;
  const allowScripts = $('#fScripts').checked;
  const html = mode === 'clean' ? toReader(res.html) : res.html;
  const text = res.text.slice(0, MAX_TEXT);
  const now = new Date().toISOString();
  const step = progress(['Preparing the page', `Committing page, manifest and search index (${fmtSize(byteLength(html))})`, 'Updating the sidebar']);
  step(1);
  try {
    let id;
    if (U.attachTo) {
      const link = U.attachTo; id = link.id;
      const file = link.file || `${PAGES_DIR}${id}.html`;
      const d = structuredClone(await getDetails(link)); d.copyText = text;
      await save({
        message: $('#fCommit').value.trim() || `Attach saved copy to "${link.title}"`,
        files: [{ path: file, content: html }, { path: link.data, content: JSON.stringify(d, null, 2) + '\n' }],
        mutate: (m) => Object.assign(m.nodes.find((y) => y.id === id), { file, size: byteLength(html), copiedAt: now, updatedAt: now, importMode: mode, allowScripts }),
        index: (idx) => { idx[id] = linkText(link, d).slice(0, MAX_TEXT); },
      });
      S.details.set(id, Promise.resolve(d));
      S.cache.set(`${file}@${now}`, Promise.resolve(html));
      S.linkTab = 'copy';
    } else {
      const title = $('#fTitle').value.trim() || res.title || 'Untitled';
      const parent = $('#fParent').value || null;
      const tags = parseTags($('#fTags').value);
      const sourceUrl = $('#fSource').value.trim();
      const message = $('#fCommit').value.trim() || `Upload "${title}"`;
      if (U.replace) {
        const node = U.replace; id = node.id;
        await save({
          message,
          files: [{ path: node.file, content: html }],
          mutate: (d) => {
            const x = d.nodes.find((y) => y.id === id);
            if ((x.parent ?? null) !== parent) { x.order = nextOrderIn(d.nodes, parent); x.parent = parent; }
            Object.assign(x, { title, tags, sourceUrl, importMode: mode, allowScripts, size: byteLength(html), updatedAt: now });
          },
          index: (idx) => { idx[id] = text; },
        });
        S.cache.set(`${node.file}@${now}`, Promise.resolve(html));
      } else {
        id = newId('p');
        const file = `${PAGES_DIR}${id}.html`;
        await save({
          message,
          files: [{ path: file, content: html }],
          mutate: (d) => d.nodes.push({
            id, type: 'page', title, parent, order: nextOrderIn(d.nodes, parent), file, sourceUrl, tags,
            importMode: mode, allowScripts, size: byteLength(html), createdBy: S.me.login, createdAt: now, updatedAt: now,
          }),
          index: (idx) => { idx[id] = text; },
        });
        S.cache.set(`${file}@${now}`, Promise.resolve(html));
      }
    }
    step(3);
    S.flash = id;
    const msg = U.attachTo ? 'Saved copy attached' : U.replace ? 'New version saved' : 'Page uploaded';
    $('#uploadScrim').classList.remove('open');
    if (S.current === id) render(); else openPage(id);
    toast(msg);
  } catch (e) {
    fail(e);
    restoreForm();
  }
};

/* ================================================================== */
/* Search                                                              */
/* ================================================================== */
const q = $('#q'); const sr = $('#sr');
let searchTimer;
function highlight(text, term) {
  const i = text.toLowerCase().indexOf(term.toLowerCase());
  if (i < 0) return esc(text);
  return esc(text.slice(0, i)) + '<mark>' + esc(text.slice(i, i + term.length)) + '</mark>' + esc(text.slice(i + term.length));
}
async function doSearch() {
  const term = q.value.trim();
  if (!term || !S.backend) { sr.classList.remove('open'); return; }
  const t = term.toLowerCase();
  const run = (idx) => {
    const res = [];
    for (const n of items()) {
      const inTitle = n.title.toLowerCase().includes(t);
      const inTags = (n.tags || []).some((g) => g.toLowerCase().includes(t));
      const inUrl = n.type === 'link' && n.url.toLowerCase().includes(t);
      const text = idx?.[n.id] || '';
      const i = text.toLowerCase().indexOf(t);
      if (!inTitle && !inTags && !inUrl && i < 0) continue;
      res.push({ n, score: inTitle ? 3 : inTags ? 2 : 1, snip: i >= 0 ? (i > 50 ? '…' : '') + text.slice(Math.max(0, i - 50), i + 90) + '…' : (inUrl ? n.url : locationText(n)) });
    }
    res.sort((a, b) => b.score - a.score || a.n.title.localeCompare(b.n.title));
    sr.innerHTML = res.length
      ? `<div style="padding:4px 10px 6px;font-size:11px;color:var(--text-muted);font-weight:700;text-transform:uppercase">${res.length} result${res.length > 1 ? 's' : ''}${idx ? '' : ' · loading text…'}</div>`
        + res.slice(0, 12).map((r, k) => `<div class="sr-item ${k === 0 ? 'active' : ''}" data-open="${esc(r.n.id)}"><span class="thumb" style="width:28px;height:28px">${ic(nodeIcon(r.n))}</span><div><b>${highlight(r.n.title, term)}</b><small>${highlight(r.snip, term)}</small></div></div>`).join('')
      : `<div class="sr-empty">${idx ? `Nothing matches "${esc(term)}"` : 'Searching…'}</div>`;
    sr.classList.add('open');
  };
  run(S.searchIndex);
  if (!S.searchIndex) {
    try { await ensureIndex(); if (q.value.trim() === term) run(S.searchIndex); } catch (e) { fail(e); }
  }
}
q.addEventListener('input', () => { clearTimeout(searchTimer); searchTimer = setTimeout(doSearch, 120); });
q.addEventListener('focus', doSearch);
q.addEventListener('keydown', (e) => {
  const list = $$('.sr-item', sr); const cur = list.findIndex((x) => x.classList.contains('active'));
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault();
    const nx = list[(cur + (e.key === 'ArrowDown' ? 1 : -1) + list.length) % list.length];
    list.forEach((x) => x.classList.toggle('active', x === nx));
  }
  if (e.key === 'Enter' && list[cur]) { openPage(list[cur].dataset.open); sr.classList.remove('open'); q.blur(); }
  if (e.key === 'Escape') { sr.classList.remove('open'); q.blur(); }
});
sr.addEventListener('click', (e) => { const o = e.target.closest('[data-open]'); if (o) { openPage(o.dataset.open); sr.classList.remove('open'); } });

/* ================================================================== */
/* Settings, modals, keyboard, sidebar toggle                          */
/* ================================================================== */
$$('[data-close]').forEach((b) => { b.onclick = () => b.closest('.scrim').classList.remove('open'); });
$$('.scrim').forEach((s) => s.addEventListener('mousedown', (e) => { if (e.target === s && s.id !== 'uploadScrim') s.classList.remove('open'); }));
document.addEventListener('keydown', (e) => {
  const typing = /INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName);
  if (e.key === '/' && !typing && !$('.scrim.open') && S.backend) { e.preventDefault(); q.focus(); }
  if (e.key === 'Escape') { $$('.scrim.open').forEach((s) => s.classList.remove('open')); $('#menu').classList.remove('open'); }
});

$('#settingsBtn').onclick = () => {
  const be = S.backend;
  const tokenWhere = store.get(K.token) ? 'Remembered on this device' : 'This tab only';
  $('#sConn').innerHTML = be.kind === 'demo'
    ? '<dt>Mode</dt><dd>Demo (in memory, not saved)</dd>'
    : `<dt>Repository</dt><dd>${esc(be.label)}</dd><dt>Branch</dt><dd>${esc(be.branch)}</dd><dt>Signed in as</dt><dd>@${esc(S.me.login)}</dd><dt>Token</dt><dd>${tokenWhere}</dd>`;
  $('#sView').value = S.prefs.defaultView;
  $('#settingsScrim').classList.add('open');
};
$('#sView').onchange = (e) => { S.prefs.defaultView = e.target.value; store.set(K.prefs, S.prefs); S.mode = e.target.value; if (S.view === 'page') render(); };
$('#sSwitch').onclick = () => showConnect();
$('#signOut').onclick = () => { forgetToken(); S.backend = null; S.me = null; showConnect('Signed out. The token was removed from this browser.'); };

$('#uploadBtn').onclick = () => openUpload({});
$('#sideUpload').onclick = () => openUpload({ parent: null });
$('#newFolder').onclick = () => openEdit({ parent: null });

$('#toggleSide').onclick = () => {
  const s = $('#sidebar');
  if (innerWidth <= 820) s.classList.toggle('mobile-open'); else s.classList.toggle('collapsed');
  setTimeout(() => { const f = $('#pageFrame'); if (f) fitFrame(f); }, 50);
};
function closeMobileSide() { $('#sidebar').classList.remove('mobile-open'); }

/* ---------- connect form ---------- */
$('#cForm').addEventListener('submit', (e) => {
  e.preventDefault();
  const cfg = { repo: $('#cRepo').value.trim(), branch: $('#cBranch').value.trim() || 'main' };
  if (!/^[\w.-]+\/[\w.-]+$/.test(cfg.repo.replace(/^https?:\/\/github\.com\//, '').replace(/\.git$/, ''))) {
    $('#cError').textContent = 'Enter the repository as owner/name, e.g. your-name/resource-hub-content';
    return;
  }
  connect(cfg, $('#cToken').value.trim(), $('#cRemember').checked);
});
$('#cDemo').onclick = startDemo;
$('#cInitBtn').onclick = initRepo;

/* ---------- boot ---------- */
(function boot() {
  showConnect();
  const cfg = store.get(K.config);
  const token = getToken();
  if (cfg?.repo && token) {
    $('#cToken').value = token;
    $('#cRemember').checked = !!store.get(K.token);
    connect(cfg, token, !!store.get(K.token));
  }
})();
