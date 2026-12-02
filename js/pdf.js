// A small PDF engine for invoices.
//  - LayoutDoc: pages of drawing operations (text, rectangles, lines, images) in points, origin top-left.
//  - toPdf():  writes a PDF 1.4 file using the built-in Helvetica fonts, so nothing needs embedding.
//  - toSvg():  draws the same operations as SVG for the on-screen preview.
// No DOM access, so it also runs under Node for testing.

import { HELVETICA, HELVETICA_BOLD, TIMES, TIMES_BOLD, FIRST_CHAR, LAST_CHAR } from './metrics.js';

// Two built-in PDF font families: 'helv' (Helvetica, the default) and 'times' (Times, a serif).
const FAMILIES = {
  helv: { regular: HELVETICA, bold: HELVETICA_BOLD, pdf: ['F1', 'F2'], svg: '' },
  times: { regular: TIMES, bold: TIMES_BOLD, pdf: ['F3', 'F4'], svg: ' font-family="Times New Roman, Times, serif"' },
};
const familyOf = name => FAMILIES[name] || FAMILIES.helv;

export const A4 = Object.freeze({ width: 595.28, height: 841.89 });

// WinAnsiEncoding puts these Unicode characters in the 0x80–0x9F range.
const UNI_TO_WIN = new Map([
  [0x20ac, 0x80], [0x201a, 0x82], [0x0192, 0x83], [0x201e, 0x84], [0x2026, 0x85], [0x2020, 0x86],
  [0x2021, 0x87], [0x02c6, 0x88], [0x2030, 0x89], [0x0160, 0x8a], [0x2039, 0x8b], [0x0152, 0x8c],
  [0x017d, 0x8e], [0x2018, 0x91], [0x2019, 0x92], [0x201c, 0x93], [0x201d, 0x94], [0x2022, 0x95],
  [0x2013, 0x96], [0x2014, 0x97], [0x02dc, 0x98], [0x2122, 0x99], [0x0161, 0x9a], [0x203a, 0x9b],
  [0x0153, 0x9c], [0x017e, 0x9e], [0x0178, 0x9f],
]);
const WIN_TO_UNI = new Map([...UNI_TO_WIN].map(([u, w]) => [w, u]));

/** Text → WinAnsi byte codes. Characters Helvetica can't show become "?". */
export function encodeWinAnsi(input) {
  const out = [];
  for (const ch of String(input ?? '')) {
    let cp = ch.codePointAt(0);
    if (cp === 0x09 || (cp >= 0x2000 && cp <= 0x200a) || cp === 0x202f || cp === 0x205f || cp === 0x3000) cp = 0x20;
    if (cp === 0x2212 || cp === 0x2010 || cp === 0x2011) cp = 0x2d;
    if (cp < 0x20 || cp === 0x7f || cp === 0x200b || cp === 0xfeff || (cp >= 0x80 && cp < 0xa0)) continue;
    if (cp <= 0x7e || (cp >= 0xa0 && cp <= 0xff)) { out.push(cp); continue; }
    const win = UNI_TO_WIN.get(cp);
    if (win) { out.push(win); continue; }
    const base = ch.normalize('NFD').charCodeAt(0); // ā → a
    out.push(base >= 0x20 && base <= 0x7e ? base : 0x3f);
  }
  return out;
}

/** The text exactly as the PDF will show it (used by the preview so the two always match). */
export function displayText(input) {
  return encodeWinAnsi(input).map(c => String.fromCharCode(c >= 0x80 && c <= 0x9f ? WIN_TO_UNI.get(c) ?? 0x3f : c)).join('');
}

function widthOfCodes(codes, size, bold, tracking = 0, family = 'helv') {
  const f = familyOf(family);
  const table = bold ? f.bold : f.regular;
  let units = 0;
  for (const c of codes) units += c >= FIRST_CHAR && c <= LAST_CHAR ? table[c - FIRST_CHAR] || 556 : 556;
  return (units * size) / 1000 + (codes.length > 1 ? tracking * (codes.length - 1) : 0);
}

/** Width in points of a string set in Helvetica (or Times with family 'times'). */
export function textWidth(str, size, bold = false, tracking = 0, family = 'helv') {
  return widthOfCodes(encodeWinAnsi(str), size, bold, tracking, family);
}

/** Break text into lines no wider than maxWidth (honours line breaks, splits very long words). */
export function wrapText(str, size, bold, maxWidth, family = 'helv') {
  const lines = [];
  const fits = s => textWidth(s, size, bold, 0, family) <= maxWidth;
  for (const para of String(str ?? '').split(/\r?\n/)) {
    let line = '';
    for (let word of para.split(' ')) {
      if (!word) continue;
      const candidate = line ? `${line} ${word}` : word;
      if (fits(candidate)) { line = candidate; continue; }
      if (line) lines.push(line);
      while (!fits(word) && word.length > 1) {
        let i = 1;
        while (i < word.length - 1 && fits(word.slice(0, i + 1))) i++;
        lines.push(word.slice(0, i));
        word = word.slice(i);
      }
      line = word;
    }
    lines.push(line);
  }
  return lines;
}

/** Shorten text with an ellipsis so it fits maxWidth. */
export function fitText(str, size, bold, maxWidth, family = 'helv') {
  const s = String(str ?? '');
  if (textWidth(s, size, bold, 0, family) <= maxWidth) return s;
  let lo = 0, hi = s.length;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (textWidth(s.slice(0, mid) + '…', size, bold, 0, family) <= maxWidth) lo = mid; else hi = mid - 1;
  }
  return s.slice(0, lo).trimEnd() + '…';
}

// ---------------------------------------------------------------------------------------------
// Layout model

export class LayoutDoc {
  /**
   * width/height are the layout units. scale shrinks everything uniformly on output, so a page laid out
   * at A4 ÷ 0.8 prints on A4 at 80% size (smaller text, spacing and margins).
   */
  constructor({ width = A4.width, height = A4.height, scale = 1 } = {}) {
    this.width = width;
    this.height = height;
    this.scale = scale;
    this.pages = [];
    this.images = new Map();
    this.addPage();
  }
  addPage() {
    this.page = { ops: [] };
    this.pages.push(this.page);
    return this.page;
  }
  usePage(index) {
    this.page = this.pages[index];
  }
  /** image: { dataUrl: 'data:image/jpeg;base64,…', width, height } (pixels) */
  addImage(key, image) {
    if (image && typeof image.dataUrl === 'string' && image.width > 0 && image.height > 0) this.images.set(key, image);
  }
  hasImage(key) {
    return this.images.has(key);
  }
  /** y is the text baseline. Returns the width drawn. */
  text(str, x, y, o = {}) {
    const s = String(str ?? '');
    const op = {
      t: 'text', str: s, x, y, size: o.size ?? 10, bold: !!o.bold, color: o.color ?? '#000000',
      align: o.align ?? 'left', tracking: o.tracking ?? 0, family: o.family === 'times' ? 'times' : 'helv',
    };
    if (s) this.page.ops.push(op);
    return s ? textWidth(s, op.size, op.bold, op.tracking, op.family) : 0;
  }
  rect(x, y, w, h, o = {}) {
    if (!o.fill && !o.stroke) return;
    this.page.ops.push({ t: 'rect', x, y, w, h, fill: o.fill ?? null, stroke: o.stroke ?? null, lw: o.lineWidth ?? 1, r: o.radius ?? 0 });
  }
  line(x1, y1, x2, y2, o = {}) {
    this.page.ops.push({ t: 'line', x1, y1, x2, y2, color: o.color ?? '#000000', lw: o.width ?? 0.5, dash: o.dash ?? null });
  }
  image(key, x, y, w, h) {
    if (this.images.has(key)) this.page.ops.push({ t: 'image', key, x, y, w, h });
  }
}

// ---------------------------------------------------------------------------------------------
// PDF writer

const num = v => {
  const r = Math.round(v * 1000) / 1000;
  return Object.is(r, -0) ? '0' : String(r);
};
function hexToRgb(hex) {
  let h = String(hex || '#000').replace('#', '');
  if (h.length === 3) h = h.split('').map(c => c + c).join('');
  const n = parseInt(h, 16) || 0;
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
const pdfColor = hex => hexToRgb(hex).map(v => num(v / 255)).join(' ');

function pdfString(codes) {
  let s = '(';
  for (const c of codes) {
    if (c === 0x28 || c === 0x29 || c === 0x5c) s += '\\' + String.fromCharCode(c);
    else if (c < 0x20 || c > 0x7e) s += '\\' + c.toString(8).padStart(3, '0');
    else s += String.fromCharCode(c);
  }
  return s + ')';
}
/** Text string for the document info dictionary (UTF-16 when not plain ASCII). */
function pdfTextString(str) {
  const s = String(str ?? '');
  if (/^[\x20-\x7e]*$/.test(s)) return '(' + s.replace(/[\\()]/g, m => '\\' + m) + ')';
  let hex = 'FEFF';
  for (let i = 0; i < s.length; i++) hex += s.charCodeAt(i).toString(16).padStart(4, '0').toUpperCase();
  return `<${hex}>`;
}
function latin1Bytes(s) {
  const b = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) b[i] = s.charCodeAt(i) & 0xff;
  return b;
}
function base64ToBytes(b64) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
function roundedRectPath(x, y, w, h, r) {
  const k = 0.5523 * r;
  const x1 = x + w, y1 = y + h;
  return [
    `${num(x + r)} ${num(y)} m`,
    `${num(x1 - r)} ${num(y)} l`,
    `${num(x1 - r + k)} ${num(y)} ${num(x1)} ${num(y + r - k)} ${num(x1)} ${num(y + r)} c`,
    `${num(x1)} ${num(y1 - r)} l`,
    `${num(x1)} ${num(y1 - r + k)} ${num(x1 - r + k)} ${num(y1)} ${num(x1 - r)} ${num(y1)} c`,
    `${num(x + r)} ${num(y1)} l`,
    `${num(x + r - k)} ${num(y1)} ${num(x)} ${num(y1 - r + k)} ${num(x)} ${num(y1 - r)} c`,
    `${num(x)} ${num(y + r)} l`,
    `${num(x)} ${num(y + r - k)} ${num(x + r - k)} ${num(y)} ${num(x + r)} ${num(y)} c`,
    'h',
  ].join(' ');
}

function pageContent(page, H, imageNames) {
  const out = [];
  for (const op of page.ops) {
    if (op.t === 'text') {
      const codes = encodeWinAnsi(op.str);
      if (!codes.length) continue;
      const w = widthOfCodes(codes, op.size, op.bold, op.tracking, op.family);
      const x = op.align === 'right' ? op.x - w : op.align === 'center' ? op.x - w / 2 : op.x;
      out.push(`BT /${familyOf(op.family).pdf[op.bold ? 1 : 0]} ${num(op.size)} Tf ${pdfColor(op.color)} rg ${num(op.tracking)} Tc 1 0 0 1 ${num(x)} ${num(H - op.y)} Tm ${pdfString(codes)} Tj ET`);
    } else if (op.t === 'rect') {
      const y = H - op.y - op.h;
      const r = Math.max(0, Math.min(op.r, op.w / 2, op.h / 2));
      let s = 'q ';
      if (op.fill) s += `${pdfColor(op.fill)} rg `;
      if (op.stroke) s += `${pdfColor(op.stroke)} RG ${num(op.lw)} w `;
      s += r > 0 ? roundedRectPath(op.x, y, op.w, op.h, r) : `${num(op.x)} ${num(y)} ${num(op.w)} ${num(op.h)} re`;
      s += op.fill && op.stroke ? ' B Q' : op.fill ? ' f Q' : ' S Q';
      out.push(s);
    } else if (op.t === 'line') {
      const dash = op.dash ? `[${op.dash.map(num).join(' ')}] 0 d ` : '';
      out.push(`q ${pdfColor(op.color)} RG ${num(op.lw)} w ${dash}${num(op.x1)} ${num(H - op.y1)} m ${num(op.x2)} ${num(H - op.y2)} l S Q`);
    } else if (op.t === 'image') {
      const name = imageNames.get(op.key);
      if (name) out.push(`q ${num(op.w)} 0 0 ${num(op.h)} ${num(op.x)} ${num(H - op.y - op.h)} cm /${name} Do Q`);
    }
  }
  return out.join('\n');
}

function pdfDate(d = new Date()) {
  const p = n => String(n).padStart(2, '0');
  return `D:${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

/**
 * Serialise a LayoutDoc to PDF bytes, or several LayoutDocs into one PDF (each keeps its own page size and scale).
 * meta: { title, author }
 */
export function toPdf(docOrDocs, meta = {}) {
  const docs = Array.isArray(docOrDocs) ? docOrDocs : [docOrDocs];
  const objects = [];
  let next = 1;
  const alloc = () => next++;
  const set = (id, ...parts) => { objects[id] = parts; };

  const catalogId = alloc(), pagesId = alloc(), fontRegular = alloc(), fontBold = alloc(), infoId = alloc();
  const timesRegular = alloc(), timesBold = alloc();

  // Only JPEG images are embedded (the app converts logos to JPEG when they're added).
  // The same picture, such as your logo on every invoice, is stored once.
  const images = [];
  const byData = new Map();
  const namesPerDoc = docs.map(doc => {
    const names = new Map();
    for (const [key, img] of doc.images) {
      let im = byData.get(img.dataUrl);
      if (!im) {
        const m = /^data:image\/jpeg;base64,(.+)$/i.exec(img.dataUrl);
        if (!m) continue;
        im = { id: alloc(), name: `Im${images.length + 1}`, bytes: base64ToBytes(m[1]), img };
        images.push(im);
        byData.set(img.dataUrl, im);
      }
      names.set(key, im.name);
    }
    return names;
  });
  const pageIds = docs.flatMap(doc => doc.pages.map(() => ({ page: alloc(), content: alloc() })));

  set(catalogId, `<< /Type /Catalog /Pages ${pagesId} 0 R /ViewerPreferences << /DisplayDocTitle true >> >>`);
  set(pagesId, `<< /Type /Pages /Kids [${pageIds.map(p => `${p.page} 0 R`).join(' ')}] /Count ${pageIds.length} >>`);
  const font = (base, widths) => `<< /Type /Font /Subtype /Type1 /BaseFont /${base} /Encoding /WinAnsiEncoding /FirstChar ${FIRST_CHAR} /LastChar ${LAST_CHAR} /Widths [${widths.join(' ')}] >>`;
  set(fontRegular, font('Helvetica', HELVETICA));
  set(fontBold, font('Helvetica-Bold', HELVETICA_BOLD));
  set(timesRegular, font('Times-Roman', TIMES));
  set(timesBold, font('Times-Bold', TIMES_BOLD));
  set(infoId, `<< /Title ${pdfTextString(meta.title || 'Invoice')} /Author ${pdfTextString(meta.author || '')} /Creator (Invoices) /Producer (Invoices app) /CreationDate (${pdfDate()}) >>`);

  for (const im of images) {
    set(im.id,
      `<< /Type /XObject /Subtype /Image /Width ${im.img.width} /Height ${im.img.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${im.bytes.length} >>\nstream\n`,
      im.bytes,
      '\nendstream');
  }
  const xobjects = images.length ? `/XObject << ${images.map(i => `/${i.name} ${i.id} 0 R`).join(' ')} >> ` : '';

  let k = 0;
  docs.forEach((doc, d) => {
    const s = doc.scale || 1;
    doc.pages.forEach(page => {
      const ids = pageIds[k++];
      const body = pageContent(page, doc.height, namesPerDoc[d]);
      const content = latin1Bytes(s === 1 ? body : `q ${num(s)} 0 0 ${num(s)} 0 0 cm\n${body}\nQ`);
      set(ids.page, `<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 ${num(doc.width * s)} ${num(doc.height * s)}] /Resources << /Font << /F1 ${fontRegular} 0 R /F2 ${fontBold} 0 R /F3 ${timesRegular} 0 R /F4 ${timesBold} 0 R >> ${xobjects}/ProcSet [/PDF /Text /ImageC] >> /Contents ${ids.content} 0 R >>`);
      set(ids.content, `<< /Length ${content.length} >>\nstream\n`, content, '\nendstream');
    });
  });

  const chunks = [];
  let length = 0;
  const write = part => {
    const bytes = typeof part === 'string' ? latin1Bytes(part) : part;
    chunks.push(bytes);
    length += bytes.length;
  };
  write('%PDF-1.4\n');
  write(new Uint8Array([0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a]));
  const offsets = [];
  for (let id = 1; id < next; id++) {
    offsets[id] = length;
    write(`${id} 0 obj\n`);
    for (const part of objects[id]) write(part);
    write('\nendobj\n');
  }
  const xrefAt = length;
  let xref = `xref\n0 ${next}\n0000000000 65535 f \n`;
  for (let id = 1; id < next; id++) xref += `${String(offsets[id]).padStart(10, '0')} 00000 n \n`;
  write(xref);
  write(`trailer\n<< /Size ${next} /Root ${catalogId} 0 R /Info ${infoId} 0 R >>\nstartxref\n${xrefAt}\n%%EOF\n`);

  const out = new Uint8Array(length);
  let o = 0;
  for (const c of chunks) { out.set(c, o); o += c.length; }
  return out;
}

// ---------------------------------------------------------------------------------------------
// SVG preview

const r2 = v => Math.round(v * 100) / 100;
const xml = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export function toSvg(doc, index = 0) {
  const page = doc.pages[index];
  const out = [
    `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 ${doc.width} ${doc.height}" font-family="Helvetica, Arial, sans-serif" xml:space="preserve" role="img" aria-label="Invoice page ${index + 1} of ${doc.pages.length}">`,
    `<rect width="${doc.width}" height="${doc.height}" fill="#ffffff"/>`,
  ];
  for (const op of page.ops) {
    if (op.t === 'text') {
      let x = op.x, anchor = '';
      if (op.align !== 'left') {
        if (op.tracking) {
          const w = textWidth(op.str, op.size, op.bold, op.tracking, op.family);
          x = op.align === 'right' ? op.x - w : op.x - w / 2;
        } else {
          anchor = op.align === 'right' ? ' text-anchor="end"' : ' text-anchor="middle"';
        }
      }
      out.push(`<text x="${r2(x)}" y="${r2(op.y)}"${familyOf(op.family).svg} font-size="${op.size}"${op.bold ? ' font-weight="700"' : ''} fill="${op.color}"${anchor}${op.tracking ? ` letter-spacing="${op.tracking}"` : ''}>${xml(displayText(op.str))}</text>`);
    } else if (op.t === 'rect') {
      const r = Math.max(0, Math.min(op.r, op.w / 2, op.h / 2));
      out.push(`<rect x="${r2(op.x)}" y="${r2(op.y)}" width="${r2(op.w)}" height="${r2(op.h)}"${r ? ` rx="${r2(r)}"` : ''} fill="${op.fill || 'none'}"${op.stroke ? ` stroke="${op.stroke}" stroke-width="${op.lw}"` : ''}/>`);
    } else if (op.t === 'line') {
      out.push(`<line x1="${r2(op.x1)}" y1="${r2(op.y1)}" x2="${r2(op.x2)}" y2="${r2(op.y2)}" stroke="${op.color}" stroke-width="${op.lw}"${op.dash ? ` stroke-dasharray="${op.dash.join(' ')}"` : ''}/>`);
    } else if (op.t === 'image') {
      const img = doc.images.get(op.key);
      if (img) out.push(`<image x="${r2(op.x)}" y="${r2(op.y)}" width="${r2(op.w)}" height="${r2(op.h)}" preserveAspectRatio="none" href="${img.dataUrl}" xlink:href="${img.dataUrl}"/>`);
    }
  }
  out.push('</svg>');
  return out.join('');
}
