// Resource Hub: app controller (state, routing, rendering, actions).
import { $, $$, esc, ic, newId, fmtSize, fmtDate, fmtDateTime, initials, byteLength, store, session } from './util.js';
import { GitHubBackend, MANIFEST, SEARCH_INDEX, PAGES_DIR } from './github.js';
import { DemoBackend } from './demo.js';
import { importEntries, entriesFromFileList, entriesFromDataTransfer, restyleReader, withBase, extractText, cleanTitle } from './importer.js';
import { KINDS, STATUS_KEYS, kindOf, statusText, colorsFor, detectLink, titleFromUrl, fetchOEmbed, fallbackThumb, embedUrl, urlAt, parseTime, fmtTime, linkText } from './links.js';
import { renderMarkdown } from './markdown.js';
import { toReaderAsync } from './reader.js';
import { TagPicker } from './tagpicker.js';
import { textIndex, describe, toRange, wrap, unwrap, decorate, applyAll } from './highlights.js';
import { serializeDoc, foldData, unfoldData, normalizeLinkUrl, Picker } from './editor.js';
import { newDocHtml, TEMPLATES, restyleDoc, docThemeCss, EDITOR_CSS, isDoc, prepareEditing, prepareSave, insertBlock, insertInline, toggleCode, changeTable, caretInto, setLayout, unwrapCols, attrOp, snapshotOp, moveOp, activeBlock, selRange, isBlank, refreshTocs, BLOCK, INLINE, PANEL_TYPES, STATUS_COLORS, LAYOUTS, ICON_PATHS, EMOJI } from './compose.js';

const K = { config: 'rh.config', token: 'rh.token', starred: 'rh.starred', recent: 'rh.recent', expanded: 'rh.expanded', prefs: 'rh.prefs', opens: 'rh.opens', side: 'rh.sideWidth', theme: 'rh.theme', template: 'rh.template', emoji: 'rh.emoji', space: 'rh.space' };
const MAX_TEXT = 20000;          // characters of plain text kept per page in search-index.json
const WARN_SIZE = 25 * 1048576;  // warn above 25 MB
const MAX_SIZE = 95 * 1048576;   // GitHub blobs are limited to 100 MB

const S = {
  backend: null, me: null,
  manifest: { version: 1, nodes: [] },
  searchIndex: null,
  view: 'home', current: null, version: null, mode: 'original', detailsTab: 'info', flash: null,
  linkTab: 'overview', player: null, editing: null,
  tagSel: [], tagAny: false, tagPicker: null,   // Tags view: chosen tags, match any instead of all
  tagEdit: false, tagBusy: false,               // Tags view: editing the tag list, a rename/delete is being saved
  edit: null,                    // page editor session, see startEdit()
  space: store.get(K.space) === 'personal' ? 'personal' : 'work',   // the Work / Personal tab shown
  starred: new Set(store.get(K.starred, [])),
  recent: store.get(K.recent, []),
  expanded: new Set(store.get(K.expanded, [])),
  prefs: { defaultView: 'original', ...store.get(K.prefs, {}) },
  opens: store.get(K.opens, {}),
  cache: new Map(),
  coverUrls: new Map(), thumbMenuFor: null,          // repo thumbnail images as object URLs, by file@time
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
/* ---------- spaces: the Work and Personal tabs ---------- */
// A top-level node says which space it is in (`space: "personal"`; no value = Work) and everything inside it
// follows. Only the current space (S.space) is shown: tree, home, lists, tags, search and location pickers.
const SPACES = { work: { name: 'Work', icon: 'briefcase' }, personal: { name: 'Personal', icon: 'user' } };
const spaceName = (s) => SPACES[s]?.name || SPACES.work.name;
const otherSpace = (s) => (s === 'personal' ? 'work' : 'personal');
let spaceMemo = { list: null, map: null };
/** id → space for every node of a node list (memoized per list; save() always installs a new list). */
function spaceMap(list = nodes()) {
  if (spaceMemo.list === list) return spaceMemo.map;
  const by = new Map(list.map((n) => [n.id, n])); const map = new Map();
  for (const n of list) {
    const chain = []; let x = n;
    while (x && !map.has(x.id) && !chain.includes(x)) { chain.push(x); x = by.get(x.parent); }
    const s = x && map.has(x.id) ? map.get(x.id) : (chain[chain.length - 1].space === 'personal' ? 'personal' : 'work');
    chain.forEach((c) => map.set(c.id, s));
  }
  spaceMemo = { list, map };
  return map;
}
const spaceOf = (id) => spaceMap().get(id) || 'work';
const inSpace = (n, s = S.space) => !!n && spaceOf(n.id) === s;
/** Children of `parent`; at the top level only those in `space`. */
const siblings = (parent, space = S.space) => (parent ? kids(parent) : kids(null).filter((n) => inSpace(n, space)));
/** Keeps `space` only on top-level nodes. New top-level nodes without one go to the current space, moved ones keep theirs. */
function settleSpaces(before, draft) {
  const old = spaceMap(before.nodes);
  for (const n of draft.nodes) {
    if (n.parent) { delete n.space; continue; }
    if ((n.space || old.get(n.id) || S.space) === 'personal') n.space = 'personal'; else delete n.space;
  }
}

const pages = () => nodes().filter((n) => n.type === 'page' && inSpace(n));
const items = () => nodes().filter((n) => isItem(n) && inSpace(n));
const allItems = () => nodes().filter(isItem);
const locationText = (n) => pathOf(n.parent).map((p) => p.title).join(' / ') || 'Top level';
/** Every tag in use in the current space with how many resources have it, most used first. */
function allTags() {
  const m = new Map();
  for (const n of items()) for (const t of n.tags || []) m.set(t, (m.get(t) || 0) + 1);
  return [...m].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
}
const tagsHash = (tags) => '#/tags' + (tags.length ? '/' + tags.map(encodeURIComponent).join(',') : '');
const sameTag = (a, b) => a.toLowerCase() === b.toLowerCase();
/** Tags as links to the Tags view; `sel` are highlighted. */
const tagChips = (tags, sel = [], max = Infinity) => {
  const list = tags || [];
  return list.slice(0, max).map((t) => `<a class="tag ${sel.some((s) => sameTag(s, t)) ? 'on' : ''}" href="${esc(tagsHash([t]))}" title="Everything tagged ${esc(t)}">${esc(t)}</a>`).join('')
    + (list.length > max ? `<span class="tag">+${list.length - max}</span>` : '');
};
const safeUrl = (u) => (/^https?:\/\//i.test(u || '') ? u : '#');
function nodeIcon(n) {
  if (n.type === 'folder') return 'folder';
  if (n.type === 'link') return kindOf(n).icon;
  return 'file';
}
const filesOf = (n) => [n.file, n.data, n.cover?.file].filter(Boolean);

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
      settleSpaces(S.manifest, draft);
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
  for (const n of allItems()) {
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
  av.title = `@${S.me.login} · Settings`;
  av.innerHTML = S.me.avatar ? `<img src="${esc(S.me.avatar)}" alt="">` : esc(initials(S.me.name));
  route();
}

/* ================================================================== */
/* Routing (#/, #/recent, #/starred, #/p/<id>)                         */
/* ================================================================== */
function route() {
  if (!S.backend) return;
  closeHlBar();
  let hash = location.hash.replace(/^#\/?/, '');
  let clip = null;
  if (/^add([?&]|$)/.test(hash)) {   // sent by the bookmarklet: #/add?url=…&title=…
    clip = new URLSearchParams(hash.slice(4));
    history.replaceState(null, '', location.pathname + location.search + '#/');
    hash = '';
  }
  const [a, b] = hash.split('/');
  let id; try { id = b && decodeURIComponent(b); } catch { id = b; }
  if (S.edit && !(a === 'p' && id === S.edit.id) && !leaveEdit()) {
    history.replaceState(null, '', '#/p/' + encodeURIComponent(S.edit.id));
    return;
  }
  const changed = id !== S.current;
  S.version = null;
  if (changed) { S.player = null; S.editing = null; S.linkTab = 'overview'; }
  if (a === 'p' && id && isItem(byId(id))) {
    S.view = 'page'; S.current = id;
    S.recent = [id, ...S.recent.filter((x) => x !== id)].slice(0, 30); store.set(K.recent, S.recent);
    pathOf(id).slice(0, -1).forEach((n) => S.expanded.add(n.id)); store.set(K.expanded, [...S.expanded]);
  } else if (a === 'recent' || a === 'starred') {
    S.view = a; S.current = null;
  } else if (a === 'tags') {
    S.view = 'tags'; S.current = null;
    S.tagSel = (b || '').split(',').map((x) => { try { return decodeURIComponent(x); } catch { return x; } }).filter(Boolean);
  } else {
    S.view = 'home'; S.current = null;
  }
  if (S.view !== 'page') closeDetails();
  render();
  $('#main').scrollTop = 0;
  closeMobileSide();
  if (clip) openClip(clip);
}
function go(hash) { if (location.hash === hash) route(); else location.hash = hash; }
const openPage = (id) => go('#/p/' + encodeURIComponent(id));
addEventListener('hashchange', route);

function render() {
  const cur = S.view === 'page' && byId(S.current);
  if (cur && !inSpace(cur)) { setSpace(spaceOf(cur.id)); toast(`Switched to ${spaceName(S.space)}`); }   // opened from a link or moved
  renderTree();
  const c = $('#content');
  const n = S.view === 'page' && byId(S.current);
  if (n && S.edit?.id === n.id) { if (!$('#editor')) { c.innerHTML = renderEditor(n); mountEditor(); } } // keep unsaved edits
  else if (n?.type === 'link') { c.innerHTML = renderLinkPage(n); fillLink(n); }
  else if (n) { c.innerHTML = renderPage(); loadFrame(); }
  else if (S.view === 'recent' || S.view === 'starred') c.innerHTML = renderList(S.view);
  else if (S.view === 'tags') { c.innerHTML = renderTags(); mountTags(); }
  else c.innerHTML = renderHome();
  if ($('#details').classList.contains('open')) renderDetails();
  syncStickyBar();
}

/* ================================================================== */
/* Sidebar tree                                                        */
/* ================================================================== */
function renderTree() {
  const build = (parent) => siblings(parent).map((n) => {
    const ch = kids(n.id); const open = S.expanded.has(n.id);
    return `<li><div class="node ${S.current === n.id && S.view === 'page' ? 'active' : ''} ${S.flash === n.id ? 'new' : ''}" data-id="${esc(n.id)}" draggable="true">
      <span class="twisty ${ch.length ? '' : 'leaf'} ${open ? 'open' : ''}" data-tw>${ic('chev')}</span>
      <span class="kind">${ic(nodeIcon(n))}</span>
      <span class="label" title="${esc(n.title)}">${esc(n.title)}</span>
      <button class="btn subtle icon more" data-more="${esc(n.id)}" title="More actions" aria-label="More actions">${ic('more')}</button></div>
      ${ch.length && open ? `<ul class="tree">${build(n.id)}</ul>` : ''}</li>`;
  }).join('');
  $('#tree').innerHTML = siblings(null).length ? build(null)
    : `<li class="tree-empty">Nothing in ${esc(spaceName(S.space))} yet</li>`;
  S.flash = null;
  $$('.nav-item').forEach((el) => el.classList.toggle('active', el.dataset.nav === S.view));
  const starCount = [...S.starred].map(byId).filter((n) => isItem(n) && inSpace(n)).length;
  $('#starCount').textContent = starCount || '';
  $$('#spaceTabs [data-space]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.space === S.space)));
  $('#q').placeholder = `Search ${spaceName(S.space)}: titles, page text, #tags…  ( / )`;
}

/* ---------- Work / Personal tabs ---------- */
function setSpace(s) { S.space = s === 'personal' ? 'personal' : 'work'; store.set(K.space, S.space); }
/** Shows the other space. A page from the space being left is closed (the editor asks first about unsaved changes). */
function switchSpace(s) {
  if (s === S.space) return;
  const cur = S.view === 'page' && byId(S.current);
  if (cur && spaceOf(cur.id) !== s && !leaveEdit()) return;
  setSpace(s);
  $('#sr').classList.remove('open');
  if (S.view === 'tags') {   // keep only the chosen tags that exist in this space
    const have = allTags().map(([t]) => t);
    S.tagSel = S.tagSel.filter((t) => have.includes(t));
    history.replaceState(null, '', tagsHash(S.tagSel));
  }
  if (cur) go('#/'); else render();
}
$('#spaceTabs').addEventListener('click', (e) => { const b = e.target.closest('[data-space]'); if (b) switchSpace(b.dataset.space); });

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

// Drag and drop in the tree: drop on the top or bottom edge of a row to place the item before or after it,
// on the middle to put it inside. Dropping on the "Content" header moves it to the end of the top level.
const NODE_MIME = 'application/x-rh-node';
const isNodeDrag = (e) => [...(e.dataTransfer?.types || [])].includes(NODE_MIME);
let dragId = null;   // dataTransfer can't be read during dragover
function dropSpot(e, el) {
  const r = el.getBoundingClientRect(); const y = (e.clientY - r.top) / r.height;
  const where = y < 0.3 ? 'before' : y > 0.7 ? 'after' : 'inside';
  // The bottom edge of an open folder is where its first child goes.
  return where === 'after' && S.expanded.has(el.dataset.id) && kids(el.dataset.id).length ? 'first' : where;
}
/** Where a drop lands: { parent, index } among the parent's children (the dragged item left out). */
function dropPlace(id, targetId, where) {
  const t = byId(targetId);
  if (where === 'inside') return { parent: t.id, index: Infinity };
  if (where === 'first') return { parent: t.id, index: 0 };
  const parent = t.parent ?? null;
  const i = siblings(parent).filter((x) => x.id !== id).findIndex((x) => x.id === t.id);
  return { parent, index: where === 'after' ? i + 1 : i };
}
const canDrop = (id, parent) => !id || !parent || (parent !== id && !pathOf(parent).some((p) => p.id === id));
const DROP_CLASSES = ['drop-target', 'drop-before', 'drop-after'];
function clearDrop() { $$('.drop-target, .drop-before, .drop-after').forEach((x) => x.classList.remove(...DROP_CLASSES)); }
$('#tree').addEventListener('dragstart', (e) => {
  const el = e.target.closest('.node'); if (!el) return;
  dragId = el.dataset.id;
  e.dataTransfer.setData(NODE_MIME, el.dataset.id);
  e.dataTransfer.effectAllowed = 'move';
  requestAnimationFrame(() => el.classList.add('dragging'));
});
$('#tree').addEventListener('dragend', () => { dragId = null; clearDrop(); $$('.node.dragging').forEach((x) => x.classList.toggle('dragging', false)); });
$('#tree').addEventListener('dragover', (e) => {
  if (!isNodeDrag(e)) return;
  const el = e.target.closest('.node'); if (!el) { clearDrop(); return; }
  const where = dropSpot(e, el);
  if (el.dataset.id === dragId || !canDrop(dragId, dropPlace(dragId, el.dataset.id, where).parent)) { clearDrop(); return; }
  e.preventDefault(); e.dataTransfer.dropEffect = 'move';
  const cls = where === 'inside' ? 'drop-target' : where === 'before' ? 'drop-before' : 'drop-after';
  if (!el.classList.contains(cls)) { clearDrop(); el.classList.add(cls); }
});
$('#tree').addEventListener('dragleave', (e) => { if (!$('#tree').contains(e.relatedTarget)) clearDrop(); });
$('#tree').addEventListener('drop', (e) => {
  if (!isNodeDrag(e)) return;
  const el = e.target.closest('.node'); const id = e.dataTransfer.getData(NODE_MIME);
  e.preventDefault(); clearDrop();
  if (!el || el.dataset.id === id) return;
  const { parent, index } = dropPlace(id, el.dataset.id, dropSpot(e, el));
  moveTo(id, parent, index);
});
const treeHead = $('#contentHeader');
treeHead.addEventListener('dragover', (e) => { if (isNodeDrag(e)) { e.preventDefault(); clearDrop(); treeHead.classList.add('drop-target'); } });
treeHead.addEventListener('dragleave', () => treeHead.classList.toggle('drop-target', false));
treeHead.addEventListener('drop', (e) => {
  if (!isNodeDrag(e)) return;
  e.preventDefault(); clearDrop();
  moveTo(e.dataTransfer.getData(NODE_MIME), null, Infinity);
});
// Drop a tree item on a tab: on the other tab it moves there (top level), on the current one to the end of the top level.
const spaceTabs = $('#spaceTabs');
spaceTabs.addEventListener('dragover', (e) => {
  const b = e.target.closest('[data-space]'); if (!b || !isNodeDrag(e)) return;
  e.preventDefault(); e.dataTransfer.dropEffect = 'move';
  if (!b.classList.contains('drop-target')) { clearDrop(); b.classList.add('drop-target'); }
});
spaceTabs.addEventListener('dragleave', (e) => { if (!spaceTabs.contains(e.relatedTarget)) clearDrop(); });
spaceTabs.addEventListener('drop', (e) => {
  const b = e.target.closest('[data-space]'); if (!b || !isNodeDrag(e)) return;
  e.preventDefault(); clearDrop();
  const id = e.dataTransfer.getData(NODE_MIME);
  if (b.dataset.space === S.space) moveTo(id, null, Infinity); else moveToSpace(id, b.dataset.space);
});

/* ================================================================== */
/* Context menu                                                        */
/* ================================================================== */
function openMenu(id, anchor) {
  const n = byId(id); if (!n) return;
  const m = $('#menu'); const r = anchor.getBoundingClientRect();
  let head = '';
  if (n.type === 'page') {
    head = `<button data-a="open">${ic('file')}Open</button>
       <button data-a="editpage">${ic('pencil')}Edit page</button>
       <button data-a="replace">${ic('replace')}Replace with new version…</button>
       <button data-a="download">${ic('download')}Download HTML</button><hr>`;
  } else if (n.type === 'link') {
    head = `<button data-a="open">${ic(nodeIcon(n))}Open in hub</button>
       <button data-a="openlink">${ic('ext')}Open link in new tab</button>
       <button data-a="copy">${ic('copy')}Copy URL</button>
       <button data-a="thumb">${ic('image')}Change thumbnail…</button>
       <button data-a="attach">${ic('upload')}${n.file ? 'Replace saved copy…' : 'Attach saved HTML copy…'}</button>
       ${n.file ? `<button data-a="unattach">${ic('trash')}Remove saved copy</button>` : ''}<hr>`;
  }
  m.innerHTML = head
    + `<button data-a="upload">${ic('plus')}Add resource inside…</button>
       <button data-a="newpage">${ic('file-plus')}New page inside…</button>
       <button data-a="folder">${ic('folder-plus')}New folder inside…</button><hr>
       <button data-a="edit">${ic('pencil')}${isItem(n) ? 'Edit details / move…' : 'Rename / move…'}</button>
       <button data-a="up">${ic('up')}Move up</button>
       <button data-a="down">${ic('down')}Move down</button>
       <button data-a="space">${ic(SPACES[otherSpace(spaceOf(id))].icon)}Move to ${spaceName(otherSpace(spaceOf(id)))}</button>`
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
      editpage: () => startEdit(n),
      replace: () => openUpload({ replace: n }),
      download: () => downloadPage(n),
      openlink: () => { recordOpen(n); window.open(safeUrl(n.url), '_blank', 'noopener,noreferrer'); },
      copy: () => copyUrl(n),
      attach: () => openUpload({ attachTo: n }),
      thumb: () => { S.thumbMenuFor = id; if (S.current === id && $('.hero-btn')) { S.thumbMenuFor = null; openThumbMenu(n, $('.hero-btn')); } else openPage(id); },
      unattach: () => removeCopy(n),
      upload: () => openUpload({ parent: id }),
      newpage: () => openUpload({ parent: id, kind: 'new' }),
      folder: () => openEdit({ parent: id }),
      edit: () => openEdit({ node: n }),
      up: () => reorder(id, -1),
      down: () => reorder(id, 1),
      space: () => moveToSpace(id, otherSpace(spaceOf(id))),
      star: () => toggleStar(id),
      delete: () => deleteNode(id),
    })[a]?.();
  };
}
document.addEventListener('click', (e) => {
  if (!e.target.closest('#menu') && !e.target.closest('[data-more], [data-act="thumb"]')) $('#menu').classList.remove('open');
  if (!e.target.closest('.search')) $('#sr').classList.remove('open');
});

/* ================================================================== */
/* Home and lists                                                      */
/* ================================================================== */
function rowHtml(n, right) {
  const img = n.type === 'link' && hasThumb(n) ? `<img ${thumbAttrs(n)} alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.parentNode.classList.remove('img');this.remove()">` : '';
  return `<div class="row" data-open="${esc(n.id)}"><div class="thumb ${img ? 'img' : ''}">${ic(nodeIcon(n))}${img}</div>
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
  const here = nodes().filter((n) => inSpace(n));
  const other = spaceName(otherSpace(S.space));
  if (!here.length) {
    return `<div class="empty"><div class="thumb">${ic(SPACES[S.space].icon)}</div><h2>Nothing in ${esc(spaceName(S.space))} yet</h2>
      <p>Upload a saved HTML page or save a link. You can also drop a file or paste a URL anywhere in this window.</p>
      ${nodes().length ? `<p class="space-hint">To bring something over from ${esc(other)}, open its <b>⋯</b> menu in the sidebar and choose <b>Move to ${esc(spaceName(S.space))}</b>, or drag it onto the ${esc(spaceName(S.space))} tab.</p>` : ''}
      <div style="display:flex;gap:8px;justify-content:center;margin-top:18px;flex-wrap:wrap">
        <button class="btn primary" data-act="upload">${ic('upload')}Upload a page</button>
        <button class="btn" data-act="addlink">${ic('link')}Save a link</button>
        <button class="btn" data-act="folder">${ic('folder-plus')}Create a folder</button></div></div>`;
  }
  const all = items();
  const total = pages().reduce((s, p) => s + (p.size || 0), 0) + here.filter((n) => n.type === 'link' && n.file).reduce((s, p) => s + (p.size || 0), 0);
  const latest = [...all].sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
  const starred = [...S.starred].map(byId).filter((n) => isItem(n) && inSpace(n));
  const upNext = here.filter((n) => n.type === 'link' && (n.status === 'todo' || n.status === 'doing'))
    .sort((a, b) => (a.status === 'doing' ? -1 : 0) - (b.status === 'doing' ? -1 : 0) || String(b.createdAt).localeCompare(String(a.createdAt)));
  return `<div class="hero"><div><h1>${greeting()}</h1><p>Your ${esc(spaceName(S.space).toLowerCase())} articles and resources in one place.</p></div>
      <button class="btn primary" data-act="upload">${ic('plus')}Add resource</button></div>
    <div class="stats">
      <div class="stat"><b>${pages().length}</b><span>Saved pages</span></div>
      <div class="stat"><b>${here.filter((n) => n.type === 'link').length}</b><span>Links</span></div>
      <div class="stat"><b>${here.filter((n) => n.type === 'folder').length}</b><span>Folders</span></div>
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
  const list = ids.map(byId).filter((n) => isItem(n) && inSpace(n));
  return `<div class="hero"><div><h1>${kind === 'recent' ? 'Recently viewed' : 'Starred'}</h1>
    <p>${kind === 'recent' ? 'Resources' : 'Starred resources'} in ${esc(spaceName(S.space))} you ${kind === 'recent' ? 'opened' : 'starred'} in this browser.</p></div></div>
    <div class="card">${list.map((n) => rowHtml(n)).join('') || '<div class="home-empty-row">Nothing here yet</div>'}</div>`;
}

/* ---------- Tags view (#/tags/<tag>,<tag>) ---------- */
function renderTags() {
  return `<div class="hero"><div><h1>Tags</h1><p>Pick one or more tags to see the resources in ${esc(spaceName(S.space))} that have them.</p></div></div>
    <div class="tag-filter"><label class="sr-only" for="tagFilter">Filter by tags</label><input id="tagFilter">
      <div class="seg" title="How to combine the tags"><button type="button" data-tagmode="all" class="${S.tagAny ? '' : 'on'}">Match all</button><button type="button" data-tagmode="any" class="${S.tagAny ? 'on' : ''}">Match any</button></div></div>
    <div id="tagResults"></div>`;
}
function mountTags() {
  S.tagPicker = new TagPicker($('#tagFilter'), {
    source: allTags, allowNew: false, placeholder: 'Type to find tags…', emptyText: 'No tags yet. Add tags to pages and links.',
    onChange: (tags) => { S.tagSel = tags; history.replaceState(null, '', tagsHash(tags)); refreshTagResults(); },
  });
  S.tagPicker.set(S.tagSel);
  refreshTagResults();
}
function refreshTagResults() {
  const sel = S.tagSel; const all = allTags();
  const match = (n) => { const ts = n.tags || []; const hit = (t) => ts.some((x) => sameTag(x, t)); return S.tagAny ? sel.some(hit) : sel.every(hit); };
  const list = sel.length ? items().filter(match).sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || ''))) : [];
  const named = sel.map((t) => `<span class="tag on">${esc(t)}</span>`).join(S.tagAny ? ' or ' : ' + ');
  $('#tagResults').innerHTML = (sel.length
    ? `<div class="card" style="margin-bottom:20px"><h2>${ic('tag')}${list.length} resource${list.length === 1 ? '' : 's'} tagged ${named}</h2>
        ${list.map((n) => rowHtml(n, tagChips(n.tags, sel, 4))).join('') || `<div class="home-empty-row">Nothing has ${S.tagAny ? 'any' : 'all'} of these tags.</div>`}</div>`
    : '')
    + `<div class="card"><h2>${ic('tag')}All tags <span style="font-weight:400;color:var(--text-muted)">· ${all.length}</span>
        ${all.length ? `<button type="button" class="btn ${S.tagEdit ? 'primary' : 'subtle'} h2-act" data-tagedit>${S.tagEdit ? `${ic('check')}Done` : `${ic('pencil')}Edit tags`}</button>` : ''}</h2>
      ${!all.length ? '<div class="home-empty-row">No tags yet. Add them when you upload a page or save a link, or later with "Edit details".</div>'
        : S.tagEdit ? `<div class="tag-help">Rename a tag and press Enter, or delete it. Changes apply to every resource in ${esc(spaceName(S.space))} with that tag. Renaming to an existing tag merges the two.</div>
          ${all.map(([t, c]) => `<div class="tag-row" data-tagrow="${esc(t)}">${ic('tag')}<input class="tag-name" value="${esc(t)}" maxlength="80" aria-label="Name of the tag ${esc(t)}" spellcheck="false">
            <span class="tag-n">${c} resource${c === 1 ? '' : 's'}</span>
            <button type="button" class="btn primary" data-tagsave hidden>Save</button>
            <button type="button" class="btn subtle icon danger" data-tagdel title="Delete tag" aria-label="Delete the tag ${esc(t)}">${ic('trash')}</button></div>`).join('')}`
        : `<div class="tag-cloud">${all.map(([t, c]) => `<button type="button" class="tag big ${sel.some((s) => sameTag(s, t)) ? 'on' : ''}" data-tagtoggle="${esc(t)}" aria-pressed="${sel.some((s) => sameTag(s, t))}">${esc(t)}<span>${c}</span></button>`).join('')}</div>`}</div>`;
}

/* ---------- renaming / merging / deleting tags (one commit, every resource with the tag) ---------- */
const cleanTag = (s) => String(s || '').replace(/,/g, ' ').replace(/\s+/g, ' ').trim();   // commas separate tags in storage
async function renameTag(oldT, raw) {
  const name = cleanTag(raw);
  if (!name) { toast('A tag needs a name', true); return; }
  if (name === oldT || S.tagBusy) return;
  const count = items().filter((n) => (n.tags || []).includes(oldT)).length;
  const into = allTags().map(([t]) => t).find((t) => t !== oldT && sameTag(t, name));   // an existing tag with that name
  const to = into || name;
  if (into && !confirm(`The tag "${into}" already exists. Merge "${oldT}" into it?\n\n${count} resource${count === 1 ? '' : 's'} tagged "${oldT}" will be tagged "${into}" instead.`)) return;
  S.tagBusy = true;
  try {
    await save({
      message: (into ? `Merge tag "${oldT}" into "${into}"` : `Rename tag "${oldT}" to "${to}"`) + ` in ${spaceName(S.space)}`,
      mutate: (d) => d.nodes.forEach((x) => {
        if (!(x.tags || []).includes(oldT) || !inSpace(x)) return;
        x.tags = [...new Set(x.tags.map((t) => (t === oldT ? to : t)))];
      }),
    });
    S.tagSel = [...new Set(S.tagSel.map((t) => (t === oldT ? to : t)))];
    history.replaceState(null, '', tagsHash(S.tagSel));
    render(); toast(into ? `Merged "${oldT}" into "${into}"` : `Renamed to "${to}" on ${count} resource${count === 1 ? '' : 's'}`);
  } catch (e) { fail(e); } finally { S.tagBusy = false; }
}
async function deleteTag(t) {
  if (S.tagBusy) return;
  const count = items().filter((n) => (n.tags || []).includes(t)).length;
  if (!confirm(`Delete the tag "${t}"?\n\nIt is removed from ${count} resource${count === 1 ? '' : 's'}. The resources themselves stay.`)) return;
  S.tagBusy = true;
  try {
    await save({ message: `Delete tag "${t}" in ${spaceName(S.space)}`, mutate: (d) => d.nodes.forEach((x) => { if ((x.tags || []).includes(t) && inSpace(x)) x.tags = x.tags.filter((y) => y !== t); }) });
    S.tagSel = S.tagSel.filter((x) => x !== t);
    history.replaceState(null, '', tagsHash(S.tagSel));
    render(); toast(`Tag "${t}" deleted`);
  } catch (e) { fail(e); } finally { S.tagBusy = false; }
}
// Tag list in edit mode: show Save once a name changes; Enter saves, Escape undoes the typing.
$('#content').addEventListener('input', (e) => {
  const inp = e.target.closest('.tag-name'); if (!inp) return;
  const row = inp.closest('[data-tagrow]'); row.querySelector('[data-tagsave]').hidden = cleanTag(inp.value) === row.dataset.tagrow;
});
$('#content').addEventListener('keydown', (e) => {
  const inp = e.target.closest('.tag-name'); if (!inp) return;
  const row = inp.closest('[data-tagrow]');
  if (e.key === 'Enter') { e.preventDefault(); renameTag(row.dataset.tagrow, inp.value); }
  if (e.key === 'Escape') { e.stopPropagation(); inp.value = row.dataset.tagrow; row.querySelector('[data-tagsave]').hidden = true; }
});

/* ================================================================== */
/* HTML page view                                                      */
/* ================================================================== */
function crumbsHtml(n) {
  return `<div class="crumbs"><a href="#/">${esc(spaceName(spaceOf(n.id)))}</a>${pathOf(n.parent).map((c) => `<span class="sep">/</span>${isItem(c) ? `<a href="#/p/${encodeURIComponent(c.id)}">${esc(c.title)}</a>` : `<a data-crumb="${esc(c.id)}">${esc(c.title)}</a>`}`).join('')}</div>`;
}
// Shown in the sticky header instead of the breadcrumbs once the page title has scrolled away.
const barTitle = (n) => `<span class="bar-title" aria-hidden="true">${esc(n.title)}</span>`;
function syncStickyBar() {
  const main = $('#main'); main.classList.toggle('scrolled', main.scrollTop > 2);
  const bar = $('#content > .page-top:not(.static)'); const h = bar && $('#content h1');
  if (bar) bar.classList.toggle('show-title', !!h && h.getBoundingClientRect().bottom < bar.getBoundingClientRect().bottom);
}
$('#main').addEventListener('scroll', syncStickyBar, { passive: true });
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
    <div class="page-top">${crumbsHtml(n)}${barTitle(n)}
      <div class="toolbar">${n.importMode === 'authored' ? '' : modeSeg()}${starBtn(n)}
        ${n.sourceUrl ? `<a class="btn subtle icon hide-mobile" href="${esc(safeUrl(n.sourceUrl))}" target="_blank" rel="noopener noreferrer" title="Open original URL">${ic('ext')}</a>` : ''}
        <button class="btn subtle icon hide-mobile" data-act="download" title="Download HTML">${ic('download')}</button>
        ${S.version ? '' : `<button class="btn subtle" data-act="editpage" title="Edit this page">${ic('pencil')}Edit</button>`}
        <button class="btn subtle hide-mobile" data-act="replace">${ic('replace')}Replace</button>
        <button class="btn subtle icon hide-mobile" data-act="hlpanel" title="Highlights" aria-label="Highlights">${ic('marker')}</button>
        <button class="btn subtle icon" data-act="details" title="Details and history">${ic('info')}</button>
        <button class="btn subtle icon" data-more="${esc(n.id)}" title="More actions">${ic('more')}</button>
      </div></div>
    <h1 class="page-title">${esc(n.title)}</h1>
    <div class="meta">
      <span>Updated ${esc(fmtDate(n.updatedAt))}</span>
      ${n.size ? `<span>${esc(fmtSize(n.size))}</span>` : ''}
      ${n.importMode === 'clean' ? '<span class="tag">Clean article</span>' : ''}
      <span>${tagChips(n.tags)}</span></div>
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
  let doc;
  if (n.importMode === 'clean') doc = withBase(themedReader(restyleReader(html)));   // already an article
  else if (n.importMode === 'authored') doc = withBase(themedReader(restyleDoc(html)));   // written in the hub: has its own reading style
  else if (S.mode === 'reader') {
    const key = `reader:${n.file}@${(n.type === 'page' && S.version?.sha) || n.copiedAt || n.updatedAt}`;
    if (!S.cache.has(key)) S.cache.set(key, toReaderAsync(html));
    try { setBusy(1); doc = themedReader(await S.cache.get(key)); } finally { setBusy(-1); }
    if (seq !== frameSeq || !document.contains(f)) return;
  } else doc = withBase(html);
  f.onload = () => { fitFrame(f); wireAnchors(f); watchExpands(f); mountHighlights(f, n); setTimeout(() => fitFrame(f), 700); };
  f.srcdoc = doc;
}
// `shrink` measures from the minimum height so the frame can also get shorter (after edits).
function fitFrame(f, shrink = false) {
  const main = $('#main');
  const top = f.getBoundingClientRect().top - main.getBoundingClientRect().top + main.scrollTop;
  const fill = Math.max(480, main.clientHeight - top - 40);
  const scroll = main.scrollTop;
  if (shrink) f.style.height = fill + 'px';
  let h = fill;
  try { const d = f.contentDocument; if (d?.documentElement) h = Math.max(fill, d.documentElement.scrollHeight); } catch { /* isolated frame */ }
  f.style.height = h + 'px';
  if (shrink) main.scrollTop = scroll;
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
// Opening or closing an expandable section changes the page height.
function watchExpands(f) {
  let d; try { d = f.contentDocument; } catch { return; }
  d?.addEventListener('toggle', () => fitFrame(f, true), true);
}

/* ---------- highlights: select text in a page → colour and note (stored beside the page, not in it) ---------- */
// Pages keep them in pages/<id>.json (node.data, created on the first highlight); links use their details file,
// where they also show in the "Highlights" section. Marks are added to the displayed frame only.
const HL = { f: null, n: null, doc: null, range: null, active: null, missing: [], color: 'yellow' };
const hlId = (h, i) => h.id || `legacy-${i}`;
function mountHighlights(f, n) {
  Object.assign(HL, { f: null, n: null, doc: null, range: null, active: null, missing: [] });
  if (S.version || (n.type === 'link' && S.linkTab !== 'copy')) return;
  let doc; try { doc = f.contentDocument; } catch { return; }   // pages with scripts allowed run isolated
  if (!doc?.body) return;
  getDetails(byId(n.id) || n).catch(() => EMPTY_DETAILS()).then((d) => {
    if (f.contentDocument !== doc || !document.contains(f)) return;
    Object.assign(HL, { f, n, doc, range: null, active: null });
    HL.missing = applyAll(doc, d.highlights || [], hlId);
    doc.addEventListener('mouseup', () => setTimeout(hlFromSelection, 0));
    doc.addEventListener('keyup', (e) => { if (e.shiftKey || e.key === 'Shift') hlFromSelection(); });
    doc.addEventListener('touchend', () => setTimeout(hlFromSelection, 350));
    doc.addEventListener('mousedown', (e) => { if (!e.target.closest?.('mark[data-rh-hl]')) closeHlBar(); });
    doc.addEventListener('click', hlClick);
    fitFrame(f);
    if ($('#details').classList.contains('open') && S.detailsTab === 'highlights') renderDetails();
  });
}
function hlFromSelection() {
  const doc = HL.doc; if (!doc) return;
  const sel = doc.getSelection();
  if (!sel || sel.isCollapsed || !sel.rangeCount) return;
  const range = sel.getRangeAt(0);
  if (!range.toString().trim()) return;
  HL.range = range.cloneRange(); HL.active = null;
  openHlBar(range.getBoundingClientRect(), null);
}
function hlClick(e) {
  const m = e.target.closest?.('mark[data-rh-hl]');
  if (!m || !HL.doc.getSelection().isCollapsed) return;
  const id = m.getAttribute('data-rh-hl');
  getDetails(byId(HL.n.id) || HL.n).then((d) => {
    const h = (d.highlights || []).find((x, i) => hlId(x, i) === id) || {};
    HL.active = id; HL.range = null;
    openHlBar(m.getBoundingClientRect(), h);
  });
}
function openHlBar(rect, h) {
  const bar = $('#hlBar'); const fr = HL.f.getBoundingClientRect();
  const editing = !!h;
  bar.querySelectorAll('[data-hlc]').forEach((b) => b.setAttribute('aria-pressed', String(editing && (h.color || 'yellow') === b.dataset.hlc)));
  $('#hlRemove').hidden = !editing;
  $('#hlNoteBtn').textContent = editing && h.note ? 'Edit note' : 'Add note';
  $('#hlNoteRow').hidden = true;
  $('#hlNote').value = editing ? h.note || '' : '';
  bar.hidden = false;
  const w = bar.offsetWidth; const hgt = bar.offsetHeight;
  const x = Math.min(innerWidth - w - 8, Math.max(8, fr.left + rect.left + rect.width / 2 - w / 2));
  let y = fr.top + rect.top - hgt - 8;
  if (y < 64) y = fr.top + rect.bottom + 8;
  Object.assign(bar.style, { left: `${x}px`, top: `${y}px` });
}
function closeHlBar() { $('#hlBar').hidden = true; }

let hlChain = Promise.resolve();
/** Read, change and save a resource's highlights (one at a time, so quick edits don't overwrite each other). */
function changeHighlights(nodeId, fn, message) {
  const run = async () => {
    const n = byId(nodeId); if (!n) return;
    const d = structuredClone(await getDetails(n));
    d.highlights = (d.highlights || []).map((h, i) => (h.id ? h : { ...h, id: hlId(h, i) }));
    fn(d.highlights);
    if (n.type === 'link') await saveDetails(n, d, message);
    else {
      const file = n.data || `${PAGES_DIR}${n.id}.json`;
      await save({
        message, files: [{ path: file, content: JSON.stringify(d, null, 2) + '\n' }],
        mutate: (m) => { const x = m.nodes.find((y) => y.id === n.id); if (x && !x.data) x.data = file; },
      });
      S.details.set(n.id, Promise.resolve(d));
    }
    if ($('#details').classList.contains('open') && S.detailsTab === 'highlights') renderDetails();
  };
  const p = hlChain.then(run);
  hlChain = p.catch(() => {});
  return p;
}
async function createHighlight(color, note) {
  const { doc, range } = HL; const n = HL.n && byId(HL.n.id);
  closeHlBar();
  if (!doc || !range || !n) return;
  const idx = textIndex(doc); const spot = describe(idx, range);
  doc.getSelection().removeAllRanges(); HL.range = null;
  if (!spot) return;
  HL.color = color;
  const h = { id: newId('h'), quote: spot.quote, prefix: spot.prefix, suffix: spot.suffix, color, note: note || '', at: new Date().toISOString() };
  if (n.type === 'link') h.where = 'Saved copy';
  wrap(doc, toRange(doc, idx, spot.start, spot.end), h, h.id);
  try { await changeHighlights(n.id, (list) => { list.push(h); }, `Highlight in "${n.title}"`); }
  catch (e) { unwrap(doc, h.id); fail(e); }
}
async function updateHighlight(id, patch) {
  const n = HL.n && byId(HL.n.id); closeHlBar();
  if (!n) return;
  let h;
  try {
    await changeHighlights(n.id, (list) => { const i = list.findIndex((x) => x.id === id); if (i >= 0) h = list[i] = { ...list[i], ...patch }; },
      'note' in patch ? `Note on a highlight in "${n.title}"` : `Change highlight colour in "${n.title}"`);
    if (h && HL.doc) HL.doc.querySelectorAll(`mark[data-rh-hl="${id}"]`).forEach((m) => decorate(m, h));
  } catch (e) { fail(e); }
}
async function removeHighlight(id) {
  const n = byId(S.current); closeHlBar();
  if (!n) return;
  try {
    await changeHighlights(n.id, (list) => { const i = list.findIndex((x) => x.id === id); if (i >= 0) list.splice(i, 1); }, `Remove highlight in "${n.title}"`);
    if (HL.doc && HL.n?.id === n.id) unwrap(HL.doc, id);
  } catch (e) { fail(e); }
}
function showHighlight(id) {
  const marks = HL.doc ? [...HL.doc.querySelectorAll(`mark[data-rh-hl="${id}"]`)] : [];
  if (!marks.length) return;
  marks[0].scrollIntoView({ block: 'center', behavior: 'smooth' });
  marks.forEach((m) => m.classList.add('rh-flash'));
  setTimeout(() => marks.forEach((m) => m.classList.remove('rh-flash')), 1600);
}
// The toolbar: keep the page's selection when clicking it.
$('#hlBar').addEventListener('mousedown', (e) => { if (!e.target.closest('textarea')) e.preventDefault(); });
$('#hlBar').addEventListener('click', (e) => {
  const c = e.target.closest('[data-hlc]');
  if (c) { if (HL.active) updateHighlight(HL.active, { color: c.dataset.hlc }); else createHighlight(c.dataset.hlc, $('#hlNote').value.trim()); return; }
  const a = e.target.closest('[data-hla]')?.dataset.hla;
  if (a === 'note') { $('#hlNoteRow').hidden = false; $('#hlNote').focus(); }
  else if (a === 'savenote') { const note = $('#hlNote').value.trim(); if (HL.active) updateHighlight(HL.active, { note }); else createHighlight(HL.color, note); }
  else if (a === 'remove' && HL.active) removeHighlight(HL.active);
});
$('#hlNote').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); $('#hlBar [data-hla="savenote"]').click(); }
  if (e.key === 'Escape') { e.stopPropagation(); closeHlBar(); }
});
$('#main').addEventListener('scroll', () => { if (!$('#hlBar').contains(document.activeElement)) closeHlBar(); }, { passive: true });
addEventListener('resize', closeHlBar);
$('#detailsBody').addEventListener('click', (e) => {
  const go = e.target.closest('[data-hlgo]'); if (go) { showHighlight(go.dataset.hlgo); return; }
  const del = e.target.closest('[data-hldel]'); if (del && confirm('Remove this highlight?')) removeHighlight(del.dataset.hldel);
});
async function renderHighlightList(n, body) {
  body.innerHTML = '<div class="loading">Loading highlights…</div>';
  const d = await getDetails(n).catch(() => EMPTY_DETAILS());
  if (S.current !== n.id || S.detailsTab !== 'highlights') return;
  const list = d.highlights || [];
  const viewing = HL.n?.id === n.id && HL.doc;
  const isolated = n.type === 'page' && n.allowScripts && n.importMode !== 'clean' && S.mode !== 'reader';
  const help = isolated ? 'This page runs its own scripts in an isolated frame, so highlighting works in Reader view only.'
    : n.type === 'link' && !n.file ? 'Highlights added by hand show here. Attach a saved copy to highlight text in it.'
      : n.type === 'link' && S.linkTab !== 'copy' ? 'Open the saved copy to highlight text in it.'
        : 'Select text on the page to highlight it. Click a highlight to change its colour, add a note or remove it.';
  body.innerHTML = `<div class="hl-help">${help}</div>` + (list.length ? list.map((h, i) => {
    const id = hlId(h, i); const miss = viewing && HL.missing.includes(id);
    return `<div class="hl-item" data-c="${esc(h.color || 'yellow')}"><span class="hl-dot" aria-hidden="true"></span>
      <div class="hl-body"><q>${esc(h.quote)}</q>${h.note ? `<p>${esc(h.note)}</p>` : ''}<small>${esc(h.at ? fmtDate(h.at) : h.where || '')}${miss ? ' · not found in this view' : ''}</small></div>
      <div class="hl-acts">${viewing && !miss ? `<button class="btn subtle icon" data-hlgo="${esc(id)}" title="Show on the page" aria-label="Show on the page">${ic('search')}</button>` : ''}
        <button class="btn subtle icon" data-hldel="${esc(id)}" title="Remove highlight" aria-label="Remove highlight">${ic('trash')}</button></div></div>`;
  }).join('') : '<div class="home-empty-row">No highlights yet.</div>');
}

/* ================================================================== */
/* Page editor (Edit button on HTML pages)                             */
/* ================================================================== */
// S.edit = { id, tab: 'visual'|'source', original, base, dirty, changed, fold, picker, saving }
//   original: the file as stored; base: the HTML the current tab was loaded from;
//   changed: the current tab differs from base (so switching tabs re-serializes only when needed).
const BLOCKS = [['p', 'Paragraph'], ['h1', 'Heading 1'], ['h2', 'Heading 2'], ['h3', 'Heading 3'], ['h4', 'Heading 4'], ['blockquote', 'Quote'], ['pre', 'Code block']];

function startEdit(n) {
  if (n?.type !== 'page' || !n.file) return;
  if (S.edit?.id === n.id) return;
  if (!leaveEdit()) return;
  S.edit = { id: n.id, tab: 'visual', original: null, base: null, dirty: false, changed: false, fold: null, picker: null, saving: false };
  S.version = null;
  if (S.view === 'page' && S.current === n.id) render(); else openPage(n.id);
}
/** Ends the editor session; asks first when there are unsaved changes. Returns false if the user stays. */
function leaveEdit() {
  const E = S.edit; if (!E) return true;
  if (E.dirty && byId(E.id) && !confirm(`Discard your unsaved changes to "${byId(E.id).title}"?`)) return false;
  stopEdit();
  return true;
}
function stopEdit() { S.edit?.picker?.stop(); S.edit = null; closePops(); }
function cancelEdit() { if (leaveEdit()) render(); }
addEventListener('beforeunload', (e) => { if (S.edit?.dirty) { e.preventDefault(); e.returnValue = ''; } });

function renderEditor(n) {
  const E = S.edit; const vis = E.tab === 'visual';
  const b = (cmd, label, title) => `<button type="button" class="btn subtle icon" data-cmd="${cmd}" title="${title}" aria-label="${title}">${label}</button>`;
  const tools = vis ? `<span class="sep"></span>
      ${b('undo', ic('undo'), 'Undo (Ctrl+Z)')}${b('redo', ic('redo'), 'Redo (Ctrl+Y)')}<span class="sep"></span>
      <button type="button" class="btn subtle ins-btn" data-cmd="insert" id="edInsert" title="Insert a panel, table, expand, columns… (or type / on an empty line)">${ic('plus')}Insert</button>
      <select id="edBlock" title="Text style" aria-label="Text style"><option value="" hidden>Style</option>${BLOCKS.map(([v, t]) => `<option value="${v}">${t}</option>`).join('')}</select>
      ${b('bold', '<b>B</b>', 'Bold (Ctrl+B)')}${b('italic', '<i>I</i>', 'Italic (Ctrl+I)')}${b('underline', '<u>U</u>', 'Underline (Ctrl+U)')}${b('strikeThrough', '<s>S</s>', 'Strikethrough')}
      ${b('code', ic('code'), 'Inline code')}${b('highlight', '<span class="hl-swatch">ab</span>', 'Highlight')}<span class="sep"></span>
      ${b('insertUnorderedList', ic('ul'), 'Bulleted list')}${b('insertOrderedList', ic('ol'), 'Numbered list')}
      ${b('link', ic('link'), 'Add link')}${b('unlink', ic('unlink'), 'Remove link')}${b('emoji', ic('emoji'), 'Emoji')}${b('removeFormat', ic('clearfmt'), 'Clear formatting')}<span class="sep"></span>
      <button type="button" class="btn subtle" data-cmd="pick" id="edPick" title="Remove parts of the page (menus, ads, banners): point at a block and click it">${ic('target')}Remove blocks</button>`
    : '';
  const note = vis && n.importMode === 'authored'
    ? 'Type / on an empty line (or use Insert) to add panels, tables, expandable sections, columns and more. Click a block to change it. Saving creates a new version; older ones stay in Details → History.'
    : vis
    ? `Editing the saved file directly. Page scripts are paused while you edit${n.allowScripts ? ', so parts of this page that scripts build may look different here' : ''}. Saving creates a new version; older ones stay in Details → History.`
    : 'Editing the HTML source. Switch to Visual to preview. Saving creates a new version; older ones stay in Details → History.';
  return `<div class="page-top static">${crumbsHtml(n)}<span class="chip">${ic('pencil')}Editing</span></div>
    <h1 class="page-title">${esc(n.title)}</h1>
    <div class="editbar" id="editor">
      <div class="tools"><div class="seg" role="tablist" aria-label="Editor view"><button type="button" data-etab="visual" class="${vis ? 'on' : ''}">Visual</button><button type="button" data-etab="source" class="${vis ? '' : 'on'}">HTML</button></div>
      ${tools}</div>
      <div class="actions"><span class="edit-state" id="edState"></span>
      <button type="button" class="btn subtle" data-act="editcancel">Cancel</button>
      <button type="button" class="btn primary" data-act="editsave" id="edSave">${ic('check')}Save</button></div>
    </div>
    ${vis
      ? `<div class="frame-wrap editing"><iframe id="pageFrame" title="${esc(n.title)} (editing)" referrerpolicy="no-referrer" sandbox="allow-same-origin"></iframe><div class="pick-box" id="pickBox" hidden><span></span></div><div class="block-bar" id="blockBar" role="toolbar" aria-label="Block options" hidden></div></div>`
      : `<div class="frame-note" id="srcNote" hidden></div><textarea id="srcEdit" class="src-edit" spellcheck="false" wrap="off" autocomplete="off" aria-label="HTML source"></textarea>`}
    <div class="frame-note">${ic('lock')}${note}</div>`;
}
function syncEditState() {
  const E = S.edit; const st = $('#edState'); if (!E || !st) return;
  st.textContent = E.saving ? 'Saving…' : E.dirty ? 'Unsaved changes' : '';
  st.classList.toggle('dirty', E.dirty && !E.saving);
  $('#edSave').disabled = !E.dirty || E.saving;
}
function markChanged() {
  const E = S.edit; if (!E) return;
  E.changed = true; E.dirty = true;
  syncEditState();
}

async function mountEditor() {
  const E = S.edit; const n = E && byId(E.id); if (!n) return;
  syncEditState();
  if (E.base == null) {
    let html;
    try { setBusy(1); html = await getPageHtml(n); } catch (e) { fail(e); if (S.edit === E) { stopEdit(); render(); } return; } finally { setBusy(-1); }
    if (S.edit !== E) return;
    if (html == null) { toast(`The file ${n.file} was not found in the repository.`, true); stopEdit(); render(); return; }
    E.original = E.base = n.importMode === 'clean' ? restyleReader(html) : n.importMode === 'authored' ? restyleDoc(html) : html;
  }
  E.changed = false;
  if (E.tab === 'source') {
    const t = $('#srcEdit'); if (!t) return;
    E.fold = foldData(E.base);
    t.value = E.fold.text;
    const k = E.fold.blobs.length;
    if (k) { $('#srcNote').hidden = false; $('#srcNote').innerHTML = `${ic('info')}<span>${k} embedded file${k > 1 ? 's' : ''} (images, fonts) ${k > 1 ? 'are' : 'is'} shown as <code>[[rh-data …]]</code> to keep the code readable. Keep a placeholder to keep its file; delete it to remove the file.</span>`; }
    t.addEventListener('input', markChanged);
    t.focus(); t.setSelectionRange(0, 0); t.scrollTop = 0;
    return;
  }
  const f = $('#pageFrame'); if (!f) return;
  fitFrame(f);
  let fitTimer;
  const refit = () => { clearTimeout(fitTimer); fitTimer = setTimeout(() => { E.picker?.draw(); fitFrame(f, true); placeBlockBar(); }, 150); };
  f.onload = () => {
    f.onload = null;
    if (S.edit !== E) return;
    const d = f.contentDocument;
    d.designMode = 'on';
    try { d.execCommand('styleWithCSS', false, false); } catch { /* older engines */ }
    prepareEditing(d);
    addEditorStyles(d);
    E.picker = new Picker(f, $('#pickBox'), { onChange: () => { markChanged(); refit(); updateBlockBar(); }, onExit: () => setPicking(false) });
    d.addEventListener('input', (e) => { if (!/^history/.test(e.inputType || '')) E.picker.nativeEdit(); markChanged(); refit(); syncToolbar(); updateBlockBar(); });
    d.addEventListener('keydown', editorKey);
    d.addEventListener('selectionchange', () => { syncToolbar(); updateBlockBar(); });
    d.addEventListener('click', editorClick, true);
    d.addEventListener('beforeinput', editorBeforeInput);
    d.addEventListener('paste', editorPaste);
    d.addEventListener('mousedown', closePops);
    // Files dropped on the page would make the frame navigate to them; images are added to the page.
    ['dragover', 'drop'].forEach((t) => d.addEventListener(t, (e) => {
      if (![...(e.dataTransfer?.types || [])].includes('Files')) return;
      e.preventDefault();
      if (t === 'drop') editorDrop(e, d);
    }));
    fitFrame(f); setTimeout(() => fitFrame(f), 700);
  };
  f.srcdoc = E.base;
}
/** The HTML as edited so far, from whichever tab is open. */
function currentEditHtml() {
  const E = S.edit;
  if (!E.changed) return E.base;
  if (E.tab === 'source') return unfoldData($('#srcEdit').value, E.fold.blobs);
  const d = $('#pageFrame').contentDocument;
  const restore = prepareSave(d);   // closed expands, helper paragraphs, table of contents
  try { return serializeDoc(d); } finally { restore(); }
}
function switchEditTab(tab) {
  const E = S.edit; const n = E && byId(E.id);
  if (!n || E.tab === tab || E.base == null || E.saving) return;
  E.picker?.stop();
  E.base = currentEditHtml();
  E.picker = null; E.tab = tab;
  $('#content').innerHTML = renderEditor(n);
  mountEditor();
}

function editDoc() { const f = $('#pageFrame'); try { return f?.contentDocument || null; } catch { return null; } }
function exec(cmd, value = null) {
  const d = editDoc(); if (!d) return;
  $('#pageFrame').contentWindow.focus();
  try { d.execCommand(cmd, false, value); } catch (e) { console.warn(cmd, e); }
}
function editCmd(cmd, value) {
  const E = S.edit; if (!E || E.tab !== 'visual' || !E.picker || E.saving) return;
  const p = E.picker;
  if (cmd === 'pick') { setPicking(!p.on); return; }
  if (cmd !== 'undo' && cmd !== 'redo' && p.on) setPicking(false);
  if (cmd !== 'insert' && cmd !== 'emoji') closePops();
  switch (cmd) {
    case 'undo': undoStep(p); break;
    case 'redo': redoStep(p); break;
    case 'formatBlock': if (value) exec('formatBlock', value); break;
    case 'highlight': exec('hiliteColor', '#fff59d'); break;
    case 'insert': openInsertMenu({ anchor: $('#edInsert') }); return;
    case 'emoji': openEmoji($('#editor [data-cmd="emoji"]').getBoundingClientRect()); return;
    case 'code': own((d) => toggleCode(d)); break;
    case 'link': {
      const url = normalizeLinkUrl(prompt('Link address', 'https://'));
      if (url === null) toast('Enter a web address starting with https://', true);
      else if (url && url !== 'https://') exec('createLink', url);
      break;
    }
    default: exec(cmd);
  }
  syncToolbar();
}
// The browser undoes typing and formatting; inserted, moved and removed blocks are on the Picker's stack.
// The most recent kind goes first, and when the browser has nothing left to undo, the Picker's steps follow.
function nativeHistory(type) {
  const d = editDoc(); if (!d) return false;
  let did = false; const h = (e) => { if (e.inputType === type) did = true; };
  d.addEventListener('input', h);
  try { exec(type === 'historyUndo' ? 'undo' : 'redo'); } finally { d.removeEventListener('input', h); }
  return did;
}
function undoStep(p) { if (!(p.canUndo() && p.undo()) && !nativeHistory('historyUndo') && p.done.length) p.undo(); }
function redoStep(p) { if (!(p.canRedo() && p.redo())) nativeHistory('historyRedo'); }
function setPicking(on) {
  const p = S.edit?.picker; if (!p) return;
  if (on) p.start(); else p.stop();
  const btn = $('#edPick');
  if (btn) { btn.classList.toggle('on', on); btn.innerHTML = on ? `${ic('target')}Done removing` : `${ic('target')}Remove blocks`; }
  $('.frame-wrap.editing')?.classList.toggle('picking', on);
}
function syncToolbar() {
  const d = editDoc(); if (!d || !$('#editor')) return;
  const q = (fn) => { try { return fn(); } catch { return false; } };
  ['bold', 'italic', 'underline', 'strikeThrough', 'insertUnorderedList', 'insertOrderedList'].forEach((c) => {
    $(`#editor [data-cmd="${c}"]`)?.classList.toggle('on', !!q(() => d.queryCommandState(c)));
  });
  const sel = $('#edBlock');
  const r = selRange(d); const at = r && (r.startContainer.nodeType === 1 ? r.startContainer : r.startContainer.parentElement);
  $('#editor [data-cmd="code"]')?.classList.toggle('on', !!at?.closest('code'));
  if (sel) { const v = String(q(() => d.queryCommandValue('formatBlock')) || '').toLowerCase(); sel.value = BLOCKS.some(([x]) => x === v) ? v : ''; }
}
/** Shortcuts inside the edited page (its key events don't reach the hub's document). */
function editorKey(e) {
  const E = S.edit; if (!E) return;
  const mod = e.ctrlKey || e.metaKey; const k = e.key.toLowerCase();
  if (mod && k === 's') { e.preventDefault(); saveEdit(); return; }
  const p = E.tab === 'visual' && E.picker; if (!p) return;
  if (mod && k === 'z' && !e.shiftKey) { e.preventDefault(); undoStep(p); }
  else if (mod && (k === 'y' || (k === 'z' && e.shiftKey))) { e.preventDefault(); redoStep(p); }
  else if (!p.on) editorKeyBlocks(e, editDoc());
}
// Ctrl+S also works when focus is on the editor toolbar.
document.addEventListener('keydown', (e) => { if (S.edit && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); saveEdit(); } });

async function saveEdit() {
  const E = S.edit; const n = E && byId(E.id);
  if (!n || E.saving || E.base == null) return;
  let html;
  try { html = currentEditHtml(); } catch (e) { fail(e); return; }
  if (html === E.original) { stopEdit(); render(); toast('No changes to save'); return; }
  const size = byteLength(html);
  if (size > MAX_SIZE) { toast(`The page is ${fmtSize(size)}. GitHub accepts files up to 100 MB.`, true); return; }
  // Freeze the editor so nothing typed during the commit gets lost.
  E.saving = true; syncEditState(); E.picker?.stop(); setPicking(false); closePops(); hideBlockBar();
  const d = E.tab === 'visual' ? editDoc() : null; const t = $('#srcEdit');
  if (d) d.designMode = 'off'; if (t) t.readOnly = true;
  const now = new Date().toISOString();
  try {
    await save({
      message: `Edit "${n.title}"`,
      files: [{ path: n.file, content: html }],
      mutate: (m) => Object.assign(m.nodes.find((x) => x.id === n.id), { updatedAt: now, size }),
      index: (idx) => { idx[n.id] = extractText(html).slice(0, MAX_TEXT); },
    });
    S.cache.set(`${n.file}@${now}`, Promise.resolve(html));
    if (S.edit === E) { stopEdit(); render(); }
    toast('Saved as a new version');
  } catch (e) {
    E.saving = false;
    if (S.edit === E) { if (d) d.designMode = 'on'; if (t) t.readOnly = false; syncEditState(); }
    fail(e);
  }
}

/* ---------- building blocks: Insert menu, "/" on an empty line, block toolbar, emoji, images ---------- */
// The blocks themselves (and their undo operations) are in compose.js; these are recorded on the Picker's stack.
const panelIcon = (t) => `<svg class="pi pi-${t}" viewBox="0 0 16 16" aria-hidden="true"><path fill-rule="evenodd" d="${ICON_PATHS[t]}"/></svg>`;
const layoutIcon = (l) => {
  const parts = l.split('-').map(Number); const sum = parts.reduce((a, b) => a + b, 0); const gap = 1.5; const w = 13 - gap * (parts.length - 1);
  let x = 1.5;
  return `<svg class="i" viewBox="0 0 16 16" aria-hidden="true">${parts.map((p) => { const r = `<rect x="${x.toFixed(2)}" y="3" width="${(w * p / sum).toFixed(2)}" height="10" rx="1"/>`; x += w * p / sum + gap; return r; }).join('')}</svg>`;
};
const hIcon = (k) => `<span class="ins-h">H${k}</span>`;
const INSERTS = [
  { group: 'Text', id: 'h1', label: 'Heading 1', icon: hIcon(1), keys: 'h1 title big', run: () => exec('formatBlock', 'h1') },
  { group: 'Text', id: 'h2', label: 'Heading 2', icon: hIcon(2), keys: 'h2 subtitle section', run: () => exec('formatBlock', 'h2') },
  { group: 'Text', id: 'h3', label: 'Heading 3', icon: hIcon(3), keys: 'h3 small heading', run: () => exec('formatBlock', 'h3') },
  { group: 'Text', id: 'ul', label: 'Bulleted list', icon: ic('ul'), keys: 'bullet unordered points', run: () => exec('insertUnorderedList') },
  { group: 'Text', id: 'ol', label: 'Numbered list', icon: ic('ol'), keys: 'ordered steps numbers', run: () => exec('insertOrderedList') },
  { group: 'Text', id: 'quote', label: 'Quote', icon: ic('quote'), keys: 'blockquote citation', run: () => exec('formatBlock', 'blockquote') },
  ...PANEL_TYPES.map(([t, name]) => ({ group: 'Panels', id: `panel-${t}`, label: `${name} panel`, icon: panelIcon(t), keys: `panel callout box highlight ${t}`, run: (d) => insertBlock(d, BLOCK.panel(t)) })),
  { group: 'Blocks', id: 'expand', label: 'Expand', desc: 'A section readers open and close', icon: ic('expand'), keys: 'collapse toggle details accordion faq hide', run: (d) => insertBlock(d, BLOCK.expand()) },
  { group: 'Blocks', id: 'card', label: 'Card', desc: 'A box with a heading, for one topic', icon: ic('card'), keys: 'box section heading frame table', run: (d) => insertBlock(d, BLOCK.card()) },
  { group: 'Blocks', id: 'table', label: 'Table', desc: '3 × 3 with a header row', icon: ic('table'), keys: 'grid rows columns cells', run: (d) => insertBlock(d, BLOCK.table()) },
  { group: 'Blocks', id: 'code', label: 'Code block', icon: ic('code'), keys: 'snippet pre monospace sql script', run: (d) => insertBlock(d, BLOCK.code()) },
  { group: 'Blocks', id: 'toc', label: 'Table of contents', desc: 'Links to the headings on this page', icon: ic('toc'), keys: 'toc contents index headings outline', run: (d) => insertBlock(d, BLOCK.toc()) },
  { group: 'Blocks', id: 'divider', label: 'Divider', icon: ic('divider'), keys: 'line rule hr separator', run: (d) => insertBlock(d, BLOCK.divider()) },
  { group: 'Blocks', id: 'image', label: 'Image', desc: 'From a file. You can also paste or drop one.', icon: ic('image'), keys: 'picture photo screenshot', run: () => { pickPageImage(); } },
  ...LAYOUTS.filter(([l]) => l !== '1-2').map(([l, name]) => ({ group: 'Layout', id: `cols-${l}`, label: `Columns: ${name.toLowerCase()}`, icon: layoutIcon(l), keys: 'columns layout side by side sidebar two three', run: (d) => insertBlock(d, BLOCK.cols(l), { outsideCols: true }) })),
  { group: 'Inline', id: 'status', label: 'Status', desc: 'A coloured label, like IN PROGRESS', icon: ic('status'), keys: 'lozenge label badge tag state', run: (d) => insertInline(d, INLINE.status()) },
  { group: 'Inline', id: 'button', label: 'Button link', icon: ic('button'), keys: 'link cta call to action', run: (d) => askButton(d) },
  { group: 'Inline', id: 'date', label: 'Date', desc: "Today's date", icon: ic('date'), keys: 'today time day', run: (d) => insertInline(d, INLINE.date()) },
  { group: 'Inline', id: 'emoji', label: 'Emoji', icon: ic('emoji'), keys: 'smiley icon face', run: () => { openEmoji(IM.at); } },
  { group: 'Inline', id: 'link', label: 'Link', icon: ic('link'), keys: 'url address web', run: () => { editCmd('link'); } },
  { group: 'Inline', id: 'icode', label: 'Inline code', icon: '<span class="ins-h">&lt;/&gt;</span>', keys: 'code monospace', run: (d) => toggleCode(d) },
];

/** Runs an editing step on the page and records its undo operation (false = not possible here). */
function own(fn) {
  const E = S.edit; const d = editDoc(); if (!E?.picker || !d) return;
  if (E.picker.on) setPicking(false);
  $('#pageFrame').contentWindow.focus();
  let op;
  try { op = fn(d); } catch (e) { console.error(e); toast('That could not be added here', true); return; }
  if (op === false) toast('Select text inside one paragraph', true);
  else if (op && typeof op.undo === 'function') E.picker.record(op);
  updateBlockBar();
}
function restoreSel(d, range) {
  if (!range || !d.contains(range.startContainer)) return;
  const s = d.getSelection(); s.removeAllRanges(); s.addRange(range);
}
/** Viewport rectangle of the caret in the edited page (for menus opened with "/"). */
function caretRect(d, range) {
  const f = $('#pageFrame').getBoundingClientRect();
  let r = range?.getBoundingClientRect();
  if (!r || (!r.width && !r.height)) r = (range?.startContainer.nodeType === 1 ? range.startContainer : range?.startContainer.parentElement)?.getBoundingClientRect();
  if (!r) return f;
  return { left: f.left + r.left, top: f.top + r.top, bottom: f.top + r.bottom, right: f.left + r.right };
}
function placePop(el, r) {
  const w = el.offsetWidth; const h = el.offsetHeight;
  let top = r.bottom + 4; if (top + h > innerHeight - 8) top = r.top - h - 4;
  top = Math.max(8, Math.min(top, innerHeight - h - 8));   // the caret may be scrolled out of view
  el.style.left = Math.max(8, Math.min(r.left, innerWidth - w - 8)) + 'px';
  el.style.top = top + 'px';
}

// Insert menu
const IM = { slash: false, range: null, list: [], index: 0, at: null };
function openInsertMenu({ anchor, slash = false } = {}) {
  const d = editDoc(); if (!d || !S.edit?.picker || S.edit.saving) return;
  closePops();
  if (S.edit.picker.on) setPicking(false);
  IM.range = selRange(d)?.cloneRange() || null;
  IM.slash = slash; IM.index = 0;
  IM.at = slash ? caretRect(d, IM.range) : anchor.getBoundingClientRect();
  $('#insQ').value = '';
  renderInsertList();
  $('#insMenu').classList.add('open');
  placePop($('#insMenu'), IM.at);
  $('#insQ').focus();
}
function renderInsertList() {
  const words = $('#insQ').value.trim().toLowerCase().split(/\s+/).filter(Boolean);
  // Matches in the name rank above matches in the description or search words ("table" → Table before Card).
  const score = (it) => words.reduce((s, w) => { const l = it.label.toLowerCase(); return s + (l.startsWith(w) ? 3 : new RegExp(`\\b${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`).test(l) ? 2 : l.includes(w) ? 1 : 0); }, 0);
  IM.list = INSERTS.filter((it) => { const hay = `${it.label} ${it.keys || ''} ${it.desc || ''} ${it.group}`.toLowerCase(); return words.every((w) => hay.includes(w)); })
    .map((it, i) => [it, score(it), i]).sort((a, b) => b[1] - a[1] || a[2] - b[2]).map(([it]) => it);
  IM.index = Math.min(IM.index, Math.max(0, IM.list.length - 1));
  let group = null;
  $('#insList').innerHTML = IM.list.length ? IM.list.map((it, i) => {
    const head = !words.length && it.group !== group ? `<div class="ins-group">${esc(it.group)}</div>` : '';
    group = it.group;
    return `${head}<button type="button" class="ins-item${i === IM.index ? ' on' : ''}" data-ins="${i}"><span class="ins-ic">${it.icon}</span><span><b>${esc(it.label)}</b>${it.desc ? `<small>${esc(it.desc)}</small>` : ''}</span></button>`;
  }).join('') : '<div class="ins-empty">Nothing matches</div>';
  $('#insList .ins-item.on')?.scrollIntoView({ block: 'nearest' });
}
function closeInsertMenu({ typed = false } = {}) {
  const m = $('#insMenu'); if (!m.classList.contains('open')) return;
  m.classList.remove('open');
  const d = editDoc(); if (!d) return;
  $('#pageFrame').contentWindow.focus();
  restoreSel(d, IM.range);
  if (typed && IM.slash) exec('insertText', '/' + $('#insQ').value);   // Esc after "/": keep what was typed
}
function chooseInsert(i) {
  const it = IM.list[i]; if (!it) return;
  closeInsertMenu();
  own(it.run);
}
$('#insQ').addEventListener('input', () => { IM.index = 0; renderInsertList(); });
$('#insQ').addEventListener('keydown', (e) => {
  const n = IM.list.length;
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault(); if (!n) return;
    IM.index = (IM.index + (e.key === 'ArrowDown' ? 1 : -1) + n) % n; renderInsertList();
  } else if (e.key === 'Enter') { e.preventDefault(); chooseInsert(IM.index); }
  else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeInsertMenu({ typed: true }); }
  else if (e.key === 'Backspace' && !e.target.value && IM.slash) { e.preventDefault(); closeInsertMenu(); }
});
$('#insList').addEventListener('mousedown', (e) => e.preventDefault());
$('#insList').addEventListener('click', (e) => { const b = e.target.closest('[data-ins]'); if (b) chooseInsert(+b.dataset.ins); });
$('#insList').addEventListener('mousemove', (e) => {
  const b = e.target.closest('[data-ins]'); if (!b || +b.dataset.ins === IM.index) return;
  IM.index = +b.dataset.ins; $$('#insList .ins-item').forEach((x) => x.classList.toggle('on', x === b));
});

// Emoji
const EM = { range: null };
const recentEmoji = () => { const r = store.get(K.emoji); return Array.isArray(r) ? r.filter((x) => typeof x === 'string').slice(0, 16) : []; };
function openEmoji(at) {
  const d = editDoc(); if (!d) return;
  closePops();
  EM.range = selRange(d)?.cloneRange() || null;
  $('#emojiQ').value = '';
  renderEmoji();
  $('#emojiPop').classList.add('open');
  placePop($('#emojiPop'), at || caretRect(d, EM.range));
  $('#emojiQ').focus();
}
function renderEmoji() {
  const words = $('#emojiQ').value.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const hits = EMOJI.filter(([, k]) => words.every((w) => k.includes(w)));
  const btn = (c) => `<button type="button" data-emoji="${esc(c)}" title="${esc((EMOJI.find((x) => x[0] === c) || ['', ''])[1].split(' ')[0])}">${esc(c)}</button>`;
  const recent = words.length ? [] : recentEmoji();
  $('#emojiGrid').innerHTML = (recent.length ? `<div class="ins-group">Recent</div>${recent.map(btn).join('')}<div class="ins-group">All</div>` : '')
    + (hits.length ? hits.map(([c]) => btn(c)).join('') : '<div class="ins-empty">No emoji found</div>');
}
function closeEmoji() {
  const p = $('#emojiPop'); if (!p.classList.contains('open')) return;
  p.classList.remove('open');
  const d = editDoc(); if (!d) return;
  $('#pageFrame').contentWindow.focus();
  restoreSel(d, EM.range);
}
function pickEmoji(c) {
  closeEmoji();
  exec('insertText', c);
  store.set(K.emoji, [c, ...recentEmoji().filter((x) => x !== c)].slice(0, 16));
}
$('#emojiQ').addEventListener('input', renderEmoji);
$('#emojiQ').addEventListener('keydown', (e) => {
  if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeEmoji(); }
  else if (e.key === 'Enter') { e.preventDefault(); const b = $('#emojiGrid [data-emoji]'); if (b) pickEmoji(b.dataset.emoji); }
});
$('#emojiGrid').addEventListener('mousedown', (e) => e.preventDefault());
$('#emojiGrid').addEventListener('click', (e) => { const b = e.target.closest('[data-emoji]'); if (b) pickEmoji(b.dataset.emoji); });

function closePops() { closeInsertMenu(); closeEmoji(); }
document.addEventListener('mousedown', (e) => {
  if (!e.target.closest('#insMenu') && $('#insMenu').classList.contains('open')) closeInsertMenu();
  if (!e.target.closest('#emojiPop') && $('#emojiPop').classList.contains('open')) closeEmoji();
});

// Button links and images
function askButton(d) {
  const label = prompt('Button text', 'Open');
  if (!label?.trim()) return null;
  const url = normalizeLinkUrl(prompt('Link address', 'https://'));
  if (url === null) { toast('Enter a web address starting with https://', true); return null; }
  if (!url || url === 'https://') return null;
  return insertInline(d, INLINE.button(label.trim(), url));
}
const PAGE_IMG_MAX = { w: 1800, h: 6000, keepBytes: 500 * 1024 };
function pickPageImage() { $('#edImgPick').click(); }
$('#edImgPick').onchange = (e) => { const fs = [...e.target.files]; e.target.value = ''; insertImages(fs); };
const toDataUrl = (blob) => new Promise((res, rej) => { const fr = new FileReader(); fr.onload = () => res(String(fr.result)); fr.onerror = () => rej(fr.error); fr.readAsDataURL(blob); });
/** Images are stored inside the page as data URIs (big ones are downscaled first), so the page stays one file. */
async function insertImages(files) {
  const E = S.edit;
  for (const file of files.filter((f) => f.type.startsWith('image/'))) {
    let url;
    try {
      setBusy(1);
      const blob = /gif|svg/.test(file.type) ? file : await shrinkImage(file, PAGE_IMG_MAX);
      url = await toDataUrl(blob);
    } catch (e) { fail(e); return; } finally { setBusy(-1); }
    if (S.edit !== E || !editDoc()) return;
    if (url.length > 15 * 1048576) { toast(`${file.name} is too large to put in the page`, true); continue; }
    own((d) => insertBlock(d, BLOCK.image(url, file.name.replace(/\.[^.]+$/, ''))));
  }
}

// The toolbar that floats above the block holding the caret (panel type, table rows and columns, …)
const BB = { a: null };
function hideBlockBar() {
  const bar = $('#blockBar'); if (bar) bar.hidden = true;
  editDoc()?.querySelectorAll('[data-rh-active]').forEach((x) => x.removeAttribute('data-rh-active'));
  BB.a = null;
}
function updateBlockBar() {
  const bar = $('#blockBar'); const d = editDoc(); const E = S.edit;
  if (!bar || !d || !E?.picker || E.saving || E.picker.on) { hideBlockBar(); return; }
  const a = activeBlock(d);
  d.querySelectorAll('[data-rh-active]').forEach((x) => { if (x !== a?.el) x.removeAttribute('data-rh-active'); });
  if (!a?.el?.isConnected) { bar.hidden = true; BB.a = null; return; }
  a.el.setAttribute('data-rh-active', '');
  BB.a = a;
  bar.innerHTML = blockBarHtml(a);
  bar.hidden = false;
  placeBlockBar();
}
function blockBarHtml(a) {
  const b = (act, label, title, pressed) => `<button type="button" data-bb="${act}" title="${esc(title)}" aria-label="${esc(title)}"${pressed === undefined ? '' : ` aria-pressed="${pressed}"`}>${label}</button>`;
  const sep = '<span class="sep"></span>';
  const name = { panel: 'panel', expand: 'expand', table: a.el.classList.contains('rh-card') ? 'card' : 'table', cols: 'columns', code: 'code block', toc: 'table of contents', status: 'status', button: 'button', image: 'image', divider: 'divider' }[a.kind];
  const del = b('delete', ic('trash'), `Delete ${name}`);
  const el = a.el;
  switch (a.kind) {
    case 'panel': return `<span class="lbl">Panel</span>${PANEL_TYPES.map(([t, n]) => b(`type:${t}`, panelIcon(t), `${n} panel`, (el.dataset.type || 'info') === t)).join('')}${sep}${del}`;
    case 'expand': {
      const closed = el.hasAttribute('data-rh-closed');
      return `<span class="lbl">Expand</span>${b('closed', closed ? 'Starts collapsed' : 'Starts open', closed ? 'Readers see it collapsed. Click to show it open.' : 'Readers see it open. Click to show it collapsed.')}${sep}${del}`;
    }
    case 'table': return `<span class="lbl">${a.el.classList.contains('rh-card') ? 'Card' : 'Table'}</span>`
      + b('table:rowAbove', ic('row-above'), 'Add row above') + b('table:rowBelow', ic('row-below'), 'Add row below')
      + b('table:colLeft', ic('col-left'), 'Add column left') + b('table:colRight', ic('col-right'), 'Add column right') + sep
      + b('table:delRow', ic('row-del'), 'Delete row') + b('table:delCol', ic('col-del'), 'Delete column')
      + b('table:header', ic('head-row'), 'Header row', el.rows[0] ? [...el.rows[0].cells].every((c) => c.tagName === 'TH') : false) + sep + del;
    case 'cols': return `<span class="lbl">Columns</span>${LAYOUTS.map(([l, n]) => b(`layout:${l}`, layoutIcon(l), n, (el.dataset.layout || '2-1') === l)).join('')}${sep}${b('unwrap', 'Remove columns', 'Remove the columns, keep their content')}${del}`;
    case 'status': return `<span class="lbl">Status</span>${STATUS_COLORS.map(([c, n]) => b(`color:${c}`, `<span class="dot st-${c}"></span>`, n, (el.dataset.color || 'grey') === c)).join('')}${sep}${del}`;
    case 'button': return `${b('link', `${ic('link')}Edit link`, 'Change the text and address')}${sep}${del}`;
    case 'image': return `<span class="lbl">Width</span>${[['25', 'S'], ['50', 'M'], ['75', 'L'], ['full', 'Full']].map(([v, t]) => b(`width:${v}`, t, v === 'full' ? 'Natural size (up to the page width)' : `${v}% of the page width`, v === 'full' ? !el.style.width : el.style.width === `${v}%`)).join('')}${sep}${b('alt', 'Alt text', 'Describe the image')}${del}`;
    case 'toc': return `<span class="lbl">Table of contents</span>${b('toc', `${ic('redo')}Update`, 'Update from the headings (also happens when you save)')}${sep}${del}`;
    case 'code': return `<span class="lbl">Code block</span>${del}`;
    default: return del;
  }
}
function placeBlockBar() {
  const bar = $('#blockBar'); const a = BB.a; const f = $('#pageFrame');
  if (!bar || bar.hidden || !a?.el?.isConnected || !f) return;
  const wrap = bar.parentElement.getBoundingClientRect(); const fr = f.getBoundingClientRect();
  const r = a.el.getBoundingClientRect();
  const visTop = ($('#editor')?.getBoundingClientRect().bottom ?? 0) + 6 - wrap.top;
  const h = bar.offsetHeight;
  let top = fr.top - wrap.top + r.top - h - 6;
  if (top < visTop) top = Math.min(visTop, fr.top - wrap.top + r.bottom + 6);
  const left = Math.max(4, Math.min(fr.left - wrap.left + r.left, wrap.width - bar.offsetWidth - 4));
  bar.style.top = Math.max(0, top) + 'px'; bar.style.left = left + 'px';
}
$('#main').addEventListener('scroll', () => { if (S.edit) placeBlockBar(); }, { passive: true });
function blockAction(act) {
  const a = BB.a; const E = S.edit; const d = editDoc();
  if (!a?.el?.isConnected || !E?.picker || !d || E.saving) return;
  const el = a.el; const [k, v] = act.split(':');
  $('#pageFrame').contentWindow.focus();
  if (k === 'delete') { hideBlockBar(); E.picker.removeEl(el); return; }
  let op = null;
  if (k === 'type') op = attrOp(el, 'data-type', v);
  else if (k === 'closed') op = attrOp(el, 'data-rh-closed', el.hasAttribute('data-rh-closed') ? null : '');
  else if (k === 'color') op = attrOp(el, 'data-color', v);
  else if (k === 'layout') op = setLayout(el, v);
  else if (k === 'unwrap') { hideBlockBar(); op = unwrapCols(el); }
  else if (k === 'width') op = attrOp(el, 'style', v === 'full' ? null : `width:${v}%`);
  else if (k === 'alt') { const t = prompt('Describe the image (alt text)', el.getAttribute('alt') || ''); if (t !== null) op = attrOp(el, 'alt', t.trim()); }
  else if (k === 'link') {
    const label = prompt('Button text', el.textContent.trim()); if (label === null) return;
    const url = normalizeLinkUrl(prompt('Link address', el.getAttribute('href') || 'https://'));
    if (url === null) { toast('Enter a web address starting with https://', true); return; }
    if (url) op = snapshotOp(el, () => { el.setAttribute('href', url); el.textContent = label.trim() || url; });
  } else if (k === 'toc') { op = snapshotOp(el, () => { refreshTocs(d); }); }
  else if (k === 'table') {
    op = changeTable(a.cell, v);
    if (!op && (v === 'delRow' || v === 'delCol')) { hideBlockBar(); E.picker.removeEl(el); return; }
  }
  if (op) E.picker.record(op);
  updateBlockBar();
}

// Keys inside the edited page
function editorKeyBlocks(e, d) {
  const mod = e.ctrlKey || e.metaKey;
  const r = selRange(d); if (!r) return;
  const el = r.startContainer.nodeType === 1 ? r.startContainer : r.startContainer.parentElement;
  if (e.key === '/' && !mod && !e.altKey && r.collapsed) {
    const blk = el.closest('p,h1,h2,h3,h4,h5,h6,div');
    if (blk && isBlank(blk) && !el.closest('pre,summary,nav.rh-toc')) { e.preventDefault(); openInsertMenu({ slash: true }); }
    return;
  }
  if (e.key === 'Enter' && !e.shiftKey && !mod && r.collapsed) {
    const sum = el.closest('summary');
    if (sum?.parentElement?.matches('details')) {   // the expand's title: go to its first line
      e.preventDefault();
      const det = sum.parentElement;
      let body = det.querySelector(':scope > .rh-expand-body') || [...det.children].find((x) => x !== sum);
      if (!body) { body = d.createElement('div'); body.className = 'rh-expand-body'; det.appendChild(body); }
      if (!body.firstElementChild) { const p = d.createElement('p'); p.appendChild(d.createElement('br')); body.appendChild(p); }
      caretInto(body.firstElementChild);
      return;
    }
    const th = el.closest('th');
    if (th?.parentElement.rowIndex === 0 && th.closest('table.rh-card')) {   // a card's title: go to the card's content
      e.preventDefault();
      const cell = th.closest('table').rows[1]?.cells[0];
      if (!cell) { own(() => changeTable(th, 'rowBelow')); return; }
      if (!cell.firstElementChild) { const p = d.createElement('p'); p.appendChild(d.createElement('br')); cell.appendChild(p); }
      caretInto(cell.firstElementChild);
      return;
    }
    // An empty last line in a panel, expand or quote leaves the box, like pressing Enter twice in a list.
    const p = el.closest('p');
    const box = p?.parentElement;
    if (p && isBlank(p) && !p.nextElementSibling && p.previousElementSibling && box?.matches('.rh-panel,.rh-expand-body,blockquote')) {
      e.preventDefault();
      const outer = box.matches('.rh-expand-body') ? box.closest('details') : box;
      own(() => moveOp(p, outer.parentNode, outer.nextSibling));
      caretInto(p);
    }
    return;
  }
  if (e.key === 'Tab' && !mod && !e.altKey) {
    if (el.closest('pre')) { e.preventDefault(); if (!e.shiftKey) exec('insertText', '    '); return; }
    if (el.closest('li')) { e.preventDefault(); exec(e.shiftKey ? 'outdent' : 'indent'); return; }
    const cell = el.closest('td,th');
    if (cell) {
      e.preventDefault();
      const table = cell.closest('table');
      const cells = [...table.querySelectorAll('td,th')].filter((c) => c.closest('table') === table);
      const next = cells[cells.indexOf(cell) + (e.shiftKey ? -1 : 1)];
      if (next) caretInto(next); else if (!e.shiftKey) own(() => changeTable(cell, 'rowBelow'));
    }
  }
}
function editorClick(e) {
  if (S.edit?.picker?.on) return;
  if (e.target.closest?.('summary')) e.preventDefault();   // expands stay open while editing; the click still places the caret
  const img = e.target.closest?.('img');
  if (img) {
    const d = img.ownerDocument; const r = d.createRange(); r.selectNode(img);
    const s = d.getSelection(); s.removeAllRanges(); s.addRange(r);
    updateBlockBar();
  }
}
// The table of contents is rebuilt from the headings, so typing into it is blocked.
function editorBeforeInput(e) {
  const d = editDoc(); const r = d && selRange(d); if (!r || /^history/.test(e.inputType)) return;
  const n = r.commonAncestorContainer; const el = n.nodeType === 1 ? n : n.parentElement;
  if (el?.closest('nav.rh-toc')) { e.preventDefault(); toast('The table of contents fills in from the headings. Edit the headings instead.'); }
}
function editorPaste(e) {
  const files = [...(e.clipboardData?.files || [])].filter((f) => f.type.startsWith('image/'));
  if (!files.length) return;
  e.preventDefault();
  insertImages(files);
}
function editorDrop(e, d) {
  const files = [...(e.dataTransfer?.files || [])].filter((f) => f.type.startsWith('image/'));
  if (!files.length) return;
  const pos = d.caretRangeFromPoint?.(e.clientX, e.clientY);
  if (pos) { const s = d.getSelection(); s.removeAllRanges(); s.addRange(pos); }
  insertImages(files);
}
/** Helper styles while editing (stripped when saving): column outlines, collapsed-expand labels, the page's Light/Dark colours. */
function addEditorStyles(d) {
  const st = d.createElement('style'); st.setAttribute('data-rh-editor', ''); st.textContent = EDITOR_CSS;
  (d.head || d.documentElement).appendChild(st);
  setEditorTheme(d);
}
function setEditorTheme(d) {
  if (!isDoc(d)) return;
  let st = d.querySelector('style[data-rh-editor-theme]');
  if (!st) { st = d.createElement('style'); st.setAttribute('data-rh-editor', ''); st.setAttribute('data-rh-editor-theme', ''); (d.head || d.documentElement).appendChild(st); }
  st.textContent = docThemeCss(themeMode);
}

/* ================================================================== */
/* Link page view                                                      */
/* ================================================================== */
const grad = (n) => { const [a, b] = n.colors || colorsFor(n.domain); return `linear-gradient(135deg, ${a}, ${b})`; };
const favHtml = (n) => `<span class="fav" style="background:${(n.colors || colorsFor(n.domain))[0]}">${esc((n.domain || '?')[0].toUpperCase())}</span>`;

function renderLinkPage(n) {
  return `<div class="page-top">${crumbsHtml(n)}${barTitle(n)}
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
  if (S.thumbMenuFor === n.id && $('.hero-btn')) { S.thumbMenuFor = null; openThumbMenu(n, $('.hero-btn')); }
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

/* ---------- link thumbnails: a custom image, else the automatic one (oEmbed) ---------- */
// n.cover = { file, type, at }: an image stored in the content repo (pages/<id>.thumb.<ext>)
//         | { url }: an image address the user chose. n.thumb stays the automatic thumbnail.
const COVER_MAX = { w: 1600, h: 1200, keepBytes: 400 * 1024 };
const COVER_EXT = { 'image/webp': 'webp', 'image/jpeg': 'jpg', 'image/png': 'png', 'image/gif': 'gif' };
const coverKey = (c) => `${c.file}@${c.at}`;
const hasThumb = (n) => !!(n.cover || n.thumb);
/** src (or a data-cover marker for repo images, filled by fillCovers) for a link's thumbnail <img>. */
function thumbAttrs(n) {
  if (n.cover?.url) return `src="${esc(safeUrl(n.cover.url))}"`;
  if (n.cover?.file) { const u = S.coverUrls.get(coverKey(n.cover)); return u ? `src="${esc(u)}"` : `data-cover="${esc(n.id)}"`; }
  return n.thumb ? `src="${esc(n.thumb)}"` : '';
}
function loadCover(n) {
  const c = n.cover; const key = coverKey(c);
  if (S.coverUrls.has(key)) return Promise.resolve(S.coverUrls.get(key));
  if (!S.cache.has('cover:' + key)) {
    const p = S.backend.readBlob(c.file).then((b) => {
      if (!b) return null;
      const u = URL.createObjectURL(new Blob([b], { type: c.type || 'image/webp' }));
      S.coverUrls.set(key, u); return u;
    });
    p.catch(() => S.cache.delete('cover:' + key));
    S.cache.set('cover:' + key, p);
  }
  return S.cache.get('cover:' + key);
}
function fillCovers() {
  $$('img[data-cover]').forEach((img) => {
    const n = byId(img.dataset.cover); img.removeAttribute('data-cover');
    if (!n?.cover?.file) { img.remove(); return; }
    loadCover(n).then((u) => { if (u) img.src = u; else img.remove(); }).catch(() => img.remove());
  });
}
new MutationObserver(() => { if ($('img[data-cover]')) fillCovers(); }).observe($('#content'), { childList: true, subtree: true });

function openThumbMenu(n, anchor) {
  const m = $('#menu'); const r = anchor.getBoundingClientRect();
  const auto = n.thumb ? 'Use the automatic thumbnail' : 'Remove thumbnail';
  m.innerHTML = `<button data-a="file">${ic('upload')}Upload image…</button>
    <button data-a="paste">${ic('copy')}Paste image from clipboard</button>
    <button data-a="url">${ic('link')}Use an image address…</button>
    ${n.cover ? `<hr><button data-a="reset">${ic('replace')}${auto}</button>` : ''}
    <hr><div class="menu-hint">You can also drop an image on the thumbnail, or press Ctrl+V on this page.</div>`;
  m.classList.add('open');
  m.style.left = Math.max(8, Math.min(r.right - m.offsetWidth, innerWidth - m.offsetWidth - 8)) + 'px';
  m.style.top = Math.max(8, Math.min(r.bottom + 4, innerHeight - m.offsetHeight - 8)) + 'px';
  m.onclick = (ev) => {
    const a = ev.target.closest('[data-a]')?.dataset.a; if (!a) return;
    m.classList.remove('open');
    ({
      file: () => pickImage((f) => setCoverFromFile(n, f)),
      paste: () => pasteCover(n),
      url: () => {
        const raw = prompt('Address of an image (https://…).\nThe image is loaded from that site whenever this thumbnail is shown.', n.cover?.url || 'https://');
        if (raw == null || raw.trim() === '' || raw.trim() === 'https://') return;
        if (!/^https?:\/\/\S+$/i.test(raw.trim())) { toast('Enter an image address starting with https://', true); return; }
        setCover(n, { url: raw.trim() });
      },
      reset: () => setCover(n, null),
    })[a]?.();
  };
}
function pickImage(cb) {
  const i = document.createElement('input');
  i.type = 'file'; i.accept = 'image/*';
  i.onchange = () => { if (i.files[0]) cb(i.files[0]); };
  i.click();
}
async function pasteCover(n) {
  try {
    for (const item of await navigator.clipboard.read()) {
      const type = item.types.find((t) => t.startsWith('image/'));
      if (type) { setCoverFromFile(n, await item.getType(type)); return; }
    }
    toast('There is no image on the clipboard. Copy an image first.', true);
  } catch {
    toast('The browser blocked reading the clipboard. Press Ctrl+V on this page instead.', true);
  }
}
/** Downscales big images (WebP, or JPEG where WebP can't be encoded); small ones are kept as they are. */
async function shrinkImage(file, max = COVER_MAX) {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image(); img.src = url;
    try { await img.decode(); } catch { throw new Error('That file could not be read as an image.'); }
    const w0 = img.naturalWidth || 1280; const h0 = img.naturalHeight || 720;
    const k = Math.min(1, max.w / w0, max.h / h0);
    if (k === 1 && file.size <= max.keepBytes && COVER_EXT[file.type]) return file;
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(w0 * k)); c.height = Math.max(1, Math.round(h0 * k));
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    const enc = (type, q) => new Promise((res) => c.toBlob(res, type, q));
    let out = await enc('image/webp', 0.85);
    if (!out || out.type !== 'image/webp') out = await enc('image/jpeg', 0.86);
    return out;
  } finally { URL.revokeObjectURL(url); }
}
const toBase64 = (blob) => new Promise((res, rej) => {
  const fr = new FileReader();
  fr.onload = () => res(String(fr.result).split(',')[1] || '');
  fr.onerror = () => rej(fr.error);
  fr.readAsDataURL(blob);
});
async function setCoverFromFile(n, file) {
  if (!file?.type?.startsWith('image/')) { toast('Choose an image file (PNG, JPEG, WebP, GIF…)', true); return; }
  try {
    setBusy(1);
    let blob; try { blob = await shrinkImage(file); } finally { setBusy(-1); }
    const type = COVER_EXT[blob.type] ? blob.type : 'image/png';
    await setCover(n, { blob, type });
  } catch (e) { fail(e); }
}
/** next: { blob, type } to store an image, { url } for an image address, or null to go back to automatic. */
async function setCover(n, next) {
  const now = new Date().toISOString();
  const old = n.cover?.file;
  const file = next?.blob ? `${PAGES_DIR}${n.id}.thumb.${COVER_EXT[next.type]}` : null;
  const files = [];
  try {
    if (file) files.push({ path: file, base64: await toBase64(next.blob) });
    if (old && old !== file) files.push({ path: old, content: null });
    const cover = file ? { file, type: next.type, at: now } : next?.url ? { url: next.url } : null;
    await save({
      message: `${cover ? 'Set' : 'Reset'} thumbnail of "${n.title}"`,
      files,
      mutate: (d) => { const x = d.nodes.find((y) => y.id === n.id); if (cover) x.cover = cover; else delete x.cover; x.updatedAt = now; },
    });
    if (file) S.coverUrls.set(coverKey({ file, at: now }), URL.createObjectURL(next.blob));
    render(); toast(cover ? 'Thumbnail updated' : n.thumb ? 'Back to the automatic thumbnail' : 'Thumbnail removed');
  } catch (e) { fail(e); }
}

function linkHero(n, opts) {
  const hero = linkHeroInner(n, opts);
  if (opts.preview || hero.startsWith('<div class="player"')) return hero;
  return `<div class="hero-wrap">${hero}<button type="button" class="btn hero-btn" data-act="thumb" title="Change the thumbnail">${ic('image')}Thumbnail</button></div>`;
}
function linkHeroInner(n, opts) {
  const k = kindOf(n);
  if (n.embed && !opts.preview && S.player?.id === n.id) {
    return `<div class="player"><iframe src="${esc(embedUrl(n.embed, S.player.start))}" title="${esc(n.title)}"
      allow="autoplay; encrypted-media; picture-in-picture; fullscreen" allowfullscreen referrerpolicy="strict-origin-when-cross-origin"
      sandbox="allow-scripts allow-same-origin allow-popups allow-presentation"></iframe></div>`;
  }
  const thumb = hasThumb(n) ? `<img class="thumb-img" ${thumbAttrs(n)} alt="" referrerpolicy="no-referrer" onerror="this.remove()">` : '';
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
  if (n.cover) {
    return `<a class="lp-hero has-img" href="${esc(safeUrl(n.url))}" target="_blank" rel="noopener noreferrer" data-act="openlink" style="background:${grad(n)}">${thumb}
      <div class="cap"><span>${n.internal ? 'Internal · ' : ''}Opens ${esc(n.domain)} in a new tab</span><span>${esc(n.byline || '')}</span></div></a>`;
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
      ${list.length ? list.map((h, i) => `<div class="hl" data-c="${esc(h.color || 'yellow')}"><div>${esc(h.quote)}${h.note ? `<em class="hl-note">${esc(h.note)}</em>` : ''}${h.where ? `<small>${esc(h.where)}</small>` : ''}</div>${opts.preview ? '' : `<button class="del" data-del="highlights:${i}" title="Remove">${ic('x')}</button>`}</div>`).join('')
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
    <div class="meta"><span>Added ${esc(fmtDate(n.createdAt))}</span>${n.updatedAt && fmtDate(n.updatedAt) !== fmtDate(n.createdAt) ? `<span>Updated ${esc(fmtDate(n.updatedAt))}</span>` : ''}<span>${tagChips(n.tags)}</span></div>${tabs}`;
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
  if (e.target.closest('a.tag')) return;   // tag links open the Tags view themselves
  const tt = e.target.closest('[data-tagtoggle]'); if (tt) { S.tagPicker?.toggle(tt.dataset.tagtoggle); return; }
  if (e.target.closest('[data-tagedit]')) { S.tagEdit = !S.tagEdit; refreshTagResults(); if (S.tagEdit) $('.tag-name')?.focus(); return; }
  const tr = e.target.closest('[data-tagrow]');
  if (tr && e.target.closest('[data-tagsave]')) { renameTag(tr.dataset.tagrow, tr.querySelector('.tag-name').value); return; }
  if (tr && e.target.closest('[data-tagdel]')) { deleteTag(tr.dataset.tagrow); return; }
  const tm = e.target.closest('[data-tagmode]');
  if (tm) { S.tagAny = tm.dataset.tagmode === 'any'; $$('[data-tagmode]').forEach((x) => x.classList.toggle('on', x === tm)); refreshTagResults(); return; }
  const more = e.target.closest('[data-more]');
  if (more) { e.stopPropagation(); openMenu(more.dataset.more, more); return; }
  const row = e.target.closest('[data-open]'); if (row) { openPage(row.dataset.open); return; }
  const crumb = e.target.closest('[data-crumb]');
  if (crumb) { S.expanded.add(crumb.dataset.crumb); store.set(K.expanded, [...S.expanded]); renderTree(); return; }
  const m = e.target.closest('[data-mode]');
  if (m) { S.mode = m.dataset.mode; render(); return; }
  const cmd = e.target.closest('[data-cmd]'); if (cmd) { editCmd(cmd.dataset.cmd); return; }
  const bb = e.target.closest('[data-bb]'); if (bb) { blockAction(bb.dataset.bb); return; }
  const et = e.target.closest('[data-etab]'); if (et) { switchEditTab(et.dataset.etab); return; }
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
    hlpanel: () => { S.detailsTab = 'highlights'; $('#details').classList.add('open'); renderDetails(); },
    replace: () => openUpload({ replace: n }),
    download: () => downloadPage(n),
    editpage: () => startEdit(n),
    thumb: () => openThumbMenu(n, actEl),
    editsave: () => saveEdit(),
    editcancel: () => cancelEdit(),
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
// Editor toolbar buttons must not take focus or the selection away from the page being edited.
$('#content').addEventListener('mousedown', (e) => { if (e.target.closest('[data-cmd],[data-bb]')) e.preventDefault(); });
$('#content').addEventListener('change', (e) => { if (e.target.id === 'edBlock') editCmd('formatBlock', e.target.value); });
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
        <dt>Stored as</dt><dd>${n.importMode === 'clean' ? 'Clean article' : n.importMode === 'authored' ? 'Page written in the hub' : 'Original page'}</dd>
        <dt>Scripts</dt><dd>${n.allowScripts ? '<span class="badge warn">Allowed (isolated)</span>' : '<span class="badge">Blocked</span>'}</dd>
        <dt>Source</dt><dd>${n.sourceUrl ? `<a href="${esc(safeUrl(n.sourceUrl))}" target="_blank" rel="noopener noreferrer">${esc(n.sourceUrl)}</a>` : '–'}</dd>`;
    body.innerHTML = `<dl class="kv">${rows}
      <dt>Tags</dt><dd>${tagChips(n.tags) || '–'}</dd>
      <dt>Created</dt><dd>${esc(fmtDateTime(n.createdAt))}</dd>
      <dt>Updated</dt><dd>${esc(fmtDateTime(n.updatedAt))}</dd></dl>
      <div style="padding:0 16px 16px;display:flex;gap:8px;flex-wrap:wrap">
        <button class="btn" id="dEdit">${ic('pencil')}Edit details</button>
        ${gh ? `<a class="btn" href="${esc(gh)}" target="_blank" rel="noopener">${ic('git')}View on GitHub</a>` : ''}</div>`;
    $('#dEdit').onclick = () => openEdit({ node: n });
    return;
  }
  if (S.detailsTab === 'highlights') { renderHighlightList(n, body); return; }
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
      if (v && leaveEdit()) { S.version = list[+v.dataset.view]; render(); $('#main').scrollTop = 0; }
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
/** Moves an item to position `index` among the children of `parent` (null = top level), in one commit. */
async function moveTo(id, parent, index) {
  const n = byId(id); parent = parent ?? null;
  if (!n || (parent && !byId(parent))) return;
  if (!canDrop(id, parent)) { toast('An item cannot be moved inside itself', true); return; }
  const before = siblings(parent, spaceOf(id)).map((x) => x.id);
  const ids = before.filter((x) => x !== id);
  ids.splice(Math.max(0, Math.min(index, ids.length)), 0, id);
  const sameParent = (n.parent ?? null) === parent;
  if (sameParent && ids.join() === before.join()) return;
  const where = parent ? byId(parent).title : 'top level';
  try {
    await save({
      message: sameParent ? `Reorder "${n.title}"` : `Move "${n.title}" to ${parent ? `"${where}"` : 'top level'}`,
      mutate: (d) => { d.nodes.find((x) => x.id === id).parent = parent; ids.forEach((sid, k) => { d.nodes.find((x) => x.id === sid).order = k; }); },
    });
    if (parent) { S.expanded.add(parent); store.set(K.expanded, [...S.expanded]); }
    render(); toast(sameParent ? 'Order saved' : `Moved to ${where}`);
  } catch (e) { fail(e); }
}
/** Moves an item (with everything inside it) to the end of the top level of the other space. */
async function moveToSpace(id, space) {
  const n = byId(id); if (!n || spaceOf(id) === space) return;
  const order = Math.max(-1, ...siblings(null, space).map((k) => k.order ?? 0)) + 1;
  try {
    await save({ message: `Move "${n.title}" to ${spaceName(space)}`, mutate: (d) => Object.assign(d.nodes.find((x) => x.id === id), { parent: null, space, order }) });
    render(); toast(`Moved "${n.title}" to ${spaceName(space)}`);
  } catch (e) { fail(e); }
}
async function reorder(id, dir) {
  const n = byId(id); const sibs = siblings(n.parent, spaceOf(id)); const i = sibs.findIndex((s) => s.id === id); const j = i + dir;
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
function locationOptions(selected, exclude, space = S.space) {
  const banned = new Set(exclude ? [exclude, ...descendants(exclude).map((d) => d.id)] : []);
  const out = ['<option value="">Top level</option>'];
  const walk = (parent, depth) => siblings(parent, space).forEach((n) => {
    if (banned.has(n.id)) return;
    out.push(`<option value="${esc(n.id)}" ${n.id === selected ? 'selected' : ''}>${'    '.repeat(depth)}${n.type === 'folder' ? '📁' : n.type === 'link' ? '🔗' : '📄'} ${esc(n.title)}</option>`);
    walk(n.id, depth + 1);
  });
  walk(null, 0);
  return out.join('');
}
/** Fills a Location select for `space`, and the Work / Personal switch above it. */
function fillLocation(sel, selected, exclude, space = S.space) {
  const el = $(sel);
  el.dataset.space = space; el.dataset.exclude = exclude || '';
  el.innerHTML = locationOptions(selected ?? null, exclude, space);
  $$(`[data-space-for="${el.id}"] button`).forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.locSpace === space)));
}
/** What a Location field points at: a folder or item, or (parent null) the top level of its space. */
const placeOf = (sel) => { const el = $(sel); return { parent: el.value || null, space: el.dataset.space === 'personal' ? 'personal' : 'work' }; };
$$('[data-space-for]').forEach((g) => {
  g.innerHTML = Object.entries(SPACES).map(([k, v]) => `<button type="button" data-loc-space="${k}" aria-pressed="false">${ic(v.icon)}${esc(v.name)}</button>`).join('');
  g.addEventListener('click', (e) => {
    const b = e.target.closest('[data-loc-space]'); if (!b) return;
    const el = $('#' + g.dataset.spaceFor);
    if (b.dataset.locSpace !== el.dataset.space) fillLocation('#' + el.id, null, el.dataset.exclude || null, b.dataset.locSpace);
  });
});

/* ================================================================== */
/* Edit details / new folder                                           */
/* ================================================================== */
let editing = null; // { node } or { parent }
async function openEdit({ node, parent }) {
  editing = { node, parent };
  const isPage = node?.type === 'page'; const isLink = node?.type === 'link';
  $('#editTitle').textContent = node ? (isLink ? 'Edit link' : isPage ? 'Edit page details' : 'Edit folder') : 'New folder';
  $('#eTitle').value = node?.title || '';
  fillLocation('#eParent', node ? node.parent : parent, node?.id, node ? spaceOf(node.id) : parent ? spaceOf(parent) : S.space);
  $('#ePageOnly').hidden = !isPage;
  $('#eLinkOnly').hidden = !isLink;
  $('#eTagsWrap').hidden = !isItem(node);
  TP.e.set(node?.tags || []);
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
  const { parent, space } = placeOf('#eParent');
  const { node } = editing;
  const moved = node && spaceOf(node.id) !== space;   // to the other space
  $('#eSave').disabled = true;
  const moveTo = (x, d) => {
    if ((x.parent ?? null) !== parent || moved) { x.order = nextOrderIn(d.nodes, parent); x.parent = parent; }
    if (!parent) x.space = space;
  };
  try {
    if (node?.type === 'link') {
      const url = $('#eUrl').value.trim();
      const info = detectLink(url);
      if (!info) { toast('Enter a valid URL starting with https://', true); return; }
      const d = structuredClone(await getDetails(node));
      const desc = $('#eDesc').value.trim();
      if (desc !== (d.description || '')) { d.description = desc; delete d.descriptionSource; }
      const fields = { title, url: info.url, kind: $('#eKind').value, byline: $('#eByline').value.trim(), tags: TP.e.value };
      if (info.url !== node.url) Object.assign(fields, { domain: info.domain, provider: info.provider, embed: info.embed, internal: info.internal, colors: colorsFor(info.domain), thumb: info.embed ? (node.embed?.id === info.embed.id ? node.thumb : fallbackThumb(info.embed)) : '' });
      if (!KINDS[fields.kind].status && node.status) fields.status = '';
      await saveDetails({ ...node, ...fields }, d, `Edit "${title}"`, (x, m) => { moveTo(x, m); Object.assign(x, fields); });
      toast(moved ? `Saved and moved to ${spaceName(space)}` : 'Saved');
    } else if (node) {
      const fields = { title };
      if (node.type === 'page') Object.assign(fields, { tags: TP.e.value, sourceUrl: $('#eSource').value.trim(), allowScripts: $('#eScripts').checked });
      await save({ message: `Edit "${title}"`, mutate: (d) => { const x = d.nodes.find((y) => y.id === node.id); moveTo(x, d); Object.assign(x, fields); } });
      toast(moved ? `Saved and moved to ${spaceName(space)}` : 'Saved');
    } else {
      const id = newId('f');
      await save({ message: `Create folder "${title}"`, mutate: (d) => d.nodes.push({ id, type: 'folder', title, parent, order: nextOrderIn(d.nodes, parent), ...(parent ? {} : { space }) }) });
      setSpace(space);   // show where it went
      S.flash = id; toast('Folder created');
    }
    if (parent) S.expanded.add(parent);
    store.set(K.expanded, [...S.expanded]);
    if (moved && S.view === 'page' && pathOf(S.current).some((p) => p.id === node.id)) setSpace(space);   // the open page went along
    $('#editScrim').classList.remove('open');
    render();
  } catch (err) { fail(err); } finally { $('#eSave').disabled = false; }
});

/* ================================================================== */
/* Add resource dialog                                                 */
/* ================================================================== */
/** Searchable multi-select tag fields: upload (f), Add link (l), Edit details (e). */
const TP = {
  f: new TagPicker($('#fTags'), { source: allTags }),
  l: new TagPicker($('#lTags'), { source: allTags, onChange: () => updateLinkPreview() }),
  e: new TagPicker($('#eTags2'), { source: allTags }),
  n: new TagPicker($('#nTags'), { source: allTags }),
};
const U = { res: null, replace: null, attachTo: null, pv: 'original', pvSeq: 0, clean: null, seq: 0, kind: 'html', link: null, linkSeq: 0, titleDirty: false, descDirty: false };

function openUpload({ parent, replace, attachTo, entries, kind, url, clip } = {}) {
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
  const defSpace = replace ? spaceOf(replace.id) : defParent ? spaceOf(defParent) : S.space;
  fillLocation('#fParent', defParent, replace?.id, defSpace);
  $$('input[name=mode]').forEach((r) => { r.checked = r.value === ((replace || attachTo)?.importMode === 'clean' ? 'clean' : 'original'); });
  $('#fScripts').checked = !!(replace || attachTo)?.allowScripts;
  $$('[data-pv]').forEach((x) => x.classList.toggle('on', x.dataset.pv === 'original'));
  // Link side
  fillLocation('#lParent', defParent, null, defSpace);
  $('#lUrl').value = ''; $('#lDetect').innerHTML = ''; $('#lFields').hidden = true; $('#lPreview').hidden = true; $('#lPh').hidden = false;
  ['#lTitle', '#lDesc', '#lNotes', '#lByline'].forEach((s) => { $(s).value = ''; });
  TP.l.set([]);
  // New page side
  fillLocation('#nParent', defParent, null, defSpace);
  $('#nTitle').value = ''; TP.n.set([]); renderTemplates();
  $('#upFoot span').innerHTML = S.backend.kind === 'demo' ? 'Demo mode: saved in this tab only'
    : `Saved as one commit to <code>${esc(S.backend.branch)}</code> in <code>${esc(S.backend.label)}</code>`;
  setKind(fixed ? 'html' : (kind || 'html'));
  $('#uploadScrim').classList.add('open');
  if (entries) processEntries(entries);
  U.clip = clip || null;
  if (url) {
    $('#lUrl').value = url;
    if (clip) {   // what the bookmarklet read from the page; the user still reviews and saves
      $('#lTitle').value = clip.title; U.titleDirty = !!clip.title;
      $('#lDesc').value = clip.desc; U.descDirty = !!clip.desc;
      $('#lNotes').value = clip.notes;
    }
    onLinkInput();
    if (clip?.image && U.link && !U.link.thumb) { U.link.thumb = clip.image; updateLinkPreview(); }
  } else if (U.kind === 'link') setTimeout(() => $('#lUrl').focus(), 30);
  else if (U.kind === 'new') setTimeout(() => $('#nTitle').focus(), 30);
}

/* ---------- bookmarklet ("Save to Resource Hub" in the bookmarks bar) ---------- */
// It runs on the visited page, reads title / description / preview image / selected text, and opens
// #/add?… here. Nothing is saved until the user clicks "Add link" in the dialog.
function bookmarkletCode() {
  const app = location.origin + location.pathname;
  const js = `(()=>{const d=document,m=n=>(d.querySelector('meta[property="'+n+'"],meta[name="'+n+'"]')||{}).content||'';`
    + `let s='';try{s=String(getSelection()).trim().slice(0,4000)}catch(e){}`
    + `const p=new URLSearchParams({url:location.href,title:(m('og:title')||d.title||'').slice(0,300),desc:(m('og:description')||m('description')).slice(0,1000),sel:s,popup:'1'});`
    + `try{const i=m('og:image')||m('twitter:image');if(i)p.set('image',new URL(i,location.href).href)}catch(e){}`
    + `open(${JSON.stringify(app)}+'\\x23/add?'+p,'rh-add','noopener,popup,width=880,height=880')})()`;
  return 'javascript:' + js.replace(/%/g, '%25');
}
function openClip(q) {
  const url = (q.get('url') || '').trim();
  if (!/^https?:\/\//i.test(url)) { toast('The bookmarklet sent no web address', true); return; }
  const one = (s, max) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, max);
  const sel = String(q.get('sel') || '').trim().slice(0, 4000);
  const image = q.get('image') || '';
  openUpload({
    kind: 'link', url,
    clip: {
      title: cleanTitle(one(q.get('title'), 300)),
      desc: one(q.get('desc'), 1000),
      notes: sel ? sel.split(/\n+/).map((l) => l.trim()).filter(Boolean).map((l) => '> ' + l).join('\n') : '',
      image: /^https?:\/\//i.test(image) ? image : '',
      popup: q.get('popup') === '1',
    },
  });
}
function setKind(k) {
  U.kind = k;
  $$('#kindSwitch .kind').forEach((b) => b.classList.toggle('on', b.dataset.kind === k));
  $('#linkForm').hidden = k !== 'link'; $('#linkPv').hidden = k !== 'link';
  $('#htmlForm').hidden = k !== 'html'; $('#htmlPv').hidden = k !== 'html';
  $('#newForm').hidden = k !== 'new'; $('#newPv').hidden = k !== 'new';
  $('#doUpload').textContent = k === 'link' ? 'Add link' : k === 'new' ? 'Create page' : U.replace || U.attachTo ? 'Save' : 'Upload';
  $('#doUpload').disabled = k === 'link' ? !U.link : k === 'new' ? false : !U.res || U.res.size > MAX_SIZE;
  if (k === 'new') showTemplate();
}
$$('#kindSwitch .kind').forEach((b) => { b.onclick = () => { setKind(b.dataset.kind); if (b.dataset.kind === 'link') $('#lUrl').focus(); if (b.dataset.kind === 'new') $('#nTitle').focus(); }; });

/* ---------- New page (written in the hub) ---------- */
// The page is created right away from a template and opens in the editor.
function renderTemplates() {
  const cur = TEMPLATES.some((t) => t.id === store.get(K.template)) ? store.get(K.template) : 'guide';
  $('#nTemplates').innerHTML = TEMPLATES.map((t) => `<label class="choice"><input type="radio" name="tpl" value="${t.id}"${t.id === cur ? ' checked' : ''}><span><b>${esc(t.name)}</b><small>${esc(t.desc)}</small></span></label>`).join('');
}
/** The first version of a new page: the template with its table of contents filled in. */
function templateHtml(tpl, title) {
  const d = new DOMParser().parseFromString(newDocHtml(title, tpl.body()), 'text/html');
  refreshTocs(d);
  return serializeDoc(d) + '\n';
}
const chosenTemplate = () => TEMPLATES.find((t) => t.id === $('input[name=tpl]:checked')?.value) || TEMPLATES[0];
function showTemplate() {
  $('#nFrame').srcdoc = withBase(themedReader(templateHtml(chosenTemplate(), $('#nTitle').value.trim() || 'Untitled page')));
}
$('#nTemplates').addEventListener('change', showTemplate);
async function createPage() {
  const title = $('#nTitle').value.trim() || 'Untitled page';
  const { parent, space } = placeOf('#nParent');
  const tags = TP.n.value;
  const tpl = chosenTemplate();
  store.set(K.template, tpl.id);
  const html = templateHtml(tpl, title);
  const now = new Date().toISOString();
  const id = newId('p'); const file = `${PAGES_DIR}${id}.html`;
  $('#doUpload').disabled = true;
  try {
    await save({
      message: `Create "${title}"`,
      files: [{ path: file, content: html }],
      mutate: (d) => d.nodes.push({
        id, type: 'page', title, parent, order: nextOrderIn(d.nodes, parent), file, sourceUrl: '', tags,
        importMode: 'authored', allowScripts: false, size: byteLength(html), createdBy: S.me.login, createdAt: now, updatedAt: now,
        ...(parent ? {} : { space }),
      }),
      index: (idx) => { idx[id] = extractText(html).slice(0, MAX_TEXT); },
    });
    S.cache.set(`${file}@${now}`, Promise.resolve(html));
    $('#uploadScrim').classList.remove('open');
    setSpace(space);
    S.flash = id;
    toast('Page created. Type / on an empty line to add blocks.');
    startEdit(byId(id));
  } catch (e) { fail(e); } finally { $('#doUpload').disabled = false; }
}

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
  if (res.markdown) badges.push(b('', 'Markdown: becomes a page written in the hub', 'check'));
  if (res.kind === 'bundle') badges.push(b('', `Bundled into one file: ${res.inlined} assets inlined`, 'check'));
  else if (res.isSingleFile) badges.push(b('', 'Saved with SingleFile (self-contained)', 'check'));
  if (res.inlineImages && res.kind !== 'bundle') badges.push(b('', `${res.inlineImages} inline images`));
  if (res.kind === 'single' && res.brokenImages) badges.push(b('warn', `${res.brokenImages} local images missing: also add ${res.markdown ? 'the image files' : 'the _files folder'} (or upload a .zip)`, 'warn'));
  if (res.remoteImages) badges.push(b('warn', `${res.remoteImages} images load from the web`));
  if (res.scripts) badges.push(b('warn', `${res.scripts} scripts (blocked unless allowed)`));
  if (res.otherHtml.length) badges.push(b('warn', `${res.otherHtml.length} other .html file(s) ignored`));
  if (res.size > MAX_SIZE) badges.push(b('warn', 'Too large for GitHub (max ~95 MB)', 'warn'));
  else if (res.size > WARN_SIZE) badges.push(b('warn', 'Large file: may be slow to load', 'warn'));
  $('#detected').innerHTML = badges.join('');
  $('#missingBox').innerHTML = res.missing.length
    ? `<div style="font-size:12px;color:var(--warn);margin:-6px 0 4px">${res.missing.length} referenced file(s) were not found and will not show:</div><ul class="missing">${res.missing.slice(0, 30).map((m) => `<li>${esc(m)}</li>`).join('')}</ul>` : '';
  $('#fTitle').value = U.replace ? U.replace.title : res.title;
  TP.f.set(U.replace?.tags || res.tags || []);
  $('#mdNote').hidden = !res.markdown; $('#fModeWrap').hidden = !!res.markdown;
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
        $('#fTitle').value = dup.title; TP.f.set(dup.tags || []);
        fillLocation('#fParent', dup.parent, dup.id, spaceOf(dup.id));
        updateCommitMsg();
      }
      $('#dupAlert').innerHTML = '';
    };
  }
  $('#doUpload').disabled = res.size > MAX_SIZE;
  U.pv = !res.markdown && $('input[name=mode]:checked').value === 'clean' ? 'reader' : 'original';
  $$('[data-pv]').forEach((x) => x.classList.toggle('on', x.dataset.pv === U.pv));
  showPreview();
}
function updateCommitMsg() {
  $('#fCommit').value = U.attachTo ? `Attach saved copy to "${U.attachTo.title}"` : `${U.replace ? 'Replace' : 'Upload'} "${$('#fTitle').value.trim()}"`;
}
$('#fTitle').addEventListener('input', updateCommitMsg);
$$('[data-pv]').forEach((b) => { b.onclick = () => { U.pv = b.dataset.pv; $$('[data-pv]').forEach((x) => x.classList.toggle('on', x === b)); showPreview(); }; });
$$('input[name=mode]').forEach((r) => { r.onchange = () => { U.pv = r.value === 'clean' ? 'reader' : 'original'; $$('[data-pv]').forEach((x) => x.classList.toggle('on', x.dataset.pv === U.pv)); showPreview(); }; });
async function showPreview() {
  if (!U.res) return;
  const seq = ++U.pvSeq; const res = U.res;
  const f = $('#pvFrame'); f.hidden = false; $('#pvPh').hidden = true;
  $('#pvSeg').hidden = !!res.markdown;
  if (res.markdown) { $('#pvLabel').textContent = 'Preview · page written in the hub'; f.srcdoc = withBase(themedReader(res.html)); return; }
  $('#pvLabel').textContent = `Preview · ${U.pv === 'reader' ? 'Reader (article only)' : 'Original as saved'} · scripts blocked`;
  if (U.pv !== 'reader') { f.srcdoc = withBase(res.html); return; }
  f.srcdoc = '<p style="font:14px system-ui,sans-serif;color:#626f86;padding:40px;text-align:center">Preparing the article…</p>';
  U.clean ||= { res: null, html: null };
  if (U.clean.res !== res) U.clean = { res, html: toReaderAsync(res.html) };   // reused when uploading
  const html = await U.clean.html;
  if (seq === U.pvSeq && U.res === res && U.pv === 'reader') f.srcdoc = themedReader(html);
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
  const image = [...e.dataTransfer.files].find((f) => f.type.startsWith('image/'));
  if (image && e.target.closest?.('.hero-wrap') && byId(S.current)?.type === 'link') { setCoverFromFile(byId(S.current), image); return; }
  const entries = entriesFromDataTransfer(e.dataTransfer);
  if ($('#uploadScrim').classList.contains('open')) processEntries(entries); else openUpload({ entries });
});
// Pasting a URL anywhere (outside text fields) opens Add resource → Link.
document.addEventListener('paste', (e) => {
  if (!S.backend || $('#connect').classList.contains('open') || /INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName || '')) return;
  const cur = S.view === 'page' && byId(S.current);
  const pasted = [...(e.clipboardData?.files || [])].find((f) => f.type.startsWith('image/'));
  if (pasted && cur?.type === 'link' && !$('.scrim.open')) { e.preventDefault(); setCoverFromFile(cur, pasted); return; }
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
['#lKind', '#lStatus', '#lNotes', '#lByline', '#lParent'].forEach((s) => $(s).addEventListener('input', updateLinkPreview));
$('#lKind').addEventListener('change', () => { if (!KINDS[$('#lKind').value].status) $('#lStatus').value = ''; else if (!$('#lStatus').value) $('#lStatus').value = 'todo'; updateLinkPreview(); });
$('#lPreview').addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); });

function detectCard(info, state) {
  if (info.embed) {
    const how = state === 'loading' ? 'Looking up the title…' : state === 'ok' ? `Title, channel and thumbnail were filled in from ${esc(info.provider)}'s public oEmbed service.` : `${esc(info.provider)} didn't return details (private or removed video?). Fill in the title yourself.`;
    return `<div class="detect">${ic(state === 'fail' ? 'warn' : 'check')}<div><b>${esc(info.provider)} video · can play inside the hub</b><small>${how}</small></div></div>`;
  }
  const fromPage = U.clip ? 'The bookmarklet read the title and description from the page; check them before adding.' : '';
  if (info.internal) return `<div class="detect">${ic('lock')}<div><b>Internal link (${esc(info.domain)})</b><small>Nothing is fetched from this address, so private URLs never leave your browser. ${fromPage || 'The title is guessed from the URL; edit it if needed.'}</small></div></div>`;
  return `<div class="detect">${ic('info')}<div><b>Web page (${esc(info.domain)}) · shown as a preview card</b><small>${fromPage || "Browsers don't let the hub read other sites, so add a title and description yourself."} You can attach a saved HTML copy later.</small></div></div>`;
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
  const dupHtml = dup && !inSpace(dup) ? `<div class="alert">${ic('info')}<div>This link is already saved in ${esc(spaceName(spaceOf(dup.id)))}.</div></div>` : dup ? `<div class="alert">${ic('warn')}<div>Already in your hub: <b>${esc(dup.title)}</b><div class="acts"><button class="btn" type="button" data-opendup="${esc(dup.id)}">Open it</button></div></div></div>` : '';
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
    status: $('#lStatus').value, tags: TP.l.value, createdAt: now, updatedAt: now,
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
  const { parent, space } = placeOf('#lParent');
  Object.assign(node, { id, parent, data: `${PAGES_DIR}${id}.json`, createdBy: S.me.login }, parent ? {} : { space });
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
    setSpace(space);
    openPage(id);
    toast('Link added');
    // Opened by the bookmarklet: close the small window (if the browser refuses, the new link stays open).
    if (U.clip?.popup) setTimeout(() => window.close(), 1200);
  } catch (e) { fail(e); restoreForm(); }
}

$('#doUpload').onclick = async () => {
  if (U.kind === 'link') { if (U.link) saveLink(); return; }
  if (U.kind === 'new') { createPage(); return; }
  const res = U.res; if (!res) return;
  // Markdown is stored as a page written in the hub (a link's saved copy stays an ordinary page).
  const mode = res.markdown ? (U.attachTo ? 'original' : 'authored') : $('input[name=mode]:checked').value;
  const allowScripts = !res.markdown && $('#fScripts').checked;
  let html = res.html;
  if (mode === 'clean') {
    $('#doUpload').disabled = true;
    if (U.clean?.res !== res) U.clean = { res, html: toReaderAsync(res.html) };
    try { setBusy(1); html = await U.clean.html; } finally { setBusy(-1); }
  }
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
      const { parent, space } = placeOf('#fParent');
      const tags = TP.f.value;
      const sourceUrl = $('#fSource').value.trim();
      const message = $('#fCommit').value.trim() || `Upload "${title}"`;
      if (U.replace) {
        const node = U.replace; id = node.id;
        await save({
          message,
          files: [{ path: node.file, content: html }],
          mutate: (d) => {
            const x = d.nodes.find((y) => y.id === id);
            if ((x.parent ?? null) !== parent || spaceOf(id) !== space) { x.order = nextOrderIn(d.nodes, parent); x.parent = parent; }
            if (!parent) x.space = space;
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
            ...(parent ? {} : { space }),
          }),
          index: (idx) => { idx[id] = text; },
        });
        S.cache.set(`${file}@${now}`, Promise.resolve(html));
      }
      setSpace(space);   // show where it went
    }
    step(3);
    S.flash = id;
    const msg = U.attachTo ? 'Saved copy attached' : U.replace ? 'New version saved' : res.markdown ? 'Page created from Markdown' : 'Page uploaded';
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
  const tagOnly = term.startsWith('#');   // "#data" searches tags only
  const t = (tagOnly ? term.slice(1) : term).trim().toLowerCase();
  const tagHits = allTags().filter(([g]) => g.toLowerCase().includes(t)).slice(0, tagOnly ? 12 : 4);
  const tagHtml = tagHits.length
    ? `<div class="sr-head">Tags</div>` + tagHits.map(([g, c]) => `<div class="sr-item" data-tag="${esc(g)}"><span class="thumb" style="width:28px;height:28px">${ic('tag')}</span><div><b>${t ? highlight(g, t) : esc(g)}</b><small>${c} resource${c === 1 ? '' : 's'} · show all</small></div></div>`).join('')
    : '';
  const run = (idx) => {
    const res = [];
    for (const n of tagOnly ? [] : items()) {
      const inTitle = n.title.toLowerCase().includes(t);
      const inTags = (n.tags || []).some((g) => g.toLowerCase().includes(t));
      const inUrl = n.type === 'link' && n.url.toLowerCase().includes(t);
      const text = idx?.[n.id] || '';
      const i = text.toLowerCase().indexOf(t);
      if (!inTitle && !inTags && !inUrl && i < 0) continue;
      res.push({ n, score: inTitle ? 3 : inTags ? 2 : 1, snip: i >= 0 ? (i > 50 ? '…' : '') + text.slice(Math.max(0, i - 50), i + 90) + '…' : (inUrl ? n.url : locationText(n)) });
    }
    res.sort((a, b) => b.score - a.score || a.n.title.localeCompare(b.n.title));
    const resHtml = res.length
      ? `<div class="sr-head">${res.length} result${res.length > 1 ? 's' : ''}${idx ? '' : ' · loading text…'}</div>`
        + res.slice(0, 12).map((r) => `<div class="sr-item" data-open="${esc(r.n.id)}"><span class="thumb" style="width:28px;height:28px">${ic(nodeIcon(r.n))}</span><div><b>${highlight(r.n.title, term)}</b><small>${highlight(r.snip, term)}</small></div></div>`).join('')
      : '';
    sr.innerHTML = tagHtml + resHtml || `<div class="sr-empty">${tagOnly ? `No tag matches "${esc(t)}"` : idx ? `Nothing matches "${esc(term)}"` : 'Searching…'}</div>`;
    sr.querySelector('.sr-item')?.classList.add('active');
    sr.classList.add('open');
  };
  run(S.searchIndex);
  if (!S.searchIndex && !tagOnly) {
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
  if (e.key === 'Enter' && list[cur]) { const it = list[cur]; if (it.dataset.tag) go(tagsHash([it.dataset.tag])); else openPage(it.dataset.open); sr.classList.remove('open'); q.blur(); }
  if (e.key === 'Escape') { sr.classList.remove('open'); q.blur(); }
});
sr.addEventListener('click', (e) => {
  const tg = e.target.closest('[data-tag]'); if (tg) { go(tagsHash([tg.dataset.tag])); sr.classList.remove('open'); return; }
  const o = e.target.closest('[data-open]'); if (o) { openPage(o.dataset.open); sr.classList.remove('open'); }
});

/* ================================================================== */
/* Settings, modals, keyboard, sidebar toggle                          */
/* ================================================================== */
$$('[data-close]').forEach((b) => { b.onclick = () => b.closest('.scrim').classList.remove('open'); });
$$('.scrim').forEach((s) => s.addEventListener('mousedown', (e) => { if (e.target === s && s.id !== 'uploadScrim') s.classList.remove('open'); }));
document.addEventListener('keydown', (e) => {
  const typing = /INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName);
  if (e.key === '/' && !typing && !$('.scrim.open') && S.backend) { e.preventDefault(); q.focus(); }
  if (e.key === 'Escape') { $$('.scrim.open').forEach((s) => s.classList.remove('open')); $('#menu').classList.remove('open'); closeHlBar(); }
});

$('#avatar').onclick = () => $('#settingsBtn').click();
$('#settingsBtn').onclick = () => {
  const be = S.backend;
  const tokenWhere = store.get(K.token) ? 'Remembered on this device' : 'This tab only';
  $('#sConn').innerHTML = be.kind === 'demo'
    ? '<dt>Mode</dt><dd>Demo (in memory, not saved)</dd>'
    : `<dt>Repository</dt><dd>${esc(be.label)}</dd><dt>Branch</dt><dd>${esc(be.branch)}</dd><dt>Signed in as</dt><dd>@${esc(S.me.login)}</dd><dt>Token</dt><dd>${tokenWhere}</dd>`;
  $('#sView').value = S.prefs.defaultView;
  $('#bmLink').href = bookmarkletCode();
  $('#settingsScrim').classList.add('open');
};
$('#bmLink').onclick = (e) => { e.preventDefault(); toast('Drag this button to your bookmarks bar'); };
$('#bmCopy').onclick = async () => {
  try { await navigator.clipboard.writeText(bookmarkletCode()); toast('Bookmarklet code copied'); }
  catch { toast('Copying was blocked. Right-click the button and copy the link address instead.', true); }
};
$('#sView').onchange = (e) => { S.prefs.defaultView = e.target.value; store.set(K.prefs, S.prefs); S.mode = e.target.value; if (S.view === 'page') render(); };
$('#sSwitch').onclick = () => showConnect();
$('#signOut').onclick = () => { forgetToken(); S.backend = null; S.me = null; showConnect('Signed out. The token was removed from this browser.'); };

$('#uploadBtn').onclick = () => openUpload({});
$('#sideUpload').onclick = () => openUpload({ parent: null });
$('#newPage').onclick = () => openUpload({ parent: null, kind: 'new' });
$('#newFolder').onclick = () => openEdit({ parent: null });

$('#toggleSide').onclick = () => {
  const s = $('#sidebar');
  if (innerWidth <= 820) s.classList.toggle('mobile-open'); else s.classList.toggle('collapsed');
  setTimeout(() => { const f = $('#pageFrame'); if (f) fitFrame(f); }, 50);
};
function closeMobileSide() { $('#sidebar').classList.remove('mobile-open'); }

/* ---------- color theme: Light / Dark / System (remembered in this browser) ---------- */
// "system" leaves <html> without data-theme, so the CSS follows prefers-color-scheme.
// index.html applies a remembered choice before the first paint.
const THEME_MODES = ['light', 'dark', 'system'];
let themeMode = THEME_MODES.includes(store.get(K.theme)) ? store.get(K.theme) : 'system';
function setDocTheme(el) { if (themeMode === 'system') el.removeAttribute('data-theme'); else el.setAttribute('data-theme', themeMode); }
/** Reader / clean-article documents follow the same choice; others keep their own look. */
const themedReader = (html) => (themeMode === 'system' ? html : String(html).replace(/<html(?=[\s>])/i, `<html data-theme="${themeMode}"`));
function applyTheme() {
  setDocTheme(document.documentElement);
  $$('#themeSwitch [data-theme-set]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.themeSet === themeMode)));
  $('#sTheme').value = themeMode;
  // Reader pages and pages written here switch in place. The page editor gets a helper style instead
  // (removed when saving), so the saved file never carries the viewer's choice.
  $$('iframe').forEach((f) => {
    try {
      const d = f.contentDocument; if (!d) return;
      if (f.closest('.frame-wrap.editing')) setEditorTheme(d);
      else if (d.querySelector('style[data-rh-reader]') || isDoc(d)) setDocTheme(d.documentElement);
    } catch { /* isolated frame */ }
  });
}
function setTheme(mode) {
  if (!THEME_MODES.includes(mode)) return;
  themeMode = mode;
  if (mode === 'system') store.remove(K.theme); else store.set(K.theme, mode);
  applyTheme();
}
$('#themeSwitch').addEventListener('click', (e) => { const b = e.target.closest('[data-theme-set]'); if (b) setTheme(b.dataset.themeSet); });
$('#sTheme').onchange = (e) => setTheme(e.target.value);
applyTheme();

/* ---------- sidebar width: drag the handle (remembered in this browser) ---------- */
const SIDE = { def: 288, min: 200, max: 600 };
const resizer = $('#sideResizer');
let sideWidth = SIDE.def;
const sideMax = () => Math.max(SIDE.min, Math.min(SIDE.max, innerWidth - 420));   // leave room for the page
function setSideWidth(w) {
  sideWidth = Math.round(Math.min(sideMax(), Math.max(SIDE.min, +w || SIDE.def)));
  document.documentElement.style.setProperty('--sidebar', sideWidth + 'px');
  resizer.setAttribute('aria-valuenow', sideWidth);
  resizer.setAttribute('aria-valuemin', SIDE.min);
  resizer.setAttribute('aria-valuemax', sideMax());
}
let refitRaf = 0;
function refitSoon() {
  cancelAnimationFrame(refitRaf);
  refitRaf = requestAnimationFrame(() => { const f = $('#pageFrame'); if (f) fitFrame(f, true); S.edit?.picker?.draw(); });
}
resizer.addEventListener('pointerdown', (e) => {
  if (e.button !== 0) return;
  e.preventDefault();
  resizer.setPointerCapture(e.pointerId);
  const left = $('#sidebar').getBoundingClientRect().left;
  document.body.classList.add('resizing');
  const move = (ev) => { setSideWidth(ev.clientX - left); refitSoon(); };
  const end = () => {
    resizer.removeEventListener('pointermove', move);
    resizer.removeEventListener('pointerup', end);
    resizer.removeEventListener('pointercancel', end);
    document.body.classList.remove('resizing');
    store.set(K.side, sideWidth);
    refitSoon();
  };
  resizer.addEventListener('pointermove', move);
  resizer.addEventListener('pointerup', end);
  resizer.addEventListener('pointercancel', end);
});
resizer.addEventListener('dblclick', () => { setSideWidth(SIDE.def); store.remove(K.side); refitSoon(); });
resizer.addEventListener('keydown', (e) => {
  const step = e.shiftKey ? 64 : 16;
  const next = { ArrowLeft: sideWidth - step, ArrowRight: sideWidth + step, Home: SIDE.min, End: sideMax() }[e.key];
  if (next === undefined) return;
  e.preventDefault(); setSideWidth(next); store.set(K.side, sideWidth); refitSoon();
});
addEventListener('resize', () => setSideWidth(store.get(K.side, SIDE.def)));
setSideWidth(store.get(K.side, SIDE.def));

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
