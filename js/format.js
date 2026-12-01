// Formatting helpers shared by the app screens and the PDF templates. Everything is UK-specific:
// pounds sterling, day-month-year dates, UK sort codes and VAT numbers, and the 6 April tax year.
// No DOM access in this file, so it also runs under Node for testing.

export const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const MONTHS_LONG = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
export const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

// ---------- money (pounds sterling) ----------

const formatters = new Map();
function numberFormat(decimals) {
  let f = formatters.get(decimals);
  if (!f) {
    f = new Intl.NumberFormat('en-GB', { style: 'currency', currency: 'GBP', minimumFractionDigits: decimals, maximumFractionDigits: decimals });
    formatters.set(decimals, f);
  }
  return f;
}

/** £1,250.00 */
export function money(value) {
  return numberFormat(2).format(Number(value) || 0);
}
/** Amount held in pence → £1,250.00 */
export function moneyPence(pence) {
  return money((Number(pence) || 0) / 100);
}
/** Amount held in pence → £1,250 (whole pounds, for summaries) */
export function moneyWhole(pence) {
  return numberFormat(0).format(Math.round((Number(pence) || 0) / 100));
}

const wholeFormat = new Intl.NumberFormat('en-GB', { minimumFractionDigits: 0, maximumFractionDigits: 0 });
const penceFormat = new Intl.NumberFormat('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
/** Pence → "350", "4,645" or "83.70": no £ sign, and pence only when there are some. */
export function amountPlain(pence) {
  const p = Math.round(Number(pence) || 0);
  return p % 100 === 0 ? wholeFormat.format(p / 100) : penceFormat.format(p / 100);
}
/** Pence → "£4,645" or "£4,645.50" */
export function moneyShort(pence) {
  const p = Math.round(Number(pence) || 0);
  return `${p < 0 ? '-' : ''}£${amountPlain(Math.abs(p))}`;
}

/** Read a typed amount such as "£1,250.50" or "350". */
export function parseAmount(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : 0;
  const n = parseFloat(String(value ?? '').replace(/[^\d.\-]/g, ''));
  return Number.isFinite(n) ? n : 0;
}
/** 1 → "1", 0.5 → "0.5", 1.25 → "1.25" */
export function fmtQty(q) {
  return String(Math.round((Number(q) || 0) * 100) / 100);
}
/** Value for a number input: blank stays blank, 350 → "350", 312.5 → "312.50" */
export function numInput(v) {
  if (v === '' || v == null) return '';
  const n = Math.round((Number(v) || 0) * 100) / 100;
  return Number.isInteger(n) ? String(n) : n.toFixed(2);
}
const groupedFormat = new Intl.NumberFormat('en-GB', { maximumFractionDigits: 1 });
/** 1696 → "1,696", 12.25 → "12.3" (for miles and counts on screen) */
export function fmtNumber(n) {
  return groupedFormat.format(Number(n) || 0);
}
export function plural(n, word, pluralWord = `${word}s`) {
  const q = Math.round((Number(n) || 0) * 100) / 100;
  return `${fmtQty(q)} ${q === 1 ? word : pluralWord}`;
}

// ---------- dates (stored as local "YYYY-MM-DD" strings) ----------

const pad2 = n => String(n).padStart(2, '0');

export function toISO(d) {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}
export function parseISO(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || ''));
  return m ? new Date(+m[1], +m[2] - 1, +m[3]) : null;
}
export function todayISO() {
  return toISO(new Date());
}
export function addDaysISO(s, n) {
  const d = parseISO(s) || new Date();
  d.setDate(d.getDate() + (Number(n) || 0));
  return toISO(d);
}
/** Whole days from a to b (b - a). */
export function diffDays(a, b) {
  const da = parseISO(a), db = parseISO(b);
  if (!da || !db) return 0;
  const ua = Date.UTC(da.getFullYear(), da.getMonth(), da.getDate());
  const ub = Date.UTC(db.getFullYear(), db.getMonth(), db.getDate());
  return Math.round((ub - ua) / 86400000);
}
/** 25 Nov 2026 (used in the app) */
export function fmtDate(s) {
  const d = parseISO(s);
  return d ? `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}` : '';
}
/** 25/11/2026 (used on invoices) */
export function fmtDateUK(s) {
  const d = parseISO(s);
  return d ? `${pad2(d.getDate())}/${pad2(d.getMonth() + 1)}/${d.getFullYear()}` : '';
}
/**
 * Compact list of worked dates, e.g. "3, 4, 10 Nov; 1, 2 Dec 2026".
 * entries: [{ date: 'YYYY-MM-DD', qty }]; a day with qty other than 1 shows it, e.g. "4 (0.5)".
 */
export function fmtDateList(entries) {
  const sorted = entries.filter(e => parseISO(e.date)).sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  const years = new Map();
  for (const e of sorted) {
    const d = parseISO(e.date);
    const y = d.getFullYear(), m = d.getMonth();
    if (!years.has(y)) years.set(y, new Map());
    const months = years.get(y);
    if (!months.has(m)) months.set(m, []);
    const q = Number(e.qty);
    months.get(m).push(q === 1 ? String(d.getDate()) : `${d.getDate()} (${fmtQty(q)})`);
  }
  const parts = [];
  for (const [y, months] of years) {
    parts.push(`${[...months].map(([m, days]) => `${days.join(', ')} ${MONTHS[m]}`).join('; ')} ${y}`);
  }
  return parts.join('; ');
}

/** UK tax year runs 6 April – 5 April. Returns the start date of the tax year containing s. */
export function taxYearStart(s = todayISO()) {
  const d = parseISO(s) || new Date();
  const y = d.getFullYear();
  const start = new Date(y, 3, 6);
  return toISO(d >= start ? start : new Date(y - 1, 3, 6));
}
/** "2026-04-06" → "2026/27" */
export function taxYearLabel(startISO) {
  const y = Number(String(startISO).slice(0, 4));
  return `${y}/${pad2((y + 1) % 100)}`;
}

// ---------- UK numbers and text ----------

/** "123456" → "12-34-56" */
export function formatSortCode(s) {
  const digits = String(s || '').replace(/\D/g, '');
  return digits.length === 6 ? `${digits.slice(0, 2)}-${digits.slice(2, 4)}-${digits.slice(4)}` : String(s || '').trim();
}
/** "gb123456789" → "GB 123 4567 89" (left as typed if it isn't a UK VAT number) */
export function formatVatNumber(s) {
  const compact = String(s || '').replace(/\s+/g, '').toUpperCase();
  const m = /^(?:GB)?(\d{9}|\d{12})$/.exec(compact);
  if (!m) return String(s || '').trim().toUpperCase();
  const d = m[1];
  return `GB ${d.slice(0, 3)} ${d.slice(3, 7)} ${d.slice(7, 9)}${d.length === 12 ? ` ${d.slice(9)}` : ''}`;
}
export function splitLines(s) {
  return String(s || '').split(/\r?\n/).map(l => l.trim()).filter(Boolean);
}
/** Multi-line address → "1 High Street, Leeds, LS1 1AA" */
export function joinAddress(s) {
  return splitLines(s).join(', ');
}
export function safeFileName(s) {
  return String(s || '').replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '').replace(/\s+/g, ' ').trim().slice(0, 120) || 'Invoice';
}
export function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
