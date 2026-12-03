// Page editor helpers: serialize an edited page, fold embedded data URIs for the HTML view,
// and the "Remove blocks" picker. The UI and saving live in main.js.
//
// Editing happens in the same sandboxed frame as viewing, with `allow-same-origin` and no
// `allow-scripts`, so the page's own scripts never run while the hub edits its DOM.
import { fmtSize } from './util.js';

const EDITOR_ATTR = 'data-rh-editor';   // marks helper nodes the editor injects; never saved

/** Serializes a document back to HTML, keeping the doctype and top-level comments (the SingleFile header). */
export function serializeDoc(doc) {
  const helpers = [...doc.querySelectorAll(`[${EDITOR_ATTR}]`)].map((el) => [el, el.parentNode, el.nextSibling]);
  helpers.forEach(([el]) => el.remove());
  try {
    const out = [];
    for (const n of doc.childNodes) {
      if (n.nodeType === 10) out.push(`<!DOCTYPE ${n.name}${n.publicId ? ` PUBLIC "${n.publicId}"` : ''}${n.systemId ? `${n.publicId ? '' : ' SYSTEM'} "${n.systemId}"` : ''}>`);
      else if (n.nodeType === 8) out.push(`<!--${n.data}-->`);
      else if (n.nodeType === 1) out.push(n.outerHTML);
    }
    return out.join('\n');
  } finally {
    helpers.forEach(([el, parent, next]) => parent?.insertBefore(el, next?.parentNode === parent ? next : null));
  }
}

/* ---------- HTML view: fold long base64 data URIs so the markup stays readable ---------- */
const DATA_RE = /data:([\w.+-]+\/[\w.+-]+)?((?:;[\w.+-]+(?:=[\w.+-]*)?)*);base64,[A-Za-z0-9+/]{400,}={0,2}/g;
const FOLD_RE = /\[\[rh-data (\d+)[^\]\n]*\]\]/g;

/** Replaces each long base64 data URI with a `[[rh-data N · type · size]]` placeholder. */
export function foldData(html) {
  const blobs = [];
  const text = html.replace(DATA_RE, (m, mime) => {
    blobs.push(m);
    return `[[rh-data ${blobs.length} · ${mime || 'data'} · ${fmtSize(Math.round((m.length - m.indexOf(',') - 1) * 0.75))}]]`;
  });
  return { text, blobs };
}
/** Puts the data URIs back. Unknown placeholders are left as typed. */
export function unfoldData(text, blobs) {
  return text.replace(FOLD_RE, (m, i) => blobs[+i - 1] ?? m);
}

/* ---------- link addresses typed into the editor ---------- */
export function normalizeLinkUrl(raw) {
  const u = String(raw || '').trim();
  if (!u) return '';
  if (/^(https?:|mailto:|#)/i.test(u)) return u;
  if (/^[\w-]+(\.[\w-]+)+([/?#]|$)/.test(u)) return 'https://' + u;
  return null;   // javascript:, data: and anything else is refused
}

/* ---------- "Remove blocks" picker ---------- */
const tagLabel = (el) => {
  const cls = typeof el.className === 'string' ? el.className.trim().split(/\s+/)[0] : '';
  return el.tagName.toLowerCase() + (el.id ? '#' + el.id : cls ? '.' + cls : '');
};

/**
 * Hover highlights the element under the pointer, ↑/↓ widen or narrow the selection,
 * click removes it. It also keeps the editor's own undo/redo stack: the browser's undo only
 * covers typing and formatting (its "delete" command merges neighbouring blocks), so removals
 * and the blocks main.js inserts are recorded here as { undo(), redo() } operations.
 */
export class Picker {
  constructor(frame, box, { onChange, onExit }) {
    Object.assign(this, { frame, box, onChange, onExit });
    this.on = false; this.el = null; this.hover = null; this.trail = [];
    this.done = []; this.redone = [];
    this.lastWasOwn = false;   // decides whether Ctrl+Z undoes one of these operations or typing
    this.h = {
      move: (e) => this.move(e),
      down: (e) => { if (this.on) { e.preventDefault(); e.stopPropagation(); } },
      click: (e) => { if (!this.on) return; e.preventDefault(); e.stopPropagation(); this.remove(); },
      leave: () => this.clear(),
      key: (e) => this.key(e),
    };
  }
  get doc() { try { return this.frame.contentDocument; } catch { return null; } }

  start() {
    const d = this.doc; if (!d || this.on) return;
    this.on = true;
    d.addEventListener('mousemove', this.h.move, true);
    d.addEventListener('mousedown', this.h.down, true);
    d.addEventListener('click', this.h.click, true);
    d.addEventListener('dragstart', this.h.down, true);
    d.documentElement.addEventListener('mouseleave', this.h.leave);
    d.addEventListener('keydown', this.h.key, true);
    document.addEventListener('keydown', this.h.key, true);
    const st = d.createElement('style');
    st.setAttribute(EDITOR_ATTR, '');
    st.textContent = '*,*::before,*::after{cursor:crosshair!important}';
    (d.head || d.documentElement).appendChild(st);
    this.style = st;
  }
  stop() {
    if (!this.on) return;
    this.on = false;
    const d = this.doc;
    if (d) {
      d.removeEventListener('mousemove', this.h.move, true);
      d.removeEventListener('mousedown', this.h.down, true);
      d.removeEventListener('click', this.h.click, true);
      d.removeEventListener('dragstart', this.h.down, true);
      d.documentElement?.removeEventListener('mouseleave', this.h.leave);
      d.removeEventListener('keydown', this.h.key, true);
    }
    document.removeEventListener('keydown', this.h.key, true);
    this.style?.remove(); this.style = null;
    this.clear();
  }

  pickable(el) {
    const d = this.doc;
    return el && el.nodeType === 1 && el !== d.documentElement && el !== d.body && el !== d.head && !el.hasAttribute(EDITOR_ATTR);
  }
  move(e) {
    if (e.target === this.hover) return;
    this.hover = e.target; this.trail = [];
    this.el = this.pickable(e.target) ? e.target : null;
    this.draw();
  }
  key(e) {
    if (!this.on) return;
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); this.onExit(); return; }
    if (!this.el) return;
    if (e.key === 'ArrowUp' && this.pickable(this.el.parentElement)) { e.preventDefault(); this.trail.push(this.el); this.el = this.el.parentElement; this.draw(); }
    else if (e.key === 'ArrowDown' && this.trail.length) { e.preventDefault(); this.el = this.trail.pop(); this.draw(); }
  }
  clear() { this.el = null; this.hover = null; this.trail = []; this.box.hidden = true; }
  draw() {
    const el = this.el;
    if (!this.on || !el?.isConnected) { this.box.hidden = true; return; }
    const r = el.getBoundingClientRect();
    Object.assign(this.box.style, { left: r.left + 'px', top: r.top + 'px', width: r.width + 'px', height: r.height + 'px' });
    this.box.classList.toggle('inside', r.top < 24);
    this.box.firstElementChild.textContent = `${tagLabel(el)} · click to remove${this.pickable(el.parentElement) ? ' · ↑ larger' : ''}${this.trail.length ? ' · ↓ smaller' : ''}`;
    this.box.hidden = false;
  }

  remove() {
    const el = this.el; if (!el?.isConnected) return;
    this.clear();
    this.removeEl(el);
  }
  /** Removes an element as an undoable step. */
  removeEl(el) {
    if (!el?.isConnected) return;
    const at = { parent: el.parentNode, next: el.nextSibling };
    const op = {
      undo: () => at.parent.insertBefore(el, at.next?.parentNode === at.parent ? at.next : null),
      redo: () => { Object.assign(at, { parent: el.parentNode, next: el.nextSibling }); el.remove(); },
    };
    el.remove();
    this.record(op);
  }
  /** Adds an operation that has just been applied. */
  record(op) {
    if (!op) return;
    this.done.push(op); this.redone = [];
    this.lastWasOwn = true;
    this.onChange();
  }
  canUndo() { return this.lastWasOwn && this.done.length > 0; }
  canRedo() { return this.redone.length > 0; }
  undo() {
    const op = this.done.pop(); if (!op) return false;
    op.undo();
    this.redone.push(op);
    if (!this.done.length) this.lastWasOwn = false;
    this.onChange();
    return true;
  }
  redo() {
    const op = this.redone.pop(); if (!op) return false;
    op.redo();
    this.done.push(op);
    this.lastWasOwn = true;
    this.onChange();
    return true;
  }
  /** Typing or formatting happened: Ctrl+Z belongs to the browser again. */
  nativeEdit() { this.lastWasOwn = false; this.redone = []; }
}
