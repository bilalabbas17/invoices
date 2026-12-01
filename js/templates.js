// Invoice styles. Each one draws the same invoice data (see buildViewModel in invoice.js) onto A4 pages,
// so any invoice can be switched to any style. To add a style, write a render function and register it in TEMPLATES.

import { LayoutDoc, A4, textWidth, wrapText, fitText } from './pdf.js';

// Page size in layout units. Normally A4; when an invoice has to shrink to fit on one page, the layout
// uses a proportionally larger "page" that is then scaled down to A4 (see layout()).
let W = A4.width;
let H = A4.height;
const M = 50;            // side margins
const TOP = 50;
let FOOT_Y = H - 28;     // footer baseline
let LIMIT = H - 52;      // body content stays above this line (set per invoice: a two-line footer raises it)
let COMPACT = false;     // tighter table rows, tried when an invoice would otherwise run onto another page

const INK = '#1B2321';
const MUTED = '#5F6B68';
const FAINT = '#8E9A97';
const RULE = '#DDE3E1';
const RULE_DARK = '#C5CDCA';
const SOFT = '#F3F6F5';
const PAID = '#1E7F4E';
const WHITE = '#FFFFFF';
const BLACK = '#000000';

// ---------- shared helpers ----------

function hexToRgb(hex) {
  let h = String(hex || '#000').replace('#', '');
  if (h.length === 3) h = h.split('').map(c => c + c).join('');
  const n = parseInt(h, 16) || 0;
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
/** Blend colour a towards colour b by t (0–1). */
function mix(a, b, t) {
  const pa = hexToRgb(a), pb = hexToRgb(b);
  return '#' + pa.map((v, i) => Math.round(v + (pb[i] - v) * t).toString(16).padStart(2, '0')).join('');
}
function fitBox(w, h, maxW, maxH) {
  const s = Math.min(maxW / w, maxH / h);
  return { w: w * s, h: h * s };
}
function label(doc, text, x, y, color = FAINT) {
  doc.text(text.toUpperCase(), x, y, { size: 7.5, bold: true, color, tracking: 0.9 });
}
/** Draw wrapped lines starting at baseline y; returns the baseline after the last line. */
function para(doc, lines, x, y, o) {
  for (const line of lines) {
    for (const l of wrapText(line, o.size, o.bold, o.maxW, o.family)) {
      doc.text(l, x, y, { size: o.size, bold: o.bold, color: o.color, family: o.family, align: o.align });
      y += o.lineH;
    }
  }
  return y;
}
function paraHeight(lines, o) {
  return lines.reduce((n, line) => n + wrapText(line, o.size, o.bold, o.maxW, o.family).length, 0) * o.lineH;
}
function continuedHeader(doc, vm) {
  doc.text(fitText(vm.from.name, 10, true, 280), M, TOP + 10, { size: 10, bold: true, color: INK });
  doc.text(vm.continued || `${vm.labels?.doc || 'Invoice'} ${vm.number} (continued)`, W - M, TOP + 10, { size: 9, color: MUTED, align: 'right' });
  doc.line(M, TOP + 22, W - M, TOP + 22, { color: RULE, width: 0.6 });
  return TOP + 40;
}
/** Start a new page if a block of height h doesn't fit below y. Returns the y to draw at. */
function ensureSpace(doc, vm, y, h) {
  if (y + h <= LIMIT) return y;
  doc.addPage();
  return continuedHeader(doc, vm);
}
/**
 * Payment details (left) beside the totals (right). If both don't fit, the totals stay on this page
 * and the payment details move to the next one. Returns the y below the block.
 */
function placeSideBySide(doc, vm, y, leftH, rightH, drawLeft, drawRight, right) {
  // Space left in the right-hand column under the totals, for short notes.
  const free = top => (leftH - rightH - 24 >= 28 ? { x: right.x, y: top + rightH + 24, w: right.w, h: leftH - rightH - 24 } : null);
  if (y + Math.max(leftH, rightH) <= LIMIT) {
    drawRight(y);
    if (leftH) drawLeft(y);
    return { y: y + Math.max(leftH, rightH), free: free(y) };
  }
  if (y + rightH <= LIMIT) {
    drawRight(y);
    doc.addPage();
    const y2 = continuedHeader(doc, vm);
    if (leftH) drawLeft(y2);
    return { y: y2 + leftH, free: null };
  }
  doc.addPage();
  const y2 = continuedHeader(doc, vm);
  drawRight(y2);
  if (leftH) drawLeft(y2);
  return { y: y2 + Math.max(leftH, rightH), free: free(y2) };
}
/** Notes go full width below; if that would start a new page, they use the space under the totals when they fit there. */
function placeNotes(doc, vm, y, free, drawLabel, o) {
  if (!vm.notes) return y;
  const full = { ...o, maxW: W - 2 * M };
  const fullH = 16 + paraHeight([vm.notes], full);
  if (y + fullH > LIMIT && free) {
    const side = { ...o, maxW: free.w };
    if (16 + paraHeight([vm.notes], side) <= free.h) {
      drawLabel(free.x, free.y);
      para(doc, [vm.notes], free.x, free.y + 16, side);
      return y;
    }
  }
  y = ensureSpace(doc, vm, y, fullH);
  drawLabel(M, y);
  para(doc, [vm.notes], M, y + 16, full);
  return y + fullH + 14;
}
/** Small print (e.g. the UK late payment wording) at the end of the invoice. */
function placeTerms(doc, vm, y, drawLabel, family = 'helv', x = M) {
  if (!vm.terms) return y;
  const o = { size: 8, color: MUTED, lineH: 11, maxW: W - 2 * x, family };
  const h = 15 + paraHeight([vm.terms], o);
  y = ensureSpace(doc, vm, y, h);
  drawLabel(x, y);
  para(doc, [vm.terms], x, y + 15, o);
  return y + h;
}
/** Footer text: the company's legal details when it's a limited company, otherwise the business name. */
function footerLines(vm) {
  const width = W - 2 * M - 70;
  const lines = wrapText(vm.legal || vm.from.name, 7.5, false, width);
  return lines.length > 2 ? [lines[0], fitText(lines.slice(1).join(' '), 7.5, false, width)] : lines;
}
function footers(doc, vm, { rule = true, margin = M } = {}) {
  const n = doc.pages.length;
  const lines = footerLines(vm);
  const top = FOOT_Y - (lines.length - 1) * 9.5;
  doc.pages.forEach((_, i) => {
    doc.usePage(i);
    if (rule) doc.line(margin, top - 12, W - margin, top - 12, { color: RULE, width: 0.5 });
    lines.forEach((l, k) => doc.text(l, margin, top + k * 9.5, { size: 7.5, color: FAINT }));
    if (n > 1) doc.text(`Page ${i + 1} of ${n}`, W - margin, FOOT_Y, { size: 7.5, color: FAINT, align: 'right' });
  });
}
function paidBadge(doc, vm, right, y, color = PAID) {
  const text = `PAID ${vm.paid}`.toUpperCase();
  const w = textWidth(text, 8, true, 0.8) + 18;
  doc.rect(right - w, y, w, 19, { stroke: color, lineWidth: 1.1, radius: 9.5 });
  doc.text(text, right - w / 2, y + 12.6, { size: 8, bold: true, color, align: 'center', tracking: 0.8 });
  return y + 19;
}
/** Label on the left, value right-aligned, without the two ever overlapping. */
function detailRow(doc, k, v, x, right, y, o = {}) {
  const size = o.size ?? 9.5, family = o.family;
  doc.text(k, x, y, { size: o.labelSize ?? size, color: MUTED, family });
  const room = right - x - textWidth(k, o.labelSize ?? size, false, 0, family) - 10;
  doc.text(fitText(v, size, true, room, family), right, y, { size, bold: true, color: INK, align: 'right', family });
}

// ---------- line items table (shared, with page breaks) ----------

function tableColumns(vm, x, width) {
  const gap = 10;
  const { date: showDate, vat: showVat } = vm.columns;
  const dateW = 60, qtyW = 34, rateW = 64, vatW = 32, amountW = 72;
  const fixed = (showDate ? dateW + gap : 0) + qtyW + rateW + (showVat ? vatW + gap : 0) + amountW + gap * 3;
  const cols = [];
  let cx = x;
  const add = (key, title, w, align) => { cols.push({ key, title, x: cx, w, align }); cx += w + gap; };
  if (showDate) add('date', 'Date', dateW, 'left');
  add('description', 'Description', width - fixed, 'left');
  add('qty', vm.columns.qtyLabel, qtyW, 'right');
  add('rate', 'Rate', rateW, 'right');
  if (showVat) add('vat', 'VAT', vatW, 'right'); // HMRC: show the VAT rate for each line
  add('amount', showVat ? 'Net' : 'Amount', amountW, 'right');
  return cols;
}
const colX = c => (c.align === 'right' ? c.x + c.w : c.x);

/**
 * Draws the rows, starting new pages as needed. A style (st) sets sizes and draws its own header; it can also
 * supply its own columns, cell text, per-row borders (row) or rules between rows (separator), and a font family.
 */
function drawTable(doc, vm, y, st) {
  const family = st.family || 'helv';
  const ink = st.ink || INK;
  const cols = (st.columns || tableColumns)(vm, M + st.inset, W - 2 * M - 2 * st.inset);
  const desc = cols.find(c => c.key === 'description');
  const cell = st.cell || ((row, key) => row[key]);
  const header = yy => { st.header(doc, cols, yy); return yy + st.headerH; };
  y = header(y);
  const rows = vm.rows.length ? vm.rows : [{ description: 'No work added yet', empty: true }];
  const padY = COMPACT ? Math.min(3.5, st.padY) : st.padY;
  const lineH = COMPACT ? Math.min(st.lineH, st.size * 1.27) : st.lineH;
  rows.forEach((row, i) => {
    const dl = wrapText(cell(row, 'description') || ' ', st.size, false, desc.w, family);
    const tl = row.detail ? wrapText(row.detail, st.detailSize, false, desc.w, family) : [];
    const h = padY * 2 + dl.length * lineH + tl.length * st.detailLineH;
    if (y + h > LIMIT) {
      doc.addPage();
      y = header(continuedHeader(doc, vm));
    }
    const by = y + padY + lineH * 0.72;
    dl.forEach((l, k) => doc.text(l, desc.x, by + k * lineH, { size: st.size, color: row.empty ? FAINT : ink, family }));
    tl.forEach((l, k) => doc.text(l, desc.x, by + (dl.length - 1) * lineH + (k + 1) * st.detailLineH, { size: st.detailSize, color: MUTED, family }));
    for (const c of cols) {
      if (c.key === 'description') continue;
      const v = cell(row, c.key);
      if (!v) continue;
      const bold = c.key === 'amount' && st.boldAmount;
      doc.text(fitText(v, st.size, bold, c.w, family), colX(c), by, { size: st.size, bold, color: c.key === 'date' ? (st.dateColor || MUTED) : ink, align: c.align, family });
    }
    st.row?.(doc, cols, y, h);
    y += h;
    st.separator?.(doc, y, i === rows.length - 1);
  });
  return y;
}

const ROWS = { size: 9.5, lineH: 12.5, detailSize: 8.5, detailLineH: 11.5 };

// Bank details are never shortened (the payee name has to match exactly), so long values wrap.
function bankRows(vm, valueW, size = 9, family = 'helv') {
  return vm.bank.map(([k, v]) => ({ k, lines: wrapText(v, size, true, valueW, family) }));
}
const bankLineCount = rows => rows.reduce((n, r) => n + r.lines.length, 0);
/** Draws label/value rows from baseline y; returns the baseline after the last line. */
function drawBankRows(doc, rows, x, valueX, y, lineH, labelSize = 9, valueSize = 9, family = 'helv') {
  for (const r of rows) {
    doc.text(r.k, x, y, { size: labelSize, color: MUTED, family });
    r.lines.forEach((l, i) => doc.text(l, valueX, y + i * lineH, { size: valueSize, bold: true, color: INK, family }));
    y += r.lines.length * lineH;
  }
  return y;
}

// ---------- Bilal ----------
// The default style, in the layout of a plain Word invoice: name and address on the right, "Invoice To" on the left, the dates
// the invoice covers, a gridded Date / Description / Unit Price table, an underlined total, and the bank details
// under "Notes". Plain black text and one-inch margins.

const BL = 72;

function gridRow(doc, cols, y, h) {
  const first = cols[0], last = cols[cols.length - 1];
  doc.rect(first.bx, y, last.bx + last.bw - first.bx, h, { stroke: BLACK, lineWidth: 0.6 });
  for (const c of cols.slice(1)) doc.line(c.bx, y, c.bx, y + h, { color: BLACK, width: 0.6 });
}
const BILAL_TABLE = {
  inset: BL - M, size: 12, lineH: 15, detailSize: 10, detailLineH: 13, padY: 5, headerH: 25,
  boldAmount: false, ink: BLACK, dateColor: BLACK,
  columns(vm, x, width) {
    const dateW = vm.columns.date ? 86 : 0, vatW = vm.columns.vat ? 52 : 0, amountW = 118;
    const cols = [];
    let bx = x;
    const add = (key, title, bw, align) => { cols.push({ key, title, bx, bw, x: bx + 6, w: bw - 12, align }); bx += bw; };
    if (dateW) add('date', 'Date', dateW, 'left');
    add('description', 'Description', width - dateW - vatW - amountW, 'left');
    if (vatW) add('vat', 'VAT', vatW, 'right');
    add('amountPlain', 'Unit Price (£)', amountW, 'right');
    return cols;
  },
  cell(row, key) {
    if (key === 'description') return row.qtyNote ? `${row.description} (${row.qtyNote})` : row.description;
    return row[key];
  },
  header(doc, cols, y) {
    for (const c of cols) doc.text(c.title, c.x, y + 17, { size: 12, bold: true, color: BLACK });
    gridRow(doc, cols, y, 25);
  },
  row: gridRow,
};

function bilal(doc, vm) {
  const L = BL, R = W - BL, size = 12, lh = 15;
  const t = (s, x, y, o = {}) => doc.text(s, x, y, { size, color: BLACK, ...o });
  const block = (lines, x, y, align, maxW) => {
    for (const line of lines) for (const l of wrapText(line, size, false, maxW)) { t(l, x, y, { align }); y += lh; }
    return y;
  };

  let y = BL + 12;
  let logoBottom = 0;
  if (vm.logo) {
    const b = fitBox(vm.logo.width, vm.logo.height, 150, 50);
    doc.image('logo', L, BL - 4, b.w, b.h);
    logoBottom = BL - 4 + b.h + 16;
  }
  y = Math.max(block(vm.sender.lines, R, y, 'right', 260), logoBottom) + 16;
  y = block([`${vm.labels.toTitle} ${vm.to.name}`, ...vm.to.lines], L, y, 'left', 300) + 2;
  const facts = [`Issue Date: ${vm.issueDate}`, `${vm.labels.numberLabel}: ${vm.number}`];
  if (vm.credit?.invoiceNumber) facts.push(`For Invoice: ${vm.credit.invoiceNumber}`);
  if (vm.reference) facts.push(`Reference: ${vm.reference}`);
  if (vm.paid) facts.push(`Paid: ${vm.paid}`);
  y = block(facts, R, y, 'right', 260) + 18;
  if (vm.credit?.invoiceNumber) {
    t(`Credit for invoice ${vm.credit.invoiceNumber}${vm.credit.invoiceDate ? ` dated ${vm.credit.invoiceDate}` : ''}:`, L, y);
    y += 10;
  } else if (vm.period) {
    t(`Invoice for dates ${vm.period.from} to ${vm.period.to}:`, L, y);
    y += 10;
  } else {
    y -= 4;
  }
  y = drawTable(doc, vm, y, BILAL_TABLE);

  // Total on the right, underlined, with the VAT breakdown above it when VAT is charged.
  const above = vm.vat ? [`Net Total: ${vm.subtotalShort}`, `${vm.vat.label}: ${vm.vatShort}`] : [];
  y = ensureSpace(doc, vm, y + 22, above.length * lh + 8) ;
  for (const l of above) { t(l, R, y, { align: 'right' }); y += lh; }
  const total = `${vm.labels.totalTitle}: ${vm.totalShort}`;
  t(total, R, y, { align: 'right' });
  doc.line(R - textWidth(total, size), y + 2.5, R, y + 2.5, { color: BLACK, width: 0.8 });
  y += 32;

  // Notes, then how to pay.
  const notes = [];
  if (vm.notes) notes.push([vm.notes, false, 6]);
  const bi = vm.bankInfo;
  if (bi) {
    notes.push(['Invoice to be paid to the following account:', false, 8]);
    if (bi.bankName) notes.push([`Bank Name: ${bi.bankName}`, false, 8]);
    let first = true;
    for (const [k, v] of [['Account Name', bi.accountName], ['Account Number', bi.accountNumber], ['Sort Code', bi.sortCodeSpaced], ['Roll Number', bi.rollNumber], ['Payment Reference', vm.number]]) {
      if (!v) continue;
      notes.push([`${k}: ${v}`, false, first ? 8 : 0]);
      first = false;
    }
  }
  if (notes.length) {
    const lines = [[`${vm.labels.notes}:`, true, 0], ...notes].flatMap(([text, bold, gap]) =>
      wrapText(text, size, bold, R - L).map((l, i) => [l, bold, i === 0 ? gap : 0]));
    y = ensureSpace(doc, vm, y, lines.reduce((s, [, , gap]) => s + gap + lh, 0));
    for (const [l, bold, gap] of lines) { y += gap; t(l, L, y, { bold }); y += lh; }
  }
  placeTerms(doc, vm, y + 12, (x, yy) => doc.text('Terms:', x, yy, { size: 9, bold: true, color: BLACK }), 'helv', L);
  if (vm.legal || doc.pages.length > 1) footers(doc, vm, { rule: false, margin: L });
}

// ---------- Classic ----------

const CLASSIC_TABLE = {
  ...ROWS, inset: 10, padY: 6.5, headerH: 26, boldAmount: false,
  header(doc, cols, y) {
    doc.rect(M, y, W - 2 * M, 22, { fill: SOFT, radius: 3 });
    for (const c of cols) doc.text(c.title.toUpperCase(), colX(c), y + 14.2, { size: 7.5, bold: true, color: MUTED, tracking: 0.6, align: c.align });
  },
  separator(doc, y, last) {
    doc.line(M, y, W - M, y, last ? { color: RULE_DARK, width: 0.8 } : { color: RULE, width: 0.5 });
  },
};

const CLASSIC_PAY = { pad: 14, valueOffset: 94 };
function paymentBoxHeight(vm, w) {
  if (!vm.bank.length) return 0;
  return 38 + bankLineCount(bankRows(vm, w - CLASSIC_PAY.valueOffset - CLASSIC_PAY.pad)) * 14;
}
function drawPaymentBox(doc, vm, x, y, w) {
  const rows = bankRows(vm, w - CLASSIC_PAY.valueOffset - CLASSIC_PAY.pad);
  doc.rect(x, y, w, paymentBoxHeight(vm, w), { fill: SOFT, radius: 4 });
  label(doc, 'Payment details', x + CLASSIC_PAY.pad, y + 20);
  drawBankRows(doc, rows, x + CLASSIC_PAY.pad, x + CLASSIC_PAY.valueOffset, y + 37, 14);
}

function classic(doc, vm) {
  const accent = vm.accent;
  let left;
  if (vm.logo) {
    const b = fitBox(vm.logo.width, vm.logo.height, 180, 60);
    doc.image('logo', M, TOP, b.w, b.h);
    left = TOP + b.h + 20;
    doc.text(fitText(vm.from.name, 11, true, 280), M, left, { size: 11, bold: true, color: INK });
    left += 15;
  } else {
    const nameLines = wrapText(vm.from.name, 19, true, 290).slice(0, 2);
    nameLines.forEach((l, i) => doc.text(l, M, TOP + 17 + i * 23, { size: 19, bold: true, color: INK }));
    left = TOP + 17 + (nameLines.length - 1) * 23 + 19;
  }
  left = para(doc, vm.from.lines, M, left, { size: 9, color: MUTED, lineH: 12.5, maxW: 280 });

  doc.text(vm.title, W - M, TOP + 22, { size: vm.kind === 'credit' ? 20 : 26, bold: true, color: accent, align: 'right', tracking: 2 });
  doc.text(vm.number, W - M, TOP + 42, { size: 11, color: MUTED, align: 'right' });
  let right = TOP + 50;
  if (vm.paid) right = paidBadge(doc, vm, W - M, right + 6) + 2;

  let y = Math.max(left, right) + 12;
  doc.line(M, y, W - M, y, { color: RULE, width: 0.75 });
  y += 26;

  const top = y;
  label(doc, vm.labels.to, M, top);
  let by = para(doc, [vm.to.name], M, top + 17, { size: 11, bold: true, color: INK, lineH: 14, maxW: 260 });
  by = para(doc, vm.to.lines, M, by + 1, { size: 9.5, color: MUTED, lineH: 13, maxW: 260 });

  const lx = W - M - 220;
  label(doc, 'Details', lx, top);
  let my = top + 17;
  for (const [k, v] of vm.details) {
    detailRow(doc, k, v, lx, W - M, my);
    my += 15;
  }
  y = Math.max(by, my) + 16;

  y = drawTable(doc, vm, y, CLASSIC_TABLE);

  // Payment details on the left, totals on the right.
  y += 18;
  const payW = 262, totW = 200, tx = W - M - totW;
  const drawTotals = top => {
    let ty = top + 12;
    if (vm.vat) {
      doc.text('Net total', tx, ty, { size: 9.5, color: MUTED });
      doc.text(vm.subtotal, W - M, ty, { size: 9.5, color: INK, align: 'right' });
      ty += 17;
      doc.text(vm.vat.label, tx, ty, { size: 9.5, color: MUTED });
      doc.text(vm.vat.amount, W - M, ty, { size: 9.5, color: INK, align: 'right' });
      ty += 12;
      doc.line(tx, ty, W - M, ty, { color: RULE_DARK, width: 0.8 });
      ty += 21;
    } else {
      ty += 8;
    }
    doc.text(vm.labels.total, tx, ty, { size: 11, bold: true, color: INK });
    doc.text(vm.total, W - M, ty, { size: 15, bold: true, color: accent, align: 'right' });
  };
  const block = placeSideBySide(doc, vm, y, paymentBoxHeight(vm, payW), vm.vat ? 74 : 34,
    top => drawPaymentBox(doc, vm, M, top, payW), drawTotals, { x: tx, w: totW });
  y = placeNotes(doc, vm, block.y + (COMPACT ? 16 : 22), block.free, (x, yy) => label(doc, vm.labels.notes, x, yy), { size: 9, color: MUTED, lineH: 12.5 });
  placeTerms(doc, vm, y, (x, yy) => label(doc, 'Terms', x, yy));
  footers(doc, vm);
}

// ---------- Modern ----------

function modernTable(accent) {
  return {
    ...ROWS, inset: 0, padY: 7, headerH: 24, boldAmount: true,
    header(doc, cols, y) {
      for (const c of cols) doc.text(c.title.toUpperCase(), colX(c), y + 12, { size: 7.5, bold: true, color: accent, tracking: 0.8, align: c.align });
      doc.line(M, y + 19, W - M, y + 19, { color: accent, width: 1.5 });
    },
    separator(doc, y, last) {
      doc.line(M, y, W - M, y, last ? { color: RULE_DARK, width: 0.8 } : { color: RULE, width: 0.5 });
    },
  };
}

function modern(doc, vm) {
  const accent = vm.accent;
  const tint = mix(accent, WHITE, 0.74);
  const soft = mix(accent, WHITE, 0.91);
  const BAND = COMPACT ? 104 : 120;
  const lift = COMPACT ? 8 : 0;

  doc.rect(0, 0, W, BAND, { fill: accent });
  if (vm.logo) {
    const b = fitBox(vm.logo.width, vm.logo.height, 150, 48);
    const pad = 9, chipH = b.h + pad * 2, chipY = (BAND - chipH) / 2;
    doc.rect(M, chipY, b.w + pad * 2, chipH, { fill: WHITE, radius: 6 });
    doc.image('logo', M + pad, chipY + pad, b.w, b.h);
  } else {
    const nameLines = wrapText(vm.from.name, 21, true, 290).slice(0, 2);
    const startY = (nameLines.length === 2 ? 56 : 68) - lift;
    nameLines.forEach((l, i) => doc.text(l, M, startY + i * 25, { size: 21, bold: true, color: WHITE }));
  }
  doc.text(vm.title, W - M, 64 - lift, { size: vm.kind === 'credit' ? 20 : 26, bold: true, color: WHITE, align: 'right', tracking: 3 });
  doc.text(vm.number, W - M, 83 - lift, { size: 11, color: tint, align: 'right' });
  if (vm.paid) paidBadge(doc, vm, W - M, 91 - lift, WHITE);

  // From / Invoice to / Details
  let y = BAND + (COMPACT ? 26 : 32);
  const gap = 22, cw = (W - 2 * M - 2 * gap) / 3;
  const cx = [M, M + cw + gap, M + 2 * (cw + gap)];
  label(doc, 'From', cx[0], y, accent);
  label(doc, vm.labels.to, cx[1], y, accent);
  label(doc, 'Details', cx[2], y, accent);
  const nameO = { size: 10, bold: true, color: INK, lineH: 13, maxW: cw };
  const lineO = { size: 8.5, color: MUTED, lineH: 12, maxW: cw };
  let a = para(doc, [vm.from.name], cx[0], y + 17, nameO);
  a = para(doc, vm.from.lines, cx[0], a, lineO);
  let b = para(doc, [vm.to.name], cx[1], y + 17, nameO);
  b = para(doc, vm.to.lines, cx[1], b, lineO);
  let c = y + 17;
  for (const [k, v] of vm.details) {
    detailRow(doc, k, v, cx[2], cx[2] + cw, c, { size: 8.5 });
    c += 13;
  }
  y = Math.max(a, b, c) + 14;

  // Amount due strip
  const stripH = COMPACT ? 48 : 54, s = COMPACT ? -3 : 0;
  doc.rect(M, y, W - 2 * M, stripH, { fill: soft, radius: 8 });
  label(doc, vm.labels.amount, M + 18, y + 20 + s, accent);
  doc.text(vm.total, M + 18, y + 42 + s * 1.3, { size: 20, bold: true, color: INK });
  doc.text(vm.credit ? `For invoice ${vm.credit.invoiceNumber}` : vm.paid ? `Paid ${vm.paid}` : `Due ${vm.dueDate}`, W - M - 18, y + 32 + s, { size: 10.5, bold: true, color: vm.paid ? PAID : accent, align: 'right' });
  y += stripH + (COMPACT ? 16 : 22);

  y = drawTable(doc, vm, y, modernTable(accent));

  // Payment details (left) and totals (right)
  y += 16;
  const totW = 220, tx = W - M - totW;
  const payW = W - 2 * M - totW - 20, payPad = 16, payValueX = 94;
  const rows = bankRows(vm, payW - payValueX - payPad);
  const payH = vm.bank.length ? 44 + bankLineCount(rows) * 15 : 0;
  const drawTotals = top => {
    if (vm.vat) {
      let ty = top + 12;
      for (const [k, v] of [['Net total', vm.subtotal], [vm.vat.label, vm.vat.amount]]) {
        doc.text(k, tx + 14, ty, { size: 9.5, color: MUTED });
        doc.text(v, W - M - 14, ty, { size: 9.5, color: INK, align: 'right' });
        ty += 17;
      }
    }
    const pillTop = vm.vat ? top + 40 : top;
    doc.rect(tx, pillTop, totW, 30, { fill: accent, radius: 6 });
    doc.text(vm.labels.total, tx + 14, pillTop + 19, { size: 10, bold: true, color: WHITE });
    doc.text(vm.total, W - M - 14, pillTop + 19.5, { size: 12.5, bold: true, color: WHITE, align: 'right' });
  };
  const drawPayment = top => {
    doc.rect(M, top, payW, payH, { fill: soft, radius: 8 });
    label(doc, 'Payment details', M + payPad, top + 22, accent);
    drawBankRows(doc, rows, M + payPad, M + payValueX, top + 42, 15, 8.5, 9);
  };
  const block = placeSideBySide(doc, vm, y, payH, (vm.vat ? 40 : 0) + 30, drawPayment, drawTotals, { x: tx, w: totW });
  y = placeNotes(doc, vm, block.y + (COMPACT ? 16 : 22), block.free, (x, yy) => label(doc, vm.labels.notes, x, yy, accent), { size: 9, color: MUTED, lineH: 12.5 });
  placeTerms(doc, vm, y, (x, yy) => label(doc, 'Terms', x, yy, accent));
  footers(doc, vm);
}

// ---------- Minimal ----------

const MINIMAL_TABLE = {
  ...ROWS, inset: 0, padY: 6.5, headerH: 22, boldAmount: false,
  header(doc, cols, y) {
    doc.line(M, y, W - M, y, { color: INK, width: 0.8 });
    for (const c of cols) doc.text(c.title, colX(c), y + 14, { size: 8, color: FAINT, align: c.align });
    doc.line(M, y + 21, W - M, y + 21, { color: RULE, width: 0.5 });
  },
  separator(doc, y, last) {
    doc.line(M, y, W - M, y, last ? { color: INK, width: 0.8 } : { color: RULE, width: 0.5 });
  },
};

function minimal(doc, vm) {
  const small = (text, x, y) => doc.text(text, x, y, { size: 8, color: FAINT });
  let left;
  if (vm.logo) {
    const b = fitBox(vm.logo.width, vm.logo.height, 160, 48);
    doc.image('logo', M, TOP, b.w, b.h);
    left = TOP + b.h + 20;
  } else {
    left = TOP + 12;
  }
  const nameLines = wrapText(vm.from.name, 13, true, 280).slice(0, 2);
  nameLines.forEach((l, i) => doc.text(l, M, left + i * 16, { size: 13, bold: true, color: INK }));
  left += (nameLines.length - 1) * 16 + 15;
  left = para(doc, vm.from.lines, M, left, { size: 8.5, color: MUTED, lineH: 12, maxW: 280 });

  doc.text(vm.labels.doc, W - M, TOP + 12, { size: 12, color: MUTED, align: 'right' });
  doc.text(vm.number, W - M, TOP + 31, { size: 17, bold: true, color: INK, align: 'right' });
  let right = TOP + 38;
  if (vm.paid) right = paidBadge(doc, vm, W - M, right + 6, INK) + 2;

  let y = Math.max(left, right) + 24;
  const cols = [{ x: M, w: 215 }, { x: M + 235, w: 82 }, { x: M + 330, w: 82 }, { x: M + 425, w: W - 2 * M - 425 }];
  small(vm.labels.to, cols[0].x, y);
  let a = para(doc, [vm.to.name], cols[0].x, y + 15, { size: 9.5, bold: true, color: INK, lineH: 12.5, maxW: cols[0].w });
  a = para(doc, vm.to.lines, cols[0].x, a, { size: 8.5, color: MUTED, lineH: 12, maxW: cols[0].w });
  const facts = vm.credit ? [['Date', vm.issueDate], ['For invoice', vm.credit.invoiceNumber], ['Reference', vm.reference]]
    : [['Invoice date', vm.issueDate], ['Due date', vm.dueDate], ['Reference', vm.reference]];
  facts.forEach(([k, v], i) => {
    if (!v) return;
    const c = cols[i + 1];
    small(k, c.x, y);
    doc.text(fitText(v, 9.5, false, c.w), c.x, y + 15, { size: 9.5, color: INK });
  });
  y = Math.max(a, y + 28) + 18;

  y = drawTable(doc, vm, y, MINIMAL_TABLE);

  // Payment details (left) and totals (right)
  y += 10;
  const totH = vm.vat ? 66 : 24;
  const rows = bankRows(vm, 160);
  const payH = vm.bank.length ? 26 + bankLineCount(rows) * 13 : 0;
  const tx = W - M - 200;
  const drawTotals = top => {
    let ty = top + 14;
    if (vm.vat) {
      doc.text('Net total', tx, ty, { size: 9.5, color: MUTED });
      doc.text(vm.subtotal, W - M, ty, { size: 9.5, color: INK, align: 'right' });
      ty += 17;
      doc.text(vm.vat.label, tx, ty, { size: 9.5, color: MUTED });
      doc.text(vm.vat.amount, W - M, ty, { size: 9.5, color: INK, align: 'right' });
      ty += 10;
      doc.line(tx, ty, W - M, ty, { color: RULE, width: 0.5 });
      ty += 18;
    }
    doc.text(vm.labels.total, tx, ty, { size: 10.5, bold: true, color: INK });
    doc.text(vm.total, W - M, ty, { size: 13, bold: true, color: INK, align: 'right' });
  };
  const drawPayment = top => {
    small('Payment details', M, top + 14);
    drawBankRows(doc, rows, M, M + 80, top + 30, 13, 8.5, 9);
  };
  const block = placeSideBySide(doc, vm, y, payH, totH, drawPayment, drawTotals, { x: tx, w: 200 });
  y = placeNotes(doc, vm, block.y + (COMPACT ? 18 : 24), block.free, (x, yy) => small(vm.labels.notes, x, yy), { size: 9, color: MUTED, lineH: 12.5 });
  placeTerms(doc, vm, y, (x, yy) => small('Terms', x, yy));
  footers(doc, vm, { rule: false });
}

// ---------- Elegant ----------
// Serif lettering (Times): a centred letterhead with a double rule, quiet small-capital labels.

function elegantTable(accent) {
  return {
    size: 10, lineH: 13, detailSize: 8.5, detailLineH: 11.5, inset: 0, padY: 6.5, headerH: 24, boldAmount: false, family: 'times',
    header(doc, cols, y) {
      for (const c of cols) doc.text(c.title.toUpperCase(), colX(c), y + 13, { size: 7.5, color: MUTED, tracking: 1.2, align: c.align, family: 'times' });
      doc.line(M, y + 19, W - M, y + 19, { color: accent, width: 0.8 });
    },
    separator(doc, y, last) {
      doc.line(M, y, W - M, y, last ? { color: INK, width: 0.6 } : { color: RULE, width: 0.4 });
    },
  };
}

function elegant(doc, vm) {
  const accent = vm.accent;
  const serif = 'times';
  const st = (s, x, y, o) => doc.text(s, x, y, { family: serif, color: INK, ...o });
  let y = TOP + 6;
  if (vm.logo) {
    const b = fitBox(vm.logo.width, vm.logo.height, 130, 42);
    doc.image('logo', (W - b.w) / 2, y - 6, b.w, b.h);
    y += b.h + 14;
  }
  y += 16;
  const nameLines = wrapText(vm.from.name, 23, true, W - 2 * M, serif).slice(0, 2);
  nameLines.forEach((l, i) => st(l, W / 2, y + i * 27, { size: 23, bold: true, align: 'center' }));
  y += (nameLines.length - 1) * 27 + 17;
  if (vm.from.lines.length) {
    y = para(doc, [vm.from.lines.join('  ·  ')], W / 2, y, { size: 9.5, color: MUTED, lineH: 12.5, maxW: W - 2 * M - 30, family: serif, align: 'center' });
  }
  y += 2;
  doc.line(M, y, W - M, y, { color: accent, width: 1.2 });
  doc.line(M, y + 3, W - M, y + 3, { color: accent, width: 0.4 });
  y += 30;

  const top = y;
  st(vm.labels.to, M, top, { size: 9.5, color: FAINT });
  let a = para(doc, [vm.to.name], M, top + 18, { size: 12.5, bold: true, color: INK, lineH: 15, maxW: 250, family: serif });
  a = para(doc, vm.to.lines, M, a, { size: 10, color: MUTED, lineH: 13, maxW: 250, family: serif });
  st(vm.title, W - M, top + 4, { size: 17, color: accent, align: 'right', tracking: 4 });
  let b = top + 24;
  for (const [k, v] of vm.details) {
    detailRow(doc, k, v, W - M - 210, W - M, b, { size: 10, labelSize: 9.5, family: serif });
    b += 14.5;
  }
  if (vm.paid) b = paidBadge(doc, vm, W - M, b + 2) + 4;
  y = Math.max(a, b) + 20;

  y = drawTable(doc, vm, y, elegantTable(accent));

  y += 16;
  const totW = 210, tx = W - M - totW, payW = 240;
  const rows = bankRows(vm, payW - 96, 10, serif);
  const payH = vm.bank.length ? 26 + bankLineCount(rows) * 14 : 0;
  const drawTotals = topY => {
    let ty = topY + 14;
    if (vm.vat) {
      for (const [k, v] of [['Net total', vm.subtotal], [vm.vat.label, vm.vat.amount]]) {
        st(k, tx, ty, { size: 10.5, color: MUTED });
        st(v, W - M, ty, { size: 10.5, align: 'right' });
        ty += 17;
      }
    }
    doc.line(tx, ty - 6, W - M, ty - 6, { color: INK, width: 0.6 });
    doc.line(tx, ty - 3.5, W - M, ty - 3.5, { color: INK, width: 0.6 });
    ty += 12;
    st(vm.labels.total, tx, ty, { size: 12, bold: true });
    st(vm.total, W - M, ty, { size: 15, bold: true, color: accent, align: 'right' });
  };
  const drawPayment = topY => {
    st('Payment details', M, topY + 14, { size: 9.5, color: FAINT });
    drawBankRows(doc, rows, M, M + 96, topY + 30, 14, 9.5, 10, serif);
  };
  const block = placeSideBySide(doc, vm, y, payH, vm.vat ? 66 : 32, drawPayment, drawTotals, { x: tx, w: totW });
  const serifLabel = text => (x, yy) => st(text, x, yy, { size: 9.5, color: FAINT });
  y = placeNotes(doc, vm, block.y + (COMPACT ? 16 : 22), block.free, serifLabel(vm.labels.notes), { size: 10, color: MUTED, lineH: 13, family: serif });
  placeTerms(doc, vm, y, serifLabel('Terms'), serif);
  footers(doc, vm);
}

// ---------- Boxed ----------
// Everything in clear boxes, like a printed invoice pad, with the payment details near the top.

function boxedTable(accent, soft) {
  const grid = (doc, cols, y, h) => {
    doc.rect(M, y, W - 2 * M, h, { stroke: RULE_DARK, lineWidth: 0.7 });
    for (const c of cols.slice(1)) doc.line(c.x - 5, y, c.x - 5, y + h, { color: RULE_DARK, width: 0.7 });
  };
  return {
    ...ROWS, inset: 8, padY: 6, headerH: 22, boldAmount: true,
    header(doc, cols, y) {
      doc.rect(M, y, W - 2 * M, 22, { fill: soft });
      for (const c of cols) doc.text(c.title.toUpperCase(), colX(c), y + 14.2, { size: 7.5, bold: true, color: accent, tracking: 0.6, align: c.align });
      grid(doc, cols, y, 22);
    },
    row: grid,
  };
}

function boxed(doc, vm) {
  const accent = vm.accent, soft = mix(accent, WHITE, 0.9), border = RULE_DARK;
  const boxW = 210, bx = W - M - boxW;

  let left;
  if (vm.logo) {
    const b = fitBox(vm.logo.width, vm.logo.height, 170, 54);
    doc.image('logo', M, TOP, b.w, b.h);
    left = TOP + b.h + 18;
    doc.text(fitText(vm.from.name, 11, true, 260), M, left, { size: 11, bold: true, color: INK });
    left += 14;
  } else {
    const nameLines = wrapText(vm.from.name, 17, true, 260).slice(0, 2);
    nameLines.forEach((l, i) => doc.text(l, M, TOP + 15 + i * 20, { size: 17, bold: true, color: INK }));
    left = TOP + 15 + (nameLines.length - 1) * 20 + 17;
  }
  left = para(doc, vm.from.lines, M, left, { size: 9, color: MUTED, lineH: 12.5, maxW: 250 });

  doc.rect(bx, TOP, boxW, 34, { fill: accent });
  doc.text(vm.title, bx + boxW / 2, TOP + 23, { size: vm.kind === 'credit' ? 15 : 17, bold: true, color: WHITE, align: 'center', tracking: 2.5 });
  let ry = TOP + 34;
  const rowH = 19;
  doc.rect(bx, ry, boxW, vm.details.length * rowH, { stroke: border, lineWidth: 0.7 });
  vm.details.forEach(([k, v], i) => {
    const yy = ry + i * rowH;
    if (i) doc.line(bx, yy, bx + boxW, yy, { color: border, width: 0.7 });
    detailRow(doc, k, v, bx + 8, bx + boxW - 8, yy + 13, { size: 9, labelSize: 8.5 });
  });
  ry += vm.details.length * rowH;
  if (vm.paid) ry = paidBadge(doc, vm, W - M, ry + 8) + 2;
  let y = Math.max(left, ry) + 18;

  // "Invoice to" and "Payment details" boxes
  const gap = 14, half = (W - 2 * M - gap) / 2;
  const hasBank = vm.bank.length > 0;
  const clientW = hasBank ? half : W - 2 * M;
  const nameO = { size: 10.5, bold: true, color: INK, lineH: 13.5, maxW: clientW - 20 };
  const toO = { size: 9, color: MUTED, lineH: 12.5, maxW: clientW - 20 };
  const clientH = 38 + paraHeight([vm.to.name], nameO) + paraHeight(vm.to.lines, toO);
  const rows = bankRows(vm, half - 20 - 86);
  const boxH = Math.max(clientH, hasBank ? 38 + bankLineCount(rows) * 13 : 0);
  const titled = (x, w, title) => {
    doc.rect(x, y, w, 22, { fill: soft });
    doc.rect(x, y, w, boxH, { stroke: border, lineWidth: 0.7 });
    doc.line(x, y + 22, x + w, y + 22, { color: border, width: 0.7 });
    doc.text(title.toUpperCase(), x + 10, y + 14.5, { size: 7.5, bold: true, color: accent, tracking: 0.8 });
  };
  titled(M, clientW, vm.labels.to);
  const cy = para(doc, [vm.to.name], M + 10, y + 41, nameO);
  para(doc, vm.to.lines, M + 10, cy, toO);
  if (hasBank) {
    const px = M + half + gap;
    titled(px, half, 'Payment details');
    drawBankRows(doc, rows, px + 10, px + 96, y + 41, 13, 8.5, 9);
  }
  y += boxH + 18;

  y = drawTable(doc, vm, y, boxedTable(accent, soft));

  // Totals box on the right
  y += 14;
  const totW = 230, tx = W - M - totW;
  const lines = vm.vat ? [['Net total', vm.subtotal], [vm.vat.label, vm.vat.amount]] : [];
  const totH = lines.length * 20 + 28;
  y = ensureSpace(doc, vm, y, totH);
  lines.forEach(([k, v], i) => {
    const yy = y + i * 20;
    doc.rect(tx, yy, totW, 20, { stroke: border, lineWidth: 0.7 });
    doc.text(k, tx + 10, yy + 13.5, { size: 9, color: MUTED });
    doc.text(v, W - M - 10, yy + 13.5, { size: 9.5, color: INK, align: 'right' });
  });
  const ty = y + lines.length * 20;
  doc.rect(tx, ty, totW, 28, { fill: accent });
  doc.text(vm.labels.total, tx + 10, ty + 18, { size: 10.5, bold: true, color: WHITE });
  doc.text(vm.total, W - M - 10, ty + 18.5, { size: 13, bold: true, color: WHITE, align: 'right' });
  y = placeNotes(doc, vm, y + totH + 22, null, (x, yy) => label(doc, vm.labels.notes, x, yy, accent), { size: 9, color: MUTED, lineH: 12.5 });
  placeTerms(doc, vm, y, (x, yy) => label(doc, 'Terms', x, yy, accent));
  footers(doc, vm);
}

// ---------- registry ----------

export const TEMPLATES = {
  bilal: { id: 'bilal', name: 'Bilal', description: 'Plain and simple, with a gridded table and the bank details under Notes', render: bilal },
  classic: { id: 'classic', name: 'Classic', description: 'Name at the top, grey table header, payment box', render: classic },
  modern: { id: 'modern', name: 'Modern', description: 'Colour header band and a large amount due', render: modern },
  minimal: { id: 'minimal', name: 'Minimal', description: 'Black and white with fine rules', render: minimal },
  elegant: { id: 'elegant', name: 'Elegant', description: 'Serif lettering, centred heading, double rule', render: elegant },
  boxed: { id: 'boxed', name: 'Boxed', description: 'Everything in clear boxes, payment details at the top', render: boxed },
};

export const TEMPLATE_LIST = Object.values(TEMPLATES).map(({ id, name, description }) => ({ id, name, description }));

/** The style's display name: your own name for it if you've renamed it in Settings. */
export function templateName(id, names = {}) {
  const t = TEMPLATES[id] || TEMPLATES.bilal;
  return String(names?.[t.id] || '').trim() || t.name;
}

function layout(vm, templateId, compact, scale = 1) {
  return layoutWith((doc, view) => (TEMPLATES[templateId] || TEMPLATES.bilal).render(doc, view), vm, compact, scale);
}
function layoutWith(render, vm, compact, scale = 1) {
  COMPACT = compact;
  W = A4.width / scale;
  H = A4.height / scale;
  FOOT_Y = H - 28;
  LIMIT = H - 52 - (footerLines(vm).length - 1) * 9.5;
  const doc = new LayoutDoc({ width: W, height: H, scale });
  if (vm.logo && /^data:image\/jpeg;base64,/i.test(vm.logo.dataUrl || '')) doc.addImage('logo', vm.logo);
  const view = { ...vm, logo: doc.hasImage('logo') ? vm.logo : null };
  render(doc, view);
  COMPACT = false;
  W = A4.width;
  H = A4.height;
  FOOT_Y = H - 28;
  return doc;
}

// One page by default: normal size, then tighter rows, then smaller print (down to about two-thirds size).
const FIT_STEPS = [[1, false], [1, true], [0.92, true], [0.85, true], [0.78, true], [0.72, true], [0.66, true]];

/**
 * Lay out an invoice with the chosen style. Returns a LayoutDoc for toPdf / toSvg.
 * Shrinks the print until the invoice fits on one A4 page. Only if it is still too long at the
 * smallest readable size does it run onto more pages, at normal size.
 */
export function renderInvoice(vm, templateId) {
  for (const [scale, compact] of FIT_STEPS) {
    const doc = layout(vm, templateId, compact, scale);
    if (doc.pages.length === 1) return doc;
  }
  return layout(vm, templateId, false, 1);
}

// ---------- Statement of account ----------
// One layout for every style. It borrows the look of your default style: black for Bilal and Minimal,
// serif lettering for Elegant, otherwise your colour.

function statementColumns(svm) {
  return (vm, x, width) => {
    const gap = 10, dateW = 60, amountW = 70, paidW = 82, balanceW = 74;
    const cols = [];
    let cx = x;
    const add = (key, title, w, align) => { cols.push({ key, title, x: cx, w, align }); cx += w + gap; };
    add('date', 'Date', dateW, 'left');
    add('description', 'Details', width - dateW - amountW - paidW - balanceW - gap * 4, 'left');
    add('amount', 'Amount', amountW, 'right');
    add('paid', svm.mode === 'unpaid' ? 'Credited' : 'Paid / credited', paidW, 'right');
    add('balance', svm.mode === 'unpaid' ? 'Owed' : 'Balance', balanceW, 'right');
    return cols;
  };
}

function statement(doc, svm, look) {
  const { family, accent } = look;
  const t = (str, x, y, o = {}) => doc.text(str, x, y, { family, color: INK, ...o });
  let left;
  if (svm.logo) {
    const b = fitBox(svm.logo.width, svm.logo.height, 170, 54);
    doc.image('logo', M, TOP, b.w, b.h);
    left = TOP + b.h + 18;
    t(fitText(svm.from.name, 11, true, 270, family), M, left, { size: 11, bold: true });
    left += 14;
  } else {
    const nameLines = wrapText(svm.from.name, 17, true, 270, family).slice(0, 2);
    nameLines.forEach((l, i) => t(l, M, TOP + 15 + i * 20, { size: 17, bold: true }));
    left = TOP + 15 + (nameLines.length - 1) * 20 + 17;
  }
  left = para(doc, svm.from.lines, M, left, { size: 9, color: MUTED, lineH: 12.5, maxW: 270, family });

  t('STATEMENT', W - M, TOP + 20, { size: 22, bold: true, color: accent, align: 'right', tracking: 2 });
  let right = TOP + 42;
  for (const [k, v] of svm.details) {
    detailRow(doc, k, v, W - M - 215, W - M, right, { size: 9.5, family });
    right += 14.5;
  }
  let y = Math.max(left, right) + 10;
  doc.line(M, y, W - M, y, { color: RULE, width: 0.75 });
  y += 26;

  label(doc, 'Statement for', M, y);
  let by = para(doc, [svm.to.name], M, y + 17, { size: 11, bold: true, color: INK, lineH: 14, maxW: 290, family });
  by = para(doc, svm.to.lines, M, by + 1, { size: 9.5, color: MUTED, lineH: 13, maxW: 290, family });
  const sy = para(doc, [svm.scope], W - M, y + 17, { size: 9.5, color: MUTED, lineH: 13, maxW: 200, family, align: 'right' });
  y = Math.max(by, sy) + 14;

  y = drawTable(doc, svm, y, {
    ...ROWS, family, inset: 8, padY: 6.5, headerH: 26, boldAmount: false,
    columns: statementColumns(svm),
    header(d, cols, yy) {
      d.rect(M, yy, W - 2 * M, 22, { fill: SOFT, radius: 3 });
      for (const c of cols) d.text(c.title.toUpperCase(), colX(c), yy + 14.2, { size: 7.5, bold: true, color: MUTED, tracking: 0.6, align: c.align });
    },
    separator(d, yy, last) {
      d.line(M, yy, W - M, yy, last ? { color: RULE_DARK, width: 0.8 } : { color: RULE, width: 0.5 });
    },
  });

  // What's owed, then how to pay it.
  y += 16;
  const totW = 240, tx = W - M - totW;
  const sums = [[svm.labels.total, svm.owed, true]];
  if (svm.overdue) sums.push(['Of which overdue', svm.overdue, false]);
  y = ensureSpace(doc, svm, y, sums.length * 22 + 8);
  for (const [k, v, main] of sums) {
    y += main ? 14 : 18;
    t(k, tx, y, { size: main ? 11 : 9.5, bold: main, color: main ? INK : MUTED });
    t(v, W - M, y, { size: main ? 14 : 9.5, bold: main, color: main ? accent : INK, align: 'right' });
  }
  y += 24;
  if (svm.bank.length) {
    const payW = 300, pad = 14, valueX = 94;
    const rows = bankRows(svm, payW - valueX - pad, 9, family);
    const h = 52 + bankLineCount(rows) * 14;
    y = ensureSpace(doc, svm, y, h);
    doc.rect(M, y, payW, h, { fill: SOFT, radius: 4 });
    label(doc, 'How to pay', M + pad, y + 20);
    const end = drawBankRows(doc, rows, M + pad, M + valueX, y + 37, 14, 9, 9, family);
    t('Please quote the invoice numbers as the reference.', M + pad, end + 4, { size: 8.5, color: MUTED });
  }
  footers(doc, svm);
}

/** A statement of account (see buildStatementViewModel in invoice.js), shrunk to fit one page where it can. */
export function renderStatement(svm, styleId = 'classic') {
  const look = {
    family: styleId === 'elegant' ? 'times' : 'helv',
    accent: styleId === 'bilal' || styleId === 'minimal' ? INK : svm.accent || INK,
  };
  const render = (doc, view) => statement(doc, view, look);
  for (const [scale, compact] of FIT_STEPS) {
    const doc = layoutWith(render, svm, compact, scale);
    if (doc.pages.length === 1) return doc;
  }
  return layoutWith(render, svm, false, 1);
}

// ---------- Receipt photos ----------

/**
 * One receipt per A4 page with a caption above it, for your accountant.
 * items: [{ caption, sub, image: { dataUrl (JPEG), width, height } }]
 */
export function renderReceipts(items, { title = 'Receipts' } = {}) {
  W = A4.width;
  H = A4.height;
  const doc = new LayoutDoc({ width: W, height: H, scale: 1 });
  items.forEach((item, i) => {
    if (i) doc.addPage();
    const key = `receipt${i}`;
    doc.addImage(key, item.image);
    doc.text(fitText(item.caption, 12.5, true, W - 2 * M), M, TOP + 8, { size: 12.5, bold: true, color: INK });
    if (item.sub) doc.text(fitText(item.sub, 9.5, false, W - 2 * M), M, TOP + 25, { size: 9.5, color: MUTED });
    const top = TOP + 40, maxW = W - 2 * M, maxH = H - top - 46;
    if (doc.hasImage(key)) {
      const b = fitBox(item.image.width, item.image.height, maxW, maxH);
      doc.image(key, M + (maxW - b.w) / 2, top, b.w, b.h);
    }
    doc.text(`${title} · ${i + 1} of ${items.length}`, W - M, H - 26, { size: 7.5, color: FAINT, align: 'right' });
  });
  return doc;
}
