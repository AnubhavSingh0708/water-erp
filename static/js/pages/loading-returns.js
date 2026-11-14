// loading-returns.js - "Returns" tab: customer returns of finished goods at the counter (API_REFERENCE 0.2-I.2).
//   list (filters)  ->  new return (review sheet, confirm dialog, drafts, idempotent retry)  ->  printable return note + void.
// Intact crates go back to ready stock ONLY for an APPROVED, unexpired batch (else NOT_RESTOCKABLE); damaged crates go to the scrap yard.
import { api } from '/js/api.js';
import * as ui from '/js/ui.js';
import { ERP } from '/js/shell.js';
import { el, icon, cratesNode, crates, kv, run, explain, dryRunReview, actionFor, customerButton, palletEcho, modalOpen } from '/js/pages/loading-common.js';
import { docFrame, signatures } from '/js/pages/loading-gate.js';

const whole = (v) => { const t = String(v ?? '').trim().replace(/,/g, ''); if (t === '') return 0; if (!/^\d+$/.test(t)) return null; const n = Number(t); return Number.isSafeInteger(n) ? n : null; };
const REASONS = ['Customer refused', 'Damaged in delivery', 'Wrong product'];
const statusBadge = (s) => ui.badge(s === 'ISSUED' ? 'OK' : s, s === 'ISSUED' ? 'Booked' : 'Voided');
const godownParam = () => { const p = ERP.godown.param(); return p.location_id && p.location_id !== 'all' ? { location_id: p.location_id } : {}; };

/* ---------------------------------------------------------------------------------------------- list */
const listState = { status: 'ISSUED', q: '', customer: '', from: '', to: '' };

export async function mountReturnsList(host, ctx) {
  let dead = false; let offset = 0; let seq = 0;
  const customers = await api.get('/api/ref/customers').catch(() => []);
  const search = el('input.input', { type: 'search', placeholder: 'Search returns', 'aria-label': 'Search customer returns', maxlength: 100, value: listState.q, on: { input: ui.debounce(() => { listState.q = search.value.trim(); offset = 0; paint(false); }, 350) } });
  const seg = ui.segmented({ label: 'Return status', value: listState.status, options: [{ value: 'ISSUED', label: 'Booked' }, { value: 'VOID', label: 'Voided' }, { value: 'ALL', label: 'All' }], onChange: (v) => { listState.status = v; offset = 0; paint(true); } });
  const cust = customerButton({ name: 'cr_customer', label: 'Customer', customers, value: listState.customer, placeholder: 'All customers', clearable: true, onChange: () => apply() });
  const from = ui.field({ label: 'From date', name: 'cr_from', type: 'date', value: listState.from }); const to = ui.field({ label: 'To date', name: 'cr_to', type: 'date', value: listState.to });
  [from, to].forEach((f) => f.input.addEventListener('change', apply));
  const count = el('span.count-pill', { hidden: true });
  const clear = el('button.btn.ghost.sm', { type: 'button', on: { click: () => { cust.set(''); from.set(''); to.set(''); apply(); } } }, icon('x', 'sm'), 'Clear filters');
  const box = ui.collapsible(el('span', {}, 'Filters ', count), el('div.stack.tight', {}, cust.el, el('div.form-grid.cr-dates', {}, from.el, to.el), el('div.btn-row.end', {}, clear)), { icon: 'filter', open: !!(listState.customer || listState.from || listState.to) });
  box.classList.add('filter-box');
  const newBtn = el('button.btn.primary', { type: 'button', on: { click: () => ctx.go('cr-new') } }, el('span.btn-icon', {}, icon('plus')), 'New return');
  const warn = el('div', { 'aria-live': 'polite' }); const listEl = el('div.stack');
  host.append(el('div.page-head', {}, el('div', {}, el('p.sub', { text: 'Customers bringing finished goods back to the counter. Good crates go back on the shelf; damaged ones go to the scrap yard.' })), el('div.actions', {}, newBtn)),
    el('div.toolbar', {}, el('div.searchbar', {}, icon('search', 'sm'), search), seg.el), box, warn, listEl);

  function apply() {
    listState.customer = cust.get(); listState.from = from.get(); listState.to = to.get();
    const n = [listState.customer, listState.from, listState.to].filter(Boolean).length; count.hidden = !n; count.textContent = String(n);
    ui.clear(warn); if (listState.from && listState.to && listState.from > listState.to) ui.mount(warn, el('div.banner.warn.inline', {}, icon('alert'), el('div.grow', { text: 'The "From" date is after the "To" date - nothing can match. Swap them.' })));
    offset = 0; return paint(true);
  }
  const filtered = () => !!(listState.q || listState.customer || listState.from || listState.to);
  async function paint(skeleton) {
    const mine = ++seq;
    if (skeleton) ui.mount(listEl, ui.skeletonCards(3));
    try {
      const r = await api.get('/api/loading/customer-returns', { ...ERP.godown.param(), status: listState.status, customer_id: listState.customer, from: listState.from, to: listState.to, q: listState.q, limit: 30, offset });
      if (dead || mine !== seq) return;
      ui.mount(listEl, ui.cardsTable({
        columns: [
          { label: 'Return', cls: 'k', render: (d) => [el('b.nowrap', { text: d.cr_no }), el('small', { text: d.customer_name || d.party_name || '-' })] },
          { label: 'Status', cls: 's', render: (d) => statusBadge(d.status) },
          { label: 'Good crates', cls: 'num', render: (d) => ui.fmtNum(d.total_intact, 0) },
          { label: 'Damaged', cls: 'num', render: (d) => ui.fmtNum(d.total_damaged, 0) },
          { label: 'When', render: (d) => ui.fmtDateTime(d.created_at) },
          { label: '', cls: 'a', render: (d) => el('div.btn-row', {}, el('button.btn.secondary.sm', { type: 'button', on: { click: () => ctx.go(`cr=${d.id}`) } }, icon('print', 'sm'), 'Open / print')) },
        ], rows: r.items, onRow: (d) => ctx.go(`cr=${d.id}`), caption: 'Customer returns',
        emptyState: { icon: 'transfer', title: filtered() ? 'No returns match your filters' : listState.status === 'VOID' ? 'No voided returns' : 'No customer returns yet', text: filtered() ? 'Clear the filters or widen the dates.' : 'When a customer brings crates back to the counter, book them here.', },
      }), r.total > 30 ? ui.pager({ total: r.total, limit: 30, offset, onPage: (o) => { offset = o; paint(true); } }) : null);
    } catch (e) {
      if (e.redirecting || dead || mine !== seq) return;
      if (e.network && listEl.querySelector('.tbl')) ui.toast.warn('Showing the last data - server unreachable', { ms: 3000 }); else ui.mount(listEl, ui.errorState(e, () => paint(true)));
    }
  }
  await apply();
  return { refresh: () => paint(false), destroy() { dead = true; } };
}

/* ---------------------------------------------------------------------------------------------- batch lookup */
/**
 * batchesFor(productId) -> {list:[{id,batch_no,qc_status,expiry_date,produced_on,produced,stock}], limited:boolean}
 * Preferred: GET /api/production/batches (needs the Production page). A user with only the Loading page gets 403 there, so we fall back
 * to batches that are in stock here (availability) or went out on recent trips. Such a list can miss a sold-out batch: the form says so.
 */
const batchCache = new Map(); let tripBatches = null; let batchSource = null;
export const clearBatchCache = () => { batchCache.clear(); tripBatches = null; batchSource = null; };
async function recentTripBatches() {
  if (tripBatches) return tripBatches;
  const [a, b] = await Promise.all(['SETTLED', 'DISPATCHED'].map((status) => api.get('/api/loading/trips', { ...godownParam(), status, limit: 8 }).catch(() => ({ items: [] }))));
  const trips = [...a.items, ...b.items].slice(0, 12);
  const full = await Promise.all(trips.map((t) => api.get(`/api/loading/trips/${encodeURIComponent(t.id)}`).catch(() => null)));
  tripBatches = full.filter(Boolean).flatMap((t) => (t.items || []).map((i) => ({ id: i.batch_id, product_id: i.product_id, batch_no: i.batch_no, qc_status: i.qc_status, expiry_date: i.expiry_date, produced_on: null, produced: null, stock: null })));
  return tripBatches;
}
async function batchesFor(productId) {
  if (batchCache.has(productId)) return batchCache.get(productId);
  let res;
  const me = ERP.me || {};
  // preferred: the Loading page's own picker (every QC status, sold-out batches included, godown-scoped, no Production page needed)
  if (batchSource !== 'legacy') {
    try {
      const r = await api.get('/api/loading/customer-returns/batches', { ...godownParam(), product_id: productId, limit: 200 });
      batchSource = 'picker';
      res = { limited: false, list: r.items.map((b) => ({ id: b.id, batch_no: b.batch_no, qc_status: b.qc_status, expiry_date: b.expiry_date, produced_on: b.mfg_date, produced: b.crates, stock: b.fg_ready, expired: b.expired, restockable: b.restockable })) };
    } catch (e) {
      if (e.redirecting) throw e;
      if (![403, 404, 405].includes(e.status) && !['FORBIDDEN', 'NOT_FOUND'].includes(e.code)) throw e;
      batchSource = 'legacy';   // older server without the picker: fall back to the Production list / availability + recent trips
    }
  }
  if (!res && batchSource === null && !me.is_admin && Array.isArray(me.allowed_pages) && !me.allowed_pages.includes('production')) batchSource = 'limited';   // no Production page: skip the request that would only 403
  if (!res && batchSource !== 'limited') {
    try {
      const r = await api.get('/api/production/batches', { product_id: productId, limit: 100 });
      batchSource = 'full';
      res = { limited: false, list: r.items.map((b) => ({ id: b.id, batch_no: b.batch_no, qc_status: b.qc_status, expiry_date: b.expiry_date, produced_on: b.produced_on, produced: b.crates, stock: null })).sort((x, y) => String(y.produced_on || '').localeCompare(String(x.produced_on || ''))) };
    } catch (e) { if (e.status !== 403 && e.code !== 'FORBIDDEN') throw e; batchSource = 'limited'; }
  }
  if (!res) {
    const [avail, trips] = await Promise.all([api.get('/api/loading/availability', { ...godownParam() }).catch(() => []), recentTripBatches().catch(() => [])]);
    const map = new Map();
    trips.filter((b) => b.product_id === productId).forEach((b) => map.set(b.id, b));
    avail.filter((a) => a.product_id === productId).forEach((a) => map.set(a.batch_id, { id: a.batch_id, batch_no: a.batch_no, qc_status: a.qc_status, expiry_date: a.expiry_date, produced_on: null, produced: null, stock: a.fg_ready }));
    res = { limited: true, list: [...map.values()].sort((x, y) => String(y.expiry_date).localeCompare(String(x.expiry_date))) };
  }
  batchCache.set(productId, res); return res;
}
const expired = (b) => (typeof b.expired === 'boolean' ? b.expired : !!b.expiry_date && b.expiry_date < ui.todayPlant());
const restockable = (b) => !!b && (typeof b.restockable === 'boolean' ? b.restockable : b.qc_status === 'APPROVED' && !expired(b));
const whyNot = (b) => (b.qc_status !== 'APPROVED' ? `is ${b.qc_status === 'QUARANTINE' ? 'still waiting for Lab QC' : b.qc_status === 'REJECTED' ? 'REJECTED by Lab QC' : 'not approved by Lab QC'}` : 'is past its expiry date');

/* ---------------------------------------------------------------------------------------------- new return */
export async function mountReturnNew(host, { ctx }) {
  const g = ERP.godown;
  clearBatchCache();
  const [customers, allProducts] = await Promise.all([api.get('/api/ref/customers').catch(() => []), api.get('/api/ref/products')]);
  const products = allProducts.filter((p) => p.kind !== 'RETURNABLE');
  const back = el('button.btn.ghost.sm.back', { type: 'button', on: { click: () => ctx.go('returns') } }, icon('chevron-left', 'sm'), 'All returns');
  if (!products.length) { ui.mount(host, back, ui.empty({ icon: 'package', title: 'No bottled products are set up', text: 'An administrator can add products under Administration -> Master data.' })); return {}; }

  const data = el('textarea', { name: 'cr_draft', hidden: true });
  const cust = customerButton({ name: 'customer_id', label: 'Customer', customers, placeholder: 'Choose a customer...', clearable: true, optional: true, onChange: () => { sync(); persist(); } });
  const party = ui.field({ label: 'Or type a name', name: 'party_name', type: 'text', optional: true, maxlength: 120, placeholder: 'Who brought the crates?', help: 'Choose a customer above, or type who is returning the goods. You can give both.' });
  const note = ui.field({ label: 'Note', name: 'note', type: 'textarea', optional: true, maxlength: 500, rows: 2 });
  const linesBox = el('div.stack'); const addBox = el('div'); const limitedNote = el('div');
  const lines = [];   // {key, el, pf, bf, intact, damaged, reason, info, hint, echoI, echoD, list, limited}
  const noteEl = el('span.note'); let submit = null;

  const form = el('form.stack.loose', { id: 'cr-form', novalidate: true }, el('div.form-error', { role: 'alert' }), data,
    el('section.card.stack', {}, el('div.card-head', {}, el('h2', {}, icon('users'), 'Who is returning the goods?')), cust.el, party.el, note.el),
    el('section.card.stack', {}, el('div.card-head', {}, el('h2', {}, icon('package'), 'What came back')), limitedNote,
      el('p.small.muted', { text: 'One card per product and batch. Good crates can go back on the shelf only if the batch is approved and not expired; anything else is booked as damaged.' }), linesBox, addBox));

  const cppOf = (pid) => (products.find((p) => p.id === pid) || {}).crates_per_pallet;
  const echo = (n, cpp) => (n ? `${ui.fmtNum(n, 0)} crates${palletEcho(n, cpp) ? ' ' + palletEcho(n, cpp) : ''}` : '');

  function makeLine(pre = {}) {
    const L = { key: Math.random().toString(36).slice(2), batch: null, list: [], limited: false };
    L.pf = ui.field({ label: 'Product', name: 'lines[0].product_id', type: 'select', value: pre.p || '', options: [{ value: '', label: 'Choose the product...' }, ...products.map((p) => ({ value: p.id, label: p.name }))] });
    L.bf = ui.field({ label: 'Batch', name: 'lines[0].batch_id', type: 'select', value: '', options: [{ value: '', label: 'Choose the product first' }], disabled: true, help: 'The batch number is printed on the crate or label.' });
    L.info = el('div.stack.tight', { 'aria-live': 'polite' });
    L.intact = ui.field({ label: 'Good crates (can be resold)', name: 'lines[0].crates_intact', type: 'int', value: pre.i ?? '', inputmode: 'numeric', autocomplete: 'off', placeholder: '0' });
    L.damaged = ui.field({ label: 'Damaged crates', name: 'lines[0].crates_damaged', type: 'int', value: pre.d ?? '', inputmode: 'numeric', autocomplete: 'off', placeholder: '0' });
    L.echoI = el('div.small.muted.cr-echo', { 'aria-live': 'polite' }); L.echoD = el('div.small.muted.cr-echo', { 'aria-live': 'polite' });
    L.reason = ui.field({ label: 'Reason', name: 'lines[0].reason', type: 'text', value: pre.r ?? '', maxlength: 200, placeholder: 'Why are they being returned?', autocomplete: 'off' });
    L.hint = el('div.small.cr-hint', { role: 'status' });
    [L.pf, L.bf, L.intact, L.damaged, L.reason].forEach((f) => { f.input.dataset.nodraft = ''; });
    const chips = el('div.chips.cr-reasons', { role: 'group', 'aria-label': 'Common reasons' }, REASONS.map((t) => el('button.chip-btn', { type: 'button', on: { click: () => { L.reason.set(t); L.reason.setError(''); change(); } } }, t)));
    L.rm = el('button.btn.ghost.sm.icon.danger-text', { type: 'button', 'aria-label': 'Remove this product', on: { click: () => removeLine(L) } }, icon('trash', 'sm'));
    L.title = el('b.cr-line-title');
    L.el = el('div.cr-line.card', { dataset: { key: L.key } }, el('div.row.between', { style: { flexWrap: 'nowrap' } }, L.title, L.rm), L.pf.el, L.bf.el, L.info,
      el('div.cr-qty2', {}, el('div', {}, L.intact.el, L.echoI), el('div', {}, L.damaged.el, L.echoD)), L.hint, L.reason.el, chips);
    [L.intact.input, L.damaged.input].forEach((i) => { i.addEventListener('input', change); i.addEventListener('focus', () => i.select()); });
    L.reason.input.addEventListener('input', change);
    L.pf.input.addEventListener('change', () => { L.batch = null; loadBatchesInto(L); change(); });
    L.bf.input.addEventListener('change', () => { L.batch = L.list.find((b) => b.id === L.bf.get()) || null; batchChosen(L); change(); });
    lines.push(L); linesBox.append(L.el); return L;
  }
  async function loadBatchesInto(L, wantBatch) {
    const pid = L.pf.get(); L.list = []; L.limited = false;
    ui.mount(L.bf.input, el('option', { value: '' }, pid ? 'Loading batches...' : 'Choose the product first')); L.bf.input.disabled = true; ui.clear(L.info);
    if (!pid) { L.batch = null; return; }
    try {
      const r = await batchesFor(pid); if (L.pf.get() !== pid) return;
      L.list = r.list; L.limited = r.limited;
      ui.mount(L.bf.input, [el('option', { value: '' }, r.list.length ? 'Choose the batch...' : 'No batches found'), ...r.list.map((b) => el('option', { value: b.id }, `${b.batch_no} - ${b.qc_status === 'APPROVED' ? (expired(b) ? 'EXPIRED' : 'approved') : b.qc_status.toLowerCase()} - exp ${ui.fmtDate(b.expiry_date)}${b.produced ? ` - made ${ui.fmtNum(b.produced, 0)} crates` : ''}`))]);
      L.bf.input.disabled = !r.list.length;
      if (wantBatch && r.list.some((b) => b.id === wantBatch)) L.bf.set(wantBatch); else if (r.list.length === 1) L.bf.set(r.list[0].id);
      L.batch = r.list.find((b) => b.id === L.bf.get()) || null; batchChosen(L); paintLimited(); change();
    } catch (e) {
      if (e.redirecting) return;
      ui.mount(L.bf.input, el('option', { value: '' }, 'Could not load batches')); L.bf.input.disabled = true;
      ui.mount(L.info, el('div.banner.warn.inline', {}, icon('wifi-off'), el('div.grow', { text: e.network ? 'Cannot reach the server, so the batches could not be loaded.' : (e.message || 'Could not load the batches.') }), el('button.btn.ghost.sm', { type: 'button', on: { click: () => loadBatchesInto(L, wantBatch) } }, 'Try again')));
    }
  }
  function batchChosen(L) {
    const b = L.batch; ui.clear(L.info);
    if (!b) { L.intact.input.disabled = false; return; }
    const ok = restockable(b);
    ui.mount(L.info, el('div.chips.cr-badges', {}, ui.badge(b.qc_status), expired(b) ? ui.badge('EXPIRED', `Expired ${ui.fmtDate(b.expiry_date)}`) : ui.badge('INFO', `Expires ${ui.fmtDate(b.expiry_date)}`, 'info'),
      b.produced ? ui.badge('INFO', `Produced ${ui.fmtNum(b.produced, 0)} crates${b.produced_on ? ' on ' + ui.fmtDate(b.produced_on) : ''}`, 'info') : null),
      ok ? null : el('div.banner.warn.inline', {}, icon('alert'), el('div.grow', {}, el('b', { text: `Batch ${b.batch_no} ${whyNot(b)}.` }), el('div.small', { style: { fontWeight: 500 }, text: 'These crates cannot go back on the shelf. Enter all of them as damaged - they go to the scrap yard.' }))));
    if (!ok) {
      const moved = whole(L.intact.input.value) || 0;
      if (moved) { L.damaged.set(String((whole(L.damaged.input.value) || 0) + moved)); L.intact.set(''); ui.toast.warn('Good crates moved to damaged', { sub: `Batch ${b.batch_no} ${whyNot(b)}, so its crates cannot be put back on the shelf.` }); }
    }
    L.intact.input.disabled = !ok;
    if (!ok) L.intact.input.placeholder = 'Not allowed'; else L.intact.input.placeholder = '0';
  }
  function removeLine(L) {
    if (lines.length === 1) { ui.toast.warn('A return needs at least one product'); return; }
    lines.splice(lines.indexOf(L), 1); L.el.remove(); renumber(); change();
  }
  function renumber() {
    lines.forEach((L, i) => {
      L.pf.input.name = `lines[${i}].product_id`; L.bf.input.name = `lines[${i}].batch_id`; L.intact.input.name = `lines[${i}].crates_intact`; L.damaged.input.name = `lines[${i}].crates_damaged`; L.reason.input.name = `lines[${i}].reason`;
      L.title.textContent = lines.length > 1 ? `Product ${i + 1}` : 'Product';
      L.rm.hidden = lines.length === 1;
    });
  }
  function paintLimited() {
    ui.mount(limitedNote, lines.some((L) => L.limited) ? el('div.banner.info.inline', {}, icon('info'), el('div.grow', {}, el('b', { text: 'Only some batches are listed' }),
      el('div.small', { style: { fontWeight: 500 }, text: 'Your account cannot see all production batches, so this list shows batches that are in stock here or left on recent trips. If the batch you need is missing, ask a manager to book the return (or to give you access to Production).' }))) : null);
  }
  function change() {
    renumber();
    lines.forEach((L) => {
      const i = whole(L.intact.input.value); const d = whole(L.damaged.input.value);
      L.echoI.textContent = i ? echo(i, cppOf(L.pf.get())) : ''; L.echoD.textContent = d ? echo(d, cppOf(L.pf.get())) : '';
      let hint = '';
      if (L.batch && L.batch.produced && i !== null && i > L.batch.produced) hint = `Batch ${L.batch.batch_no} only produced ${ui.fmtNum(L.batch.produced, 0)} crates - check the number.`;
      else if (L.batch && lines.some((o) => o !== L && o.bf.get() === L.bf.get() && L.bf.get())) hint = 'This batch is on another card too - the crates are added together.';
      L.hint.textContent = hint; L.hint.className = 'small cr-hint ' + (hint ? 'warn-text' : '');
    });
    const ti = lines.reduce((s, L) => s + (whole(L.intact.input.value) || 0), 0); const td = lines.reduce((s, L) => s + (whole(L.damaged.input.value) || 0), 0);
    if (submit) { submit.disabled = !(ti + td); ui.mount(noteEl, ti + td ? `${ui.fmtNum(ti, 0)} good + ${ui.fmtNum(td, 0)} damaged = ${ui.fmtNum(ti + td, 0)} crates` : 'Enter the crates that came back.'); }
    persist();
  }
  function persist() {
    const l = lines.map((L) => ({ p: L.pf.get(), b: L.bf.get(), i: L.intact.input.value, d: L.damaged.input.value, r: L.reason.input.value }));
    const blank = !cust.get() && l.every((x) => !x.p && !x.b && !x.i && !x.d && !x.r);
    data.value = blank ? '' : JSON.stringify({ c: cust.get(), l });   // blank form = no draft (keeps the "Draft restored" banner honest)
    data.dispatchEvent(new Event('input', { bubbles: true }));
  }
  function sync() { /* customer/party are independent; nothing to toggle */ }

  const addBtn = el('button.btn.secondary.block', { type: 'button', on: { click: () => { if (lines.length >= 100) { ui.toast.warn('A return can have at most 100 product cards'); return; } const L = makeLine(); renumber(); change(); L.pf.input.focus(); L.el.scrollIntoView({ block: 'center', behavior: 'smooth' }); } } }, icon('plus', 'sm'), 'Add another product');
  addBox.append(addBtn);

  host.append(back, el('div.page-head', {}, el('div', {}, el('p.sub', { text: g.currentName() ? `Returning to ${g.currentName()}` : 'New customer return' }))), form);
  const draft = ERP.drafts.bind(form, { page: 'loading', id: 'cr-new' });
  let restored = [];
  try { const d = JSON.parse(data.value || 'null'); if (d) { if (d.c && customers.some((c) => c.id === d.c)) cust.set(d.c); restored = (d.l || []).filter((x) => x && (x.p || x.i || x.d || x.r)); } } catch { /* ignore a bad draft */ }
  if (!restored.length) restored = [{}];
  restored.forEach((x) => makeLine(x));
  renumber();
  await Promise.all(lines.map((L, i) => (L.pf.get() ? loadBatchesInto(L, restored[i].b) : null)));
  submit = el('button.btn.primary', { type: 'submit', form: 'cr-form' }, el('span.btn-icon', {}, icon('clipboard')), 'Review and book return');
  host.append(el('div.action-bar', {}, noteEl, submit)); change();

  /* ---- submit: validate -> dry run -> review (CONFIRM_REQUIRED dialog if large) -> real POST (same key on retry) ---- */
  const act = actionFor('cr-new');
  function validate() {
    ui.clearFormError(form); let first = null; const bad = (f, m) => { f.setError(m); first = first || f; };
    if (!cust.get() && !party.get().trim()) bad(party, 'Choose a customer or type who is returning the goods');
    lines.forEach((L) => {
      const i = whole(L.intact.input.value); const d = whole(L.damaged.input.value);
      if (!L.pf.get()) bad(L.pf, 'Choose the product'); else if (!L.bf.get()) bad(L.bf, 'Choose the batch - it is printed on the crate');
      if (i === null) bad(L.intact, 'Whole numbers only'); if (d === null) bad(L.damaged, 'Whole numbers only');
      if (i !== null && d !== null && i + d < 1) bad(L.intact, 'Enter good or damaged crates (at least 1 in total)');
      if (L.batch && i && !restockable(L.batch)) bad(L.intact, `Batch ${L.batch.batch_no} ${whyNot(L.batch)} - book these crates as damaged`);
      if (L.reason.get().trim().length < 3) bad(L.reason, 'Say why they came back (at least 3 letters)');
    });
    if (first) { first.input.focus(); first.el.scrollIntoView({ block: 'center', behavior: 'smooth' }); }
    return !first;
  }
  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    if (!validate()) return;
    const body = { ...godownParam(), lines: lines.map((L) => ({ product_id: L.pf.get(), batch_id: L.bf.get(), crates_intact: whole(L.intact.input.value) || 0, crates_damaged: whole(L.damaged.input.value) || 0, reason: L.reason.get().trim() })) };
    if (cust.get()) body.customer_id = cust.get(); if (party.get().trim()) body.party_name = party.get().trim(); if (note.get().trim()) body.note = note.get().trim();
    const who = (customers.find((c) => c.id === cust.get()) || {}).name || party.get().trim();
    const before = el('div.stack.tight', {}, el('div.row', {}, icon('users', 'sm'), el('b', { text: who })),
      el('ul.list.compact', {}, body.lines.map((l, i) => { const L = lines[i]; const p = products.find((x) => x.id === l.product_id); return el('li', {}, el('div.grow', {}, el('b', { text: p ? p.name : '' }), el('div.small.muted', { text: `${L.batch ? L.batch.batch_no : ''} - ${l.reason}` })),
        el('div.small', { style: { textAlign: 'right' } }, l.crates_intact ? el('div', {}, 'Good: ', el('b', {}, cratesNode(l.crates_intact, p && p.crates_per_pallet))) : null, l.crates_damaged ? el('div.danger-text', {}, 'Damaged: ', el('b', {}, cratesNode(l.crates_damaged, p && p.crates_per_pallet))) : null)); })));
    const r = await run(submit, async () => {
      const rev = await dryRunReview({ path: '/api/loading/customer-returns', body, review: { title: 'Book this return?', intro: 'Check the numbers against what is on the counter. Good crates go back on the shelf, damaged crates go to the scrap yard.', before, confirmText: 'Book return', confirmTitle: 'This is a large return - please check' } });
      if (!rev.ok) return null;
      return act.postConfirm('/api/loading/customer-returns', rev.body, { confirmTitle: 'This is a large return - please check' });
    }, { form, refresh: () => { clearBatchCache(); } });
    if (r) { draft.clear(); ui.toast.ok(`Return ${r.cr_no} booked`, { sub: 'Print the return note for the customer.' }); ctx.justIssued = r.id; ctx.go(`cr=${r.id}`); }
  });
  return {};
}

/* ---------------------------------------------------------------------------------------------- printable note + void */
export async function mountReturnDoc(host, { id, ctx }) {
  const back = el('button.btn.ghost.sm.back.no-print', { type: 'button', on: { click: () => ctx.go('returns') } }, icon('chevron-left', 'sm'), 'All returns');
  const cppOf = (l) => l.crates_per_pallet;
  let dead = false;
  const render = async () => {
    const d = await api.get(`/api/loading/customer-returns/${encodeURIComponent(id)}`);
    if (dead) return;
    const t = d.totals || {}; const ph = d.printHeader || {};
    const header = ui.printHeader({ title: ph.title || 'CUSTOMER RETURN', docNo: ph.docNo || d.cr_no, subtitle: ph.subtitle || d.location_name, date: ui.fmtDateTime(ph.date || d.created_at) });
    const pallets = (d.lines || []).reduce((s, l) => s + (l.pallets_intact || 0), 0); const loose = (d.lines || []).reduce((s, l) => s + (l.loose_intact ?? l.crates_intact), 0);
    const body = el('div.stack.gp-body', {},
      el('div.gp-title', {}, el('h2', { text: 'Customer return' }), el('div.mono.gp-no', { text: d.cr_no }), el('div.small.muted', { text: `${d.plant_name || ''}${d.location_name ? ' - ' + d.location_name : ''}` })),
      d.status === 'VOID' ? el('div.banner.err.inline', {}, icon('ban'), el('div.grow', {}, el('b', { text: 'VOID' }), el('div.small', { style: { fontWeight: 500 }, text: [d.void_reason, d.voided_by_name ? `by ${d.voided_by_name}` : '', d.voided_at ? ui.fmtDateTime(d.voided_at) : ''].filter(Boolean).join(' - ') }))) : null,
      kv([['Customer / party', [d.customer_name, d.party_name && d.party_name !== d.customer_name ? d.party_name : ''].filter(Boolean).join(' - ')], ['Date', ui.fmtDateTime(d.created_at)], ['Received by', d.created_by_name], ['Godown', d.location_name], ['Note', d.note]]),
      ui.cardsTable({ columns: [
        { label: 'Product', cls: 'k', render: (l) => [el('b', { text: l.product_name }), el('small', { text: l.reason || '' })] },
        { label: 'Batch', cls: 'w', render: (l) => el('span.nowrap', { text: l.batch_no }) },
        { label: 'Expiry', render: (l) => ui.fmtDate(l.expiry_date) },
        { label: 'Good crates', cls: 'num', render: (l) => (l.crates_intact ? cratesNode(l.crates_intact, cppOf(l)) : '0') },
        { label: 'Pallets + loose', cls: 'num', render: (l) => (l.crates_intact ? `${ui.fmtNum(l.pallets_intact || 0, 0)} + ${ui.fmtNum(l.loose_intact ?? l.crates_intact, 0)}` : '-') },
        { label: 'Damaged', cls: 'num', render: (l) => ui.fmtNum(l.crates_damaged, 0) },
      ], rows: d.lines || [], caption: 'Returned goods' }),
      el('div.gp-totals', {}, el('div', {}, el('span.muted', { text: 'Good crates' }), el('b.big', { text: ui.fmtNum(t.crates_intact, 0) })), el('div', {}, el('span.muted', { text: 'Damaged crates' }), el('b.big', { text: ui.fmtNum(t.crates_damaged, 0) })), el('div', {}, el('span.muted', { text: 'Pallets + loose (good)' }), el('b.big', { text: `${ui.fmtNum(pallets, 0)} + ${ui.fmtNum(loose, 0)}` }))),
      signatures(['Received by (store)', 'Returned by (customer / driver)']));
    const voidBtn = d.status === 'ISSUED' ? el('button.btn.danger.outline', { type: 'button', on: { click: () => voidReturn(d) } }, icon('ban'), 'Void return') : null;
    const banner = ctx.justIssued === id ? el('div.banner.ok.inline.no-print', {}, icon('check-circle'), el('div.grow', {}, el('b', { text: `Return ${d.cr_no} booked` }), el('div.small', { style: { fontWeight: 500 }, text: 'Print the return note and give it to the customer.' }))) : null; ctx.justIssued = null;
    const { doc, root } = docFrame({ header, body, actions: voidBtn, banner, printTitle: d.cr_no });
    doc.classList.add('cr-doc');
    ui.mount(host, back, root);
  };
  async function voidReturn(d) {
    const reason = await ui.promptDialog({ title: `Void ${d.cr_no}?`, label: 'Why is it being voided?', help: `Only possible while the ${ui.fmtNum(d.total_intact, 0)} good crates are still unsold and unreserved on the shelf${d.total_damaged ? ` and the ${ui.fmtNum(d.total_damaged, 0)} damaged crates are still in the scrap yard` : ''}. At least 5 characters.`, min: 5, danger: true, confirmText: 'Continue' });
    if (!reason) return;
    const act = actionFor(`cr:${id}`); const path = `/api/loading/customer-returns/${encodeURIComponent(id)}/void`; const body = { reason, confirm: true };
    const r = await run(null, async () => {
      const dry = await api.dryRun(path, body);
      const ok = await ui.reviewSheet({ title: 'Void this return?', intro: `${d.cr_no} is cancelled and its crates leave the shelf / scrap yard again. This cannot be undone.`, effects: (dry.effects || []).filter((e) => ui.toNum(e.delta) !== 0).map((e) => ({ ...e, zone: ({ FG_READY: 'Ready stock', SCRAP_YARD: 'Scrap yard' })[e.zone] || e.zone })), warnings: dry.warnings || [], unit: 'crates', decimals: 0, confirmText: 'Yes, void it', cancelText: 'No, keep it', danger: true });
      if (!ok) return null;
      return act.post(path, body);
    }, { voidMode: true, refresh: render });
    if (r) { ui.toast.ok(`${d.cr_no} voided`, { sub: 'The stock was reversed.' }); await render(); }
  }
  await render();
  return { refresh: () => (modalOpen() ? null : render()), destroy() { dead = true; } };
}
void explain; void crates;
