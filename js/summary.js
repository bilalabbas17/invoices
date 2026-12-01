// Year summaries for your records and your accountant: totals, by client and by month, and a spreadsheet export.
// The year is the UK tax year (6 April) by default, or starts on the 1st of a month you choose (e.g. your company's year).
// No DOM access in this file.

import { calcTotals, statusOf, isCredit, outstandingPence } from './invoice.js';
import { parseISO, toISO, todayISO, fmtDateUK, fmtQty, MONTHS } from './format.js';

const isTaxYear = yearStart => !yearStart || yearStart === 'tax';

/** Start date of the year that contains iso. */
export function yearStartFor(iso, yearStart = 'tax') {
  const d = parseISO(iso) || new Date();
  const y = d.getFullYear();
  const startIn = year => (isTaxYear(yearStart) ? new Date(year, 3, 6) : new Date(year, Number(yearStart) - 1, 1));
  return toISO(d >= startIn(y) ? startIn(y) : startIn(y - 1));
}

/** { start, end, label } for the year that starts on startISO. */
export function yearRange(startISO, yearStart = 'tax') {
  const s = parseISO(startISO);
  const end = isTaxYear(yearStart) ? new Date(s.getFullYear() + 1, 3, 5) : new Date(s.getFullYear() + 1, s.getMonth(), 0);
  let label;
  if (isTaxYear(yearStart)) label = `${s.getFullYear()}/${String((s.getFullYear() + 1) % 100).padStart(2, '0')}`;
  else if (s.getMonth() === 0) label = String(s.getFullYear());
  else label = `${MONTHS[s.getMonth()]} ${s.getFullYear()} – ${MONTHS[end.getMonth()]} ${end.getFullYear()}`;
  return { start: startISO, end: toISO(end), label };
}

/** Years with sent or paid invoices, newest first. Always includes the current year. */
export function yearsWithData(state, today = todayISO()) {
  const yearStart = state.settings.yearStart || 'tax';
  const starts = new Set([yearStartFor(today, yearStart)]);
  for (const inv of state.invoices) {
    if (inv.status !== 'draft' && inv.issueDate) starts.add(yearStartFor(inv.issueDate, yearStart));
    if (inv.status === 'paid' && inv.paidDate) starts.add(yearStartFor(inv.paidDate, yearStart));
  }
  return [...starts].sort().reverse().map(s => yearRange(s, yearStart));
}

const clientNameOf = (inv, state) => inv.snapshot?.client?.name || state.clients.find(c => c.id === inv.clientId)?.name || 'No client';

/**
 * Totals for a year, in pence. "Invoiced" counts sent and paid invoices by invoice date, less any credit notes
 * issued in the year; "received" counts payments by the date they arrived. Drafts are left out.
 */
export function summarise(state, range, today = todayISO()) {
  const inRange = d => !!d && d >= range.start && d <= range.end;
  const all = state.invoices;
  const issued = all.filter(i => !isCredit(i) && i.status !== 'draft' && inRange(i.issueDate));
  const credits = all.filter(i => isCredit(i) && i.status !== 'draft' && inRange(i.issueDate));
  const received = all.filter(i => !isCredit(i) && i.status === 'paid' && inRange(i.paidDate));
  const unpaid = issued.filter(i => outstandingPence(i, all) > 0);
  const total = list => list.reduce((s, i) => s + calcTotals(i).total, 0);
  const sum = (list, key) => list.reduce((s, i) => s + calcTotals(i)[key], 0);

  const byClient = new Map();
  const entry = inv => {
    const key = inv.clientId || clientNameOf(inv, state);
    if (!byClient.has(key)) byClient.set(key, { name: clientNameOf(inv, state), invoiced: 0, received: 0, days: 0, count: 0 });
    return byClient.get(key);
  };
  for (const inv of issued) {
    const t = calcTotals(inv), c = entry(inv);
    c.invoiced += t.total;
    c.days += t.days;
    c.count += 1;
  }
  for (const cn of credits) {
    const t = calcTotals(cn), c = entry(cn);
    c.invoiced -= t.total;
    c.days -= t.days;
  }
  for (const inv of received) entry(inv).received += calcTotals(inv).total;

  const months = [];
  const s = parseISO(range.start);
  for (let k = 0; k < 12; k++) {
    const m = new Date(s.getFullYear(), s.getMonth() + k, 1);
    months.push({ key: toISO(m).slice(0, 7), label: `${MONTHS[m.getMonth()]} ${String(m.getFullYear()).slice(2)}`, invoiced: 0, received: 0 });
  }
  // The tax year ends on 5 April, so a few days can fall after the twelfth month: count them in it.
  const bucket = iso => months.find(m => m.key === iso.slice(0, 7)) || months[months.length - 1];
  for (const inv of issued) bucket(inv.issueDate).invoiced += calcTotals(inv).total;
  for (const cn of credits) bucket(cn.issueDate).invoiced -= calcTotals(cn).total;
  for (const inv of received) bucket(inv.paidDate).received += calcTotals(inv).total;

  return {
    range,
    count: issued.length,
    creditCount: credits.length,
    credited: total(credits),
    invoiced: total(issued) - total(credits),
    net: sum(issued, 'subtotal') - sum(credits, 'subtotal'),
    vat: sum(issued, 'vat') - sum(credits, 'vat'),
    received: total(received),
    unpaid: unpaid.reduce((s, i) => s + outstandingPence(i, all), 0),
    unpaidCount: unpaid.length,
    overdueCount: unpaid.filter(i => statusOf(i, today, all) === 'overdue').length,
    days: sum(issued, 'days') - sum(credits, 'days'),
    clients: [...byClient.values()].sort((a, b) => b.invoiced - a.invoiced || b.received - a.received),
    months,
  };
}

const csvCell = v => {
  const s = String(v ?? '');
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const pounds = pence => (pence / 100).toFixed(2);

/** A spreadsheet (CSV) of the year's invoices for your accountant: opens in Excel, Numbers or Google Sheets. */
export function invoicesCsv(state, range, today = todayISO()) {
  const inRange = d => !!d && d >= range.start && d <= range.end;
  const all = state.invoices;
  const list = all
    .filter(i => i.status !== 'draft' && (inRange(i.issueDate) || (!isCredit(i) && i.status === 'paid' && inRange(i.paidDate))))
    .sort((a, b) => (a.issueDate || '').localeCompare(b.issueDate || '') || String(a.number).localeCompare(String(b.number), 'en-GB', { numeric: true }));
  const label = { sent: 'Sent', overdue: 'Overdue', paid: 'Paid', credited: 'Credited', issued: 'Credit note' };
  const rows = [['Number', 'Client', 'Date', 'Due date', 'Status', 'Date paid', 'Days', 'Net (£)', 'VAT (£)', 'Total (£)', 'Credit note for']];
  for (const inv of list) {
    const t = calcTotals(inv);
    const credit = isCredit(inv);
    const sign = credit ? -1 : 1; // credit notes reduce your income, so they're shown as minus amounts
    rows.push([
      inv.number, clientNameOf(inv, state), fmtDateUK(inv.issueDate), credit ? '' : fmtDateUK(inv.dueDate),
      label[statusOf(inv, today, all)] || '', !credit && inv.status === 'paid' ? fmtDateUK(inv.paidDate) : '',
      fmtQty(sign * t.days), pounds(sign * t.subtotal), pounds(sign * t.vat), pounds(sign * t.total),
      credit ? all.find(i => i.id === inv.creditFor)?.number || '' : '',
    ]);
  }
  // The byte-order mark makes Excel read the £ signs correctly.
  return '﻿' + rows.map(r => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
}
