// loading-common.js - helpers shared by the floor pages (loading, jars, maintenance, qr-labels):
// pallet+crate text, review dialog (dry run), dry-run -> review -> commit flow (CONFIRM_REQUIRED aware),
// guided error explanations, busy/"Not sent - Retry" button handling, safe SVG import, small layout bits.
import { api } from '/js/api.js';
import * as ui from '/js/ui.js';

export const { el, icon } = ui;

/* ------------------------------------------------------------------ crates: pallets + loose, everywhere */
/** "2 pallets + 10 crates" (falls back to "130 crates" without a pallet size). */
export const crates = (n, cpp) => ui.fmtCrates(n, cpp);
/** Node: pallets+loose text plus the plain total in small grey when it adds information ("= 130"). */
export function cratesNode(n, cpp, { total = true } = {}) {
  const v = Math.round(ui.toNum(n));
  const showTotal = total && Number.isFinite(v) && ui.toNum(cpp) > 0 && v >= ui.toNum(cpp);
  return el('span.crates', {}, crates(n, cpp), showTotal ? el('small.muted', { text: ` (${ui.fmtNum(v, 0)})` }) : null);
}

export const ZONE_LABEL = {
  FG_READY: 'Ready stock', QC_QUARANTINE: 'QC quarantine', SCRAP_YARD: 'Scrap yard', JAR_EMPTY: 'Empty containers', JAR_CLEAN: 'Clean containers',
  CUSTOMER: 'At customer', RM_STORE: 'Raw store', BLOW_FLOOR: 'Blow floor',
};

/* ------------------------------------------------------------------ dates */
export const daysBetween = (fromYmd, toYmd) => Math.round((Date.parse(toYmd + 'T00:00:00Z') - Date.parse(fromYmd + 'T00:00:00Z')) / 86400000);
export function dueText(daysLeft) {
  const d = Math.round(ui.toNum(daysLeft));
  if (!Number.isFinite(d)) return '';
  if (d < 0) return `${-d} day${d === -1 ? '' : 's'} overdue`;
  if (d === 0) return 'due today';
  return `in ${d} day${d === 1 ? '' : 's'}`;
}

/* ------------------------------------------------------------------ safe SVG (server QR codes only) */
export function svgNode(markup) {
  try {
    const doc = new DOMParser().parseFromString(String(markup || ''), 'image/svg+xml');
    const root = doc.documentElement;
    if (!root || root.nodeName.toLowerCase() !== 'svg' || doc.querySelector('parsererror')) return null;
    root.querySelectorAll('script, foreignObject, iframe, object, embed').forEach((n) => n.remove());
    const walk = (n) => { for (const a of [...(n.attributes || [])]) if (/^on/i.test(a.name) || /javascript:/i.test(a.value)) n.removeAttribute(a.name); [...n.children].forEach(walk); };
    walk(root);
    // The server SVG has fixed width/height but no viewBox: scaled by CSS it would be CROPPED (unscannable label). Add the viewBox, let CSS size it.
    if (!root.getAttribute('viewBox')) {
      const w = parseFloat(root.getAttribute('width')), h = parseFloat(root.getAttribute('height'));
      if (w > 0 && h > 0) root.setAttribute('viewBox', `0 0 ${w} ${h}`);
    }
    root.removeAttribute('width'); root.removeAttribute('height');
    root.setAttribute('role', 'img'); root.setAttribute('aria-label', 'QR code');
    return document.importNode(root, true);
  } catch { return null; }
}

/* ------------------------------------------------------------------ review dialog (dry run result) */
/**
 * reviewDialog({title, intro, before:Node, effects, warnings, confirmText, cancelText, danger, unit, cpp})
 * Shows what will happen: one row per stock effect (friendly zone name, signed crates), warnings, optional extra nodes.
 * Resolves true only on the explicit confirm button.
 */
export function reviewDialog({ title = 'Review before saving', intro, before, after, effects = [], warnings = [], confirmText = 'Confirm', cancelText = 'Go back and edit', danger = false, unit = 'crates', emptyText = 'No stock changes.', mapEffects } = {}) {
  const rows = effects.filter((e) => e && (ui.toNum(e.delta) !== 0 || e.note)).map((e) => ({ ...e, zone: ZONE_LABEL[e.zone] || e.zone || '' })).map((e) => (mapEffects ? mapEffects(e) : e));
  return ui.reviewSheet({ title, intro, before, after, effects: rows, warnings, confirmText, cancelText, danger, unit, decimals: 0, emptyText });
}

/**
 * dryRunReview({path, body, review:{...reviewDialog opts}}) -> {ok:boolean, body:finalBody, dry}
 * dry_run -> (CONFIRM_REQUIRED dialog -> resend with confirm:true) -> review dialog. Throws API errors (QC_LOCKED, ...).
 */
export async function dryRunReview({ path, body, review = {} }) {
  let final = body;
  const dry = await api.withConfirm((b) => { final = b; return api.dryRun(path, b); }, body, {
    confirmTitle: review.confirmTitle || 'Please check before continuing', confirmText: 'Yes, continue',
  });
  const warnings = [...(review.warnings || []), ...((dry && dry.warnings) || [])];
  const ok = await reviewDialog({ ...review, effects: (dry && dry.effects) || [], warnings });
  return { ok, body: final, dry };
}

/* ------------------------------------------------------------------ guided errors */
const DOC_NAME = { INSURANCE: 'Insurance', FITNESS: 'Fitness certificate', PUC: 'Pollution (PUC)', PERMIT: 'Permit' };
function notice({ title, text, list, tone = 'warn', actions = [], ic = 'alert' }) {
  const body = el('div.stack.tight', {}, el('div.banner.inline', { class: tone }, icon(ic), el('div.grow', {}, el('b', { text: title }), text ? el('div.small', { style: { fontWeight: 500 }, text }) : null)),
    list && list.length ? el('ul.warn-list.plain', {}, list.map((x) => el('li', { text: x }))) : null);
  const ok = el('button.btn.primary', { type: 'button', on: { click: () => dlg.close(true) } }, 'OK, got it');
  const dlg = ui.openDialog({ title: 'Cannot continue', body, actions: [...actions.map((a) => el('button.btn.secondary', { type: 'button', on: { click: () => { dlg.close(true); a.onClick(); } } }, a.label)), ok] });
  ok.focus();
  return dlg.closed;
}

/**
 * explain(err, {refresh, openTrip, form}) - turns API errors into guidance. Returns true when handled.
 * 422 with `form` -> inline field errors; network -> calm "nothing was sent" toast; everything else -> dialog / toast.
 */
export function explain(e, ctx = {}) {
  if (!e || e.redirecting || e.cancelled || e.aborted) return true;
  const d = e.details || {};
  const n = (v) => ui.fmtNum(v, 0);
  if (e.network) { ui.toast.warn('Not sent - the server cannot be reached.', { sub: 'Nothing was saved. Your entries are kept - tap Retry when the connection is back.', ms: 7000 }); return true; }
  switch (e.code) {
    case 'QC_LOCKED':
      notice({ title: `${d.batch_no ? 'Batch ' + d.batch_no : 'This batch'} is not approved`, text: `Lab QC status: ${d.qc_status || 'not approved'}. Only QC-approved stock can leave the plant.`, list: ['Pick another batch that shows APPROVED.', 'Or ask the QC lab to decide this batch first.'] });
      break;
    case 'RESERVED_STOCK':
      if (ctx.voidMode) { notice({ title: 'Those crates are already reserved for a trip', text: `${d.batch_no ? 'Batch ' + d.batch_no + ': ' : ''}${n(d.reserved)} crates were put back on the shelf by this return and are now reserved, so the return cannot be voided yet.`, list: (d.trips || []).map((t) => `${t.trip_no}: ${n(t.crates)} crates`).concat(['Take the crates off that trip first, then void the return.']) }); break; }
      notice({ title: 'That stock is reserved for a loading trip', text: `${n(d.reserved)} crates are reserved, so they cannot be taken out of ready stock.`, list: (d.trips || []).map((t) => `${t.trip_no}: ${n(t.crates)} crates`).concat(['Remove the crates from that trip first, then try again.']) });
      break;
    case 'NOT_RESTOCKABLE':
      notice({ title: 'Those crates cannot go back into ready stock', text: d.reason === 'EXPIRED' ? `Batch ${d.batch_no || ''} is past its expiry date${d.expiry_date ? ' (' + ui.fmtDate(d.expiry_date) + ')' : ''}.` : `Batch ${d.batch_no || ''} is not approved by Lab QC${d.qc_status ? ' (' + d.qc_status + ')' : ''}.`,
        list: ['Only crates of an approved batch that has not expired can be put back on the shelf.', 'Book those crates as damaged instead - they go to the scrap yard and nothing is lost from the record.'] });
      break;
    case 'OVER_PRODUCED':
      notice({ title: 'That is more than the batch ever produced', text: d.batch_no ? `Batch ${d.batch_no} produced ${n(d.produced)} crates and ${n(d.on_record)} are already on record, so ${n(d.adding)} more cannot be added.` : (e.message || ''),
        list: ['Check the batch number printed on the crates and the quantity.', 'If the batch is right, some of these crates may be damaged - book them as damaged.'] });
      break;
    case 'IN_PROGRESS':
      if (d.outcome_unknown) notice({ title: 'Not sure whether that was saved', text: 'The first attempt did not answer in time, so the server cannot tell if it was saved.', list: ['Check the list first - if the document is there, you are done.', 'If it is not there, wait a few minutes and try again.'], tone: 'info', ic: 'info' });
      else notice({ title: 'Still being saved', text: 'The same request is already running. Wait a few seconds and check the list before trying again.', tone: 'info', ic: 'info' });
      break;
    case 'FORBIDDEN':
      notice({ title: 'You are not allowed to do that', text: e.message || '', list: e.hint ? [e.hint] : [] });
      break;
    case 'CAPACITY_EXCEEDED':
      notice({ title: 'The vehicle is too full', text: `It holds ${n(d.capacity)} crates. ${n(d.loaded)} are loaded and you are adding ${n(d.adding)} - that is ${n(d.over_by)} over.`, list: [`You can add at most ${n(Math.max(0, ui.toNum(d.capacity) - ui.toNum(d.loaded)))} more crates.`, 'Or use a bigger vehicle / a second trip.'] });
      break;
    case 'INSUFFICIENT_STOCK': {
      if (ctx.voidMode) { notice({ title: 'Those crates are no longer there', text: e.message || 'Some of the returned crates were sold, loaded or moved after the return was booked.', list: ['A return cannot be voided once its crates have moved on.', 'If the return was a mistake, ask a manager to correct the stock with a write-off or adjustment (Warehouse).'] }); break; }
      const avail = d.available;
      notice({ title: 'Not enough stock', text: e.message || '', list: avail !== undefined && avail !== null ? [`Available right now: ${n(avail)}${d.required !== undefined ? ` (you asked for ${n(d.required)})` : ''}.`, 'The screen was updated - enter a smaller number.'] : ['The screen was updated - check the numbers and try again.'] });
      if (ctx.refresh) ctx.refresh();
      break;
    }
    case 'VEHICLE_DOCS_EXPIRED':
      notice({ title: `${d.vehicle || 'This vehicle'} has expired documents`, text: 'The gate pass is blocked until the paperwork is valid.',
        list: (d.expired || []).map((x) => `${DOC_NAME[x.doc] || x.doc} expired on ${ui.fmtDate(x.expiry_date)}`).concat(['Ask the manager to renew it (Maintenance page) or use another vehicle.']) });
      break;
    case 'INVALID_STATE':
      notice({ title: 'This was changed by someone else', text: e.message || 'The record is no longer in the state this screen showed.', list: ['The screen has been refreshed. Check the new state and try again if still needed.'] });
      if (ctx.refresh) ctx.refresh();
      break;
    case 'DUPLICATE':
      if (d.trip_id && ctx.openTrip) notice({ title: 'This vehicle already has an open trip', text: e.message || '', actions: [{ label: `Open ${d.trip_no || 'that trip'}`, onClick: () => ctx.openTrip(d.trip_id) }] });
      else if (ctx.form) return ui.formError(ctx.form, e);
      else ui.toastError(e);
      break;
    case 'FEATURE_DISABLED':
      notice({ title: 'This feature is switched off', text: e.message || '', list: ['An administrator can change it in Settings -> Features.'], tone: 'info', ic: 'info' });
      break;
    default:
      if (ctx.form && ui.formError(ctx.form, e)) return true;
      ui.toastError(e);
  }
  return true;
}

/* ------------------------------------------------------------------ busy + retry buttons */
/**
 * run(btn, fn, ctx) - disables the button with a spinner while `fn` runs.
 * Network failure: label becomes "Not sent - Retry" (entries kept, same Idempotency-Key is reused by the caller's api.action()).
 * Returns fn's result, or undefined on error / cancel.
 */
export async function run(btn, fn, ctx = {}) {
  const label = btn ? btn.dataset.label || (btn.dataset.label = btn.lastChild ? btn.lastChild.textContent : '') : '';
  try {
    const r = await api.busy(btn, fn);
    if (btn && label) btn.lastChild.textContent = label;
    return r;
  } catch (e) {
    if (btn && label) btn.lastChild.textContent = e && e.network ? 'Not sent - Retry' : label;
    explain(e, ctx);
    return undefined;
  }
}

/* ------------------------------------------------------------------ small layout bits */
export function capacityBar(loaded, capacity, cpp) {
  const cap = Math.max(1, ui.toNum(capacity) || 1); const l = ui.toNum(loaded) || 0;
  const pct = Math.min(100, Math.round((l * 100) / cap));
  const tone = l >= cap ? 'bad' : pct >= 95 ? 'warn' : '';
  return el('div.capbar', {}, el('div.progress-label', {}, el('span', {}, el('b', { text: ui.fmtNum(l, 0) }), ` of ${ui.fmtNum(cap, 0)} crates`), el('span', { text: `${pct}%` })),
    ui.progress(pct, tone), pct >= 95 ? el('div.small.cap-warn', {}, icon('alert', 'sm'), l >= cap ? ' Vehicle is full' : ` Almost full - only ${ui.fmtNum(cap - l, 0)} crates of room left`) : null);
}
export function kv(rows) {
  return el('dl.kv', {}, rows.filter(Boolean).flatMap(([k, v]) => [el('dt', { text: k }), el('dd', {}, v === undefined || v === null || v === '' ? '-' : v)]));
}
export function section(title, ic, ...kids) {
  return el('section.card', {}, el('div.card-head', {}, el('h2', {}, ic ? icon(ic) : null, title)), ...kids);
}
/** Skeleton for list pages. */
export const skel = (n = 3) => ui.skeletonCards(n);

/** Sticky "changed by someone else" style note that auto-hides. */
export function chip(text, tone = 'warn') { return el('span.badge.plain', { class: tone }, icon('info'), text); }

/** Load a script once (classic script, same origin) - used for the vendored jsQR UMD build. */
const loaded = new Map();
export function loadScript(src) {
  if (!loaded.has(src)) loaded.set(src, new Promise((res, rej) => { const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = () => rej(new Error('Could not load ' + src)); document.head.append(s); }));
  return loaded.get(src);
}

/** Build a `<select>` options list from rows. */
export const opts = (rows, value = (r) => r.id, label = (r) => r.name, first) => [...(first ? [first] : []), ...rows.map((r) => ({ value: value(r), label: label(r) }))];

/** Debounced "live refresh while a dialog is open" guard: true when any modal dialog is open. */
export const modalOpen = () => !!document.querySelector('dialog[open]');

/** Vehicles (ref data) cached for the page; `force` re-fetches. */
let vehicleCache = null;
export async function getVehicles(force = false) { if (!vehicleCache || force) vehicleCache = await api.get('/api/ref/vehicles'); return vehicleCache; }
export const clearVehicles = () => { vehicleCache = null; };

/**
 * actionFor(key) - one api.action() per logical user action, kept for the life of the page (not per dialog).
 * Closing and re-opening a form after a timeout therefore re-sends the SAME Idempotency-Key (same body); the key is
 * replaced by api.action() itself after a success or when the body changes.
 */
const actions = new Map();
export function actionFor(key) { if (!actions.has(key)) actions.set(key, api.action()); return actions.get(key); }


/* ------------------------------------------------------------------ customer picker (search sheet) */
const norm = (v) => String(v ?? '').toLowerCase();
/**
 * pickCustomer({customers, title, current, blocked(c) -> reason|null, note}) -> Promise<customer|null>
 * Bottom sheet with a search box and big tap targets. `blocked` entries stay visible but disabled, with the reason underneath
 * (e.g. "Already has a row for this product - add the crates there"), which prevents duplicates without a surprise error.
 */
export function pickCustomer({ customers = [], title = 'Choose a customer', current = '', blocked = () => null, note, noneLabel } = {}) {
  const search = el('input.input', { type: 'search', placeholder: 'Search name, code or phone', 'aria-label': 'Search customers', autocomplete: 'off', maxlength: 60 });
  const listEl = el('div.pick-list', { role: 'listbox', 'aria-label': 'Customers' });
  const count = el('div.small.muted.pick-count', { 'aria-live': 'polite' });
  let dlg = null;
  const paint = () => {
    const q = norm(search.value).trim();
    const rows = customers.filter((c) => !q || [c.name, c.code, c.phone].some((x) => norm(x).includes(q)));
    const shown = rows.slice(0, 60);
    ui.mount(listEl, shown.map((c) => {
      const why = blocked(c);
      return el('button.pick-row', { type: 'button', role: 'option', disabled: !!why, 'aria-selected': String(c.id === current), on: { click: () => dlg.close(c) } },
        el('span.grow', {}, el('b', { text: c.name }), el('small', { text: [c.code, c.phone, why].filter(Boolean).join(' - ') })), c.id === current ? icon('check', 'sm') : null);
    }));
    if (!rows.length) ui.mount(listEl, el('p.muted.pick-none', { text: customers.length ? 'No customer matches. Check the spelling, or search by code or phone.' : 'No customers are set up yet. An administrator can add them under Administration -> Master data.' }));
    count.textContent = rows.length > shown.length ? `Showing ${shown.length} of ${rows.length} - type more letters to narrow down.` : (rows.length ? `${rows.length} customer${rows.length === 1 ? '' : 's'}` : '');
  };
  search.addEventListener('input', paint);
  const clearBtn = noneLabel ? el('button.btn.secondary', { type: 'button', on: { click: () => dlg.close({ id: '', name: '' }) } }, noneLabel) : null;
  dlg = ui.openDialog({ title, body: el('div.stack.tight', {}, note ? el('p.small.muted', { text: note }) : null, el('div.searchbar', {}, icon('search', 'sm'), search), count, listEl), actions: clearBtn ? [clearBtn] : undefined });
  paint(); search.focus({ preventScroll: true });
  return dlg.closed.then((r) => (r && typeof r === 'object' ? r : null));
}

/**
 * customerButton({name, label, customers, value, placeholder, onChange, blocked, optional, clearable}) -> {el, get(), set(id), setError(msg), button}
 * A form-looking field that opens the search sheet. The button carries `name` so server field errors find it.
 */
export function customerButton({ name, label, customers = [], value = '', placeholder = 'Choose a customer...', onChange, blocked, optional = false, clearable = false, help } = {}) {
  let id = value || '';
  const text = el('span.grow.cb-text');
  const btn = el('button.cb', { type: 'button', name, 'aria-haspopup': 'dialog', on: { click: open } }, text, icon('search', 'sm'));
  const err = el('p.error', { role: 'alert' });
  const root = el('div.field', { dataset: { name } }, label ? el('div.label', {}, label, optional ? el('span.opt', { text: '(optional)' }) : null) : null, btn, help ? el('p.help', { text: help }) : null, err);
  const byId = (v) => customers.find((c) => c.id === v);
  const paint = () => { const c = byId(id); text.textContent = c ? `${c.name}${c.code ? ' (' + c.code + ')' : ''}` : (id ? 'Unknown customer - choose again' : placeholder); text.classList.toggle('placeholder', !c); };
  async function open() {
    const c = await pickCustomer({ customers, title: label || 'Choose a customer', current: id, blocked: blocked ? (x) => blocked(x, id) : undefined, noneLabel: clearable && id ? 'Clear customer' : null });
    if (c) { id = c.id; paint(); setErr(''); if (onChange) onChange(id); }
  }
  function setErr(m) { root.classList.toggle('has-error', !!m); err.textContent = m || ''; if (m) btn.setAttribute('aria-invalid', 'true'); else btn.removeAttribute('aria-invalid'); }
  paint();
  return { el: root, button: btn, get: () => id, set: (v) => { id = v || ''; paint(); }, setError: setErr, focus: () => btn.focus() };
}

/** "28 crates = 2 pallets + 10 crates" echo text (empty when there is nothing to add to the plain number). */
export function palletEcho(n, cpp) {
  const v = Math.round(ui.toNum(n)); const c = ui.toNum(cpp);
  return Number.isFinite(v) && v > 0 && c > 0 && v >= c ? `= ${ui.fmtCrates(v, c)}` : '';
}
