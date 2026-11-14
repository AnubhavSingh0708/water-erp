// loading-deliveries.js - "Deliveries" tab: who received how many crates of which bottled product (API_REFERENCE 0.2-I.1).
// Two views over the same filters: "By customer" (GET /deliveries/summary) and "All deliveries" (GET /deliveries, newest first, trip links).
// No CSV: the deliveries endpoints do not offer ?format=csv (see docs/notes-W5.md).
import { api } from '/js/api.js';
import * as ui from '/js/ui.js';
import { ERP } from '/js/shell.js';
import { el, icon, customerButton, crates } from '/js/pages/loading-common.js';

// filters survive going to a trip and coming back (module state, not storage: a reload starts clean)
const state = { view: 'customer', customer: '', product: '', from: '', to: '' };
const PAGE = 25;

export async function mountDeliveries(host, ctx) {
  let dead = false; let offset = 0; let seq = 0;
  const [customers, products] = await Promise.all([api.get('/api/ref/customers').catch(() => []), api.get('/api/ref/products').catch(() => [])]);
  const bottled = products.filter((p) => p.kind !== 'RETURNABLE');
  const cppOf = new Map(products.map((p) => [p.id, p.crates_per_pallet]));

  const cust = customerButton({ name: 'dv_customer', label: 'Customer', customers, value: state.customer, placeholder: 'All customers', clearable: true, onChange: (v) => { state.customer = v; apply(); } });
  const prod = ui.field({ label: 'Product', name: 'dv_product', type: 'select', value: state.product, options: [{ value: '', label: 'All products' }, ...bottled.map((p) => ({ value: p.id, label: p.name }))] });
  const from = ui.field({ label: 'From date', name: 'dv_from', type: 'date', value: state.from });
  const to = ui.field({ label: 'To date', name: 'dv_to', type: 'date', value: state.to });
  const today = ui.todayPlant();
  const presets = [['Today', today, today], ['Last 7 days', ui.addDays(today, -6), today], ['Last 30 days', ui.addDays(today, -29), today], ['All dates', '', '']];
  const chips = el('div.chips', { role: 'group', 'aria-label': 'Quick date ranges' }, presets.map(([label, f, t]) => el('button.chip-btn', { type: 'button', on: { click: () => { from.set(f); to.set(t); apply(); } } }, label)));
  const count = el('span.count-pill', { hidden: true });
  const clear = el('button.btn.ghost.sm', { type: 'button', on: { click: () => { cust.set(''); prod.set(''); from.set(''); to.set(''); apply(); } } }, icon('x', 'sm'), 'Clear filters');
  const fields = el('div.stack.tight', {}, cust.el, el('div.form-grid.dv-grid', {}, prod.el, from.el, to.el), chips, el('div.btn-row.end', {}, clear));
  const box = ui.collapsible(el('span', {}, 'Filters ', count), fields, { icon: 'filter', open: window.matchMedia('(min-width: 768px)').matches || !!(state.customer || state.product || state.from || state.to) });
  box.classList.add('filter-box');
  const seg = ui.segmented({ label: 'Deliveries view', value: state.view, options: [{ value: 'customer', label: 'By customer' }, { value: 'list', label: 'All deliveries' }], onChange: (v) => { state.view = v; offset = 0; paint(true); } });
  const warn = el('div', { 'aria-live': 'polite' });
  const out = el('div.stack');
  host.append(el('div.page-head', {}, el('div', {}, el('p.sub', { text: ERP.godown.currentName() ? `Crates delivered to customers, from trips settled at ${ERP.godown.currentName()}` : 'Crates delivered to customers, from settled trips' }))),
    box, seg.el, warn, out);

  const query = () => ({ ...ERP.godown.param(), customer_id: state.customer, product_id: state.product, from: state.from, to: state.to });
  function apply() {
    state.customer = cust.get(); state.product = prod.get(); state.from = from.get(); state.to = to.get();
    const n = [state.customer, state.product, state.from, state.to].filter(Boolean).length; count.hidden = !n; count.textContent = String(n);
    ui.clear(warn);
    if (state.from && state.to && state.from > state.to) { ui.mount(warn, el('div.banner.warn.inline', {}, icon('alert'), el('div.grow', { text: 'The "From" date is after the "To" date - nothing can match. Swap them.' }))); }
    offset = 0; return paint(true);
  }
  [prod, from, to].forEach((f) => f.input.addEventListener('change', apply));

  const filtered = () => !!(state.customer || state.product || state.from || state.to);
  async function paint(skeleton) {
    const mine = ++seq;
    if (skeleton) ui.mount(out, ui.skeletonCards(3));
    try {
      if (state.view === 'customer') {
        const r = await api.get('/api/loading/deliveries/summary', { ...query(), limit: PAGE, offset });
        if (dead || mine !== seq) return;
        ui.mount(out, summaryView(r));
      } else {
        const r = await api.get('/api/loading/deliveries', { ...query(), limit: PAGE, offset });
        if (dead || mine !== seq) return;
        ui.mount(out, listView(r));
      }
    } catch (e) {
      if (e.redirecting || dead || mine !== seq) return;
      if (e.network && out.querySelector('.dv-cust, .tbl')) ui.toast.warn('Showing the last data - server unreachable', { ms: 3000 });
      else ui.mount(out, ui.errorState(e, () => paint(true)));
    }
  }
  const emptyState = () => ({ icon: 'users', title: filtered() ? 'No deliveries match these filters' : 'No deliveries recorded yet', text: filtered() ? 'Try a wider date range or clear the filters.' : 'When a trip is settled you can say which customers received the crates - they appear here.', action: filtered() ? { label: 'Clear filters', icon: 'x', onClick: () => clear.click() } : null });

  function summaryView(r) {
    const t = r.totals || {};
    if (!r.items.length) return ui.empty(emptyState());
    return el('div.stack', {},
      el('div.ld-stats.two', {}, [['Customers', t.customers, 'info'], ['Crates delivered', t.crates, 'ok']].map(([l, v, tone]) => el('div.ld-stat', { class: tone }, el('b', { text: ui.fmtNum(v, 0) }), el('span', { text: l })))),
      el('div.ld-grid', {}, r.items.map((c) => el('article.dv-cust', {},
        el('div.tc-top', {}, el('div.grow', {}, el('b.dv-name', { text: c.customer_name }), el('div.small.muted', { text: [c.customer_code, `${ui.fmtNum(c.trips, 0)} trip${c.trips === 1 ? '' : 's'}`].filter(Boolean).join(' - ') })),
          el('div.dv-total', {}, el('b', { text: ui.fmtNum(c.total_crates, 0) }), el('span', { text: 'crates' }))),
        el('ul.list.compact.dv-prods', {}, c.products.map((p) => el('li', {}, el('div.grow', { text: p.product_name }), el('b', { text: crates(p.crates, cppOf.get(p.product_id)) })))),
        el('div.btn-row', {}, el('button.btn.secondary.sm', { type: 'button', on: { click: () => { cust.set(c.customer_id); state.view = 'list'; seg.set('list'); apply(); } } }, icon('list', 'sm'), 'See these deliveries'))))),
      r.total > PAGE ? ui.pager({ total: r.total, limit: PAGE, offset, onPage: (o) => { offset = o; paint(true); } }) : null);
  }
  function listView(r) {
    return el('div.stack', {}, ui.cardsTable({
      columns: [
        { label: 'Customer', cls: 'k', render: (d) => [el('b', { text: d.customer_name }), el('small', { text: d.customer_code || '' })] },
        { label: 'Crates', cls: 's num', render: (d) => el('b', { text: ui.fmtNum(d.crates, 0) }) },
        { label: 'Product', cls: 'w', render: (d) => [el('span', { text: d.product_name }), el('small.muted.dv-sub', { text: crates(d.crates, cppOf.get(d.product_id)) })] },
        { label: 'Trip', render: (d) => el('button.btn.ghost.sm.dv-trip', { type: 'button', 'aria-label': `Open trip ${d.trip_no}`, on: { click: () => ctx.go(`trip=${d.trip_id}`) } }, icon('truck', 'sm'), d.trip_no) },
        { label: 'Settled', render: (d) => ui.fmtDateTime(d.settled_at) },
        { label: 'Godown', hideMobile: true, render: (d) => d.location_name },
      ], rows: r.items, emptyState: emptyState(), caption: 'Deliveries to customers',
    }), r.total > PAGE ? ui.pager({ total: r.total, limit: PAGE, offset, onPage: (o) => { offset = o; paint(true); } }) : null);
  }

  await apply();
  return { refresh: () => paint(false), destroy() { dead = true; } };
}
