// Searchable multi-select for tags. Chosen tags are chips; typing filters the existing tags (with counts),
// and a tag that doesn't exist yet can be created (Enter, comma or Tab). Click an option to toggle it.
import { esc } from './util.js';

let uid = 0;
const norm = (t) => String(t || '').replace(/,/g, ' ').replace(/\s+/g, ' ').trim();   // commas separate tags in storage

export class TagPicker {
  /**
   * Replaces `input` (its id moves to the picker's text box, so <label for> keeps working).
   * opts.source(): [[tag, count], …] sorted by relevance · opts.onChange(tags) · opts.allowNew (default true)
   * opts.placeholder · opts.emptyText
   */
  constructor(input, opts = {}) {
    this.opts = { allowNew: true, placeholder: 'Add tags…', emptyText: 'No tags yet. Type one and press Enter.', ...opts };
    this.chosen = [];
    this.active = -1; this.items = [];
    const id = `tp${++uid}`;
    const root = document.createElement('div');
    root.className = 'tagpick';
    root.innerHTML = `<div class="tp-box"><span class="tp-chips"></span><input class="tp-input" type="text" autocomplete="off" spellcheck="false"
        role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="${id}-list"></div>
      <div class="tp-list" id="${id}-list" role="listbox" aria-multiselectable="true" hidden></div>`;
    input.replaceWith(root);
    this.root = root; this.uid = id;
    this.box = root.querySelector('.tp-box'); this.chips = root.querySelector('.tp-chips');
    this.list = root.querySelector('.tp-list'); this.input = root.querySelector('.tp-input');
    if (input.id) this.input.id = input.id;
    this.input.placeholder = this.opts.placeholder;

    this.box.addEventListener('mousedown', (e) => { if (e.target === this.box || e.target === this.chips) { e.preventDefault(); this.input.focus(); } });
    this.chips.addEventListener('click', (e) => { const x = e.target.closest('[data-remove]'); if (x) { this.remove(x.dataset.remove); this.input.focus(); } });
    this.input.addEventListener('focus', () => this.open());
    this.input.addEventListener('input', () => { this.active = this.input.value.trim() ? 0 : -1; this.open(); });
    this.input.addEventListener('keydown', (e) => this.key(e));
    this.input.addEventListener('blur', () => { setTimeout(() => { if (!this.root.contains(document.activeElement)) { this.commitText(); this.close(); } }, 0); });
    this.list.addEventListener('mousedown', (e) => e.preventDefault());   // keep focus in the text box
    this.list.addEventListener('click', (e) => { const o = e.target.closest('[data-i]'); if (o) this.pick(+o.dataset.i); });
    this.reposition = () => this.place();
    this.renderChips();
  }

  /** Chosen tags, plus anything typed but not yet turned into a chip. */
  get value() {
    const t = norm(this.input.value);
    return t && !this.has(t) ? [...this.chosen, this.canonical(t)] : [...this.chosen];
  }
  set(tags) { this.chosen = [...new Set((tags || []).map(norm).filter(Boolean))]; this.input.value = ''; this.renderChips(); if (this.isOpen()) this.renderList(); }
  has(t) { return this.chosen.some((c) => c.toLowerCase() === t.toLowerCase()); }
  /** Reuses the spelling of an existing tag ("Data" → "data" if "data" exists). */
  canonical(t) { return this.opts.source().find(([x]) => x.toLowerCase() === t.toLowerCase())?.[0] || t; }

  add(raw) {
    const parts = String(raw || '').split(',').map(norm).filter(Boolean);
    let changed = false;
    for (const p of parts) {
      const t = this.canonical(p);
      if (!this.has(t) && (this.opts.allowNew || this.opts.source().some(([x]) => x === t))) { this.chosen.push(t); changed = true; }
    }
    if (changed) this.changed();
  }
  remove(t) { const n = this.chosen.length; this.chosen = this.chosen.filter((c) => c !== t); if (this.chosen.length !== n) this.changed(); }
  toggle(t) { if (this.has(t)) this.remove(this.chosen.find((c) => c.toLowerCase() === t.toLowerCase())); else this.add(t); }
  changed() { this.renderChips(); if (this.isOpen()) this.renderList(); this.opts.onChange?.([...this.chosen]); }
  commitText() { if (norm(this.input.value)) { this.add(this.input.value); this.input.value = ''; } }

  renderChips() {
    this.chips.innerHTML = this.chosen.map((t) => `<span class="tp-chip">${esc(t)}<button type="button" data-remove="${esc(t)}" aria-label="Remove ${esc(t)}" title="Remove">×</button></span>`).join('');
    this.input.placeholder = this.chosen.length ? '' : this.opts.placeholder;
  }

  isOpen() { return !this.list.hidden; }
  open() {
    this.renderList();
    if (this.list.hidden) {
      this.list.hidden = false; this.input.setAttribute('aria-expanded', 'true');
      addEventListener('scroll', this.reposition, true); addEventListener('resize', this.reposition);
    }
    this.place();
  }
  close() {
    if (this.list.hidden) return;
    this.list.hidden = true; this.input.setAttribute('aria-expanded', 'false'); this.input.removeAttribute('aria-activedescendant');
    removeEventListener('scroll', this.reposition, true); removeEventListener('resize', this.reposition);
  }
  /** Fixed position under (or above) the box, so dialogs that scroll don't clip it. */
  place() {
    if (this.list.hidden) return;
    const r = this.box.getBoundingClientRect();
    const below = innerHeight - r.bottom; const up = below < 220 && r.top > below;
    Object.assign(this.list.style, { left: `${r.left}px`, width: `${r.width}px`, top: up ? '' : `${r.bottom + 4}px`, bottom: up ? `${innerHeight - r.top + 4}px` : '' });
    this.list.style.maxHeight = `${Math.max(120, Math.min(280, (up ? r.top : below) - 16))}px`;
  }

  renderList() {
    const q = norm(this.input.value); const ql = q.toLowerCase();
    const all = this.opts.source();
    const matches = all.filter(([t]) => !ql || t.toLowerCase().includes(ql)).slice(0, 60);
    this.items = [];
    if (q && this.opts.allowNew && !all.some(([t]) => t.toLowerCase() === ql) && !this.has(q)) this.items.push({ create: q });
    for (const [t, count] of matches) this.items.push({ tag: t, count });
    if (this.active >= this.items.length) this.active = this.items.length - 1;
    const mark = (t) => {
      if (!ql) return esc(t);
      const i = t.toLowerCase().indexOf(ql);
      return i < 0 ? esc(t) : `${esc(t.slice(0, i))}<mark>${esc(t.slice(i, i + q.length))}</mark>${esc(t.slice(i + q.length))}`;
    };
    this.list.innerHTML = this.items.length
      ? this.items.map((it, i) => it.create
        ? `<div class="tp-opt create ${i === this.active ? 'active' : ''}" role="option" aria-selected="false" id="${this.uid}-o${i}" data-i="${i}"><span class="tp-check">+</span><span class="tp-name">Create "${esc(it.create)}"</span></div>`
        : `<div class="tp-opt ${i === this.active ? 'active' : ''} ${this.has(it.tag) ? 'on' : ''}" role="option" aria-selected="${this.has(it.tag)}" id="${this.uid}-o${i}" data-i="${i}"><span class="tp-check">${this.has(it.tag) ? '✓' : ''}</span><span class="tp-name">${mark(it.tag)}</span><span class="tp-count">${it.count}</span></div>`).join('')
      : `<div class="tp-empty">${esc(q ? (this.has(q) ? `"${q}" is already added` : 'No matching tags') : this.opts.emptyText)}</div>`;
    if (this.active >= 0) { this.input.setAttribute('aria-activedescendant', `${this.uid}-o${this.active}`); this.list.querySelector('.active')?.scrollIntoView({ block: 'nearest' }); }
    else this.input.removeAttribute('aria-activedescendant');
  }
  pick(i) {
    const it = this.items[i]; if (!it) return;
    this.active = i;
    if (it.create) { this.add(it.create); this.input.value = ''; this.active = -1; }
    else { this.toggle(it.tag); if (norm(this.input.value)) { this.input.value = ''; this.active = -1; } }
    this.renderList(); this.input.focus();
  }
  key(e) {
    const text = norm(this.input.value);
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault(); if (!this.isOpen()) this.open();
      const n = this.items.length; if (!n) return;
      this.active = e.key === 'ArrowDown' ? (this.active + 1) % n : (this.active <= 0 ? n - 1 : this.active - 1);
      this.renderList();
    } else if (e.key === 'Enter') {
      if (this.isOpen() && this.active >= 0 && this.items[this.active]) { e.preventDefault(); this.pick(this.active); }
      else if (text) { e.preventDefault(); this.commitText(); this.renderList(); }
    } else if (e.key === ',' || (e.key === 'Tab' && text)) {
      if (text) { if (e.key === ',') e.preventDefault(); this.commitText(); this.renderList(); } else if (e.key === ',') e.preventDefault();
    } else if (e.key === 'Backspace' && !this.input.value && this.chosen.length) {
      this.remove(this.chosen[this.chosen.length - 1]);
    } else if (e.key === 'Escape' && this.isOpen()) {
      e.preventDefault(); e.stopPropagation(); this.close();
    }
  }
}
