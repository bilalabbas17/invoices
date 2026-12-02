// Mileage and expenses: the records you keep for tax, with yearly totals and spreadsheets for your accountant.
// No DOM access in this file.

import { fmtDateUK, fmtQty, parseISO, toISO, MONTHS } from './format.js';
import { yearStartFor, yearRange } from './summary.js';

// ---------- mileage ----------

/**
 * HMRC approved mileage rates for business journeys in your own vehicle. For cars and vans the 10,000 miles
 * is counted across the whole tax year (6 April to 5 April).
 */
export const VEHICLES = {
  car: { label: 'Car or van', note: '45p a mile for the first 10,000 business miles in the tax year, then 25p', tiers: [[10000, 0.45], [Infinity, 0.25]] },
  motorcycle: { label: 'Motorcycle', note: '24p a mile', tiers: [[Infinity, 0.24]] },
  bicycle: { label: 'Bicycle', note: '20p a mile', tiers: [[Infinity, 0.2]] },
};

/** Total miles for a trip entry (a return journey counts both ways). */
export const tripMiles = t => Math.round((Number(t.miles) || 0) * (t.returnTrip ? 2 : 1) * 10) / 10;

const byDateThenAdded = (a, b) => (a.date || '').localeCompare(b.date || '') || (a.createdAt || 0) - (b.createdAt || 0);

/**
 * The trips in a tax year, each with the allowance at HMRC rates. Rates are applied in date order,
 * so the trip that crosses 10,000 miles is part at 45p and part at 25p. Amounts in pence.
 */
export function mileageYear(trips, range, vehicle = 'car') {
  const tiers = (VEHICLES[vehicle] || VEHICLES.car).tiers;
  const list = (trips || []).filter(t => t.date >= range.start && t.date <= range.end).sort(byDateThenAdded);
  let done = 0;
  let total = 0;
  const rows = list.map(trip => {
    const miles = tripMiles(trip);
    let rest = miles, at = done, amount = 0;
    for (const [limit, rate] of tiers) {
      if (rest <= 0) break;
      const take = Math.min(rest, Math.max(0, limit - at));
      amount += take * rate;
      rest -= take;
      at += take;
    }
    done += miles;
    const pence = Math.round(amount * 100);
    total += pence;
    return { trip, miles, pence };
  });
  return {
    rows,
    miles: Math.round(done * 10) / 10,
    pence: total,
    count: rows.length,
    first: Math.min(done, 10000), // miles counted at the higher rate (cars and vans)
    months: monthTotals(rows, range, r => r.trip.date, r => r.pence),
  };
}

function monthTotals(rows, range, dateOf, amountOf) {
  const months = [];
  const s = parseISO(range.start);
  for (let k = 0; k < 12; k++) {
    const m = new Date(s.getFullYear(), s.getMonth() + k, 1);
    months.push({ key: toISO(m).slice(0, 7), label: `${MONTHS[m.getMonth()]} ${String(m.getFullYear()).slice(2)}`, total: 0, count: 0 });
  }
  for (const r of rows) {
    const key = String(dateOf(r)).slice(0, 7);
    const m = months.find(x => x.key === key) || months[months.length - 1];
    m.total += amountOf(r);
    m.count += 1;
  }
  return months;
}

/**
 * Mileage for any dates (e.g. your company's year). Each journey is still priced within its own tax year,
 * because the 10,000 miles count runs from 6 April to 5 April.
 */
export function mileageForRange(trips, range, vehicle = 'car') {
  const starts = new Set();
  for (const t of trips || []) if (t.date >= range.start && t.date <= range.end) starts.add(yearStartFor(t.date, 'tax'));
  const rows = [...starts].sort()
    .flatMap(s => mileageYear(trips, yearRange(s, 'tax'), vehicle).rows)
    .filter(x => x.trip.date >= range.start && x.trip.date <= range.end);
  return {
    rows,
    miles: Math.round(rows.reduce((n, x) => n + x.miles, 0) * 10) / 10,
    pence: rows.reduce((n, x) => n + x.pence, 0),
    count: rows.length,
  };
}

const csvCell = v => {
  const s = String(v ?? '');
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const pounds = pence => (pence / 100).toFixed(2);
// The byte-order mark at the start makes Excel read the £ signs correctly.
const toCsv = rows => '\uFEFF' + rows.map(row => row.map(csvCell).join(',')).join('\r\n') + '\r\n';
/** Any table as a spreadsheet file's text (opens in Excel, Numbers or Google Sheets). */
export const csvFrom = rows => toCsv(rows);

/** Mileage log for your accountant (opens in Excel, Numbers or Google Sheets). */
export function mileageCsv(year, clientName = () => '') {
  const rows = [['Date', 'From', 'To', 'Return journey', 'Reason for the journey', 'Client', 'Miles', 'Allowance (£)']];
  for (const r of year.rows) {
    const t = r.trip;
    rows.push([fmtDateUK(t.date), t.from || '', t.to || '', t.returnTrip ? 'Yes' : 'No', t.purpose || '', clientName(t.clientId), fmtQty(r.miles), pounds(r.pence)]);
  }
  rows.push([]);
  rows.push(['Total', '', '', '', '', '', fmtQty(year.miles), pounds(year.pence)]);
  return toCsv(rows);
}

// ---------- expenses ----------

export const EXPENSE_CATEGORIES = [
  'Travel', 'Parking and tolls', 'Accommodation', 'Meals and subsistence', 'Equipment and tools',
  'Training and CPD', 'Professional fees and subscriptions', 'Insurance', 'Phone and internet',
  'Office and stationery', 'Other',
];

export const expensePence = e => Math.round((Number(e.amount) || 0) * 100);
export const expenseVatPence = e => Math.round((Number(e.vat) || 0) * 100);

/** Expenses in a year: totals, by category and by month. Amounts in pence. */
export function expensesYear(expenses, range) {
  const list = (expenses || []).filter(e => e.date >= range.start && e.date <= range.end).sort(byDateThenAdded);
  const categories = new Map();
  for (const e of list) {
    const name = e.category || 'Other';
    const c = categories.get(name) || { name, total: 0, count: 0 };
    c.total += expensePence(e);
    c.count += 1;
    categories.set(name, c);
  }
  return {
    list,
    total: list.reduce((s, e) => s + expensePence(e), 0),
    vat: list.reduce((s, e) => s + expenseVatPence(e), 0),
    count: list.length,
    withReceipt: list.filter(e => e.receipt).length,
    categories: [...categories.values()].sort((a, b) => b.total - a.total),
    months: monthTotals(list, range, e => e.date, e => expensePence(e)),
  };
}

/** Expenses for your accountant. */
export function expensesCsv(year, { clientName = () => '', invoiceNumber = () => '' } = {}) {
  const rows = [['Date', 'What', 'Category', 'Client', 'Amount (£)', 'VAT included (£)', 'Charged on invoice', 'Receipt photo']];
  for (const e of year.list) {
    rows.push([fmtDateUK(e.date), e.description || '', e.category || 'Other', clientName(e.clientId), pounds(expensePence(e)),
      e.vat ? pounds(expenseVatPence(e)) : '', invoiceNumber(e.invoiceId), e.receipt ? 'Yes' : 'No']);
  }
  rows.push([]);
  rows.push(['Total', '', '', '', pounds(year.total), year.vat ? pounds(year.vat) : '', '', '']);
  return toCsv(rows);
}
