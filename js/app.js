// Invoices: a phone-first app for day-rate invoicing.
// Everything is stored on this device (localStorage). PDFs are made on the device and shared with the share sheet.

import { loadState, saveState, defaultState, exampleState, uid, makeBackup, readBackup, ACCENTS } from './store.js';
import {
  money, moneyPence, moneyWhole, parseAmount, fmtQty, numInput, plural,
  fmtDate, todayISO, addDaysISO, diffDays, toISO, parseISO, MONTHS, MONTHS_LONG, WEEKDAYS,
  taxYearStart, taxYearLabel, formatSortCode, formatVatNumber, escapeHtml,
} from './format.js';
import {
  calcTotals, statusOf, buildViewModel, formatNumber, bumpNumberAfter, sortLines, snapshotFor, linePence, STATUS_LABELS,
} from './invoice.js';
import { renderInvoice, TEMPLATE_LIST, templateName } from './templates.js';
import { toPdf, toSvg } from './pdf.js';

const VERSION = '1.1.0';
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
};
function icon(name, cls = '') {
  return raw(`<svg class="icon${cls ? ` ${cls}` : ''}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name] || ''}</svg>`);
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
function templateOptions(selected, defaultLabel) {
  return [
    html`<option value=""${attr('selected', !selected)}>${defaultLabel}</option>`,
    ...TEMPLATE_LIST.map(t => html`<option value="${t.id}"${attr('selected', selected === t.id)}>${t.name}</option>`),
  ];
}
function setPath(obj, path, value) {
  const keys = path.split('.');
  let o = obj;
  for (const k of keys.slice(0, -1)) o = o[k];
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
  if (a === 'invoice' && b) return DetailView(b);
  if (a === 'clients') return ClientsView();
  if (a === 'client' && b) return ClientView(b === 'new' ? null : b, params);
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
  const tabs = [['invoices', 'Invoices'], ['clients', 'Clients'], ['settings', 'Settings']];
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
    status: statusOf(inv, today),
    totals: calcTotals(inv),
    clientName: inv.snapshot?.client?.name || clientById(inv.clientId)?.name || '',
  }));
  items.sort((a, b) => (b.inv.issueDate || '').localeCompare(a.inv.issueDate || '')
    || String(b.inv.number).localeCompare(String(a.inv.number), 'en-GB', { numeric: true }));

  const inCurrency = items.filter(x => (x.inv.currency || cur) === cur);
  const sum = list => list.reduce((s, x) => s + x.totals.total, 0);
  const isUnpaid = x => x.status === 'sent' || x.status === 'overdue';
  const unpaid = inCurrency.filter(isUnpaid);
  const overdue = inCurrency.filter(x => x.status === 'overdue');
  const tyStart = taxYearStart(today);
  const paid = inCurrency.filter(x => x.status === 'paid' && (x.inv.paidDate || '') >= tyStart);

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
    ${setupCard()}
    ${backupReminder()}
    ${items.length ? html`
      <section class="summary" aria-label="Totals">
        <div class="tile"><span class="tile-k">Unpaid</span><span class="tile-v">${moneyWhole(sum(unpaid), cur)}</span><span class="tile-s">${plural(unpaid.length, 'invoice')}</span></div>
        <div class="tile${overdue.length ? ' alert' : ''}"><span class="tile-k">Overdue</span><span class="tile-v">${moneyWhole(sum(overdue), cur)}</span><span class="tile-s">${plural(overdue.length, 'invoice')}</span></div>
        <div class="tile"><span class="tile-k">Paid ${taxYearLabel(tyStart)}</span><span class="tile-v">${moneyWhole(sum(paid), cur)}</span><span class="tile-s">this tax year</span></div>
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

function invoiceRow({ inv, status, totals, clientName }) {
  const cur = inv.currency || state.settings.currency;
  const when = status === 'paid' ? `Paid ${fmtDate(inv.paidDate)}`
    : status === 'overdue' ? `${plural(diffDays(inv.dueDate, todayISO()), 'day')} overdue`
    : status === 'sent' ? `Due ${fmtDate(inv.dueDate)}`
    : fmtDate(inv.issueDate);
  return html`<a class="row inv-row" href="#/invoice/${inv.id}">
    <span class="row-main"><span class="row-title">${clientName || 'No client chosen'}</span><span class="row-sub">${[inv.number, when].filter(Boolean).join(' · ')}</span></span>
    <span class="inv-side"><span class="inv-amount">${moneyPence(totals.total, cur)}</span>${chip(status)}</span>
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
      <div class="callout-body"><p>This invoice has been ${inv.status === 'paid' ? 'paid' : 'sent'}, so it keeps the details it was sent with, even if you change them in Settings.</p>
      <button type="button" class="link-btn" id="refresh-details">Use my current details instead</button></div>
    </aside>` : ''}
    <section class="group">
      <label class="field"><span class="field-label">Client</span>
        <select id="f-client">
          ${!inv.clientId ? html`<option value="" selected disabled>Choose a client</option>` : ''}
          ${clients.map(c => html`<option value="${c.id}"${attr('selected', c.id === inv.clientId)}>${c.name}</option>`)}
          <option value="__new">＋ Add a new client…</option>
        </select>
      </label>
    </section>

    <section class="group">
      <div class="field-row">
        <label class="field"><span class="field-label">Invoice number</span><input id="f-number" value="${inv.number}" autocomplete="off" autocapitalize="characters" spellcheck="false"></label>
        <label class="field"><span class="field-label">Reference / PO</span><input id="f-ref" value="${inv.reference || ''}" placeholder="Optional" autocomplete="off"></label>
      </div>
      <div class="field-row">
        <label class="field"><span class="field-label">Invoice date</span><input type="date" id="f-issue" value="${inv.issueDate}"></label>
        <label class="field"><span class="field-label">Due date</span><input type="date" id="f-due" value="${inv.dueDate}"></label>
      </div>
      <p class="field-note" id="terms-note">${termsNote(inv)}</p>
    </section>
    <p class="warn-note" id="number-warn"${attr('hidden', !numberTaken(inv))}>Another invoice already uses this number.</p>

    <div class="section-head"><h2>Work</h2><span id="work-summary"></span></div>
    <section class="group lines" id="lines"></section>
    <div class="btn-pair">
      <button type="button" class="btn tinted" id="add-days">${icon('calendar')}Add days</button>
      <button type="button" class="btn tinted" id="add-item">${icon('plus')}Add item</button>
    </div>
    <section class="group totals" id="totals"></section>

    <h2 class="section-title">On the invoice</h2>
    <section class="group">
      ${showVat ? toggleRow('f-vat', `Charge VAT at ${fmtQty(Number(inv.vatRate) || Number(s.vatRate) || 20)}%`, Number(inv.vatRate) > 0) : ''}
      ${toggleRow('f-itemise', 'List each day on its own line', inv.itemise !== false, 'Off: days at the same rate become one line with their dates listed.')}
      <label class="field"><span class="field-label">Template</span><select id="f-template">${templateOptions(inv.template, `Default (${templateName(s.template)})`)}</select></label>
      ${state.banks.length > 1 ? html`<label class="field"><span class="field-label">Bank account</span><select id="f-bank">
        <option value=""${attr('selected', !inv.bankId)}>Default account</option>
        ${state.banks.map(b => html`<option value="${b.id}"${attr('selected', b.id === inv.bankId)}>${b.label || b.bankName || b.accountName}</option>`)}
      </select></label>` : ''}
      <label class="field"><span class="field-label">Notes</span><textarea id="f-notes" rows="2" placeholder="e.g. Thank you for your business.">${inv.notes || ''}</textarea></label>
    </section>
    ${saved ? html`<button type="button" class="btn plain danger block" id="delete">${icon('trash')}Delete invoice</button>` : ''}`;

  return {
    title: saved ? `Edit ${inv.number}` : 'New invoice',
    left: saved ? backLink(`invoice/${inv.id}`, 'Invoice') : backLink('invoices', 'Invoices'),
    body,
    footer: html`<button type="button" class="btn primary" id="go-preview">Preview invoice</button>`,
    mount(view, root) {
      const $ = sel => root.querySelector(sel);
      const linesEl = $('#lines');
      const drawLines = () => {
        linesEl.innerHTML = linesHtml(inv, cur).s;
        $('#work-summary').textContent = workSummary(inv);
      };
      const drawTotals = () => { $('#totals').innerHTML = totalsHtml(inv, cur).s; };
      drawLines();
      drawTotals();

      $('#refresh-details')?.addEventListener('click', () => {
        inv.snapshot = snapshotFor(inv, state);
        save();
        toast('Updated to your current details');
      });
      $('#f-client').addEventListener('change', e => {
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
        bumpNumberAfter(s, inv.number);
        persist();
      });
      $('#f-ref').addEventListener('input', e => { inv.reference = e.target.value; save(); });
      $('#f-issue').addEventListener('change', e => {
        if (!e.target.value) { e.target.value = inv.issueDate; return; }
        inv.issueDate = e.target.value;
        inv.dueDate = addDaysISO(inv.issueDate, inv.termsDays ?? s.termsDays);
        $('#f-due').value = inv.dueDate;
        $('#terms-note').textContent = termsNote(inv);
        save();
      });
      $('#f-due').addEventListener('change', e => {
        if (!e.target.value) { e.target.value = inv.dueDate; return; }
        inv.dueDate = e.target.value;
        inv.termsDays = Math.max(0, diffDays(inv.issueDate, inv.dueDate));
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
        drawTotals();
        save();
      });
      $('#add-days').addEventListener('click', () => openDaysSheet(inv, () => {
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
      $('#f-template').addEventListener('change', e => { inv.template = e.target.value || null; save(); });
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
  return d <= 0 ? 'Payment due on receipt' : `Payment due within ${plural(d, 'day')}`;
}
function workSummary(inv) {
  const t = calcTotals(inv);
  const items = inv.lines.filter(l => !l.date).length;
  return [t.days ? plural(t.days, 'day') : '', items ? plural(items, 'other item') : ''].filter(Boolean).join(' + ');
}
function linesHtml(inv, cur) {
  if (!inv.lines.length) {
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
      <span class="line-desc"><span class="line-desc-text">${l.description || 'No description'}</span><span class="line-sub">${lineSub(l, cur)}</span></span>
      <span class="line-amount">${moneyPence(linePence(l), cur)}</span>
    </button>
    ${open ? html`<div class="line-editor">
      <div class="field-row">
        <label class="field"><span class="field-label">Date</span><input type="date" data-f="date" value="${l.date || ''}"></label>
        <label class="field"><span class="field-label">${l.date ? 'Days' : isMileage(l) ? 'Miles' : 'Quantity'}</span><input data-f="qty" inputmode="decimal" value="${fmtQty(l.qty)}" autocomplete="off"></label>
      </div>
      <label class="field"><span class="field-label">Description</span><input data-f="description" value="${l.description || ''}" autocomplete="off" placeholder="e.g. Mileage, parking, materials"></label>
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
  el.querySelector('.line-desc-text').textContent = l.description || 'No description';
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

// Calendar sheet for picking the days worked.
function openDaysSheet(inv, onAdd) {
  const client = clientById(inv.clientId);
  const cur = inv.currency || state.settings.currency;
  const existing = new Set(inv.lines.filter(l => l.date).map(l => l.date));
  const anchor = parseISO([...existing].sort().pop() || todayISO());
  let year = anchor.getFullYear();
  let month = anchor.getMonth();
  const picked = new Set();
  let qty = 1;

  const { el } = openSheet(html`
    <div class="sheet-head"><button type="button" class="link-btn" data-close>Cancel</button><h2>Add days worked</h2><span></span></div>
    ${client ? '' : html`<p class="sheet-note">Tip: choose the client first and their day rate fills in for you.</p>`}
    <div class="cal" id="cal"></div>
    <section class="group">
      <div class="field-row">
        <label class="field"><span class="field-label">Day rate (${currencySymbol(cur)})</span><input id="d-rate" inputmode="decimal" value="${numInput(client?.dayRate ?? '')}" placeholder="0.00" autocomplete="off"></label>
        <div class="field"><span class="field-label">Each day is</span>
          <div class="seg" id="d-len" role="group" aria-label="Day length"><button type="button" data-len="1" aria-pressed="true">Full day</button><button type="button" data-len="0.5" aria-pressed="false">Half</button></div>
        </div>
      </div>
      <label class="field"><span class="field-label">Description</span><input id="d-desc" value="${client?.description || state.settings.defaultDescription || 'Day rate'}" autocomplete="off"></label>
    </section>
    <button type="button" class="btn primary block" id="d-add" disabled>Pick days on the calendar</button>
  `, { label: 'Add days worked' });

  const cal = el.querySelector('#cal');
  const addBtn = el.querySelector('#d-add');
  const draw = () => {
    cal.innerHTML = calendarHtml(year, month, picked, existing).s;
    const n = picked.size;
    addBtn.disabled = n === 0;
    addBtn.textContent = n ? `Add ${plural(n, qty === 1 ? 'day' : 'half day', qty === 1 ? 'days' : 'half days')}` : 'Pick days on the calendar';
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
  el.querySelector('#d-len').addEventListener('click', e => {
    const b = e.target.closest('[data-len]');
    if (!b) return;
    qty = Number(b.dataset.len);
    el.querySelectorAll('#d-len [data-len]').forEach(x => x.setAttribute('aria-pressed', String(x === b)));
    draw();
  });
  addBtn.addEventListener('click', () => {
    const rate = parseAmount(el.querySelector('#d-rate').value);
    const description = el.querySelector('#d-desc').value.trim() || 'Day rate';
    const dates = [...picked].sort();
    for (const date of dates) inv.lines.push({ id: uid(), date, description, qty, rate });
    closeSheet();
    onAdd();
    toast(`Added ${qty === 1 ? plural(dates.length, 'day') : plural(dates.length, 'half day', 'half days')}`);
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

function DetailView(id) {
  const inv = invoiceById(id);
  if (!inv) return NotFoundView();
  const status = statusOf(inv);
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
  if (!inv.clientId && !inv.snapshot) issues.push(['Choose a client for this invoice.', `invoice/${inv.id}/edit`, 'Edit']);
  if (!inv.lines.length) issues.push(['Add the days you worked.', `invoice/${inv.id}/edit`, 'Edit']);
  if (!state.profile.businessName && !state.profile.yourName) issues.push(['Add your name or business name.', 'settings?section=details', 'Settings']);
  if (!vm.bank.length) issues.push(['Add your bank details so the client knows where to pay.', 'settings?section=bank', 'Add']);
  const sharable = canShare(new File(['x'], 'x.pdf', { type: 'application/pdf' }));

  const body = html`
    <div class="status-strip">${chip(status)}<span>${statusLine(inv, status)}</span></div>
    ${issues.map(([msg, path, label]) => html`<a class="callout warn" href="#/${path}"><span class="callout-icon">${icon('warn')}</span><span class="callout-body">${msg}</span><span class="callout-link">${label}</span></a>`)}
    <div class="seg tpl-seg" role="group" aria-label="Template">${TEMPLATE_LIST.map(t => html`<button type="button" data-template="${t.id}" aria-pressed="${String(t.id === templateId)}">${t.name}</button>`)}</div>
    ${pages.length ? html`<div class="pages" id="pages">${pages.map(svg => html`<div class="page-frame">${raw(svg)}</div>`)}</div>
      <p class="hint">${fitNote}</p>`
      : html`<p class="error-note">This invoice couldn’t be drawn. Try editing it, or pick another template.</p>`}
    <h2 class="section-title">Status</h2>
    <section class="group">${statusActions(status)}</section>
    <section class="group">
      <button type="button" class="row action" id="duplicate">${icon('copy')}<span class="row-main"><span class="row-title">Duplicate invoice</span></span></button>
      <button type="button" class="row action danger" id="delete">${icon('trash')}<span class="row-main"><span class="row-title">Delete invoice</span></span></button>
    </section>`;

  return {
    title: inv.number || 'Invoice',
    left: backLink('invoices', 'Invoices'),
    right: html`<a class="appbar-btn" href="#/invoice/${inv.id}/edit">Edit</a>`,
    body,
    footer: html`<button type="button" class="btn primary" id="share"${attr('disabled', !pdf)}>${icon(sharable ? 'share' : 'download')}${sharable ? 'Share PDF' : 'Download PDF'}</button>`,
    mount(view, root) {
      const $ = sel => root.querySelector(sel);
      view.querySelectorAll('[data-template]').forEach(b => b.addEventListener('click', () => {
        inv.template = b.dataset.template;
        touch(inv);
        persist();
        render({ keepScroll: true });
      }));
      $('#pages')?.addEventListener('click', e => e.currentTarget.classList.toggle('zoomed'));
      $('#share').addEventListener('click', async () => {
        if (!pdf) return;
        const file = new File([pdf.bytes], pdf.name, { type: 'application/pdf' });
        if (canShare(file)) {
          try {
            await navigator.share({ files: [file] });
          } catch (err) {
            if (err?.name === 'AbortError') return;
            downloadFile(file);
          }
        } else {
          downloadFile(file);
        }
        if (inv.status === 'draft') {
          toast('Sent it to the client?', { label: 'Mark as sent', run: () => { setStatus(inv, 'sent'); render({ keepScroll: true }); toast('Marked as sent'); } });
        }
      });
      $('#mark-sent')?.addEventListener('click', () => { setStatus(inv, 'sent'); render({ keepScroll: true }); toast('Marked as sent'); });
      $('#mark-paid')?.addEventListener('click', () => openPaidSheet(inv));
      $('#mark-draft')?.addEventListener('click', () => { setStatus(inv, 'draft'); render({ keepScroll: true }); toast('Moved back to draft'); });
      $('#mark-unpaid')?.addEventListener('click', () => { setStatus(inv, 'sent'); render({ keepScroll: true }); toast('Marked as unpaid'); });
      $('#duplicate').addEventListener('click', () => duplicateInvoice(inv));
      $('#delete').addEventListener('click', () => deleteInvoice(inv));
    },
  };
}

function statusLine(inv, status) {
  if (status === 'draft') return 'Not sent yet';
  if (status === 'paid') return `on ${fmtDate(inv.paidDate)}`;
  const d = diffDays(todayISO(), inv.dueDate);
  if (status === 'overdue') return `by ${plural(-d, 'day')} (was due ${fmtDate(inv.dueDate)})`;
  return d === 0 ? 'Due today' : `Due ${fmtDate(inv.dueDate)}, in ${plural(d, 'day')}`;
}
function statusActions(status) {
  const rows = [];
  if (status === 'draft') rows.push(['mark-sent', 'send', 'Mark as sent', 'Tracks the due date and shows it in Unpaid']);
  if (status === 'sent' || status === 'overdue') {
    rows.push(['mark-paid', 'paid', 'Mark as paid', '']);
    rows.push(['mark-draft', 'undo', 'Move back to draft', '']);
  }
  if (status === 'paid') rows.push(['mark-unpaid', 'undo', 'Mark as unpaid', '']);
  return rows.map(([id, ic, title, sub]) => html`<button type="button" class="row action" id="${id}">${icon(ic)}<span class="row-main"><span class="row-title">${title}</span>${sub ? html`<span class="row-sub">${sub}</span>` : ''}</span></button>`);
}

function setStatus(inv, status, date = todayISO()) {
  if (status === 'draft') {
    Object.assign(inv, { status: 'draft', snapshot: null, sentDate: null, paidDate: null });
  } else {
    if (!inv.snapshot) inv.snapshot = snapshotFor(inv, state);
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
  });
  copy.lines = copy.lines.map(l => ({ ...l, id: uid() }));
  state.invoices.push(copy);
  bumpNumberAfter(s, copy.number);
  persist();
  navigate(`invoice/${copy.id}/edit`);
  toast('Copied. Check the dates before you send it.');
}

async function deleteInvoice(inv) {
  const ok = await confirmSheet({
    title: `Delete ${inv.number || 'this invoice'}?`,
    message: 'It will be removed from this phone. This can’t be undone.',
    confirmLabel: 'Delete invoice',
    danger: true,
  });
  if (!ok) return;
  state.invoices = state.invoices.filter(i => i.id !== inv.id);
  const s = state.settings;
  // Give the number back if it was the latest one, so there's no gap.
  if (inv.number === formatNumber(s, s.nextNumber - 1) && !state.invoices.some(i => i.number === inv.number)) s.nextNumber -= 1;
  persist();
  navigate('invoices');
  toast('Invoice deleted');
}

// ---------------------------------------------------------------------------------------------
// Clients

function ClientsView() {
  const cur = state.settings.currency;
  const today = todayISO();
  const clients = sortedClients();
  const body = clients.length ? html`<section class="group">${clients.map(c => {
    const owed = state.invoices
      .filter(i => i.clientId === c.id && ['sent', 'overdue'].includes(statusOf(i, today)))
      .reduce((sum, i) => sum + calcTotals(i).total, 0);
    const sub = [c.dayRate ? `${money(c.dayRate, cur)} a day` : '', termsLabel(c.termsDays ?? state.settings.termsDays), templateName(c.template || state.settings.template)].filter(Boolean).join(' · ');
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
    id: uid(), name: '', contactName: '', email: '', address: '', dayRate: '',
    description: s.defaultDescription || 'Day rate', termsDays: null, template: '', bankId: null,
    chargeVat: true, reference: '', notes: '',
  };
  const ret = params.get('return');
  const invoiceCount = existing ? state.invoices.filter(i => i.clientId === c.id).length : 0;

  const body = html`
    <section class="group">
      <label class="field"><span class="field-label">Client or company name</span><input id="c-name" value="${c.name}" autocomplete="off" placeholder="e.g. Harbour & Lane Ltd"></label>
      <label class="field"><span class="field-label">Contact or department</span><input id="c-contact" value="${c.contactName || ''}" autocomplete="off" placeholder="e.g. Accounts Payable"></label>
      <label class="field"><span class="field-label">Email for invoices</span><input id="c-email" type="email" inputmode="email" autocapitalize="off" spellcheck="false" value="${c.email || ''}" autocomplete="off" placeholder="Optional"></label>
      <label class="field"><span class="field-label">Address</span><textarea id="c-address" rows="3" placeholder="Street, town, postcode">${c.address || ''}</textarea></label>
    </section>

    <h2 class="section-title">Rate and terms</h2>
    <section class="group">
      <div class="field-row">
        <label class="field"><span class="field-label">Day rate (${currencySymbol(s.currency)})</span><input id="c-rate" inputmode="decimal" value="${numInput(c.dayRate)}" autocomplete="off" placeholder="0.00"></label>
        <label class="field"><span class="field-label">Payment terms</span><select id="c-terms">${termsOptions(c.termsDays, true)}</select></label>
      </div>
      <label class="field"><span class="field-label">Line description</span><input id="c-desc" value="${c.description || ''}" autocomplete="off" placeholder="Day rate"></label>
      ${s.vatRegistered ? toggleRow('c-vat', 'Charge VAT', c.chargeVat !== false) : ''}
    </section>

    <h2 class="section-title">Invoice defaults</h2>
    <section class="group">
      <label class="field"><span class="field-label">Template</span><select id="c-template">${templateOptions(c.template, `Default (${templateName(s.template)})`)}</select></label>
      ${state.banks.length > 1 ? html`<label class="field"><span class="field-label">Bank account</span><select id="c-bank">
        <option value=""${attr('selected', !c.bankId)}>Default account</option>
        ${state.banks.map(b => html`<option value="${b.id}"${attr('selected', b.id === c.bankId)}>${b.label || b.bankName || b.accountName}</option>`)}
      </select></label>` : ''}
      <label class="field"><span class="field-label">Reference / PO number</span><input id="c-ref" value="${c.reference || ''}" autocomplete="off" placeholder="Optional, added to new invoices"></label>
      <label class="field"><span class="field-label">Notes for this client</span><textarea id="c-notes" rows="2" placeholder="Optional, replaces the default notes">${c.notes || ''}</textarea></label>
    </section>
    ${existing ? html`
      <a class="btn tinted block" href="#/invoice/new?client=${c.id}">${icon('plus')}New invoice for this client</a>
      <button type="button" class="btn plain danger block" id="c-delete">${icon('trash')}Delete client</button>
      ${invoiceCount ? html`<p class="hint">${plural(invoiceCount, 'invoice')} for this client. A client with invoices can’t be deleted.</p>` : ''}` : ''}`;

  return {
    title: existing ? c.name : 'New client',
    left: ret ? backLink(`invoice/${ret}/edit`, 'Invoice') : backLink('clients', 'Clients'),
    body,
    footer: html`<button type="button" class="btn primary" id="c-save">${existing ? 'Save changes' : 'Save client'}</button>`,
    mount(view, root) {
      const $ = sel => root.querySelector(sel);
      $('#c-save').addEventListener('click', () => {
        const name = $('#c-name').value.trim();
        if (!name) {
          $('#c-name').focus();
          toast('Add the client’s name first');
          return;
        }
        const terms = $('#c-terms').value;
        const rate = $('#c-rate').value.trim();
        Object.assign(c, {
          name,
          contactName: $('#c-contact').value.trim(),
          email: $('#c-email').value.trim(),
          address: $('#c-address').value.trim(),
          dayRate: rate === '' ? '' : parseAmount(rate),
          termsDays: terms === '' ? null : Number(terms),
          description: $('#c-desc').value.trim(),
          chargeVat: $('#c-vat') ? $('#c-vat').checked : c.chargeVat !== false,
          template: $('#c-template').value || '',
          bankId: $('#c-bank') ? ($('#c-bank').value || null) : c.bankId || null,
          reference: $('#c-ref').value.trim(),
          notes: $('#c-notes').value.trim(),
        });
        if (existing) Object.assign(existing, c); else state.clients.push(c);
        persist();
        if (ret && invoiceById(ret)) navigate(`invoice/${ret}/edit?client=${c.id}`);
        else navigate('clients');
        toast(existing ? 'Client saved' : 'Client added');
      });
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
      ${select('Default payment terms', 'settings.termsDays', termsOptions(s.termsDays, false), { kind: 'int' })}
      ${field('Default line description', 'settings.defaultDescription', s.defaultDescription, { placeholder: 'Day rate' })}
      ${textarea('Notes on every invoice', 'settings.notes', s.notes, { rows: 2, placeholder: 'e.g. Thank you for your business.' })}
      ${textarea('Terms (small print at the bottom)', 'settings.terms', s.terms, { rows: 3, placeholder: 'Optional' })}
      <div class="field-actions"><button type="button" class="btn tinted small" id="late-terms">Add UK late payment wording</button></div>
      ${toggleRow('s-itemise', 'List each day on its own line', s.itemiseDays !== false, 'Off: days at the same rate become one line with their dates listed.', 'settings.itemiseDays')}
    </section>

    <h2 class="section-title">Invoice style</h2>
    <p class="section-note">Used unless a client or invoice picks a different one.</p>
    <div class="tcards" id="tcards">${templateCards()}</div>
    <section class="group">
      <div class="row swatch-row">
        <span class="row-main"><span class="row-title">Colour</span></span>
        <div class="swatches" id="swatches">${swatchesHtml()}</div>
      </div>
    </section>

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
        if (path === 'settings.nextNumber') v = Math.max(1, v);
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
        const card = e.target.closest('[data-template]');
        if (!card) return;
        state.settings.template = card.dataset.template;
        persist();
        view.querySelectorAll('#tcards [data-template]').forEach(x => x.setAttribute('aria-pressed', String(x === card)));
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
function templateCards() {
  const vm = sampleViewModel();
  return TEMPLATE_LIST.map(t => html`<button type="button" class="tcard" data-template="${t.id}" aria-pressed="${String(state.settings.template === t.id)}">
    <span class="tcard-page">${raw(toSvg(renderInvoice(vm, t.id), 0))}</span>
    <span class="tcard-name">${t.name}</span>
  </button>`);
}
let cardsTimer = 0;
function refreshTemplateCards(view) {
  clearTimeout(cardsTimer);
  cardsTimer = setTimeout(() => {
    const el = view.querySelector('#tcards');
    if (el) el.innerHTML = html`${templateCards()}`.s;
  }, 250);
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
  const file = new File([makeBackup(state)], `invoices-backup-${todayISO()}.json`, { type: 'application/json' });
  if (canShare(file)) {
    try {
      await navigator.share({ files: [file] });
    } catch (err) {
      if (err?.name === 'AbortError') return;
      downloadFile(file);
    }
  } else {
    downloadFile(file);
  }
  state.meta.lastBackupAt = Date.now();
  persist();
  render({ keepScroll: true });
  toast('Backup saved');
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
  const ok = await confirmSheet({
    title: 'Restore this backup?',
    message: `The backup${when} has ${plural(r.clients.length, 'client')} and ${plural(r.invoices.length, 'invoice')}. Everything on this phone now will be replaced.`,
    confirmLabel: 'Replace and restore',
    danger: true,
  });
  if (!ok) return;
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
  state = defaultState();
  flush();
  navigate('invoices');
}
async function wipeAll() {
  const ok = await confirmSheet({
    title: 'Delete all data?',
    message: 'This removes your details, bank accounts, clients and invoices from this phone, and can’t be undone. Make a backup first if you might need them.',
    confirmLabel: 'Delete everything',
    danger: true,
  });
  if (!ok) return;
  state = defaultState();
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

render();

// Offline support. Skipped on localhost while developing so edits show up straight away (add ?sw to test it).
const devHost = ['localhost', '127.0.0.1'].includes(location.hostname) && !location.search.includes('sw');
if ('serviceWorker' in navigator && window.isSecureContext && !devHost) {
  navigator.serviceWorker.register('sw.js').catch(err => console.warn('Offline support unavailable', err));
}
