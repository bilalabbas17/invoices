// Email messages: the wording used when you send an invoice, a payment reminder, a statement or a credit note.
// Each one is editable in Settings. Words in [square brackets] are filled in from the invoice and the client.
// No DOM access in this file.

import { fmtDateUK, plural, diffDays, todayISO, parseISO, MONTHS_LONG } from './format.js';

export const MESSAGE_USES = [
  { use: 'invoice', title: 'Sending an invoice' },
  { use: 'reminder', title: 'Payment reminders' },
  { use: 'statement', title: 'Statements' },
  { use: 'credit', title: 'Credit notes' },
];

const SIGN_OFF = 'Many thanks,\n[my name]';

export const DEFAULT_MESSAGES = [
  {
    id: 'invoice', use: 'invoice', name: 'Invoice',
    subject: 'Invoice [invoice number] from [business]',
    body: `Hi [their name],

Please find attached invoice [invoice number] for [dates covered], for [total]. Payment is due by [due date].

My bank details are:
[bank details]

${SIGN_OFF}`,
  },
  {
    id: 'reminder', use: 'reminder', name: 'Friendly reminder',
    subject: 'Payment reminder: invoice [invoice number]',
    body: `Hi [their name],

I hope you’re well. This is a friendly reminder that invoice [invoice number] for [total] [due status].

I’ve attached a copy of the invoice. Payment can be made by bank transfer to:
[bank details]

${SIGN_OFF}`,
  },
  {
    id: 'reminder2', use: 'reminder', name: 'Firmer reminder',
    subject: 'Second reminder: invoice [invoice number]',
    body: `Hi [their name],

I’m following up on invoice [invoice number] for [total], which [due status]. I’d be grateful if you could arrange payment, or let me know when it will be paid.

I’ve attached the invoice again. My bank details are:
[bank details]

${SIGN_OFF}`,
  },
  {
    id: 'statement', use: 'statement', name: 'Statement',
    subject: 'Statement of account from [business]',
    body: `Hi [their name],

Please find attached a statement of your account as at [today]. The amount outstanding is [amount owed].

My bank details are:
[bank details]

${SIGN_OFF}`,
  },
  {
    id: 'credit', use: 'credit', name: 'Credit note',
    subject: 'Credit note [credit note number] for invoice [invoice number]',
    body: `Hi [their name],

Please find attached credit note [credit note number] for [total], against invoice [invoice number].

${SIGN_OFF}`,
  },
];

/** The fill-ins offered in the message editor, with a short explanation of each. */
export const FILL_INS = [
  ['their name', 'their first name, or the contact or company name'],
  ['client', 'the client’s company name'],
  ['invoice number', ''],
  ['total', 'e.g. £840.00'],
  ['invoice date', ''],
  ['due date', ''],
  ['due status', '“is due on …”, or “was due on … and is now 6 days overdue”'],
  ['days overdue', 'e.g. 6 days'],
  ['dates covered', 'e.g. October 2026'],
  ['days', 'days worked, e.g. 12.5 days'],
  ['bank details', 'your account name, sort code, account number and the reference'],
  ['amount owed', 'everything they owe you, for statements'],
  ['credit note number', ''],
  ['today', 'today’s date'],
  ['my name', ''],
  ['business', 'your business name'],
  ['my phone', ''],
  ['my email', ''],
];

export const isBuiltInMessage = id => DEFAULT_MESSAGES.some(d => d.id === id);
export const defaultMessage = id => DEFAULT_MESSAGES.find(d => d.id === id) || null;

/** Saved messages, tidied, with any missing built-in message added back. */
export function mergeMessages(saved) {
  const uses = new Set(MESSAGE_USES.map(u => u.use));
  const out = (Array.isArray(saved) ? saved : [])
    .filter(m => m && typeof m === 'object' && m.id && uses.has(m.use))
    .map(m => ({ id: String(m.id), use: m.use, name: String(m.name || '').trim() || 'Message', subject: String(m.subject ?? ''), body: String(m.body ?? '') }));
  for (const d of DEFAULT_MESSAGES) if (!out.some(m => m.id === d.id)) out.push({ ...d });
  return out;
}

/** Which message to start with: the firmer reminder once a reminder has already gone. */
export function startingMessage(messages, use, inv = null) {
  const list = messages.filter(m => m.use === use);
  if (use === 'reminder' && (inv?.reminders || []).length) return list.find(m => m.id === 'reminder2') || list[list.length - 1] || null;
  return list.find(m => m.id === use) || list[0] || null;
}

const TITLES = /^(mr|mrs|ms|miss|mx|dr|prof|sir|dame)\.?$/i;
const NOT_A_PERSON = /\b(accounts?|payables?|receivables?|finance|team|department|dept|office|admin|administration|invoices?|invoicing|billing|hr|payroll|purchasing|procurement|bookkeeping|ltd|limited|plc|llp|group|services|manager)\b/i;

/** "Sam" from "Sam Patel"; "Dr Patel" from "Dr Sam Patel"; otherwise the contact or company name. */
export function greetingName(client) {
  if (!client) return '';
  const set = String(client.greetName || '').trim();
  if (set) return set;
  const contact = String(client.contactName || '').trim();
  if (contact && !NOT_A_PERSON.test(contact)) {
    const words = contact.split(/\s+/);
    if (words.length <= 4 && words.every(w => /^[\p{L}'’.-]+$/u.test(w))) {
      if (TITLES.test(words[0]) && words.length > 1) return `${words[0]} ${words[words.length - 1]}`;
      return words[0];
    }
  }
  return contact || String(client.name || '').trim();
}

/** "October 2026" for a whole month, otherwise "28 October to 3 November 2026". */
export function describeDates(fromISO, toISO) {
  const a = parseISO(fromISO), b = parseISO(toISO);
  if (!a || !b) return '';
  const lastDay = new Date(b.getFullYear(), b.getMonth() + 1, 0).getDate();
  if (a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === 1 && b.getDate() === lastDay) {
    return `${MONTHS_LONG[a.getMonth()]} ${a.getFullYear()}`;
  }
  const day = (d, withYear) => `${d.getDate()} ${MONTHS_LONG[d.getMonth()]}${withYear ? ` ${d.getFullYear()}` : ''}`;
  if (fromISO === toISO) return day(a, true);
  return `${day(a, a.getFullYear() !== b.getFullYear())} to ${day(b, true)}`;
}

/** Bank details as plain lines for an email, with the reference to quote. */
export function bankLines(bankInfo, reference = '') {
  if (!bankInfo) return '';
  return [
    bankInfo.accountName && `Account name: ${bankInfo.accountName}`,
    bankInfo.sortCode && `Sort code: ${bankInfo.sortCode}`,
    bankInfo.accountNumber && `Account number: ${bankInfo.accountNumber}`,
    bankInfo.rollNumber && `Roll number: ${bankInfo.rollNumber}`,
    reference && `Reference: ${reference}`,
  ].filter(Boolean).join('\n');
}

/**
 * The values for the fill-ins. Pass what applies: an invoice (inv + its view model vm), a credit note
 * (credit + its view model, with original = the invoice it credits), or a statement (owed, in pence).
 */
export function messageValues({ profile, client = null, inv = null, vm = null, original = null, owedText = '', bankInfo = null, reference = '', today = todayISO() }) {
  const p = profile || {};
  const v = {
    'their name': greetingName(client) || vm?.to?.name || '',
    client: String(client?.name || vm?.to?.name || '').trim(),
    'my name': String(p.yourName || p.businessName || '').trim(),
    business: String(p.businessName || p.yourName || '').trim(),
    'my phone': String(p.phone || '').trim(),
    'my email': String(p.email || '').trim(),
    today: fmtDateUK(today),
    'amount owed': owedText,
    'bank details': bankLines(bankInfo || vm?.bankInfo || null, reference || (inv && inv.kind !== 'credit' ? inv.number : '')),
    'invoice number': '', total: '', 'invoice date': '', 'due date': '', 'due status': '', 'days overdue': '',
    'dates covered': '', days: '', 'credit note number': '',
  };
  if (inv && vm) {
    const target = inv.kind === 'credit' ? original : inv;
    v.total = vm.total;
    if (inv.kind === 'credit') {
      v['credit note number'] = inv.number || '';
      v['invoice number'] = original?.number || '';
      v['invoice date'] = fmtDateUK(original?.issueDate);
    } else {
      v['invoice number'] = inv.number || '';
      v['invoice date'] = fmtDateUK(inv.issueDate);
    }
    if (target) {
      const late = diffDays(target.dueDate, today);
      v['due date'] = fmtDateUK(target.dueDate);
      v['days overdue'] = late > 0 ? plural(late, 'day') : '';
      v['due status'] = late > 0 ? `was due on ${fmtDateUK(target.dueDate)} and is now ${plural(late, 'day')} overdue`
        : late === 0 ? 'is due today' : `is due on ${fmtDateUK(target.dueDate)}`;
    }
    const issued = parseISO(inv.issueDate);
    v['dates covered'] = vm.periodIso ? describeDates(vm.periodIso.from, vm.periodIso.to)
      : issued ? `${MONTHS_LONG[issued.getMonth()]} ${issued.getFullYear()}` : '';
    v.days = vm.days ? plural(vm.days, 'day') : '';
  }
  return v;
}

/** Replace each [fill-in] with its value. Unknown ones are left as typed, so a typo is easy to spot. */
export function fillMessage(text, values) {
  return String(text || '')
    .replace(/\[([^[\]\n]{1,40})\]/g, (m, key) => {
      const k = key.trim().toLowerCase().replace(/\s+/g, ' ');
      return Object.prototype.hasOwnProperty.call(values, k) ? values[k] : m;
    })
    .replace(/[ \t]+$/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
