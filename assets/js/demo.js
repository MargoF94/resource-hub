// In-memory backend with sample pages. Lets you try the hub without GitHub.
// Same interface as GitHubBackend. Everything resets when the tab reloads.
import { MANIFEST, SEARCH_INDEX } from './github.js';

const LOREM = 'This is sample content in demo mode. In your hub, this area shows the HTML file you uploaded, with its own styles and images.';
const P = (t) => `<p>${t}</p>`;

function wikiPage({ title, space, author, updated, body }) {
  return `<!doctype html><html><head><meta charset="utf-8"><title>${title} - ${space} - Example Wiki</title>
<style>body{margin:0;font:14px/1.6 Arial,Helvetica,sans-serif;color:#172b4d;background:#fff}
.site-top{height:48px;background:#0747a6;color:#fff;display:flex;align-items:center;padding:0 16px;gap:16px;font-weight:bold}
.site-top span{opacity:.75;font-weight:normal}.wrap{display:flex}
.site-nav{width:210px;background:#f4f5f7;min-height:600px;padding:16px;font-size:13px;color:#42526e;flex:none}
.site-nav div{padding:5px 0}#main-content{flex:1;padding:24px 40px;max-width:820px}
#main-content h1{font-size:26px;margin:0 0 4px}.by{color:#6b778c;font-size:12px;margin-bottom:20px}
.panel{background:#deebff;border-radius:3px;padding:12px 16px;margin:16px 0}
table{border-collapse:collapse;width:100%}td,th{border:1px solid #c1c7d0;padding:7px 10px}th{background:#f4f5f7;text-align:left}</style></head>
<body><div class="site-top">Example Wiki <span>Spaces</span><span>People</span></div>
<div class="wrap"><div class="site-nav"><b>${space}</b><div>Overview</div><div>How-to articles</div><div>Meeting notes</div></div>
<div id="main-content"><h1>${title}</h1><div class="by">Created by ${author} · Last updated ${updated}</div>
<article>${body}</article></div></div></body></html>`;
}

function blogPage({ title, site, author, accent, body }) {
  return `<!doctype html><html><head><meta charset="utf-8"><title>${title} | ${site}</title>
<style>body{margin:0;background:#fafaf7;color:#222;font:18px/1.75 Georgia,serif}
header{padding:18px 24px;border-bottom:1px solid #e5e5e0;font:600 15px system-ui,sans-serif}
main{max-width:700px;margin:0 auto;padding:40px 24px}h1{font:700 40px/1.15 system-ui,sans-serif;margin:0 0 12px}
.sub{font:15px system-ui,sans-serif;color:#777;margin-bottom:32px}h2{font:700 24px system-ui,sans-serif;margin:36px 0 8px}
blockquote{border-left:4px solid ${accent};margin:24px 0;padding:2px 20px;font-style:italic;color:#444}
.hero{height:200px;border-radius:10px;background:linear-gradient(135deg,${accent},#222);margin:0 0 28px}</style></head>
<body><header>● ${site}</header><main><article><h1>${title}</h1><div class="sub">By ${author} · 7 min read</div><div class="hero"></div>${body}</article></main></body></html>`;
}

function seed() {
  const now = new Date();
  const ago = (days) => new Date(now - days * 864e5).toISOString();
  const folder = (id, title, parent, order) => ({ id, type: 'folder', title, parent, order });
  const page = (id, title, parent, order, extra) => ({
    id, type: 'page', title, parent, order, file: `pages/${id}.html`, tags: [], importMode: 'original',
    allowScripts: false, createdBy: 'demo', createdAt: ago(40), updatedAt: ago(extra.days ?? 10), sourceUrl: '', ...extra,
  });
  const nodes = [
    folder('f_howto', 'How-to articles', null, 0),
    page('p_plan', 'Quarterly Planning Process', 'f_howto', 0, { tags: ['planning'], days: 3 }),
    page('p_apikey', 'Requesting an API Key', 'f_howto', 1, { tags: ['access'], days: 19 }),
    folder('f_data', 'Data Team', null, 1),
    page('p_match', 'Matching Logic Overview', 'f_data', 0, { tags: ['data', 'logic'], days: 0, sourceUrl: 'https://wiki.example.com/spaces/DATA/pages/1001' }),
    page('p_tie', 'Tie-breaker Rules', 'p_match', 0, { tags: ['data'], days: 11 }),
    folder('f_read', 'Articles & Reading', null, 2),
    page('p_prd', 'Writing Product Requirements That Get Read', 'f_read', 0, { tags: ['writing'], days: 6, kind: 'blog', site: 'Product Notes', accent: '#e2483d' }),
    page('p_contracts', 'A Practical Guide to Data Contracts', 'f_read', 1, { tags: ['data'], days: 13, kind: 'blog', site: 'Data Weekly', accent: '#1f845a' }),
    // Personal tab: top-level nodes with space "personal"; everything inside them follows.
    { ...folder('f_home', 'Home & Hobbies', null, 4), space: 'personal' },
    page('p_bread', 'Sourdough for Beginners', 'f_home', 0, { tags: ['cooking'], days: 1, kind: 'blog', site: 'Weekend Kitchen', accent: '#c77d18',
      body: `${P('A starter, flour, water and salt: that is all a good loaf needs, plus patience.')}<h2>Feed the starter</h2>${P(LOREM)}<blockquote>Bake by the dough, not by the clock.</blockquote><h2>Shape and proof</h2>${P(LOREM)}` }),
  ];
  const files = {};
  for (const n of nodes.filter((x) => x.type === 'page')) {
    const updated = new Date(n.updatedAt).toDateString();
    const html = n.kind === 'blog'
      ? blogPage({ title: n.title, site: n.site, author: 'A. Writer', accent: n.accent, body: n.body ||
        `${P('Most documents fail not because they are wrong, but because nobody finishes reading them.')}<h2>Start with the decision</h2>${P(LOREM)}<blockquote>If a reader stops after one screen, they should still know what you want from them.</blockquote><h2>Show, then tell</h2>${P(LOREM)}` })
      : wikiPage({ title: n.title, space: 'Demo Space', author: 'Demo User', updated, body:
        `<h2>Overview</h2>${P(LOREM)}<div class="panel">ℹ️ This is a saved wiki page. Switch to <b>Reader</b> to hide the wiki's own menus.</div><h2>Key terms</h2><table><tr><th>Term</th><th>Definition</th></tr><tr><td>Account</td><td>An organization with at least one user.</td></tr><tr><td>Parent</td><td>A container for related accounts.</td></tr></table><h2>Details</h2>${P(LOREM)}${P(LOREM)}` });
    delete n.kind; delete n.site; delete n.accent; delete n.body;
    n.size = new TextEncoder().encode(html).length;
    files[n.file] = html;
  }
  // Link resources (URL only). Details live in pages/<id>.json.
  const link = (id, title, parent, order, extra, details) => {
    const n = { id, type: 'link', title, parent, order, data: `pages/${id}.json`, tags: [], status: 'todo', internal: false, embed: null, provider: '', thumb: '', byline: '',
      createdBy: 'demo', createdAt: ago(extra.days ?? 5), updatedAt: ago(extra.days ?? 5), ...extra };
    delete n.days;
    nodes.push(n);
    files[n.data] = JSON.stringify({ description: '', notes: '', moments: [], highlights: [], howto: [], ...details }, null, 2);
  };
  nodes.push(folder('f_videos', 'Videos & Talks', null, 3));
  link('l_talk', 'Event-Driven Architecture in 20 Minutes', 'f_videos', 0,
    { url: 'https://www.youtube.com/watch?v=demo', domain: 'youtube.com', provider: 'YouTube', kind: 'video', byline: 'Tech Talks Weekly', status: 'done', tags: ['architecture', 'events'], days: 2 },
    { description: 'When to choose events over request/response, how to design event schemas, and common mistakes when adopting a message broker. (Demo item: add a real YouTube link to see the embedded player.)',
      notes: '**Why I saved it:** a good intro for new team members.\n\n- Events describe *facts that happened*; commands ask for something to happen.\n- Version event schemas from day one.\n- Use an outbox table so events are never lost.',
      moments: [{ t: 135, text: 'Events vs. request/response checklist' }, { t: 460, text: 'Designing event schemas' }, { t: 725, text: 'Outbox pattern explained' }] });
  link('l_panel', 'Writing Design Docs People Actually Read', 'f_videos', 1,
    { url: 'https://vimeo.com/000000001', domain: 'vimeo.com', provider: 'Vimeo', kind: 'video', byline: 'Product Craft Conf', tags: ['writing'], days: 0 },
    { description: 'Panel discussion about structure, length and review process for design documents.' });
  link('l_article', 'Why Your Metrics Dashboard Is Lying to You', 'f_read', 2,
    { url: 'https://engineering.example.com/blog/dashboards-lie', domain: 'engineering.example.com', kind: 'article', byline: 'R. Okafor', status: 'doing', tags: ['data', 'metrics'], days: 4 },
    { description: 'Averages hide outliers, sampling hides incidents. A checklist for reviewing a dashboard before you trust it.',
      highlights: [{ quote: 'If a metric has never surprised you, nobody is looking at it.', where: 'Section 2' }, { quote: 'Always show the denominator next to a percentage.', where: 'Checklist item 4' }] });
  link('l_tool', 'Marketing Analytics Dashboard', 'f_howto', 2,
    { url: 'https://analytics.example.com/dashboards/marketing-weekly', domain: 'analytics.example.com', kind: 'tool', internal: true, byline: 'Owned by the Data team', status: '', tags: ['dashboard'], days: 20 },
    { description: 'Weekly marketing KPIs: leads, conversion by channel, campaign spend.',
      notes: '**Access:** request the "Marketing Viewer" role from the data team.',
      howto: ['Pick the week in the top-right date filter (weeks start Monday).', 'Set the Region filter before exporting.', 'Numbers refresh every day at 06:00 JST.'] });

  nodes.push({ ...folder('f_travel', 'Travel', null, 5), space: 'personal' });
  link('l_lisbon', 'Three Days in Lisbon', 'f_travel', 0,
    { url: 'https://travel.example.com/guides/lisbon-three-days', domain: 'travel.example.com', kind: 'article', byline: 'City Walks', tags: ['travel'], days: 3 },
    { description: 'A walking plan for Alfama, Belém and the riverside, with where to eat on each day.' });
  link('l_journal', 'How to Keep a Journal You Actually Use', 'f_home', 1,
    { url: 'https://habits.example.com/journal', domain: 'habits.example.com', kind: 'article', byline: 'Small Habits', status: 'doing', tags: ['writing', 'habits'], days: 1 },
    { description: 'Five minutes, three prompts, and no blank pages.' });

  const manifest = { version: 1, nodes };
  files[MANIFEST] = JSON.stringify(manifest, null, 2);
  files[SEARCH_INDEX] = JSON.stringify({});
  return files;
}

export class DemoBackend {
  constructor() {
    this.kind = 'demo';
    this.label = 'demo (in memory)';
    this.commits = [{ sha: this.sha(), message: 'Initial demo content', author: 'demo', date: new Date(Date.now() - 40 * 864e5).toISOString(), changes: seed() }];
    this.head = this.commits[0].sha;
  }
  sha() { return [...crypto.getRandomValues(new Uint8Array(20))].map((b) => b.toString(16).padStart(2, '0')).join(''); }
  async connect() { return { login: 'demo', name: 'Demo user', isPrivate: true, canWrite: true }; }
  snapshot(ref) {
    const files = {};
    for (const c of this.commits) {
      for (const [p, v] of Object.entries(c.changes)) { if (v == null) delete files[p]; else files[p] = v; }
      if (c.sha === ref) break;
    }
    return files;
  }
  async readFile(path, ref) { await tick(); return this.snapshot(ref || this.head)[path] ?? null; }
  async readBlob(path, ref) { const v = await this.readFile(path, ref); return v == null ? null : (await fetch(v)).blob(); }
  async loadManifest() { const t = await this.readFile(MANIFEST); return t ? JSON.parse(t) : null; }
  async init(files, message) { return this.commit(files, message); }
  async commit(changes, message) {
    await tick(300);
    const c = { sha: this.sha(), message, author: 'demo', date: new Date().toISOString(), changes: {} };
    for (const ch of changes) c.changes[ch.path] = ch.base64 != null ? `data:application/octet-stream;base64,${ch.base64}` : ch.content;
    this.commits.push(c); this.head = c.sha;
    return c.sha;
  }
  async history(path) {
    await tick();
    return this.commits.filter((c) => path in c.changes).reverse()
      .map((c) => ({ sha: c.sha, message: c.message, author: c.author, date: c.date, url: null }));
  }
  fileUrl() { return null; }
}

const tick = (ms = 80) => new Promise((r) => setTimeout(r, ms));
