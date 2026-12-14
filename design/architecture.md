# Resource Hub: architecture proposal

A Confluence-style reader for saved HTML pages (articles, wiki exports, docs).
The app is hosted on **GitHub Pages**. The HTML content is kept in a **private GitHub repository**,
and the browser reaches it with a personal access token.

---

## 1. Two repositories

| Repo | Visibility | Contains | Hosted by |
|---|---|---|---|
| `resource-hub` (app shell) | public (or private + Pages on GitHub Enterprise Cloud) | `index.html`, `app.js`, `styles.css`, no content, **no token** | GitHub Pages |
| `resource-hub-content` | **private** | `manifest.json`, `search-index.json`, `pages/*.html` | nothing, read through the API only |

```
Browser (GitHub Pages app)
  │  1. User pastes a fine-grained PAT once (kept in localStorage or sessionStorage)
  │  2. fetch https://api.github.com/repos/{owner}/resource-hub-content/...
  │       Authorization: Bearer <PAT>        (api.github.com allows CORS)
  ▼
Private repo  ──  manifest.json      → sidebar tree
               ──  pages/<id>.html   → rendered in a sandboxed <iframe srcdoc>
               ──  git history       → page version history
```

There's no backend. Every "save" is a git commit, so you get history, diffs, and rollback for free.

### Content repo layout
```
manifest.json          # the page tree and metadata (single source of truth for navigation)
search-index.json      # plain-text extract of each page for full-text search
pages/
  p_8f3k2a.html        # one file per page, flat; the file name is a stable id
  p_91xq7d.html
```
Pages are stored **flat by id**. Moving or renaming a page only edits `manifest.json`, so links never break.

### manifest.json (example)
```json
{
  "version": 1,
  "nodes": [
    { "id": "f_mktg", "type": "folder", "title": "Marketing Systems", "parent": null, "order": 0 },
    { "id": "f_home", "type": "folder", "title": "Home & Hobbies", "parent": null, "order": 1, "space": "personal" },   // only on top-level nodes; none = Work
    { "id": "p_8f3k2a", "type": "page", "title": "Matching Logic Overview", "parent": "f_mktg", "order": 1,
      "file": "pages/p_8f3k2a.html", "sourceUrl": "https://wiki.example.com/...",
      "tags": ["data", "logic"], "importMode": "original", "allowScripts": false,   // importMode: original | clean | authored
      "size": 1506314, "createdBy": "octocat", "updatedAt": "2026-12-01T05:38:38Z" }
  ]
}
```

---

## 2. Authentication and tokens

* **Fine-grained personal access token**: *Only select repositories → `resource-hub-content`*.
  * Editors: `Contents: Read and write`, `Metadata: Read`.
  * Viewers: `Contents: Read-only`. The app hides the upload, edit, and delete actions when writes aren't permitted.
* The token is **never committed** to the app repo. GitHub secret scanning would revoke it, and anyone could read it.
  Each user pastes their own token on first launch.
* Storage: `sessionStorage` by default. `localStorage` only if the user ticks "Remember on this device".
  "Sign out" clears it.
* On connect the app checks `GET /user` (who is this), `GET /repos/{o}/{r}` (`permissions.push` decides editor or viewer),
  and that `manifest.json` exists. If it's missing, it offers to initialize the repo.

**Alternative (later):** a small Cloudflare Worker proxy holds one server-side token and handles GitHub OAuth login.
Users then sign in with GitHub instead of pasting a token. This needs a tiny backend, so it isn't in v1.

---

## 3. Rendering uploaded HTML safely

Uploaded pages are untrusted HTML, and the app's origin holds the token. Each page renders in an
`<iframe srcdoc>` with a strict sandbox:

| Page setting | `sandbox` attribute | Effect |
|---|---|---|
| Default | `allow-same-origin allow-popups allow-popups-to-escape-sandbox` (**no `allow-scripts`**) | Page CSS and images work. No JS runs, so it can't read the token. The parent can measure the height so the page scrolls naturally. |
| "Allow scripts" (per page, opt-in) | `allow-scripts allow-popups` (**no `allow-same-origin`**) | JS runs in an opaque origin, so it still can't reach the token or localStorage. Shown in a fixed-height frame. |

A `<base target="_blank">` is injected so external links open in a new tab.

**Two display modes**, toggled per page:
* **Original**: the file exactly as saved, with all its styling and any site chrome.
* **Reader**: the article body is pulled out (`.ak-renderer-document`, `#main-content`, `article`, `main`, …),
  site CSS and inline styles are stripped, and it's shown in the hub's own typography. This fits Confluence exports well.

---

## 4. Upload flow

1. Drop a `.html` file (recommended: save pages with the **SingleFile** browser extension, which inlines CSS and images into one file, as in the reference page).
2. The app reads it locally and auto-fills:
   * **Title** from `<title>` (strips suffixes like ` - Space name - Confluence`)
   * **Source URL** from the SingleFile header comment, `<link rel=canonical>`, or `og:url`
   * Size, inline image count, and how many `<script>` tags will be blocked
   * A **duplicate check**: if the same source URL already exists, it offers "Replace (new version)" or "Upload as new"
3. The user chooses the location (folder), tags, import mode (Original or Clean article only), and the scripts setting.
4. A live preview shows exactly what will be stored.
5. **Save = one atomic commit** through the Git Data API:
   `POST blobs` (page HTML) → `POST blobs` (manifest + search index) → `POST trees` → `POST commits` → `PATCH refs/heads/main`.
   The page and the sidebar can't get out of sync.

A **Markdown** file (`.md`, alone or in a folder/.zip with its images) takes the same path: `mdpage.js` converts it to a page
written in the hub (section 6e) before the asset inlining, the dialog hides the import mode and scripts settings, and it is
saved with `importMode: "authored"`, so it opens in the block editor afterwards. Title from a leading `# Heading` or
front matter (`title`, `source`, `tags`); GitHub alerts become panels. The `.md` itself isn't kept, only the page.

Size limits: the GitHub blob API takes files up to 100 MB. Reads use `Accept: application/vnd.github.raw+json`, so 1 MB+ files work.
Uploads over about 25 MB get a warning.

---

## 5. App features (v1)

* **Sidebar**: Home, Recent, Starred, and a collapsible folder tree. New folder, rename, move (drag and drop), delete. The sidebar can be collapsed.
* **Page view**: breadcrumb, title, meta (uploaded by, updated, size, source link), Original/Reader toggle,
  star, open source, download HTML, replace with a new version, details panel.
* **Details panel**: info (repo path, size, import mode, tags) and **history** (`GET /commits?path=pages/<id>.html`),
  with "view this version".
* **Search**: titles and tags instantly from the manifest, full text from `search-index.json` (MiniSearch, client side).
* **Settings**: repo owner/name/branch, token (masked, replace or test), default display mode, sign out.
* **Routing**: hash routes (`#/p/p_8f3k2a`) so deep links work on GitHub Pages without 404 hacks.
* Caching: manifest ETag plus `If-None-Match`. Page HTML is cached in IndexedDB keyed by blob SHA, so it opens instantly the second time.

## 6. Tech choices

* No build step: plain HTML, CSS, and ES modules (optionally Preact + htm from a CDN). Deployed by pushing to `main` (Pages from branch).
* Libraries: MiniSearch (search) and DOMPurify (Reader-mode sanitizing). Nothing else.
* The GitHub REST API is called directly with `fetch`.

## 6b. Link resources (URL only), implemented

"Add resource" asks first: **HTML page** (a saved copy) or **Link** (just the URL). Links are for things a saved
HTML can't capture: videos, web apps and dashboards, live documents that keep changing.

### What the hub can and can't know about a URL
* Browsers don't let a static site read other sites (CORS). So the hub **can't fetch titles or preview images** from arbitrary pages.
* **Public oEmbed services** do allow it: YouTube, Vimeo and Loom return title, channel and thumbnail. Only these are called, and only for those domains.
* **Every other URL is never contacted.** Internal links (wiki, SharePoint, `*.atlassian.net`, private IPs) are flagged "Internal", and the title is guessed from the URL slug. Private URLs never leave the browser.
* Most sites block being shown in an iframe. Only known players are embedded (`youtube-nocookie.com`, Vimeo, Loom). Everything else gets a preview card that opens in a new tab.
* Video duration needs the YouTube Data API key, so it's left out.

### Link page layout (so it doesn't look empty)
| Area | Video | Article / doc | Tool / web app |
|---|---|---|---|
| Type line | chip "Video" · site · channel | chip "Article" · site · author / read time | chip "Tool" · domain · owner · "Internal" |
| Hero | Embedded player (16:9) | Preview card (image band, title, "Read on site") | Generated cover (domain-letter tile on a color from the domain) |
| About | oEmbed description or yours | Your description | What the tool shows |
| My notes | Markdown notes, or a prompt with quick-start chips ("Why I saved this", "Key takeaways", "Action items", "Paste transcript") | ← same | ← same (access info: who to ask, which role; **never passwords**) |
| Type section | **Key moments**: timestamps that seek the player | **Highlights**: quotes and where they are | **How I use it**: numbered steps |
| Side: Resource | Big "Watch on YouTube" button, URL + copy, **status** (To watch / Watching / Watched), added, last opened, open count | status To read / Reading / Read | No status; open count matters more |
| Side: Offline copy | "Videos can't be saved; paste the transcript into notes" | **Attach saved HTML copy** → page gets *Live / Saved copy* tabs | "Nothing to save offline" |
| Side: Related | Other resources that share tags or the folder | ← same | ← same |

Home gets an **Up next** card (links that are *to watch/read* or *in progress*). The tree uses its own icons for videos, links and tools.
**Pasting a URL anywhere** opens Add resource → Link with the URL filled in.

### Storage
* `manifest.json` node: `{ id, type: "link", kind, title, url, provider, embed: { provider, id } | null, status, tags, parent, order, createdAt, updatedAt }`
* `pages/<id>.json`: `{ description, notes (Markdown), moments: [{ t: 135, text }], highlights: [{ quote, where }], howto: [] }`
* `search-index.json`: title + description + notes + moments/highlights text, so links are searchable like pages.
* An optional saved copy is stored as `pages/<id>.html`, which makes a link work like a page with a "Live" tab.
* A custom thumbnail is stored as an image file `pages/<id>.thumb.<webp|jpg|png|gif>` (images larger than 1600×1200 or 400 KB
  are downscaled to WebP in the browser) and recorded as `cover: { file, type, at }` on the node; an image address the user
  picks is recorded as `cover: { url }`. `thumb` stays the automatic (oEmbed) thumbnail, used when there is no `cover`.
* "Last opened" and "opened N times" are kept per browser in `localStorage`, not committed.

## 6c. Editing saved pages, implemented

* **Edit** on an HTML page opens the stored file in the same sandboxed frame (`allow-same-origin`, never `allow-scripts`),
  with `designMode` on. Page scripts don't run while editing.
* Toolbar: undo/redo, text style (paragraph, headings, quote, code block), bold/italic/underline/strikethrough, highlight,
  lists, links (only `https:`, `mailto:` and `#` addresses), clear formatting, and **Remove blocks**: point at an element,
  ↑/↓ to widen or narrow, click to delete. Removals have their own undo stack because the browser's delete command merges
  neighbouring blocks.
* **HTML** tab: the raw source in a textarea. Long base64 data URIs are folded into `[[rh-data N · type · size]]` placeholders
  and restored on save, so SingleFile pages stay readable.
* Save = one commit (page file, manifest `updatedAt`/`size`, search index), so the previous version stays in History.
* Reader conversion (`toReaderAsync`, reader.js): the page is laid out in an invisible frame (`sandbox="allow-same-origin"`,
  no scripts) and the article is rebuilt from computed styles: blocks shown clearly larger than the body text become
  `h2`–`h4`, `role="heading"` is honoured, bold/italic/monospace/struck/highlighted runs become tags, note/warning panels
  become `<aside data-tone>`, open shadow roots are read through their slots, hidden UI (tooltips, screen-reader text,
  menus) is dropped. If most of the text would be lost it falls back to the tag-only `toReader()`.
* Clean articles carry the Reader stylesheet inside the file. `restyleReader()` swaps in the current stylesheet when one is
  shown or opened in the editor, so style updates reach pages uploaded earlier.

## 6d. Highlights, implemented

* Selecting text in a page (or a link's saved copy) shows a small toolbar: four colours and an optional note.
* A highlight is stored as a text quote with 32 characters of context on each side, in the resource's details JSON
  (`pages/<id>.json` for pages, created with the first highlight). Nothing is written into the page HTML.
* When a page is shown, quotes are located in the frame's whitespace-collapsed text (falling back to a whitespace-free
  match, then picking the occurrence whose context matches best) and wrapped in `<mark>` for display only, so the same
  highlights appear in Original and Reader view. Unmatched ones are listed as "not found in this view".

## 6e. Pages written in the hub, implemented

* Add resource → **New page** creates a page from a template and opens it in the editor. It is stored like any other page
  (`pages/p_*.html`, one commit) with `importMode: "authored"`: a self-contained HTML file with `<body class="rh-doc">`
  and the block stylesheet in `<style data-rh-doc>`. `restyleDoc()` swaps in the current stylesheet when the page is
  shown or edited, like `restyleReader()` for clean articles. The title lives in the manifest (the hub shows it), not
  in the file.
* Blocks follow Confluence's: panels (`div.rh-panel[data-type=info|note|success|warning|error]`, icon drawn with a CSS
  mask), expands (`details.rh-expand` + `.rh-expand-body`, native open/close, works without scripts in the sandbox),
  cards (`table.rh-table.rh-card` with a heading in the first-row `th`), tables, columns (`div.rh-cols[data-layout=2-1|1-1|1-2|1-1-1]`
  of `div.rh-col`, stacked below 760px), table of contents (`nav.rh-toc`, rebuilt from h1–h4), status
  (`span.rh-status[data-color]`), button links (`a.rh-button`), dates (`time.rh-date`), code (`pre.rh-code`), dividers.
* Plain HTML only, no block JSON model: the HTML tab, search index, highlights, version history and Download keep
  working unchanged, and a written page can also be edited as source.
* Light/Dark: dark colours apply under `body.rh-doc` (system setting, or `data-theme` added by `themedReader()` when
  shown). The editor frame gets a stripped helper style instead, so the saved file never carries the viewer's choice.

## 6f. Work / Personal spaces, implemented

* The sidebar has two tabs under *Content*. Only one space is shown at a time, everywhere (tree, home, lists, tags, search,
  location pickers), so personal resources don't appear while working and vice versa.
* Stored as `space: "personal"` on top-level nodes only; no value means Work, so existing content is Work without a
  migration. Everything inside a top-level node follows it, so moving a folder moves its whole subtree, and a move to the
  other space is one manifest change (`parent: null`, `space`, `order`). Files and the search index don't change.
* Both spaces share one content repo, manifest, search index and token: this is about what is shown, not access control.
  Anyone with the token (or the repo) can read both.

## 7. Decisions (Dec 1, 2026)

1. **Single user.** A pasted fine-grained PAT is enough. It's kept in `localStorage` when "Remember" is ticked. No OAuth and no viewer role.
2. **The app repo is public** and served from the repo root on GitHub Pages. The content repo stays private.
3. **Both upload formats are supported:**
   * A SingleFile `.html`, stored as is.
   * An `.html` plus its `_files/` folder, either as a **.zip** or as a **dropped or chosen folder**. Local images, stylesheets (including `url()` and `@import` inside them), fonts and icons are **inlined as data URIs** at upload time. The stored page is still a single self-contained file, so rendering stays the same.
   * Non-UTF-8 pages (e.g. Shift_JIS) are decoded using their `<meta charset>` and stored as UTF-8.
