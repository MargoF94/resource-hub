# CLAUDE.md

Notes for Claude sessions picking up this project. User-facing docs are in `README.md`; the design
rationale and storage formats are in `design/architecture.md` (read section 7 "Decisions" first).

## What this is
Resource Hub: a static, single-user, Confluence-style library for saved web pages and links.
- **App repo** (this one, public) is served by **GitHub Pages** from the branch root. No backend, no build step.
- **Content** lives in a separate **private** repo (e.g. `resource-hub-content`) that the browser reads and
  writes through the GitHub REST API with a fine-grained PAT the user pastes in. Every save is one commit.
- Content layout: `manifest.json` (tree + metadata, single source of truth), `search-index.json`,
  `pages/p_*.html` (saved pages), `pages/l_*.json` (link details/notes, optional `l_*.html` saved copy).
  Files are flat by id; move/rename only touches `manifest.json`.

## Run and test
- `python3 -m http.server 5173`, then open http://localhost:5173 (ES modules don't load from `file://`).
  `.claude/launch.json` has the same config for the desktop app preview.
- No test suite. Smoke-test in the browser with **"Try the demo without GitHub"** (in-memory `DemoBackend`,
  sample folders/pages/links, nothing persisted). In a cloud session, drive it with Playwright, e.g. click
  `Try the demo`, open `#/p/p_match`, open `#uploadBtn` (Add resource), and check for `pageerror`s.
- `node --check assets/js/*.js` is a quick syntax check.

## Code map
| File | Role |
|---|---|
| `index.html` | App shell, dialogs, SVG icon sprite (`#i-*`, used via `ic(name)`) |
| `assets/app.css` | All styles, light + dark via CSS variables |
| `assets/js/main.js` | State (`S`), hash routing (`#/p/<id>`), all views and actions (~1500 lines) |
| `assets/js/github.js` | `GitHubBackend`: REST client, atomic multi-file commits via Git Data API (blobs → tree → commit → ref) |
| `assets/js/demo.js` | `DemoBackend`: same interface as `GitHubBackend`, in memory |
| `assets/js/importer.js` | File / zip / folder import, inlines local assets as data URIs, charset decoding, Reader extraction + `READER_CSS`, `restyleReader()`, `tidyArticle()` (fixes wiki list markup that splits the bullet from its text), text extraction |
| `assets/js/reader.js` | `toReaderAsync()`: Reader view and "Clean article only" uploads. Lays the page out in an invisible sandboxed frame (no scripts) and rebuilds the article from what is shown, so headings/bold/code/panels drawn with CSS survive (falls back to `toReader()`) |
| `assets/js/highlights.js` | Highlights: `textIndex`/`describe`/`locate` (text-quote anchoring with prefix/suffix context), `wrap`/`unwrap` `<mark data-rh-hl>` in the shown frame, `applyAll`. UI and saving in main.js (`mountHighlights`, `changeHighlights`, `renderHighlightList`) |
| `assets/js/tagpicker.js` | `TagPicker`: searchable multi-select used for every tag field (`TP.f/l/e` in main.js) and the Tags view filter |
| `assets/js/editor.js` | Page editor helpers: `serializeDoc`, `foldData`/`unfoldData` for the HTML tab, `normalizeLinkUrl`, `Picker` (Remove blocks, and the editor's own undo stack: `record(op)`, `removeEl`). UI and saving are in `main.js` (`startEdit`, `renderEditor`, `saveEdit`) |
| `assets/js/compose.js` | Pages written in the hub (`importMode: 'authored'`): `DOC_CSS` (kept in `<style data-rh-doc>`, swapped by `restyleDoc()`), `newDocHtml`, `TEMPLATES`, block HTML (`BLOCK`, `INLINE`), DOM operations returning `{undo, redo}` (`insertBlock`, `insertInline`, `toggleCode`, `changeTable`, `setLayout`, `unwrapCols`, `attrOp`, `snapshotOp`, `moveOp`), `activeBlock`, `prepareEditing`/`prepareSave`, `refreshTocs`, `EMOJI`. UI (Insert menu, `/`, block toolbar, emoji, images) is in main.js after `saveEdit` |
| `assets/js/mdpage.js` | `markdownToPage(md, fallbackTitle)` → `{ title, html, sourceUrl, tags }`: a `.md` upload becomes a written page (`newDocHtml`). CommonMark-style blocks + GFM tables, task lists and alerts (→ `rh-panel`), heading ids from compose's `slug()` so `#links` and the TOC agree. Escapes everything; links only http(s)/mailto/tel/#/relative, images also `data:image` |
| `assets/js/links.js` | URL detection (YouTube / Vimeo / Loom), oEmbed, embeds, timestamps, link kinds and status |
| `assets/js/markdown.js` | Small, escaping Markdown renderer for notes |
| `assets/js/util.js` | `$`, `$$`, `esc`, `ic`, ids, formatters, `store` (localStorage) / `session` |
| `design/mockup.html` | Original clickable mockup (reference only; not loaded by the app) |

Backend interface (both backends): `connect()`, `getHead()`, `readFile(path, ref)`, `readBlob(path, ref)`, `loadManifest()`,
`init(files, msg)`, `commit(changes, msg)`, `history(path)`. Keep them in sync when adding methods.
A change is `{ path, content }` (text), `{ path, base64 }` (binary, e.g. thumbnails) or `{ path, content: null }` (delete).

## Conventions and invariants
- Plain HTML/CSS/ES modules. Don't add a bundler or framework. The only external script is JSZip, lazy-loaded
  from cdnjs in `importer.js` when a `.zip` is imported.
- **Security, don't regress:**
  - Never commit a token. The PAT lives only in `localStorage` ("Remember") or `sessionStorage` and is sent only to `api.github.com`.
  - Uploaded HTML renders in `<iframe sandbox>`. Default: no `allow-scripts`. With per-page "Allow scripts":
    `allow-scripts` **without** `allow-same-origin`. Never combine the two.
  - Escape all user/manifest text with `esc()` before putting it into `innerHTML`.
  - Only YouTube/Vimeo/Loom oEmbed endpoints are ever fetched. Other link URLs must never be contacted (they may be internal).
- CSS class names are global and short (`.kind`, `.node`, `.thumb`…). Scope new rules under their container to
  avoid collisions (a `.kind` collision between the Add-resource cards and the tree icons was fixed on import).
- `assets/app.css` uses **CRLF** line endings (the other files use LF). Keep CRLF when editing it.
- While the page editor is open, `render()` must not rebuild `#content` (it would drop unsaved edits); it checks `S.edit`.
  Leaving the page asks first (`leaveEdit()`), also on reload (`beforeunload`).
- Editor helper nodes injected into the edited page carry `data-rh-editor` and are stripped by `serializeDoc()`.
  `prepareEditing()` opens every `<details>` (closed ones get `data-rh-closed`) and adds empty paragraphs after blocks so
  there is always a place to type; `prepareSave()` undoes both (and the `data-rh-active` outline) around `serializeDoc()`
  in `currentEditHtml()`, and refreshes tables of contents. Keep that pairing when adding editor-only state.
- Block inserts change the DOM directly (`execCommand('insertHTML')` drops or rewrites classed elements) and record an
  `{undo, redo}` op on `S.edit.picker`. Undo/redo: `undoStep()`/`redoStep()` try the most recent kind first and fall back to
  the Picker's steps when the browser has nothing left (`historyUndo` input event).
- Pages written in the hub: `body.rh-doc`, no title in the file (the hub shows it), `importMode: 'authored'`, no
  Original/Reader switch. Block CSS uses `rh-` classes so a panel inserted into an uploaded page works there too (the
  stylesheet is added on first insert; dark colours apply only inside `body.rh-doc`).
- Spaces (Work / Personal tabs, `S.space`, `rh.space` in localStorage): only top-level nodes carry `space: "personal"` (no value =
  Work); everything inside follows its top-level ancestor (`spaceOf()`, memoized per `nodes` array, so change
  `parent`/`space` only through `save()`). `save()` runs `settleSpaces()` on every draft: it removes `space` from nested nodes, keeps the
  old space of a node moved to the top level, and puts new top-level nodes without one in the current space. Anything that
  lists nodes must stay scoped: `items()`, `pages()`, `allTags()`, `siblings(parent, space)` (top level of one space) are;
  `nodes()`, `allItems()`, `kids(null)` are not. Location selects are filled with `fillLocation()` and read with `placeOf()`
  (folder, or top level of the space chosen in the switch next to the field). `render()` switches the tab when the open
  page is in the other space.
- Reader conversion: use `toReaderAsync()` (reader.js), not `toReader()`, for anything the user sees. Clean articles store
  the converted HTML only, so a conversion fix reaches an old clean article only when it is re-uploaded (Replace).
- Theme: `data-theme="light|dark"` on `<html>` overrides the system setting; no attribute = System. The choice is `rh.theme`
  in localStorage, applied by an inline script in `index.html` before first paint, then by `applyTheme()` in main.js.
  Dark colours must be defined for both `@media (prefers-color-scheme: dark) :root:not([data-theme=light])` and
  `:root[data-theme=dark]`. Reader documents and pages written here get the attribute through `themedReader()`
  (`READER_DARK` in importer.js); never inject it into the editor frame or a saved file. The editor frame of a written
  page gets a `data-rh-editor` style from `docThemeCss()` instead (`setEditorTheme()`), which is stripped on save.
- Commit messages: imperative summary line, short body explaining why.

## Deploying
Pages: **Settings → Pages → Deploy from a branch → `main` / `(root)`**. `.nojekyll` must stay at the root.
The site URL will be `https://<owner>.github.io/resource-hub/`; all asset paths are relative, so the subpath works.

## Status (as of 2026-12-01)
Done (v1): connect/init content repo, folder tree with drag-and-drop (before/after/inside), star, recent, search
(substring over title/tags/URL + full text from `search-index.json`), Original/Reader views, upload of
SingleFile/.zip/folder with asset inlining, duplicate detection and replace, version history with view/restore,
link resources (embeds, notes, key moments, highlights, how-to steps, status, Up next, attached saved copy),
paste-a-URL-anywhere, light/dark theme, demo mode.
Added Dec 1, 2026: page editor (Visual + HTML tabs, Remove blocks), resizable sidebar (`rh.sideWidth` in localStorage),
sticky page header that shows the title once it scrolls away, new Reader/Clean-article style (light + dark, CJK-friendly),
custom link thumbnails (`cover` on the node, image file in `pages/`), thumbnails in home/list rows.
Bookmarklet (Settings → "Save to Resource Hub"): `bookmarkletCode()` builds it from the app's own URL; it opens
`#/add?url=&title=&desc=&image=&sel=&popup=1`, which `route()` turns into a prefilled Add link dialog (`openClip()`).
The route only pre-fills; saving always needs the user's click (any site can open that URL).
Decided (Dec 1, 2026): the bookmarklet only adds links. The user doesn't want HTML capture from it (SingleFile needs
extension privileges and strict CSP such as Confluence's blocks it) or a SingleFile-to-GitHub "inbox"; pages are
still saved with the SingleFile extension and uploaded through Add resource.
Tags (Dec 2, 2026): `#/tags/<tag>,<tag>` is the Tags view (`renderTags`/`refreshTagResults`; match all or any).
Tag chips everywhere are links made by `tagChips()`. Tags are stored per node as `tags: []` and can't contain commas.
Search lists matching tags first; a query starting with `#` searches tags only.
Tags view → "Edit tags": `renameTag()` (renaming to an existing tag, any capitals, merges after a confirm) and `deleteTag()`
change every node's `tags` in one manifest commit; tags aren't in `search-index.json`, so nothing else changes.
Highlights (Dec 3, 2026): select text in a page or a link's saved copy → `#hlBar` (colour, note). Stored as
`{ id, quote, prefix, suffix, color, note, at }` in `highlights` of the details JSON: pages get `node.data = pages/<id>.json`
on their first highlight (links already have one; there they also show in the Highlights section and the search index).
The page file is never changed; marks exist only in the displayed frame and are re-anchored by text, so they work in
Original and Reader view. Not available in Original view of pages with scripts allowed (isolated frame).
Write pages (Dec 3, 2026): Add resource → **New page** (also sidebar page icon, node menu "New page inside…") creates
`pages/p_*.html` from a template (`TEMPLATES`: blank, guide, meeting; last choice in `rh.template`) and opens the editor.
Editor: **Insert** menu and `/` on an empty line (search ranks label matches first; Esc keeps the typed `/text`), block
toolbar above the block holding the caret (`updateBlockBar`), inline code, emoji picker (recents in `rh.emoji`), images
embedded as data URIs (downscaled with `shrinkImage(file, PAGE_IMG_MAX)`), Tab between table cells (adds a row at the end),
Enter in an expand or card title moves to its body, Enter on an empty last line leaves a panel/expand/quote.
The table of contents is read-only in the editor (`beforeinput` guard) and rebuilt from h1–h4 on insert and save;
ids it creates start with `h-` and follow the heading text. Expands save collapsed unless set to "Starts open".
Work / Personal (Dec 11, 2026): two tabs under Content (`#spaceTabs`). Tree, home, Recent, Starred, Tags (incl. rename/delete),
search, Up next and "related" only show the open tab; breadcrumbs start with its name. Move between tabs: node menu
"Move to …" (`moveToSpace()`), drag onto a tab, or the switch next to Location (`[data-space-for]`) in the Add resource and
Edit dialogs. A duplicate link in the other tab only gets a note (no title shown). Demo mode has two Personal folders.
Markdown upload (Dec 14, 2026): Add resource takes `.md` (alone, or in a folder/.zip with its images; an `.html` in the same drop wins).
`importEntries()` returns `markdown: true` and the converted page; the dialog hides "Store as"/scripts and the Original/Reader switch
(`#fModeWrap`, `#pvSeg`, note `#mdNote`) and saves with `importMode: 'authored'` (a link's attached copy stays `original`).
Not done yet: editing the saved HTML copy attached to a link (only `type: 'page'` is editable); converting an uploaded
Confluence page into an editable written page (panels/expands/layouts → rh- blocks); Markdown-style autoformat (`## `).


Designed in `design/architecture.md` but **not implemented** (candidates for next work):
- MiniSearch for ranked full-text search (currently plain substring matching in `doSearch()` in `main.js`).
- DOMPurify for Reader mode (`toReader()` strips tags/attributes by hand; output still renders in the sandbox).
- IndexedDB cache of page HTML keyed by blob SHA, and manifest ETag / `If-None-Match` caching.
- Optional later: Cloudflare Worker proxy + GitHub OAuth instead of pasted PATs.

Concurrency: commits fast-forward from the last known head; if the content repo changed elsewhere, GitHub
returns 422 and the user is told to reload. There is no automatic merge.
