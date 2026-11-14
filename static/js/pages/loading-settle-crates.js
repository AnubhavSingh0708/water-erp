// loading-settle-crates.js - the optional "Who received the crates?" section of the Settle step (API_REFERENCE 0.2-I.1).
// Bottled (non-returnable) products only: rows {customer, product, crates}. Unassigned crates are fine; assigning MORE than was delivered,
// a row without a customer, or a duplicate customer for the same product blocks the submit with a plain-language reason.
// Returnable containers keep their own `customer_jars` rows (loading-settle.js) - nothing here touches them.
import * as ui from '/js/ui.js';
import { el, icon, customerButton, pickCustomer, palletEcho } from '/js/pages/loading-common.js';

const whole = (v) => { const t = String(v ?? '').trim().replace(/,/g, ''); if (!/^\d+$/.test(t)) return null; const n = Number(t); return Number.isSafeInteger(n) ? n : null; };
const uid = (() => { let i = 0; return () => `dl${++i}`; })();

/**
 * createCrateAssign({products:[{id,name,cpp}], customers, delivered(pid) -> number, onChange})
 * -> {el, restore(), body(), prune(), check(), paint(), review(), rows}
 * `el` contains the hidden JSON field (draft) - append it INSIDE the settle form before ERP.drafts.bind, then call restore() after bind.
 */
export function createCrateAssign({ products, customers, delivered, onChange = () => {} }) {
  const rows = [];   // {key, pid, cust:customerButton, qty:field, echo, err, el}
  const data = el('textarea', { name: 'customer_deliveries_draft', hidden: true });
  const body = el('div.stack');
  const root = el('section.card.cr-card', { 'aria-labelledby': 'cr-assign-h' },
    el('div.card-head', {}, el('h2', { id: 'cr-assign-h' }, icon('users'), 'Who received the crates?')),
    el('p.small.muted', { text: 'Optional. Say which customer got how many crates, so you can look it up later. Anything you leave out stays "unassigned" - that is fine.' }),
    data, body);
  const nameOf = (pid) => (products.find((p) => p.id === pid) || {}).name || 'this product';
  const cppOf = (pid) => (products.find((p) => p.id === pid) || {}).cpp;
  const mine = (pid) => rows.filter((r) => r.pid === pid);
  const qtyOf = (r) => whole(r.qty.input.value);
  const assigned = (pid) => mine(pid).reduce((s, r) => s + (qtyOf(r) || 0), 0);
  const dupOf = (r) => !!r.cust.get() && rows.some((o) => o !== r && o.pid === r.pid && o.cust.get() === r.cust.get());

  function persist() {
    data.value = !rows.length ? '' : JSON.stringify(rows.map((r) => ({ p: r.pid, c: r.cust.get(), n: r.qty.input.value })));
    data.dispatchEvent(new Event('input', { bubbles: true }));
  }
  function addRow(pid, pre = {}) {
    const r = { key: uid(), pid };
    r.cust = customerButton({ name: 'customer_deliveries[0].customer_id', label: 'Customer', customers, value: pre.customer_id || '',
      blocked: (c, cur) => (c.id !== cur && mine(pid).some((o) => o !== r && o.cust.get() === c.id) ? 'Already has a row for this product - add the crates there' : null),
      onChange: () => { changed(); } });
    r.qty = ui.field({ label: 'Crates', name: 'customer_deliveries[0].crates', type: 'int', value: pre.crates === undefined || pre.crates === null ? '' : String(pre.crates), inputmode: 'numeric', autocomplete: 'off', placeholder: '0' });
    r.qty.input.dataset.nodraft = ''; r.cust.button.dataset.nodraft = '';
    r.qty.input.addEventListener('input', changed); r.qty.input.addEventListener('focus', () => r.qty.input.select());
    r.echo = el('div.small.muted.cr-echo', { 'aria-live': 'polite' });
    r.hint = el('div.small.cr-hint', { role: 'status' });
    r.rest = el('button.chip-btn', { type: 'button', on: { click: () => { const rem = remaining(pid) + (qtyOf(r) || 0); r.qty.set(String(Math.max(0, rem))); changed(); } } });
    r.rm = el('button.btn.ghost.sm.icon.danger-text', { type: 'button', 'aria-label': `Remove this ${nameOf(pid)} row`, on: { click: () => { rows.splice(rows.indexOf(r), 1); render(); changed(); } } }, icon('trash', 'sm'));
    r.el = el('div.cr-row', { dataset: { key: r.key } }, el('div.row.cr-top', { style: { flexWrap: 'nowrap' } }, el('div.grow', {}, r.cust.el), r.rm), el('div.cr-qty', {}, r.qty.el, el('div.cr-side', {}, r.echo, r.rest)), r.hint);
    rows.push(r); return r;
  }
  const remaining = (pid) => Math.max(0, delivered(pid) - assigned(pid));

  /** Renumber input names (contract path) so server `fields` land on the right row, then repaint totals. */
  function renumber() { rows.forEach((r, i) => { r.cust.button.name = `customer_deliveries[${i}].customer_id`; r.qty.input.name = `customer_deliveries[${i}].crates`; }); }
  function render() {
    renumber();
    ui.mount(body, products.map((p) => {
      const add = el('button.btn.secondary.sm', { type: 'button', on: { click: () => { const r = addRow(p.id); render(); changed(); r.cust.focus(); } } }, icon('plus', 'sm'), 'Add a customer');
      const all = el('button.btn.secondary.sm', { type: 'button', dataset: { all: p.id }, on: { click: () => assignRemaining(p.id) } }, icon('check', 'sm'), 'Assign all remaining to...');
      return el('div.cr-product', { dataset: { product: p.id } }, el('div.cr-ptitle', {}, el('b', { text: p.name })), el('div.cr-total', { dataset: { total: p.id }, 'aria-live': 'polite' }),
        ...mine(p.id).map((r) => r.el), el('div.btn-row.cr-actions', {}, add, all));
    }));
    paint();
  }
  async function assignRemaining(pid) {
    const rem = remaining(pid); if (rem <= 0) return;
    const c = await pickCustomer({ customers, title: `Give the remaining ${ui.fmtNum(rem, 0)} crates to...`, note: `${nameOf(pid)}. A customer who already has a row gets the crates added to it.`,
      blocked: () => null });
    if (!c) return;
    const ex = mine(pid).find((r) => r.cust.get() === c.id);
    if (ex) ex.qty.set(String((qtyOf(ex) || 0) + rem)); else addRow(pid, { customer_id: c.id, crates: rem });
    render(); changed();
  }

  /** Per-product totals + per-row hints. Cheap: never rebuilds inputs, so typing keeps focus. */
  function paint() {
    products.forEach((p) => {
      const box = body.querySelector(`[data-total="${p.id}"]`); if (!box) return;
      const d = delivered(p.id); const a = assigned(p.id); const rem = d - a;
      const all = body.querySelector(`[data-all="${p.id}"]`);
      if (all) all.disabled = rem <= 0;
      let line;
      if (d <= 0) line = el('div.chk.muted', {}, icon('info', 'sm'), ' Nothing was marked as delivered for this product, so there is nothing to assign.');
      else if (rem < 0) line = el('div.chk.bad', {}, icon('alert', 'sm'), ` ${ui.fmtNum(a, 0)} of ${ui.fmtNum(d, 0)} crates assigned - ${ui.fmtNum(-rem, 0)} more than were delivered. Lower a number.`);
      else line = el('div.chk', { class: rem === 0 ? 'ok' : '' }, icon(rem === 0 ? 'check-circle' : 'info', 'sm'), rem === 0 ? ` All ${ui.fmtNum(d, 0)} crates assigned` : ` ${ui.fmtNum(a, 0)} of ${ui.fmtNum(d, 0)} crates assigned - ${ui.fmtNum(rem, 0)} unassigned`);
      ui.mount(box, line, d > 0 && cppOf(p.id) ? el('div.small.muted', { text: `${ui.fmtCrates(d, cppOf(p.id))} delivered` }) : null);
    });
    rows.forEach((r) => {
      const n = qtyOf(r); const raw = r.qty.input.value.trim();
      r.echo.textContent = palletEcho(n, cppOf(r.pid));
      const rem = remaining(r.pid);
      r.rest.hidden = !(rem > 0); r.rest.textContent = `+ remaining (${ui.fmtNum(rem, 0)})`;
      let msg = ''; let tone = 'bad';
      if (dupOf(r)) msg = 'This customer already has a row for this product. Keep one row and add the crates together.';
      else if (raw !== '' && n === null) msg = 'Whole numbers only.';
      else if (n === 0) msg = 'Use at least 1 crate, or remove the row.';
      else if (r.cust.get() && raw === '') { msg = 'Enter how many crates they received.'; tone = 'muted'; }
      else if (!r.cust.get() && raw !== '') msg = 'Choose which customer received these crates.';
      r.hint.textContent = msg; r.hint.className = `small cr-hint ${tone}`;
      r.el.classList.toggle('bad', !!msg && tone === 'bad');
    });
  }
  function changed() { persist(); paint(); onChange(); }

  /** {ok, problem} - unassigned never blocks; empty rows are ignored (pruned on submit). */
  function check() {
    for (const r of rows) {
      const empty = !r.cust.get() && r.qty.input.value.trim() === '';
      if (empty) continue;
      if (dupOf(r)) return { ok: false, problem: 'A customer appears twice for the same product.' };
      if (!r.cust.get()) return { ok: false, problem: 'Choose a customer for every crate row.' };
      const n = qtyOf(r); if (n === null || n < 1) return { ok: false, problem: 'Enter whole crate numbers (1 or more) for every customer.' };
    }
    for (const p of products) if (assigned(p.id) > delivered(p.id)) return { ok: false, problem: `You assigned more ${p.name} crates than were delivered.` };
    return { ok: true };
  }
  /** Drop completely empty rows so request indexes match the on-screen order. Returns true when something was removed. */
  function prune() {
    let gone = false;
    for (let i = rows.length - 1; i >= 0; i--) if (!rows[i].cust.get() && rows[i].qty.input.value.trim() === '') { rows.splice(i, 1); gone = true; }
    if (gone) { render(); persist(); }
    return gone;
  }
  const body_ = () => rows.filter((r) => r.cust.get() && qtyOf(r) >= 1).map((r) => ({ customer_id: r.cust.get(), product_id: r.pid, crates: qtyOf(r) }));

  /** Human summary for the review sheet: per product, who gets what and what stays unassigned. */
  function review() {
    const list = body_(); if (!list.length) return null;
    return el('div.stack.tight.cr-review', {}, el('div.section-title', { text: 'Crates by customer' }), ...products.filter((p) => mine(p.id).length).map((p) => {
      const d = delivered(p.id); const a = assigned(p.id);
      return el('div.cr-rev', {}, el('b', { text: p.name }), el('ul.list.compact', {}, mine(p.id).filter((r) => r.cust.get() && qtyOf(r) >= 1).map((r) => el('li', {}, el('div.grow', {}, el('span', { text: (customers.find((c) => c.id === r.cust.get()) || {}).name || 'Customer' })), el('b', { text: ui.fmtCrates(qtyOf(r), cppOf(p.id)) })))),
        el('div.small', { class: d - a ? 'warn-text' : 'muted', text: d - a ? `${ui.fmtNum(a, 0)} of ${ui.fmtNum(d, 0)} crates assigned - ${ui.fmtNum(d - a, 0)} unassigned` : `All ${ui.fmtNum(d, 0)} crates assigned` }));
    }));
  }
  function restore() {
    try { (JSON.parse(data.value || '[]') || []).forEach((x) => { if (x && products.some((p) => p.id === x.p)) addRow(x.p, { customer_id: customers.some((c) => c.id === x.c) ? x.c : '', crates: x.n }); }); } catch { /* ignore a bad draft */ }
    render();
  }
  render();
  return { el: root, restore, body: body_, prune, check, paint, review, render, get count() { return rows.length; } };
}
