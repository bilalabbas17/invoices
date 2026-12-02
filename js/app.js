// Invoices: a phone-first app for day-rate invoicing.
// Everything is stored on this device (localStorage). PDFs are made on the device and shared with the share sheet.

import { loadState, saveState, defaultState, exampleState, uid, makeBackup, readBackup, ACCENTS } from './store.js';
import {
  money, moneyPence, moneyWhole, parseAmount, fmtQty, fmtNumber, numInput, plural,
  fmtDate, fmtDateUK, todayISO, addDaysISO, diffDays, toISO, parseISO, MONTHS, MONTHS_LONG, WEEKDAYS,
  formatSortCode, formatVatNumber, escapeHtml,
} from './format.js';
import {
  calcTotals, statusOf, buildViewModel, formatNumber, bumpNumberAfter, sortLines, snapshotFor, linePence, STATUS_LABELS,
  dayLineFor, periodOf, isCredit, creditsFor, creditedPence, outstandingPence, formatCreditNumber, bumpCreditAfter,
  statementFor, buildStatementViewModel,
} from './invoice.js';
import { yearStartFor, yearRange, yearsWithData, summarise, invoicesCsv } from './summary.js';
import { MESSAGE_USES, FILL_INS, isBuiltInMessage, defaultMessage, startingMessage, messageValues, fillMessage, greetingName } from './messages.js';
import { VEHICLES, tripMiles, mileageYear, mileageForRange, mileageCsv, EXPENSE_CATEGORIES, expensePence, expenseVatPence, expensesYear, expensesCsv, csvFrom } from './records.js';
import { putFile, getFile, deleteFile, allFiles, clearFiles, blobToDataUrl, dataUrlToBlob, preparePhoto } from './files.js';
import { renderInvoice, renderStatement, renderReceipts, TEMPLATES, TEMPLATE_LIST, templateName } from './templates.js';
import { toPdf, toSvg } from './pdf.js';

const VERSION = '1.5.0';
const currencySymbol = () => '£'; // UK only: everything is in pounds sterling

// ---------------------------------------------------------------------------------------------
// State and saving

let state = loadState();
const ui = { filter: 'all', expanded: null };
let saveTimer = 0;
let askedPersist = false;

function persist() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(flush, 200);
}
function flush() {
  clearTimeout(saveTimer);
  saveTimer = 0;
  if (!saveState(state)) toast('Couldn’t save. Your phone may be out of storage.');
  if (!askedPersist) {
    askedPersist = true;
    // Ask the browser not to clear this app's storage when space runs low.
    navigator.storage?.persist?.().catch(() => {});
  }
}
addEventListener('pagehide', flush);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flush(); });

const clientById = id => state.clients.find(c => c.id === id) || null;
const invoiceById = id => state.invoices.find(i => i.id === id) || null;
const bankById = id => state.banks.find(b => b.id === id) || null;
const sortedClients = () => [...state.clients].sort((a, b) => a.name.localeCompare(b.name, 'en-GB', { sensitivity: 'base' }));
const touch = inv => { inv.updatedAt = Date.now(); };
const TERMS = [0, 7, 14, 21, 30, 45, 60, 90];
const termsLabel = d => (Number(d) <= 0 ? 'Due on receipt' : `${Number(d)} days`);

const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const isStandalone = () => navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;

const REGISTERED_IN = ['England and Wales', 'Scotland', 'Wales', 'Northern Ireland'];
const LATE_PAYMENT_TERMS = 'Interest and compensation may be charged on payments made after the due date, under the Late Payment of Commercial Debts (Interest) Act 1998.';

/** The bank account printed on invoices. Edited directly in Settings. */
function primaryBank(create = false) {
  let b = state.banks.find(x => x.id === state.defaultBankId) || state.banks[0] || null;
  if (!b && create) {
    b = { id: uid(), label: '', accountName: '', bankName: '', sortCode: '', accountNumber: '', rollNumber: '' };
    state.banks.push(b);
    state.defaultBankId = b.id;
  }
  return b;
}
function hasBank() {
  const b = primaryBank();
  return !!(b && (String(b.accountNumber || '').trim() || String(b.sortCode || '').trim()));
}
function bankWarnings(b) {
  const out = [];
  const sort = String(b?.sortCode || '').replace(/\D/g, '');
  const acc = String(b?.accountNumber || '').replace(/\D/g, '');
  if (sort && sort.length !== 6) out.push('A sort code has 6 digits.');
  if (acc && acc.length !== 8) out.push('UK account numbers have 8 digits.');
  return out;
}
const isMileage = l => /^mileage/i.test(String(l.description || '').trim());
/** A style's name as you've named it in Settings (blank id = your default style). */
const styleName = id => templateName(id || state.settings.template, state.settings.templateNames);
const lineText = l => [String(l.description || '').trim(), String(l.location || '').trim()].filter(Boolean).join(' ') || 'No description';

/** Branches or places used before (most recent first), offered as one-tap choices when adding days. */
function recentPlaces(clientId) {
  const seen = new Map();
  const invoices = state.invoices
    .filter(i => !clientId || i.clientId === clientId)
    .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  for (const inv of invoices) {
    for (const l of inv.lines) {
      const p = String(l.location || '').trim();
      if (p && !seen.has(p.toLowerCase())) seen.set(p.toLowerCase(), p);
    }
  }
  return [...seen.values()].slice(0, 8);
}

// ---------------------------------------------------------------------------------------------
// HTML helpers: html`` escapes every value unless it is wrapped in raw() or is another html`` result.

class Html { constructor(s) { this.s = s; } toString() { return this.s; } }
const raw = s => new Html(String(s));
function show(v) {
  if (v == null || v === false) return '';
  if (v instanceof Html) return v.s;
  if (Array.isArray(v)) return v.map(show).join('');
  return escapeHtml(v);
}
function html(strings, ...values) {
  let out = strings[0];
  for (let i = 0; i < values.length; i++) out += show(values[i]) + strings[i + 1];
  return new Html(out);
}
const attr = (name, on) => (on ? raw(` ${name}`) : '');

const ICONS = {
  back: '<path d="M15 5l-7 7 7 7"/>',
  chevron: '<path d="M9 5l7 7-7 7"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  invoices: '<path d="M6.5 3h8.5l4 4v14H6.5z"/><path d="M15 3v4h4"/><path d="M9.5 12h6M9.5 16h6"/>',
  clients: '<circle cx="9" cy="8.5" r="3.2"/><path d="M3.5 19.5c.7-3.3 2.9-5.2 5.5-5.2s4.8 1.9 5.5 5.2"/><path d="M15.5 5.6a3 3 0 0 1 0 5.8M17 14.6c1.9.5 3.1 2.2 3.5 4.9"/>',
  settings: '<path d="M4 7h9M17 7h3M4 17h3M11 17h9"/><circle cx="15" cy="7" r="2.2"/><circle cx="9" cy="17" r="2.2"/>',
  share: '<path d="M12 14.5V3.5M8 7.5l4-4 4 4"/><path d="M8.5 10.5H6.5v10h11v-10h-2"/>',
  download: '<path d="M12 4v11M7.5 10.5 12 15l4.5-4.5"/><path d="M5 19.5h14"/>',
  upload: '<path d="M12 15V4M7.5 8.5 12 4l4.5 4.5"/><path d="M5 19.5h14"/>',
  check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
  calendar: '<rect x="4" y="5.5" width="16" height="14.5" rx="2.5"/><path d="M4 10h16M8.5 3.5v4M15.5 3.5v4"/>',
  trash: '<path d="M5 7h14M10 7V4.5h4V7M7 7l1 13h8l1-13"/>',
  copy: '<rect x="8.5" y="8.5" width="11" height="11" rx="2"/><path d="M15.5 8.5v-3a1 1 0 0 0-1-1h-9a1 1 0 0 0-1 1v9a1 1 0 0 0 1 1h3"/>',
  send: '<path d="M4 11.5 20 4l-7.5 16-2-6.5z"/><path d="M10.5 13.5 20 4"/>',
  paid: '<circle cx="12" cy="12" r="8.5"/><path d="M8.5 12.2l2.4 2.4 4.6-4.8"/>',
  undo: '<path d="M9 7 5 11l4 4"/><path d="M5 11h9a5 5 0 0 1 0 10h-2"/>',
  warn: '<path d="M12 4 2.8 19.5h18.4z"/><path d="M12 10v4.5M12 17.2v.3"/>',
  info: '<circle cx="12" cy="12" r="8.5"/><path d="M12 11v5M12 8v.2"/>',
  close: '<path d="M6 6l12 12M18 6 6 18"/>',
  bank: '<path d="M3.5 9.5 12 4.5l8.5 5"/><path d="M5.5 10v7M10 10v7M14 10v7M18.5 10v7M3.5 19.5h17"/>',
  edit: '<path d="M4 20h4L19 9l-4-4L4 16z"/><path d="M13.5 6.5l4 4"/>',
  summary: '<path d="M4 20h16"/><rect x="5.5" y="11" width="3" height="6" rx="1"/><rect x="10.5" y="6" width="3" height="11" rx="1"/><rect x="15.5" y="13" width="3" height="4" rx="1"/>',
  bell: '<path d="M6 16.5V11a6 6 0 0 1 12 0v5.5l1.5 2h-15z"/><path d="M10 20.5a2 2 0 0 0 4 0"/>',
  repeat: '<path d="M4.5 11.5a7.5 7.5 0 0 1 13-5l2 2"/><path d="M19.5 4v4.5H15"/><path d="M19.5 12.5a7.5 7.5 0 0 1-13 5l-2-2"/><path d="M4.5 20v-4.5H9"/>',
  lock: '<rect x="5" y="10.5" width="14" height="10" rx="2.5"/><path d="M8.5 10.5V7.5a3.5 3.5 0 0 1 7 0v3"/>',
  delkey: '<path d="M9 5.5h10a1.5 1.5 0 0 1 1.5 1.5v10a1.5 1.5 0 0 1-1.5 1.5H9L3.5 12z"/><path d="M12 9.5l5 5M17 9.5l-5 5"/>',
  car: '<path d="M4.5 16.5V12l2-5.2a1.5 1.5 0 0 1 1.4-.9h8.2a1.5 1.5 0 0 1 1.4.9l2 5.2v4.5"/><path d="M4.5 12h15"/><path d="M4.5 16.5h15"/><circle cx="8" cy="16.6" r="1.8"/><circle cx="16" cy="16.6" r="1.8"/>',
  receipt: '<path d="M6 3.5h12v17l-2-1.3-2 1.3-2-1.3-2 1.3-2-1.3-2 1.3z"/><path d="M9 8h6M9 11.5h6M9 15h3.5"/>',
  camera: '<path d="M4 8.5h3.2l1.6-2.5h6.4l1.6 2.5H20v10H4z"/><circle cx="12" cy="13.2" r="3.2"/>',
  image: '<rect x="4" y="5" width="16" height="14" rx="2"/><circle cx="9" cy="10" r="1.6"/><path d="M4.5 17l5-4.5 3.5 3 2.5-2 4 3.5"/>',
  mail: '<rect x="3.5" y="5.5" width="17" height="13" rx="2"/><path d="M4 7.5l8 5.5 8-5.5"/>',
  attach: '<path d="M8.5 12.5l6.2-6.2a3 3 0 0 1 4.2 4.2l-7.8 7.8a5 5 0 0 1-7.1-7.1L11.2 4"/>',
  statement: '<path d="M6.5 3h11v18h-11z"/><path d="M9 7.5h6M9 11h6M9 14.5h6M9 18h3"/>',
  credit: '<path d="M6.5 3h8.5l4 4v14H6.5z"/><path d="M15 3v4h4"/><path d="M9.5 14h6"/>',
  faceid: '<path d="M4 8.5V6.5A2.5 2.5 0 0 1 6.5 4h2M15.5 4h2A2.5 2.5 0 0 1 20 6.5v2M20 15.5v2a2.5 2.5 0 0 1-2.5 2.5h-2M8.5 20h-2A2.5 2.5 0 0 1 4 17.5v-2"/><path d="M9 9.5v1.2M15 9.5v1.2M12.2 9.5v3.6h-1"/><path d="M9.5 15.5a3.6 3.6 0 0 0 5 0"/>',
};
function icon(name, cls = '') {
  return raw(`<svg class="icon${cls ? ` ${cls}` : ''}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name === 'diary' ? 'calendar' : name] || ''}</svg>`);
}
const chip = status => html`<span class="chip chip-${status}">${STATUS_LABELS[status]}</span>`;

function toggleRow(id, label, checked, hint = '', bind = '') {
  return html`<label class="row toggle" for="${id}">
    <span class="row-main"><span class="row-title wrap">${label}</span>${hint ? html`<small>${hint}</small>` : ''}</span>
    <span class="switch"><input type="checkbox" role="switch" id="${id}"${attr('checked', checked)}${bind ? raw(` data-bind="${escapeHtml(bind)}"`) : ''}><span class="track"></span></span>
  </label>`;
}
function field(label, bind, value, o = {}) {
  return html`<label class="field"><span class="field-label">${label}</span><input type="${o.type || 'text'}" data-bind="${bind}" data-kind="${o.kind || ''}" value="${value ?? ''}" inputmode="${o.inputmode || (o.type === 'email' ? 'email' : o.type === 'tel' ? 'tel' : 'text')}" placeholder="${o.placeholder || ''}" autocomplete="${o.autocomplete || 'off'}" autocapitalize="${o.autocapitalize || (o.type === 'email' ? 'off' : 'sentences')}"${attr('spellcheck="false"', o.type === 'email')}></label>`;
}
function textarea(label, bind, value, o = {}) {
  return html`<label class="field"><span class="field-label">${label}</span><textarea data-bind="${bind}" rows="${o.rows || 3}" placeholder="${o.placeholder || ''}" autocomplete="${o.autocomplete || 'off'}">${value ?? ''}</textarea></label>`;
}
function select(label, bind, options, o = {}) {
  return html`<label class="field"><span class="field-label">${label}</span><select data-bind="${bind}" data-kind="${o.kind || ''}">${options}</select></label>`;
}
function termsOptions(selected, withDefault) {
  const sel = selected === '' || selected == null ? null : Number(selected);
  const list = sel == null || TERMS.includes(sel) ? TERMS : [...TERMS, sel].sort((a, b) => a - b);
  return [
    withDefault ? html`<option value=""${attr('selected', sel == null)}>Default (${termsLabel(state.settings.termsDays)})</option>` : '',
    ...list.map(d => html`<option value="${d}"${attr('selected', sel === d)}>${termsLabel(d)}</option>`),
  ];
}
function setPath(obj, path, value) {
  const keys = path.split('.');
  let o = obj;
  for (const k of keys.slice(0, -1)) o = o[k] ??= {};
  o[keys[keys.length - 1]] = value;
}

// ---------------------------------------------------------------------------------------------
// Routing and rendering

function currentRoute() {
  const hash = location.hash.replace(/^#\/?/, '');
  const [path, query] = hash.split('?');
  return { parts: path.split('/').filter(Boolean).map(decodeURIComponent), params: new URLSearchParams(query || '') };
}
function navigate(path) {
  const target = `#/${path}`;
  if (location.hash === target) render(); else location.hash = target;
}
function replaceRoute(path) {
  history.replaceState(null, '', `#/${path}`);
}

function resolveView({ parts, params }) {
  const [a, b, c] = parts;
  if (!a || a === 'invoices') return InvoicesView();
  if (a === 'invoice' && b === 'new') return EditorView(null, params);
  if (a === 'invoice' && b && c === 'edit') return EditorView(b, params);
  if (a === 'invoice' && b) return DetailView(b, params);
  if (a === 'diary') return DiaryView(params);
  if (a === 'clients') return ClientsView();
  if (a === 'client' && b) return ClientView(b === 'new' ? null : b, params);
  if (a === 'summary') return SummaryView(params);
  if (a === 'settings') return SettingsView(params);
  if (a === 'bank') {
    replaceRoute('settings?section=bank');
    return SettingsView(new URLSearchParams('section=bank'));
  }
  return NotFoundView();
}

const appEl = document.getElementById('app');
function render({ keepScroll = false } = {}) {
  closeSheet();
  const y = window.scrollY;
  const view = resolveView(currentRoute());
  document.title = view.title === 'Invoices' ? 'Invoices' : `${view.title} · Invoices`;
  appEl.innerHTML = frame(view).s;
  view.mount?.(appEl.querySelector('#view'), appEl);
  window.scrollTo(0, keepScroll ? y : 0);
  view.after?.();
}
addEventListener('hashchange', () => render());

function frame(v) {
  return html`
    <header class="appbar">
      <div class="appbar-inner">
        <div class="appbar-side">${v.left || ''}</div>
        <h1 class="appbar-title">${v.title}</h1>
        <div class="appbar-side end">${v.right || ''}</div>
      </div>
    </header>
    <main id="view" class="view${v.tab ? ' has-tabs' : ''}${v.footer ? ' has-footer' : ''}">${v.body}</main>
    ${v.footer ? html`<div class="actionbar"><div class="actionbar-inner">${v.footer}</div></div>` : ''}
    ${v.tab ? tabbar(v.tab) : ''}`;
}
function backLink(path, label) {
  return html`<a class="appbar-btn back" href="#/${path}">${icon('back')}<span>${label}</span></a>`;
}
function tabbar(active) {
  const tabs = [['invoices', 'Invoices'], ['diary', 'Diary'], ['clients', 'Clients'], ['summary', 'Summary'], ['settings', 'Settings']];
  return html`<nav class="tabbar" aria-label="Sections"><div class="tabbar-inner">${tabs.map(([path, label]) =>
    html`<a class="tab" href="#/${path}"${attr('aria-current="page"', active === path)}>${icon(path)}<span>${label}</span></a>`)}</div></nav>`;
}

// ---------------------------------------------------------------------------------------------
// Invoices list

function InvoicesView() {
  const today = todayISO();
  const cur = state.settings.currency;
  const items = state.invoices.map(inv => ({
    inv,
    status: statusOf(inv, today, state.invoices),
    totals: calcTotals(inv),
    owed: outstandingPence(inv, state.invoices), // after any credit notes
    clientName: inv.snapshot?.client?.name || clientById(inv.clientId)?.name || '',
  }));
  items.sort((a, b) => (b.inv.issueDate || '').localeCompare(a.inv.issueDate || '')
    || String(b.inv.number).localeCompare(String(a.inv.number), 'en-GB', { numeric: true }));

  const inCurrency = items.filter(x => (x.inv.currency || cur) === cur);
  const sum = list => list.reduce((s, x) => s + x.totals.total, 0);
  const owed = list => list.reduce((s, x) => s + x.owed, 0);
  const isUnpaid = x => x.status === 'sent' || x.status === 'overdue';
  const unpaid = inCurrency.filter(isUnpaid);
  const overdue = inCurrency.filter(x => x.status === 'overdue');
  // "Paid" counts this year: the UK tax year unless a different year start is chosen on the Summary tab.
  const yearStart = state.settings.yearStart || 'tax';
  const year = yearRange(yearStartFor(today, yearStart), yearStart);
  const paid = inCurrency.filter(x => x.status === 'paid' && (x.inv.paidDate || '') >= year.start && (x.inv.paidDate || '') <= year.end);
  const paidKey = yearStart === 'tax' || Number(yearStart) === 1 ? `Paid ${year.label}` : 'Paid';
  const paidSub = yearStart === 'tax' ? 'this tax year' : Number(yearStart) === 1 ? 'this year' : `since ${fmtDate(year.start)}`;

  const filters = [['all', 'All'], ['draft', 'Drafts'], ['unpaid', 'Unpaid'], ['overdue', 'Overdue'], ['paid', 'Paid']];
  const matches = (x, f) => f === 'all' || (f === 'unpaid' ? isUnpaid(x) : x.status === f);
  const f = filters.some(([id]) => id === ui.filter) ? ui.filter : 'all';
  const shown = items.filter(x => matches(x, f));
  const emptyText = { draft: 'No drafts.', unpaid: 'Nothing waiting to be paid.', overdue: 'Nothing overdue.', paid: 'No paid invoices yet.', all: 'No invoices yet.' };

  const body = html`
    ${installHint()}
    ${state.meta.example ? html`<aside class="callout warn">
      <span class="callout-icon">${icon('info')}</span>
      <div class="callout-body"><strong>This is example data</strong><p>Clear it when you’re ready to add your own details and clients.</p></div>
      <button type="button" class="btn small" id="clear-example">Clear</button>
    </aside>` : ''}
    ${monthEndNudge()}
    ${setupCard()}
    ${backupReminder()}
    ${logDayCard()}
    ${items.length ? html`
      <section class="summary" aria-label="Totals">
        <div class="tile"><span class="tile-k">Unpaid</span><span class="tile-v">${moneyWhole(owed(unpaid))}</span><span class="tile-s">${plural(unpaid.length, 'invoice')}</span></div>
        <div class="tile${overdue.length ? ' alert' : ''}"><span class="tile-k">Overdue</span><span class="tile-v">${moneyWhole(owed(overdue))}</span><span class="tile-s">${plural(overdue.length, 'invoice')}</span></div>
        <a class="tile" href="#/summary" aria-label="Paid ${year.label}: ${moneyWhole(sum(paid))}. Open the summary"><span class="tile-k">${paidKey}</span><span class="tile-v">${moneyWhole(sum(paid), cur)}</span><span class="tile-s">${paidSub}</span></a>
      </section>
      <div class="filters" role="group" aria-label="Show">
        ${filters.map(([id, label]) => {
          const n = id === 'all' ? 0 : items.filter(x => matches(x, id)).length;
          return html`<button type="button" class="filter" data-filter="${id}" aria-pressed="${String(f === id)}">${label}${n ? html`<span class="filter-n">${n}</span>` : ''}</button>`;
        })}
      </div>
      ${shown.length ? html`<section class="group">${shown.map(invoiceRow)}</section>` : html`<p class="empty-line">${emptyText[f]}</p>`}
    ` : ''}`;

  return {
    title: 'Invoices',
    tab: 'invoices',
    right: html`<a class="appbar-btn pill" href="#/invoice/new">${icon('plus')}<span>New</span></a>`,
    body,
    mount(view) {
      view.querySelectorAll('[data-filter]').forEach(b => b.addEventListener('click', () => {
        ui.filter = b.dataset.filter;
        render({ keepScroll: true });
      }));
      const logDate = view.querySelector('#logday-date');
      logDate?.addEventListener('change', () => {
        if (!logDate.value) logDate.value = todayISO();
        view.querySelector('#logday-text').textContent = dayLabel(logDate.value);
        view.querySelector('#logday-booked').innerHTML = bookedRowsHtml(logDate.value).s ?? '';
      });
      view.querySelector('.logday')?.addEventListener('click', e => {
        const b = e.target.closest('[data-log-booking]');
        const booking = b && state.bookings.find(x => x.id === b.dataset.logBooking);
        if (booking) logBooking(booking);
      });
      view.querySelector('#hide-nudge')?.addEventListener('click', () => {
        state.meta.hideNudge = todayISO().slice(0, 7);
        persist();
        render({ keepScroll: true });
      });
      view.querySelectorAll('[data-log]').forEach(b => b.addEventListener('click', () => {
        const client = clientById(b.dataset.log);
        if (client) openLogDaySheet(client, logDate?.value || todayISO());
      }));
      view.querySelector('#log-trip')?.addEventListener('click', () => openTripSheet({ date: logDate?.value || todayISO() }));
      view.querySelector('#log-expense')?.addEventListener('click', () => openExpenseSheet({ date: logDate?.value || todayISO() }));
      view.querySelector('#load-example')?.addEventListener('click', loadExample);
      view.querySelector('#clear-example')?.addEventListener('click', clearExample);
      view.querySelector('#backup-now')?.addEventListener('click', exportBackup);
      view.querySelector('#hide-install')?.addEventListener('click', () => {
        state.meta.hideInstallHint = true;
        persist();
        render({ keepScroll: true });
      });
    },
  };
}

function invoiceRow({ inv, status, totals, owed, clientName }) {
  const cur = inv.currency || state.settings.currency;
  if (isCredit(inv)) {
    const original = invoiceById(inv.creditFor);
    return html`<a class="row inv-row" href="#/invoice/${inv.id}">
      <span class="row-main"><span class="row-title">${clientName || 'No client'}</span><span class="row-sub">${[inv.number, original ? `credit for ${original.number}` : 'credit note'].join(' · ')}</span></span>
      <span class="inv-side"><span class="inv-amount credit">−${moneyPence(totals.total, cur)}</span>${chip(status)}</span>
    </a>`;
  }
  const part = (status === 'sent' || status === 'overdue') && owed < totals.total; // partly credited
  const when = status === 'paid' ? `Paid ${fmtDate(inv.paidDate)}`
    : status === 'credited' ? 'Cancelled by credit note'
    : status === 'overdue' ? `${plural(diffDays(inv.dueDate, todayISO()), 'day')} overdue`
    : status === 'sent' ? `Due ${fmtDate(inv.dueDate)}`
    : totals.days ? `${plural(totals.days, 'day')} so far`
    : inv.lines.length ? fmtDate(inv.issueDate) : 'No days yet';
  return html`<a class="row inv-row" href="#/invoice/${inv.id}">
    <span class="row-main"><span class="row-title">${clientName || 'No client chosen'}</span><span class="row-sub">${[inv.number, when].filter(Boolean).join(' · ')}</span></span>
    <span class="inv-side"><span class="inv-amount">${moneyPence(part ? owed : totals.total, cur)}</span>${chip(status)}</span>
  </a>`;
}

function setupCard() {
  const p = state.profile;
  const steps = [
    [!!(p.businessName || p.yourName), 'Add your name and address', 'settings?section=details'],
    [hasBank(), 'Add your bank details', 'settings?section=bank'],
    [state.clients.length > 0, 'Add a client and their day rate', state.clients.length ? 'clients' : 'client/new'],
    [state.invoices.length > 0, 'Create your first invoice', 'invoice/new'],
  ];
  const done = steps.filter(s => s[0]).length;
  if (done === steps.length) return '';
  const empty = !state.clients.length && !state.invoices.length;
  return html`<section class="setup" aria-label="Getting started">
    <div class="setup-head"><h2>Get set up</h2><span>${done} of ${steps.length} done</span></div>
    <ol class="group steps">${steps.map(([ok, label, path]) => html`<li><a class="row step${ok ? ' done' : ''}" href="#/${path}">
      <span class="step-tick">${ok ? icon('check') : ''}</span>
      <span class="row-main"><span class="row-title">${label}</span></span>${icon('chevron', 'chev')}</a></li>`)}</ol>
    ${empty ? html`<button type="button" class="btn tinted block" id="load-example">Try it first with example data</button>` : ''}
  </section>`;
}

function installHint() {
  if (!isIOS || isStandalone() || state.meta.hideInstallHint) return '';
  return html`<aside class="callout info">
    <span class="callout-icon">${icon('share')}</span>
    <div class="callout-body"><strong>Add this app to your Home Screen</strong>
      <p>In Safari, tap <b>Share</b> (on newer iPhones it’s in the <b>•••</b> menu), then <b>Add to Home Screen</b>. Do this before you enter your details: the Home Screen app keeps its own storage, separate from Safari.</p></div>
    <button type="button" class="callout-close" id="hide-install" aria-label="Hide this tip">${icon('close')}</button>
  </aside>`;
}

function backupReminder() {
  if (state.meta.example || state.invoices.length < 3) return '';
  const last = state.meta.lastBackupAt;
  if (last && Date.now() - last < 30 * 86400000) return '';
  return html`<aside class="callout">
    <span class="callout-icon accent">${icon('download')}</span>
    <div class="callout-body"><strong>Back up your invoices</strong><p>They’re only stored on this phone. ${last ? `Last backup ${fmtDate(toISO(new Date(last)))}.` : 'You haven’t made a backup yet.'}</p></div>
    <button type="button" class="btn small tinted" id="backup-now">Back up</button>
  </aside>`;
}

// ---------------------------------------------------------------------------------------------
// Invoice editor

function newInvoice(clientId) {
  const s = state.settings;
  const today = todayISO();
  const inv = {
    id: uid(), number: formatNumber(s, s.nextNumber), clientId: null,
    issueDate: today, termsDays: Number(s.termsDays) || 0, dueDate: addDaysISO(today, s.termsDays),
    reference: '', lines: [], vatRate: 0, notes: s.notes || '', template: null, bankId: null,
    itemise: s.itemiseDays !== false, currency: s.currency || 'GBP',
    status: 'draft', sentDate: null, paidDate: null, snapshot: null,
    createdAt: Date.now(), updatedAt: Date.now(),
  };
  const client = clientById(clientId) || (state.clients.length === 1 ? state.clients[0] : null);
  if (client) applyClient(inv, client);
  return inv;
}

/** Fill an invoice with a client's defaults: payment terms, VAT, template, bank, reference and notes. */
function applyClient(inv, c) {
  const s = state.settings;
  const previous = clientById(inv.clientId);
  inv.clientId = c.id;
  inv.termsDays = c.termsDays ?? (Number(s.termsDays) || 0);
  inv.dueDate = addDaysISO(inv.issueDate, inv.termsDays);
  inv.vatRate = s.vatRegistered && c.chargeVat !== false ? Number(s.vatRate) || 0 : 0;
  inv.template = c.template || null;
  inv.bankId = c.bankId || null;
  if (c.reference || inv.reference === (previous?.reference || '')) inv.reference = c.reference || '';
  if (!inv.notes || inv.notes === s.notes || inv.notes === previous?.notes) inv.notes = c.notes || s.notes || '';
}

function EditorView(id, params) {
  const s = state.settings;
  let inv;
  let saved = !!id;
  if (id) {
    inv = invoiceById(id);
    if (!inv) return NotFoundView();
    freshenDates(inv);
    const cid = params.get('client');
    if (cid) {
      const c = clientById(cid);
      if (c) {
        applyClient(inv, c);
        if (inv.snapshot) inv.snapshot.client = JSON.parse(JSON.stringify(c));
        touch(inv);
        persist();
      }
      replaceRoute(`invoice/${inv.id}/edit`);
    }
  } else {
    inv = newInvoice(params.get('client'));
  }
  ui.expanded = null;
  const cur = inv.currency || s.currency;
  const clients = sortedClients();
  const showVat = s.vatRegistered || Number(inv.vatRate) > 0;
  const locked = inv.status !== 'draft' && inv.snapshot;
  const credit = isCredit(inv);
  const original = credit ? invoiceById(inv.creditFor) : null;
  const kind = credit ? 'credit note' : 'invoice';

  function save() {
    touch(inv);
    if (!saved) {
      state.invoices.push(inv);
      bumpNumberAfter(s, inv.number);
      saved = true;
      replaceRoute(`invoice/${inv.id}/edit`);
    }
    persist();
  }

  const body = html`
    ${locked ? html`<aside class="callout info">
      <span class="callout-icon">${icon('info')}</span>
      <div class="callout-body"><p>This ${kind} has been ${inv.status === 'paid' ? 'paid' : credit ? 'issued' : 'sent'}, so it keeps the details it was sent with, even if you change them in Settings.</p>
      <button type="button" class="link-btn" id="refresh-details">Use my current details instead</button></div>
    </aside>` : ''}
    ${credit ? html`<section class="group">
      <div class="row"><span class="row-main"><span class="row-title">${clientById(inv.clientId)?.name || inv.snapshot?.client?.name || 'Client'}</span>
        <span class="row-sub">Credit for invoice ${original?.number || ''}${original ? `, ${moneyPence(calcTotals(original).total)}` : ''}</span></span></div>
    </section>` : html`<section class="group">
      <label class="field"><span class="field-label">Client</span>
        <select id="f-client">
          ${!inv.clientId ? html`<option value="" selected disabled>Choose a client</option>` : ''}
          ${clients.map(c => html`<option value="${c.id}"${attr('selected', c.id === inv.clientId)}>${c.name}</option>`)}
          <option value="__new">＋ Add a new client…</option>
        </select>
      </label>
    </section>`}

    <section class="group">
      <div class="field-row">
        <label class="field"><span class="field-label">${credit ? 'Credit note number' : 'Invoice number'}</span><input id="f-number" value="${inv.number}" autocomplete="off" autocapitalize="characters" spellcheck="false"></label>
        <label class="field"><span class="field-label">Reference / PO</span><input id="f-ref" value="${inv.reference || ''}" placeholder="Optional" autocomplete="off"></label>
      </div>
      ${credit ? html`<label class="field"><span class="field-label">Credit note date</span><input type="date" id="f-issue" value="${inv.issueDate}"></label>` : html`<div class="field-row">
        <label class="field"><span class="field-label">Invoice date</span><input type="date" id="f-issue" value="${inv.issueDate}"></label>
        <label class="field"><span class="field-label">Due date</span><input type="date" id="f-due" value="${inv.dueDate}"></label>
      </div>
      <p class="field-note" id="terms-note">${termsNote(inv)}</p>`}
    </section>
    <p class="warn-note" id="number-warn"${attr('hidden', !numberTaken(inv))}>Another ${kind} already uses this number.</p>

    <div class="section-head"><h2>${credit ? 'Credited' : 'Work'}</h2><span id="work-summary"></span></div>
    ${credit ? html`<p class="section-note">Everything from the invoice is here to start with. Remove what you’re not crediting, or change the amounts.</p>` : ''}
    <p class="period-line" id="period-line" hidden></p>
    <section class="group lines" id="lines"></section>
    ${credit ? html`<button type="button" class="btn tinted block" id="add-item">${icon('plus')}Add an amount</button>` : html`<div class="btn-pair">
      <button type="button" class="btn tinted" id="add-days">${icon('calendar')}Add days</button>
      <button type="button" class="btn tinted" id="add-item">${icon('plus')}Add item</button>
    </div>`}
    <section class="group totals" id="totals"></section>

    <h2 class="section-title">On the invoice</h2>
    <section class="group">
      ${showVat ? toggleRow('f-vat', `Charge VAT at ${fmtQty(Number(inv.vatRate) || Number(s.vatRate) || 20)}%`, Number(inv.vatRate) > 0) : ''}
      ${toggleRow('f-itemise', 'List each day on its own line', inv.itemise !== false, 'Off: days at the same rate become one line with their dates listed.')}
      ${state.banks.length > 1 && !credit ? html`<label class="field"><span class="field-label">Bank account</span><select id="f-bank">
        <option value=""${attr('selected', !inv.bankId)}>Default account</option>
        ${state.banks.map(b => html`<option value="${b.id}"${attr('selected', b.id === inv.bankId)}>${b.label || b.bankName || b.accountName}</option>`)}
      </select></label>` : ''}
      ${credit ? html`<label class="field"><span class="field-label">Reason for the credit (shown on it)</span><textarea id="f-notes" rows="2" placeholder="e.g. 3 November was charged twice">${inv.notes || ''}</textarea></label>`
        : html`<label class="field"><span class="field-label">Notes</span><textarea id="f-notes" rows="2" placeholder="e.g. Thank you for your business.">${inv.notes || ''}</textarea></label>`}
    </section>
    ${saved ? html`<button type="button" class="btn plain danger block" id="delete">${icon('trash')}Delete ${kind}</button>` : ''}`;

  return {
    title: saved ? `Edit ${inv.number}` : 'New invoice',
    left: saved ? backLink(`invoice/${inv.id}`, credit ? 'Credit note' : 'Invoice') : backLink('invoices', 'Invoices'),
    body,
    footer: html`<button type="button" class="btn primary" id="go-preview">Preview ${kind}</button>`,
    mount(view, root) {
      const $ = sel => root.querySelector(sel);
      const linesEl = $('#lines');
      // "Invoice for dates 01/10/2026 to 31/10/2026", worked out from the days unless set by hand.
      const drawPeriod = () => {
        const p = credit ? null : periodOf(inv); // a credit note refers to its invoice instead
        const el = $('#period-line');
        el.hidden = !p;
        el.innerHTML = p ? html`Invoice for dates <b>${fmtDateUK(p.from)}</b> to <b>${fmtDateUK(p.to)}</b> <button type="button" class="link-btn" id="period-edit">Change</button>`.s : '';
      };
      const drawLines = () => {
        linesEl.innerHTML = linesHtml(inv, cur).s;
        $('#work-summary').textContent = workSummary(inv);
        drawPeriod();
      };
      const drawTotals = () => { $('#totals').innerHTML = totalsHtml(inv, cur).s; };
      drawLines();
      drawTotals();
      $('#period-line').addEventListener('click', e => {
        if (e.target.closest('#period-edit')) openPeriodSheet(inv, () => { drawPeriod(); save(); });
      });

      $('#refresh-details')?.addEventListener('click', () => {
        inv.snapshot = snapshotFor(inv, state);
        save();
        toast('Updated to your current details');
      });
      $('#f-client')?.addEventListener('change', e => {
        const v = e.target.value;
        if (v === '__new') {
          save();
          navigate(`client/new?return=${inv.id}`);
          return;
        }
        const c = clientById(v);
        if (!c) return;
        applyClient(inv, c);
        if (inv.snapshot) inv.snapshot.client = JSON.parse(JSON.stringify(c));
        save();
        render({ keepScroll: true });
      });
      $('#f-number').addEventListener('input', e => {
        inv.number = e.target.value.trim();
        $('#number-warn').hidden = !numberTaken(inv);
        if (saved) persist();
      });
      $('#f-number').addEventListener('change', () => {
        save();
        if (credit) bumpCreditAfter(s, inv.number); else bumpNumberAfter(s, inv.number);
        persist();
      });
      $('#f-ref').addEventListener('input', e => { inv.reference = e.target.value; save(); });
      // Setting a date by hand stops the draft re-dating itself to the day it's opened.
      $('#f-issue').addEventListener('change', e => {
        if (!e.target.value) { e.target.value = inv.issueDate; return; }
        inv.issueDate = e.target.value;
        inv.dueDate = credit ? inv.issueDate : addDaysISO(inv.issueDate, inv.termsDays ?? s.termsDays);
        inv.autoDates = false;
        if ($('#f-due')) $('#f-due').value = inv.dueDate;
        if ($('#terms-note')) $('#terms-note').textContent = termsNote(inv);
        save();
      });
      $('#f-due')?.addEventListener('change', e => {
        if (!e.target.value) { e.target.value = inv.dueDate; return; }
        inv.dueDate = e.target.value;
        inv.termsDays = Math.max(0, diffDays(inv.issueDate, inv.dueDate));
        inv.autoDates = false;
        $('#terms-note').textContent = termsNote(inv);
        save();
      });

      linesEl.addEventListener('click', e => {
        const fill = e.target.closest('[data-fill]');
        if (fill) {
          const line = inv.lines.find(l => l.id === fill.closest('[data-line]')?.dataset.line);
          if (!line) return;
          const kind = fill.dataset.fill;
          // HMRC's approved mileage rate for cars and vans: 45p a mile for the first 10,000 business miles.
          if (kind === 'mileage') Object.assign(line, { description: 'Mileage', rate: 0.45, qty: Number(line.qty) > 1 ? line.qty : 0 });
          else line.description = kind === 'parking' ? 'Parking' : 'Travel';
          drawLines();
          drawTotals();
          save();
          linesEl.querySelector(`[data-line="${line.id}"] [data-f="${kind === 'mileage' ? 'qty' : 'rate'}"]`)?.focus();
          return;
        }
        const btn = e.target.closest('[data-act]');
        if (!btn) return;
        const lineEl = btn.closest('[data-line]');
        const line = inv.lines.find(l => l.id === lineEl?.dataset.line);
        if (!line) return;
        if (btn.dataset.act === 'toggle') {
          ui.expanded = ui.expanded === line.id ? null : line.id;
          inv.lines = sortLines(inv.lines);
          drawLines();
          if (ui.expanded) linesEl.querySelector(`[data-line="${line.id}"]`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
        } else if (btn.dataset.act === 'remove') {
          inv.lines = inv.lines.filter(l => l !== line);
          ui.expanded = null;
          drawLines();
          drawTotals();
          save();
        }
      });
      linesEl.addEventListener('input', e => {
        const f = e.target.dataset.f;
        const lineEl = e.target.closest('[data-line]');
        const line = inv.lines.find(l => l.id === lineEl?.dataset.line);
        if (!f || !line) return;
        line[f] = f === 'qty' || f === 'rate' ? parseAmount(e.target.value) : e.target.value;
        updateLineSummary(lineEl, line, cur);
        $('#work-summary').textContent = workSummary(inv);
        if (f === 'date') drawPeriod();
        drawTotals();
        save();
      });
      $('#add-days')?.addEventListener('click', () => openDaysSheet(inv, () => {
        inv.lines = sortLines(inv.lines);
        ui.expanded = null;
        drawLines();
        drawTotals();
        save();
      }));
      $('#add-item').addEventListener('click', () => {
        const line = { id: uid(), date: '', description: '', qty: 1, rate: 0 };
        inv.lines.push(line);
        ui.expanded = line.id;
        drawLines();
        drawTotals();
        save();
        linesEl.querySelector(`[data-line="${line.id}"] [data-f="description"]`)?.focus();
      });
      $('#f-vat')?.addEventListener('change', e => {
        inv.vatRate = e.target.checked ? (Number(s.vatRate) || 20) : 0;
        drawTotals();
        save();
      });
      $('#f-itemise').addEventListener('change', e => { inv.itemise = e.target.checked; save(); });
      $('#f-bank')?.addEventListener('change', e => {
        inv.bankId = e.target.value || null;
        if (inv.snapshot) inv.snapshot.bank = JSON.parse(JSON.stringify(bankById(inv.bankId) || bankById(state.defaultBankId) || null));
        save();
      });
      $('#f-notes').addEventListener('input', e => { inv.notes = e.target.value; save(); });
      $('#delete')?.addEventListener('click', () => deleteInvoice(inv));
      $('#go-preview').addEventListener('click', () => {
        save();
        navigate(`invoice/${inv.id}`);
      });
    },
  };
}

function numberTaken(inv) {
  return !!inv.number && state.invoices.some(o => o.id !== inv.id && o.number === inv.number);
}
function termsNote(inv) {
  const d = diffDays(inv.issueDate, inv.dueDate);
  const terms = d <= 0 ? 'Payment due on receipt' : `Payment due within ${plural(d, 'day')}`;
  return inv.autoDates && inv.status === 'draft' ? `${terms}. Dated the day you open it, until you send it or set a date.` : terms;
}
function workSummary(inv) {
  const t = calcTotals(inv);
  const items = inv.lines.filter(l => !l.date).length;
  return [t.days ? plural(t.days, 'day') : '', items ? plural(items, 'other item') : ''].filter(Boolean).join(' + ');
}
function linesHtml(inv, cur) {
  if (!inv.lines.length) {
    if (isCredit(inv)) return html`<div class="lines-empty"><p><b>Nothing to credit yet</b></p><p>Tap <b>Add an amount</b> to say what you’re crediting.</p></div>`;
    return html`<div class="lines-empty"><p><b>No days added yet</b></p><p>Tap <b>Add days</b> and pick the dates you worked from a calendar.</p></div>`;
  }
  return html`${inv.lines.map(l => lineHtml(l, cur, ui.expanded === l.id))}`;
}
function lineDateHtml(l) {
  const d = parseISO(l.date);
  if (!d) return html`<span class="line-date item"><span class="ld-day">Item</span></span>`;
  return html`<span class="line-date"><span class="ld-wd">${WEEKDAYS[d.getDay()]}</span><span class="ld-day">${d.getDate()} ${MONTHS[d.getMonth()]}</span></span>`;
}
const lineSub = (l, cur) => `${fmtQty(l.qty)} × ${money(Number(l.rate) || 0, cur)}`;
function lineHtml(l, cur, open) {
  return html`<div class="line${open ? ' open' : ''}" data-line="${l.id}">
    <button type="button" class="line-summary" data-act="toggle" aria-expanded="${String(open)}">
      ${lineDateHtml(l)}
      <span class="line-desc"><span class="line-desc-text">${lineText(l)}</span><span class="line-sub">${lineSub(l, cur)}</span></span>
      <span class="line-amount">${moneyPence(linePence(l), cur)}</span>
    </button>
    ${open ? html`<div class="line-editor">
      <div class="field-row">
        <label class="field"><span class="field-label">Date</span><input type="date" data-f="date" value="${l.date || ''}"></label>
        <label class="field"><span class="field-label">${l.date ? 'Days' : isMileage(l) ? 'Miles' : 'Quantity'}</span><input data-f="qty" inputmode="decimal" value="${fmtQty(l.qty)}" autocomplete="off"></label>
      </div>
      <label class="field"><span class="field-label">Description</span><input data-f="description" value="${l.description || ''}" autocomplete="off" placeholder="e.g. Mileage, parking, materials"></label>
      ${l.date ? html`<label class="field"><span class="field-label">Branch or place (optional)</span><input data-f="location" value="${l.location || ''}" autocomplete="off" autocapitalize="words" placeholder="e.g. JL, Sutton"></label>` : ''}
      ${!l.date ? html`<div class="quick-fill" role="group" aria-label="Common items">
        <button type="button" class="chip-btn" data-fill="mileage">Mileage at 45p a mile</button>
        <button type="button" class="chip-btn" data-fill="parking">Parking</button>
        <button type="button" class="chip-btn" data-fill="travel">Travel</button>
      </div>` : ''}
      <label class="field"><span class="field-label">Rate (${currencySymbol(cur)})</span><input data-f="rate" inputmode="decimal" value="${numInput(l.rate)}" autocomplete="off" placeholder="0.00"></label>
      <div class="line-actions">
        <button type="button" class="btn plain danger small" data-act="remove">${icon('trash')}Remove</button>
        <button type="button" class="btn tinted small" data-act="toggle">Done</button>
      </div>
    </div>` : ''}
  </div>`;
}
function updateLineSummary(el, l, cur) {
  el.querySelector('.line-date').outerHTML = lineDateHtml(l).s;
  el.querySelector('.line-desc-text').textContent = lineText(l);
  el.querySelector('.line-sub').textContent = lineSub(l, cur);
  el.querySelector('.line-amount').textContent = moneyPence(linePence(l), cur);
}
function totalsHtml(inv, cur) {
  const t = calcTotals(inv);
  return html`
    ${t.vatRate > 0 ? html`
      <div class="tot-row"><span>Net total</span><span>${moneyPence(t.subtotal, cur)}</span></div>
      <div class="tot-row"><span>VAT at ${fmtQty(t.vatRate)}%</span><span>${moneyPence(t.vat, cur)}</span></div>` : ''}
    <div class="tot-row grand"><span>Total</span><span>${moneyPence(t.total, cur)}</span></div>`;
}

// Calendar sheet for picking the days worked. Weekdays and weekends get the client's own rate and wording,
// half days are charged at half the rate, and a branch or place can be added to each day.
function openDaysSheet(inv, onAdd) {
  const client = clientById(inv.clientId);
  const s = state.settings;
  const existing = new Set(inv.lines.filter(l => l.date).map(l => l.date));
  // Open on the month of the last day added, or the month the invoice is for (e.g. next month's invoice).
  const anchor = parseISO([...existing].sort().pop() || inv.periodFrom || todayISO());
  let year = anchor.getFullYear();
  let month = anchor.getMonth();
  const picked = new Set();
  let half = false;
  const places = recentPlaces(client?.id);
  const weekendRate = client && client.weekendRate !== '' && client.weekendRate != null ? client.weekendRate : '';

  const { el } = openSheet(html`
    <div class="sheet-head"><button type="button" class="link-btn" data-close>Cancel</button><h2>Add days worked</h2><span></span></div>
    ${client ? '' : html`<p class="sheet-note">Tip: choose the client first and their rates fill in for you.</p>`}
    <div class="cal" id="cal"></div>
    <section class="group">
      <div class="field"><span class="field-label">Each day is</span>
        <div class="seg" id="d-len" role="group" aria-label="Day length"><button type="button" data-half="0" aria-pressed="true">Full day</button><button type="button" data-half="1" aria-pressed="false">Half day</button></div>
      </div>
      <div class="field-row">
        <label class="field"><span class="field-label">Weekday rate (£)</span><input id="d-wd" inputmode="decimal" value="${numInput(client?.dayRate ?? '')}" placeholder="0.00" autocomplete="off"></label>
        <label class="field"><span class="field-label">Weekend rate (£)</span><input id="d-we" inputmode="decimal" value="${numInput(weekendRate)}" placeholder="Same as weekday" autocomplete="off"></label>
      </div>
      <label class="field"><span class="field-label">Branch or place (optional)</span><input id="d-loc" placeholder="e.g. JL, Sutton" autocomplete="off" autocapitalize="words"></label>
      ${places.length ? html`<div class="quick-fill" id="d-places" role="group" aria-label="Places you've used before">${places.map(p => html`<button type="button" class="chip-btn" data-place="${p}">${p}</button>`)}</div>` : ''}
    </section>
    <div class="days-summary" id="d-summary" aria-live="polite"></div>
    <button type="button" class="btn primary block" id="d-add" disabled>Pick days on the calendar</button>
  `, { label: 'Add days worked' });

  const $ = sel => el.querySelector(sel);
  const cal = $('#cal');
  const addBtn = $('#d-add');
  const lineFor = iso => dayLineFor(client, s, iso, {
    half, location: $('#d-loc').value, weekdayRate: $('#d-wd').value, weekendRate: $('#d-we').value,
  });
  const draw = () => {
    cal.innerHTML = calendarHtml(year, month, picked, existing).s;
    const lines = [...picked].sort().map(lineFor);
    // What will be added, grouped: "4 × Full Weekday  £1,400.00"
    const groups = new Map();
    for (const l of lines) {
      const key = `${lineText(l)}|${l.rate}|${l.qty}`;
      const g = groups.get(key) || { text: lineText(l), pence: 0, n: 0 };
      g.n += 1;
      g.pence += linePence(l);
      groups.set(key, g);
    }
    $('#d-summary').innerHTML = lines.length ? html`
      ${[...groups.values()].map(g => html`<div class="sum-row"><span>${g.n} × ${g.text}</span><span>${moneyPence(g.pence)}</span></div>`)}
      <div class="sum-row total"><span>Adds to the invoice</span><span>${moneyPence(lines.reduce((t, l) => t + linePence(l), 0))}</span></div>`.s : '';
    addBtn.disabled = !lines.length;
    addBtn.textContent = lines.length ? `Add ${half ? plural(lines.length, 'half day', 'half days') : plural(lines.length, 'day')}` : 'Pick days on the calendar';
  };
  draw();

  cal.addEventListener('click', e => {
    const day = e.target.closest('[data-date]');
    if (day) {
      if (day.disabled) return;
      const d = day.dataset.date;
      if (picked.has(d)) picked.delete(d); else picked.add(d);
      draw();
      return;
    }
    const nav = e.target.closest('[data-nav]');
    if (nav) {
      month += Number(nav.dataset.nav);
      if (month < 0) { month = 11; year--; }
      if (month > 11) { month = 0; year++; }
      draw();
      return;
    }
    const quick = e.target.closest('[data-quick]');
    if (quick?.dataset.quick === 'weekdays') {
      const today = todayISO();
      const last = new Date(year, month + 1, 0).getDate();
      for (let d = 1; d <= last; d++) {
        const date = new Date(year, month, d);
        const iso = toISO(date);
        if (date.getDay() === 0 || date.getDay() === 6 || existing.has(iso) || iso > today) continue;
        picked.add(iso);
      }
      draw();
    } else if (quick?.dataset.quick === 'clear') {
      for (const d of [...picked]) if (d.startsWith(`${year}-${String(month + 1).padStart(2, '0')}`)) picked.delete(d);
      draw();
    }
  });
  $('#d-len').addEventListener('click', e => {
    const b = e.target.closest('[data-half]');
    if (!b) return;
    half = b.dataset.half === '1';
    el.querySelectorAll('#d-len [data-half]').forEach(x => x.setAttribute('aria-pressed', String(x === b)));
    draw();
  });
  for (const id of ['#d-wd', '#d-we', '#d-loc']) $(id).addEventListener('input', draw);
  $('#d-places')?.addEventListener('click', e => {
    const b = e.target.closest('[data-place]');
    if (!b) return;
    $('#d-loc').value = $('#d-loc').value === b.dataset.place ? '' : b.dataset.place;
    el.querySelectorAll('#d-places [data-place]').forEach(x => x.setAttribute('aria-pressed', String(x.dataset.place === $('#d-loc').value)));
    draw();
  });
  addBtn.addEventListener('click', () => {
    const dates = [...picked].sort();
    for (const iso of dates) inv.lines.push({ id: uid(), ...lineFor(iso) });
    closeSheet();
    onAdd();
    toast(`Added ${half ? plural(dates.length, 'half day', 'half days') : plural(dates.length, 'day')}`);
  });
}

/** "Invoice for dates" sheet: normally worked out from the days, but can be set by hand. */
function openPeriodSheet(inv, onDone) {
  const p = periodOf(inv) || { from: inv.issueDate, to: inv.issueDate };
  const { el } = openSheet(html`
    <div class="sheet-head"><button type="button" class="link-btn" data-close>Cancel</button><h2>Invoice for dates</h2><span></span></div>
    <p class="sheet-note">Worked out from the days you add: the whole month when they're all in one month. Change it here if you need to.</p>
    <section class="group"><div class="field-row">
      <label class="field"><span class="field-label">From</span><input type="date" id="p-from" value="${p.from}"></label>
      <label class="field"><span class="field-label">To</span><input type="date" id="p-to" value="${p.to}"></label>
    </div></section>
    <button type="button" class="btn primary block" id="p-save">Save dates</button>
    ${inv.periodFrom ? html`<button type="button" class="btn plain block" id="p-auto">Work it out from the days again</button>` : ''}`, { label: 'Invoice for dates' });
  el.querySelector('#p-save').addEventListener('click', () => {
    let from = el.querySelector('#p-from').value;
    let to = el.querySelector('#p-to').value;
    if (!from || !to) { toast('Choose both dates'); return; }
    if (from > to) [from, to] = [to, from];
    Object.assign(inv, { periodFrom: from, periodTo: to });
    closeSheet();
    onDone();
  });
  el.querySelector('#p-auto')?.addEventListener('click', () => {
    Object.assign(inv, { periodFrom: '', periodTo: '' });
    closeSheet();
    onDone();
  });
}

function calendarHtml(year, month, picked, existing) {
  const first = new Date(year, month, 1);
  const offset = (first.getDay() + 6) % 7; // weeks start on Monday
  const days = new Date(year, month + 1, 0).getDate();
  const today = todayISO();
  const monthKey = `${year}-${String(month + 1).padStart(2, '0')}`;
  const pickedHere = [...picked].filter(d => d.startsWith(monthKey)).length;
  const cells = [];
  for (let i = 0; i < offset; i++) cells.push(html`<span></span>`);
  for (let d = 1; d <= days; d++) {
    const date = new Date(year, month, d);
    const iso = toISO(date);
    const weekend = date.getDay() === 0 || date.getDay() === 6;
    const added = existing.has(iso);
    const cls = ['cal-day', weekend && 'weekend', added && 'added', iso === today && 'today'].filter(Boolean).join(' ');
    const label = `${WEEKDAYS[date.getDay()]} ${d} ${MONTHS_LONG[month]}${added ? ', already on this invoice' : ''}`;
    cells.push(html`<button type="button" class="${cls}" data-date="${iso}" aria-label="${label}" aria-pressed="${String(picked.has(iso))}"${attr('disabled', added)}>${d}</button>`);
  }
  const thisMonth = today.startsWith(monthKey);
  return html`
    <div class="cal-nav">
      <button type="button" class="cal-arrow" data-nav="-1" aria-label="Previous month">${icon('back')}</button>
      <div class="cal-title" aria-live="polite">${MONTHS_LONG[month]} ${year}</div>
      <button type="button" class="cal-arrow" data-nav="1" aria-label="Next month">${icon('chevron')}</button>
    </div>
    <div class="cal-grid">${['M', 'T', 'W', 'T', 'F', 'S', 'S'].map(x => html`<span class="cal-dow" aria-hidden="true">${x}</span>`)}${cells}</div>
    <div class="cal-foot">
      <button type="button" class="btn plain small" data-quick="weekdays">${thisMonth ? 'Weekdays up to today' : 'All weekdays'}</button>
      ${pickedHere ? html`<button type="button" class="btn plain small" data-quick="clear">Clear</button>` : html`<span class="cal-legend">${existing.size ? html`<span class="dot"></span>Already added` : ''}</span>`}
    </div>`;
}

// ---------------------------------------------------------------------------------------------
// Invoice detail: preview, share, status

function DetailView(id, params = new URLSearchParams()) {
  const inv = invoiceById(id);
  if (!inv) return NotFoundView();
  freshenDates(inv);
  const status = statusOf(inv, todayISO(), state.invoices);
  const credit = isCredit(inv);
  const kind = credit ? 'credit note' : 'invoice';
  let vm = buildViewModel(inv, state);
  const templateId = inv.template || state.settings.template;
  let pdf = null;
  let pages = [];
  let scale = 1;
  let combined = false;
  try {
    let doc = renderInvoice(vm, templateId); // shrinks the print as needed to fit one page
    // Still too long even at the smallest print size: combine days at the same rate into one line.
    if (doc.pages.length > 1 && inv.itemise !== false && inv.lines.filter(l => l.date).length > 1) {
      const groupedVm = buildViewModel({ ...inv, itemise: false }, state);
      const grouped = renderInvoice(groupedVm, templateId);
      if (grouped.pages.length < doc.pages.length) {
        vm = groupedVm;
        doc = grouped;
        combined = true;
      }
    }
    scale = doc.scale || 1;
    pdf = { bytes: toPdf(doc, vm.meta), name: vm.fileName };
    pages = doc.pages.map((_, i) => toSvg(doc, i));
  } catch (err) {
    console.error(err);
  }
  const fitNote = [
    pages.length > 1 ? plural(pages.length, 'page') : 'One page',
    scale < 1 ? `print reduced to ${Math.round(scale * 100)}% to fit` : '',
    combined ? 'days at the same rate combined to fit' : '',
    'tap to zoom',
  ].filter(Boolean).join(' · ');

  const issues = [];
  if (!inv.clientId && !inv.snapshot) issues.push([`Choose a client for this ${kind}.`, `invoice/${inv.id}/edit`, 'Edit']);
  if (!inv.lines.length) issues.push([credit ? 'Add what you’re crediting.' : 'Add the days you worked.', `invoice/${inv.id}/edit`, 'Edit']);
  if (!state.profile.businessName && !state.profile.yourName) issues.push(['Add your name or business name.', 'settings?section=details', 'Settings']);
  if (!credit && !vm.bank.length) issues.push(['Add your bank details so the client knows where to pay.', 'settings?section=bank', 'Add']);
  if (credit && !inv.notes?.trim()) issues.push(['Add the reason for the credit.', `invoice/${inv.id}/edit`, 'Edit']);
  const client = clientById(inv.clientId) || inv.snapshot?.client || null;
  const reminders = inv.reminders || [];
  const lastReminder = reminders[reminders.length - 1];
  const nextFrom = parseISO(periodOf(inv)?.from || inv.issueDate) || new Date();
  const nextMonthName = MONTHS_LONG[(nextFrom.getMonth() + 1) % 12];
  const clientName = client?.name || '';
  const original = credit ? invoiceById(inv.creditFor) : null;
  const credits = credit ? [] : creditsFor(inv, state.invoices);
  const draftCredits = credit ? [] : state.invoices.filter(c => isCredit(c) && c.creditFor === inv.id && c.status === 'draft');
  const owed = outstandingPence(inv, state.invoices);
  const canCredit = !credit && ['sent', 'overdue', 'paid'].includes(status);
  const pdfFile = () => new File([pdf.bytes], pdf.name, { type: 'application/pdf' });
  const markSent = () => { setStatus(inv, 'sent'); render({ keepScroll: true }); toast(credit ? 'Credit note issued' : 'Marked as sent'); };
  const noteReminder = () => {
    inv.reminders = [...(inv.reminders || []), todayISO()];
    touch(inv);
    persist();
    render({ keepScroll: true });
  };

  const body = html`
    <div class="status-strip">${chip(status)}<span>${statusLine(inv, status)}</span></div>
    ${status === 'overdue' ? html`<button type="button" class="callout alert" id="remind-top">
      <span class="callout-icon">${icon('bell')}</span>
      <span class="callout-body"><strong>${reminders.length ? 'Still not paid?' : 'Not paid yet?'}</strong><span>${lastReminder ? `You last reminded them on ${fmtDate(lastReminder)}. Send another, with the invoice attached.` : 'Send a polite reminder, with the invoice attached.'}</span></span>
      <span class="callout-link">Remind</span>
    </button>` : ''}
    ${original ? html`<a class="callout info" href="#/invoice/${original.id}"><span class="callout-icon">${icon('credit')}</span><span class="callout-body">Credit for invoice <b>${original.number}</b>, ${moneyPence(calcTotals(original).total)}</span><span class="callout-link">View</span></a>` : ''}
    ${credits.length || draftCredits.length ? html`<section class="group">${[...credits, ...draftCredits].map(c => html`<a class="row" href="#/invoice/${c.id}">
      <span class="row-icon">${icon('credit')}</span><span class="row-main"><span class="row-title">Credit note ${c.number}</span><span class="row-sub">${c.status === 'draft' ? 'Draft, not issued yet' : `Issued ${fmtDate(c.sentDate || c.issueDate)}`}</span></span>
      <span class="row-value">−${moneyPence(calcTotals(c).total)}</span>${icon('chevron', 'chev')}</a>`)}
      ${credits.length && status !== 'paid' ? html`<div class="row"><span class="row-main"><span class="row-title">Still owed</span></span><span class="row-value">${moneyPence(owed)}</span></div>` : ''}
    </section>` : ''}
    ${issues.map(([msg, path, label]) => html`<a class="callout warn" href="#/${path}"><span class="callout-icon">${icon('warn')}</span><span class="callout-body">${msg}</span><span class="callout-link">${label}</span></a>`)}
    <button type="button" class="style-btn" id="style-btn">
      <span class="style-btn-k">Style</span><span class="style-btn-v">${styleName(templateId)}</span><span class="style-btn-change">Change</span>${icon('chevron')}
    </button>
    ${pages.length ? html`<div class="pages" id="pages">${pages.map(svg => html`<div class="page-frame">${raw(svg)}</div>`)}</div>
      <p class="hint">${fitNote}</p>`
      : html`<p class="error-note">This ${kind} couldn’t be drawn. Try editing it, or pick another style.</p>`}
    <h2 class="section-title">Status</h2>
    <section class="group">
      ${status === 'sent' || status === 'overdue' ? html`<button type="button" class="row action" id="remind">${icon('bell')}<span class="row-main"><span class="row-title">Send a payment reminder</span><span class="row-sub">${lastReminder ? `${plural(reminders.length, 'reminder')} sent, the last on ${fmtDate(lastReminder)}` : 'Uses your reminder wording, with the invoice attached'}</span></span></button>` : ''}
      ${statusActions(status, credit)}
    </section>
    <section class="group">
      ${!credit && status !== 'draft' && inv.clientId && clientById(inv.clientId) ? html`<button type="button" class="row action" id="next-month">${icon('repeat')}<span class="row-main"><span class="row-title">Start ${nextMonthName}’s invoice</span><span class="row-sub">${clientName ? `For ${clientName}, ` : ''}with the same rates and style. Add the days as you go.</span></span></button>` : ''}
      ${canCredit && owed > 0 || canCredit && status === 'paid' ? html`<button type="button" class="row action" id="credit-note">${icon('credit')}<span class="row-main"><span class="row-title">Issue a credit note</span><span class="row-sub">To cancel this invoice or take something off it</span></span></button>` : ''}
      ${credit ? '' : html`<button type="button" class="row action" id="duplicate">${icon('copy')}<span class="row-main"><span class="row-title">Duplicate invoice</span></span></button>`}
      <button type="button" class="row action danger" id="delete">${icon('trash')}<span class="row-main"><span class="row-title">Delete ${kind}</span></span></button>
    </section>`;

  return {
    title: inv.number || (credit ? 'Credit note' : 'Invoice'),
    left: backLink('invoices', 'Invoices'),
    right: html`<a class="appbar-btn" href="#/invoice/${inv.id}/edit">Edit</a>`,
    body,
    footer: html`<button type="button" class="btn primary" id="share"${attr('disabled', !pdf)}>${icon('share')}${credit ? 'Send credit note' : status === 'draft' ? 'Send invoice' : 'Send again'}</button>`,
    mount(view, root) {
      const $ = sel => root.querySelector(sel);
      $('#style-btn').addEventListener('click', () => openStylePicker({
        title: `Style for this ${kind}`, current: inv.template || '', vm, withDefault: true,
        onPick: id => {
          inv.template = id || null;
          touch(inv);
          persist();
          render({ keepScroll: true });
          toast(`Style: ${styleName(id)}`);
        },
      }));
      $('#pages')?.addEventListener('click', e => e.currentTarget.classList.toggle('zoomed'));
      $('#share').addEventListener('click', async () => {
        if (!pdf) return;
        // Catch the common slips before it goes out.
        if (issues.length) {
          const ok = await confirmSheet({
            title: 'Before you send it',
            message: issues.map(([msg]) => msg).join(' '),
            confirmLabel: 'Carry on',
            cancelLabel: 'Go back and fix it',
          });
          if (!ok) return;
        }
        openSendSheet({
          title: credit ? 'Send credit note' : 'Send invoice',
          use: credit ? 'credit' : 'invoice',
          inv, client,
          values: messageValues({ profile: state.profile, client, inv, vm, original }),
          files: [pdfFile()],
          extraFiles: credit ? null : receiptFilesFor(inv),
          after: inv.status === 'draft' ? { question: credit ? 'Sent it? Mark the credit note as issued.' : 'Sent it to the client?', label: credit ? 'Mark as issued' : 'Mark as sent', run: markSent } : null,
        });
      });
      const remind = () => openSendSheet({
        title: 'Payment reminder', use: 'reminder', inv, client,
        values: { ...messageValues({ profile: state.profile, client, inv, vm }), total: moneyPence(owed) },
        files: [pdfFile()],
        after: { auto: true, run: noteReminder, doneText: 'Reminder sent and noted', label: 'Mark as sent' },
      });
      for (const sel of ['#remind', '#remind-top']) $(sel)?.addEventListener('click', () => { if (pdf) remind(); });
      $('#mark-sent')?.addEventListener('click', markSent);
      $('#mark-paid')?.addEventListener('click', () => openPaidSheet(inv));
      $('#mark-draft')?.addEventListener('click', () => { setStatus(inv, 'draft'); render({ keepScroll: true }); toast('Moved back to draft'); });
      $('#mark-unpaid')?.addEventListener('click', () => { setStatus(inv, 'sent'); render({ keepScroll: true }); toast('Marked as unpaid'); });
      $('#next-month')?.addEventListener('click', () => startNextMonth(inv));
      $('#credit-note')?.addEventListener('click', () => startCreditNote(inv));
      if (params.get('send') === '1') {
        replaceRoute(`invoice/${inv.id}`);
        if (pdf) $('#share').click();
      }
      $('#duplicate')?.addEventListener('click', () => duplicateInvoice(inv));
      $('#delete').addEventListener('click', () => deleteInvoice(inv));
    },
  };
}

function statusLine(inv, status) {
  if (status === 'draft') return isCredit(inv) ? 'Not issued yet' : 'Not sent yet';
  if (status === 'issued') return `on ${fmtDate(inv.sentDate || inv.issueDate)}`;
  if (status === 'credited') return 'Cancelled by a credit note, nothing to pay';
  if (status === 'paid') return `on ${fmtDate(inv.paidDate)}`;
  const d = diffDays(todayISO(), inv.dueDate);
  if (status === 'overdue') return `by ${plural(-d, 'day')} (was due ${fmtDate(inv.dueDate)})`;
  return d === 0 ? 'Due today' : `Due ${fmtDate(inv.dueDate)}, in ${plural(d, 'day')}`;
}
function statusActions(status, credit = false) {
  const rows = [];
  if (credit) {
    if (status === 'draft') rows.push(['mark-sent', 'send', 'Mark as issued', 'Takes it off what the client owes']);
    else rows.push(['mark-draft', 'undo', 'Move back to draft', '']);
  } else {
    if (status === 'draft') rows.push(['mark-sent', 'send', 'Mark as sent', 'Tracks the due date and shows it in Unpaid']);
    if (status === 'sent' || status === 'overdue') {
      rows.push(['mark-paid', 'paid', 'Mark as paid', '']);
      rows.push(['mark-draft', 'undo', 'Move back to draft', '']);
    }
    if (status === 'paid') rows.push(['mark-unpaid', 'undo', 'Mark as unpaid', '']);
    if (status === 'credited') rows.push(['mark-draft', 'undo', 'Move back to draft', '']);
  }
  return rows.map(([id, ic, title, sub]) => html`<button type="button" class="row action" id="${id}">${icon(ic)}<span class="row-main"><span class="row-title">${title}</span>${sub ? html`<span class="row-sub">${sub}</span>` : ''}</span></button>`);
}

function setStatus(inv, status, date = todayISO()) {
  if (status === 'draft') {
    Object.assign(inv, { status: 'draft', snapshot: null, sentDate: null, paidDate: null });
  } else {
    if (!inv.snapshot) inv.snapshot = snapshotFor(inv, state);
    inv.autoDates = false; // sent: its date is fixed from now on
    inv.status = status;
    inv.sentDate = inv.sentDate || date;
    inv.paidDate = status === 'paid' ? date : null;
  }
  touch(inv);
  persist();
}

function openPaidSheet(inv) {
  const { el } = openSheet(html`
    <div class="sheet-head"><button type="button" class="link-btn" data-close>Cancel</button><h2>Mark as paid</h2><span></span></div>
    <section class="group"><label class="field"><span class="field-label">Date the money arrived</span><input type="date" id="p-date" value="${todayISO()}"></label></section>
    <button type="button" class="btn primary block" id="p-save">${icon('paid')}Mark as paid</button>`, { label: 'Mark as paid' });
  el.querySelector('#p-save').addEventListener('click', () => {
    setStatus(inv, 'paid', el.querySelector('#p-date').value || todayISO());
    closeSheet();
    render({ keepScroll: true });
    toast('Marked as paid');
  });
}

function duplicateInvoice(inv) {
  const s = state.settings;
  const today = todayISO();
  const copy = JSON.parse(JSON.stringify(inv));
  Object.assign(copy, {
    id: uid(), number: formatNumber(s, s.nextNumber), issueDate: today,
    dueDate: addDaysISO(today, inv.termsDays ?? s.termsDays),
    status: 'draft', sentDate: null, paidDate: null, snapshot: null, createdAt: Date.now(), updatedAt: Date.now(),
    reminders: [], periodFrom: '', periodTo: '', autoDates: false,
  });
  copy.lines = copy.lines.map(l => ({ ...l, id: uid() }));
  state.invoices.push(copy);
  bumpNumberAfter(s, copy.number);
  persist();
  navigate(`invoice/${copy.id}/edit`);
  toast('Copied. Check the dates before you send it.');
}

async function deleteInvoice(inv) {
  const credit = isCredit(inv);
  const kind = credit ? 'credit note' : 'invoice';
  const linkedCredits = credit ? [] : state.invoices.filter(c => isCredit(c) && c.creditFor === inv.id);
  const ok = await confirmSheet({
    title: `Delete ${inv.number || `this ${kind}`}?`,
    message: `It will be removed from this phone${linkedCredits.length ? `, with its ${plural(linkedCredits.length, 'credit note')}` : ''}. This can’t be undone.`,
    confirmLabel: `Delete ${kind}`,
    danger: true,
  });
  if (!ok) return;
  const gone = new Set([inv.id, ...linkedCredits.map(c => c.id)]);
  state.invoices = state.invoices.filter(i => !gone.has(i.id));
  // Expenses that were charged on it stay in your expenses, no longer linked to an invoice.
  for (const e of state.expenses) if (gone.has(e.invoiceId)) Object.assign(e, { invoiceId: null, lineId: null, recharge: false });
  const s = state.settings;
  // Give the number back if it was the latest one, so there's no gap.
  if (credit) {
    if (inv.number === formatCreditNumber(s, (s.creditNext || 1) - 1) && !state.invoices.some(i => i.number === inv.number)) s.creditNext -= 1;
  } else if (inv.number === formatNumber(s, s.nextNumber - 1) && !state.invoices.some(i => i.number === inv.number)) {
    s.nextNumber -= 1;
  }
  persist();
  navigate('invoices');
  toast(credit ? 'Credit note deleted' : 'Invoice deleted');
}

// ---------------------------------------------------------------------------------------------
// Clients

function ClientsView() {
  const cur = state.settings.currency;
  const today = todayISO();
  const clients = sortedClients();
  const body = clients.length ? html`<section class="group">${clients.map(c => {
    const owed = state.invoices
      .filter(i => i.clientId === c.id)
      .reduce((sum, i) => sum + outstandingPence(i, state.invoices), 0);
    const rates = c.dayRate ? `${money(c.dayRate, cur)}${c.weekendRate !== '' && c.weekendRate != null ? ` / ${money(c.weekendRate, cur)} weekend` : ' a day'}` : '';
    const sub = [rates, termsLabel(c.termsDays ?? state.settings.termsDays), styleName(c.template)].filter(Boolean).join(' · ');
    return html`<a class="row" href="#/client/${c.id}">
      <span class="row-main"><span class="row-title">${c.name}</span><span class="row-sub">${sub}</span></span>
      ${owed ? html`<span class="row-value">${moneyPence(owed, cur)}<small>unpaid</small></span>` : ''}
      ${icon('chevron', 'chev')}
    </a>`;
  })}</section>` : html`<div class="empty">
    ${icon('clients', 'big')}
    <h2>No clients yet</h2>
    <p>Add the companies you invoice, with their day rate and payment terms.</p>
    <a class="btn primary" href="#/client/new">${icon('plus')}Add a client</a>
  </div>`;
  return {
    title: 'Clients',
    tab: 'clients',
    right: html`<a class="appbar-btn pill" href="#/client/new">${icon('plus')}<span>Add</span></a>`,
    body,
  };
}

function ClientView(id, params) {
  const existing = id ? clientById(id) : null;
  if (id && !existing) return NotFoundView();
  const s = state.settings;
  const c = existing ? { ...existing } : {
    id: uid(), name: '', contactName: '', email: '', address: '',
    dayRate: '', description: s.defaultDescription || 'Day rate', weekendRate: '', weekendDescription: '',
    termsDays: null, template: '', bankId: null, chargeVat: true, reference: '', notes: '', fromAddress: '', greetName: '',
    milesEachWay: '', placeMiles: [],
  };
  const ret = params.get('return');
  const invoiceCount = existing ? state.invoices.filter(i => i.clientId === c.id).length : 0;
  let chosenStyle = c.template || '';
  const styleLabel = () => (chosenStyle ? styleName(chosenStyle) : `Your default (${styleName(s.template)})`);
  const savedPlaces = (c.placeMiles || []).filter(p => String(p.place || '').trim());
  // Branches you've logged days at for this client, offered with one tap.
  const unsavedPlaces = () => recentPlaces(c.id).filter(p => !savedPlaces.some(x => x.place.trim().toLowerCase() === p.toLowerCase()));

  const body = html`
    <section class="group">
      <label class="field"><span class="field-label">Client or company name</span><input id="c-name" value="${c.name}" autocomplete="off" placeholder="e.g. Northfield Studio"></label>
      <label class="field"><span class="field-label">Contact or department</span><input id="c-contact" value="${c.contactName || ''}" autocomplete="off" placeholder="Optional, e.g. Accounts"></label>
      <label class="field"><span class="field-label">Email for invoices</span><input id="c-email" type="email" inputmode="email" autocapitalize="off" spellcheck="false" value="${c.email || ''}" autocomplete="off" placeholder="Optional"></label>
      <label class="field"><span class="field-label">First name to start emails with</span><input id="c-greet" value="${c.greetName || ''}" autocomplete="off" autocapitalize="words" placeholder="${greetingName({ ...c, greetName: '' }) && c.contactName ? `e.g. ${greetingName({ ...c, greetName: '' })}` : 'e.g. Sam, so emails start “Hi Sam,”'}"></label>
      <label class="field"><span class="field-label">Address</span><textarea id="c-address" rows="3" placeholder="Street, town, postcode">${c.address || ''}</textarea></label>
    </section>

    <h2 class="section-title">Rates</h2>
    <p class="section-note">Days you tick on the calendar get these automatically. Half days are charged at half the rate.</p>
    <section class="group">
      <div class="field-row">
        <label class="field"><span class="field-label">Weekday rate (£)</span><input id="c-rate" inputmode="decimal" value="${numInput(c.dayRate)}" autocomplete="off" placeholder="0.00"></label>
        <label class="field"><span class="field-label">Weekend rate (£)</span><input id="c-wrate" inputmode="decimal" value="${numInput(c.weekendRate)}" autocomplete="off" placeholder="Same as weekday"></label>
      </div>
      <label class="field"><span class="field-label">Weekday wording on the invoice</span><input id="c-desc" value="${c.description || ''}" autocomplete="off" placeholder="e.g. Full Weekday"></label>
      <label class="field"><span class="field-label">Weekend wording on the invoice</span><input id="c-wdesc" value="${c.weekendDescription || ''}" autocomplete="off" placeholder="Same as weekday, e.g. Full Day Weekend"></label>
      <div class="rate-preview" id="c-preview" aria-live="polite"></div>
    </section>

    <h2 class="section-title" id="sec-mileage">Mileage</h2>
    <p class="section-note">When you log a day here and tick “I drove there”, these miles fill themselves in. You can still change them each time.</p>
    <section class="group">
      <label class="field"><span class="field-label">Miles each way from ${homePlace()}</span><input id="c-miles" inputmode="decimal" value="${numInput(c.milesEachWay)}" placeholder="e.g. 12" autocomplete="off"></label>
      <div id="c-places">${savedPlaces.map(p => placeRowHtml(p.place, p.miles))}</div>
      ${unsavedPlaces().length ? html`<div class="quick-fill" id="c-place-suggest" role="group" aria-label="Branches you've used">${unsavedPlaces().map(p => html`<button type="button" class="chip-btn" data-place-suggest="${p}">${icon('plus')}${p}</button>`)}</div>` : ''}
      <button type="button" class="row action" id="c-add-place">${icon('plus')}<span class="row-main"><span class="row-title">Add a branch with its own distance</span></span></button>
    </section>

    <h2 class="section-title">Invoice defaults</h2>
    <section class="group">
      <label class="field"><span class="field-label">Payment terms</span><select id="c-terms">${termsOptions(c.termsDays, true)}</select></label>
      ${s.vatRegistered ? toggleRow('c-vat', 'Charge VAT', c.chargeVat !== false) : ''}
      <button type="button" class="row" id="c-style">
        <span class="row-main"><span class="row-title">Invoice style</span><span class="row-sub" id="c-style-name">${styleLabel()}</span></span>${icon('chevron', 'chev')}
      </button>
      <label class="field"><span class="field-label">Reference / PO number</span><input id="c-ref" value="${c.reference || ''}" autocomplete="off" placeholder="Optional, added to new invoices"></label>
      <label class="field"><span class="field-label">Notes for this client</span><textarea id="c-notes" rows="2" placeholder="Optional, replaces your usual notes">${c.notes || ''}</textarea></label>
      <label class="field"><span class="field-label">Your address on their invoices</span><textarea id="c-from" rows="3" placeholder="Leave blank to use your address in Settings">${c.fromAddress || ''}</textarea></label>
    </section>
    <p class="section-note after">Use a different address for you only if this client needs one, e.g. your registered office.</p>
    ${existing ? html`
      <a class="btn tinted block" href="#/invoice/new?client=${c.id}">${icon('plus')}New invoice for this client</a>
      ${invoiceCount ? html`<button type="button" class="btn tinted block" id="c-statement">${icon('statement')}Send a statement</button>` : ''}
      <button type="button" class="btn plain danger block" id="c-delete">${icon('trash')}Delete client</button>
      ${invoiceCount ? html`<p class="hint">${plural(invoiceCount, 'invoice')} for this client. A client with invoices can’t be deleted.</p>` : ''}` : ''}`;

  return {
    title: existing ? c.name : 'New client',
    left: ret ? backLink(`invoice/${ret}/edit`, 'Invoice') : backLink('clients', 'Clients'),
    body,
    footer: html`<button type="button" class="btn primary" id="c-save">${existing ? 'Save changes' : 'Save client'}</button>`,
    mount(view, root) {
      const $ = sel => root.querySelector(sel);
      const fromForm = () => ({
        ...c,
        dayRate: $('#c-rate').value.trim() === '' ? '' : parseAmount($('#c-rate').value),
        weekendRate: $('#c-wrate').value.trim() === '' ? '' : parseAmount($('#c-wrate').value),
        description: $('#c-desc').value.trim(),
        weekendDescription: $('#c-wdesc').value.trim(),
      });
      // Shows exactly how a weekday and a weekend day will read on the invoice.
      const preview = () => {
        const f = fromForm();
        const show = (iso, half) => { const l = dayLineFor(f, s, iso, { half }); return `“${l.description}” ${money(l.rate * l.qty)}`; };
        const mon = '2026-01-05', sat = '2026-01-03';
        $('#c-preview').innerHTML = html`
          <p><b>Mon–Fri:</b> ${show(mon, false)} <span>· half day ${show(mon, true)}</span></p>
          <p><b>Sat–Sun:</b> ${show(sat, false)} <span>· half day ${show(sat, true)}</span></p>`.s;
      };
      preview();
      for (const sel of ['#c-rate', '#c-wrate', '#c-desc', '#c-wdesc']) $(sel).addEventListener('input', preview);
      // Branch distances: add, fill in from a suggestion, or remove.
      const addPlace = (name = '') => {
        $('#c-places').insertAdjacentHTML('beforeend', placeRowHtml(name, '').s);
        const row = $('#c-places').lastElementChild;
        row.querySelector(name ? '[data-place-miles]' : '[data-place-name]').focus();
      };
      $('#c-add-place').addEventListener('click', () => addPlace());
      $('#c-place-suggest')?.addEventListener('click', e => {
        const b = e.target.closest('[data-place-suggest]');
        if (!b) return;
        addPlace(b.dataset.placeSuggest);
        b.remove();
      });
      $('#c-places').addEventListener('click', e => {
        const b = e.target.closest('[data-place-remove]');
        if (b) b.closest('[data-place-row]').remove();
      });
      $('#c-style').addEventListener('click', () => openStylePicker({
        title: 'Style for this client', current: chosenStyle, vm: sampleViewModel(), withDefault: true,
        onPick: picked => { chosenStyle = picked; $('#c-style-name').textContent = styleLabel(); },
      }));
      $('#c-save').addEventListener('click', () => {
        const name = $('#c-name').value.trim();
        if (!name) {
          $('#c-name').focus();
          toast('Add the client’s name first');
          return;
        }
        const terms = $('#c-terms').value;
        Object.assign(c, fromForm(), {
          name,
          contactName: $('#c-contact').value.trim(),
          email: $('#c-email').value.trim(),
          greetName: $('#c-greet').value.trim(),
          address: $('#c-address').value.trim(),
          termsDays: terms === '' ? null : Number(terms),
          chargeVat: $('#c-vat') ? $('#c-vat').checked : c.chargeVat !== false,
          template: chosenStyle,
          reference: $('#c-ref').value.trim(),
          notes: $('#c-notes').value.trim(),
          fromAddress: $('#c-from').value.trim(),
          milesEachWay: $('#c-miles').value.trim() === '' ? '' : parseAmount($('#c-miles').value),
          placeMiles: [...root.querySelectorAll('[data-place-row]')]
            .map(r => ({ place: r.querySelector('[data-place-name]').value.trim(), miles: parseAmount(r.querySelector('[data-place-miles]').value) }))
            .filter(p => p.place && p.miles > 0),
        });
        if (existing) Object.assign(existing, c); else state.clients.push(c);
        persist();
        if (ret && invoiceById(ret)) navigate(`invoice/${ret}/edit?client=${c.id}`);
        else navigate('clients');
        toast(existing ? 'Client saved' : 'Client added');
      });
      $('#c-statement')?.addEventListener('click', () => openStatementSheet(existing));
      $('#c-delete')?.addEventListener('click', async () => {
        if (invoiceCount) {
          toast(`${c.name} has ${plural(invoiceCount, 'invoice')}, so it can’t be deleted.`);
          return;
        }
        const ok = await confirmSheet({ title: `Delete ${c.name}?`, message: 'This removes the client from this phone.', confirmLabel: 'Delete client', danger: true });
        if (!ok) return;
        state.clients = state.clients.filter(x => x.id !== c.id);
        persist();
        navigate('clients');
        toast('Client deleted');
      });
    },
  };
}

// ---------------------------------------------------------------------------------------------
// Settings

function SettingsView(params) {
  const p = state.profile;
  const s = state.settings;
  const b = primaryBank() || {};
  const warnings = bankWarnings(b);
  const lastBackup = state.meta.lastBackupAt ? `Last backup ${fmtDate(toISO(new Date(state.meta.lastBackupAt)))}` : 'No backup yet';
  const body = html`
    <h2 class="section-title" id="sec-details">Your business</h2>
    <p class="section-note">Shown at the top of every invoice.</p>
    <section class="group">
      ${field('Business or trading name', 'profile.businessName', p.businessName, { autocomplete: 'organization', placeholder: 'e.g. Taylor Locum Services Ltd' })}
      ${field('Your name', 'profile.yourName', p.yourName, { autocomplete: 'name' })}
      ${textarea('Address', 'profile.address', p.address, { rows: 3, autocomplete: 'street-address', placeholder: 'Street\nTown\nPostcode' })}
      ${field('Email', 'profile.email', p.email, { type: 'email', autocomplete: 'email' })}
      <div class="field-row">
        ${field('Phone', 'profile.phone', p.phone, { type: 'tel', autocomplete: 'tel', placeholder: '07700 900123' })}
        ${field('Website', 'profile.website', p.website, { inputmode: 'url', autocapitalize: 'off', placeholder: 'Optional' })}
      </div>
    </section>
    <section class="group logo-row">
      <div class="logo-box">${p.logo ? html`<img src="${p.logo.dataUrl}" alt="Your logo">` : html`<span>No logo</span>`}</div>
      <div class="row-main"><span class="row-title">Logo</span><span class="row-sub">Optional, shown on invoices</span></div>
      <div class="logo-actions">
        <label class="btn tinted small">${p.logo ? 'Change' : 'Add'}<input type="file" accept="image/*" id="logo-file" class="visually-hidden"></label>
        ${p.logo ? html`<button type="button" class="btn plain danger small" id="logo-remove">Remove</button>` : ''}
      </div>
    </section>

    <h2 class="section-title" id="sec-bank">Bank details</h2>
    <p class="section-note">Printed on every invoice so clients can pay you by bank transfer.</p>
    <section class="group">
      ${field('Account name', 'bank.accountName', b.accountName, { placeholder: 'The name on the account' })}
      ${field('Bank', 'bank.bankName', b.bankName, { placeholder: 'e.g. Barclays, Starling, Monzo' })}
      <div class="field-row">
        ${field('Sort code', 'bank.sortCode', formatSortCode(b.sortCode), { inputmode: 'numeric', placeholder: '00-00-00' })}
        ${field('Account number', 'bank.accountNumber', b.accountNumber, { inputmode: 'numeric', placeholder: '8 digits' })}
      </div>
      ${field('Roll number', 'bank.rollNumber', b.rollNumber, { autocapitalize: 'characters', placeholder: 'Building societies only' })}
      <p class="field-note warn" id="bank-warn"${attr('hidden', !warnings.length)}>${warnings.join(' ')}</p>
    </section>
    <p class="section-note after">Changes apply to drafts and new invoices. Invoices you’ve already sent keep the details they went out with.</p>

    <h2 class="section-title" id="sec-company">Limited company</h2>
    <p class="section-note">Leave blank if you’re a sole trader. These go in the invoice footer, as Companies House requires.</p>
    <section class="group">
      ${field('Company number', 'profile.companyNumber', p.companyNumber, { autocapitalize: 'characters', placeholder: 'e.g. 01234567' })}
      ${select('Registered in', 'profile.registeredIn', REGISTERED_IN.map(r => html`<option value="${r}"${attr('selected', (p.registeredIn || 'England and Wales') === r)}>${r}</option>`))}
      ${textarea('Registered office', 'profile.registeredOffice', p.registeredOffice, { rows: 2, placeholder: 'Leave blank if it’s your address above' })}
    </section>

    <h2 class="section-title" id="sec-vat">VAT</h2>
    <section class="group">
      ${toggleRow('s-vat', 'I’m VAT registered', !!s.vatRegistered, '', 'settings.vatRegistered')}
      ${s.vatRegistered ? html`<div class="field-row">
        ${field('VAT number', 'profile.vatNumber', formatVatNumber(p.vatNumber), { autocapitalize: 'characters', placeholder: 'GB 123 4567 89' })}
        ${select('VAT rate', 'settings.vatRate', [20, 5].map(r => html`<option value="${r}"${attr('selected', Number(s.vatRate) === r)}>${r}% (${r === 20 ? 'standard' : 'reduced'})</option>`), { kind: 'number' })}
      </div>` : ''}
    </section>

    <h2 class="section-title" id="sec-invoices">Invoices</h2>
    <section class="group">
      <div class="field-row">
        ${field('Number prefix', 'settings.prefix', s.prefix, { autocapitalize: 'characters' })}
        ${field('Next number', 'settings.nextNumber', s.nextNumber, { inputmode: 'numeric', kind: 'int' })}
      </div>
      <p class="field-note" id="next-number">Next invoice: ${formatNumber(s, s.nextNumber)}</p>
      <div class="field-row">
        ${field('Credit note prefix', 'settings.creditPrefix', s.creditPrefix ?? 'CN-', { autocapitalize: 'characters' })}
        ${field('Next credit note', 'settings.creditNext', s.creditNext || 1, { inputmode: 'numeric', kind: 'int' })}
      </div>
      <p class="field-note" id="next-credit">Next credit note: ${formatCreditNumber(s, s.creditNext || 1)}</p>
      ${select('Default payment terms', 'settings.termsDays', termsOptions(s.termsDays, false), { kind: 'int' })}
      ${field('Default line description', 'settings.defaultDescription', s.defaultDescription, { placeholder: 'Day rate' })}
      ${textarea('Notes on every invoice', 'settings.notes', s.notes, { rows: 2, placeholder: 'e.g. Thank you for your business.' })}
      ${textarea('Terms (small print at the bottom)', 'settings.terms', s.terms, { rows: 3, placeholder: 'Optional' })}
      <div class="field-actions"><button type="button" class="btn tinted small" id="late-terms">Add UK late payment wording</button></div>
      ${toggleRow('s-itemise', 'List each day on its own line', s.itemiseDays !== false, 'Off: days at the same rate become one line with their dates listed.', 'settings.itemiseDays')}
    </section>

    ${messagesSection()}

    <h2 class="section-title" id="sec-styles">Invoice styles</h2>
    <p class="section-note">Tap a style to make it your default. Any client or invoice can use a different one, and you can rename them to suit you.</p>
    <div class="tcards two" id="tcards">${styleCards()}</div>
    <section class="group">
      <div class="row swatch-row">
        <span class="row-main"><span class="row-title">Colour</span><span class="row-sub">Used by the coloured styles</span></span>
        <div class="swatches" id="swatches">${swatchesHtml()}</div>
      </div>
    </section>

    <h2 class="section-title" id="sec-mileage">Mileage</h2>
    <p class="section-note">For your mileage log. HMRC sets the rates for each kind of vehicle.</p>
    <section class="group">
      ${select('Your vehicle', 'settings.mileage.vehicle', Object.entries(VEHICLES).map(([id, v]) => html`<option value="${id}"${attr('selected', (s.mileage?.vehicle || 'car') === id)}>${v.label} (${v.note.split(' for ')[0]})</option>`))}
      ${field('Where your journeys usually start', 'settings.mileage.home', s.mileage?.home || '', { placeholder: 'e.g. Home', autocapitalize: 'words' })}
    </section>

    ${securitySection()}

    <h2 class="section-title">Backup</h2>
    <p class="section-note">Your data is only on this phone. Save a backup to Files or iCloud Drive now and then.</p>
    <section class="group">
      <button type="button" class="row action" id="backup">${icon('download')}<span class="row-main"><span class="row-title">Back up all data</span><span class="row-sub">${lastBackup}</span></span></button>
      <label class="row action">${icon('upload')}<span class="row-main"><span class="row-title">Restore from a backup</span><span class="row-sub">Replaces everything on this phone</span></span><input type="file" id="restore-file" class="visually-hidden"></label>
    </section>
    <section class="group">
      ${!state.clients.length && !state.invoices.length ? html`<button type="button" class="row action" id="load-example">${icon('invoices')}<span class="row-main"><span class="row-title">Load example data</span></span></button>` : ''}
      <button type="button" class="row action danger" id="wipe">${icon('trash')}<span class="row-main"><span class="row-title">Delete all data on this phone</span></span></button>
    </section>
    <p class="about">Saved only on this device. Nothing is uploaded, and the app works offline.<br>Version ${VERSION}${isStandalone() ? ' · installed' : ''}</p>`;

  return {
    title: 'Settings',
    tab: 'settings',
    body,
    mount(view) {
      const onBind = e => {
        const el = e.target;
        const path = el.dataset?.bind;
        if (!path) return;
        const usesChange = el.type === 'checkbox' || el.tagName === 'SELECT';
        if ((e.type === 'change') !== usesChange) return;
        let v = el.type === 'checkbox' ? el.checked : el.value;
        if (el.dataset.kind === 'int') v = Math.max(0, parseInt(v, 10) || 0);
        if (el.dataset.kind === 'number') v = parseAmount(v);
        if (path === 'settings.nextNumber' || path === 'settings.creditNext') v = Math.max(1, v);
        if (path.startsWith('bank.')) {
          const key = path.slice(5);
          primaryBank(true)[key] = key === 'sortCode' || key === 'accountNumber' ? String(v).replace(/\D/g, '') : v;
        } else if (path === 'profile.vatNumber') {
          state.profile.vatNumber = String(v).replace(/\s+/g, '').toUpperCase();
        } else {
          setPath(state, path, v);
        }
        persist();
        if (path === 'settings.prefix' || path === 'settings.nextNumber') {
          view.querySelector('#next-number').textContent = `Next invoice: ${formatNumber(state.settings, state.settings.nextNumber)}`;
        }
        if (path === 'settings.creditPrefix' || path === 'settings.creditNext') {
          view.querySelector('#next-credit').textContent = `Next credit note: ${formatCreditNumber(state.settings, state.settings.creditNext || 1)}`;
        }
        if (path === 'settings.vatRegistered') render({ keepScroll: true });
        if (path.startsWith('profile.') || path.startsWith('bank.')) refreshTemplateCards(view);
      };
      view.addEventListener('input', onBind);
      view.addEventListener('change', onBind);
      view.addEventListener('focusout', e => {
        const path = e.target.dataset?.bind;
        if (path === 'bank.sortCode') e.target.value = formatSortCode(e.target.value);
        if (path === 'profile.vatNumber') e.target.value = formatVatNumber(e.target.value);
        if (path?.startsWith('bank.')) {
          const w = bankWarnings(primaryBank());
          const note = view.querySelector('#bank-warn');
          note.textContent = w.join(' ');
          note.hidden = !w.length;
        }
      });
      view.querySelector('#late-terms').addEventListener('click', () => {
        const current = (state.settings.terms || '').trim();
        if (current.includes(LATE_PAYMENT_TERMS)) {
          toast('The late payment wording is already there');
          return;
        }
        state.settings.terms = current ? `${current}\n${LATE_PAYMENT_TERMS}` : LATE_PAYMENT_TERMS;
        view.querySelector('[data-bind="settings.terms"]').value = state.settings.terms;
        persist();
        toast('Added. You can edit it in the box above.');
      });

      view.querySelector('#logo-file').addEventListener('change', async e => {
        const file = e.target.files?.[0];
        if (!file) return;
        try {
          state.profile.logo = await readLogo(file);
          persist();
          render({ keepScroll: true });
          toast('Logo added');
        } catch (err) {
          toast(err.message || 'That image couldn’t be used.');
        }
      });
      view.querySelector('#logo-remove')?.addEventListener('click', () => {
        state.profile.logo = null;
        persist();
        render({ keepScroll: true });
      });
      view.querySelector('#tcards').addEventListener('click', e => {
        const rename = e.target.closest('[data-rename]');
        if (rename) {
          openRenameSheet(rename.dataset.rename, () => refreshTemplateCards(view, 0));
          return;
        }
        const card = e.target.closest('[data-template]');
        if (!card) return;
        state.settings.template = card.dataset.template;
        persist();
        refreshTemplateCards(view, 0);
        toast(`${styleName(card.dataset.template)} is now your default style`);
      });
      view.querySelector('#swatches').addEventListener('click', e => {
        const sw = e.target.closest('[data-accent]');
        if (!sw) return;
        state.settings.accent = sw.dataset.accent;
        persist();
        view.querySelector('#swatches').innerHTML = swatchesHtml().s;
        refreshTemplateCards(view);
      });
      view.querySelector('#swatches').addEventListener('change', e => {
        if (e.target.id !== 'accent-custom') return;
        state.settings.accent = e.target.value;
        persist();
        view.querySelector('#swatches').innerHTML = swatchesHtml().s;
        refreshTemplateCards(view);
      });
      view.querySelector('#backup').addEventListener('click', exportBackup);
      view.querySelector('#restore-file').addEventListener('change', e => {
        const file = e.target.files?.[0];
        e.target.value = '';
        if (file) restoreBackup(file);
      });
      view.querySelector('#load-example')?.addEventListener('click', loadExample);
      view.querySelector('#wipe').addEventListener('click', wipeAll);
      wireSecurity(view);
      view.querySelectorAll('[data-message]').forEach(b => b.addEventListener('click', () => openMessageEditor(b.dataset.message, () => render({ keepScroll: true }))));
      view.querySelector('#add-message')?.addEventListener('click', () => openMessageEditor(null, () => render({ keepScroll: true })));
    },
    after() {
      const section = params?.get('section');
      if (section) document.getElementById(`sec-${section}`)?.scrollIntoView({ block: 'start' });
    },
  };
}

function swatchesHtml() {
  const current = String(state.settings.accent || '').toLowerCase();
  const custom = !ACCENTS.some(c => c.toLowerCase() === current);
  return html`${ACCENTS.map(c => html`<button type="button" class="swatch" style="--sw:${c}" data-accent="${c}" aria-label="Colour ${c}" aria-pressed="${String(c.toLowerCase() === current)}"></button>`)}
    <label class="swatch custom${custom ? ' on' : ''}" style="--sw:${current}" aria-label="Pick any colour"><input type="color" id="accent-custom" value="${current}"></label>`;
}
/** The six styles as cards for Settings: tap one to make it the default, or rename it. */
function styleCards() {
  const vm = sampleViewModel();
  return TEMPLATE_LIST.map(t => {
    const isDefault = state.settings.template === t.id;
    return html`<div class="tcard-wrap">
      <button type="button" class="tcard" data-template="${t.id}" aria-pressed="${String(isDefault)}" aria-label="Use ${styleName(t.id)} as your default style">
        <span class="tcard-page">${raw(toSvg(renderInvoice(vm, t.id), 0))}</span>
        <span class="tcard-name">${styleName(t.id)}${isDefault ? html`<span class="tcard-badge">Default</span>` : ''}</span>
      </button>
      <button type="button" class="link-btn tcard-rename" data-rename="${t.id}">Rename</button>
    </div>`;
  });
}
let cardsTimer = 0;
function refreshTemplateCards(view, delay = 250) {
  clearTimeout(cardsTimer);
  cardsTimer = setTimeout(() => {
    const el = view.querySelector('#tcards');
    if (el) el.innerHTML = html`${styleCards()}`.s;
  }, delay);
}

/** A sheet of large previews of one invoice in every style. onPick gets the style id ('' = your default). */
function openStylePicker({ title = 'Choose a style', current = '', vm, withDefault = false, onPick }) {
  const cards = TEMPLATE_LIST.map(t => html`<button type="button" class="tcard" data-pick="${t.id}" aria-pressed="${String(current === t.id)}">
      <span class="tcard-page">${raw(toSvg(renderInvoice(vm, t.id), 0))}</span>
      <span class="tcard-name">${styleName(t.id)}${state.settings.template === t.id ? html`<span class="tcard-badge">Default</span>` : ''}</span>
    </button>`);
  const { el } = openSheet(html`
    <div class="sheet-head"><button type="button" class="link-btn" data-close>Cancel</button><h2>${title}</h2><span></span></div>
    ${withDefault ? html`<button type="button" class="btn ${current ? 'tinted' : 'primary'} block" data-pick="">Use my default style (${styleName(state.settings.template)})</button>` : ''}
    <div class="tcards two">${cards}</div>`, { label: title });
  el.addEventListener('click', e => {
    const b = e.target.closest('[data-pick]');
    if (!b) return;
    closeSheet();
    onPick(b.dataset.pick);
  });
}

/** Give a style your own name (shown everywhere in the app; it never appears on the invoice itself). */
function openRenameSheet(id, onDone) {
  const t = TEMPLATES[id];
  const custom = String(state.settings.templateNames?.[id] || '').trim();
  const { el } = openSheet(html`
    <div class="sheet-head"><button type="button" class="link-btn" data-close>Cancel</button><h2>Rename style</h2><span></span></div>
    <section class="group"><label class="field"><span class="field-label">Name</span><input id="r-name" value="${styleName(id)}" maxlength="30" autocomplete="off" autocapitalize="words"></label></section>
    <p class="sheet-note">${t.description}. Its original name is “${t.name}”.</p>
    <button type="button" class="btn primary block" id="r-save">Save name</button>
    ${custom ? html`<button type="button" class="btn plain block" id="r-reset">Go back to “${t.name}”</button>` : ''}`, { label: 'Rename style' });
  const input = el.querySelector('#r-name');
  input.focus();
  input.select();
  const setName = name => {
    state.settings.templateNames = { ...state.settings.templateNames, [id]: name && name !== t.name ? name : '' };
    persist();
    closeSheet();
    onDone?.();
    toast(`Style renamed to “${styleName(id)}”`);
  };
  el.querySelector('#r-save').addEventListener('click', () => setName(input.value.trim()));
  input.addEventListener('keydown', e => { if (e.key === 'Enter') setName(input.value.trim()); });
  el.querySelector('#r-reset')?.addEventListener('click', () => setName(''));
}
/** The latest real invoice if there is one, otherwise an example, drawn with the user's own details where set. */
function sampleViewModel() {
  const latest = [...state.invoices].filter(i => i.lines.length).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))[0];
  if (latest) return buildViewModel(latest, state);
  const demo = exampleState();
  const mine = state.profile.businessName || state.profile.yourName;
  const st = {
    ...demo,
    profile: mine ? state.profile : demo.profile,
    banks: state.banks.length ? state.banks : demo.banks,
    defaultBankId: state.banks.length ? state.defaultBankId : demo.defaultBankId,
    settings: { ...demo.settings, accent: state.settings.accent },
  };
  return buildViewModel(demo.invoices[2], st);
}

async function readLogo(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((resolve, reject) => {
      const i = new Image();
      i.onload = () => resolve(i);
      i.onerror = () => reject(new Error('That image couldn’t be opened. Try a PNG or JPEG.'));
      i.src = url;
    });
    const w0 = img.naturalWidth || 600, h0 = img.naturalHeight || 200;
    const scale = Math.min(1, 900 / w0, 400 / h0);
    const w = Math.max(1, Math.round(w0 * scale)), h = Math.max(1, Math.round(h0 * scale));
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff'; // PDFs store the logo as JPEG, so transparency becomes white
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(img, 0, 0, w, h);
    return { dataUrl: canvas.toDataURL('image/jpeg', 0.9), width: w, height: h };
  } finally {
    URL.revokeObjectURL(url);
  }
}

// ---------------------------------------------------------------------------------------------
// Log a day as you go: each day goes onto that client's draft invoice for the month.

/** Clients, the ones you've invoiced most recently first. */
function clientsByRecent() {
  const last = new Map();
  for (const inv of state.invoices) last.set(inv.clientId, Math.max(last.get(inv.clientId) || 0, inv.updatedAt || 0));
  return [...state.clients].sort((a, b) => (last.get(b.id) || 0) - (last.get(a.id) || 0) || a.name.localeCompare(b.name, 'en-GB'));
}
/** "Today", "Yesterday" or "Mon 30 Nov" (long: "Today, Tue 1 Dec 2026"). */
function dayLabel(iso, long = false) {
  const today = todayISO();
  const d = parseISO(iso);
  if (!d) return '';
  const named = `${WEEKDAYS[d.getDay()]} ${d.getDate()} ${MONTHS[d.getMonth()]}${long ? ` ${d.getFullYear()}` : ''}`;
  if (iso === today) return long ? `Today, ${named}` : 'Today';
  if (iso === addDaysISO(today, -1)) return long ? `Yesterday, ${named}` : 'Yesterday';
  return named;
}
/** The client's draft invoice for that month, if there is one. A draft with no days yet counts unless it's set to another month. */
function draftForDay(client, iso) {
  const month = iso.slice(0, 7);
  const fits = inv => {
    const dated = inv.lines.filter(l => l.date);
    if (dated.length) return dated.every(l => l.date.slice(0, 7) === month);
    return !inv.periodFrom || inv.periodFrom.slice(0, 7) === month;
  };
  return state.invoices
    .filter(i => !isCredit(i) && i.clientId === client.id && i.status === 'draft' && !i.snapshot && fits(i))
    .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))[0] || null;
}
const daysOn = inv => inv.lines.filter(l => l.date).reduce((t, l) => t + (Number(l.qty) || 0), 0);
/** Drafts built up by logging days are dated the day you open them, so they never go out with an old date. */
function freshenDates(inv) {
  const today = todayISO();
  if (inv.status !== 'draft' || !inv.autoDates || inv.issueDate === today) return;
  inv.issueDate = today;
  inv.dueDate = addDaysISO(today, inv.termsDays ?? state.settings.termsDays);
  persist();
}
/** The client's draft for that month, or a new one (dated as you go). */
function draftOrNew(client, iso) {
  let inv = draftForDay(client, iso);
  if (!inv) {
    inv = newInvoice(client.id);
    inv.autoDates = true;
    state.invoices.push(inv);
    bumpNumberAfter(state.settings, inv.number);
  }
  return inv;
}

function logDayCard() {
  const hasClients = state.clients.length > 0;
  if (!hasClients && !state.profile.businessName && !state.profile.yourName) return '';
  return html`<section class="logday" aria-label="Log your work">
    <div class="logday-head">
      <h2>${hasClients ? 'Log a day worked' : 'Log your work'}</h2>
      <label class="logday-date">${icon('calendar')}<span id="logday-text">Today</span><input type="date" id="logday-date" value="${todayISO()}" aria-label="Date"></label>
    </div>
    <div id="logday-booked">${bookedRowsHtml(todayISO())}</div>
    ${hasClients ? html`<div class="logday-clients">${clientsByRecent().map(c => html`<button type="button" class="logday-client" data-log="${c.id}" aria-label="Log a day for ${c.name}">${icon('plus')}<span>${c.name}</span></button>`)}</div>` : ''}
    ${(() => { const missed = notLogged().filter(b => b.date < todayISO()); return missed.length ? html`<a class="logday-missed" href="#/diary">${icon('warn')}${plural(missed.length, 'booked day')} not logged yet</a>` : ''; })()}
    <div class="logday-more">
      <button type="button" class="logday-extra" id="log-trip">${icon('car')}<span>Mileage</span></button>
      <button type="button" class="logday-extra" id="log-expense">${icon('receipt')}<span>Expense</span></button>
    </div>
  </section>`;
}

function openLogDaySheet(client, iso, preset = {}) {
  const s = state.settings;
  let half = !!preset.half;
  const target = draftForDay(client, iso);
  // Catch the day being logged twice, on this draft or on an invoice already made for this client.
  const dupe = state.invoices.find(i => !isCredit(i) && i.clientId === client.id && i.lines.some(l => l.date === iso));
  const places = placesFor(client);
  const first = milesSuggestion(client, preset.place || ''); // from the client page, or the last time you drove there
  let suggestedTo = first?.to || ''; // where the suggested miles are to
  let milesTyped = false;
  const { el } = openSheet(html`
    <div class="sheet-head"><button type="button" class="link-btn" data-close>Cancel</button><h2>${dayLabel(iso, true)}</h2><span></span></div>
    <p class="sheet-note"><b>${client.name}</b></p>
    <section class="group">
      <div class="field"><span class="field-label">Worked</span>
        <div class="seg" id="l-len" role="group" aria-label="Day length"><button type="button" data-half="0" aria-pressed="${String(!half)}">Full day</button><button type="button" data-half="1" aria-pressed="${String(half)}">Half day</button></div>
      </div>
      <label class="field"><span class="field-label">Branch or place (optional)</span><input id="l-loc" value="${preset.place || ''}" placeholder="e.g. JL, Sutton" autocomplete="off" autocapitalize="words"></label>
      ${places.length ? html`<div class="quick-fill" id="l-places" role="group" aria-label="Places you've used before">${places.map(p => html`<button type="button" class="chip-btn" data-place="${p}" aria-pressed="${String(p === preset.place)}">${p}</button>`)}</div>` : ''}
    </section>
    <section class="group">
      ${toggleRow('l-drove', 'I drove there', !!first, 'Adds the journey to your mileage log')}
      <div class="field-row" id="l-trip"${attr('hidden', !first)}>
        <label class="field"><span class="field-label">Miles each way</span><input id="l-miles" inputmode="decimal" value="${first ? numInput(first.miles) : ''}" placeholder="0" autocomplete="off"></label>
        <label class="field"><span class="field-label">Journey</span><select id="l-return"><option value="1">Return</option><option value="0"${attr('selected', first?.returnTrip === false)}>One way</option></select></label>
      </div>
    </section>
    <div class="days-summary" id="l-preview"></div>
    ${dupe ? html`<p class="warn-note">${dayLabel(iso)} is already on ${dupe.number}${dupe.status === 'draft' ? '' : `, which you’ve ${dupe.status === 'paid' ? 'been paid for' : 'sent'}`}.</p>` : ''}
    <button type="button" class="btn primary block" id="l-add">${dupe ? 'Add it again' : 'Add day'}</button>`, { label: 'Log a day worked' });
  const $ = sel => el.querySelector(sel);
  const line = () => dayLineFor(client, s, iso, { half, location: $('#l-loc').value });
  const draw = () => {
    const l = line();
    const where = target ? `${target.number}, ${plural(daysOn(target) + l.qty, 'day')} with this` : `New ${MONTHS_LONG[parseISO(iso).getMonth()]} invoice`;
    const miles = $('#l-drove').checked ? parseAmount($('#l-miles').value) * ($('#l-return').value === '1' ? 2 : 1) : 0;
    $('#l-preview').innerHTML = html`<div class="sum-row"><span>${lineText(l)}</span><span>${moneyPence(linePence(l))}</span></div>
      ${miles ? html`<div class="sum-row"><span>Mileage</span><span>${fmtQty(miles)} miles</span></div>` : ''}
      <div class="sum-row total"><span>Goes on</span><span>${where}</span></div>`.s;
  };
  // Picking a place fills in the miles from the last time you drove there.
  const suggestMiles = () => {
    if (milesTyped) return;
    // The branch's distance from the client page, a place you've driven to before, or the client's usual distance.
    const t = milesSuggestion(client, $('#l-loc').value);
    $('#l-miles').value = t ? numInput(t.miles) : '';
    if (t && t.returnTrip !== undefined) $('#l-return').value = t.returnTrip ? '1' : '0';
    suggestedTo = t?.to || '';
  };
  draw();
  $('#l-len').addEventListener('click', e => {
    const b = e.target.closest('[data-half]');
    if (!b) return;
    half = b.dataset.half === '1';
    el.querySelectorAll('#l-len [data-half]').forEach(x => x.setAttribute('aria-pressed', String(x === b)));
    draw();
  });
  $('#l-loc').addEventListener('input', () => { suggestMiles(); draw(); });
  $('#l-places')?.addEventListener('click', e => {
    const b = e.target.closest('[data-place]');
    if (!b) return;
    $('#l-loc').value = $('#l-loc').value === b.dataset.place ? '' : b.dataset.place;
    el.querySelectorAll('#l-places [data-place]').forEach(x => x.setAttribute('aria-pressed', String(x.dataset.place === $('#l-loc').value)));
    suggestMiles();
    draw();
  });
  $('#l-drove').addEventListener('change', e => {
    $('#l-trip').hidden = !e.target.checked;
    if (e.target.checked && !$('#l-miles').value) suggestMiles();
    if (e.target.checked && !$('#l-miles').value) $('#l-miles').focus();
    draw();
  });
  $('#l-miles').addEventListener('input', () => { milesTyped = true; draw(); });
  $('#l-return').addEventListener('change', draw);
  $('#l-add').addEventListener('click', () => {
    const miles = parseAmount($('#l-miles').value);
    const drove = $('#l-drove').checked;
    if (drove && !(miles > 0)) {
      $('#l-miles').focus();
      toast('Add the miles, or turn off “I drove there”');
      return;
    }
    const inv = draftOrNew(client, iso);
    inv.lines = sortLines([...inv.lines, { id: uid(), ...line() }]);
    touch(inv);
    let tripNote = '';
    if (drove) {
      const place = $('#l-loc').value.trim();
      const trip = { id: uid(), date: iso, from: homePlace(), to: place || suggestedTo || client.name, miles, returnTrip: $('#l-return').value === '1', purpose: `Work for ${client.name}`, clientId: client.id, createdAt: Date.now() };
      state.trips.push(trip);
      tripNote = `, ${fmtQty(tripMiles(trip))} miles logged`;
    }
    persist();
    closeSheet();
    render({ keepScroll: true });
    toast(`Added to ${inv.number}: ${plural(daysOn(inv), 'day')} so far${tripNote}`, { label: 'View', run: () => navigate(`invoice/${inv.id}`) });
  });
}

// ---------------------------------------------------------------------------------------------
// Sending: an editable email with the PDF attached. The wording comes from Settings › Email messages.

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.cssText = 'position:fixed;opacity:0';
    document.body.append(ta);
    ta.select();
    document.execCommand('copy');
    ta.remove();
  }
}

/**
 * use: 'invoice' | 'reminder' | 'statement' | 'credit'. values: the fill-ins (messageValues).
 * files: what to attach. extraFiles: a promise of more files (receipt photos) that can be left out.
 * after: what "sent" means, e.g. { question, label, run } to offer "Mark as sent", or { auto: true, run, doneText }.
 */
function openSendSheet({ title, use, inv = null, client = null, values, files = [], extraFiles = null, after = null }) {
  const all = state.settings.messages;
  const messages = all.filter(m => m.use === use);
  let chosen = startingMessage(all, use, inv);
  const email = String(client?.email || '').trim();
  let extras = [];
  let withExtras = true;
  const attachments = () => [...files, ...(withExtras ? extras : [])];
  const { el } = openSheet(html`
    <div class="sheet-head"><button type="button" class="link-btn" data-close>Cancel</button><h2>${title}</h2><span></span></div>
    ${messages.length > 1 ? html`<div class="quick-fill center" id="m-pick" role="group" aria-label="Wording">${messages.map(m => html`<button type="button" class="chip-btn" data-msg="${m.id}" aria-pressed="${String(m.id === chosen?.id)}">${m.name}</button>`)}</div>` : ''}
    <section class="group">
      <div class="field send-to"><span class="field-label">To</span>
        <div class="send-to-line">${email
          ? html`<span class="send-to-email">${email}</span><button type="button" class="chip-btn" data-copy="to">${icon('copy')}Copy</button>`
          : html`<span class="send-to-none">No email saved for ${client?.name || 'this client'}</span>${client?.id && clientById(client.id) ? html`<a class="link-btn" href="#/client/${client.id}">Add it</a>` : ''}`}</div>
      </div>
      <label class="field"><span class="field-label">Subject</span><input id="m-subject" autocomplete="off"></label>
      <label class="field"><span class="field-label">Message (change anything you like)</span><textarea id="m-body" rows="11"></textarea></label>
    </section>
    <p class="attach-line" id="m-files"></p>
    <div id="m-extras"></div>
    <button type="button" class="btn primary block" id="m-share">${icon('share')}Share with the PDF attached</button>
    <div class="btn-pair">
      <button type="button" class="btn tinted" data-copy="subject">${icon('copy')}Copy subject</button>
      <button type="button" class="btn tinted" data-copy="body">${icon('copy')}Copy message</button>
    </div>
    ${email ? html`<p class="sheet-note">When you share it, their email address is copied too, ready to paste into “To”.</p>` : ''}
    <div class="sheet-links">
      <button type="button" class="link-btn" id="m-pdf-only">Share the PDF only</button>
      <a class="link-btn" href="#/settings?section=messages">Change the saved wording</a>
    </div>`, { label: title });
  const $ = sel => el.querySelector(sel);
  const fill = m => {
    $('#m-subject').value = m ? fillMessage(m.subject, values) : '';
    $('#m-body').value = m ? fillMessage(m.body, values) : '';
  };
  const drawFiles = () => {
    $('#m-files').innerHTML = html`${icon('attach')}<span>${attachments().map(f => f.name).join(', ') || 'Nothing attached'}</span>`.s;
  };
  fill(chosen);
  drawFiles();
  extraFiles?.then(list => {
    extras = list || [];
    if (!extras.length || !el.isConnected) return;
    $('#m-extras').innerHTML = html`<section class="group">${toggleRow('m-with-extras', `Attach ${plural(extras.length, 'receipt photo')}`, true)}</section>`.s;
    $('#m-with-extras').addEventListener('change', e => { withExtras = e.target.checked; drawFiles(); });
    drawFiles();
  });
  const finished = how => {
    if (!after) { toast(how === 'copied' ? 'Message copied' : 'Shared'); return; }
    if (after.auto && how === 'shared') { after.run(); toast(after.doneText || 'Done'); return; }
    toast(how === 'copied' ? 'Message copied' : after.question || 'Shared', { label: after.label, run: after.run });
  };
  el.addEventListener('click', async e => {
    const pick = e.target.closest('[data-msg]');
    if (pick) {
      chosen = messages.find(m => m.id === pick.dataset.msg) || chosen;
      el.querySelectorAll('[data-msg]').forEach(b => b.setAttribute('aria-pressed', String(b === pick)));
      fill(chosen);
      return;
    }
    const copy = e.target.closest('[data-copy]');
    if (copy) {
      const what = copy.dataset.copy;
      await copyText(what === 'to' ? email : what === 'subject' ? $('#m-subject').value : $('#m-body').value);
      if (what === 'body') finished('copied');
      else toast(what === 'to' ? 'Email address copied' : 'Subject copied');
    }
  });
  const share = async withMessage => {
    const list = attachments();
    const text = $('#m-body').value, subject = $('#m-subject').value;
    // Copy their address first, so it's ready to paste into "To" (the share sheet can't fill it in).
    if (withMessage && email) navigator.clipboard?.writeText(email).catch(() => {});
    const data = withMessage ? { files: list, text, title: subject } : { files: list };
    try {
      if (navigator.canShare?.(data)) {
        await navigator.share(data);
      } else {
        list.forEach(downloadFile);
        if (withMessage) await copyText(`${subject}\n\n${text}`);
        closeSheet();
        toast(withMessage ? 'Saved the file and copied the message for your email' : 'File saved', after ? { label: after.label, run: after.run } : null);
        return;
      }
    } catch (err) {
      if (err?.name !== 'AbortError') toast('Sharing didn’t open. Try the Copy buttons instead.');
      return;
    }
    closeSheet();
    finished('shared');
  };
  $('#m-share').addEventListener('click', () => share(true));
  $('#m-pdf-only').addEventListener('click', () => share(false));
}

/** Receipt photos for the expenses charged on an invoice, as files to attach. */
async function receiptFilesFor(inv) {
  const out = [];
  for (const e of state.expenses.filter(x => x.invoiceId === inv.id && x.receipt)) {
    const blob = await getFile(e.receipt.id);
    if (blob) out.push(new File([blob], safeName(`Receipt ${fmtDateUK(e.date).replace(/\//g, '-')} ${e.description || e.category}.jpg`), { type: 'image/jpeg' }));
  }
  return out;
}
const safeName = s => String(s).replace(/[\\/:*?"<>|]+/g, '').replace(/\s+/g, ' ').trim();

/** A file that took a moment to make is offered with a button, because sharing has to start from a tap. */
function offerFile(fileOrFiles, { title = 'Ready', note = '', onDone = null } = {}) {
  const files = Array.isArray(fileOrFiles) ? fileOrFiles : [fileOrFiles];
  const sharable = !!navigator.canShare?.({ files });
  const { el } = openSheet(html`
    <div class="sheet-head"><button type="button" class="link-btn" data-close>Close</button><h2>${title}</h2><span></span></div>
    <div class="file-list">${files.map(f => html`<p class="attach-line">${icon('attach')}<span>${f.name}</span></p>`)}</div>
    ${note ? html`<p class="sheet-note">${note}</p>` : ''}
    <button type="button" class="btn primary block" id="f-share">${icon(sharable ? 'share' : 'download')}${sharable ? (files.length > 1 ? 'Share all' : 'Share') : 'Download'}</button>`, { label: title });
  el.querySelector('#f-share').addEventListener('click', async () => {
    if (sharable) {
      try { await navigator.share({ files }); } catch (err) { if (err?.name !== 'AbortError') files.forEach(downloadFile); else return; }
    } else {
      files.forEach(downloadFile);
    }
    closeSheet();
    onDone?.();
  });
}
async function shareFile(file) {
  if (canShare(file)) {
    try { await navigator.share({ files: [file] }); } catch (err) { if (err?.name !== 'AbortError') downloadFile(file); }
  } else {
    downloadFile(file);
  }
}

// ---------------------------------------------------------------------------------------------
// Email messages in Settings

function messagesSection() {
  const list = state.settings.messages;
  return html`
    <h2 class="section-title" id="sec-messages">Email messages</h2>
    <p class="section-note">The wording used when you send an invoice, a reminder, a statement or a credit note. Words in [square brackets] fill themselves in, and you can still change the message before it goes.</p>
    <section class="group">
      ${MESSAGE_USES.map(u => list.filter(m => m.use === u.use).map(m => html`<button type="button" class="row" data-message="${m.id}">
        <span class="row-icon">${icon('mail')}</span><span class="row-main"><span class="row-title">${m.name}</span><span class="row-sub">${u.title}</span></span>${icon('chevron', 'chev')}
      </button>`))}
      <button type="button" class="row action" id="add-message">${icon('plus')}<span class="row-main"><span class="row-title">Add another message</span></span></button>
    </section>`;
}

/** Values for previewing a message: your latest invoice, or the example one. */
function sampleMessageValues() {
  const inv = [...state.invoices].filter(i => !isCredit(i) && i.lines.length).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))[0];
  let values;
  if (inv) {
    const client = clientById(inv.clientId) || inv.snapshot?.client || null;
    const vm = buildViewModel(inv, state);
    values = messageValues({ profile: state.profile, client, inv, vm, owedText: vm.total });
  } else {
    const demo = exampleState();
    const vm = sampleViewModel();
    values = messageValues({ profile: state.profile.businessName || state.profile.yourName ? state.profile : demo.profile, client: demo.clients[1], inv: demo.invoices[1], vm, owedText: vm.total });
  }
  values['credit note number'] = values['credit note number'] || formatCreditNumber(state.settings, state.settings.creditNext || 1);
  return values;
}

function openMessageEditor(id, onDone) {
  const existing = state.settings.messages.find(m => m.id === id) || null;
  const m = existing ? { ...existing } : { id: uid(), use: 'invoice', name: '', subject: 'Invoice [invoice number]', body: 'Hi [their name],\n\n\n\nMany thanks,\n[my name]' };
  const builtIn = !!existing && isBuiltInMessage(existing.id);
  const values = sampleMessageValues();
  let lastField = 'body';
  const { el } = openSheet(html`
    <div class="sheet-head"><button type="button" class="link-btn" data-close>Cancel</button><h2>${existing ? 'Edit message' : 'New message'}</h2><span></span></div>
    <section class="group">
      <label class="field"><span class="field-label">Name</span><input id="e-name" value="${m.name}" placeholder="e.g. Short and friendly" maxlength="40" autocomplete="off"></label>
      ${builtIn ? '' : html`<label class="field"><span class="field-label">Used for</span><select id="e-use">${MESSAGE_USES.map(u => html`<option value="${u.use}"${attr('selected', u.use === m.use)}>${u.title}</option>`)}</select></label>`}
      <label class="field"><span class="field-label">Subject</span><input id="e-subject" value="${m.subject}" autocomplete="off"></label>
      <label class="field"><span class="field-label">Message</span><textarea id="e-body" rows="10">${m.body}</textarea></label>
    </section>
    <p class="section-note">Tap one to add it where your cursor is. It fills itself in for each email.</p>
    <div class="quick-fill" id="e-fills">${FILL_INS.map(([k, hint]) => html`<button type="button" class="chip-btn" data-fill="${k}" title="${hint}">[${k}]</button>`)}</div>
    <h3 class="mini-title">How it will read</h3>
    <div class="msg-preview" id="e-preview" aria-live="polite"></div>
    <button type="button" class="btn primary block" id="e-save">Save</button>
    ${builtIn ? html`<button type="button" class="btn plain block" id="e-reset">Go back to the original wording</button>`
      : existing ? html`<button type="button" class="btn plain danger block" id="e-delete">${icon('trash')}Delete this message</button>` : ''}`, { label: 'Email message' });
  const $ = sel => el.querySelector(sel);
  const draw = () => {
    $('#e-preview').innerHTML = html`<p class="msg-subject">${fillMessage($('#e-subject').value, values)}</p><p class="msg-body">${fillMessage($('#e-body').value, values)}</p>`.s;
  };
  draw();
  $('#e-subject').addEventListener('focus', () => { lastField = 'subject'; });
  $('#e-body').addEventListener('focus', () => { lastField = 'body'; });
  for (const sel of ['#e-subject', '#e-body']) $(sel).addEventListener('input', draw);
  $('#e-fills').addEventListener('click', e => {
    const b = e.target.closest('[data-fill]');
    if (!b) return;
    const f = $(lastField === 'subject' ? '#e-subject' : '#e-body');
    const token = `[${b.dataset.fill}]`;
    const start = f.selectionStart ?? f.value.length, end = f.selectionEnd ?? f.value.length;
    f.value = f.value.slice(0, start) + token + f.value.slice(end);
    f.focus();
    f.setSelectionRange(start + token.length, start + token.length);
    draw();
  });
  $('#e-save').addEventListener('click', () => {
    const name = $('#e-name').value.trim();
    if (!name) { $('#e-name').focus(); toast('Give the message a name'); return; }
    const saved = { id: m.id, use: builtIn ? m.use : $('#e-use').value, name, subject: $('#e-subject').value, body: $('#e-body').value };
    const list = state.settings.messages;
    const at = list.findIndex(x => x.id === m.id);
    if (at >= 0) list[at] = saved; else list.push(saved);
    persist();
    closeSheet();
    onDone?.();
    toast('Message saved');
  });
  $('#e-reset')?.addEventListener('click', () => {
    const d = defaultMessage(m.id);
    if (!d) return;
    $('#e-name').value = d.name;
    $('#e-subject').value = d.subject;
    $('#e-body').value = d.body;
    draw();
    toast('Original wording back. Tap Save to keep it.');
  });
  $('#e-delete')?.addEventListener('click', async () => {
    const ok = await confirmSheet({ title: `Delete “${m.name}”?`, message: 'This message will be removed from your saved wording.', confirmLabel: 'Delete message', danger: true });
    if (!ok) return;
    state.settings.messages = state.settings.messages.filter(x => x.id !== m.id);
    persist();
    onDone?.();
    toast('Message deleted');
  });
}

// ---------------------------------------------------------------------------------------------
// Statements: what a client owes, as a PDF to send

function openStatementSheet(client) {
  const today = todayISO();
  let mode = state.invoices.some(i => i.clientId === client.id && !isCredit(i) && outstandingPence(i, state.invoices) > 0) ? 'unpaid' : 'all';
  let from = yearStartFor(today, state.settings.yearStart || 'tax');
  let svm = null, doc = null;
  const { el } = openSheet(html`
    <div class="sheet-head"><button type="button" class="link-btn" data-close>Cancel</button><h2>Statement</h2><span></span></div>
    <p class="sheet-note"><b>${client.name}</b></p>
    <div class="seg" id="st-mode" role="group" aria-label="What to include">
      <button type="button" data-mode="unpaid" aria-pressed="${String(mode === 'unpaid')}">What they owe now</button>
      <button type="button" data-mode="all" aria-pressed="${String(mode === 'all')}">All activity</button>
    </div>
    <section class="group" id="st-from-row"${attr('hidden', mode !== 'all')}><label class="field"><span class="field-label">Starting from</span><input type="date" id="st-from" value="${from}"></label></section>
    <div class="page-frame" id="st-page"></div>
    <p class="hint" id="st-note"></p>
    <button type="button" class="btn primary block" id="st-send">${icon('share')}Send statement</button>`, { label: 'Statement' });
  const $ = sel => el.querySelector(sel);
  const draw = () => {
    const stmt = statementFor(state, client.id, { mode, from, today });
    svm = buildStatementViewModel(state, client, stmt);
    doc = renderStatement(svm, state.settings.template);
    $('#st-page').innerHTML = toSvg(doc, 0);
    $('#st-note').textContent = stmt.owed > 0 ? `${moneyPence(stmt.owed)} outstanding${stmt.overdue ? `, of which ${moneyPence(stmt.overdue)} is overdue` : ''}` : 'Nothing outstanding';
  };
  draw();
  $('#st-mode').addEventListener('click', e => {
    const b = e.target.closest('[data-mode]');
    if (!b) return;
    mode = b.dataset.mode;
    el.querySelectorAll('#st-mode [data-mode]').forEach(x => x.setAttribute('aria-pressed', String(x === b)));
    $('#st-from-row').hidden = mode !== 'all';
    draw();
  });
  $('#st-from').addEventListener('change', e => { from = e.target.value || from; draw(); });
  $('#st-send').addEventListener('click', () => {
    const file = new File([toPdf(doc, svm.meta)], svm.fileName, { type: 'application/pdf' });
    openSendSheet({
      title: 'Send statement', use: 'statement', client, files: [file],
      values: messageValues({ profile: state.profile, client, owedText: svm.owed, bankInfo: svm.bankInfo }),
    });
  });
}

// ---------------------------------------------------------------------------------------------
// Credit notes: the proper way to cancel or reduce an invoice you've already sent

function startCreditNote(inv) {
  const s = state.settings;
  const today = todayISO();
  const already = creditedPence(inv, state.invoices);
  const vatRate = Number(inv.vatRate) || 0;
  const remaining = Math.max(0, calcTotals(inv).total - already);
  const cn = {
    id: uid(), kind: 'credit', creditFor: inv.id, number: formatCreditNumber(s, s.creditNext || 1),
    clientId: inv.clientId, issueDate: today, dueDate: today, termsDays: 0, reference: inv.reference || '',
    // A full credit to start with (or what's left, if part of it is already credited): take off anything you're not crediting.
    lines: already
      ? [{ id: uid(), date: '', description: `Further credit against invoice ${inv.number}`, qty: 1, rate: Math.round(remaining / (1 + vatRate / 100)) / 100 }]
      : inv.lines.map(l => ({ ...l, id: uid() })),
    vatRate, notes: '', template: inv.template || null, bankId: null, itemise: inv.itemise, currency: inv.currency || 'GBP',
    status: 'draft', sentDate: null, paidDate: null, snapshot: null, createdAt: Date.now(), updatedAt: Date.now(),
  };
  state.invoices.push(cn);
  bumpCreditAfter(s, cn.number);
  persist();
  navigate(`invoice/${cn.id}/edit`);
  toast('Credit note started. Remove anything you’re not crediting, and add the reason.');
}

// ---------------------------------------------------------------------------------------------
// Next month's invoice in one tap

function startNextMonth(inv) {
  const client = clientById(inv.clientId);
  if (!client) { toast('This invoice’s client no longer exists.'); return; }
  const base = parseISO(periodOf(inv)?.from || inv.issueDate) || new Date();
  const first = new Date(base.getFullYear(), base.getMonth() + 1, 1);
  const from = toISO(first), to = toISO(new Date(first.getFullYear(), first.getMonth() + 1, 0));
  const monthName = MONTHS_LONG[first.getMonth()];
  const existing = draftForDay(client, from);
  if (existing && existing.id !== inv.id) {
    if (!existing.lines.length) Object.assign(existing, { periodFrom: from, periodTo: to });
    persist();
    navigate(`invoice/${existing.id}/edit`);
    toast(`You already had a ${monthName} draft for ${client.name}`);
    return;
  }
  const next = newInvoice(client.id);
  Object.assign(next, {
    periodFrom: from, periodTo: to, autoDates: true,
    template: inv.template || next.template, reference: inv.reference || next.reference,
    notes: inv.notes ?? next.notes, itemise: inv.itemise,
  });
  state.invoices.push(next);
  bumpNumberAfter(state.settings, next.number);
  persist();
  navigate(`invoice/${next.id}/edit`);
  toast(`${monthName} invoice started for ${client.name}. Add the days as you go.`);
}

// ---------------------------------------------------------------------------------------------
// Mileage log

const homePlace = () => String(state.settings.mileage?.home || '').trim() || 'Home';
const tripsNewestFirst = () => [...state.trips].sort((a, b) => (b.date || '').localeCompare(a.date || '') || (b.createdAt || 0) - (a.createdAt || 0));
/** Your last journey to a place (or, failing that, for a client), to fill in the miles. */
function lastTripTo(place, clientId = null) {
  const p = String(place || '').trim().toLowerCase();
  const trips = tripsNewestFirst();
  return (p && trips.find(t => String(t.to || '').trim().toLowerCase() === p))
    || (!p && clientId && trips.find(t => t.clientId === clientId)) || null;
}
function recentDestinations() {
  const seen = new Map();
  for (const t of tripsNewestFirst()) {
    const p = String(t.to || '').trim();
    if (p && !seen.has(p.toLowerCase())) seen.set(p.toLowerCase(), p);
  }
  return [...seen.values()].slice(0, 8);
}
function placeRowHtml(name, miles) {
  return html`<div class="place-row" data-place-row>
    <label class="field"><span class="field-label">Branch or place</span><input data-place-name value="${name}" placeholder="e.g. Sutton" autocomplete="off" autocapitalize="words"></label>
    <label class="field"><span class="field-label">Miles each way</span><input data-place-miles inputmode="decimal" value="${numInput(miles)}" placeholder="0" autocomplete="off"></label>
    <button type="button" class="place-remove" data-place-remove aria-label="Remove this branch">${icon('close')}</button>
  </div>`;
}
/** Miles each way saved on the client page: for that branch if it has its own distance, or (with no place) the usual one. */
function savedMiles(client, place = '') {
  if (!client) return null;
  const p = String(place || '').trim().toLowerCase();
  if (p) {
    const branch = (client.placeMiles || []).find(x => String(x.place || '').trim().toLowerCase() === p);
    return branch && Number(branch.miles) > 0 ? { miles: Number(branch.miles), to: branch.place.trim() } : null;
  }
  return Number(client.milesEachWay) > 0 ? { miles: Number(client.milesEachWay), to: client.name } : null;
}
/**
 * The miles each way to suggest for a journey, best first: the branch's distance from the client page,
 * your last journey to that place, the client's usual distance, then your last journey for that client.
 */
function milesSuggestion(client, place = '') {
  const p = String(place || '').trim();
  const branch = p ? savedMiles(client, p) : null;
  if (branch) return branch;
  const last = p ? lastTripTo(p) : null;
  if (last) return { miles: Number(last.miles) || 0, to: last.to, returnTrip: last.returnTrip };
  const usual = savedMiles(client, '');
  if (usual) return { ...usual, to: p || usual.to };
  const lastForClient = !p && client ? lastTripTo('', client.id) : null;
  return lastForClient ? { miles: Number(lastForClient.miles) || 0, to: lastForClient.to, returnTrip: lastForClient.returnTrip } : null;
}
/** Places for one-tap choices: the client's saved branches, places on their invoices, then where you've driven for them. */
function placesFor(client) {
  const drivenTo = client ? tripsNewestFirst().filter(t => t.clientId === client.id).map(t => String(t.to || '').trim()) : [];
  const all = [...(client?.placeMiles || []).map(x => String(x.place || '').trim()), ...recentPlaces(client?.id), ...drivenTo]
    .filter(p => p && p.toLowerCase() !== String(client?.name || '').trim().toLowerCase());
  return [...new Map(all.map(p => [p.toLowerCase(), p])).values()].slice(0, 10);
}
const clientOptions = selected => html`<option value=""${attr('selected', !selected)}>None</option>${sortedClients().map(c => html`<option value="${c.id}"${attr('selected', c.id === selected)}>${c.name}</option>`)}`;

function openTripSheet({ trip = null, date = todayISO(), clientId = null, to = '' } = {}) {
  const t = trip ? { ...trip } : { id: uid(), date, from: homePlace(), to, miles: '', returnTrip: true, purpose: '', clientId, createdAt: Date.now() };
  if (!trip) {
    const hint = milesSuggestion(clientById(clientId), to);
    if (hint) Object.assign(t, { miles: hint.miles, returnTrip: hint.returnTrip ?? true, to: t.to || hint.to });
  }
  const vehicle = state.settings.mileage?.vehicle || 'car';
  const places = recentDestinations();
  let milesTyped = !!trip;
  const { el } = openSheet(html`
    <div class="sheet-head"><button type="button" class="link-btn" data-close>Cancel</button><h2>${trip ? 'Journey' : 'Add a journey'}</h2><span></span></div>
    <section class="group">
      <label class="field"><span class="field-label">Date</span><input type="date" id="t-date" value="${t.date}"></label>
      <div class="field-row">
        <label class="field"><span class="field-label">From</span><input id="t-from" value="${t.from || ''}" autocomplete="off" autocapitalize="words"></label>
        <label class="field"><span class="field-label">To</span><input id="t-to" value="${t.to || ''}" placeholder="e.g. Sutton" autocomplete="off" autocapitalize="words"></label>
      </div>
      ${places.length ? html`<div class="quick-fill" id="t-places" role="group" aria-label="Places you've driven to">${places.map(p => html`<button type="button" class="chip-btn" data-place="${p}" aria-pressed="${String(p === t.to)}">${p}</button>`)}</div>` : ''}
      <div class="field-row">
        <label class="field"><span class="field-label">Miles each way</span><input id="t-miles" inputmode="decimal" value="${numInput(t.miles)}" placeholder="0" autocomplete="off"></label>
        <label class="field"><span class="field-label">Journey</span><select id="t-return"><option value="1">Return</option><option value="0"${attr('selected', !t.returnTrip)}>One way</option></select></label>
      </div>
      <label class="field"><span class="field-label">Client (optional)</span><select id="t-client">${clientOptions(t.clientId)}</select></label>
      <label class="field"><span class="field-label">Reason for the journey</span><input id="t-purpose" value="${t.purpose || ''}" placeholder="e.g. Client visit, training course" autocomplete="off"></label>
    </section>
    <div class="days-summary" id="t-preview"></div>
    <button type="button" class="btn primary block" id="t-save">${trip ? 'Save' : 'Add to mileage log'}</button>
    ${trip ? html`<button type="button" class="btn plain danger block" id="t-delete">${icon('trash')}Delete journey</button>` : ''}
    <p class="sheet-note">${VEHICLES[vehicle].label}: ${VEHICLES[vehicle].note}. Only business journeys count: travel to a permanent workplace is usually commuting.</p>`, { label: 'Journey' });
  const $ = sel => el.querySelector(sel);
  const current = () => ({
    ...t, date: $('#t-date').value || t.date, from: $('#t-from').value.trim(), to: $('#t-to').value.trim(),
    miles: parseAmount($('#t-miles').value), returnTrip: $('#t-return').value === '1',
    clientId: $('#t-client').value || null, purpose: $('#t-purpose').value.trim(),
  });
  const draw = () => {
    const c = current();
    const range = yearRange(yearStartFor(c.date, 'tax'), 'tax');
    const year = mileageYear([...state.trips.filter(x => x.id !== c.id), c], range, vehicle);
    const row = year.rows.find(r => r.trip.id === c.id);
    $('#t-preview').innerHTML = c.miles > 0 ? html`<div class="sum-row"><span>${fmtQty(tripMiles(c))} miles</span><span>${moneyPence(row?.pence || 0)}</span></div>
      <div class="sum-row total"><span>Tax year ${range.label} so far</span><span>${fmtNumber(year.miles)} miles</span></div>`.s : '';
  };
  draw();
  const suggest = () => {
    if (milesTyped) return;
    const client = clientById($('#t-client').value);
    const hint = milesSuggestion(client, $('#t-to').value);
    $('#t-miles').value = hint ? numInput(hint.miles) : '';
    if (hint && hint.returnTrip !== undefined) $('#t-return').value = hint.returnTrip ? '1' : '0';
    if (hint && !$('#t-to').value.trim()) $('#t-to').value = hint.to;
  };
  $('#t-places')?.addEventListener('click', e => {
    const b = e.target.closest('[data-place]');
    if (!b) return;
    $('#t-to').value = b.dataset.place;
    el.querySelectorAll('#t-places [data-place]').forEach(x => x.setAttribute('aria-pressed', String(x === b)));
    suggest();
    draw();
  });
  $('#t-to').addEventListener('input', () => { suggest(); draw(); });
  $('#t-miles').addEventListener('input', () => { milesTyped = true; draw(); });
  for (const sel of ['#t-date', '#t-return']) $(sel).addEventListener('change', draw);
  $('#t-client').addEventListener('change', () => { suggest(); draw(); });
  $('#t-save').addEventListener('click', () => {
    const c = current();
    if (!(c.miles > 0)) { $('#t-miles').focus(); toast('Add the miles'); return; }
    if (!c.to) { $('#t-to').focus(); toast('Add where you went'); return; }
    if (!c.purpose) {
      const client = clientById(c.clientId);
      c.purpose = client ? `Work for ${client.name}` : 'Business journey';
    }
    const at = state.trips.findIndex(x => x.id === c.id);
    if (at >= 0) state.trips[at] = c; else state.trips.push(c);
    persist();
    closeSheet();
    render({ keepScroll: true });
    toast(trip ? 'Journey saved' : `Added: ${fmtQty(tripMiles(c))} miles`, trip ? null : { label: 'View log', run: () => navigate('summary?view=mileage') });
  });
  $('#t-delete')?.addEventListener('click', async () => {
    const ok = await confirmSheet({ title: 'Delete this journey?', message: `${t.from} to ${t.to}, ${fmtDate(t.date)}.`, confirmLabel: 'Delete journey', danger: true });
    if (!ok) return;
    state.trips = state.trips.filter(x => x.id !== t.id);
    persist();
    render({ keepScroll: true });
    toast('Journey deleted');
  });
}

// ---------------------------------------------------------------------------------------------
// Expenses, with a photo of the receipt

const receiptUrls = new Map();
/** A thumbnail address for a stored receipt photo (kept for the session). */
async function receiptUrl(id) {
  if (!id) return '';
  if (!receiptUrls.has(id)) {
    const blob = await getFile(id);
    receiptUrls.set(id, blob ? URL.createObjectURL(blob) : '');
  }
  return receiptUrls.get(id);
}
function forgetReceipt(id) {
  const url = receiptUrls.get(id);
  if (url) URL.revokeObjectURL(url);
  receiptUrls.delete(id);
}
/** Fill in every [data-receipt] thumbnail inside root. */
function loadThumbs(root) {
  root.querySelectorAll('[data-receipt]').forEach(async el => {
    const url = await receiptUrl(el.dataset.receipt);
    if (url) el.style.backgroundImage = `url("${url}")`;
  });
}

/** Put an expense onto (or take it off) the client's invoice for that month, while that invoice is still a draft. */
function syncRecharge(e) {
  const linked = e.invoiceId ? invoiceById(e.invoiceId) : null;
  const editable = linked && linked.status === 'draft';
  const client = clientById(e.clientId);
  if (!e.recharge || !client) {
    if (editable) linked.lines = linked.lines.filter(l => l.id !== e.lineId);
    if (!linked || editable) Object.assign(e, { invoiceId: null, lineId: null });
    return linked && !editable ? linked : null;
  }
  const description = e.description || e.category || 'Expense';
  if (editable && linked.clientId === client.id) {
    const l = linked.lines.find(x => x.id === e.lineId);
    if (l) Object.assign(l, { description, rate: Number(e.amount) || 0, qty: 1 });
    else {
      const line = { id: uid(), date: '', description, qty: 1, rate: Number(e.amount) || 0 };
      linked.lines.push(line);
      e.lineId = line.id;
    }
    touch(linked);
    return null;
  }
  if (linked && !editable) return linked; // already sent: leave the invoice as it went out
  if (editable) linked.lines = linked.lines.filter(l => l.id !== e.lineId);
  const inv = draftOrNew(client, e.date);
  const line = { id: uid(), date: '', description, qty: 1, rate: Number(e.amount) || 0 };
  inv.lines.push(line);
  touch(inv);
  Object.assign(e, { invoiceId: inv.id, lineId: line.id });
  return null;
}

function openExpenseSheet({ expense = null, date = todayISO() } = {}) {
  const e = expense ? { ...expense } : {
    id: uid(), date, description: '', category: 'Travel', amount: '', vat: '', clientId: null,
    recharge: false, invoiceId: null, lineId: null, receipt: null, createdAt: Date.now(),
  };
  const vatOn = !!state.settings.vatRegistered;
  let photo = null;   // a new photo: { blob, width, height }
  let dropPhoto = false;
  let photoUrl = '';
  const { el } = openSheet(html`
    <div class="sheet-head"><button type="button" class="link-btn" data-close>Cancel</button><h2>${expense ? 'Expense' : 'Add an expense'}</h2><span></span></div>
    <div class="receipt-box" id="x-photo"></div>
    <section class="group">
      <label class="field"><span class="field-label">What was it for?</span><input id="x-desc" value="${e.description || ''}" placeholder="e.g. Parking at Sutton" autocomplete="off"></label>
      <div class="field-row">
        <label class="field"><span class="field-label">Amount (£)</span><input id="x-amount" inputmode="decimal" value="${numInput(e.amount)}" placeholder="0.00" autocomplete="off"></label>
        <label class="field"><span class="field-label">Date</span><input type="date" id="x-date" value="${e.date}"></label>
      </div>
      ${vatOn ? html`<label class="field"><span class="field-label">VAT included (£, from the receipt)</span><input id="x-vat" inputmode="decimal" value="${numInput(e.vat)}" placeholder="0.00" autocomplete="off"></label>` : ''}
      <label class="field"><span class="field-label">Category</span><select id="x-cat">${EXPENSE_CATEGORIES.map(c => html`<option${attr('selected', c === e.category)}>${c}</option>`)}</select></label>
      <label class="field"><span class="field-label">Client (optional)</span><select id="x-client">${clientOptions(e.clientId)}</select></label>
      <div id="x-recharge-row"${attr('hidden', !e.clientId)}>${toggleRow('x-recharge', 'Charge it to the client', !!e.recharge, 'Adds it to their invoice for that month')}</div>
    </section>
    <button type="button" class="btn primary block" id="x-save">${expense ? 'Save' : 'Add expense'}</button>
    ${expense ? html`<button type="button" class="btn plain danger block" id="x-delete">${icon('trash')}Delete expense</button>` : ''}`, {
    label: 'Expense', onClose: () => { if (photoUrl) URL.revokeObjectURL(photoUrl); },
  });
  const $ = sel => el.querySelector(sel);
  const drawPhoto = async () => {
    const box = $('#x-photo');
    let url = '';
    if (photo) url = photoUrl;
    else if (e.receipt && !dropPhoto) url = await receiptUrl(e.receipt.id);
    box.innerHTML = url ? html`<div class="receipt-preview"><img src="${url}" alt="Receipt photo"><button type="button" class="btn small plain danger" id="x-photo-remove">${icon('trash')}Remove photo</button></div>`.s
      : html`<div class="receipt-add">
          <label class="btn tinted">${icon('camera')}Take a photo<input type="file" accept="image/*" capture="environment" class="visually-hidden" data-photo></label>
          <label class="btn tinted">${icon('image')}Choose a photo<input type="file" accept="image/*" class="visually-hidden" data-photo></label>
        </div><p class="field-note center">A photo of the receipt, kept on this phone and in your backups.</p>`.s;
  };
  drawPhoto();
  $('#x-photo').addEventListener('change', async ev => {
    const input = ev.target.closest('[data-photo]');
    const file = input?.files?.[0];
    if (!file) return;
    try {
      photo = await preparePhoto(file);
      if (photoUrl) URL.revokeObjectURL(photoUrl);
      photoUrl = URL.createObjectURL(photo.blob);
      dropPhoto = false;
      drawPhoto();
    } catch (err) {
      toast(err.message || 'That photo couldn’t be used.');
    }
  });
  $('#x-photo').addEventListener('click', ev => {
    if (!ev.target.closest('#x-photo-remove')) return;
    photo = null;
    dropPhoto = true;
    drawPhoto();
  });
  $('#x-client').addEventListener('change', ev => { $('#x-recharge-row').hidden = !ev.target.value; });
  $('#x-save').addEventListener('click', async () => {
    const amount = parseAmount($('#x-amount').value);
    if (!(amount > 0)) { $('#x-amount').focus(); toast('Add the amount'); return; }
    Object.assign(e, {
      description: $('#x-desc').value.trim(), amount, date: $('#x-date').value || e.date,
      vat: vatOn ? parseAmount($('#x-vat').value) : Number(e.vat) || 0,
      category: $('#x-cat').value, clientId: $('#x-client').value || null,
      recharge: !!($('#x-client').value && $('#x-recharge').checked),
    });
    try {
      if (photo) {
        const id = uid();
        await putFile(id, photo.blob);
        if (e.receipt) { await deleteFile(e.receipt.id); forgetReceipt(e.receipt.id); }
        e.receipt = { id, width: photo.width, height: photo.height, size: photo.blob.size };
      } else if (dropPhoto && e.receipt) {
        await deleteFile(e.receipt.id);
        forgetReceipt(e.receipt.id);
        e.receipt = null;
      }
    } catch (err) {
      toast(`The photo couldn’t be saved: ${err.message || 'storage is unavailable'}`);
      return;
    }
    const sentInvoice = syncRecharge(e);
    const at = state.expenses.findIndex(x => x.id === e.id);
    if (at >= 0) state.expenses[at] = e; else state.expenses.push(e);
    persist();
    closeSheet();
    render({ keepScroll: true });
    const onInvoice = e.invoiceId ? invoiceById(e.invoiceId) : null;
    if (sentInvoice) toast(`Saved. ${sentInvoice.number} has already been sent, so it wasn’t changed.`);
    else if (onInvoice) toast(`Saved, and added to ${onInvoice.number}`, { label: 'View', run: () => navigate(`invoice/${onInvoice.id}`) });
    else toast(expense ? 'Expense saved' : 'Expense added', expense ? null : { label: 'View', run: () => navigate('summary?view=expenses') });
  });
  $('#x-delete')?.addEventListener('click', async () => {
    const ok = await confirmSheet({ title: 'Delete this expense?', message: `${e.description || e.category}, ${moneyPence(expensePence(e))}.${e.receipt ? ' Its receipt photo will be deleted too.' : ''}`, confirmLabel: 'Delete expense', danger: true });
    if (!ok) return;
    const linked = e.invoiceId ? invoiceById(e.invoiceId) : null;
    if (linked && linked.status === 'draft') linked.lines = linked.lines.filter(l => l.id !== e.lineId);
    if (e.receipt) { await deleteFile(e.receipt.id); forgetReceipt(e.receipt.id); }
    state.expenses = state.expenses.filter(x => x.id !== e.id);
    persist();
    render({ keepScroll: true });
    toast('Expense deleted');
  });
}

// ---------------------------------------------------------------------------------------------
// Summary: income, mileage and expenses for the year, with spreadsheets for your accountant

const SUMMARY_VIEWS = [['income', 'Income'], ['mileage', 'Mileage'], ['expenses', 'Expenses']];

function SummaryView(params) {
  const which = SUMMARY_VIEWS.some(([id]) => id === params.get('view')) ? params.get('view') : 'income';
  const part = which === 'mileage' ? mileagePart(params) : which === 'expenses' ? expensesPart(params) : incomePart(params);
  return {
    title: 'Summary',
    tab: 'summary',
    right: part.right,
    body: html`<div class="seg wide" role="group" aria-label="Show">${SUMMARY_VIEWS.map(([id, label]) => html`<button type="button" data-view="${id}" aria-pressed="${String(id === which)}">${label}</button>`)}</div>${part.body}`,
    mount(view) {
      view.querySelectorAll('[data-view]').forEach(b => b.addEventListener('click', () => navigate(`summary?view=${b.dataset.view}`)));
      view.querySelectorAll('[data-year]').forEach(b => b.addEventListener('click', () => navigate(`summary?view=${which}&year=${b.dataset.year}`)));
      view.querySelector('[data-year-pack]')?.addEventListener('click', () => buildYearPack(part.range));
      part.mount?.(view);
    },
  };
}
const yearChips = (years, range) => html`<div class="filters" role="group" aria-label="Year">
  ${years.map(y => html`<button type="button" class="filter" data-year="${y.start}" aria-pressed="${String(y.start === range.start)}">${y.label}</button>`)}
</div>`;
/** Years that have entries (newest first), always including this one. */
function yearsFrom(dates, yearStart) {
  const starts = new Set([yearStartFor(todayISO(), yearStart)]);
  for (const d of dates) if (d) starts.add(yearStartFor(d, yearStart));
  return [...starts].sort().reverse().map(s => yearRange(s, yearStart));
}
const monthName = key => { const [y, m] = key.split('-').map(Number); return `${MONTHS_LONG[m - 1]} ${y}`; };
/** Group items by month, newest month first. */
function byMonth(items, dateOf) {
  const groups = new Map();
  for (const it of items) {
    const key = String(dateOf(it)).slice(0, 7);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(it);
  }
  return [...groups.entries()].sort((a, b) => b[0].localeCompare(a[0]));
}

function incomePart(params) {
  const yearStart = state.settings.yearStart || 'tax';
  const years = yearsWithData(state);
  const range = years.find(y => y.start === params.get('year')) || years[0];
  const sm = summarise(state, range);
  const peak = Math.max(1, ...sm.months.map(m => m.invoiced));
  return {
    range,
    body: html`
      ${yearChips(years, range)}
      <section class="summary four" aria-label="${range.label} totals">
        <div class="tile"><span class="tile-k">Invoiced</span><span class="tile-v">${moneyWhole(sm.invoiced)}</span><span class="tile-s">${plural(sm.count, 'invoice')}</span></div>
        <div class="tile"><span class="tile-k">Received</span><span class="tile-v">${moneyWhole(sm.received)}</span><span class="tile-s">paid to you</span></div>
        <div class="tile${sm.overdueCount ? ' alert' : ''}"><span class="tile-k">Still owed</span><span class="tile-v">${moneyWhole(sm.unpaid)}</span><span class="tile-s">${sm.overdueCount ? `${sm.overdueCount} overdue` : plural(sm.unpaidCount, 'invoice')}</span></div>
        <div class="tile"><span class="tile-k">Days worked</span><span class="tile-v">${fmtQty(sm.days)}</span><span class="tile-s">on invoices sent</span></div>
      </section>
      ${sm.vat || sm.credited ? html`<p class="section-note">${[sm.credited ? `Invoiced is after ${moneyPence(sm.credited)} of credit notes.` : '', sm.vat ? `It includes ${moneyPence(sm.vat)} VAT (${moneyPence(sm.net)} before VAT).` : ''].filter(Boolean).join(' ')}</p>` : ''}
      <h2 class="section-title">Month by month</h2>
      <section class="group months" aria-label="Invoiced each month">${sm.months.map(m => html`<div class="month-row${m.invoiced ? '' : ' empty'}">
        <span class="month-label">${m.label}</span>
        <span class="month-bar" aria-hidden="true"><i style="width:${(100 * Math.max(0, m.invoiced) / peak).toFixed(1)}%"></i></span>
        <span class="month-v">${m.invoiced ? moneyWhole(m.invoiced) : '–'}</span>
      </div>`)}</section>
      <h2 class="section-title">By client</h2>
      ${sm.clients.length ? html`<section class="group">${sm.clients.map(c => html`<div class="row">
        <span class="row-main"><span class="row-title">${c.name}</span><span class="row-sub">${plural(c.count, 'invoice')} · ${plural(c.days, 'day')} · ${moneyPence(c.received)} received</span></span>
        <span class="row-value">${moneyPence(c.invoiced)}<small>invoiced</small></span>
      </div>`)}</section>` : html`<p class="empty-line">Nothing sent in ${range.label} yet.</p>`}
      <h2 class="section-title">For your accountant</h2>
      <section class="group">
        ${yearPackRow(range)}
        <button type="button" class="row action" id="export-csv">${icon('download')}<span class="row-main"><span class="row-title">Export ${range.label} as a spreadsheet</span><span class="row-sub">Every invoice and credit note with its dates, status, net, VAT and total</span></span></button>
        <label class="field"><span class="field-label">My year runs from</span><select id="year-start">
          <option value="tax"${attr('selected', yearStart === 'tax')}>6 April (UK tax year)</option>
          ${MONTHS_LONG.map((m, i) => html`<option value="${i + 1}"${attr('selected', String(yearStart) === String(i + 1))}>1 ${m}${i === 0 ? ' (calendar year)' : ''}</option>`)}
        </select></label>
      </section>
      <p class="about">“Invoiced” counts invoices you’ve sent, by invoice date, less credit notes. “Received” counts payments by the date they arrived. Drafts aren’t included. For a limited company, choose the month your company’s year starts.</p>`,
    mount(view) {
      view.querySelector('#export-csv').addEventListener('click', () => shareFile(new File([invoicesCsv(state, range)], `Invoices ${range.label.replace(/[/\\]/g, '-')}.csv`, { type: 'text/csv' })));
      view.querySelector('#year-start').addEventListener('change', e => {
        state.settings.yearStart = e.target.value === 'tax' ? 'tax' : Number(e.target.value);
        persist();
        navigate('summary?view=income');
      });
    },
  };
}

function mileagePart(params) {
  const vehicle = state.settings.mileage?.vehicle || 'car';
  const years = yearsFrom(state.trips.map(t => t.date), 'tax');
  const range = years.find(y => y.start === params.get('year')) || years[0];
  const year = mileageYear(state.trips, range, vehicle);
  const clientName = id => clientById(id)?.name || '';
  const months = byMonth([...year.rows].reverse(), r => r.trip.date);
  return {
    range,
    right: html`<button type="button" class="appbar-btn pill" id="add-trip">${icon('plus')}<span>Add</span></button>`,
    body: html`
      ${yearChips(years, range)}
      <section class="summary" aria-label="Tax year ${range.label} mileage">
        <div class="tile"><span class="tile-k">Miles</span><span class="tile-v">${fmtNumber(Math.round(year.miles))}</span><span class="tile-s">${plural(year.count, 'journey')}</span></div>
        <div class="tile wide"><span class="tile-k">At HMRC rates</span><span class="tile-v">${moneyPence(year.pence)}</span><span class="tile-s">tax year ${range.label}</span></div>
      </section>
      ${vehicle === 'car' ? html`<div class="meter" role="img" aria-label="${fmtNumber(Math.round(year.first))} of the first 10,000 miles at 45p">
        <div class="meter-text"><span>${fmtNumber(Math.round(year.first))} of the first 10,000 miles at 45p</span>${year.miles > 10000 ? html`<span>then 25p</span>` : ''}</div>
        <div class="meter-track"><i style="width:${Math.min(100, year.first / 100).toFixed(1)}%"></i></div>
      </div>` : ''}
      ${months.length ? months.map(([key, rows]) => html`
        <h2 class="section-title">${monthName(key)}</h2>
        <section class="group">${rows.map(r => html`<button type="button" class="row" data-trip="${r.trip.id}">
          <span class="row-main"><span class="row-title">${r.trip.from || homePlace()} to ${r.trip.to}${r.trip.returnTrip ? ' and back' : ''}</span>
            <span class="row-sub">${[dayLabel(r.trip.date), clientName(r.trip.clientId) || r.trip.purpose].filter(Boolean).join(' · ')}</span></span>
          <span class="row-value">${fmtNumber(r.miles)} mi<small>${moneyPence(r.pence)}</small></span>
        </button>`)}</section>`)
      : html`<div class="empty small">${icon('car', 'big')}<p>No journeys in ${range.label} yet. Add them as you go, or tick “I drove there” when you log a day.</p></div>`}
      <h2 class="section-title">For your accountant</h2>
      <section class="group">
        ${yearPackRow(range)}
        <button type="button" class="row action" id="export-trips">${icon('download')}<span class="row-main"><span class="row-title">Export the ${range.label} mileage log</span><span class="row-sub">Dates, journeys, reasons, miles and the allowance</span></span></button>
      </section>
      <p class="about">${VEHICLES[vehicle].label}: ${VEHICLES[vehicle].note}. Your vehicle and usual starting point are in Settings.</p>`,
    mount(view) {
      document.querySelector('#add-trip')?.addEventListener('click', () => openTripSheet());
      view.querySelectorAll('[data-trip]').forEach(b => b.addEventListener('click', () => {
        const trip = state.trips.find(t => t.id === b.dataset.trip);
        if (trip) openTripSheet({ trip });
      }));
      view.querySelector('#export-trips').addEventListener('click', () => shareFile(new File([mileageCsv(year, clientName)], `Mileage ${range.label.replace(/[/\\]/g, '-')}.csv`, { type: 'text/csv' })));
    },
  };
}

function expensesPart(params) {
  const yearStart = state.settings.yearStart || 'tax';
  const years = yearsFrom(state.expenses.map(e => e.date), yearStart);
  const range = years.find(y => y.start === params.get('year')) || years[0];
  const year = expensesYear(state.expenses, range);
  const months = byMonth([...year.list].reverse(), e => e.date);
  const clientName = id => clientById(id)?.name || '';
  return {
    range,
    right: html`<button type="button" class="appbar-btn pill" id="add-expense">${icon('plus')}<span>Add</span></button>`,
    body: html`
      ${yearChips(years, range)}
      <section class="summary${year.vat ? '' : ' two'}" aria-label="${range.label} expenses">
        <div class="tile"><span class="tile-k">Spent</span><span class="tile-v">${moneyWhole(year.total)}</span><span class="tile-s">${plural(year.count, 'expense')}</span></div>
        <div class="tile"><span class="tile-k">Receipts</span><span class="tile-v">${year.withReceipt} of ${year.count}</span><span class="tile-s">photographed</span></div>
        ${year.vat ? html`<div class="tile"><span class="tile-k">VAT</span><span class="tile-v">${moneyWhole(year.vat)}</span><span class="tile-s">on receipts</span></div>` : ''}
      </section>
      ${year.categories.length ? html`<h2 class="section-title">By category</h2>
        <section class="group">${year.categories.map(c => html`<div class="row"><span class="row-main"><span class="row-title wrap">${c.name}</span><span class="row-sub">${plural(c.count, 'expense')}</span></span><span class="row-value">${moneyPence(c.total)}</span></div>`)}</section>` : ''}
      ${months.length ? months.map(([key, list]) => html`
        <h2 class="section-title">${monthName(key)}</h2>
        <section class="group">${list.map(e => html`<button type="button" class="row" data-expense="${e.id}">
          ${e.receipt ? html`<span class="thumb" data-receipt="${e.receipt.id}" aria-hidden="true"></span>` : html`<span class="thumb none" aria-hidden="true">${icon('receipt')}</span>`}
          <span class="row-main"><span class="row-title">${e.description || e.category}</span>
            <span class="row-sub">${[dayLabel(e.date), e.category, clientName(e.clientId), e.invoiceId && invoiceById(e.invoiceId) ? `on ${invoiceById(e.invoiceId).number}` : ''].filter(Boolean).join(' · ')}</span></span>
          <span class="row-value">${moneyPence(expensePence(e))}</span>
        </button>`)}</section>`)
      : html`<div class="empty small">${icon('receipt', 'big')}<p>No expenses in ${range.label} yet. Tap Add, and take a photo of the receipt.</p></div>`}
      <h2 class="section-title">For your accountant</h2>
      <section class="group">
        ${yearPackRow(range)}
        <button type="button" class="row action" id="export-expenses">${icon('download')}<span class="row-main"><span class="row-title">Export ${range.label} expenses as a spreadsheet</span><span class="row-sub">Date, what, category, client, amount and VAT</span></span></button>
        <button type="button" class="row action" id="export-receipts"${attr('disabled', !year.withReceipt)}>${icon('receipt')}<span class="row-main"><span class="row-title">All ${range.label} receipt photos as one PDF</span><span class="row-sub">${year.withReceipt ? `${plural(year.withReceipt, 'receipt')}, one to a page with its date and amount` : 'No receipt photos yet'}</span></span></button>
      </section>`,
    mount(view) {
      document.querySelector('#add-expense')?.addEventListener('click', () => openExpenseSheet());
      view.querySelectorAll('[data-expense]').forEach(b => b.addEventListener('click', () => {
        const expense = state.expenses.find(x => x.id === b.dataset.expense);
        if (expense) openExpenseSheet({ expense });
      }));
      loadThumbs(view);
      view.querySelector('#export-expenses').addEventListener('click', () => shareFile(new File([expensesCsv(year, { clientName, invoiceNumber: id => invoiceById(id)?.number || '' })], `Expenses ${range.label.replace(/[/\\]/g, '-')}.csv`, { type: 'text/csv' })));
      view.querySelector('#export-receipts').addEventListener('click', () => exportReceipts(year, range));
    },
  };
}

async function exportReceipts(year, range) {
  toast('Putting the receipts together…');
  const file = await receiptsPdfFile(year, range);
  hideToast();
  if (!file) { toast('No receipt photos found for this year'); return; }
  offerFile(file, { title: 'Receipts PDF', note: `${plural(year.withReceipt, 'receipt')}, one to a page.` });
}

// ---------------------------------------------------------------------------------------------
// App lock: Face ID (a passkey kept by your phone) or a 4-digit PIN. It stops someone casually opening
// the app on your phone; your phone's own passcode is what protects the data itself.

const lockRoot = document.createElement('div');
lockRoot.id = 'lock-root';
lockRoot.hidden = true;
document.body.append(lockRoot);
let unlocked = true;
let hiddenAt = 0;
let lockPad = null;
let lockTries = 0;
let lockWaitUntil = 0;
let faceIdAvailable = false;
let faceIdBusy = false;

const lockMethod = () => (state.settings.lock?.method === 'faceid' ? 'faceid' : 'pin');
const lockOn = () => !!(state.settings.lock?.enabled && (lockMethod() === 'faceid' ? state.meta.passkey?.id : state.meta.pin?.hash));

/** Whether this phone can unlock with Face ID (or Touch ID). Returns true if the answer changed. */
async function checkFaceIdAvailable() {
  const before = faceIdAvailable;
  try {
    faceIdAvailable = !!(window.isSecureContext && await globalThis.PublicKeyCredential?.isUserVerifyingPlatformAuthenticatorAvailable?.());
  } catch {
    faceIdAvailable = false;
  }
  return before !== faceIdAvailable;
}
checkFaceIdAvailable();

const toB64 = buf => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const fromB64 = s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4)), c => c.charCodeAt(0));

/** Ask the phone to make a passkey for this app, confirmed with Face ID. Returns its id. */
async function createPasskey() {
  const cred = await navigator.credentials.create({
    publicKey: {
      rp: { name: 'Invoices' },
      user: { id: crypto.getRandomValues(new Uint8Array(16)), name: 'Invoices app lock', displayName: 'Invoices app lock' },
      challenge: crypto.getRandomValues(new Uint8Array(32)),
      pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }],
      authenticatorSelection: { authenticatorAttachment: 'platform', userVerification: 'required', residentKey: 'preferred' },
      timeout: 60000,
      attestation: 'none',
    },
  });
  if (!cred?.rawId) throw new Error('Face ID wasn’t set up.');
  return toB64(cred.rawId);
}
/** Face ID check with that passkey. Resolves true when it's you. */
async function checkPasskey() {
  const id = state.meta.passkey?.id;
  if (!id) return false;
  const cred = await navigator.credentials.get({
    publicKey: {
      challenge: crypto.getRandomValues(new Uint8Array(32)),
      allowCredentials: [{ type: 'public-key', id: fromB64(id) }],
      userVerification: 'required',
      timeout: 60000,
    },
  });
  return !!cred?.rawId && toB64(cred.rawId) === id;
}

async function hashPin(pin, salt) {
  const data = new TextEncoder().encode(`${salt}:${pin}`);
  if (globalThis.crypto?.subtle) {
    const buf = await crypto.subtle.digest('SHA-256', data);
    return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
  }
  let h = 0x811c9dc5; // only where the browser has no crypto (plain http)
  for (const byte of data) h = Math.imul(h ^ byte, 0x01000193) >>> 0;
  return h.toString(16);
}
function newSalt() {
  const a = new Uint8Array(8);
  if (globalThis.crypto?.getRandomValues) crypto.getRandomValues(a);
  else for (let i = 0; i < a.length; i++) a[i] = Math.floor(Math.random() * 256);
  return [...a].map(b => b.toString(16).padStart(2, '0')).join('');
}

function keypadHtml(title, note = '') {
  const keys = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '', '0', 'del'];
  return html`<div class="pin">
    <p class="pin-title">${title}</p>
    <div class="pin-dots" aria-hidden="true"><i></i><i></i><i></i><i></i></div>
    <p class="pin-note" aria-live="polite">${note}</p>
    <div class="pin-keys">${keys.map(k => (k === '' ? html`<span></span>` : k === 'del'
      ? html`<button type="button" class="pin-key del" data-key="del" aria-label="Delete">${icon('delkey')}</button>`
      : html`<button type="button" class="pin-key" data-key="${k}">${k}</button>`))}</div>
  </div>`;
}
/** Makes the keypad inside root work; calls onPin(code) once four digits are in. */
function wireKeypad(root, onPin) {
  let code = '';
  let busy = false;
  const show = () => root.querySelectorAll('.pin-dots i').forEach((d, i) => d.classList.toggle('on', i < code.length));
  const press = key => {
    if (busy) return;
    if (key === 'del') code = code.slice(0, -1);
    else if (code.length < 4) code += key;
    show();
    if (code.length === 4) {
      busy = true;
      const entered = code;
      setTimeout(async () => { await onPin(entered); busy = false; }, 120);
    }
  };
  const onClick = e => { const k = e.target.closest('[data-key]'); if (k) press(k.dataset.key); };
  const onKey = e => { if (/^[0-9]$/.test(e.key)) press(e.key); else if (e.key === 'Backspace') press('del'); };
  root.addEventListener('click', onClick);
  document.addEventListener('keydown', onKey);
  return {
    clear(note = '', shake = false) {
      code = '';
      show();
      const n = root.querySelector('.pin-note');
      if (n) n.textContent = note;
      if (shake) {
        const d = root.querySelector('.pin-dots');
        d.classList.remove('shake');
        void d.offsetWidth;
        d.classList.add('shake');
      }
    },
    title(text) { const t = root.querySelector('.pin-title'); if (t) t.textContent = text; },
    dispose() { root.removeEventListener('click', onClick); document.removeEventListener('keydown', onKey); },
  };
}

function showLock() {
  if (!lockOn()) return;
  unlocked = false;
  lockPad?.dispose();
  lockPad = null;
  closeSheet();
  document.body.classList.add('is-locked');
  lockRoot.hidden = false;
  if (lockMethod() === 'faceid') {
    lockRoot.innerHTML = html`<div class="lock-screen" role="dialog" aria-modal="true" aria-label="App locked">
      <img class="lock-icon" src="icons/icon-192.png" alt="" width="64" height="64">
      <p class="pin-title">Invoices is locked</p>
      <button type="button" class="btn primary block lock-faceid" id="lock-faceid">${icon('faceid')}Unlock with Face ID</button>
      <p class="pin-note" id="lock-err" aria-live="polite"></p>
      <button type="button" class="link-btn lock-forgot" id="lock-forgot">Face ID not working?</button>
    </div>`.s;
    lockRoot.querySelector('#lock-faceid').addEventListener('click', () => faceIdUnlock(false));
    lockRoot.querySelector('#lock-forgot').addEventListener('click', forgotPin);
    // Try straight away; if the phone wants a tap first, the button is there.
    if (document.visibilityState === 'visible') faceIdUnlock(true);
    return;
  }
  lockRoot.innerHTML = html`<div class="lock-screen" role="dialog" aria-modal="true" aria-label="App locked">
    <img class="lock-icon" src="icons/icon-192.png" alt="" width="64" height="64">
    ${keypadHtml('Enter your PIN')}
    <button type="button" class="link-btn lock-forgot" id="lock-forgot">Forgot your PIN?</button>
  </div>`.s;
  lockPad = wireKeypad(lockRoot, async code => {
    if (Date.now() < lockWaitUntil) { lockPad.clear(`Too many tries. Wait ${Math.ceil((lockWaitUntil - Date.now()) / 1000)} seconds.`, true); return; }
    if (await hashPin(code, state.meta.pin.salt) === state.meta.pin.hash) { lockTries = 0; unlock(); return; }
    lockTries += 1;
    if (lockTries >= 5) { lockTries = 0; lockWaitUntil = Date.now() + 30000; lockPad.clear('Too many tries. Wait 30 seconds.', true); }
    else lockPad.clear('That PIN isn’t right. Try again.', true);
  });
  lockRoot.querySelector('#lock-forgot').addEventListener('click', forgotPin);
}
async function faceIdUnlock(quiet) {
  if (faceIdBusy || unlocked) return;
  faceIdBusy = true;
  const err = lockRoot.querySelector('#lock-err');
  try {
    if (await checkPasskey()) unlock();
    else if (err && !quiet) err.textContent = 'That didn’t unlock it. Try again.';
  } catch (e) {
    if (err && !quiet) err.textContent = e?.name === 'NotAllowedError' ? 'Face ID was cancelled. Tap to try again.' : 'Face ID isn’t available right now. Try again, or use your bank account number.';
  } finally {
    faceIdBusy = false;
  }
}
function unlock() {
  unlocked = true;
  lockPad?.dispose();
  lockPad = null;
  lockRoot.hidden = true;
  lockRoot.innerHTML = '';
  document.body.classList.remove('is-locked');
}
function turnLockOff() {
  state.settings.lock = { ...state.settings.lock, enabled: false };
  state.meta.pin = null;
  state.meta.passkey = null;
  flush();
}
function forgotPin() {
  lockPad?.dispose();
  lockPad = null;
  const acc = String(primaryBank()?.accountNumber || '').replace(/\D/g, '');
  const what = lockMethod() === 'faceid' ? 'Face ID' : 'your PIN';
  lockRoot.innerHTML = html`<div class="lock-screen forgot" role="dialog" aria-modal="true" aria-label="Can't unlock">
    <h2>${lockMethod() === 'faceid' ? 'Face ID not working?' : 'Forgot your PIN?'}</h2>
    ${acc ? html`<p>Type the account number of the bank account saved in this app’s Settings, and the lock will be turned off. You can then turn it on again in Settings.</p>
      <input id="lock-acc" inputmode="numeric" autocomplete="off" placeholder="8-digit account number" maxlength="12" aria-label="Account number">
      <p class="pin-note" id="lock-err" aria-live="polite"></p>`
      : html`<p>There are no bank details saved in this app, so you can turn the lock off and set it up again in Settings.</p>`}
    <button type="button" class="btn primary block" id="lock-remove">Turn the lock off</button>
    <button type="button" class="btn plain block" id="lock-back">Back to ${what}</button>
  </div>`.s;
  lockRoot.querySelector('#lock-back').addEventListener('click', showLock);
  lockRoot.querySelector('#lock-remove').addEventListener('click', () => {
    const typed = String(lockRoot.querySelector('#lock-acc')?.value || '').replace(/\D/g, '');
    if (acc && typed !== acc) { lockRoot.querySelector('#lock-err').textContent = 'That account number doesn’t match the one saved in the app.'; return; }
    turnLockOff();
    unlock();
    render();
    toast('Lock turned off');
  });
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') {
    hiddenAt = Date.now();
    if (lockOn()) document.body.classList.add('privacy'); // keeps your details out of the app switcher
  } else {
    document.body.classList.remove('privacy');
    if (lockOn() && unlocked && Date.now() - hiddenAt >= Number(state.settings.lock?.after ?? 60) * 1000) showLock();
  }
});

function openPinSetup(onDone, onCancel) {
  let first = '';
  let done = false;
  let pad = null;
  const { el } = openSheet(html`<div class="sheet-head"><button type="button" class="link-btn" data-close>Cancel</button><h2>PIN lock</h2><span></span></div>${keypadHtml('Choose a 4-digit PIN')}`,
    { label: 'Choose a PIN', onClose: () => { pad?.dispose(); if (!done) onCancel?.(); } });
  pad = wireKeypad(el, async code => {
    if (!first) { first = code; pad.title('Type it again to confirm'); pad.clear(); return; }
    if (code !== first) { first = ''; pad.title('Choose a 4-digit PIN'); pad.clear('Those didn’t match. Try again.', true); return; }
    const salt = newSalt();
    state.meta.pin = { salt, hash: await hashPin(code, salt) };
    state.meta.passkey = null;
    state.settings.lock = { after: 60, ...state.settings.lock, enabled: true, method: 'pin' };
    flush();
    done = true;
    closeSheet();
    onDone?.();
  });
}
function openPinCheck(title, onOk, onCancel) {
  let ok = false;
  let pad = null;
  const { el } = openSheet(html`<div class="sheet-head"><button type="button" class="link-btn" data-close>Cancel</button><h2>PIN lock</h2><span></span></div>${keypadHtml(title)}`,
    { label: title, onClose: () => { pad?.dispose(); if (!ok) onCancel?.(); } });
  pad = wireKeypad(el, async code => {
    if (await hashPin(code, state.meta.pin.salt) !== state.meta.pin.hash) { pad.clear('That PIN isn’t right.', true); return; }
    ok = true;
    closeSheet();
    onOk();
  });
}
/** Turning the lock on: Face ID where the phone has it, or a PIN. */
function openLockChoice(onDone, onCancel) {
  let done = false;
  const { el } = openSheet(html`
    <div class="sheet-head"><button type="button" class="link-btn" data-close>Cancel</button><h2>Lock the app</h2><span></span></div>
    <p class="sheet-note">How do you want to unlock it?</p>
    <button type="button" class="btn primary block" id="lc-faceid">${icon('faceid')}Face ID</button>
    <button type="button" class="btn tinted block" id="lc-pin">${icon('lock')}A 4-digit PIN</button>
    <p class="sheet-note">Face ID saves a passkey for this app on your phone (you’ll see it in the Passwords app). If Face ID fails, your phone asks for its passcode instead.</p>
    <p class="pin-note" id="lc-err" aria-live="polite"></p>`, { label: 'Lock the app', onClose: () => { if (!done) onCancel?.(); } });
  el.querySelector('#lc-faceid').addEventListener('click', async () => {
    try {
      const id = await createPasskey(); // must start from the tap
      state.meta.passkey = { id, createdAt: Date.now() };
      state.meta.pin = null;
      state.settings.lock = { after: 60, ...state.settings.lock, enabled: true, method: 'faceid' };
      flush();
      done = true;
      closeSheet();
      onDone?.('Face ID lock is on');
    } catch (err) {
      el.querySelector('#lc-err').textContent = err?.name === 'NotAllowedError' ? 'Face ID was cancelled. Try again, or use a PIN.' : 'Face ID couldn’t be set up on this phone. Use a PIN instead.';
    }
  });
  el.querySelector('#lc-pin').addEventListener('click', () => {
    done = true; // the PIN sheet takes over
    openPinSetup(() => onDone?.('PIN lock is on'), onCancel);
  });
}
/** Confirm it's you before the lock is turned off: Face ID or the PIN, whichever is set. */
function confirmUnlock(title, onOk, onCancel) {
  if (lockMethod() !== 'faceid') { openPinCheck(title, onOk, onCancel); return; }
  let ok = false;
  const { el } = openSheet(html`
    <div class="sheet-head"><button type="button" class="link-btn" data-close>Cancel</button><h2>Face ID</h2><span></span></div>
    <p class="sheet-note">${title}</p>
    <button type="button" class="btn primary block" id="cu-go">${icon('faceid')}Confirm with Face ID</button>
    <p class="pin-note" id="cu-err" aria-live="polite"></p>`, { label: title, onClose: () => { if (!ok) onCancel?.(); } });
  el.querySelector('#cu-go').addEventListener('click', async () => {
    try {
      if (await checkPasskey()) { ok = true; closeSheet(); onOk(); return; }
      el.querySelector('#cu-err').textContent = 'That didn’t work. Try again.';
    } catch {
      el.querySelector('#cu-err').textContent = 'Face ID was cancelled or isn’t available.';
    }
  });
}

function securitySection() {
  const on = lockOn();
  const after = Number(state.settings.lock?.after ?? 60);
  const faceid = lockMethod() === 'faceid';
  return html`
    <h2 class="section-title" id="sec-security">Security</h2>
    <p class="section-note">Lock the app with ${faceIdAvailable ? 'Face ID or a PIN' : 'a PIN'}, so someone picking up your phone can’t look through your invoices. If you can’t unlock it, your bank account number turns the lock off.</p>
    <section class="group">
      ${toggleRow('s-lock', 'Lock the app', on, on ? (faceid ? 'Unlocks with Face ID' : 'Unlocks with your PIN') : '')}
      ${on ? html`
        <label class="field"><span class="field-label">Lock again after I’ve been away for</span><select id="s-lock-after">
          ${[[0, 'Any time I leave the app'], [60, '1 minute'], [300, '5 minutes'], [900, '15 minutes']].map(([v, l]) => html`<option value="${v}"${attr('selected', after === v)}>${l}</option>`)}
        </select></label>
        ${faceid ? '' : html`<button type="button" class="row action" id="s-change-pin">${icon('lock')}<span class="row-main"><span class="row-title">Change PIN</span></span></button>`}` : ''}
    </section>`;
}
function wireSecurity(view) {
  checkFaceIdAvailable().then(changed => { if (changed && view.isConnected) render({ keepScroll: true }); });
  view.querySelector('#s-lock')?.addEventListener('change', e => {
    const box = e.target;
    if (box.checked) {
      const done = msg => { render({ keepScroll: true }); toast(msg); };
      if (faceIdAvailable) openLockChoice(done, () => { box.checked = false; });
      else openPinSetup(() => done('PIN lock is on'), () => { box.checked = false; });
    } else {
      confirmUnlock(lockMethod() === 'faceid' ? 'Confirm it’s you to turn the lock off.' : 'Enter your PIN to turn the lock off', () => {
        turnLockOff();
        render({ keepScroll: true });
        toast('The lock is off');
      }, () => { box.checked = true; });
    }
  });
  view.querySelector('#s-lock-after')?.addEventListener('change', e => {
    state.settings.lock = { ...state.settings.lock, after: Number(e.target.value) };
    persist();
  });
  view.querySelector('#s-change-pin')?.addEventListener('click', () =>
    openPinCheck('Enter your current PIN', () => openPinSetup(() => toast('PIN changed'))));
}

// ---------------------------------------------------------------------------------------------
// Month end: drafts for work that's finished are ready to send

/** Drafts whose dates have ended (e.g. last month's days), oldest first. */
function readyToSend(today = todayISO()) {
  return state.invoices
    .filter(i => !isCredit(i) && i.status === 'draft' && i.lines.length && calcTotals(i).total > 0)
    .map(inv => ({ inv, period: periodOf(inv) }))
    .filter(x => x.period && x.period.to <= today)
    .sort((a, b) => a.period.to.localeCompare(b.period.to));
}
function monthEndNudge() {
  const today = todayISO();
  const ready = readyToSend(today);
  if (!ready.length || state.meta.hideNudge === today.slice(0, 7)) return '';
  const months = [...new Set(ready.map(x => MONTHS_LONG[parseISO(x.period.to).getMonth()]))];
  const title = ready.length === 1 ? `Your ${months[0]} invoice is ready to send`
    : months.length === 1 ? `Your ${months[0]} invoices are ready to send` : 'These invoices are ready to send';
  return html`<section class="nudge" aria-label="Ready to send">
    <div class="nudge-head">
      <span class="nudge-icon">${icon('send')}</span>
      <h2>${title}</h2>
      <button type="button" class="callout-close" id="hide-nudge" aria-label="Hide until next month">${icon('close')}</button>
    </div>
    <div class="group">${ready.map(({ inv }) => {
      const t = calcTotals(inv);
      return html`<div class="row nudge-row">
        <a class="row-main" href="#/invoice/${inv.id}"><span class="row-title">${clientById(inv.clientId)?.name || 'No client'}</span>
          <span class="row-sub">${[inv.number, t.days ? plural(t.days, 'day') : '', moneyPence(t.total)].filter(Boolean).join(' · ')}</span></a>
        <a class="btn small primary" href="#/invoice/${inv.id}?send=1">Send</a>
      </div>`;
    })}</div>
  </section>`;
}

// ---------------------------------------------------------------------------------------------
// Diary: the days you're booked, and one tap to log a booked day

const bookingsOn = iso => state.bookings.filter(b => b.date === iso && clientById(b.clientId));
/** A booking is done once that day is on an invoice for that client. */
const isLogged = b => state.invoices.some(i => !isCredit(i) && i.clientId === b.clientId && i.lines.some(l => l.date === b.date));
const notLogged = (today = todayISO()) => state.bookings
  .filter(b => b.date <= today && clientById(b.clientId) && !isLogged(b))
  .sort((a, b) => b.date.localeCompare(a.date));
const bookingText = b => [clientById(b.clientId)?.name, b.place, b.half ? 'half day' : ''].filter(Boolean).join(' · ');

/** Bookings for a day, shown on the log card with a button to log each one. */
function bookedRowsHtml(iso) {
  const list = bookingsOn(iso);
  if (!list.length) return '';
  return html`<div class="logday-booked">${list.map(b => (isLogged(b)
    ? html`<div class="booked-row done"><span>${icon('check')}${bookingText(b)}</span><span class="booked-state">Logged</span></div>`
    : html`<button type="button" class="booked-row" data-log-booking="${b.id}"><span>${icon('calendar')}Booked: ${bookingText(b)}</span><span class="booked-go">Log it</span></button>`))}</div>`;
}
function logBooking(b) {
  const client = clientById(b.clientId);
  if (client) openLogDaySheet(client, b.date, { place: b.place, half: b.half });
}

function DiaryView(params) {
  const today = todayISO();
  const m = /^(\d{4})-(\d{2})$/.exec(params.get('m') || '');
  const year = m ? Number(m[1]) : Number(today.slice(0, 4));
  const month = m ? Number(m[2]) - 1 : Number(today.slice(5, 7)) - 1;
  const missed = notLogged(today).filter(b => b.date < today);
  // Days still to come; a day already logged is done, so it drops off.
  const coming = state.bookings.filter(b => b.date >= today && clientById(b.clientId) && !isLogged(b)).sort((a, b) => a.date.localeCompare(b.date)).slice(0, 30);
  const body = html`
    <div class="dcal" id="dcal">${diaryCalendarHtml(year, month)}</div>
    ${missed.length ? html`<h2 class="section-title">Booked but not logged</h2>
      <section class="group">${missed.map(b => html`<div class="row">
        <button type="button" class="row-main plain" data-booking="${b.id}"><span class="row-title">${bookingText(b)}</span><span class="row-sub">${dayLabel(b.date, true)}</span></button>
        <button type="button" class="btn small primary" data-log-booking="${b.id}">Log it</button>
      </div>`)}</section>` : ''}
    <h2 class="section-title">Coming up</h2>
    ${coming.length ? html`<section class="group">${coming.map(b => html`<button type="button" class="row" data-booking="${b.id}">
      <span class="diary-date"><span class="ld-wd">${WEEKDAYS[parseISO(b.date).getDay()]}</span><span class="ld-day">${parseISO(b.date).getDate()} ${MONTHS[parseISO(b.date).getMonth()]}</span></span>
      <span class="row-main"><span class="row-title">${clientById(b.clientId)?.name}</span><span class="row-sub">${[b.place, b.half ? 'Half day' : 'Full day', b.note].filter(Boolean).join(' · ')}</span></span>
      ${icon('chevron', 'chev')}
    </button>`)}</section>`
      : html`<p class="empty-line">Nothing booked yet. Tap <b>Book</b> to add the days you’ve agreed.</p>`}
    <p class="about">On a booked day, the Invoices tab shows it with a <b>Log it</b> button: the client, branch and miles are filled in for you.</p>`;
  return {
    title: 'Diary',
    tab: 'diary',
    right: html`<button type="button" class="appbar-btn pill" id="add-booking">${icon('plus')}<span>Book</span></button>`,
    body,
    mount(view, root) {
      // New bookings start on today, or on the 1st of the month you're looking at.
      const shown = toISO(new Date(year, month, 1));
      root.querySelector('#add-booking').addEventListener('click', () => openBookingSheet({ date: today.slice(0, 7) === shown.slice(0, 7) ? today : shown }));
      view.querySelector('#dcal').addEventListener('click', e => {
        const nav = e.target.closest('[data-nav]');
        if (nav) {
          const d = new Date(year, month + Number(nav.dataset.nav), 1);
          navigate(`diary?m=${toISO(d).slice(0, 7)}`);
          return;
        }
        const day = e.target.closest('[data-day]');
        if (day) openDaySheet(day.dataset.day);
      });
      view.querySelectorAll('[data-booking]').forEach(b => b.addEventListener('click', () => {
        const booking = state.bookings.find(x => x.id === b.dataset.booking);
        if (booking) openBookingSheet({ booking });
      }));
      view.querySelectorAll('[data-log-booking]').forEach(b => b.addEventListener('click', () => {
        const booking = state.bookings.find(x => x.id === b.dataset.logBooking);
        if (booking) logBooking(booking);
      }));
    },
  };
}

/** Days worked for any client, from the invoices (so days logged without a booking still show). */
function workedOn(iso) {
  return state.invoices.filter(i => !isCredit(i) && i.lines.some(l => l.date === iso));
}
function diaryCalendarHtml(year, month) {
  const first = new Date(year, month, 1);
  const offset = (first.getDay() + 6) % 7; // weeks start on Monday
  const days = new Date(year, month + 1, 0).getDate();
  const today = todayISO();
  const cells = [];
  for (let i = 0; i < offset; i++) cells.push(html`<span class="dcal-pad" aria-hidden="true"></span>`);
  for (let d = 1; d <= days; d++) {
    const date = new Date(year, month, d);
    const iso = toISO(date);
    const list = bookingsOn(iso);
    const worked = workedOn(iso);
    const weekend = date.getDay() === 0 || date.getDay() === 6;
    const cls = ['dcal-day', iso === today && 'today', weekend && 'weekend', iso < today && 'past'].filter(Boolean).join(' ');
    const label = [`${WEEKDAYS[date.getDay()]} ${d} ${MONTHS_LONG[month]}`, ...list.map(b => `booked: ${bookingText(b)}${isLogged(b) ? ', logged' : ''}`), !list.length && worked.length ? 'worked' : ''].filter(Boolean).join(', ');
    cells.push(html`<button type="button" class="${cls}" data-day="${iso}" aria-label="${label}">
      <span class="dcal-n">${d}</span>
      ${list.slice(0, 2).map(b => html`<span class="dcal-tag${isLogged(b) ? ' done' : ''}">${String(clientById(b.clientId)?.name || '').split(/\s+/)[0]}</span>`)}
      ${list.length > 2 ? html`<span class="dcal-more">+${list.length - 2}</span>` : ''}
      ${!list.length && worked.length ? html`<span class="dcal-dot" aria-hidden="true"></span>` : ''}
    </button>`);
  }
  return html`
    <div class="cal-nav">
      <button type="button" class="cal-arrow" data-nav="-1" aria-label="Previous month">${icon('back')}</button>
      <div class="cal-title" aria-live="polite">${MONTHS_LONG[month]} ${year}</div>
      <button type="button" class="cal-arrow" data-nav="1" aria-label="Next month">${icon('chevron')}</button>
    </div>
    <div class="dcal-grid">${['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map(x => html`<span class="cal-dow" aria-hidden="true">${x[0]}</span>`)}${cells}</div>
    <div class="dcal-key"><span><i class="key-tag"></i>Booked</span><span><i class="key-tag done"></i>Logged</span><span><i class="key-dot"></i>Worked</span></div>`;
}

/** One day from the diary: its bookings, with Log it, or straight to booking it if it's empty. */
function openDaySheet(iso) {
  const list = bookingsOn(iso);
  const worked = workedOn(iso);
  if (!list.length && !worked.length) { openBookingSheet({ date: iso }); return; }
  const today = todayISO();
  const { el } = openSheet(html`
    <div class="sheet-head"><button type="button" class="link-btn" data-close>Close</button><h2>${dayLabel(iso, true)}</h2><span></span></div>
    ${list.length ? html`<section class="group">${list.map(b => html`<div class="row">
      <button type="button" class="row-main plain" data-edit="${b.id}"><span class="row-title">${clientById(b.clientId)?.name}</span><span class="row-sub">${[b.place, b.half ? 'Half day' : 'Full day', b.note].filter(Boolean).join(' · ')}</span></button>
      ${isLogged(b) ? html`<span class="chip chip-paid">Logged</span>`
        : iso <= today ? html`<button type="button" class="btn small primary" data-log="${b.id}">Log it</button>` : html`<span class="chip chip-sent">Booked</span>`}
    </div>`)}</section>` : ''}
    ${worked.length ? html`<p class="sheet-note">Worked: ${worked.map(i => `${clientById(i.clientId)?.name || 'No client'} (${i.number})`).join(', ')}</p>` : ''}
    <button type="button" class="btn tinted block" id="d-book">${icon('plus')}Book this day</button>`, { label: dayLabel(iso, true) });
  el.addEventListener('click', e => {
    const log = e.target.closest('[data-log]');
    if (log) { const b = state.bookings.find(x => x.id === log.dataset.log); if (b) logBooking(b); return; }
    const edit = e.target.closest('[data-edit]');
    if (edit) { const b = state.bookings.find(x => x.id === edit.dataset.edit); if (b) openBookingSheet({ booking: b }); return; }
    if (e.target.closest('#d-book')) openBookingSheet({ date: iso });
  });
}

function openBookingSheet({ booking = null, date = todayISO(), clientId = null } = {}) {
  if (!state.clients.length) { toast('Add a client first'); navigate('client/new'); return; }
  const b = booking ? { ...booking } : { id: uid(), date, clientId: clientId || clientsByRecent()[0]?.id, place: '', half: false, note: '', createdAt: Date.now() };
  const series = booking?.seriesId ? state.bookings.filter(x => x.seriesId === booking.seriesId && x.date > booking.date) : [];
  const { el } = openSheet(html`
    <div class="sheet-head"><button type="button" class="link-btn" data-close>Cancel</button><h2>${booking ? 'Booking' : 'Book a day'}</h2><span></span></div>
    <section class="group">
      <label class="field"><span class="field-label">Date</span><input type="date" id="b-date" value="${b.date}"></label>
      <label class="field"><span class="field-label">Client</span><select id="b-client">${sortedClients().map(c => html`<option value="${c.id}"${attr('selected', c.id === b.clientId)}>${c.name}</option>`)}</select></label>
      <label class="field"><span class="field-label">Branch or place (optional)</span><input id="b-place" value="${b.place || ''}" placeholder="e.g. JL, Sutton" autocomplete="off" autocapitalize="words"></label>
      <div class="quick-fill" id="b-places" role="group" aria-label="Branches"></div>
      <div class="field"><span class="field-label">Booked for</span>
        <div class="seg" id="b-len" role="group" aria-label="Day length"><button type="button" data-half="0" aria-pressed="${String(!b.half)}">Full day</button><button type="button" data-half="1" aria-pressed="${String(!!b.half)}">Half day</button></div>
      </div>
      ${booking ? '' : html`<div class="field-row">
        <label class="field"><span class="field-label">Repeat</span><select id="b-repeat"><option value="0">Just this day</option><option value="7">Every week</option><option value="14">Every 2 weeks</option></select></label>
        <label class="field" id="b-until-row" hidden><span class="field-label">Until</span><input type="date" id="b-until" value="${addDaysISO(b.date, 56)}"></label>
      </div>`}
      <label class="field"><span class="field-label">Note (optional)</span><input id="b-note" value="${b.note || ''}" placeholder="e.g. Covering a colleague, starts 9am" autocomplete="off"></label>
    </section>
    <p class="warn-note" id="b-warn" hidden></p>
    <button type="button" class="btn primary block" id="b-save">${booking ? 'Save' : 'Book it'}</button>
    ${booking && booking.date <= todayISO() && !isLogged(booking) ? html`<button type="button" class="btn tinted block" id="b-log">${icon('check')}Log this day</button>` : ''}
    ${booking ? html`<button type="button" class="btn plain danger block" id="b-delete">${icon('trash')}Delete this booking</button>` : ''}
    ${series.length ? html`<button type="button" class="btn plain danger block" id="b-delete-series">Delete this and the ${plural(series.length, 'later day')} in the series</button>` : ''}`, { label: 'Booking' });
  const $ = sel => el.querySelector(sel);
  let half = !!b.half;
  const drawPlaces = () => {
    const places = placesFor(clientById($('#b-client').value));
    $('#b-places').innerHTML = places.map(p => html`<button type="button" class="chip-btn" data-place="${p}" aria-pressed="${String(p === $('#b-place').value)}">${p}</button>`.s).join('');
    $('#b-places').hidden = !places.length;
  };
  const dates = () => {
    const start = $('#b-date').value || b.date;
    const step = Number($('#b-repeat')?.value || 0);
    if (!step) return [start];
    const until = $('#b-until').value || start;
    const out = [];
    for (let d = start; d <= until && out.length < 60; d = addDaysISO(d, step)) out.push(d);
    return out;
  };
  // Days already taken: another booking, or work logged for another client.
  const clashes = () => dates().flatMap(d => [
    ...bookingsOn(d).filter(x => x.id !== b.id && !(x.half && half)).map(x => `${dayLabel(d)}: ${bookingText(x)}`),
    ...workedOn(d).filter(i => i.clientId !== $('#b-client').value).map(i => `${dayLabel(d)}: worked for ${clientById(i.clientId)?.name || 'another client'}`),
  ]);
  const warn = () => {
    const c = clashes();
    $('#b-warn').hidden = !c.length;
    $('#b-warn').textContent = c.length ? `Already booked: ${c.slice(0, 3).join('; ')}${c.length > 3 ? ` and ${c.length - 3} more` : ''}.` : '';
    $('#b-save').textContent = booking ? 'Save' : c.length ? 'Book it anyway' : dates().length > 1 ? `Book ${plural(dates().length, 'day')}` : 'Book it';
  };
  drawPlaces();
  warn();
  $('#b-client').addEventListener('change', () => { drawPlaces(); warn(); });
  $('#b-date').addEventListener('change', warn);
  $('#b-repeat')?.addEventListener('change', e => { $('#b-until-row').hidden = e.target.value === '0'; warn(); });
  $('#b-until')?.addEventListener('change', warn);
  $('#b-place').addEventListener('input', drawPlaces);
  $('#b-places').addEventListener('click', e => {
    const p = e.target.closest('[data-place]');
    if (!p) return;
    $('#b-place').value = $('#b-place').value === p.dataset.place ? '' : p.dataset.place;
    drawPlaces();
  });
  $('#b-len').addEventListener('click', e => {
    const x = e.target.closest('[data-half]');
    if (!x) return;
    half = x.dataset.half === '1';
    el.querySelectorAll('#b-len [data-half]').forEach(y => y.setAttribute('aria-pressed', String(y === x)));
    warn();
  });
  $('#b-save').addEventListener('click', () => {
    const list = dates();
    if (!list[0]) { toast('Choose a date'); return; }
    const fields = { clientId: $('#b-client').value, place: $('#b-place').value.trim(), half, note: $('#b-note').value.trim() };
    if (booking) {
      Object.assign(booking, fields, { date: list[0] });
    } else {
      const seriesId = list.length > 1 ? uid() : undefined;
      for (const d of list) state.bookings.push({ id: uid(), date: d, ...fields, ...(seriesId ? { seriesId } : {}), createdAt: Date.now() });
    }
    persist();
    closeSheet();
    render({ keepScroll: true });
    const name = clientById(fields.clientId)?.name || '';
    toast(booking ? 'Booking saved' : list.length > 1 ? `Booked ${plural(list.length, 'day')} with ${name}` : `Booked: ${dayLabel(list[0])}, ${name}`);
  });
  $('#b-log')?.addEventListener('click', () => { closeSheet(); logBooking(booking); });
  const remove = async (ids, what) => {
    const ok = await confirmSheet({ title: `Delete ${what}?`, message: 'It comes out of your diary. Anything you’ve already logged stays on your invoices.', confirmLabel: 'Delete', danger: true });
    if (!ok) return;
    state.bookings = state.bookings.filter(x => !ids.includes(x.id));
    persist();
    render({ keepScroll: true });
    toast(ids.length > 1 ? `${plural(ids.length, 'booking')} deleted` : 'Booking deleted');
  };
  $('#b-delete')?.addEventListener('click', () => remove([booking.id], 'this booking'));
  $('#b-delete-series')?.addEventListener('click', () => remove([booking.id, ...series.map(x => x.id)], `${plural(series.length + 1, 'booking')}`));
}

// ---------------------------------------------------------------------------------------------
// Year-end pack: everything your accountant needs for a year, in one go

const pounds = pence => ((Number(pence) || 0) / 100).toFixed(2);

/** All the year's receipt photos as one PDF file, or null if there are none. */
async function receiptsPdfFile(year, range) {
  const items = [];
  for (const e of year.list.filter(x => x.receipt)) {
    const blob = await getFile(e.receipt.id);
    if (!blob) continue;
    items.push({
      caption: `${fmtDateUK(e.date)}   ${e.description || e.category}   ${moneyPence(expensePence(e))}`,
      sub: [e.category, clientById(e.clientId)?.name, e.vat ? `VAT ${moneyPence(expenseVatPence(e))}` : ''].filter(Boolean).join(' · '),
      image: { dataUrl: await blobToDataUrl(blob), width: e.receipt.width, height: e.receipt.height },
    });
  }
  if (!items.length) return null;
  const title = `Receipts ${range.label}`;
  const doc = renderReceipts(items, { title });
  return new File([toPdf(doc, { title, author: state.profile.businessName || state.profile.yourName || '' })], `${title.replace(/[/\\]/g, '-')}.pdf`, { type: 'application/pdf' });
}

async function buildYearPack(range) {
  toast('Putting your year-end pack together…');
  const label = range.label.replace(/[/\\]/g, '-');
  const author = state.profile.businessName || state.profile.yourName || '';
  const clientName = id => clientById(id)?.name || '';
  const vehicle = state.settings.mileage?.vehicle || 'car';
  const sm = summarise(state, range);
  const miles = mileageForRange(state.trips, range, vehicle);
  const ex = expensesYear(state.expenses, range);
  const csv = (text, name) => new File([text], `${name} ${label}.csv`, { type: 'text/csv' });
  const files = [csv(csvFrom([
    ['Year', range.label], ['From', fmtDateUK(range.start)], ['To', fmtDateUK(range.end)], ['Made on', fmtDateUK(todayISO())], [],
    ['Invoices sent', sm.count], ['Credit notes', sm.creditCount],
    ['Invoiced, after credit notes (£)', pounds(sm.invoiced)], ['  of which VAT (£)', pounds(sm.vat)], ['  before VAT (£)', pounds(sm.net)],
    ['Received in the year (£)', pounds(sm.received)], ['Still owed today (£)', pounds(sm.unpaid)], ['Days worked', fmtQty(sm.days)], [],
    ['Business miles', fmtQty(miles.miles)], ['Mileage allowance at HMRC rates (£)', pounds(miles.pence)], [],
    ['Expenses (£)', pounds(ex.total)], ['VAT on expenses (£)', pounds(ex.vat)], ['Receipt photos', `${ex.withReceipt} of ${ex.count}`],
  ]), 'Year summary'), csv(invoicesCsv(state, range), 'Invoices')];
  // Every invoice and credit note sent in the year, as one PDF.
  const sent = state.invoices
    .filter(i => i.status !== 'draft' && i.issueDate >= range.start && i.issueDate <= range.end)
    .sort((a, b) => a.issueDate.localeCompare(b.issueDate) || String(a.number).localeCompare(String(b.number), 'en-GB', { numeric: true }));
  if (sent.length) {
    const docs = sent.map(inv => renderInvoice(buildViewModel(inv, state), inv.template || state.settings.template));
    files.push(new File([toPdf(docs, { title: `Invoices ${range.label}`, author })], `Invoices ${label}.pdf`, { type: 'application/pdf' }));
  }
  if (miles.count) files.push(csv(mileageCsv(miles, clientName), 'Mileage'));
  if (ex.count) files.push(csv(expensesCsv(ex, { clientName, invoiceNumber: id => invoiceById(id)?.number || '' }), 'Expenses'));
  const receipts = ex.withReceipt ? await receiptsPdfFile(ex, range) : null;
  if (receipts) files.push(receipts);
  hideToast();
  const invoiceCount = sent.filter(i => !isCredit(i)).length, creditCount = sent.length - invoiceCount;
  const parts = ['a summary', `${plural(invoiceCount, 'invoice')}${creditCount ? ` and ${plural(creditCount, 'credit note')}` : ''}`];
  if (miles.count) parts.push('your mileage log');
  if (ex.count) parts.push('expenses');
  if (receipts) parts.push('receipt photos');
  offerFile(files, {
    title: 'Year-end pack',
    note: `${range.label}: ${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}. Send them to your accountant, or save them to Files.`,
  });
}
const yearPackRow = range => html`<button type="button" class="row action" data-year-pack="${range.start}">${icon('statement')}<span class="row-main"><span class="row-title">Year-end pack for ${range.label}</span><span class="row-sub">Everything in one go: summary, invoices, mileage, expenses and receipts</span></span></button>`;

function NotFoundView() {
  return {
    title: 'Not found',
    left: backLink('invoices', 'Invoices'),
    body: html`<div class="empty"><h2>This doesn’t exist any more</h2><p>It may have been deleted.</p><a class="btn primary" href="#/invoices">Go to invoices</a></div>`,
  };
}

// ---------------------------------------------------------------------------------------------
// Backup, restore, example data

function canShare(file) {
  try { return !!(navigator.canShare && navigator.canShare({ files: [file] })); } catch { return false; }
}
function downloadFile(file) {
  const url = URL.createObjectURL(file);
  const a = document.createElement('a');
  a.href = url;
  a.download = file.name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

async function exportBackup() {
  const name = `invoices-backup-${todayISO()}.json`;
  const noted = () => {
    state.meta.lastBackupAt = Date.now();
    persist();
    render({ keepScroll: true });
    toast('Backup saved');
  };
  const receiptIds = state.expenses.map(e => e.receipt?.id).filter(Boolean);
  if (!receiptIds.length) {
    // Nothing to gather first, so the share sheet can open straight from the tap.
    const file = new File([makeBackup(state)], name, { type: 'application/json' });
    if (canShare(file)) {
      try { await navigator.share({ files: [file] }); } catch (err) { if (err?.name === 'AbortError') return; downloadFile(file); }
    } else {
      downloadFile(file);
    }
    noted();
    return;
  }
  // Receipt photos go into the backup too. Gathering them takes a moment, so the file is offered once it's ready.
  toast('Getting your receipt photos ready…');
  const stored = await allFiles();
  const files = {};
  for (const id of receiptIds) if (stored[id]) files[id] = await blobToDataUrl(stored[id]);
  const file = new File([makeBackup(state, files)], name, { type: 'application/json' });
  hideToast();
  offerFile(file, { title: 'Backup ready', note: `Everything on this phone, with ${plural(Object.keys(files).length, 'receipt photo')}. Save it to Files or iCloud Drive.`, onDone: noted });
}

async function restoreBackup(file) {
  let result;
  try {
    result = readBackup(await file.text());
  } catch (err) {
    toast(err.message || 'That file couldn’t be read.');
    return;
  }
  const r = result.state;
  const when = result.exportedAt ? ` from ${fmtDate(toISO(new Date(result.exportedAt)))}` : '';
  const photos = Object.keys(result.files || {}).length;
  const ok = await confirmSheet({
    title: 'Restore this backup?',
    message: `The backup${when} has ${plural(r.clients.length, 'client')} and ${plural(r.invoices.length, 'invoice')}${photos ? ` and ${plural(photos, 'receipt photo')}` : ''}. Everything on this phone now will be replaced.`,
    confirmLabel: 'Replace and restore',
    danger: true,
  });
  if (!ok) return;
  try {
    await clearFiles();
    for (const [id, dataUrl] of Object.entries(result.files || {})) {
      const blob = dataUrlToBlob(dataUrl);
      if (blob) await putFile(id, blob);
    }
  } catch (err) {
    toast(`Receipt photos couldn’t be restored: ${err.message || 'storage is unavailable'}`);
  }
  receiptUrls.clear();
  state = r;
  flush();
  navigate('invoices');
  toast('Backup restored');
}

function loadExample() {
  state = exampleState();
  flush();
  navigate('invoices');
}
async function clearExample() {
  const ok = await confirmSheet({ title: 'Clear the example data?', message: 'You’ll start with an empty app, ready for your own details.', confirmLabel: 'Clear example data' });
  if (!ok) return;
  const { lock } = state.settings, { pin, passkey, hideInstallHint } = state.meta;
  state = defaultState();
  Object.assign(state.settings, { lock }); // keep a lock you've already set
  Object.assign(state.meta, { pin, passkey, hideInstallHint });
  await clearFiles();
  receiptUrls.clear();
  flush();
  navigate('invoices');
}
async function wipeAll() {
  const ok = await confirmSheet({
    title: 'Delete all data?',
    message: 'This removes your details, bank accounts, clients, invoices, mileage, expenses and receipt photos from this phone, and can’t be undone. Make a backup first if you might need them.',
    confirmLabel: 'Delete everything',
    danger: true,
  });
  if (!ok) return;
  state = defaultState();
  await clearFiles();
  receiptUrls.clear();
  flush();
  navigate('invoices');
  toast('All data deleted');
}

// ---------------------------------------------------------------------------------------------
// Sheets, confirmations and toasts

const sheetRoot = document.getElementById('sheet-root');
let sheetState = null;

function openSheet(content, { label = '', onClose = null } = {}) {
  closeSheet();
  sheetRoot.innerHTML = html`<div class="sheet-backdrop" data-close></div><div class="sheet" role="dialog" aria-modal="true" aria-label="${label}"><div class="sheet-grip" aria-hidden="true"></div>${content}</div>`.s;
  sheetRoot.hidden = false;
  document.body.classList.add('sheet-open');
  const el = sheetRoot.querySelector('.sheet');
  const onClick = e => { if (e.target.closest('[data-close]')) closeSheet(); };
  const onKey = e => { if (e.key === 'Escape') closeSheet(); };
  sheetRoot.addEventListener('click', onClick);
  document.addEventListener('keydown', onKey);
  sheetState = { onClick, onKey, onClose };
  return { el };
}
function closeSheet() {
  if (!sheetState) return;
  const { onClick, onKey, onClose } = sheetState;
  sheetState = null;
  sheetRoot.removeEventListener('click', onClick);
  document.removeEventListener('keydown', onKey);
  sheetRoot.innerHTML = '';
  sheetRoot.hidden = true;
  document.body.classList.remove('sheet-open');
  onClose?.();
}
function confirmSheet({ title, message = '', confirmLabel = 'OK', cancelLabel = 'Cancel', danger = false }) {
  return new Promise(resolve => {
    let settled = false;
    const done = value => {
      if (settled) return;
      settled = true;
      resolve(value);
      closeSheet();
    };
    const { el } = openSheet(html`<div class="confirm">
      <h2>${title}</h2>${message ? html`<p>${message}</p>` : ''}
      <div class="confirm-actions">
        <button type="button" class="btn ${danger ? 'danger-fill' : 'primary'} block" data-yes>${confirmLabel}</button>
        <button type="button" class="btn block" data-no>${cancelLabel}</button>
      </div></div>`, { label: title, onClose: () => done(false) });
    el.querySelector('[data-yes]').addEventListener('click', () => done(true));
    el.querySelector('[data-no]').addEventListener('click', () => done(false));
  });
}

const toastEl = document.getElementById('toast');
let toastTimer = 0;
function toast(message, action = null) {
  toastEl.innerHTML = html`<span>${message}</span>${action ? html`<button type="button">${action.label}</button>` : ''}`.s;
  toastEl.hidden = false;
  toastEl.classList.toggle('above-bar', !!document.querySelector('.tabbar, .actionbar'));
  if (action) toastEl.querySelector('button').addEventListener('click', () => { hideToast(); action.run(); });
  clearTimeout(toastTimer);
  toastTimer = setTimeout(hideToast, action ? 6500 : 2800);
}
function hideToast() {
  toastEl.hidden = true;
  toastEl.innerHTML = '';
}

// ---------------------------------------------------------------------------------------------
// Start

state.invoices.forEach(freshenDates); // drafts built up day by day are dated today until they're sent
if (lockOn()) showLock();
render();

// Offline support. Skipped on localhost while developing so edits show up straight away (add ?sw to test it).
const devHost = ['localhost', '127.0.0.1'].includes(location.hostname) && !location.search.includes('sw');
if ('serviceWorker' in navigator && window.isSecureContext && !devHost) {
  const updating = !!navigator.serviceWorker.controller; // an older version is running, so this is an update
  navigator.serviceWorker.register('sw.js').catch(err => console.warn('Offline support unavailable', err));
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (updating) toast('A new version of the app is ready', { label: 'Reload', run: () => { flush(); location.reload(); } });
  });
}
