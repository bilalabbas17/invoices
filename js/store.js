// Saving and loading. Everything lives in this browser's localStorage on the device; nothing is sent anywhere.

import { todayISO, addDaysISO, toISO, parseISO } from './format.js';
import { DEFAULT_MESSAGES, mergeMessages } from './messages.js';

export const STORAGE_KEY = 'invoices-app/v1';
export const APP_ID = 'day-rate-invoices';

export const ACCENTS = ['#0F6B5C', '#1F4E8C', '#8A2D3B', '#5B3F99', '#B5541B', '#22272B'];

export function uid() {
  if (globalThis.crypto?.randomUUID) return crypto.randomUUID();
  return `id-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export function defaultState() {
  return {
    version: 1,
    profile: {
      businessName: '', yourName: '', address: '', email: '', phone: '', website: '',
      companyNumber: '', registeredIn: 'England and Wales', registeredOffice: '',
      vatNumber: '', logo: null,
    },
    banks: [],
    defaultBankId: null,
    settings: {
      prefix: 'INV-', nextNumber: 1, padding: 4,
      termsDays: 30, currency: 'GBP',
      vatRegistered: false, vatRate: 20,
      notes: 'Thank you for your business.',
      terms: '',
      defaultDescription: 'Day rate',
      template: 'bilal', templateNames: {}, accent: '#0F6B5C',
      itemiseDays: true,
      creditPrefix: 'CN-', creditNext: 1, // credit notes have their own numbers
      yearStart: 'tax',                 // 'tax' = UK tax year (6 April), or 1–12 = the 1st of that month
      lock: { enabled: false, after: 60, method: 'pin' }, // 'pin' or 'faceid'; locks again after this many seconds away
      messages: DEFAULT_MESSAGES.map(m => ({ ...m })), // email wording, editable in Settings
      mileage: { vehicle: 'car', home: '' },
    },
    clients: [],
    invoices: [],          // invoices and credit notes (kind: 'credit')
    trips: [],             // mileage log
    expenses: [],          // receipts and costs; photos are kept in files.js
    bookings: [],          // days you're booked to work (the diary)
    meta: { createdAt: Date.now(), lastBackupAt: null, example: false, hideInstallHint: false, pin: null, passkey: null, hideNudge: '' },
  };
}

const isPlain = v => v && typeof v === 'object' && !Array.isArray(v);
function merge(base, data) {
  if (!isPlain(data)) return base;
  const out = { ...base };
  for (const [k, v] of Object.entries(data)) out[k] = isPlain(base[k]) && isPlain(v) ? merge(base[k], v) : v;
  return out;
}

/** Fill in anything missing so older or partial data always has the expected shape. */
export function normalise(data) {
  const s = merge(defaultState(), data);
  s.banks = Array.isArray(s.banks) ? s.banks.filter(isPlain) : [];
  s.clients = Array.isArray(s.clients) ? s.clients.filter(isPlain) : [];
  s.invoices = Array.isArray(s.invoices)
    ? s.invoices.filter(isPlain).map(inv => ({ ...inv, lines: Array.isArray(inv.lines) ? inv.lines.filter(isPlain) : [] }))
    : [];
  s.trips = Array.isArray(s.trips) ? s.trips.filter(isPlain) : [];
  s.expenses = Array.isArray(s.expenses) ? s.expenses.filter(isPlain) : [];
  s.bookings = Array.isArray(s.bookings) ? s.bookings.filter(isPlain) : [];
  if (!s.banks.some(b => b.id === s.defaultBankId)) s.defaultBankId = s.banks[0]?.id ?? null;
  if (!isPlain(s.settings.templateNames)) s.settings.templateNames = {};
  s.settings.messages = mergeMessages(data?.settings?.messages);
  return s;
}

export function loadState() {
  let raw = null;
  try {
    raw = localStorage.getItem(STORAGE_KEY);
    return raw ? normalise(JSON.parse(raw)) : defaultState();
  } catch (err) {
    console.error('Could not read saved data', err);
    // Keep the unreadable copy rather than overwrite it.
    try { if (raw) localStorage.setItem(`${STORAGE_KEY}.unreadable-${Date.now()}`, raw); } catch { /* storage full */ }
    return defaultState();
  }
}

export function saveState(state) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    return true;
  } catch (err) {
    console.error('Could not save', err);
    return false;
  }
}

/** files: receipt photos as { id: dataUrl }, so a backup has everything. */
export function makeBackup(state, files = {}) {
  return JSON.stringify({ app: APP_ID, kind: 'backup', version: 1, exportedAt: new Date().toISOString(), data: state, files }, null, 2);
}

export function readBackup(text) {
  let obj;
  try { obj = JSON.parse(text); } catch { throw new Error('That file isn’t a backup from this app.'); }
  const data = obj && obj.app === APP_ID && isPlain(obj.data) ? obj.data : obj;
  if (!isPlain(data) || !Array.isArray(data.invoices) || !Array.isArray(data.clients)) {
    throw new Error('That file isn’t a backup from this app.');
  }
  const files = obj && isPlain(obj.files) ? Object.fromEntries(Object.entries(obj.files).filter(([, v]) => typeof v === 'string' && v.startsWith('data:'))) : {};
  return { state: normalise(data), files, exportedAt: obj.exportedAt || null };
}

// ---------- example data (clearly marked, only offered when the app is empty) ----------

function weekdays(fromISO, toISOExclusive, limit = 99) {
  const out = [];
  const d = parseISO(fromISO);
  while (toISO(d) < toISOExclusive && out.length < limit) {
    const dow = d.getDay();
    if (dow !== 0 && dow !== 6) out.push(toISO(d));
    d.setDate(d.getDate() + 1);
  }
  return out;
}

export function exampleState() {
  const s = defaultState();
  s.meta.example = true;
  s.profile = {
    ...s.profile,
    businessName: 'Morgan Consulting Ltd', yourName: 'Alex Morgan',
    address: '12 Example Street\nManchester\nM1 1AA',
    email: 'alex@example.com', phone: '07700 900123', companyNumber: '01234567',
  };
  const bankId = uid();
  s.banks = [{ id: bankId, label: 'Business account', accountName: 'Morgan Consulting Ltd', bankName: 'Example Bank', sortCode: '000000', accountNumber: '12345678', rollNumber: '' }];
  s.defaultBankId = bankId;

  const harbour = {
    id: uid(), name: 'Harbour & Lane Ltd', contactName: 'Accounts Payable', email: 'accounts@example.co.uk',
    address: '4 Quay Street\nBristol\nBS1 4DB', dayRate: 350, description: 'Consultancy day', termsDays: 30,
    template: 'classic', bankId: null, chargeVat: true, reference: '', notes: '',
  };
  const northfield = {
    id: uid(), name: 'Northfield Studio', contactName: 'Sam Patel', email: 'sam@example.com',
    address: '88 Mill Road\nLeeds\nLS1 5AB', dayRate: 280, description: 'Full Weekday',
    weekendRate: 320, weekendDescription: 'Full Day Weekend', termsDays: 14,
    template: 'modern', bankId: null, chargeVat: true, reference: 'PO 4471', notes: '',
  };
  s.clients = [harbour, northfield];

  const today = todayISO();
  const t = parseISO(today);
  const monthStart = (offset) => toISO(new Date(t.getFullYear(), t.getMonth() + offset, 1));
  const lines = (dates, client) => dates.map(date => ({ id: uid(), date, description: client.description, qty: 1, rate: client.dayRate }));
  const base = { reference: '', vatRate: 0, notes: s.settings.notes, template: null, bankId: null, itemise: true, currency: 'GBP', snapshot: null, createdAt: Date.now(), updatedAt: Date.now() };

  const paidIssue = monthStart(-1);
  const inv1 = {
    ...base, id: uid(), number: 'INV-0001', clientId: northfield.id, reference: northfield.reference,
    issueDate: paidIssue, dueDate: addDaysISO(paidIssue, 14), termsDays: 14,
    lines: lines(weekdays(monthStart(-2), monthStart(-1), 4), northfield),
    status: 'paid', sentDate: paidIssue, paidDate: addDaysISO(paidIssue, 9),
  };
  const sentIssue = addDaysISO(today, -20);
  const inv2 = {
    ...base, id: uid(), number: 'INV-0002', clientId: northfield.id, reference: northfield.reference,
    issueDate: sentIssue, dueDate: addDaysISO(sentIssue, 14), termsDays: 14,
    lines: lines(weekdays(addDaysISO(sentIssue, -14), sentIssue, 3), northfield),
    status: 'sent', sentDate: sentIssue, paidDate: null,
  };
  const inv3 = {
    ...base, id: uid(), number: 'INV-0003', clientId: harbour.id,
    issueDate: today, dueDate: addDaysISO(today, 30), termsDays: 30,
    lines: [...lines(weekdays(addDaysISO(today, -21), today, 8), harbour),
      { id: uid(), date: '', description: 'Travel: Manchester to Bristol return', qty: 1, rate: 96.4 }],
    status: 'draft', sentDate: null, paidDate: null,
  };
  s.invoices = [inv1, inv2, inv3];
  s.settings.nextNumber = 4;
  s.settings.mileage = { vehicle: 'car', home: 'Home' };
  const trip = (date, to, miles, client) => ({ id: uid(), date, from: 'Home', to, miles, returnTrip: true, purpose: `Work for ${client.name}`, clientId: client.id, createdAt: Date.now() });
  s.trips = [
    ...weekdays(monthStart(-1), monthStart(0), 4).map(d => trip(d, 'Leeds', 44, northfield)),
    ...weekdays(addDaysISO(today, -21), today, 3).map(d => trip(d, 'Bristol', 168, harbour)),
  ];
  s.expenses = [
    { id: uid(), date: addDaysISO(today, -9), description: 'Parking, Bristol', category: 'Parking and tolls', amount: 12.5, vat: 0, clientId: harbour.id, recharge: false, invoiceId: null, lineId: null, receipt: null, createdAt: Date.now() },
    { id: uid(), date: addDaysISO(today, -30), description: 'Professional body membership', category: 'Professional fees and subscriptions', amount: 180, vat: 0, clientId: null, recharge: false, invoiceId: null, lineId: null, receipt: null, createdAt: Date.now() },
  ];
  // A few days booked in the diary: some coming up, and one from last week that hasn't been logged.
  const book = (date, client, place = '') => ({ id: uid(), date, clientId: client.id, place, half: false, note: '', createdAt: Date.now() });
  const ahead = weekdays(addDaysISO(today, 1), addDaysISO(today, 15), 6);
  s.bookings = [
    ...ahead.slice(0, 3).map(d => book(d, harbour, 'Bristol')),
    ...ahead.slice(3, 6).map(d => book(d, northfield, 'Leeds')),
    book(weekdays(addDaysISO(today, -7), today, 1)[0], northfield, 'Leeds'),
  ];
  return s;
}
