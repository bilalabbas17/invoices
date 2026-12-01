// Invoice rules: totals, VAT, status, numbering, day rates, and the data the PDF templates draw from.
// No DOM access in this file.

import {
  moneyPence, moneyShort, amountPlain, fmtQty, fmtDateUK, fmtDateList, todayISO, diffDays, parseISO, toISO,
  splitLines, joinAddress, formatSortCode, formatVatNumber, safeFileName,
} from './format.js';

export const STATUS_LABELS = { draft: 'Draft', sent: 'Sent', overdue: 'Overdue', paid: 'Paid', credited: 'Credited', issued: 'Issued' };

/** Credit notes live alongside invoices, marked kind: 'credit' and linked to the invoice they credit (creditFor). */
export const isCredit = inv => inv?.kind === 'credit';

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

/**
 * Invoices: draft | sent | overdue | paid | credited (fully cancelled by credit notes; pass the invoice list to check).
 * Credit notes: draft | issued.
 */
export function statusOf(inv, today = todayISO(), invoices = null) {
  if (isCredit(inv)) return inv.status === 'draft' ? 'draft' : 'issued';
  if (inv.status === 'paid') return 'paid';
  if (inv.status === 'sent') {
    if (invoices && creditedPence(inv, invoices) > 0 && outstandingPence(inv, invoices) <= 0) return 'credited';
    return inv.dueDate && inv.dueDate < today ? 'overdue' : 'sent';
  }
  return 'draft';
}

/** Issued credit notes against an invoice. */
export function creditsFor(inv, invoices) {
  return (invoices || []).filter(c => isCredit(c) && c.creditFor === inv.id && c.status !== 'draft');
}
export function creditedPence(inv, invoices) {
  return creditsFor(inv, invoices).reduce((s, c) => s + calcTotals(c).total, 0);
}
/** What's still owed on an invoice once credit notes are taken off (0 when paid). */
export function outstandingPence(inv, invoices) {
  if (isCredit(inv) || inv.status === 'paid' || inv.status === 'draft') return 0;
  return Math.max(0, calcTotals(inv).total - creditedPence(inv, invoices));
}

/** Credit notes have their own number series, e.g. CN-0001. */
export function formatCreditNumber(settings, n) {
  return `${settings.creditPrefix ?? 'CN-'}${String(n).padStart(Number(settings.padding) || 0, '0')}`;
}
export function bumpCreditAfter(settings, number) {
  const prefix = settings.creditPrefix ?? 'CN-';
  const rest = String(number).startsWith(prefix) ? String(number).slice(prefix.length) : '';
  if (!/^\d+$/.test(rest)) return;
  const n = parseInt(rest, 10);
  if (n >= (Number(settings.creditNext) || 1)) settings.creditNext = n + 1;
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

// ---------- day rates ----------

const isWeekend = iso => { const d = parseISO(iso); return !!d && (d.getDay() === 0 || d.getDay() === 6); };
const filled = v => v !== '' && v != null && Number.isFinite(Number(v));

/** "Full Day Weekend" → "Half Day Weekend"; anything without "Full" gets " (half day)" added. */
export function halfDayLabel(description) {
  const d = String(description || '').trim() || 'Day rate';
  return /\bfull\b/i.test(d) ? d.replace(/\bfull\b/i, m => (m[0] === 'F' ? 'Half' : 'half')) : `${d} (half day)`;
}

/**
 * The line for one day worked for a client: weekdays and weekends can have their own rate and wording,
 * and a half day is charged at half the rate.
 */
export function dayLineFor(client, settings, iso, { half = false, location = '', weekdayRate, weekendRate } = {}) {
  const weekend = isWeekend(iso);
  const wdRate = filled(weekdayRate) ? Number(weekdayRate) : Number(client?.dayRate) || 0;
  const weRate = filled(weekendRate) ? Number(weekendRate) : filled(client?.weekendRate) ? Number(client.weekendRate) : wdRate;
  const weekdayText = String(client?.description || '').trim() || settings.defaultDescription || 'Day rate';
  const weekendText = String(client?.weekendDescription || '').trim() || weekdayText;
  const full = weekend ? weekendText : weekdayText;
  return {
    date: iso,
    description: half ? halfDayLabel(full) : full,
    location: String(location || '').trim(),
    qty: half ? 0.5 : 1,
    rate: weekend ? weRate : wdRate,
  };
}

/** The dates an invoice covers: the whole month when every day is in one month, otherwise first to last day. */
export function autoPeriod(lines) {
  const dates = (lines || []).map(l => l.date).filter(Boolean).sort();
  if (!dates.length) return null;
  const first = parseISO(dates[0]), last = parseISO(dates[dates.length - 1]);
  if (first.getFullYear() === last.getFullYear() && first.getMonth() === last.getMonth()) {
    return { from: toISO(new Date(first.getFullYear(), first.getMonth(), 1)), to: toISO(new Date(first.getFullYear(), first.getMonth() + 1, 0)) };
  }
  return { from: dates[0], to: dates[dates.length - 1] };
}
export function periodOf(inv) {
  if (inv.periodFrom && inv.periodTo) return { from: inv.periodFrom, to: inv.periodTo };
  return autoPeriod(inv.lines);
}

// ---------- parties ----------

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

// ---------- view model ----------

const trimmed = s => String(s || '').trim();

/** Everything a template needs, already formatted as UK text. */
export function buildViewModel(inv, state, { today = todayISO() } = {}) {
  const { profile, client, bank } = partiesFor(inv, state);
  const pm = pence => moneyPence(pence);
  const totals = calcTotals(inv);
  const vatRate = Number(inv.vatRate) || 0;
  const vatColumn = vatRate > 0 ? `${fmtQty(vatRate)}%` : '';

  const businessName = trimmed(profile.businessName);
  const yourName = trimmed(profile.yourName);
  const fromName = businessName || yourName;
  // A client can show a different address for you (e.g. a branch or office address you use with them).
  const myAddress = trimmed(client?.fromAddress) || profile.address;
  const contact = [...splitLines(myAddress), profile.email, profile.phone, profile.website].map(trimmed).filter(Boolean);
  // HMRC: a VAT invoice must show the seller's VAT registration number.
  const vatNumber = trimmed(profile.vatNumber);
  const vatLine = vatNumber && (vatRate > 0 || state.settings.vatRegistered) ? `VAT reg. no. ${formatVatNumber(vatNumber)}` : '';
  const fromLines = [businessName && yourName && yourName !== businessName ? yourName : '', ...contact, vatLine].filter(Boolean);
  // Name first, then the business, as on a letter: "Alex Morgan / Morgan Consulting Ltd / address".
  const senderLines = [yourName, businessName !== yourName ? businessName : '', ...contact, vatLine].filter(Boolean);
  // Companies House: a limited company shows its registered number, where it's registered and its registered office.
  const companyNumber = trimmed(profile.companyNumber).toUpperCase();
  const office = joinAddress(profile.registeredOffice || profile.address);
  const legal = companyNumber
    ? [fromName, `Registered in ${profile.registeredIn || 'England and Wales'}, company no. ${companyNumber}`, office && `Registered office: ${office}`]
      .filter(Boolean).join('  ·  ')
    : '';

  const lines = sortLines(inv.lines);
  const dated = lines.filter(l => l.date);
  const itemise = inv.itemise !== false;
  const rateText = l => pm(Math.round((Number(l.rate) || 0) * 100));
  const describe = l => [trimmed(l.description), trimmed(l.location)].filter(Boolean).join(' ');
  const singleRow = (l, withDate) => ({
    date: withDate && l.date ? fmtDateUK(l.date) : '',
    description: describe(l),
    detail: !withDate && l.date ? fmtDateUK(l.date) : '',
    qty: fmtQty(l.qty),
    qtyNote: Number(l.qty) !== 1 && !/\bhalf\b/i.test(l.description || '') ? `${fmtQty(l.qty)} × ${rateText(l)}` : '',
    rate: rateText(l),
    vat: vatColumn,
    amount: pm(linePence(l)),
    amountPlain: amountPlain(linePence(l)),
  });

  let rows;
  if (itemise || dated.length === 0) {
    rows = lines.map(l => singleRow(l, true));
  } else {
    // Combine days with the same wording, place and rate into one line that lists the dates.
    const groups = new Map();
    const order = [];
    for (const l of lines) {
      if (!l.date) { order.push({ line: l }); continue; }
      const key = `${describe(l).toLowerCase()}|${Number(l.rate) || 0}`;
      let g = groups.get(key);
      if (!g) {
        g = { description: describe(l), rate: Number(l.rate) || 0, entries: [], qty: 0, pence: 0 };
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
      qtyNote: '',
      rate: pm(Math.round(o.group.rate * 100)),
      vat: vatColumn,
      amount: pm(o.group.pence),
      amountPlain: amountPlain(o.group.pence),
    });
  }

  const status = statusOf(inv, today);
  const credit = isCredit(inv);
  const original = credit ? (state.invoices || []).find(i => i.id === inv.creditFor) || null : null;
  const termsDays = diffDays(inv.issueDate, inv.dueDate);
  const periodIso = credit ? null : periodOf(inv);
  const period = periodIso ? { from: fmtDateUK(periodIso.from), to: fmtDateUK(periodIso.to) } : null;
  const details = credit ? [
    ['Credit note number', inv.number || ''],
    ['Credit note date', fmtDateUK(inv.issueDate)],
    ['For invoice', original?.number || ''],
    ['Invoice date', fmtDateUK(original?.issueDate)],
  ].filter(([, v]) => v) : [
    ['Invoice number', inv.number || ''],
    ['Invoice date', fmtDateUK(inv.issueDate)],
    ['Due date', fmtDateUK(inv.dueDate)],
  ];
  if (period) details.push(['Period', `${period.from} – ${period.to}`]);
  if (trimmed(inv.reference)) details.push(['Reference', trimmed(inv.reference)]);

  // UK bank transfer details, with the invoice number as the payment reference.
  const sortDigits = String(bank?.sortCode || '').replace(/\D/g, '');
  const bankInfo = bank ? {
    bankName: trimmed(bank.bankName),
    accountName: trimmed(bank.accountName),
    accountNumber: trimmed(bank.accountNumber),
    rollNumber: trimmed(bank.rollNumber),
    sortCode: formatSortCode(bank.sortCode),
    sortCodeSpaced: sortDigits.length === 6 ? `${sortDigits.slice(0, 2)} – ${sortDigits.slice(2, 4)} – ${sortDigits.slice(4)}` : formatSortCode(bank.sortCode),
  } : null;
  const bankRows = bankInfo ? [
    ['Account name', bankInfo.accountName],
    ['Bank', bankInfo.bankName],
    ['Sort code', bankInfo.sortCode],
    ['Account number', bankInfo.accountNumber],
    ['Roll number', bankInfo.rollNumber],
  ].filter(([, v]) => v) : [];
  if (bankRows.length && inv.number) bankRows.push(['Reference', inv.number]);
  // A credit note asks for nothing to be paid, so it carries no bank details.
  if (credit) bankRows.length = 0;

  const clientName = trimmed(client?.name);

  const kindName = credit ? 'Credit note' : 'Invoice';
  return {
    kind: credit ? 'credit' : 'invoice',
    number: inv.number || '',
    title: credit ? 'CREDIT NOTE' : 'INVOICE',
    // Wording that changes between an invoice and a credit note.
    labels: {
      doc: kindName,
      to: credit ? 'Credit note to' : 'Invoice to',
      toTitle: credit ? 'Credit Note To' : 'Invoice To',
      numberLabel: credit ? 'Credit Note No' : 'Invoice No',
      total: credit ? 'Total credit' : status === 'paid' ? 'Total paid' : 'Total due',
      totalTitle: credit ? 'Total Credit' : status === 'paid' ? 'Total Paid' : 'Total Amount Due',
      amount: credit ? 'Amount credited' : status === 'paid' ? 'Amount paid' : 'Amount due',
      notes: credit ? 'Reason' : 'Notes',
    },
    credit: credit ? { invoiceNumber: original?.number || '', invoiceDate: fmtDateUK(original?.issueDate) } : null,
    issueDate: fmtDateUK(inv.issueDate),
    dueDate: fmtDateUK(inv.dueDate),
    period,
    periodIso,
    terms: credit ? '' : trimmed(state.settings.terms),
    termsDays,
    reference: trimmed(inv.reference),
    details,
    from: { name: fromName || 'Your business name', lines: fromLines },
    sender: { lines: senderLines.length ? senderLines : [fromName || 'Your name'] },
    legal,
    to: {
      name: clientName || 'Client name',
      lines: [client?.contactName, ...splitLines(client?.address), client?.email].map(trimmed).filter(Boolean),
    },
    rows,
    columns: {
      date: itemise && dated.length > 0,
      vat: vatRate > 0,
      qtyLabel: lines.length > 0 && dated.length === lines.length ? 'Days' : 'Qty',
    },
    subtotal: pm(totals.subtotal),
    subtotalShort: moneyShort(totals.subtotal),
    vat: vatRate > 0 ? { label: `VAT at ${fmtQty(vatRate)}%`, amount: pm(totals.vat) } : null,
    vatShort: moneyShort(totals.vat),
    total: pm(totals.total),
    totalShort: moneyShort(totals.total),
    days: totals.days,
    bank: bankRows.length ? bankRows : [],
    bankInfo: bankRows.length ? bankInfo : null,
    notes: trimmed(inv.notes),
    accent: state.settings.accent || '#0F6B5C',
    logo: state.profile.logo || null,
    paid: status === 'paid' ? (fmtDateUK(inv.paidDate) || fmtDateUK(today)) : null,
    status,
    meta: { title: `${kindName} ${inv.number || ''}${clientName ? ` – ${clientName}` : ''}`, author: fromName },
    fileName: `${safeFileName(`${inv.number || kindName}${clientName ? ` - ${clientName}` : ''}`)}.pdf`,
  };
}

// ---------- statements of account ----------

const KIND_ORDER = { invoice: 0, credit: 1, payment: 2 };

/**
 * A client's statement. mode 'unpaid': each invoice still owed, as at today.
 * mode 'all': every invoice, credit note and payment from `from` onwards with a running balance;
 * whatever was owed before `from` is carried in as the opening balance. Amounts in pence.
 */
export function statementFor(state, clientId, { mode = 'unpaid', from = '', today = todayISO() } = {}) {
  const all = state.invoices;
  const mine = all.filter(i => i.clientId === clientId && i.status !== 'draft');
  const unpaid = mine.filter(i => !isCredit(i) && outstandingPence(i, all) > 0);
  const owedNow = unpaid.reduce((s, i) => s + outstandingPence(i, all), 0);
  const overdue = unpaid.filter(i => i.dueDate && i.dueDate < today).reduce((s, i) => s + outstandingPence(i, all), 0);
  const byDate = (a, b) => (a.date || '').localeCompare(b.date || '') || KIND_ORDER[a.kind] - KIND_ORDER[b.kind]
    || String(a.ref).localeCompare(String(b.ref), 'en-GB', { numeric: true });
  const rows = [];
  let opening = 0;
  let balance = 0;
  if (mode === 'unpaid') {
    const events = unpaid.map(inv => {
      const late = diffDays(inv.dueDate, today);
      return { date: inv.issueDate, ref: inv.number, kind: 'invoice', due: inv.dueDate, overdueDays: late > 0 ? late : 0,
        amount: calcTotals(inv).total, credit: creditedPence(inv, all), paid: 0 };
    }).sort(byDate);
    for (const e of events) rows.push({ ...e, balance: (balance += e.amount - e.credit) });
  } else {
    const events = [];
    for (const inv of mine) {
      const total = calcTotals(inv).total;
      if (isCredit(inv)) {
        const original = all.find(i => i.id === inv.creditFor);
        events.push({ date: inv.issueDate, ref: inv.number, kind: 'credit', against: original?.number || '', amount: 0, credit: total, paid: 0 });
        continue;
      }
      events.push({ date: inv.issueDate, ref: inv.number, kind: 'invoice', due: inv.dueDate, amount: total, credit: 0, paid: 0,
        overdueDays: outstandingPence(inv, all) > 0 && inv.dueDate < today ? diffDays(inv.dueDate, today) : 0 });
      if (inv.status === 'paid') {
        const paid = Math.max(0, total - creditedPence(inv, all));
        if (paid) events.push({ date: inv.paidDate || inv.issueDate, ref: inv.number, kind: 'payment', amount: 0, credit: 0, paid });
      }
    }
    events.sort(byDate);
    for (const e of events) {
      const change = e.amount - e.credit - e.paid;
      if (from && e.date < from) { opening += change; continue; }
      if (!rows.length) balance = opening;
      rows.push({ ...e, balance: (balance += change) });
    }
    if (!rows.length) balance = opening;
  }
  return { mode, from, today, rows, opening, owed: mode === 'unpaid' ? owedNow : balance, overdue };
}

/** What the statement page draws: your details, theirs, and the rows as UK text. */
export function buildStatementViewModel(state, client, stmt) {
  const base = buildViewModel({ id: '', number: '', clientId: client.id, lines: [], status: 'draft', issueDate: stmt.today, dueDate: stmt.today }, state, { today: stmt.today });
  const pm = pence => moneyPence(pence);
  const describe = r => (r.kind === 'invoice' ? `Invoice ${r.ref}`
    : r.kind === 'credit' ? `Credit note ${r.ref}${r.against ? ` for invoice ${r.against}` : ''}`
      : `Payment received for ${r.ref}`);
  const rows = [];
  if (stmt.mode === 'all' && stmt.from && stmt.opening) {
    rows.push({ date: fmtDateUK(stmt.from), description: 'Balance brought forward', detail: '', amount: '', paid: '', balance: pm(stmt.opening) });
  }
  for (const r of stmt.rows) {
    rows.push({
      date: fmtDateUK(r.date),
      description: describe(r),
      detail: r.kind === 'invoice' && r.due ? `Due ${fmtDateUK(r.due)}${r.overdueDays ? `, ${r.overdueDays === 1 ? '1 day' : `${r.overdueDays} days`} overdue` : ''}` : '',
      amount: r.amount ? pm(r.amount) : '',
      paid: r.credit + r.paid ? pm(r.credit + r.paid) : '',
      balance: pm(r.balance),
    });
  }
  if (!rows.length) rows.push({ description: stmt.mode === 'unpaid' ? 'Nothing is owed. Thank you.' : 'Nothing in this period.', empty: true });
  const scope = stmt.mode === 'unpaid' ? `Unpaid invoices as at ${fmtDateUK(stmt.today)}`
    : `Account from ${fmtDateUK(stmt.from)} to ${fmtDateUK(stmt.today)}`;
  const name = trimmed(client.name);
  return {
    ...base,
    kind: 'statement',
    mode: stmt.mode,
    scope,
    rows,
    continued: `Statement for ${name} (continued)`,
    labels: { ...base.labels, doc: 'Statement', total: stmt.owed < 0 ? 'In credit' : 'Total outstanding' },
    details: [['Statement date', fmtDateUK(stmt.today)], ['Account', name]],
    owed: pm(Math.abs(stmt.owed)),
    owedPence: stmt.owed,
    overdue: stmt.overdue > 0 ? pm(stmt.overdue) : '',
    // The bank details without an invoice number as the reference: the statement asks for the invoice numbers instead.
    bank: base.bank.filter(([k]) => k !== 'Reference'),
    notes: '',
    terms: '',
    paid: null,
    meta: { title: `Statement – ${name}`, author: base.meta.author },
    fileName: `${safeFileName(`Statement - ${name} - ${fmtDateUK(stmt.today).replace(/\//g, '-')}`)}.pdf`,
  };
}
