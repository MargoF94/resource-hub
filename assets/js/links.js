// Link resources: URL detection, oEmbed lookups (only for known public video sites),
// embed URLs, timestamps and generated cover colors.

export const KINDS = {
  video:   { label: 'Video',    icon: 'play', cls: 'video',   status: ['To watch', 'Watching', 'Watched'] },
  course:  { label: 'Course',   icon: 'play', cls: 'video',   status: ['To start', 'In progress', 'Finished'] },
  article: { label: 'Article',  icon: 'link', cls: 'article', status: ['To read', 'Reading', 'Read'] },
  doc:     { label: 'Document', icon: 'link', cls: 'article', status: ['To read', 'Reading', 'Read'] },
  tool:    { label: 'Tool',     icon: 'tool', cls: 'tool',    status: null },
  other:   { label: 'Link',     icon: 'link', cls: '',        status: ['To check', 'In progress', 'Done'] },
};
export const STATUS_KEYS = ['todo', 'doing', 'done'];
export const kindOf = (n) => KINDS[n?.kind] || KINDS.other;

export function statusText(n) {
  const k = kindOf(n);
  const i = STATUS_KEYS.indexOf(n?.status);
  return k.status && i >= 0 ? k.status[i] : '';
}

const PALETTE = [['#1e3a8a', '#7c3aed'], ['#b45309', '#be123c'], ['#0f766e', '#155e75'], ['#166534', '#0f766e'], ['#6d28d9', '#db2777'], ['#334155', '#0c66e4'], ['#9a3412', '#a16207']];
export function colorsFor(domain) {
  let h = 0;
  for (const c of String(domain || '')) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return PALETTE[h % PALETTE.length];
}

const INTERNAL_RE = /(^|\.)(intranet|wiki|confluence|sharepoint|corp|internal|local|lan)(\.|$)|\.atlassian\.net$|\.sharepoint\.com$|^localhost$|^(10|127)\.|^192\.168\.|^172\.(1[6-9]|2\d|3[01])\./i;

/** Parses a URL and works out what it is. Never makes network requests. */
export function detectLink(raw) {
  let u;
  try { u = new URL(String(raw).trim()); } catch { return null; }
  if (!/^https?:$/.test(u.protocol)) return null;
  const host = u.hostname.toLowerCase().replace(/^(www|m)\./, '');
  const base = { url: u.href, domain: host, internal: INTERNAL_RE.test(host), embed: null, provider: '', kind: 'article' };

  // YouTube
  let yt = null;
  if (host === 'youtu.be') yt = u.pathname.slice(1).split('/')[0];
  else if (host.endsWith('youtube.com') || host === 'youtube-nocookie.com') {
    yt = u.searchParams.get('v') || u.pathname.match(/^\/(?:shorts|embed|live)\/([\w-]{6,})/)?.[1] || null;
  }
  if (yt && /^[\w-]{6,20}$/.test(yt)) {
    const t = u.searchParams.get('t') || u.searchParams.get('start');
    return { ...base, domain: 'youtube.com', provider: 'YouTube', kind: 'video', embed: { provider: 'youtube', id: yt }, start: t ? parseTime(t) : 0, oembed: 'https://www.youtube.com/oembed?format=json&url=' };
  }
  // Vimeo
  const vm = host === 'vimeo.com' && u.pathname.match(/^\/(?:video\/)?(\d+)/);
  if (vm || host === 'player.vimeo.com') {
    const id = vm ? vm[1] : u.pathname.match(/\/video\/(\d+)/)?.[1];
    if (id) return { ...base, domain: 'vimeo.com', provider: 'Vimeo', kind: 'video', embed: { provider: 'vimeo', id }, oembed: 'https://vimeo.com/api/oembed.json?url=' };
  }
  // Loom
  const lm = host.endsWith('loom.com') && u.pathname.match(/^\/(?:share|embed)\/([\w-]+)/);
  if (lm) return { ...base, domain: 'loom.com', provider: 'Loom', kind: 'video', embed: { provider: 'loom', id: lm[1] }, oembed: 'https://www.loom.com/v1/oembed?format=json&url=' };

  const kind = /(^|\.)docs?\.|\/docs?\/|\/wiki\/|\/spaces\/|\.pdf$/i.test(u.href) ? 'doc'
    : /(dashboard|console|admin|\/app\/|grafana|looker|tableau|metabase)/i.test(u.href) ? 'tool' : 'article';
  return { ...base, kind };
}

/** Guesses a readable title from the URL path. */
export function titleFromUrl(url) {
  try {
    const u = new URL(url);
    const segs = u.pathname.split('/').filter(Boolean);
    let slug = '';
    for (let i = segs.length - 1; i >= 0; i--) {
      let s = segs[i];
      try { s = decodeURIComponent(s); } catch { /* keep */ }
      s = s.replace(/\.(html?|php|aspx?|pdf)$/i, '');
      // "On-call+Runbook" uses + as the space; "my-blog-post" uses hyphens.
      s = (/[+_]/.test(s) ? s.replace(/[+_]+/g, ' ') : s.replace(/-+/g, ' ')).trim();
      if (s && !/^\d+$/.test(s) && s.length > 2) { slug = s; break; }
    }
    if (!slug) return u.hostname.replace(/^www\./, '');
    return slug[0].toUpperCase() + slug.slice(1);
  } catch { return url; }
}

/**
 * Asks the provider's public oEmbed service for title/author/thumbnail.
 * Only called for YouTube, Vimeo and Loom URLs (which are public by nature).
 */
export async function fetchOEmbed(info) {
  if (!info?.oembed) return null;
  try {
    const res = await fetch(info.oembed + encodeURIComponent(info.url), { referrerPolicy: 'no-referrer', credentials: 'omit' });
    if (!res.ok) return null;
    const j = await res.json();
    return {
      title: String(j.title || ''),
      byline: String(j.author_name || ''),
      thumb: /^https:\/\//.test(j.thumbnail_url || '') ? j.thumbnail_url : '',
      description: String(j.description || '').slice(0, 1000),
    };
  } catch { return null; }
}

export function fallbackThumb(embed) {
  return embed?.provider === 'youtube' ? `https://i.ytimg.com/vi/${encodeURIComponent(embed.id)}/hqdefault.jpg` : '';
}

/** Player URL for a known embed, optionally starting at `start` seconds. */
export function embedUrl(embed, start = 0, autoplay = true) {
  if (!embed) return '';
  const s = Math.max(0, Math.floor(start || 0));
  const id = encodeURIComponent(embed.id);
  switch (embed.provider) {
    case 'youtube': return `https://www.youtube-nocookie.com/embed/${id}?rel=0${autoplay ? '&autoplay=1' : ''}${s ? `&start=${s}` : ''}`;
    case 'vimeo': return `https://player.vimeo.com/video/${id}?dnt=1${autoplay ? '&autoplay=1' : ''}${s ? `#t=${s}s` : ''}`;
    case 'loom': return `https://www.loom.com/embed/${id}?hide_owner=true${autoplay ? '&autoplay=1' : ''}${s ? `&t=${s}` : ''}`;
    default: return '';
  }
}

/** Link to the original page at a given time (used when the video can't be embedded). */
export function urlAt(n, seconds) {
  if (!seconds) return n.url;
  try {
    const u = new URL(n.url);
    if (n.embed?.provider === 'youtube') { u.searchParams.set('t', `${seconds}s`); return u.href; }
    if (n.embed?.provider === 'vimeo') { u.hash = `t=${seconds}s`; return u.href; }
  } catch { /* fall through */ }
  return n.url;
}

/** "1:02:03", "12:30", "90", "1h2m3s", "75s" → seconds. */
export function parseTime(s) {
  s = String(s || '').trim().toLowerCase();
  if (!s) return 0;
  const hms = s.match(/^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s?)?$/);
  if (hms && /[hms]/.test(s)) return (+hms[1] || 0) * 3600 + (+hms[2] || 0) * 60 + (+hms[3] || 0);
  const parts = s.split(':').map((p) => parseInt(p, 10));
  if (parts.some(isNaN)) return NaN;
  return parts.reduce((acc, p) => acc * 60 + p, 0);
}
export function fmtTime(sec) {
  sec = Math.max(0, Math.floor(sec || 0));
  const h = Math.floor(sec / 3600); const m = Math.floor((sec % 3600) / 60); const s = sec % 60;
  const pad = (x) => String(x).padStart(2, '0');
  return h ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}

/** Plain text of a link's details, for search-index.json. */
export function linkText(n, d = {}) {
  return [n.byline, d.description, d.notes, ...(d.moments || []).map((m) => m.text), ...(d.highlights || []).map((h) => `${h.quote} ${h.where || ''}`), ...(d.howto || []), d.copyText]
    .filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();
}
