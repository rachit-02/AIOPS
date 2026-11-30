/**
 * Arbor admin panel — code-split: only downloaded when an admin opens it.
 *
 * Every call goes through the gateway's requireAdmin (role from the signed
 * JWT). Hiding this UI from customers is convenience; the SERVER is the gate.
 *
 *   GET  /api/admin/stats                 orders service (read)  — 14-day sales
 *   GET  /api/admin/orders?status=        orders service (read)
 *   POST /api/admin/orders/:id/status     order service (write)  — state machine enforced server-side
 *   POST /api/admin/orders/:id/refund     order service (write)  — restores stock
 *   POST /api/admin/products/:id/restock  product service
 */
const NEXT = { pending: ['paid', 'cancelled'], paid: ['packed', 'shipped', 'cancelled'], packed: ['shipped', 'cancelled'], shipped: ['delivered'] };
const REFUNDABLE = new Set(['pending', 'paid', 'packed', 'shipped', 'delivered']); // must match services/order

export async function mount(root, ctx) {
  const { api, token, esc, money, toast } = ctx;
  let tab = 'overview';
  let statusFilter = '';

  root.innerHTML = `
    <div class="admin">
      <div class="tabs admin-tabs" role="group" aria-label="Admin sections">
        <button class="navtab" data-tab="overview" aria-pressed="true">Overview</button>
        <button class="navtab" data-tab="stock" aria-pressed="false">Stock</button>
        <button class="navtab" data-tab="orders" aria-pressed="false">Orders</button>
      </div>
      <div id="adminPane" class="admin-pane" aria-live="polite"></div>
    </div>`;
  const pane = root.querySelector('#adminPane');
  const style = document.createElement('style');
  style.textContent = `
    .admin-tabs { margin-bottom: 16px; }
    .admin-kpis { display: grid; grid-template-columns: repeat(4, minmax(0,1fr)); gap: 12px; margin-bottom: 18px; }
    .admin-kpi { border: 1px solid var(--line); border-radius: var(--radius); padding: 12px; background: var(--panel-alt); }
    .admin-kpi b { display: block; font-size: 20px; }
    .admin-kpi span { font-size: 12px; color: var(--ink-dim); }
    .admin-table { width: 100%; border-collapse: collapse; font-size: 13px; }
    .admin-table th, .admin-table td { text-align: left; padding: 8px 6px; border-bottom: 1px solid var(--line); vertical-align: middle; }
    .admin-table th { font-size: 12px; color: var(--ink-dim); }
    .admin-table input[type=number] { width: 70px; padding: 6px; border-radius: 4px; border: 1px solid var(--line-strong); background: var(--panel); }
    .admin-table select { padding: 6px; border-radius: 4px; border: 1px solid var(--line-strong); background: var(--panel); }
    .admin-row-actions { display: flex; gap: 6px; flex-wrap: wrap; }
    .chart { width: 100%; height: auto; }
    .chart .bar { fill: var(--accent); }
    .chart .axis { stroke: var(--line-strong); }
    .chart text { fill: var(--ink-dim); font-size: 11px; }
    .pill { display: inline-block; padding: 2px 8px; border-radius: 999px; font-size: 12px; font-weight: 700; background: var(--panel-alt); border: 1px solid var(--line); }
    .pill.refunded, .pill.cancelled { color: var(--err); }
    .pill.delivered { color: var(--ok); }
    .low { color: var(--warn); font-weight: 700; }
    @media (max-width: 700px) { .admin-kpis { grid-template-columns: repeat(2, minmax(0,1fr)); } .admin-table .hide-sm { display: none; } }`;
  root.prepend(style);

  const fail = (r) => `<div class="state-box error" role="alert"><h3>Could not load this section</h3><p>${esc(r?.data?.error ?? `HTTP ${r?.status ?? 'network error'}`)}</p></div>`;
  const call = async (path, opts = {}) => {
    try {
      return await api(path, { token, ...opts });
    } catch {
      return { ok: false, status: 0 };
    }
  };

  function chart(days) {
    const W = 700;
    const H = 220;
    const pad = { l: 56, r: 10, t: 12, b: 34 };
    const max = Math.max(1, ...days.map((d) => d.revenue_cents));
    const bw = (W - pad.l - pad.r) / days.length;
    const y = (v) => pad.t + (H - pad.t - pad.b) * (1 - v / max);
    const bars = days.map((d, i) => {
      const x = pad.l + i * bw + 3;
      const h = H - pad.b - y(d.revenue_cents);
      return `<rect class="bar" x="${x.toFixed(1)}" y="${y(d.revenue_cents).toFixed(1)}" width="${(bw - 6).toFixed(1)}" height="${Math.max(0, h).toFixed(1)}" rx="2">
        <title>${esc(d.day)}: ${money(d.revenue_cents)} from ${d.orders} order(s)</title></rect>
        ${i % 2 === 0 ? `<text x="${(x + (bw - 6) / 2).toFixed(1)}" y="${H - pad.b + 16}" text-anchor="middle">${esc(d.day.slice(5))}</text>` : ''}`;
    }).join('');
    return `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-labelledby="chartTitle chartDesc">
      <title id="chartTitle">Revenue per day, last 14 days</title>
      <desc id="chartDesc">Bar chart. Highest day ${money(max)}. Exact values are in the table below.</desc>
      <line class="axis" x1="${pad.l}" x2="${W - pad.r}" y1="${H - pad.b}" y2="${H - pad.b}" />
      <text x="${pad.l - 6}" y="${pad.t + 4}" text-anchor="end">${money(max)}</text>
      <text x="${pad.l - 6}" y="${H - pad.b}" text-anchor="end">0</text>
      ${bars}
    </svg>`;
  }

  async function overview() {
    pane.innerHTML = '<div class="sk-btn skeleton"></div><div class="sk-btn skeleton"></div>';
    const r = await call('/admin/stats');
    if (!r.ok) return (pane.innerHTML = fail(r));
    const { totals, days, by_status: byStatus } = r.data;
    pane.innerHTML = `
      <div class="admin-kpis">
        <div class="admin-kpi"><b>${totals.orders}</b><span>orders, 14 days</span></div>
        <div class="admin-kpi"><b>${money(totals.revenue_cents)}</b><span>revenue (excl. refunds)</span></div>
        <div class="admin-kpi"><b>${money(totals.avg_order_cents)}</b><span>average order</span></div>
        <div class="admin-kpi"><b>${money(totals.refunded_cents)}</b><span>refunded</span></div>
      </div>
      ${chart(days)}
      <details><summary class="small">Show as a table</summary>
        <table class="admin-table"><thead><tr><th>Day</th><th>Orders</th><th>Revenue</th></tr></thead>
        <tbody>${days.map((d) => `<tr><td>${esc(d.day)}</td><td>${d.orders}</td><td>${money(d.revenue_cents)}</td></tr>`).join('')}</tbody></table>
      </details>
      <p class="small muted">All orders by status: ${Object.entries(byStatus).map(([k, v]) => `${esc(k === 'pending' ? 'placed' : k)} ${v}`).join(' · ')}</p>`;
  }

  async function stock() {
    const products = [...ctx.products()].sort((a, b) => a.stock - b.stock);
    pane.innerHTML = `<table class="admin-table"><caption class="sr-only">Stock by product, lowest first</caption>
      <thead><tr><th>Product</th><th class="hide-sm">Category</th><th>Stock</th><th>Restock</th></tr></thead>
      <tbody>${products.map((p) => `<tr>
        <td>${esc(p.name)}</td><td class="hide-sm">${esc(p.category)}</td>
        <td class="${p.stock <= 5 ? 'low' : ''}" id="stk-${p.id}">${p.stock}</td>
        <td><div class="admin-row-actions">
          <label class="sr-only" for="rq-${p.id}">Units to add to ${esc(p.name)}</label>
          <input type="number" id="rq-${p.id}" min="1" max="1000" value="10" />
          <button class="btn btn-ghost btn-small" data-restock="${p.id}">Restock</button></div></td>
      </tr>`).join('')}</tbody></table>`;
  }

  async function ordersPane() {
    pane.innerHTML = '<div class="sk-btn skeleton"></div>';
    const r = await call(`/admin/orders?limit=30${statusFilter ? `&status=${statusFilter}` : ''}`);
    if (!r.ok) return (pane.innerHTML = fail(r));
    const rows = r.data.orders;
    pane.innerHTML = `
      <div class="filter-row" style="margin-bottom:12px">
        <label for="admStatus" class="small"><b>Status</b></label>
        <select id="admStatus">${['', 'pending', 'paid', 'packed', 'shipped', 'delivered', 'cancelled', 'refunded']
          .map((s) => `<option value="${s}" ${s === statusFilter ? 'selected' : ''}>${s ? (s === 'pending' ? 'placed' : s) : 'All'}</option>`).join('')}</select>
      </div>
      ${rows.length ? `<table class="admin-table"><caption class="sr-only">Latest orders</caption>
        <thead><tr><th>Order</th><th class="hide-sm">Placed</th><th>Total</th><th>Status</th><th>Actions</th></tr></thead>
        <tbody>${rows.map((o) => `<tr>
          <td>#${o.id}<div class="small muted">${o.units} item(s)</div></td>
          <td class="hide-sm">${new Date(o.created_at).toLocaleString('en-GB')}</td>
          <td>${money(o.total_cents)}</td>
          <td><span class="pill ${esc(o.status)}">${esc(o.status === 'pending' ? 'placed' : o.status)}</span></td>
          <td><div class="admin-row-actions">
            ${(NEXT[o.status] ?? []).length ? `<label class="sr-only" for="ns-${o.id}">Move order ${o.id} to</label>
              <select id="ns-${o.id}">${NEXT[o.status].map((s) => `<option>${s}</option>`).join('')}</select>
              <button class="btn btn-ghost btn-small" data-move="${o.id}">Update</button>` : ''}
            ${REFUNDABLE.has(o.status) ? `<button class="btn btn-ghost btn-small" data-refund="${o.id}">Refund</button>` : ''}
          </div></td></tr>`).join('')}</tbody></table>` : '<p class="muted">No orders with this status.</p>'}`;
    pane.querySelector('#admStatus').addEventListener('change', (e) => {
      statusFilter = e.target.value;
      ordersPane();
    });
  }

  const show = () => {
    root.querySelectorAll('.admin-tabs .navtab').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.tab === tab)));
    return tab === 'overview' ? overview() : tab === 'stock' ? stock() : ordersPane();
  };

  root.querySelector('.admin-tabs').addEventListener('click', (e) => {
    const b = e.target.closest('[data-tab]');
    if (!b) return;
    tab = b.dataset.tab;
    show();
  });

  pane.addEventListener('click', async (e) => {
    const restock = e.target.closest('[data-restock]');
    const move = e.target.closest('[data-move]');
    const refund = e.target.closest('[data-refund]');
    if (restock) {
      const id = restock.dataset.restock;
      const qty = Number(pane.querySelector(`#rq-${id}`).value);
      restock.disabled = true;
      const r = await call(`/admin/products/${id}/restock`, { method: 'POST', body: { qty } });
      restock.disabled = false;
      if (!r.ok) return toast(`Restock failed: ${r.data?.error ?? r.status}`);
      pane.querySelector(`#stk-${id}`).textContent = r.data.stock;
      toast(`${r.data.name}: stock now ${r.data.stock}.`);
      await ctx.onStockChange();
    } else if (move) {
      const id = move.dataset.move;
      const status = pane.querySelector(`#ns-${id}`).value;
      const r = await call(`/admin/orders/${id}/status`, { method: 'POST', body: { status } });
      toast(r.ok ? `Order #${id} → ${status}.` : `Not changed: ${r.data?.error ?? r.status}`);
      ordersPane();
    } else if (refund) {
      const id = refund.dataset.refund;
      if (!window.confirm(`Refund order #${id}? The items go back into stock.`)) return;
      const r = await call(`/admin/orders/${id}/refund`, { method: 'POST' });
      toast(r.ok ? `Order #${id} refunded; ${r.data.restocked.length} line(s) restocked.` : `Refund refused: ${r.data?.error ?? r.status}`);
      if (r.ok) await ctx.onStockChange();
      ordersPane();
    }
  });

  await show();
}
