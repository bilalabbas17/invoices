// Invoice rules: totals, VAT, status, numbering, and the data the PDF templates draw from.
// No DOM access in this file.

import {
  moneyPence, fmtQty, fmtDateUK, fmtDateList, todayISO, diffDays,
  splitLines, joinAddress, formatSortCode, formatVatNumber, safeFileName,
} from './format.js';

export const STATUS_LABELS = { draft: 'Draft', sent: 'Sent', overdue: 'Overdue', paid: 'Paid' };

/** Amount for one line, in pence. */
export function linePence(line) {
  return Math.round((Number(line.qty) || 0) * (Number(line.rate) || 0) * 100);
}

/** Totals in pence; days = sum of quantities on dated lines. */
export function calcTotals(inv) {
  let subtotal = 0, days = 0;
  for (const l of inv.lines || []) {
    subtotal += linePence(l);
    if (l.date) days += Number(l.qty) || 0;
  }
  const vatRate = Number(inv.vatRate) || 0;
  const vat = Math.round((subtotal * vatRate) / 100);
  return { subtotal, vat, total: subtotal + vat, days, vatRate };
}

/** draft | sent | overdue | paid */
export function statusOf(inv, today = todayISO()) {
  if (inv.status === 'paid') return 'paid';
  if (inv.status === 'sent') return inv.dueDate && inv.dueDate < today ? 'overdue' : 'sent';
  return 'draft';
}

/** Dated lines first (oldest first), then undated lines in the order they were added. */
export function sortLines(lines) {
  return [...(lines || [])].sort((a, b) => {
    if (a.date && b.date) return a.date < b.date ? -1 : a.date > b.date ? 1 : 0;
    if (a.date) return -1;
    if (b.date) return 1;
    return 0;
  });
}

export function formatNumber(settings, n) {
  return `${settings.prefix ?? ''}${String(n).padStart(Number(settings.padding) || 0, '0')}`;
}

/** After saving an invoice number, move the counter on so the next suggestion follows it. */
export function bumpNumberAfter(settings, number) {
  const prefix = settings.prefix ?? '';
  if (!String(number).startsWith(prefix)) return;
  const rest = String(number).slice(prefix.length);
  if (!/^\d+$/.test(rest)) return;
  const n = parseInt(rest, 10);
  if (n >= settings.nextNumber) settings.nextNumber = n + 1;
}

/**
 * Who the invoice is from/to and which bank account it shows.
 * Drafts use the live details; sent and paid invoices keep the details they were sent with.
 */
export function partiesFor(inv, state) {
  if (inv.snapshot) {
    return { profile: { ...state.profile, ...inv.snapshot.profile }, client: inv.snapshot.client, bank: inv.snapshot.bank };
  }
  const client = state.clients.find(c => c.id === inv.clientId) || null;
  const bank = state.banks.find(b => b.id === inv.bankId)
    || state.banks.find(b => b.id === state.defaultBankId)
    || state.banks[0] || null;
  return { profile: state.profile, client, bank };
}

export function snapshotFor(inv, state) {
  const { profile, client, bank } = partiesFor({ ...inv, snapshot: null }, state);
  const { logo, ...profileWithoutLogo } = profile || {};
  return JSON.parse(JSON.stringify({ profile: profileWithoutLogo, client, bank, takenAt: Date.now() }));
}

/** Everything a template needs, already formatted as UK text. */
export function buildViewModel(inv, state, { today = todayISO() } = {}) {
  const { profile, client, bank } = partiesFor(inv, state);
  const pm = pence => moneyPence(pence);
  const totals = calcTotals(inv);
  const vatRate = Number(inv.vatRate) || 0;
  const vatColumn = vatRate > 0 ? `${fmtQty(vatRate)}%` : '';

  const businessName = (profile.businessName || '').trim();
  const yourName = (profile.yourName || '').trim();
  const fromName = businessName || yourName;
  const fromLines = [
    businessName && yourName && yourName !== businessName ? yourName : '',
    ...splitLines(profile.address),
    profile.email, profile.phone, profile.website,
  ].map(s => String(s || '').trim()).filter(Boolean);
  // HMRC: a VAT invoice must show the seller's VAT registration number.
  const vatNumber = String(profile.vatNumber || '').trim();
  if (vatNumber && (vatRate > 0 || state.settings.vatRegistered)) fromLines.push(`VAT reg. no. ${formatVatNumber(vatNumber)}`);
  // Companies House: a limited company shows its registered number, where it's registered and its registered office.
  const companyNumber = String(profile.companyNumber || '').trim().toUpperCase();
  const office = joinAddress(profile.registeredOffice || profile.address);
  const legal = companyNumber
    ? [fromName, `Registered in ${profile.registeredIn || 'England and Wales'}, company no. ${companyNumber}`, office && `Registered office: ${office}`]
      .filter(Boolean).join('  ·  ')
    : '';

  const lines = sortLines(inv.lines);
  const dated = lines.filter(l => l.date);
  const itemise = inv.itemise !== false;
  const rateText = l => pm(Math.round((Number(l.rate) || 0) * 100));
  const singleRow = (l, withDate) => ({
    date: withDate && l.date ? fmtDateUK(l.date) : '',
    description: l.description || '',
    detail: !withDate && l.date ? fmtDateUK(l.date) : '',
    qty: fmtQty(l.qty),
    rate: rateText(l),
    vat: vatColumn,
    amount: pm(linePence(l)),
  });

  let rows;
  if (itemise || dated.length === 0) {
    rows = lines.map(l => singleRow(l, true));
  } else {
    // Combine days with the same description and rate into one line that lists the dates.
    const groups = new Map();
    const order = [];
    for (const l of lines) {
      if (!l.date) { order.push({ line: l }); continue; }
      const key = `${(l.description || '').trim().toLowerCase()}|${Number(l.rate) || 0}`;
      let g = groups.get(key);
      if (!g) {
        g = { description: l.description || '', rate: Number(l.rate) || 0, entries: [], qty: 0, pence: 0 };
        groups.set(key, g);
        order.push({ group: g });
      }
      g.entries.push({ date: l.date, qty: Number(l.qty) || 0 });
      g.qty += Number(l.qty) || 0;
      g.pence += linePence(l);
    }
    rows = order.map(o => o.line ? singleRow(o.line, false) : {
      date: '',
      description: o.group.description,
      detail: fmtDateList(o.group.entries),
      qty: fmtQty(o.group.qty),
      rate: pm(Math.round(o.group.rate * 100)),
      vat: vatColumn,
      amount: pm(o.group.pence),
    });
  }

  const status = statusOf(inv, today);
  const termsDays = diffDays(inv.issueDate, inv.dueDate);
  const details = [
    ['Invoice number', inv.number || ''],
    ['Invoice date', fmtDateUK(inv.issueDate)],
    ['Due date', fmtDateUK(inv.dueDate)],
  ];
  if ((inv.reference || '').trim()) details.push(['Reference', inv.reference.trim()]);

  // UK bank transfer details, with the invoice number as the payment reference.
  const bankRows = bank ? [
    ['Account name', bank.accountName],
    ['Bank', bank.bankName],
    ['Sort code', formatSortCode(bank.sortCode)],
    ['Account number', bank.accountNumber],
    ['Roll number', bank.rollNumber],
  ].map(([k, v]) => [k, String(v || '').trim()]).filter(([, v]) => v) : [];
  if (bankRows.length && inv.number) bankRows.push(['Reference', inv.number]);

  const clientName = (client?.name || '').trim();

  return {
    number: inv.number || '',
    title: 'INVOICE',
    issueDate: fmtDateUK(inv.issueDate),
    dueDate: fmtDateUK(inv.dueDate),
    terms: (state.settings.terms || '').trim(),
    termsDays,
    reference: (inv.reference || '').trim(),
    details,
    from: { name: fromName || 'Your business name', lines: fromLines },
    legal,
    to: {
      name: clientName || 'Client name',
      lines: [client?.contactName, ...splitLines(client?.address), client?.email].map(s => String(s || '').trim()).filter(Boolean),
    },
    rows,
    columns: {
      date: itemise && dated.length > 0,
      vat: vatRate > 0,
      qtyLabel: lines.length > 0 && dated.length === lines.length ? 'Days' : 'Qty',
    },
    subtotal: pm(totals.subtotal),
    vat: vatRate > 0 ? { label: `VAT at ${fmtQty(vatRate)}%`, amount: pm(totals.vat) } : null,
    total: pm(totals.total),
    days: totals.days,
    bank: bankRows,
    notes: (inv.notes || '').trim(),
    accent: state.settings.accent || '#0F6B5C',
    logo: state.profile.logo || null,
    paid: status === 'paid' ? (fmtDateUK(inv.paidDate) || fmtDateUK(today)) : null,
    status,
    meta: { title: `Invoice ${inv.number || ''}${clientName ? ` – ${clientName}` : ''}`, author: fromName },
    fileName: `${safeFileName(`${inv.number || 'Invoice'}${clientName ? ` - ${clientName}` : ''}`)}.pdf`,
  };
}
