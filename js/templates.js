// Invoice templates. Each template draws an invoice (see buildViewModel in invoice.js) onto A4 pages.
// To add a client-specific template, write another render function and register it in TEMPLATES.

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
    for (const l of wrapText(line, o.size, o.bold, o.maxW)) {
      doc.text(l, x, y, { size: o.size, bold: o.bold, color: o.color });
      y += o.lineH;
    }
  }
  return y;
}
function paraHeight(lines, o) {
  return lines.reduce((n, line) => n + wrapText(line, o.size, o.bold, o.maxW).length, 0) * o.lineH;
}
function continuedHeader(doc, vm) {
  doc.text(fitText(vm.from.name, 10, true, 280), M, TOP + 10, { size: 10, bold: true, color: INK });
  doc.text(`Invoice ${vm.number} (continued)`, W - M, TOP + 10, { size: 9, color: MUTED, align: 'right' });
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
function placeTerms(doc, vm, y, drawLabel) {
  if (!vm.terms) return y;
  const o = { size: 8, color: MUTED, lineH: 11, maxW: W - 2 * M };
  const h = 15 + paraHeight([vm.terms], o);
  y = ensureSpace(doc, vm, y, h);
  drawLabel(M, y);
  para(doc, [vm.terms], M, y + 15, o);
  return y + h;
}
/** Footer text: the company's legal details when it's a limited company, otherwise the business name. */
function footerLines(vm) {
  const width = W - 2 * M - 70;
  const lines = wrapText(vm.legal || vm.from.name, 7.5, false, width);
  return lines.length > 2 ? [lines[0], fitText(lines.slice(1).join(' '), 7.5, false, width)] : lines;
}
function footers(doc, vm, { rule = true } = {}) {
  const n = doc.pages.length;
  const lines = footerLines(vm);
  const top = FOOT_Y - (lines.length - 1) * 9.5;
  doc.pages.forEach((_, i) => {
    doc.usePage(i);
    if (rule) doc.line(M, top - 12, W - M, top - 12, { color: RULE, width: 0.5 });
    lines.forEach((l, k) => doc.text(l, M, top + k * 9.5, { size: 7.5, color: FAINT }));
    if (n > 1) doc.text(`Page ${i + 1} of ${n}`, W - M, FOOT_Y, { size: 7.5, color: FAINT, align: 'right' });
  });
}
function paidBadge(doc, vm, right, y, color = PAID) {
  const text = `PAID ${vm.paid}`.toUpperCase();
  const w = textWidth(text, 8, true, 0.8) + 18;
  doc.rect(right - w, y, w, 19, { stroke: color, lineWidth: 1.1, radius: 9.5 });
  doc.text(text, right - w / 2, y + 12.6, { size: 8, bold: true, color, align: 'center', tracking: 0.8 });
  return y + 19;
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

function drawTable(doc, vm, y, st) {
  const cols = tableColumns(vm, M + st.inset, W - 2 * M - 2 * st.inset);
  const desc = cols.find(c => c.key === 'description');
  const header = yy => { st.header(doc, cols, yy); return yy + st.headerH; };
  y = header(y);
  const rows = vm.rows.length ? vm.rows : [{ description: 'No work added yet', empty: true }];
  const padY = COMPACT ? 3.5 : st.padY;
  const lineH = COMPACT ? 12 : st.lineH;
  rows.forEach((row, i) => {
    const dl = wrapText(row.description || ' ', st.size, false, desc.w);
    const tl = row.detail ? wrapText(row.detail, st.detailSize, false, desc.w) : [];
    const h = padY * 2 + dl.length * lineH + tl.length * st.detailLineH;
    if (y + h > LIMIT) {
      doc.addPage();
      y = header(continuedHeader(doc, vm));
    }
    const by = y + padY + lineH * 0.72;
    dl.forEach((l, k) => doc.text(l, desc.x, by + k * lineH, { size: st.size, color: row.empty ? FAINT : INK }));
    tl.forEach((l, k) => doc.text(l, desc.x, by + (dl.length - 1) * lineH + (k + 1) * st.detailLineH, { size: st.detailSize, color: MUTED }));
    for (const c of cols) {
      if (c.key === 'description' || !row[c.key]) continue;
      const bold = c.key === 'amount' && st.boldAmount;
      doc.text(fitText(row[c.key], st.size, bold, c.w), colX(c), by, { size: st.size, bold, color: c.key === 'date' ? MUTED : INK, align: c.align });
    }
    y += h;
    st.separator(doc, y, i === rows.length - 1);
  });
  return y;
}

const ROWS = { size: 9.5, lineH: 12.5, detailSize: 8.5, detailLineH: 11.5 };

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

// Bank details are never shortened (the payee name has to match exactly), so long values wrap.
function bankRows(vm, valueW, size = 9) {
  return vm.bank.map(([k, v]) => ({ k, lines: wrapText(v, size, true, valueW) }));
}
const bankLineCount = rows => rows.reduce((n, r) => n + r.lines.length, 0);
/** Draws label/value rows from baseline y; returns the baseline after the last line. */
function drawBankRows(doc, rows, x, valueX, y, lineH, labelSize = 9, valueSize = 9) {
  for (const r of rows) {
    doc.text(r.k, x, y, { size: labelSize, color: MUTED });
    r.lines.forEach((l, i) => doc.text(l, valueX, y + i * lineH, { size: valueSize, bold: true, color: INK }));
    y += r.lines.length * lineH;
  }
  return y;
}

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

  doc.text(vm.title, W - M, TOP + 22, { size: 26, bold: true, color: accent, align: 'right', tracking: 2 });
  doc.text(vm.number, W - M, TOP + 42, { size: 11, color: MUTED, align: 'right' });
  let right = TOP + 50;
  if (vm.paid) right = paidBadge(doc, vm, W - M, right + 6) + 2;

  let y = Math.max(left, right) + 12;
  doc.line(M, y, W - M, y, { color: RULE, width: 0.75 });
  y += 26;

  const top = y;
  label(doc, 'Invoice to', M, top);
  let by = para(doc, [vm.to.name], M, top + 17, { size: 11, bold: true, color: INK, lineH: 14, maxW: 260 });
  by = para(doc, vm.to.lines, M, by + 1, { size: 9.5, color: MUTED, lineH: 13, maxW: 260 });

  const lx = W - M - 220;
  label(doc, 'Details', lx, top);
  let my = top + 17;
  for (const [k, v] of vm.details) {
    doc.text(k, lx, my, { size: 9.5, color: MUTED });
    doc.text(fitText(v, 9.5, true, 125), W - M, my, { size: 9.5, bold: true, color: INK, align: 'right' });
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
    doc.text(vm.paid ? 'Total paid' : 'Total due', tx, ty, { size: 11, bold: true, color: INK });
    doc.text(vm.total, W - M, ty, { size: 15, bold: true, color: accent, align: 'right' });
  };
  const block = placeSideBySide(doc, vm, y, paymentBoxHeight(vm, payW), vm.vat ? 74 : 34,
    top => drawPaymentBox(doc, vm, M, top, payW), drawTotals, { x: tx, w: totW });
  y = placeNotes(doc, vm, block.y + (COMPACT ? 16 : 22), block.free, (x, yy) => label(doc, 'Notes', x, yy), { size: 9, color: MUTED, lineH: 12.5 });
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
  doc.text('INVOICE', W - M, 64 - lift, { size: 26, bold: true, color: WHITE, align: 'right', tracking: 3 });
  doc.text(vm.number, W - M, 83 - lift, { size: 11, color: tint, align: 'right' });
  if (vm.paid) paidBadge(doc, vm, W - M, 91 - lift, WHITE);

  // From / Invoice to / Details
  let y = BAND + (COMPACT ? 26 : 32);
  const gap = 22, cw = (W - 2 * M - 2 * gap) / 3;
  const cx = [M, M + cw + gap, M + 2 * (cw + gap)];
  label(doc, 'From', cx[0], y, accent);
  label(doc, 'Invoice to', cx[1], y, accent);
  label(doc, 'Details', cx[2], y, accent);
  const nameO = { size: 10, bold: true, color: INK, lineH: 13, maxW: cw };
  const lineO = { size: 8.5, color: MUTED, lineH: 12, maxW: cw };
  let a = para(doc, [vm.from.name], cx[0], y + 17, nameO);
  a = para(doc, vm.from.lines, cx[0], a, lineO);
  let b = para(doc, [vm.to.name], cx[1], y + 17, nameO);
  b = para(doc, vm.to.lines, cx[1], b, lineO);
  let c = y + 17;
  for (const [k, v] of vm.details) {
    doc.text(k, cx[2], c, { size: 8.5, color: MUTED });
    doc.text(fitText(v, 8.5, true, cw - 70), cx[2] + cw, c, { size: 8.5, bold: true, color: INK, align: 'right' });
    c += 13;
  }
  y = Math.max(a, b, c) + 14;

  // Amount due strip
  const stripH = COMPACT ? 48 : 54, s = COMPACT ? -3 : 0;
  doc.rect(M, y, W - 2 * M, stripH, { fill: soft, radius: 8 });
  label(doc, vm.paid ? 'Amount paid' : 'Amount due', M + 18, y + 20 + s, accent);
  doc.text(vm.total, M + 18, y + 42 + s * 1.3, { size: 20, bold: true, color: INK });
  doc.text(vm.paid ? `Paid ${vm.paid}` : `Due ${vm.dueDate}`, W - M - 18, y + 32 + s, { size: 10.5, bold: true, color: vm.paid ? PAID : accent, align: 'right' });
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
    doc.text(vm.paid ? 'Total paid' : 'Total due', tx + 14, pillTop + 19, { size: 10, bold: true, color: WHITE });
    doc.text(vm.total, W - M - 14, pillTop + 19.5, { size: 12.5, bold: true, color: WHITE, align: 'right' });
  };
  const drawPayment = top => {
    doc.rect(M, top, payW, payH, { fill: soft, radius: 8 });
    label(doc, 'Payment details', M + payPad, top + 22, accent);
    drawBankRows(doc, rows, M + payPad, M + payValueX, top + 42, 15, 8.5, 9);
  };
  const block = placeSideBySide(doc, vm, y, payH, (vm.vat ? 40 : 0) + 30, drawPayment, drawTotals, { x: tx, w: totW });
  y = placeNotes(doc, vm, block.y + (COMPACT ? 16 : 22), block.free, (x, yy) => label(doc, 'Notes', x, yy, accent), { size: 9, color: MUTED, lineH: 12.5 });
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

  doc.text('Invoice', W - M, TOP + 12, { size: 12, color: MUTED, align: 'right' });
  doc.text(vm.number, W - M, TOP + 31, { size: 17, bold: true, color: INK, align: 'right' });
  let right = TOP + 38;
  if (vm.paid) right = paidBadge(doc, vm, W - M, right + 6, INK) + 2;

  let y = Math.max(left, right) + 24;
  const cols = [{ x: M, w: 215 }, { x: M + 235, w: 82 }, { x: M + 330, w: 82 }, { x: M + 425, w: W - 2 * M - 425 }];
  small('Invoice to', cols[0].x, y);
  let a = para(doc, [vm.to.name], cols[0].x, y + 15, { size: 9.5, bold: true, color: INK, lineH: 12.5, maxW: cols[0].w });
  a = para(doc, vm.to.lines, cols[0].x, a, { size: 8.5, color: MUTED, lineH: 12, maxW: cols[0].w });
  const facts = [['Invoice date', vm.issueDate], ['Due date', vm.dueDate], ['Reference', vm.reference]];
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
    doc.text(vm.paid ? 'Total paid' : 'Total due', tx, ty, { size: 10.5, bold: true, color: INK });
    doc.text(vm.total, W - M, ty, { size: 13, bold: true, color: INK, align: 'right' });
  };
  const drawPayment = top => {
    small('Payment details', M, top + 14);
    drawBankRows(doc, rows, M, M + 80, top + 30, 13, 8.5, 9);
  };
  const block = placeSideBySide(doc, vm, y, payH, totH, drawPayment, drawTotals, { x: tx, w: 200 });
  y = placeNotes(doc, vm, block.y + (COMPACT ? 18 : 24), block.free, (x, yy) => small('Notes', x, yy), { size: 9, color: MUTED, lineH: 12.5 });
  placeTerms(doc, vm, y, (x, yy) => small('Terms', x, yy));
  footers(doc, vm, { rule: false });
}

// ---------- registry ----------

export const TEMPLATES = {
  classic: { id: 'classic', name: 'Classic', description: 'Name at the top, grey table header, payment box', render: classic },
  modern: { id: 'modern', name: 'Modern', description: 'Colour header band and a large amount due', render: modern },
  minimal: { id: 'minimal', name: 'Minimal', description: 'Black and white with fine rules', render: minimal },
};

export const TEMPLATE_LIST = Object.values(TEMPLATES).map(({ id, name, description }) => ({ id, name, description }));

export function templateName(id) {
  return (TEMPLATES[id] || TEMPLATES.classic).name;
}

function layout(vm, templateId, compact, scale = 1) {
  COMPACT = compact;
  W = A4.width / scale;
  H = A4.height / scale;
  FOOT_Y = H - 28;
  LIMIT = H - 52 - (footerLines(vm).length - 1) * 9.5;
  const doc = new LayoutDoc({ width: W, height: H, scale });
  if (vm.logo && /^data:image\/jpeg;base64,/i.test(vm.logo.dataUrl || '')) doc.addImage('logo', vm.logo);
  const view = { ...vm, logo: doc.hasImage('logo') ? vm.logo : null };
  (TEMPLATES[templateId] || TEMPLATES.classic).render(doc, view);
  COMPACT = false;
  W = A4.width;
  H = A4.height;
  FOOT_Y = H - 28;
  return doc;
}

// One page by default: normal size, then tighter rows, then smaller print (down to about two-thirds size).
const FIT_STEPS = [[1, false], [1, true], [0.92, true], [0.85, true], [0.78, true], [0.72, true], [0.66, true]];

/**
 * Lay out an invoice with the chosen template. Returns a LayoutDoc for toPdf / toSvg.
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
