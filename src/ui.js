import { loadFile, buildPdf, layout, srcPage, LockedError, SIZES, MM } from './engine.js';

const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, ...kids) => {
  const n = Object.assign(document.createElement(tag), props);
  n.append(...kids); return n;
};
const DEFAULTS = {
  image: { page: 'A4', orient: 'auto', cw: 210, ch: 297, mode: 'fit', scale: 100, margin: 0, rot: 0, rev: false },
  pdf: { page: 'match', orient: 'auto', cw: 210, ch: 297, mode: 'fit', scale: 100, margin: 0, rot: 0, rev: false },
};
let items = [], sel = new Set(), active = null, anchor = null, pageIdx = 0, uid = 0, busy = false, undo = null;

const ready = (it) => !!it.pages;
const chosen = () => items.filter((it) => sel.has(it.id) && ready(it));
const byId = (id) => items.find((it) => it.id === id);
const mm = (pt) => { const v = pt / MM; return v >= 100 ? Math.round(v) : Math.round(v * 10) / 10; };
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;

/* ---------- notices ---------- */
function notice(text, action) {
  const b = $('notice');
  b.replaceChildren(el('span', { textContent: text }));
  if (action) b.append(el('button', { type: 'button', className: 'link', textContent: action.label, onclick: action.run }));
  b.append(el('button', { type: 'button', className: 'link', textContent: 'Dismiss', onclick: () => { b.hidden = true; } }));
  b.hidden = false;
}

/* ---------- adding ---------- */
async function addFiles(files) {
  if (busy) return;
  const bad = [];
  setBusy(true);
  try {
    let n = 0;
    for (const f of files) {
      $('status').textContent = `Reading ${++n} of ${files.length}…`;
      await new Promise((r) => setTimeout(r));
      try { insert(await loadFile(f)); }
      catch (e) {
        if (e instanceof LockedError) insert({ name: f.name, type: 'pdf', file: f });
        else { console.error(e); bad.push(`${f.name}: ${e.message}`); }
      }
      render();
    }
  } finally { setBusy(false); }
  if (bad.length) notice(`Not added. ${bad.join('; ')}.`);
  render();
}
function insert(src) {
  const it = Object.assign(src, { id: ++uid, set: { ...DEFAULTS[src.type === 'pdf' ? 'pdf' : 'image'] } });
  items.push(it);
  if (active === null) pick(it.id);
}
async function unlock(it, password) {
  try {
    const got = await loadFile(it.file, password);
    Object.assign(it, got); delete it.file;
    pick(it.id); render();
  } catch (e) {
    notice(e instanceof LockedError ? `That password doesn’t open ${it.name}.` : `${it.name}: ${e.message}`);
  }
}

/* ---------- selection and order ---------- */
function pick(id, mode) {
  if (mode === 'range' && anchor !== null && byId(anchor)) {
    const [a, b] = [items.findIndex((x) => x.id === anchor), items.findIndex((x) => x.id === id)].sort((x, y) => x - y);
    sel = new Set(items.slice(a, b + 1).map((x) => x.id));
  } else if (mode === 'toggle') {
    if (sel.has(id) && sel.size > 1) { sel.delete(id); if (active === id) id = [...sel][0]; } else sel.add(id);
    anchor = id;
  } else { sel = new Set([id]); anchor = id; }
  if (active !== id) pageIdx = 0;
  active = id;
}
function moveTo(ids, index) { // index = slot in the current list
  const moving = items.filter((x) => ids.has(x.id));
  const before = items.slice(0, index).filter((x) => !ids.has(x.id));
  const after = items.slice(index).filter((x) => !ids.has(x.id));
  items = [...before, ...moving, ...after];
  render();
}
function nudge(id, d) {
  const i = items.findIndex((x) => x.id === id), j = i + d;
  if (j < 0 || j >= items.length) return;
  [items[i], items[j]] = [items[j], items[i]];
  render();
}
function remove(ids) {
  undo = { items: [...items], sel: new Set(sel), active };
  const at = items.findIndex((x) => ids.has(x.id));
  items = items.filter((x) => !ids.has(x.id));
  if (!byId(active) || [...sel].some((s) => ids.has(s))) {
    sel = new Set(); active = anchor = null; pageIdx = 0;
    const next = items[Math.min(at, items.length - 1)];
    if (next) pick(next.id);
  }
  render();
  notice(`${plural(ids.size, 'document')} removed.`, {
    label: 'Undo',
    run: () => { items = undo.items; sel = undo.sel; active = undo.active; $('notice').hidden = true; render(); },
  });
}

/* ---------- drawing ---------- */
function drawSheet(cv, it, i, src, ptToPx) {
  const L = layout(it, i), dpr = window.devicePixelRatio || 1;
  const w = Math.max(3, L.W * ptToPx), h = Math.max(3, L.H * ptToPx);
  cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr);
  cv.style.width = `${w}px`; cv.style.height = `${h}px`;
  const g = cv.getContext('2d'), q = cv.width / L.W;
  g.fillStyle = '#fff'; g.fillRect(0, 0, cv.width, cv.height);
  g.imageSmoothingQuality = 'high';
  g.translate((L.x + L.w / 2) * q, (L.y + L.h / 2) * q);
  g.rotate(it.set.rot * Math.PI / 180);
  const [w0, h0] = it.set.rot % 180 ? [L.h, L.w] : [L.w, L.h];
  g.drawImage(src, -w0 * q / 2, -h0 * q / 2, w0 * q, h0 * q);
}
// Thumbnails share one scale, so an A3 page looks bigger than an A5 one.
const THUMB = 46 / (297 * MM);
async function drawThumb(cv, it) {
  const i = srcPage(it, 0), src = await it.preview(i), L = layout(it, i);
  drawSheet(cv, it, i, src, Math.min(THUMB, 64 / L.W, 64 / L.H));
}

let previewRun = 0;
async function drawPreview() {
  const run = ++previewRun, it = byId(active), ok = it && ready(it);
  $('sheet').hidden = !ok; $('pager').hidden = !ok;
  $('mat').classList.toggle('blank', !ok);
  if (!ok) { $('readout').textContent = ''; return; }
  pageIdx = Math.min(pageIdx, it.pages.length - 1);
  const at = srcPage(it, pageIdx), src = await it.preview(at);
  if (run !== previewRun) return;
  const L = layout(it, at), box = $('mat').getBoundingClientRect();
  const k = Math.min((box.width - 56) / L.W, (box.height - 56) / L.H);
  drawSheet($('sheet'), it, at, src, k);
  // cutting-mat grid: 1 cm squares at the scale of the page shown (10 cm when zoomed far out)
  let cell = 10 * MM * k; if (cell < 6) cell *= 10;
  $('mat').style.setProperty('--cell', `${cell}px`);
  $('pageno').textContent = `Page ${pageIdx + 1} of ${it.pages.length}`;
  $('prev').disabled = pageIdx === 0; $('next').disabled = pageIdx === it.pages.length - 1;
  $('prev').hidden = $('next').hidden = it.pages.length === 1;
  $('readout').textContent = `Page ${mm(L.W)} × ${mm(L.H)} mm, content ${mm(L.w)} × ${mm(L.h)} mm`
    + (L.cut ? '. The edges are cut off.' : '');
  $('readout').classList.toggle('warn', L.cut);
}

/* ---------- list ---------- */
const SVGNS = 'http://www.w3.org/2000/svg';
function icon(d) {
  const s = document.createElementNS(SVGNS, 'svg'), p = document.createElementNS(SVGNS, 'path');
  s.setAttribute('viewBox', '0 0 16 16'); s.setAttribute('aria-hidden', 'true'); p.setAttribute('d', d);
  s.append(p); return s;
}
const iconBtn = (label, d, onclick, disabled) => {
  const b = el('button', { type: 'button', className: 'ic', title: label, disabled: !!disabled }, icon(d));
  b.setAttribute('aria-label', label);
  b.onclick = (e) => { e.stopPropagation(); onclick(); };
  return b;
};
function sizeLabel(it) {
  const a = layout(it, 0);
  const mixed = it.pages.some((_, i) => { const b = layout(it, i); return Math.abs(b.W - a.W) > 1 || Math.abs(b.H - a.H) > 1; });
  if (mixed) return 'Mixed sizes';
  const s = [mm(Math.min(a.W, a.H)), mm(Math.max(a.W, a.H))];
  const std = Object.entries(SIZES).find(([, v]) => Math.abs(v[0] - s[0]) < 1.5 && Math.abs(v[1] - s[1]) < 1.5);
  return std ? `${std[0]}${a.W > a.H ? ' landscape' : ''}` : `${mm(a.W)} × ${mm(a.H)} mm`;
}

// Rows are kept between renders and rebuilt only when their own content changes,
// so a click or drag that also commits a field elsewhere isn't lost.
const rows = new Map();
function rowFor(it, i, from) {
  const sig = JSON.stringify([it.set, from, i === 0, i === items.length - 1, ready(it)]);
  let r = rows.get(it.id);
  if (r?.sig !== sig) rows.set(it.id, r = { sig, li: row(it, i, from) });
  r.li.classList.toggle('on', sel.has(it.id));
  if (it.id === active) r.li.setAttribute('aria-current', 'true'); else r.li.removeAttribute('aria-current');
  return r.li;
}
let dragIds = null;
function row(it, i, from) {
  const li = el('li', { className: 'row', tabIndex: 0, draggable: true });
  li.dataset.id = it.id;
  const n = ready(it) ? it.pages.length : 0;
  const thumb = el('div', { className: 'thumb' });
  const text = el('div', { className: 'text' }, el('div', { className: 'name', textContent: it.name, title: it.name }));
  if (ready(it)) {
    const cv = el('canvas'); thumb.append(cv); drawThumb(cv, it).catch(() => {});
    text.append(el('div', { className: 'meta', textContent: `${n > 1 ? `Pages ${from}–${from + n - 1}` : `Page ${from}`}, ${sizeLabel(it)}${n > 1 && it.set.rev ? ', reversed' : ''}` }));
  } else {
    const input = el('input', { type: 'password', placeholder: 'Password', autocomplete: 'off' });
    input.setAttribute('aria-label', `Password for ${it.name}`);
    const f = el('form', { className: 'pw' }, input, el('button', { textContent: 'Unlock' }));
    f.onsubmit = (e) => { e.preventDefault(); unlock(it, input.value); };
    text.append(f);
  }
  li.append(
    el('span', { className: 'grip' }, icon('M5 3h2v2H5zM9 3h2v2H9zM5 7h2v2H5zM9 7h2v2H9zM5 11h2v2H5zM9 11h2v2H9z')),
    thumb, text,
    el('div', { className: 'acts' },
      iconBtn(`Move ${it.name} up`, 'M8 3l5 6H9v4H7V9H3z', () => nudge(it.id, -1), i === 0),
      iconBtn(`Move ${it.name} down`, 'M8 13L3 7h4V3h2v4h4z', () => nudge(it.id, 1), i === items.length - 1),
      iconBtn(`Remove ${it.name}`, 'M4.1 3L8 6.9 11.9 3 13 4.1 9.1 8l3.9 3.9-1.1 1.1L8 9.1 4.1 13 3 11.9 6.9 8 3 4.1z', () => remove(new Set([it.id])))),
  );
  li.onclick = (e) => {
    if (e.target.closest('form')) return;
    pick(it.id, e.shiftKey ? 'range' : e.ctrlKey || e.metaKey ? 'toggle' : ''); render();
  };
  li.onkeydown = (e) => {
    if (e.target !== li) return;
    const d = { ArrowUp: -1, ArrowDown: 1 }[e.key];
    if (d && e.altKey) { e.preventDefault(); nudge(it.id, d); }
    else if (d) {
      const next = items[items.indexOf(it) + d];
      if (next) { e.preventDefault(); pick(next.id, e.shiftKey ? 'range' : ''); render(); focusRow(next.id); }
    } else if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); remove(sel.has(it.id) ? new Set(sel) : new Set([it.id])); if (active) focusRow(active); }
    else if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(it.id, e.ctrlKey || e.metaKey ? 'toggle' : ''); render(); }
  };
  li.ondragstart = (e) => {
    dragIds = sel.has(it.id) ? new Set(sel) : new Set([it.id]);
    e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', it.name);
    requestAnimationFrame(() => document.querySelectorAll('.row').forEach((r) => r.classList.toggle('lift', dragIds?.has(+r.dataset.id))));
  };
  li.ondragend = () => { dragIds = null; clearMarks(); };
  return li;
}
const focusRow = (id) => document.querySelector(`.row[data-id="${id}"]`)?.focus();
const clearMarks = () => document.querySelectorAll('.row').forEach((r) => r.classList.remove('lift', 'above', 'below'));

function slotAt(y) {
  const rows = [...document.querySelectorAll('.row')];
  const i = rows.findIndex((r) => { const b = r.getBoundingClientRect(); return y < b.top + b.height / 2; });
  return { rows, slot: i < 0 ? rows.length : i };
}
$('list').addEventListener('dragover', (e) => {
  if (!dragIds) return;
  e.preventDefault(); e.dataTransfer.dropEffect = 'move';
  const { rows, slot } = slotAt(e.clientY);
  rows.forEach((r, i) => { r.classList.toggle('above', i === slot); r.classList.toggle('below', slot === rows.length && i === rows.length - 1); });
  const b = $('list').getBoundingClientRect(); // scroll while dragging near an edge
  if (e.clientY < b.top + 40) $('list').scrollTop -= 12; else if (e.clientY > b.bottom - 40) $('list').scrollTop += 12;
});
$('list').addEventListener('drop', (e) => {
  if (!dragIds) return;
  e.preventDefault(); const ids = dragIds; dragIds = null; moveTo(ids, slotAt(e.clientY).slot);
});

/* ---------- rendering ---------- */
function render() {
  const f = document.activeElement, focused = f?.closest?.('.row')?.dataset.id;
  const btn = f?.closest?.('.acts') ? [...f.parentNode.children].indexOf(f) : -1;
  let from = 1;
  const want = items.map((it, i) => { const r = rowFor(it, i, from); from += ready(it) ? it.pages.length : 0; return r; });
  const have = $('list').children;
  // Drop outdated rows first: re-inserting a row under the pointer would cancel its click.
  const keep = new Set(want);
  for (const li of [...have]) if (!keep.has(li)) li.remove();
  want.forEach((li, i) => { if (have[i] !== li) $('list').insertBefore(li, have[i] || null); });
  if (focused) {
    const r = document.querySelector(`.row[data-id="${focused}"]`), b = btn >= 0 ? r?.querySelectorAll('.acts button')[btn] : null;
    (b && !b.disabled ? b : r)?.focus();
  }
  document.body.classList.toggle('empty', !items.length);
  const ok = items.filter(ready);
  $('count').textContent = `${plural(items.length, 'document')}, ${plural(from - 1, 'page')}`;
  if (!busy) $('status').textContent = ok.length < items.length ? 'Locked documents are left out until you enter their password.' : '';
  $('make').disabled = busy || !ok.length;
  syncPanel(); drawPreview();
}

/* ---------- settings ---------- */
function syncPanel() {
  const list = chosen(), it = list.find((x) => x.id === active) || list[0];
  $('panel').disabled = !it;
  $('who').textContent = !it ? 'Select a document' : list.length > 1 ? `${list.length} documents selected` : it.name;
  $('who').title = it && list.length === 1 ? it.name : '';
  if (!it) return;
  const s = it.set, put = (id, v) => { if (document.activeElement !== $(id)) $(id).value = v; };
  $('page').value = s.page;
  put('cw', s.cw); put('ch', s.ch); put('scale', s.scale); put('scaleN', s.scale); put('margin', s.margin);
  document.querySelectorAll('[name=orient]').forEach((r) => { r.checked = r.value === s.orient; });
  document.querySelectorAll('[name=mode]').forEach((r) => { r.checked = r.value === s.mode; });
  $('revF').hidden = !list.some((x) => x.pages.length > 1);
  $('rev').checked = s.rev;
  $('customF').hidden = s.page !== 'custom';
  $('orientF').hidden = s.page === 'custom' || s.page === 'match';
  $('modeF').hidden = s.page === 'match';
  $('scaleHint').textContent = s.page === 'match' ? '100% keeps the original size; the page follows.'
    : s.mode === 'fit' ? '100% fills the page inside the margin.'
      : it.type === 'pdf' || it.type === 'svg' || it.dpi ? '100% is the original size.' : '100% is the size at 96 dpi: this file doesn’t state its resolution.';
  $('all').disabled = items.filter(ready).length < 2;
}
function change(patch) {
  for (const it of chosen()) Object.assign(it.set, typeof patch === 'function' ? patch(it.set) : patch);
  render();
}
const num = (id, lo, hi, apply) => {
  $(id).addEventListener('input', () => { const v = parseFloat($(id).value); if (v >= lo && v <= hi) apply(v); });
  $(id).addEventListener('change', () => {
    const v = parseFloat($(id).value);
    const it = byId(active), key = { scaleN: 'scale' }[id] || id;
    if (!it || !ready(it)) return;
    const c = Math.min(hi, Math.max(lo, v));
    if (Number.isFinite(v) && c !== it.set[key]) apply(c);
    $(id).value = it.set[key];
  });
};
for (const [k, v] of Object.entries(SIZES)) $('page').querySelector('[value=custom]').before(el('option', { value: k, textContent: `${k} (${v[0]} × ${v[1]} mm)` }));
$('page').onchange = () => change({ page: $('page').value });
num('cw', 5, 5000, (v) => change({ cw: v }));
num('ch', 5, 5000, (v) => change({ ch: v }));
num('margin', 0, 200, (v) => change({ margin: v }));
num('scaleN', 1, 1000, (v) => change({ scale: v }));
$('scale').oninput = () => change({ scale: +$('scale').value });
document.querySelectorAll('[name=orient]').forEach((r) => { r.onchange = () => change({ orient: r.value }); });
document.querySelectorAll('[name=mode]').forEach((r) => { r.onchange = () => change({ mode: r.value }); });
$('rotL').onclick = () => change((s) => ({ rot: (s.rot + 270) % 360 }));
$('rotR').onclick = () => change((s) => ({ rot: (s.rot + 90) % 360 }));
$('reset').onclick = () => { for (const it of chosen()) it.set = { ...DEFAULTS[it.type === 'pdf' ? 'pdf' : 'image'] }; render(); };
$('all').onclick = () => {
  const { rot, rev, ...s } = byId(active).set; // rotation and page order belong to one document
  for (const it of items) Object.assign(it.set, s);
  render(); notice('Size settings applied to every document.');
};

/* ---------- toolbar, drop, export ---------- */
$('file').onchange = () => { const f = [...$('file').files]; $('file').value = ''; addFiles(f); };
for (const id of ['add', 'add2']) $(id).onclick = () => $('file').click();
$('sort').onclick = () => { items.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' })); render(); };
$('flip').onclick = () => { // last page of the final PDF becomes the first
  items.reverse();
  for (const it of items) it.set.rev = !it.set.rev;
  render();
};
$('rev').onchange = () => change({ rev: $('rev').checked });
$('clear').onclick = () => remove(new Set(items.map((x) => x.id)));
$('prev').onclick = () => { pageIdx--; drawPreview(); };
$('next').onclick = () => { pageIdx++; drawPreview(); };

const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes('Files') && !dragIds;
let depth = 0;
addEventListener('dragenter', (e) => { if (hasFiles(e)) { depth++; document.body.classList.add('drop'); } });
addEventListener('dragleave', (e) => { if (hasFiles(e) && --depth <= 0) { depth = 0; document.body.classList.remove('drop'); } });
addEventListener('dragover', (e) => { if (hasFiles(e)) e.preventDefault(); });
addEventListener('drop', (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault(); depth = 0; document.body.classList.remove('drop'); addFiles([...e.dataTransfer.files]);
});
addEventListener('paste', (e) => { const f = [...(e.clipboardData?.files || [])]; if (f.length) { e.preventDefault(); addFiles(f); } });
new ResizeObserver(() => drawPreview()).observe($('mat'));

function setBusy(v) {
  busy = v; document.body.classList.toggle('busy', v);
  for (const id of ['add', 'add2', 'sort', 'flip', 'clear', 'make']) $(id).disabled = v;
  $('work').inert = v;
  if (!v) $('status').textContent = '';
}
$('make').onclick = async () => {
  const list = items.filter(ready);
  const name = ($('outname').value.trim().replace(/\.pdf$/i, '').replace(/[\\/:*?"<>|]+/g, '_') || 'merged');
  setBusy(true); $('notice').hidden = true;
  try {
    const bytes = await buildPdf(list, name, (d, t) => { $('status').textContent = `Building page ${d} of ${t}…`; });
    const url = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }));
    const a = el('a', { href: url, download: `${name}.pdf` });
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
    const mb = bytes.length / 1048576;
    notice(`${name}.pdf created (${mb < 0.1 ? `${Math.ceil(bytes.length / 1024)} KB` : `${mb.toFixed(1)} MB`}).`);
  } catch (e) { notice(e.message); }
  setBusy(false); render();
};
render();
