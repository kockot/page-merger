import {
  PDFDocument, PDFName, PDFArray, PDFDict, PDFNumber, PDFOperator, PDFOperatorNames as Ops, degrees,
} from '@cantoo/pdf-lib';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import * as pdfjsWorker from 'pdfjs-dist/legacy/build/pdf.worker.mjs';
import * as UTIFns from 'utif2';

const UTIF = UTIFns.default || UTIFns;
// Run the PDF renderer in the page itself: separate worker files don't load from file://
globalThis.pdfjsWorker = pdfjsWorker;

export const MM = 72 / 25.4;
const MAX_PT = 14400; // PDF page side limit
export const SIZES = {
  A2: [420, 594], A3: [297, 420], A4: [210, 297], A5: [148, 210], A6: [105, 148],
  Letter: [215.9, 279.4], Legal: [215.9, 355.6], Tabloid: [279.4, 431.8],
};
const N = (s) => PDFName.of(s);

export class LockedError extends Error {}

// Position in the output -> page of the source file
export const srcPage = (item, pos) => (item.set.rev ? item.pages.length - 1 - pos : pos);

/* ---------- layout: the one place that decides where content sits ---------- */
// Returns points. x/y are the content's top-left corner on the page.
export function layout(item, i) {
  const s = item.set;
  let { w: nw, h: nh } = item.pages[i];
  if (s.rot % 180) [nw, nh] = [nh, nw];
  const m = s.margin * MM;
  let k = s.scale / 100, W, H;
  if (s.page === 'match') {
    k = Math.min(k, (MAX_PT - 2 * m) / Math.max(nw, nh));
    W = nw * k + 2 * m; H = nh * k + 2 * m;
  } else {
    [W, H] = (s.page === 'custom' ? [s.cw, s.ch] : SIZES[s.page]).map((v) => v * MM);
    if (s.page !== 'custom') {
      const land = s.orient === 'landscape' || (s.orient === 'auto' && nw > nh);
      if (land) [W, H] = [H, W];
    }
    if (s.mode === 'fit') {
      k *= Math.min(Math.max(1, W - 2 * m) / nw, Math.max(1, H - 2 * m) / nh);
    }
  }
  const w = nw * k, h = nh * k;
  return { W, H, w, h, k, x: (W - w) / 2, y: (H - h) / 2, cut: w > W + 0.5 || h > H + 0.5 };
}

/* ---------- type detection ---------- */
function sniff(b, name) {
  const s = String.fromCharCode(...b.subarray(0, 1024));
  if (s.startsWith('\x89PNG')) return 'png';
  if (b[0] === 0xff && b[1] === 0xd8) return 'jpg';
  if (s.startsWith('GIF8')) return 'gif';
  if (s.startsWith('RIFF') && s.slice(8, 12) === 'WEBP') return 'webp';
  if (s.startsWith('II*\0') || s.startsWith('MM\0*')) return 'tiff';
  if (s.includes('%PDF-')) return 'pdf';
  if (s.startsWith('BM')) return 'bmp';
  if (/<svg[\s>]/i.test(s) || /\.svg$/i.test(name)) return 'svg';
  return null;
}

/* ---------- resolution metadata, so "actual size" means something ---------- */
function readDpi(type, b) {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const ok = (d) => (d >= 20 && d <= 5000 ? d : null);
  try {
    if (type === 'png') {
      for (let p = 8; p < b.length - 12;) {
        const len = v.getUint32(p), t = String.fromCharCode(...b.subarray(p + 4, p + 8));
        if (t === 'pHYs') return b[p + 16] === 1 ? ok(v.getUint32(p + 8) * 0.0254) : null;
        if (t === 'IDAT') return null;
        p += 12 + len;
      }
    } else if (type === 'bmp') {
      return ok(v.getInt32(38, true) * 0.0254);
    } else if (type === 'jpg') {
      return readJpeg(b).dpi;
    }
  } catch { /* no usable metadata */ }
  return null;
}

function readJpeg(b) {
  const out = { orient: 1, dpi: null };
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  try {
    for (let p = 2; p < b.length - 4 && b[p] === 0xff;) {
      const m = b[p + 1];
      if (m === 0xff) { p++; continue; }
      if (m === 0xda) break;
      const len = v.getUint16(p + 2), id = String.fromCharCode(...b.subarray(p + 4, p + 8));
      if (m === 0xe0 && id === 'JFIF') {
        const unit = b[p + 11], x = v.getUint16(p + 12);
        const d = unit === 1 ? x : unit === 2 ? x * 2.54 : 0;
        if (d >= 20) out.dpi = d;
      } else if (m === 0xe1 && id === 'Exif') {
        const t = p + 10, le = b[t] === 0x49;
        const ifd = t + v.getUint32(t + 4, le), n = v.getUint16(ifd, le);
        let x = 0, unit = 2;
        for (let i = 0; i < n; i++) {
          const e = ifd + 2 + i * 12, tag = v.getUint16(e, le);
          if (tag === 0x112) out.orient = v.getUint16(e + 8, le) || 1;
          if (tag === 0x128) unit = v.getUint16(e + 8, le);
          if (tag === 0x11a) {
            const o = t + v.getUint32(e + 8, le);
            x = v.getUint32(o, le) / v.getUint32(o + 4, le);
          }
        }
        if (unit === 3) x *= 2.54;
        if (!out.dpi && x >= 20 && x <= 5000) out.dpi = x;
      }
      p += 2 + len;
    }
  } catch { /* damaged metadata: treat as absent */ }
  if (out.orient > 8) out.orient = 1;
  return out;
}

/* ---------- helpers ---------- */
function canvas(w, h) {
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w)); c.height = Math.max(1, Math.round(h));
  return c;
}
function shrink(src, sw, sh, maxPx) {
  const k = Math.min(1, maxPx / Math.max(sw, sh));
  const c = canvas(sw * k, sh * k), g = c.getContext('2d');
  g.imageSmoothingQuality = 'high';
  g.drawImage(src, 0, 0, c.width, c.height);
  return c;
}
function rgbaCanvas({ w, h, rgba }) {
  const c = canvas(w, h);
  c.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(rgba.buffer, rgba.byteOffset, w * h * 4), w, h), 0, 0);
  return c;
}
function orientPixels({ w, h, rgba }, o) {
  if (!(o > 1 && o <= 8)) return { w, h, rgba };
  const src = new Uint32Array(rgba.buffer.slice(rgba.byteOffset, rgba.byteOffset + w * h * 4));
  const swap = o >= 5, W = swap ? h : w, H = swap ? w : h, dst = new Uint32Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    let sx = swap ? y : x, sy = swap ? x : y;
    if (o === 2 || o === 3 || o === 7 || o === 8) sx = w - 1 - sx;
    if (o === 3 || o === 4 || o === 6 || o === 7) sy = h - 1 - sy;
    dst[y * W + x] = src[sy * w + sx];
  }
  return { w: W, h: H, rgba: new Uint8Array(dst.buffer) };
}
async function loadImg(blob) {
  const url = URL.createObjectURL(blob);
  try {
    const im = new Image(); im.src = url;
    await im.decode();
    return im;
  } finally { URL.revokeObjectURL(url); }
}

/* ---------- loading ---------- */
export async function loadFile(file, password) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const type = sniff(bytes, file.name);
  if (!type) throw new Error('this format isn’t supported');
  const base = { name: file.name, type, bytes };
  if (type === 'pdf') return loadPdf(base, password);
  if (type === 'tiff') return loadTiff(base);
  if (type === 'svg') return loadSvg(base);

  const blob = new Blob([bytes]);
  let bmp;
  try { bmp = await createImageBitmap(blob); } catch { throw new Error('the image is damaged or can’t be decoded'); }
  const { width, height } = bmp;
  const small = shrink(bmp, width, height, 1600);
  bmp.close();
  const dpi = readDpi(type, bytes);
  const f = 72 / (dpi || 96);
  return {
    ...base, dpi, pages: [{ w: width * f, h: height * f, px: [width, height] }],
    preview: async () => small,
    raster: async () => {
      const b = await createImageBitmap(blob), c = canvas(width, height), g = c.getContext('2d');
      g.fillStyle = '#fff'; g.fillRect(0, 0, width, height); g.drawImage(b, 0, 0); b.close();
      return { w: width, h: height, rgba: g.getImageData(0, 0, width, height).data };
    },
  };
}

function loadTiff(base) {
  const buf = base.bytes.buffer;
  let ifds;
  try { ifds = UTIF.decode(buf); } catch { throw new Error('the TIFF is damaged'); }
  // skip embedded reduced-size copies
  ifds = ifds.filter((d) => d.t256 && d.t257 && !((d.t254?.[0] || 0) & 1));
  if (!ifds.length) throw new Error('no readable page in this TIFF');
  const raster = async (i) => {
    const d = { ...ifds[i] };
    UTIF.decodeImage(buf, d, ifds);
    if (!d.data || !d.width) throw new Error('unsupported TIFF compression');
    const rgba = UTIF.toRGBA8(d);
    return orientPixels({ w: d.width, h: d.height, rgba: new Uint8Array(rgba) }, d.t274?.[0]);
  };
  let dpiAll = null;
  const pages = ifds.map((d) => {
    let w = d.t256[0], h = d.t257[0];
    const unit = d.t296?.[0] ?? 2;
    const res = (t) => {
      let r = t?.[0]; if (Array.isArray(r)) r = r[0] / r[1];
      r = unit === 2 ? r : unit === 3 ? r * 2.54 : 0;
      return r >= 20 && r <= 5000 ? r : null;
    };
    const dx = res(d.t282), dy = res(d.t283) || dx;
    dpiAll ??= dx;
    const px = [w, h];
    w *= 72 / (dx || 96); h *= 72 / (dy || 96);
    if ((d.t274?.[0] || 1) >= 5) { [w, h] = [h, w]; px.reverse(); }
    return { w, h, px };
  });
  const cache = new Map();
  const item = {
    ...base, dpi: dpiAll, pages, raster,
    preview: async (i) => {
      if (!cache.has(i)) {
        const r = await raster(i), c = rgbaCanvas(r);
        cache.set(i, shrink(c, r.w, r.h, 1600));
        if (cache.size > 8) cache.delete([...cache.keys()].find((k) => k !== 0 && k !== i));
      }
      return cache.get(i);
    },
  };
  return item.preview(0).then(() => item, () => { throw new Error('this TIFF uses a compression that isn’t supported'); });
}

async function loadSvg(base) {
  const doc = new DOMParser().parseFromString(new TextDecoder().decode(base.bytes), 'image/svg+xml');
  const el = doc.documentElement;
  if (el.nodeName.toLowerCase() !== 'svg' && el.localName !== 'svg') throw new Error('the SVG is damaged');
  const U = { px: 0.75, '': 0.75, pt: 1, mm: MM, cm: MM * 10, in: 72, pc: 12 };
  const len = (a) => {
    const m = /^\s*([\d.]+(?:e[+-]?\d+)?)\s*([a-z%]*)\s*$/i.exec(el.getAttribute(a) || '');
    return m && U[m[2]] ? parseFloat(m[1]) * U[m[2]] : null;
  };
  const vb = (el.getAttribute('viewBox') || '').trim().split(/[\s,]+/).map(Number);
  const hasVb = vb.length === 4 && vb[2] > 0 && vb[3] > 0;
  let w = len('width'), h = len('height');
  if (hasVb) {
    if (w && !h) h = w * vb[3] / vb[2];
    else if (h && !w) w = h * vb[2] / vb[3];
    else if (!w) { w = vb[2] * 0.75; h = vb[3] * 0.75; }
  }
  w ||= 225; h ||= 112.5;
  if (!hasVb) el.setAttribute('viewBox', `0 0 ${w / 0.75} ${h / 0.75}`);
  const draw = async (longPx) => {
    const k = longPx / Math.max(w, h), c = canvas(w * k, h * k);
    el.setAttribute('width', c.width); el.setAttribute('height', c.height);
    const im = await loadImg(new Blob([new XMLSerializer().serializeToString(doc)], { type: 'image/svg+xml' }));
    const g = c.getContext('2d');
    g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
    g.drawImage(im, 0, 0, c.width, c.height);
    return c;
  };
  let small;
  try { small = await draw(1600); } catch { throw new Error('the SVG can’t be drawn'); }
  return {
    ...base, pages: [{ w, h }], preview: async () => small,
    raster: async (i, longPt) => {
      // 300 dpi at the printed size
      const c = await draw(Math.min(8000, Math.max(600, longPt / 72 * 300)));
      return { w: c.width, h: c.height, rgba: c.getContext('2d').getImageData(0, 0, c.width, c.height).data };
    },
  };
}

async function loadPdf(base, password) {
  const open = async () => {
    try {
      return await PDFDocument.load(base.bytes, { updateMetadata: false, ...(password !== undefined ? { password } : {}) });
    } catch (e) {
      if (/encrypt|password/i.test(`${e?.message} ${e?.constructor?.name}`)) throw new LockedError();
      throw new Error('the PDF is damaged or can’t be read');
    }
  };
  let doc;
  try { doc = await open(); } catch (e) {
    // Many "protected" PDFs open without a password; only ask when one is really needed.
    if (!(e instanceof LockedError) || password !== undefined) throw e;
    return loadPdf(base, '');
  }
  let n;
  try { n = doc.getPageCount(); } catch { throw new Error('the PDF is damaged or can’t be read'); }
  if (!n) throw new Error('the PDF has no pages');

  // Turn filled form fields into plain content so their values survive the merge.
  try {
    if (doc.catalog.get(N('AcroForm')) && doc.getForm().getFields().length) doc.getForm().flatten();
  } catch { doc = await open(); }

  const pages = doc.getPages().map((p) => {
    dropInternalLinks(p);
    const box = cropOf(p), r = turn(p.getRotation().angle);
    return r % 180 ? { w: box.height, h: box.width } : { w: box.width, h: box.height };
  });

  let view = null;
  try {
    view = await pdfjs.getDocument({
      data: base.bytes.slice(), password, isEvalSupported: false, verbosity: 0,
    }).promise;
  } catch { /* preview only; the merge doesn't depend on it */ }
  const cache = new Map();
  return {
    ...base, doc, pages,
    preview: async (i) => {
      if (cache.has(i)) return cache.get(i);
      const { w, h } = pages[i];
      let c;
      try {
        const pg = await view.getPage(i + 1), v1 = pg.getViewport({ scale: 1 });
        const vp = pg.getViewport({ scale: 1400 / Math.max(v1.width, v1.height) });
        c = canvas(vp.width, vp.height);
        await pg.render({ canvasContext: c.getContext('2d'), viewport: vp }).promise;
        pg.cleanup();
      } catch {
        const k = 700 / Math.max(w, h);
        c = canvas(w * k, h * k);
        const g = c.getContext('2d');
        g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
        g.fillStyle = '#777'; g.font = '24px sans-serif'; g.textAlign = 'center';
        g.fillText('No preview', c.width / 2, c.height / 2);
      }
      cache.set(i, c);
      if (cache.size > 8) cache.delete([...cache.keys()].find((k) => k !== 0 && k !== i));
      return c;
    },
    dispose: () => view?.destroy(),
  };
}

const turn = (a) => (((Math.round(a / 90) * 90) % 360) + 360) % 360;

function cropOf(p) {
  const m = p.getMediaBox(), c = p.getCropBox();
  const x = Math.max(m.x, c.x), y = Math.max(m.y, c.y);
  const width = Math.min(m.x + m.width, c.x + c.width) - x, height = Math.min(m.y + m.height, c.y + c.height) - y;
  return width > 0 && height > 0 ? { x, y, width, height } : m;
}

function annotsOf(p) {
  try {
    const a = p.node.Annots();
    if (!a) return [];
    return a.asArray().map((ref) => ({ ref, d: p.doc.context.lookup(ref) })).filter((e) => e.d instanceof PDFDict);
  } catch { return []; }
}
// "Go to page N" links would point at pages of the old document: remove them, keep web links.
function dropInternalLinks(p) {
  const all = annotsOf(p);
  const keep = all.filter(({ d }) => {
    if (d.get(N('Subtype')) !== N('Link')) return true;
    const act = p.doc.context.lookup(d.get(N('A')));
    return act instanceof PDFDict && act.get(N('S')) === N('URI');
  });
  if (keep.length !== all.length) p.node.set(N('Annots'), p.doc.context.obj(keep.map((e) => e.ref)));
}

/* ---------- export ---------- */
const ROT = { 0: null, 90: [0, -1, 1, 0, 0, 1], 180: [-1, 0, 0, -1, 1, 1], 270: [0, 1, -1, 0, 1, 0] };
const EXIF = {
  2: [-1, 0, 0, 1, 1, 0], 3: ROT[180], 4: [1, 0, 0, -1, 0, 1], 5: [0, -1, -1, 0, 1, 1],
  6: ROT[90], 7: [0, 1, 1, 0, 0, 0], 8: ROT[270],
};
const cm = (m) => PDFOperator.of(Ops.ConcatTransformationMatrix, m.map((v) => PDFNumber.of(v)));

async function deflate(u8) {
  const s = new Blob([u8]).stream().pipeThrough(new CompressionStream('deflate'));
  return new Uint8Array(await new Response(s).arrayBuffer());
}

// Lossless embedding; black-and-white and grey scans are stored as such to stay small.
async function embedRaster(out, { w, h, rgba }) {
  let gray = true, bi = true;
  const n = w * h * 4;
  for (let i = 0; i < n; i += 4) {
    const a = rgba[i + 3];
    if (a !== 255) {
      const f = a / 255, bg = 255 - a;
      rgba[i] = rgba[i] * f + bg; rgba[i + 1] = rgba[i + 1] * f + bg; rgba[i + 2] = rgba[i + 2] * f + bg;
    }
    const r = rgba[i];
    if (gray && (r !== rgba[i + 1] || r !== rgba[i + 2])) gray = bi = false;
    if (bi && r !== 0 && r !== 255) bi = false;
  }
  let raw, row, colors = 1, bpc = 8;
  if (bi) {
    bpc = 1; row = (w + 7) >> 3; raw = new Uint8Array(row * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (rgba[(y * w + x) * 4]) raw[y * row + (x >> 3)] |= 128 >> (x & 7);
  } else if (gray) {
    row = w; raw = new Uint8Array(w * h);
    for (let i = 0, j = 0; i < n; i += 4) raw[j++] = rgba[i];
  } else {
    colors = 3; row = w * 3; raw = new Uint8Array(row * h);
    for (let i = 0, j = 0; i < n; i += 4) { raw[j++] = rgba[i]; raw[j++] = rgba[i + 1]; raw[j++] = rgba[i + 2]; }
  }
  // try with and without the PNG "up" predictor, keep the smaller
  const up = new Uint8Array((row + 1) * h);
  for (let y = 0; y < h; y++) {
    const o = y * (row + 1), s = y * row;
    up[o] = 2;
    for (let x = 0; x < row; x++) up[o + 1 + x] = raw[s + x] - (y ? raw[s + x - row] : 0);
  }
  const [a, b] = [await deflate(raw), await deflate(up)];
  const pred = b.length < a.length;
  return out.context.register(out.context.stream(pred ? b : a, {
    Type: 'XObject', Subtype: 'Image', Width: w, Height: h, BitsPerComponent: bpc,
    ColorSpace: colors === 3 ? 'DeviceRGB' : 'DeviceGray', Filter: 'FlateDecode',
    ...(pred ? { DecodeParms: { Predictor: 15, Colors: colors, BitsPerComponent: bpc, Columns: w } } : {}),
  }));
}

async function addImagePage(out, item, i, reuse) {
  const L = layout(item, i);
  let ref, orient = 1;
  if (item.type === 'jpg') {
    try {
      ref = reuse.ref ??= (await out.embedJpg(item.bytes)).ref;
      orient = readJpeg(item.bytes).orient;
    } catch { ref = null; }
  }
  if (!ref) { ref = await embedRaster(out, await item.raster(i, Math.max(L.w, L.h))); orient = 1; }
  const page = out.addPage([L.W, L.H]);
  const name = page.node.newXObject('Im', ref);
  page.pushOperators(...[
    PDFOperator.of(Ops.PushGraphicsState),
    cm([L.w, 0, 0, L.h, L.x, L.H - L.y - L.h]),
    ROT[item.set.rot] && cm(ROT[item.set.rot]),
    EXIF[orient] && cm(EXIF[orient]),
    PDFOperator.of(Ops.DrawObject, [name]),
    PDFOperator.of(Ops.PopGraphicsState),
  ].filter(Boolean));
}

async function addPdfPages(out, item, tick) {
  const copies = await out.copyPages(item.doc, item.pages.map((_, i) => i));
  for (let pos = 0; pos < copies.length; pos++) {
    const i = srcPage(item, pos), src = copies[i], L = layout(item, i), box = cropOf(src);
    const R = turn(src.getRotation().angle + item.set.rot);
    const [W, H] = R % 180 ? [L.H, L.W] : [L.W, L.H]; // page before rotation
    const x = (W - box.width * L.k) / 2, y = (H - box.height * L.k) / 2;
    const same = Math.abs(L.k - 1) < 1e-6 && Math.abs(x) < 0.01 && Math.abs(y) < 0.01;
    if (same) {
      src.setRotation(degrees(R));
      out.addPage(src);
    } else {
      const page = out.addPage([W, H]);
      page.setRotation(degrees(R));
      if (src.node.Contents()) {
        const form = await out.embedPage(src, {
          left: box.x, bottom: box.y, right: box.x + box.width, top: box.y + box.height,
        });
        page.drawPage(form, { x, y, xScale: L.k, yScale: L.k });
      }
      moveAnnots(src, page, L.k, x - box.x * L.k, y - box.y * L.k);
    }
    await tick();
  }
}

function moveAnnots(from, to, k, tx, ty) {
  const ctx = to.doc.context, list = annotsOf(from);
  if (!list.length) return;
  const map = (arr) => {
    let odd = 0;
    return ctx.obj(arr.asArray().map((v) => {
      const o = ctx.lookup(v);
      if (o instanceof PDFArray) return map(o);
      return o instanceof PDFNumber ? o.asNumber() * k + (odd++ % 2 ? ty : tx) : v;
    }));
  };
  for (const { d } of list) {
    for (const key of ['Rect', 'QuadPoints', 'Vertices', 'L', 'CL', 'InkList']) {
      const v = ctx.lookup(d.get(N(key)));
      if (v instanceof PDFArray) d.set(N(key), map(v));
    }
    if (d.has(N('P'))) d.set(N('P'), to.ref);
  }
  to.node.set(N('Annots'), ctx.obj(list.map((e) => e.ref)));
}

export async function buildPdf(items, title, onProgress) {
  const out = await PDFDocument.create();
  out.setTitle(title); out.setCreator('Page merger');
  const total = items.reduce((n, it) => n + it.pages.length, 0);
  let done = 0;
  const tick = async () => { onProgress(++done, total); await new Promise((r) => setTimeout(r)); };
  for (const item of items) {
    try {
      if (item.type === 'pdf') await addPdfPages(out, item, tick);
      else {
        const reuse = {};
        for (let i = 0; i < item.pages.length; i++) { await addImagePage(out, item, srcPage(item, i), reuse); await tick(); }
      }
    } catch (e) {
      console.error(e);
      throw new Error(`“${item.name}” couldn’t be added (${e.message}). Remove it and try again.`);
    }
  }
  return out.save();
}
