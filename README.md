# Resource Hub

A personal, Confluence-style library for saved web pages. Upload an HTML page (or write one here), file it in a
folder tree, and read it later. The app runs on **GitHub Pages**. Your pages are stored in a **private GitHub repository**
and read with a personal access token. There's no server.

- Upload a **SingleFile** `.html`, a **.zip**, or an **`.html` + `_files` folder**. Local images, CSS and fonts are inlined into one self-contained file.
- Upload a **Markdown** file (`.md`, or a folder / `.zip` with its images) and it becomes a page written in the hub, editable like one you wrote here. GitHub alerts (`> [!NOTE]`, `[!TIP]`, `[!IMPORTANT]`, `[!WARNING]`, `[!CAUTION]`) become panels; tables, task lists, code blocks and `#heading` links work. A leading `# Heading` (or `title:` in front matter) becomes the title; `source:` and `tags:` front matter fill those fields.
- **Original** view (exactly as saved) or **Reader** view (article only, site menus removed, easy-to-read typography that follows your light/dark setting). Headings, bold, code and note/warning panels are kept even when a site draws them only with CSS. "Clean article only" uploads use the same conversion.
- **Highlight** text while reading: select it, pick a colour, optionally add a note. Highlights show in Original and Reader view, are listed under Details → Highlights, and never change the saved page file.
- **Write pages** from scratch: **Add resource → New page** (or the page icon next to *Content* in the sidebar). Start blank or from a template (*Guide with sections*, *Meeting notes*), then type <kbd>/</kbd> on an empty line, or use **Insert**, to add Confluence-style blocks: info / note / success / warning / error **panels**, **expand** sections, **cards** (a box with a heading), **tables**, **columns** (wide + narrow, two or three equal), a **table of contents** that fills in from the headings, **status** labels, **button** links, dates, **code** blocks, dividers, images (pick, paste or drop) and **emoji**. Click a block for its toolbar: change the panel type, add or remove table rows and columns, switch the column layout, choose whether an expand starts open. Pages written here follow the Light/Dark switch.
- **Edit** saved pages in place: fix text, add headings, lists, links and highlights, delete clutter (menus, ads, banners) with **Remove blocks**, or edit the **HTML** source. Each save is a new version.
- Folder tree: drag an item onto the top or bottom edge of another to reorder, onto the middle to move it inside. Star, recent, and full-text search.
- **Work / Personal** tabs under *Content* in the sidebar. Only the open tab's resources show anywhere: the tree, Home, Recent, Starred, Tags and search. Move an item (with everything inside it) with **⋯ → Move to Personal / Work**, by dragging it onto the other tab, or with the Work / Personal switch next to *Location* in the Add resource and Edit dialogs (handy for the bookmarklet). Renaming or deleting a tag only changes the open tab. Opening a link to a resource from the other tab switches to it. The last tab is remembered in this browser.
- **Tags**: pick them from a searchable drop-down (choose several, or type a new one). Click any tag, or open **Tags** in the sidebar, to see everything with that tag; combine tags with *Match all* / *Match any*. **Edit tags** on that page renames, merges or deletes a tag on every resource that has it. In the search box, matching tags are listed first, and `#name` searches tags only.
- The sidebar can be resized (drag its edge; double-click to reset), and the page header stays visible while you scroll.
- **Light / Dark / System** switch in the top bar (also in Settings → Display). It's remembered in this browser, and Reader view and Clean articles follow it too.
- Every change is a git commit, so each page has **version history** with view and restore.
- Uploaded pages are rendered in a sandboxed frame. Their scripts are blocked unless you allow them, and even then they can't reach your token.
- **Links** (URL only) for videos, web apps and live documents:
  - YouTube, Vimeo and Loom links fill in their title and thumbnail automatically and play inside the hub. Other URLs are never contacted, so internal links stay private.
  - Each link page has Markdown **notes**, plus **key moments** (clickable timestamps) for videos, **highlights** for articles, or **how-to steps** for tools.
  - Links also have a status (to watch/read → done), an "Up next" list on the home page, and an optional attached **saved HTML copy**.
  - Set your own **thumbnail** for any link: upload, paste (Ctrl+V) or drop an image, or use an image address. Thumbnails also show in the home lists.
  - Paste a URL anywhere in the app to add it, or use the **Save to Resource Hub** bookmarklet (below) on any website.

Try it without GitHub: open the app and click **Try the demo without GitHub**.

## Setup (once)

### 1. Content repository (private)
1. On GitHub, create a new **private** repository, for example `resource-hub-content`. It can be empty.
2. Create a **fine-grained personal access token**: GitHub → Settings → Developer settings → Personal access tokens → *Fine-grained tokens* → **Generate new token**.
   - Repository access: **Only select repositories** → `resource-hub-content`
   - Permissions: **Contents: Read and write** (Metadata: Read-only is added automatically)
   - Pick an expiration. The app asks for a new token when it expires.

### 2. App repository (public, GitHub Pages)
1. Create a **public** repository, for example `resource-hub`, and push the contents of this folder to it:
   ```powershell
   git init -b main
   git add .
   git commit -m "Resource Hub"
   git remote add origin https://github.com/<you>/resource-hub.git
   git push -u origin main
   ```
2. In that repository: **Settings → Pages → Build and deployment → Deploy from a branch → `main` / `(root)`**.
3. After a minute the app is live at `https://<you>.github.io/resource-hub/`.

### 3. Connect
Open the app, enter `<you>/resource-hub-content`, branch `main`, and the token, then **Connect**.
For an empty repository, click **Initialize repository**. That creates `manifest.json`, `search-index.json` and a README.

## Saving links from any website (bookmarklet)
Open **Settings** in the app and drag **Save to Resource Hub** to your bookmarks bar (or click **Copy code** and paste it
as a bookmark's URL). On any page, click the bookmark: a small Resource Hub window opens with **Add resource → Link**
filled in from the page (title, description, preview image as the thumbnail, and any text you selected as a quote in
the notes). Check it and click **Add link**; the window closes itself. Nothing is saved without that click.
If the token isn't remembered on this device, connect first; the dialog opens right after.

## Saving pages
- **Best:** install the [SingleFile](https://github.com/gildas-lormeau/SingleFile) browser extension and save the page with it. You get one `.html` file with everything inside.
- **Also works:** the browser's *Save page as → Webpage, Complete* creates `Page.html` plus a `Page_files` folder. Drop both together, choose the folder, or zip them.
- Drag files anywhere onto the app window to upload.

## How content is stored
```
resource-hub-content/   (private)
  manifest.json         sidebar tree + page metadata
  search-index.json     plain text per page for search
  pages/p_xxxxxx.html   one self-contained HTML file per page (uploaded or written in the hub)
  pages/l_xxxxxx.json   details and notes of a link (+ optional l_xxxxxx.html saved copy)
  pages/l_xxxxxx.thumb.webp   custom thumbnail of a link (optional; .jpg/.png/.gif also possible)
  pages/p_xxxxxx.json   highlights (and notes) of a page, created with its first highlight
```
Moving or renaming only changes `manifest.json`, so page files keep stable names.

## Run locally
```powershell
python -m http.server 5173
```
Then open http://localhost:5173. ES modules don't load from `file://`.

## Project layout
```
index.html              app shell
assets/app.css          styles (light + dark)
assets/js/main.js       state, routing, views, actions
assets/js/github.js     GitHub REST API client (atomic commits through the Git Data API)
assets/js/importer.js   file/zip/folder import, asset inlining, Reader extraction and Reader stylesheet
assets/js/editor.js     page editor helpers (serialize, HTML-view folding, Remove blocks picker, undo stack)
assets/js/compose.js   pages written in the hub: stylesheet, templates, blocks (panels, expands, tables, columns…)
assets/js/mdpage.js    Markdown file → page written in the hub (for .md uploads)
assets/js/highlights.js text-quote anchoring and <mark> wrapping for highlights
assets/js/links.js      link detection, oEmbed lookups, embeds, timestamps
assets/js/markdown.js   small safe Markdown renderer for notes
assets/js/demo.js       in-memory demo backend
design/                 architecture notes and the original clickable mockup
```

## Security notes
- The token is stored only in this browser: `localStorage` if "Remember" is ticked, otherwise `sessionStorage`. It's sent only to `api.github.com`. **Never commit a token** to the app repository.
- The token should only have access to the content repository.
- Uploaded HTML is shown in `<iframe sandbox>` without `allow-scripts`. If a page has "Allow scripts" turned on, it runs without `allow-same-origin`, so it can't read the app's storage.
