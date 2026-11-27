// Runs inside the webview. It never talks to the network: the extension host
// loads specifications, builds and sends requests, and posts results back.
'use strict';

const vscode = acquireVsCodeApi();
const $ = id => document.getElementById(id);

const els = {
  specUrl: $('spec-url'),
  recent: $('recent-specs'),
  specStatus: $('spec-status'),
  specPasteBox: $('spec-paste-box'),
  specText: $('spec-text'),
  empty: $('empty'),
  workspace: $('workspace'),
  opFilter: $('op-filter'),
  opList: $('op-list'),
  noOp: $('no-op'),
  opView: $('op-view'),
  opMethod: $('op-method'),
  opPath: $('op-path'),
  opSummary: $('op-summary'),
  opDesc: $('op-desc'),
  baseUrl: $('base-url'),
  serverList: $('server-list'),
  targetUrl: $('target-url'),
  send: $('send'),
  cancel: $('cancel'),
  expandAll: $('expand-all'),
  importBox: $('import-box'),
  importText: $('import-text'),
  importError: $('import-error'),
  form: $('form'),
  opForm: $('op-form'),
  authType: $('auth-type'),
  authHint: $('auth-hint'),
  authBadge: $('auth-badge'),
  headers: $('headers'),
  previewSec: $('preview-sec'),
  preview: $('preview'),
  validation: $('validation'),
  response: $('response'),
  respStatus: $('resp-status'),
  respMeta: $('resp-meta'),
  respDesc: $('resp-desc'),
  respReadable: $('resp-readable'),
  respRaw: $('resp-raw'),
  respHeaders: $('resp-headers'),
  respSent: $('resp-sent'),
  respError: $('resp-error'),
  toast: $('toast')
};

let model = null;
let currentOp = null;
let currentForm = null;
/** Form values per operation id, kept while switching between operations. */
const savedForms = new Map();
const baseUrlOverrides = new Map();
const fileFields = new Map();
let requestSeq = 0;
let activeRequest = 0;
let lastPreview = null;
let lastResponseRaw = '';
let uidCounter = 0;

// ---------------------------------------------------------------------------
// Small helpers

function uid(prefix) {
  return (prefix || 'f') + ++uidCounter;
}

/** Creates an element. `attrs` keys starting with "on" become listeners; children may be strings. */
function h(tag, attrs, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs || {})) {
    if (value === undefined || value === null || value === false) continue;
    if (key === 'class') el.className = value;
    else if (key.startsWith('on')) el.addEventListener(key.slice(2), value);
    else if (key === 'text') el.textContent = value;
    else if (key in el && typeof value !== 'string') el[key] = value;
    else el.setAttribute(key, value === true ? '' : value);
  }
  for (const child of children.flat()) {
    if (child === undefined || child === null || child === false) continue;
    el.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return el;
}

const TRASH_SVG = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M2.5 4h11M6 4V2.5h4V4M4 4l.7 9.5h6.6L12 4M6.8 6.5v5M9.2 6.5v5"/></svg>';

function trashButton(onClick, label) {
  const btn = h('button', { class: 'icon-btn trash', title: label || 'Remove', 'aria-label': label || 'Remove', type: 'button' });
  btn.innerHTML = TRASH_SVG;
  btn.addEventListener('click', ev => {
    ev.preventDefault();
    ev.stopPropagation();
    onClick();
  });
  return btn;
}

function addButton(onClick, label) {
  return h('button', {
    class: 'icon-btn add',
    title: label,
    'aria-label': label,
    type: 'button',
    onclick: ev => {
      ev.preventDefault();
      ev.stopPropagation();
      onClick();
    }
  }, '+');
}

let toastTimer;
function toast(message, level) {
  els.toast.textContent = message;
  els.toast.className = 'toast' + (level === 'error' ? ' error' : '');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => els.toast.classList.add('hidden'), level === 'error' ? 6000 : 2500);
}

function isEmptyValue(v) {
  return v === undefined;
}

// ---------------------------------------------------------------------------
// Schemas

function resolve(schema) {
  let current = schema || { type: 'any' };
  const seen = new Set();
  while (current.ref) {
    if (seen.has(current.ref)) return { type: 'any', name: schema.name };
    seen.add(current.ref);
    const target = model && model.defs[current.ref];
    if (!target) return { type: 'any', name: schema.name, description: schema.description };
    const local = {};
    for (const [k, v] of Object.entries(current)) if (v !== undefined && k !== 'ref') local[k] = v;
    const merged = Object.assign({}, target, local, { type: target.type });
    if (target.ref) merged.ref = target.ref; else delete merged.ref;
    current = merged;
  }
  return current;
}

function labelTexts(s, fallback) {
  const desc = String(s.description || s.title || '').trim();
  const name = s.name || '';
  if (desc) return { main: desc, sub: name && name !== desc ? name : '' };
  return { main: name || fallback || 'Value', sub: '' };
}

function labelEl(s, forId, fallback) {
  const { main, sub } = labelTexts(s, fallback);
  const mainEl = h('span', { class: 'lbl-main' + (main.length > 220 ? ' clamp' : ''), title: main.length > 220 ? main : undefined }, main);
  if (s.required) mainEl.append(h('span', { class: 'req-star', title: 'Required', 'aria-label': 'required' }, '*'));
  if (s.deprecated) mainEl.append(h('span', { class: 'tag-dep' }, 'deprecated'));
  return h(forId ? 'label' : 'span', { class: 'lbl', for: forId }, mainEl, sub ? h('span', { class: 'lbl-name' }, sub) : null);
}

function typeHint(s) {
  const parts = [];
  if (s.format && !['int32', 'int64', 'double', 'float'].includes(s.format)) parts.push(s.format);
  if (s.minimum !== undefined || s.maximum !== undefined) parts.push((s.minimum ?? '…') + ' – ' + (s.maximum ?? '…'));
  if (s.minLength !== undefined || s.maxLength !== undefined) parts.push('length ' + (s.minLength ?? 0) + '–' + (s.maxLength ?? '…'));
  if (s.pattern) parts.push('pattern ' + s.pattern);
  return parts.join(' · ');
}

// ---------------------------------------------------------------------------
// Form controls. Every maker returns { el, get(), validate(active) }:
//   get()            the value, or undefined when nothing was entered
//   validate(active) marks empty required fields; returns how many are empty

function makeField(schema, value, ctx, opts) {
  opts = opts || {};
  if (schema.ref && (ctx.ancestors.has(schema.ref) || ctx.depth > 14) && value === undefined) {
    return makeLazy(schema, ctx, opts);
  }
  const s = resolve(schema);
  const childCtx = { ancestors: schema.ref ? new Set([...ctx.ancestors, schema.ref]) : ctx.ancestors, depth: ctx.depth + 1 };
  switch (s.type) {
    case 'object': return makeObject(s, value, childCtx, opts);
    case 'array': return makeArray(s, value, childCtx, opts);
    case 'map': return makeMap(s, value, childCtx, opts);
    case 'choice': return makeChoice(s, value, childCtx, opts);
    case 'file': return makeFile(s, value, opts);
    default: return makePrimitive(s, value, opts);
  }
}

/** A recursive schema is only expanded on request, so self-referencing types stay finite. */
function makeLazy(schema, ctx, opts) {
  const s = resolve(schema);
  const holder = h('div');
  let real = null;
  const showButton = () => {
    real = null;
    const { main, sub } = labelTexts(s, opts.title);
    holder.replaceChildren(h('div', { class: 'lazy' },
      addButton(expand, 'Add ' + (sub || main)),
      h('span', {}, main + (sub ? ' (' + sub + ')' : '') + ' — not included')));
  };
  const expand = () => {
    real = makeField(schema, undefined, { ancestors: new Set(), depth: 0 }, Object.assign({}, opts, { onRemove: showButton, open: true }));
    holder.replaceChildren(real.el);
  };
  showButton();
  return { el: holder, get: () => (real ? real.get() : undefined), validate: active => (real ? real.validate(active) : 0) };
}

function sectionShell(s, opts, badges, actions) {
  const details = h('details', { class: 'section' });
  details.open = opts.open !== undefined ? opts.open : true;
  const label = opts.title !== undefined && !s.description && !s.title
    ? h('span', { class: 'sec-label' }, h('span', { class: 'lbl-main', 'data-idx': '' }, opts.title), s.name && s.name !== opts.title ? h('span', { class: 'lbl-name' }, s.name) : null)
    : (() => {
        const lbl = labelEl(s, undefined, opts.title);
        lbl.className = 'sec-label';
        if (opts.title && opts.title !== labelTexts(s).main) lbl.prepend(h('span', { class: 'lbl-name', 'data-idx': '' }, opts.title));
        return lbl;
      })();
  const actionBox = h('span', { class: 'summary-actions' }, badges, actions);
  if (opts.onRemove) actionBox.append(trashButton(opts.onRemove, 'Remove'));
  const body = h('div', { class: 'sec-body' });
  details.append(h('summary', {}, label, actionBox), body);
  return { details, body };
}

function makeObject(s, value, ctx, opts) {
  const props = (s.properties || []).filter(p => !(p.readOnly || resolve(p).readOnly));
  const record = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  const requiredCount = props.filter(p => p.required).length;
  const badges = [h('span', { class: 'badge' }, props.length + (props.length === 1 ? ' field' : ' fields'))];
  if (requiredCount) badges.push(h('span', { class: 'badge req' }, requiredCount + ' required'));
  const { details, body } = opts.inline ? { details: null, body: opts.inline } : sectionShell(s, opts, badges);
  const children = props.map(p => ({ name: p.name, ctrl: makeField(p, record[p.name], ctx) }));
  children.forEach(c => body.append(c.ctrl.el));
  // Keys the schema does not describe (from an import) are kept as they are.
  const known = new Set(props.map(p => p.name));
  const extras = Object.keys(record).filter(k => !known.has(k));
  const extraCtrls = extras.map(k => ({ name: k, ctrl: makeField({ type: guessType(record[k]), name: k }, record[k], ctx) }));
  extraCtrls.forEach(c => body.append(c.ctrl.el));
  if (!props.length && !extras.length) body.append(h('div', { class: 'empty-list' }, 'No fields.'));
  const all = children.concat(extraCtrls);
  return {
    el: details || body,
    get() {
      const out = {};
      let any = false;
      for (const c of all) {
        const v = c.ctrl.get();
        if (!isEmptyValue(v)) {
          out[c.name] = v;
          any = true;
        }
      }
      return any ? out : undefined;
    },
    validate(active) {
      const selfActive = active && (s.required || opts.forceActive || all.some(c => !isEmptyValue(c.ctrl.get())));
      return all.reduce((n, c) => n + c.ctrl.validate(selfActive), 0);
    }
  };
}

function guessType(v) {
  if (Array.isArray(v)) return 'array';
  if (v && typeof v === 'object') return 'object';
  if (typeof v === 'number') return Number.isInteger(v) ? 'integer' : 'number';
  if (typeof v === 'boolean') return 'boolean';
  return 'string';
}

function isComplex(schema) {
  const t = resolve(schema).type;
  return t === 'object' || t === 'array' || t === 'map' || t === 'choice';
}

function makeArray(s, value, ctx, opts) {
  const itemSchema = Object.assign({}, s.items || { type: 'any' });
  delete itemSchema.required;
  const countBadge = h('span', { class: 'badge' });
  const items = [];
  const list = h('div', { class: 'items' });
  const emptyMsg = h('div', { class: 'empty-list' }, 'No items. Press + to add one.');
  const { main } = labelTexts(s);
  const add = addButton(() => addItem(undefined, true), 'Add an item to ' + main);
  const { details, body } = sectionShell(s, opts, [countBadge], [add]);
  body.append(list, emptyMsg);

  function refresh() {
    countBadge.textContent = items.length + (items.length === 1 ? ' item' : ' items');
    emptyMsg.classList.toggle('hidden', items.length > 0);
    items.forEach((item, i) => item.setIndex(i));
  }

  function addItem(v, focus) {
    const entry = {};
    const remove = () => {
      const i = items.indexOf(entry);
      if (i >= 0) items.splice(i, 1);
      entry.el.remove();
      refresh();
      schedulePreview();
    };
    if (isComplex(itemSchema)) {
      entry.ctrl = makeField(itemSchema, v, ctx, { title: '#' + (items.length + 1), onRemove: remove, open: true });
      entry.el = entry.ctrl.el;
      entry.setIndex = i => {
        const title = entry.el.querySelector('summary [data-idx]');
        if (title && /^#\d+$/.test(title.textContent)) title.textContent = '#' + (i + 1);
      };
    } else {
      entry.ctrl = makeField(itemSchema, v, ctx, { bare: true });
      const index = h('span', { class: 'item-index' });
      entry.el = h('div', { class: 'item-row' }, index, h('div', { class: 'item-body' }, entry.ctrl.el), trashButton(remove, 'Remove item'));
      entry.setIndex = i => { index.textContent = '#' + (i + 1); };
    }
    items.push(entry);
    list.append(entry.el);
    refresh();
    if (focus) {
      details.open = true;
      const input = entry.el.querySelector('input, select, textarea');
      if (input) input.focus();
      schedulePreview();
    }
  }

  if (Array.isArray(value)) value.forEach(v => addItem(v));
  else if (value !== undefined) addItem(value);
  else if (s.required || s.minItems) {
    for (let i = 0; i < Math.max(1, s.minItems || 0); i++) addItem(undefined);
  }
  refresh();

  return {
    el: details,
    get() {
      const out = items.map(i => i.ctrl.get()).filter(v => !isEmptyValue(v));
      return out.length ? out : undefined;
    },
    validate(active) {
      return items.reduce((n, i) => n + i.ctrl.validate(active), 0);
    }
  };
}

function makeMap(s, value, ctx, opts) {
  const valueSchema = Object.assign({}, s.items || { type: 'string' });
  const entries = [];
  const list = h('div', { class: 'items' });
  const countBadge = h('span', { class: 'badge' });
  const emptyMsg = h('div', { class: 'empty-list' }, 'No entries. Press + to add a key and value.');
  const add = addButton(() => addEntry('', undefined, true), 'Add an entry');
  const { details, body } = sectionShell(s, opts, [countBadge], [add]);
  body.append(list, emptyMsg);

  function refresh() {
    countBadge.textContent = entries.length + (entries.length === 1 ? ' entry' : ' entries');
    emptyMsg.classList.toggle('hidden', entries.length > 0);
  }

  function addEntry(key, v, focus) {
    const entry = {};
    const keyInput = h('input', { type: 'text', class: 'map-key', placeholder: 'key', value: key, spellcheck: 'false', 'aria-label': 'Key' });
    const remove = () => {
      entries.splice(entries.indexOf(entry), 1);
      entry.el.remove();
      refresh();
      schedulePreview();
    };
    entry.key = () => keyInput.value.trim();
    if (isComplex(valueSchema)) {
      entry.ctrl = makeField(valueSchema, v, ctx, { title: 'Value', open: true });
      entry.el = h('div', { class: 'item-row' }, h('div', { class: 'item-body' }, keyInput, entry.ctrl.el), trashButton(remove, 'Remove entry'));
    } else {
      entry.ctrl = makeField(valueSchema, v, ctx, { bare: true });
      entry.el = h('div', { class: 'kv-row' }, keyInput, h('div', { class: 'item-body' }, entry.ctrl.el), trashButton(remove, 'Remove entry'));
    }
    entries.push(entry);
    list.append(entry.el);
    refresh();
    if (focus) {
      details.open = true;
      keyInput.focus();
    }
  }

  if (value && typeof value === 'object') Object.entries(value).forEach(([k, v]) => addEntry(k, v));
  refresh();

  return {
    el: details,
    get() {
      const out = {};
      let any = false;
      for (const e of entries) {
        const v = e.ctrl.get();
        if (e.key() && !isEmptyValue(v)) {
          out[e.key()] = v;
          any = true;
        }
      }
      return any ? out : undefined;
    },
    validate(active) {
      return entries.reduce((n, e) => n + e.ctrl.validate(active), 0);
    }
  };
}

function variantLabel(v, i) {
  const r = resolve(v);
  return v.title || r.title || v.ref || r.description || 'Option ' + (i + 1);
}

function bestVariant(variants, value) {
  if (value === undefined) return 0;
  let best = 0;
  let bestScore = -1;
  variants.forEach((v, i) => {
    const r = resolve(v);
    let score = 0;
    if (value && typeof value === 'object' && !Array.isArray(value) && r.type === 'object') {
      const names = new Set((r.properties || []).map(p => p.name));
      score = Object.keys(value).filter(k => names.has(k)).length;
    } else if (guessType(value) === r.type || (r.type === 'number' && typeof value === 'number')) {
      score = 1;
    }
    if (score > bestScore) {
      best = i;
      bestScore = score;
    }
  });
  return best;
}

function makeChoice(s, value, ctx, opts) {
  const variants = s.variants || [];
  const id = uid();
  const select = h('select', { id }, variants.map((v, i) => h('option', { value: String(i) }, variantLabel(v, i))));
  const holder = h('div');
  let ctrl = null;
  const render = v => {
    const variant = variants[Number(select.value)] || { type: 'any' };
    const r = resolve(variant);
    holder.replaceChildren();
    if (r.type === 'object') {
      // The chosen variant's fields sit directly under the selector.
      if (r.description) holder.append(h('div', { class: 'op-desc' }, r.description));
      ctrl = makeObject(r, v, ctx, { inline: holder, forceActive: s.required });
    } else {
      ctrl = makeField(Object.assign({}, variant, { name: undefined, required: s.required }), v, ctx, { title: variantLabel(variant, Number(select.value)), open: true });
      holder.append(ctrl.el);
    }
  };
  select.value = String(bestVariant(variants, value));
  select.addEventListener('change', () => {
    render(undefined);
    schedulePreview();
  });
  const { details, body } = sectionShell(s, opts, [h('span', { class: 'badge' }, 'one of ' + variants.length)]);
  body.append(h('div', { class: 'field' }, h('label', { class: 'lbl', for: id }, h('span', { class: 'lbl-main' }, 'Variant')), h('div', { class: 'ctl' }, select)), holder);
  render(value);
  return { el: details, get: () => ctrl.get(), validate: active => ctrl.validate(active) };
}

function makeFile(s, value, opts) {
  const id = uid('file');
  let picked = value && typeof value === 'object' && value.$file ? value : null;
  const name = h('span', { class: 'file-name' });
  const clear = h('button', { class: 'secondary mini-btn', type: 'button', onclick: () => set(null) }, 'Clear');
  const set = file => {
    picked = file;
    name.textContent = file ? file.name || file.$file : 'No file chosen';
    clear.classList.toggle('hidden', !file);
    schedulePreview();
  };
  fileFields.set(id, (path, fileName) => set({ $file: path, name: fileName }));
  const choose = h('button', { class: 'secondary mini-btn', type: 'button', onclick: () => vscode.postMessage({ type: 'pickFile', fieldId: id }) }, 'Choose file…');
  const ctl = h('div', { class: 'file-row' }, choose, name, clear);
  set(picked);
  const el = opts.bare ? ctl : h('div', { class: 'field' }, labelEl(s), h('div', { class: 'ctl' }, ctl));
  return {
    el,
    get: () => picked || undefined,
    validate(active) {
      const bad = active && s.required && !picked;
      choose.classList.toggle('invalid', !!bad);
      return bad ? 1 : 0;
    }
  };
}

function enumText(s, value) {
  const d = s.enumDescriptions && s.enumDescriptions[String(value)];
  return d || '';
}

function makePrimitive(s, value, opts) {
  const id = uid();
  let input;
  let getter;
  const extra = [];
  const placeholderValue = s.example !== undefined ? s.example : s.default;
  const placeholder = placeholderValue !== undefined && typeof placeholderValue !== 'object'
    ? (s.default !== undefined && s.example === undefined ? 'default: ' : 'e.g. ') + placeholderValue
    : '';

  if (s.enum && s.enum.length) {
    const desc = h('span', { class: 'enum-desc' });
    input = h('select', { id },
      h('option', { value: '' }, s.default !== undefined ? '— not set (default: ' + s.default + ') —' : '— not set —'),
      s.enum.map(v => {
        const d = enumText(s, v);
        return h('option', { value: String(v), title: d || undefined }, String(v) + (d ? ' — ' + d : ''));
      }));
    const update = () => {
      desc.textContent = input.value === '' ? '' : enumText(s, input.value);
    };
    input.addEventListener('change', update);
    if (value !== undefined && value !== null) {
      if (!s.enum.map(String).includes(String(value))) input.append(h('option', { value: String(value) }, String(value) + ' (not in the list)'));
      input.value = String(value);
    }
    update();
    getter = () => {
      if (input.value === '') return undefined;
      const match = s.enum.find(v => String(v) === input.value);
      return match !== undefined ? match : input.value;
    };
    const row = h('div', { class: 'enum-row' }, input, desc);
    extra.push(row);
  } else if (s.type === 'boolean') {
    input = h('select', { id }, h('option', { value: '' }, s.default !== undefined ? '— not set (default: ' + s.default + ') —' : '— not set —'), h('option', { value: 'true' }, 'true'), h('option', { value: 'false' }, 'false'));
    if (value !== undefined && value !== null) input.value = String(value);
    getter = () => (input.value === '' ? undefined : input.value === 'true');
  } else if (s.type === 'integer' || s.type === 'number') {
    input = h('input', { id, type: 'number', step: s.type === 'integer' ? '1' : 'any', placeholder });
    if (s.minimum !== undefined) input.min = String(s.minimum);
    if (s.maximum !== undefined) input.max = String(s.maximum);
    if (value !== undefined && value !== null) input.value = String(value);
    getter = () => {
      if (input.value.trim() === '') return undefined;
      const n = Number(input.value);
      return isNaN(n) ? input.value : n;
    };
  } else if (s.type === 'any') {
    input = h('textarea', { id, class: 'short', spellcheck: 'false', placeholder: placeholder || 'Text, or JSON for structured values' });
    if (value !== undefined && value !== null) input.value = typeof value === 'object' ? JSON.stringify(value, null, 2) : String(value);
    getter = () => {
      const text = input.value;
      if (text.trim() === '') return undefined;
      try {
        return JSON.parse(text);
      } catch {
        return text;
      }
    };
  } else {
    const long = (s.maxLength && s.maxLength > 300) || ['textarea', 'xml', 'html', 'markdown'].includes(s.format);
    const type = s.format === 'date' ? 'date' : s.format === 'password' ? 'password' : 'text';
    input = long
      ? h('textarea', { id, class: 'short', spellcheck: 'false', placeholder })
      : h('input', { id, type, spellcheck: 'false', autocomplete: 'off', placeholder: placeholder || (s.format === 'date-time' ? 'e.g. 2026-01-31T12:00:00Z' : '') });
    if (s.maxLength !== undefined && !long) input.maxLength = s.maxLength;
    if (value !== undefined && value !== null) input.value = typeof value === 'object' ? JSON.stringify(value) : String(value);
    getter = () => (input.value === '' ? undefined : input.value);
    if (s.format === 'date-time' || s.format === 'date') {
      const now = h('button', {
        class: 'secondary mini-btn',
        type: 'button',
        title: s.format === 'date' ? 'Today' : 'Current time (UTC)',
        onclick: () => {
          const iso = new Date().toISOString();
          input.value = s.format === 'date' ? iso.slice(0, 10) : iso.replace(/\.\d{3}Z$/, 'Z');
          schedulePreview();
        }
      }, s.format === 'date' ? 'Today' : 'Now');
      extra.push(h('div', { class: 'inline' }, input, now));
    }
  }

  const controls = extra.length ? extra : [input];
  const hint = typeHint(s);
  let el;
  if (opts.bare) {
    el = h('div', { class: 'ctl' }, controls);
  } else {
    el = h('div', { class: 'field' }, labelEl(s, id), h('div', { class: 'ctl' }, controls, hint ? h('span', { class: 'hint' }, hint) : null));
  }
  input.addEventListener('input', () => input.classList.remove('invalid'));
  input.addEventListener('change', () => input.classList.remove('invalid'));
  return {
    el,
    get: getter,
    validate(active) {
      const bad = active && s.required && getter() === undefined;
      input.classList.toggle('invalid', !!bad);
      return bad ? 1 : 0;
    }
  };
}

// ---------------------------------------------------------------------------
// Operation form

const LOCATION_TITLES = {
  path: 'Path parameters',
  query: 'Query parameters',
  header: 'Header parameters',
  cookie: 'Cookie parameters'
};

function topSection(title, badge, extraHead) {
  const details = h('details', { class: 'section top' });
  details.open = true;
  const body = h('div', { class: 'sec-body' });
  details.append(h('summary', {}, h('span', { class: 'sec-title' }, title), h('span', { class: 'summary-actions' }, badge ? h('span', { class: 'badge' }, badge) : null, extraHead)), body);
  return { details, body };
}

function buildOperationForm(op, saved) {
  fileFields.clear();
  els.opForm.replaceChildren();
  const values = saved && saved.values ? saved.values : {};
  const ctx = { ancestors: new Set(), depth: 0 };
  const buckets = {};

  for (const loc of ['path', 'query', 'header', 'cookie']) {
    const params = op.parameters.filter(p => p.in === loc);
    if (!params.length) continue;
    const { details, body } = topSection(LOCATION_TITLES[loc], params.length + (params.length === 1 ? ' parameter' : ' parameters'));
    const bucket = (values[loc] || {});
    const ctrls = params.map(p => ({ name: p.schema.name, ctrl: makeField(p.schema, bucket[p.schema.name], ctx) }));
    ctrls.forEach(c => body.append(c.ctrl.el));
    buckets[loc] = ctrls;
    els.opForm.append(details);
  }

  let soapHeaderCtrl = null;
  if (op.soap && op.soap.headers && op.soap.headers.length) {
    const { details, body } = topSection('SOAP headers', op.soap.headers.length + ' declared');
    soapHeaderCtrl = makeObject({ type: 'object', properties: op.soap.headers }, values.soapHeaders, ctx, { inline: body });
    els.opForm.append(details);
  }

  let bodyCtrl = null;
  let contentTypeSelect = null;
  let wrapperName = null;
  if (op.body) {
    const types = [op.body.contentType].concat(op.body.alternatives || []);
    let head = null;
    if (!op.soap && types.length > 1) {
      contentTypeSelect = h('select', { 'aria-label': 'Content type', onclick: ev => ev.stopPropagation() }, types.map(t => h('option', { value: t }, t)));
      if (saved && saved.contentType && types.includes(saved.contentType)) contentTypeSelect.value = saved.contentType;
      contentTypeSelect.addEventListener('change', schedulePreview);
      head = contentTypeSelect;
    }
    const bodySchema = op.body.schema;
    const resolved = resolve(bodySchema);
    let title = op.soap ? 'SOAP body' : 'Request body';
    // A SOAP body that holds one wrapper element is shown without the extra level.
    if (op.soap && resolved.type === 'object' && (resolved.properties || []).length === 1 && resolve(resolved.properties[0]).type === 'object') {
      const wrapper = resolved.properties[0];
      wrapperName = wrapper.name;
      title += ' — ' + wrapper.name;
      const { details, body } = topSection(title, head ? null : (op.soap ? 'SOAP ' + op.soap.version : op.body.contentType), head);
      const wrapped = values.body && typeof values.body === 'object' ? values.body[wrapper.name] : undefined;
      const r = resolve(wrapper);
      if (r.description) body.append(h('div', { class: 'op-desc' }, r.description));
      // The wrapper's fields go straight into the top section.
      bodyCtrl = makeObject(r, wrapped, { ancestors: wrapper.ref ? new Set([wrapper.ref]) : new Set(), depth: 1 }, { inline: body, forceActive: true });
      els.opForm.append(details);
    } else {
      const { details, body } = topSection(title, head ? null : (op.soap ? 'SOAP ' + op.soap.version : op.body.contentType), head);
      if (resolved.description && resolved.type === 'object') body.append(h('div', { class: 'op-desc' }, resolved.description));
      if (resolved.type === 'object') {
        bodyCtrl = makeObject(resolved, values.body, { ancestors: bodySchema.ref ? new Set([bodySchema.ref]) : new Set(), depth: 1 }, { inline: body, forceActive: op.body.required });
      } else {
        bodyCtrl = makeField(Object.assign({}, bodySchema, { required: op.body.required }), values.body, ctx, { open: true });
        body.append(bodyCtrl.el);
      }
      els.opForm.append(details);
    }
  }

  if (!els.opForm.children.length) {
    els.opForm.append(h('div', { class: 'empty-list' }, 'This operation takes no parameters.'));
  }

  applyExpandState(els.opForm);

  return {
    contentType: () => (contentTypeSelect ? contentTypeSelect.value : undefined),
    getValues() {
      const out = {};
      for (const [loc, ctrls] of Object.entries(buckets)) {
        const bucket = {};
        let any = false;
        for (const c of ctrls) {
          const v = c.ctrl.get();
          if (!isEmptyValue(v)) {
            bucket[c.name] = v;
            any = true;
          }
        }
        if (any) out[loc] = bucket;
      }
      if (soapHeaderCtrl) {
        const v = soapHeaderCtrl.get();
        if (v !== undefined) out.soapHeaders = v;
      }
      if (bodyCtrl) {
        const v = bodyCtrl.get();
        if (wrapperName) out.body = { [wrapperName]: v === undefined ? {} : v };
        else if (v !== undefined) out.body = v;
        else if (op.soap) out.body = {};
      }
      return out;
    },
    validate() {
      let n = 0;
      for (const ctrls of Object.values(buckets)) n += ctrls.reduce((sum, c) => sum + c.ctrl.validate(true), 0);
      if (soapHeaderCtrl) n += soapHeaderCtrl.validate(true);
      if (bodyCtrl) n += bodyCtrl.validate(true);
      return n;
    }
  };
}

// ---------------------------------------------------------------------------
// Expand / collapse

function applyExpandState(root) {
  const open = els.expandAll.checked;
  if (open) return; // sections are created open
  root.querySelectorAll('details').forEach(d => { d.open = false; });
}

els.expandAll.addEventListener('change', () => {
  const open = els.expandAll.checked;
  document.querySelectorAll('#form details, #response details').forEach(d => { d.open = open; });
});

// ---------------------------------------------------------------------------
// Authorization and extra headers

const AUTH_INPUTS = ['bearer-token', 'bearer-prefix', 'auth-user', 'auth-pass', 'apikey-name', 'apikey-in', 'apikey-value', 'saml-assertion', 'saml-placement', 'saml-scheme', 'saml-header', 'saml-encoding', 'saml-must'];

function getAuth() {
  return {
    type: els.authType.value,
    token: $('bearer-token').value,
    tokenPrefix: $('bearer-prefix').value,
    username: $('auth-user').value,
    password: $('auth-pass').value,
    apiKeyName: $('apikey-name').value.trim(),
    apiKeyIn: $('apikey-in').value,
    apiKeyValue: $('apikey-value').value,
    saml: {
      assertion: $('saml-assertion').value,
      placement: $('saml-placement').value,
      scheme: $('saml-scheme').value,
      headerName: $('saml-header').value,
      encoding: $('saml-encoding').value,
      mustUnderstand: $('saml-must').checked
    }
  };
}

function updateAuthPanes() {
  const type = els.authType.value;
  document.querySelectorAll('.auth-pane').forEach(p => p.classList.toggle('hidden', !p.dataset.auth.split(' ').includes(type)));
  const placement = $('saml-placement').value;
  document.querySelectorAll('.saml-opt').forEach(o => o.classList.toggle('hidden', !o.dataset.saml.split(' ').includes(placement)));
  const isSoap = currentOp && currentOp.soap;
  const hints = {
    wsseUsername: isSoap ? '' : 'Only applies to SOAP operations.',
    saml: placement === 'wsse' && !isSoap ? 'A WS-Security header only exists in SOAP; for this operation the assertion goes to the Authorization header.' : ''
  };
  els.authHint.textContent = hints[type] || '';
  els.authBadge.textContent = type === 'none' ? 'no auth' : els.authType.selectedOptions[0].textContent;
}

els.authType.addEventListener('change', () => {
  updateAuthPanes();
  schedulePreview();
});
$('saml-placement').addEventListener('change', updateAuthPanes);
AUTH_INPUTS.forEach(id => $(id).addEventListener('input', schedulePreview));
$('saml-file').addEventListener('click', () => vscode.postMessage({ type: 'pickFile', purpose: 'saml', fieldId: 'saml' }));

function addHeaderRow(name, value, enabled) {
  const check = h('input', { type: 'checkbox', checked: enabled !== false, title: 'Send this header', 'aria-label': 'Send this header' });
  const nameInput = h('input', { type: 'text', class: 'kv-name', placeholder: 'Header-Name', value: name || '', spellcheck: 'false' });
  const valueInput = h('input', { type: 'text', placeholder: 'value', value: value || '', spellcheck: 'false', autocomplete: 'off' });
  const row = h('div', { class: 'kv-row' }, check, nameInput, valueInput, trashButton(() => {
    row.remove();
    schedulePreview();
  }, 'Remove header'));
  row.getHeader = () => (check.checked && nameInput.value.trim() ? [nameInput.value.trim(), valueInput.value] : null);
  [check, nameInput, valueInput].forEach(i => i.addEventListener('input', schedulePreview));
  els.headers.append(row);
  return nameInput;
}

$('add-header').addEventListener('click', ev => {
  ev.preventDefault();
  addHeaderRow('', '', true).focus();
});

function getHeaders() {
  return [...els.headers.children].map(r => r.getHeader && r.getHeader()).filter(Boolean);
}

/** Headers used to download a protected specification. */
function specHeaders() {
  const out = getHeaders();
  const auth = getAuth();
  if (auth.type === 'bearer' && auth.token.trim()) out.push(['Authorization', ((auth.tokenPrefix || '').trim() + ' ' + auth.token.trim()).trim()]);
  if (auth.type === 'basic' && (auth.username || auth.password)) {
    const bytes = new TextEncoder().encode(auth.username + ':' + auth.password);
    out.push(['Authorization', 'Basic ' + btoa(String.fromCharCode(...bytes))]);
  }
  if (auth.type === 'apiKey' && auth.apiKeyIn === 'header' && auth.apiKeyName && auth.apiKeyValue) out.push([auth.apiKeyName, auth.apiKeyValue]);
  return out;
}

function applySecurityDefaults() {
  if (!model || els.authType.value !== 'none' || !model.securitySchemes.length) return;
  const wanted = currentOp && currentOp.security && currentOp.security.length
    ? model.securitySchemes.filter(s => currentOp.security.includes(s.id))
    : model.securitySchemes;
  const scheme = wanted.find(s => ['bearer', 'basic', 'apiKey', 'oauth2', 'openIdConnect'].includes(s.kind));
  if (!scheme) return;
  if (scheme.kind === 'apiKey') {
    els.authType.value = 'apiKey';
    $('apikey-name').value = scheme.paramName || '';
    $('apikey-in').value = scheme.in || 'header';
  } else if (scheme.kind === 'basic') {
    els.authType.value = 'basic';
  } else {
    els.authType.value = 'bearer';
  }
  updateAuthPanes();
}

// ---------------------------------------------------------------------------
// Specification loading and the operation list

function setSpecStatus(kind, content) {
  els.specStatus.className = 'spec-status' + (kind === 'error' ? ' error' : '');
  els.specStatus.replaceChildren(...content);
}

$('spec-load').addEventListener('click', loadFromInput);
els.specUrl.addEventListener('keydown', ev => {
  if (ev.key === 'Enter') loadFromInput();
});
function loadFromInput() {
  const location = els.specUrl.value.trim();
  if (!location) {
    els.specUrl.focus();
    return;
  }
  vscode.postMessage({ type: 'loadSpec', location, headers: specHeaders() });
}
$('spec-file').addEventListener('click', () => vscode.postMessage({ type: 'pickSpecFile' }));
$('spec-paste').addEventListener('click', () => {
  els.specPasteBox.classList.toggle('hidden');
  if (!els.specPasteBox.classList.contains('hidden')) els.specText.focus();
});
$('spec-paste-cancel').addEventListener('click', () => els.specPasteBox.classList.add('hidden'));
$('spec-paste-load').addEventListener('click', () => {
  if (!els.specText.value.trim()) return;
  vscode.postMessage({ type: 'loadSpecText', text: els.specText.value });
});

function opLabel(op) {
  if (op.soap) return { main: op.path, sub: op.description ? op.description.split('\n')[0] : '' };
  return { main: op.path, sub: op.summary || '' };
}

function renderOpList() {
  const filter = els.opFilter.value.trim().toLowerCase();
  const groups = new Map();
  for (const op of model.operations) {
    const label = opLabel(op);
    const hay = (op.method + ' ' + op.path + ' ' + (op.summary || '') + ' ' + op.id + ' ' + op.tag).toLowerCase();
    if (filter && !hay.includes(filter)) continue;
    if (!groups.has(op.tag)) groups.set(op.tag, []);
    groups.get(op.tag).push({ op, label });
  }
  const frag = [];
  for (const [tag, ops] of groups) {
    const group = h('details', { class: 'op-group', open: true }, h('summary', {}, tag + ' (' + ops.length + ')'));
    for (const { op, label } of ops) {
      const method = op.soap ? 'SOAP' : op.method;
      group.append(h('button', {
        class: 'op-item' + (currentOp && currentOp.id === op.id ? ' active' : '') + (op.deprecated ? ' deprecated' : ''),
        title: op.id,
        type: 'button',
        onclick: () => selectOperation(op.id)
      }, h('span', { class: 'method ' + method }, method), h('span', { class: 'op-name' }, label.main, label.sub ? h('span', { class: 'op-sub' }, label.sub) : null)));
    }
    frag.push(group);
  }
  if (!frag.length) frag.push(h('div', { class: 'empty-list' }, filter ? 'No operation matches.' : 'No operations.'));
  els.opList.replaceChildren(...frag);
}

els.opFilter.addEventListener('input', renderOpList);

function onSpecLoaded(newModel, location) {
  const previousOp = currentOp && currentOp.id;
  const sameSpec = model && model.source === newModel.source;
  model = newModel;
  if (!sameSpec) {
    savedForms.clear();
    baseUrlOverrides.clear();
  }
  if (location && !location.startsWith('untitled:')) els.specUrl.value = location;
  els.specPasteBox.classList.add('hidden');
  const status = [
    h('span', { class: 'kind' }, model.kind === 'wsdl' ? 'WSDL' : 'OpenAPI'),
    h('span', { class: 'title' }, model.title + (model.version ? ' ' + model.version : '')),
    h('span', {}, model.operations.length + (model.operations.length === 1 ? ' operation' : ' operations'))
  ];
  if (model.warnings.length) {
    status.push(h('details', {}, h('summary', {}, model.warnings.length + (model.warnings.length === 1 ? ' warning' : ' warnings')), h('ul', {}, model.warnings.map(w => h('li', {}, w)))));
  }
  setSpecStatus('ok', status);
  els.empty.classList.add('hidden');
  els.workspace.classList.remove('hidden');
  currentOp = null;
  renderOpList();
  const keep = previousOp && model.operations.find(o => o.id === previousOp);
  if (keep) selectOperation(keep.id);
  else if (model.operations.length) selectOperation(model.operations[0].id);
  else showNoOperation();
}

function showNoOperation() {
  els.noOp.classList.remove('hidden');
  els.opView.classList.add('hidden');
}

function serverKey(op) {
  return (op.servers || model.servers).join('|');
}

function selectOperation(id) {
  const op = model.operations.find(o => o.id === id);
  if (!op) return;
  if (currentOp && currentForm) {
    savedForms.set(currentOp.id, { values: currentForm.getValues(), contentType: currentForm.contentType() });
  }
  currentOp = op;
  els.noOp.classList.add('hidden');
  els.opView.classList.remove('hidden');
  const method = op.soap ? 'SOAP' : op.method;
  els.opMethod.textContent = method;
  els.opMethod.className = 'method ' + method;
  els.opPath.textContent = op.path;
  els.opSummary.textContent = op.soap ? (op.soap.action ? 'SOAPAction: ' + op.soap.action : '') : op.summary || '';
  els.opDesc.textContent = op.description || '';
  const servers = op.servers || model.servers;
  els.serverList.replaceChildren(...servers.map(s => h('option', { value: s })));
  els.baseUrl.value = baseUrlOverrides.get(serverKey(op)) ?? servers[0] ?? '';
  els.baseUrl.placeholder = op.soap ? 'Endpoint URL' : 'Base URL';
  currentForm = buildOperationForm(op, savedForms.get(op.id));
  els.validation.classList.add('hidden');
  els.importBox.classList.add('hidden');
  els.response.classList.add('hidden');
  els.respError.classList.add('hidden');
  activeRequest = 0;
  requestDone();
  applySecurityDefaults();
  updateAuthPanes();
  renderOpList();
  schedulePreview();
}

els.baseUrl.addEventListener('input', () => {
  if (currentOp) baseUrlOverrides.set(serverKey(currentOp), els.baseUrl.value);
  schedulePreview();
});

// ---------------------------------------------------------------------------
// Preview, send, cancel

function requestMessage(type) {
  return {
    type,
    requestId: ++requestSeq,
    opId: currentOp.id,
    baseUrl: els.baseUrl.value,
    values: currentForm.getValues(),
    contentType: currentForm.contentType(),
    auth: getAuth(),
    headers: getHeaders()
  };
}

let previewTimer;
function schedulePreview() {
  clearTimeout(previewTimer);
  previewTimer = setTimeout(() => {
    if (currentOp && currentForm) vscode.postMessage(requestMessage('preview'));
  }, 250);
}

els.form.addEventListener('input', schedulePreview);
els.form.addEventListener('change', schedulePreview);

function formatRequest(req) {
  const lines = [req.method + ' ' + req.url];
  for (const [k, v] of req.headers) lines.push(k + ': ' + v);
  if (req.bodyPreview) lines.push('', req.bodyPreview);
  return lines.join('\n');
}

function onPreview(msg) {
  if (msg.error) {
    els.preview.textContent = msg.error;
    els.targetUrl.textContent = '';
    lastPreview = null;
    return;
  }
  lastPreview = msg;
  els.preview.textContent = formatRequest(msg.request);
  els.targetUrl.textContent = msg.request.method + ' ' + msg.request.url;
}

$('copy-curl').addEventListener('click', () => lastPreview && vscode.postMessage({ type: 'copy', text: lastPreview.curl }));
$('copy-body').addEventListener('click', () => lastPreview && vscode.postMessage({ type: 'copy', text: lastPreview.request.bodyPreview || '' }));

els.send.addEventListener('click', send);
document.addEventListener('keydown', ev => {
  if ((ev.ctrlKey || ev.metaKey) && ev.key === 'Enter' && currentOp) {
    ev.preventDefault();
    send();
  }
});

function send() {
  if (!currentOp || !currentForm) return;
  const missing = currentForm.validate();
  if (missing) {
    els.validation.textContent = missing + (missing === 1 ? ' required field is' : ' required fields are') + ' empty (marked in red). The request was sent anyway.';
    els.validation.classList.remove('hidden');
  } else {
    els.validation.classList.add('hidden');
  }
  const message = requestMessage('send');
  activeRequest = message.requestId;
  els.send.disabled = true;
  els.cancel.classList.remove('hidden');
  els.respError.classList.add('hidden');
  els.response.classList.remove('hidden');
  els.respStatus.className = 'status pending';
  els.respStatus.textContent = 'Sending…';
  els.respMeta.textContent = '';
  els.respDesc.textContent = '';
  els.respReadable.replaceChildren();
  vscode.postMessage(message);
}

els.cancel.addEventListener('click', () => vscode.postMessage({ type: 'cancel', requestId: activeRequest }));

function requestDone() {
  els.send.disabled = false;
  els.cancel.classList.add('hidden');
}

function formatSize(bytes) {
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
  return (bytes / 1024 / 1024).toFixed(1) + ' MB';
}

function onResponse(msg) {
  if (msg.requestId !== activeRequest) return;
  requestDone();
  const r = msg.readable;
  els.response.classList.remove('hidden');
  els.respStatus.textContent = msg.status + ' ' + (msg.statusText || '');
  els.respStatus.className = 'status s' + String(msg.status)[0] + (r.fault ? ' fault' : '');
  els.respMeta.textContent = msg.timeMs + ' ms · ' + formatSize(msg.size) + (msg.contentType ? ' · ' + msg.contentType.split(';')[0] : '');
  els.respDesc.textContent = r.statusDescription || '';
  lastResponseRaw = r.pretty;
  els.respRaw.textContent = r.pretty || '(empty body)';
  els.respHeaders.replaceChildren(...msg.headers.flatMap(([k, v]) => [h('span', { class: 'k' }, k), h('span', { class: 'v' }, v)]));
  els.respSent.textContent = formatRequest(msg.request);
  const readable = [];
  if (r.parseError) readable.push(h('div', { class: 'warn-box' }, r.parseError));
  if (r.fault) {
    readable.push(h('div', { class: 'fault-box' },
      h('h4', {}, 'SOAP Fault'),
      r.fault.code ? h('div', {}, h('strong', {}, 'Code: '), r.fault.code) : null,
      r.fault.message ? h('div', {}, h('strong', {}, 'Message: '), r.fault.message) : null));
    if (r.fault.detail !== undefined) readable.push(readableValue(r.fault.detail, { type: 'any', name: 'detail', description: 'Fault detail' }, true));
  } else if (r.value !== undefined) {
    readable.push(readableValue(r.value, r.schema, true));
  } else if (r.format === 'empty') {
    readable.push(h('div', { class: 'empty-list' }, 'The response has no body.'));
  } else {
    readable.push(h('pre', { class: 'code' }, r.pretty));
  }
  els.respReadable.replaceChildren(...readable);
  if (!els.expandAll.checked) els.respReadable.querySelectorAll('details').forEach(d => { d.open = false; });
  selectTab(r.value !== undefined || r.fault || r.format === 'empty' ? 'readable' : 'raw');
}

function onResponseError(msg) {
  if (msg.requestId !== activeRequest) return;
  requestDone();
  els.response.classList.add('hidden');
  els.respError.textContent = 'The request failed: ' + msg.message;
  els.respError.classList.remove('hidden');
}

function selectTab(name) {
  document.querySelectorAll('.tab').forEach(t => t.classList.toggle('active', t.dataset.tab === name));
  document.querySelectorAll('.tab-pane').forEach(p => p.classList.toggle('hidden', p.dataset.pane !== name));
}
document.querySelectorAll('.tab').forEach(t => t.addEventListener('click', () => selectTab(t.dataset.tab)));
$('raw-copy').addEventListener('click', () => vscode.postMessage({ type: 'copy', text: lastResponseRaw }));
$('raw-open').addEventListener('click', () => {
  const trimmed = lastResponseRaw.trim();
  const language = trimmed.startsWith('{') || trimmed.startsWith('[') ? 'json' : trimmed.startsWith('<') ? 'xml' : 'plaintext';
  vscode.postMessage({ type: 'openInEditor', text: lastResponseRaw, language });
});

// ---------------------------------------------------------------------------
// Readable response view: every value with its label from the spec

function valueSpan(value, s) {
  if (value === null) return h('span', { class: 'v-null' }, 'null');
  if (typeof value === 'number') return h('span', { class: 'v-num' }, String(value));
  if (typeof value === 'boolean') return h('span', { class: 'v-lit' }, String(value));
  if (value === '') return h('span', { class: 'v-null' }, '(empty)');
  const span = h('span', { class: 'v-str' }, String(value));
  const d = s && s.enumDescriptions && s.enumDescriptions[String(value)];
  return d ? h('span', {}, span, h('span', { class: 'enum-desc' }, d)) : span;
}

function readableValue(value, schema, top, name) {
  const s = schema ? resolve(schema) : { type: 'any' };
  // Responses do not mark fields as required; list items are numbered instead of named.
  const named = Object.assign({}, s, { required: false }, name !== undefined ? { name: /^#\d+$/.test(name) ? name : s.name || name } : {});
  if (Array.isArray(value)) {
    const itemSchema = s.type === 'array' ? s.items : undefined;
    const details = h('details', { class: 'section', open: true });
    const body = h('div', { class: 'sec-body' });
    const lbl = labelEl(named, undefined, name);
    lbl.className = 'sec-label';
    details.append(h('summary', {}, lbl, h('span', { class: 'summary-actions' }, h('span', { class: 'badge' }, value.length + (value.length === 1 ? ' item' : ' items')))), body);
    if (!value.length) body.append(h('div', { class: 'empty-list' }, 'Empty list.'));
    value.forEach((item, i) => {
      if (item !== null && typeof item === 'object') {
        body.append(readableValue(item, itemSchema, false, '#' + (i + 1)));
      } else {
        const itemResolved = itemSchema ? resolve(itemSchema) : null;
        body.append(h('div', { class: 'rv-row' }, h('span', { class: 'lbl' }, h('span', { class: 'lbl-name' }, '#' + (i + 1))), h('div', { class: 'rv-val' }, valueSpan(item, itemResolved))));
      }
    });
    if (top && !name && !s.name && !s.description) return body;
    return details;
  }
  if (value !== null && typeof value === 'object') {
    const props = s.type === 'object' ? s.properties || [] : [];
    const container = top && !name ? h('div') : null;
    let details = null;
    let body = container;
    if (!container) {
      details = h('details', { class: 'section', open: true });
      body = h('div', { class: 'sec-body' });
      const lbl = labelEl(named, undefined, name);
      lbl.className = 'sec-label';
      details.append(h('summary', {}, lbl), body);
    }
    const seen = new Set();
    const rows = [];
    for (const p of props) {
      if (!(p.name in value)) continue;
      seen.add(p.name);
      rows.push([p.name, value[p.name], p]);
    }
    for (const [k, v] of Object.entries(value)) {
      if (!seen.has(k)) rows.push([k, v, s.type === 'map' ? Object.assign({}, s.items || { type: 'any' }, { name: k }) : { type: 'any', name: k.startsWith('@') ? k.slice(1) : k === '#text' ? 'value' : k }]);
    }
    if (!rows.length) body.append(h('div', { class: 'empty-list' }, 'No values.'));
    for (const [k, v, p] of rows) {
      if (v !== null && typeof v === 'object') {
        body.append(readableValue(v, p, false, k));
      } else {
        const rp = resolve(p);
        const withName = Object.assign({}, rp, { name: p.xml && p.xml.text ? '' : p.name || k, required: false });
        body.append(h('div', { class: 'rv-row' }, labelEl(withName), h('div', { class: 'rv-val' }, valueSpan(v, rp))));
      }
    }
    return details || container;
  }
  const row = h('div', { class: 'rv-row' }, labelEl(Object.assign({}, named, { required: false }), undefined, name || 'Value'), h('div', { class: 'rv-val' }, valueSpan(value, s)));
  return row;
}

// ---------------------------------------------------------------------------
// Import, export, clear

$('import').addEventListener('click', () => {
  els.importBox.classList.toggle('hidden');
  els.importError.classList.add('hidden');
  if (!els.importBox.classList.contains('hidden')) els.importText.focus();
});
$('import-cancel').addEventListener('click', () => els.importBox.classList.add('hidden'));
$('import-apply').addEventListener('click', () => {
  if (!currentOp) return;
  vscode.postMessage({ type: 'import', opId: currentOp.id, text: els.importText.value });
});
$('import-file').addEventListener('click', () => currentOp && vscode.postMessage({ type: 'importFile', opId: currentOp.id }));
$('export').addEventListener('click', () => {
  if (!currentOp) return;
  vscode.postMessage({ type: 'exportValues', opId: currentOp.id, values: currentForm.getValues() });
});
$('reset').addEventListener('click', () => {
  if (!currentOp) return;
  savedForms.delete(currentOp.id);
  currentForm = buildOperationForm(currentOp, undefined);
  els.validation.classList.add('hidden');
  schedulePreview();
});

function onImported(msg) {
  if (!currentOp || msg.opId !== currentOp.id) return;
  const existing = currentForm.getValues();
  const merged = Object.assign({}, existing);
  for (const [k, v] of Object.entries(msg.values || {})) if (v !== undefined) merged[k] = v;
  currentForm = buildOperationForm(currentOp, { values: merged, contentType: currentForm.contentType() });
  els.importBox.classList.add('hidden');
  els.importText.value = '';
  toast('The form was filled from the imported data');
  schedulePreview();
}

// ---------------------------------------------------------------------------
// Messages from the extension host

window.addEventListener('message', event => {
  const msg = event.data;
  switch (msg.type) {
    case 'recent':
      els.recent.replaceChildren(...msg.list.map(l => h('option', { value: l })));
      break;
    case 'specLoading':
      setSpecStatus('ok', [h('span', {}, 'Loading ' + (msg.location && !msg.location.startsWith('untitled:') ? msg.location : 'the specification') + '…')]);
      if (msg.location && !msg.location.startsWith('untitled:')) els.specUrl.value = msg.location;
      break;
    case 'specLoaded':
      onSpecLoaded(msg.model, msg.location);
      break;
    case 'specError':
      setSpecStatus('error', [h('span', {}, 'Could not load the specification: ' + msg.message)]);
      break;
    case 'preview':
      if (msg.requestId === requestSeq || msg.error) onPreview(msg);
      break;
    case 'response':
      onResponse(msg);
      break;
    case 'responseError':
      onResponseError(msg);
      break;
    case 'imported':
      onImported(msg);
      break;
    case 'importError':
      els.importBox.classList.remove('hidden');
      els.importError.textContent = msg.message;
      els.importError.classList.remove('hidden');
      break;
    case 'filePicked':
      if (msg.fieldId === 'saml') {
        $('saml-assertion').value = msg.text;
        schedulePreview();
      } else if (fileFields.has(msg.fieldId)) {
        fileFields.get(msg.fieldId)(msg.path, msg.name);
      }
      break;
    case 'toast':
      toast(msg.message, msg.level);
      break;
  }
});

updateAuthPanes();
vscode.postMessage({ type: 'ready' });
