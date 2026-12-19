
const express = require('express');
const cors = require('cors');
const fs = require('fs');
const path = require('path');

const app = express();
const PORT = process.env.PORT || 3000;

const DATA_DIR = path.join(__dirname, 'data');
const ORDERS_FILE = path.join(DATA_DIR, 'orders.json');
const LOGS_FILE = path.join(DATA_DIR, 'logs.json');
const MAX_LOGS = 500;
const VALID_STATUSES = ['Pending', 'Confirmed', 'Shipped', 'Delivered', 'Cancelled'];

app.use(cors());
app.use(express.json({ limit: '1mb' }));

// Serve storefront files (index.html, manifest.json, sw.js) from the project root
app.use(express.static(__dirname));

// Ensure data directory and JSON files exist
function ensureStorage() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  if (!fs.existsSync(ORDERS_FILE)) {
    fs.writeFileSync(ORDERS_FILE, '[]', 'utf8');
  }
  if (!fs.existsSync(LOGS_FILE)) {
    fs.writeFileSync(LOGS_FILE, '[]', 'utf8');
  }
}

function readJson(filePath) {
  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch (err) {
    return [];
  }
}

function writeJson(filePath, data) {
  fs.writeFileSync(filePath, JSON.stringify(data, null, 2), 'utf8');
}

function addLog(level, action, message, meta = null) {
  const logs = readJson(LOGS_FILE);
  const entry = {
    id: `LOG-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
    timestamp: new Date().toISOString(),
    level,
    action,
    message,
    meta
  };
  logs.unshift(entry);
  if (logs.length > MAX_LOGS) {
    logs.length = MAX_LOGS;
  }
  writeJson(LOGS_FILE, logs);
  console.log(`[${entry.timestamp}] [${level}] ${action}: ${message}`);
  return entry;
}

ensureStorage();

// ─────────────────────────────
// API Endpoints
// ─────────────────────────────

app.get('/api/health', (req, res) => {
  res.json({
    ok: true,
    service: 'EC print Order Backend',
    timestamp: new Date().toISOString()
  });
});

app.get('/api/orders', (req, res) => {
  const orders = readJson(ORDERS_FILE);
  res.json({ orders });
});

app.post('/api/orders', (req, res) => {
  const { customer, items, total, paymentMethod, orderId } = req.body || {};

  const name = customer && typeof customer.name === 'string' ? customer.name.trim() : '';
  const phone = customer && typeof customer.phone === 'string' ? customer.phone.trim() : '';
  const address = customer && typeof customer.address === 'string' ? customer.address.trim() : '';
  const pay = typeof paymentMethod === 'string' && paymentMethod.trim() ? paymentMethod.trim() : 'UPI';

  if (!name || !phone || !address) {
    addLog('WARN', 'ORDER_REJECTED', 'Missing customer name, phone, or address.');
    return res.status(400).json({ error: 'Customer name, phone, and address are required.' });
  }

  if (!Array.isArray(items) || items.length === 0) {
    addLog('WARN', 'ORDER_REJECTED', `Empty item list from customer "${name}".`);
    return res.status(400).json({ error: 'Order must contain at least one item.' });
  }

  const normalizedItems = items
    .map((item) => ({
      id: item.id ?? null,
      name: String(item.name || 'Item').trim(),
      price: Number(item.price) || 0,
      qty: Math.max(1, Number(item.qty) || 1)
    }))
    .filter((item) => item.name);

  const computedTotal = normalizedItems.reduce((sum, item) => sum + item.price * item.qty, 0);
  const finalTotal = Number.isFinite(Number(total)) && Number(total) > 0 ? Number(total) : computedTotal;

  const newOrder = {
    orderId:
      typeof orderId === 'string' && orderId.trim()
        ? orderId.trim().replace(/^#/, '')
        : `EC-${Math.floor(100000 + Math.random() * 900000)}`,
    createdAt: new Date().toISOString(),
    status: 'Pending',
    customer: { name, phone, address },
    items: normalizedItems,
    total: finalTotal,
    paymentMethod: pay
  };

  const orders = readJson(ORDERS_FILE);
  orders.unshift(newOrder);
  writeJson(ORDERS_FILE, orders);

  addLog(
    'INFO',
    'ORDER_PLACED',
    `Order #${newOrder.orderId} placed by ${name} (${phone}) for ₹${finalTotal.toLocaleString('en-IN')}.`,
    { orderId: newOrder.orderId, itemCount: normalizedItems.reduce((s, i) => s + i.qty, 0), paymentMethod: pay }
  );

  return res.status(201).json({ ok: true, order: newOrder });
});

app.patch('/api/orders/:orderId/status', (req, res) => {
  const targetId = String(req.params.orderId || '').trim();
  const nextStatus = req.body && typeof req.body.status === 'string' ? req.body.status.trim() : '';

  if (!VALID_STATUSES.includes(nextStatus)) {
    return res.status(400).json({ error: `Status must be one of: ${VALID_STATUSES.join(', ')}` });
  }

  const orders = readJson(ORDERS_FILE);
  const order = orders.find((o) => o.orderId === targetId);
  if (!order) {
    return res.status(404).json({ error: 'Order not found.' });
  }

  const prevStatus = order.status;
  order.status = nextStatus;
  order.updatedAt = new Date().toISOString();
  writeJson(ORDERS_FILE, orders);

  addLog('INFO', 'STATUS_UPDATED', `Order #${order.orderId} changed from ${prevStatus} to ${nextStatus}.`);
  return res.json({ ok: true, order });
});

app.delete('/api/orders/:orderId', (req, res) => {
  const targetId = String(req.params.orderId || '').trim();
  const orders = readJson(ORDERS_FILE);
  const idx = orders.findIndex((o) => o.orderId === targetId);

  if (idx === -1) {
    return res.status(404).json({ error: 'Order not found.' });
  }

  const [removed] = orders.splice(idx, 1);
  writeJson(ORDERS_FILE, orders);

  addLog('WARN', 'ORDER_DELETED', `Order #${removed.orderId} (${removed.customer.name}) was deleted.`);
  return res.json({ ok: true });
});

app.get('/api/logs', (req, res) => {
  const logs = readJson(LOGS_FILE);
  res.json({ logs });
});

app.delete('/api/logs', (req, res) => {
  writeJson(LOGS_FILE, []);
  addLog('INFO', 'LOGS_CLEARED', 'Activity logs were cleared from the admin website.');
  res.json({ ok: true });
});

// ─────────────────────────────
// Admin Orders & Logs Website
// ─────────────────────────────

const ADMIN_HTML = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>EC print — Orders &amp; Logs Dashboard</title>
  <style>
    :root {
      --bg: #0f0a1f;
      --surface: #191130;
      --elevated: #241845;
      --purple: #6d28d9;
      --blue: #2563eb;
      --lavender: #c4b5fd;
      --magenta: #d946ef;
      --text: #faf5ff;
      --soft: #c4b5fd;
      --border: rgba(196, 181, 253, 0.2);
      --green: #22c55e;
      --amber: #f59e0b;
      --red: #ef4444;
    }
    * { box-sizing: border-box; margin: 0; padding: 0; font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; }
    body {
      background:
        radial-gradient(circle at 12% 10%, rgba(217, 70, 239, 0.16), transparent 42%),
        radial-gradient(circle at 88% 15%, rgba(37, 99, 235, 0.2), transparent 45%),
        var(--bg);
      color: var(--text);
      min-height: 100vh;
    }
    header {
      background: linear-gradient(135deg, #4c1d95 0%, var(--purple) 52%, var(--blue) 100%);
      padding: 16px 20px;
      box-shadow: 0 6px 24px rgba(0, 0, 0, 0.45);
    }
    .header-inner {
      max-width: 1240px;
      margin: 0 auto;
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 12px;
      flex-wrap: wrap;
    }
    .brand { display: flex; align-items: center; gap: 10px; }
    .mark {
      width: 38px; height: 38px; border-radius: 11px;
      background: linear-gradient(135deg, var(--magenta), #ddd6fe);
      color: #16092e; font-weight: 900; display: grid; place-items: center;
    }
    h1 { font-size: 1.2rem; font-weight: 900; }
    .sub { font-size: 0.78rem; color: #ddd6fe; }
    .actions { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
    .btn {
      background: rgba(255, 255, 255, 0.14);
      border: 1px solid rgba(255, 255, 255, 0.28);
      color: #fff;
      padding: 7px 13px;
      border-radius: 10px;
      font-size: 0.8rem;
      font-weight: 700;
      cursor: pointer;
      text-decoration: none;
    }
    .btn-primary { background: linear-gradient(135deg, var(--magenta), var(--blue)); border-color: transparent; }
    .btn-danger { background: rgba(239, 68, 68, 0.18); border-color: rgba(239, 68, 68, 0.5); color: #fca5a5; }
    main { max-width: 1240px; margin: 0 auto; padding: 18px 20px 40px; }
    .kpis {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
      gap: 12px;
      margin-bottom: 18px;
    }
    .kpi {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 14px;
      padding: 14px 16px;
    }
    .kpi-label { font-size: 0.76rem; color: var(--soft); font-weight: 600; }
    .kpi-val { font-size: 1.55rem; font-weight: 900; margin-top: 4px; }
    .panel {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 16px;
      padding: 16px;
      margin-bottom: 18px;
    }
    .panel-head {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 10px;
      margin-bottom: 12px;
      flex-wrap: wrap;
    }
    .panel-head h2 { font-size: 1.02rem; font-weight: 800; color: #ddd6fe; }
    .filters { display: flex; gap: 8px; flex-wrap: wrap; }
    input, select {
      background: var(--bg);
      border: 1px solid var(--border);
      color: var(--text);
      padding: 7px 11px;
      border-radius: 9px;
      font-size: 0.82rem;
      outline: none;
    }
    input:focus, select:focus { border-color: var(--magenta); }
    .table-wrap { overflow-x: auto; }
    table { width: 100%; border-collapse: collapse; min-width: 780px; }
    th, td {
      text-align: left;
      padding: 10px 10px;
      border-bottom: 1px solid var(--border);
      font-size: 0.83rem;
      vertical-align: top;
    }
    th { color: #ddd6fe; font-size: 0.75rem; text-transform: uppercase; letter-spacing: 0.4px; }
    .muted { color: var(--soft); font-size: 0.76rem; margin-top: 2px; }
    .item-line { margin-bottom: 2px; }
    .badge {
      display: inline-block;
      font-size: 0.7rem;
      font-weight: 800;
      padding: 2px 7px;
      border-radius: 6px;
    }
    .INFO { background: rgba(34, 197, 94, 0.16); color: #86efac; }
    .WARN { background: rgba(245, 158, 11, 0.16); color: #fcd34d; }
    .ERROR { background: rgba(239, 68, 68, 0.18); color: #fca5a5; }
    .log-list { display: flex; flex-direction: column; gap: 8px; max-height: 360px; overflow-y: auto; }
    .log-row {
      background: var(--bg);
      border: 1px solid var(--border);
      border-radius: 10px;
      padding: 9px 12px;
      display: flex;
      justify-content: space-between;
      align-items: flex-start;
      gap: 12px;
      font-size: 0.82rem;
    }
    .empty { color: var(--soft); font-size: 0.86rem; padding: 12px 0; }
    .del-btn {
      background: transparent;
      border: 1px solid rgba(239, 68, 68, 0.45);
      color: #fca5a5;
      padding: 4px 8px;
      border-radius: 7px;
      font-size: 0.74rem;
      cursor: pointer;
    }
  </style>
</head>
<body>
  <header>
    <div class="header-inner">
      <div class="brand">
        <div class="mark">EC</div>
        <div>
          <h1>EC print — Orders &amp; Logs Dashboard</h1>
          <div class="sub">Live customer orders, delivery details &amp; server activity log</div>
        </div>
      </div>
      <div class="actions">
        <a class="btn" href="/">Open Store</a>
        <label style="font-size:0.78rem; display:flex; align-items:center; gap:5px; cursor:pointer;">
          <input id="auto-refresh" type="checkbox" checked /> Auto-refresh (5s)
        </label>
        <button class="btn btn-primary" type="button" onclick="loadAll()">Refresh</button>
      </div>
    </div>
  </header>

  <main>
    <section class="kpis">
      <div class="kpi"><div class="kpi-label">Total Orders</div><div class="kpi-val" id="kpi-orders">0</div></div>
      <div class="kpi"><div class="kpi-label">Pending Orders</div><div class="kpi-val" id="kpi-pending">0</div></div>
      <div class="kpi"><div class="kpi-label">Total Revenue</div><div class="kpi-val" id="kpi-revenue">₹0</div></div>
      <div class="kpi"><div class="kpi-label">Log Events</div><div class="kpi-val" id="kpi-logs">0</div></div>
    </section>

    <section class="panel">
      <div class="panel-head">
        <h2>Orders &amp; Customer Details</h2>
        <div class="filters">
          <input id="search-box" type="search" placeholder="Search order ID, name, phone..." oninput="renderOrders()" />
          <select id="status-filter" onchange="renderOrders()">
            <option value="All">All Statuses</option>
            <option value="Pending">Pending</option>
            <option value="Confirmed">Confirmed</option>
            <option value="Shipped">Shipped</option>
            <option value="Delivered">Delivered</option>
            <option value="Cancelled">Cancelled</option>
          </select>
        </div>
      </div>
      <div class="table-wrap" id="orders-container"></div>
    </section>

    <section class="panel">
      <div class="panel-head">
        <h2>Activity Log</h2>
        <button class="btn btn-danger" type="button" onclick="clearLogs()">Clear Logs</button>
      </div>
      <div class="log-list" id="logs-container"></div>
    </section>
  </main>

  <script>
    const STATUSES = ['Pending', 'Confirmed', 'Shipped', 'Delivered', 'Cancelled'];
    let allOrders = [];
    let allLogs = [];

    function esc(str) {
      return String(str ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
    }

    function fmtTime(iso) {
      if (!iso) return '';
      const d = new Date(iso);
      return d.toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' });
    }

    async function loadAll() {
      try {
        const [ordersRes, logsRes] = await Promise.all([
          fetch('/api/orders'),
          fetch('/api/logs')
        ]);
        const ordersData = await ordersRes.json();
        const logsData = await logsRes.json();
        allOrders = Array.isArray(ordersData.orders) ? ordersData.orders : [];
        allLogs = Array.isArray(logsData.logs) ? logsData.logs : [];
        renderKpis();
        renderOrders();
        renderLogs();
      } catch (err) {
        console.error('Failed to load dashboard data:', err);
      }
    }

    function renderKpis() {
      const pending = allOrders.filter((o) => o.status === 'Pending').length;
      const revenue = allOrders
        .filter((o) => o.status !== 'Cancelled')
        .reduce((sum, o) => sum + (Number(o.total) || 0), 0);
      document.getElementById('kpi-orders').textContent = allOrders.length;
      document.getElementById('kpi-pending').textContent = pending;
      document.getElementById('kpi-revenue').textContent = '₹' + revenue.toLocaleString('en-IN');
      document.getElementById('kpi-logs').textContent = allLogs.length;
    }

    function renderOrders() {
      const q = document.getElementById('search-box').value.trim().toLowerCase();
      const status = document.getElementById('status-filter').value;
      const filtered = allOrders.filter((o) => {
        const statusOk = status === 'All' || o.status === status;
        const text = [
          o.orderId,
          o.customer?.name,
          o.customer?.phone,
          o.customer?.address,
          ...(o.items || []).map((i) => i.name)
        ].join(' ').toLowerCase();
        return statusOk && text.includes(q);
      });

      const container = document.getElementById('orders-container');
      if (filtered.length === 0) {
        container.innerHTML = '<div class="empty">No orders found yet.</div>';
        return;
      }

      const rows = filtered.map((o) => {
        const itemsHtml = (o.items || [])
          .map((i) => '<div class="item-line">' + esc(i.name) + ' × ' + esc(i.qty) + '</div>')
          .join('');
        const options = STATUSES.map(
          (s) => '<option value="' + s + '"' + (o.status === s ? ' selected' : '') + '>' + s + '</option>'
        ).join('');
        return '<tr>' +
          '<td><strong>#' + esc(o.orderId) + '</strong><div class="muted">' + esc(fmtTime(o.createdAt)) + '</div></td>' +
          '<td><strong>' + esc(o.customer?.name) + '</strong><div class="muted">' + esc(o.customer?.phone) + '</div><div class="muted">' + esc(o.customer?.address) + '</div></td>' +
          '<td>' + itemsHtml + '</td>' +
          '<td><strong>₹' + Number(o.total || 0).toLocaleString('en-IN') + '</strong><div class="muted">' + esc(o.paymentMethod) + '</div></td>' +
          '<td><select onchange="updateStatus(\\'' + esc(o.orderId) + '\\', this.value)">' + options + '</select></td>' +
          '<td><button class="del-btn" type="button" onclick="deleteOrder(\\'' + esc(o.orderId) + '\\')">Delete</button></td>' +
        '</tr>';
      }).join('');

      container.innerHTML =
        '<table><thead><tr>' +
        '<th>Order</th><th>Customer</th><th>Items</th><th>Total &amp; Payment</th><th>Status</th><th>Action</th>' +
        '</tr></thead><tbody>' + rows + '</tbody></table>';
    }

    function renderLogs() {
      const container = document.getElementById('logs-container');
      if (allLogs.length === 0) {
        container.innerHTML = '<div class="empty">No log events yet.</div>';
        return;
      }
      container.innerHTML = allLogs.map((l) =>
        '<div class="log-row">' +
          '<div><span class="badge ' + esc(l.level) + '">' + esc(l.level) + '</span> <strong>' + esc(l.action) + '</strong> — ' + esc(l.message) + '</div>' +
          '<div class="muted" style="white-space:nowrap;">' + esc(fmtTime(l.timestamp)) + '</div>' +
        '</div>'
      ).join('');
    }

    async function updateStatus(orderId, status) {
      await fetch('/api/orders/' + encodeURIComponent(orderId) + '/status', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status })
      });
      loadAll();
    }

    async function deleteOrder(orderId) {
      if (!confirm('Delete order #' + orderId + '?')) return;
      await fetch('/api/orders/' + encodeURIComponent(orderId), { method: 'DELETE' });
      loadAll();
    }

    async function clearLogs() {
      if (!confirm('Clear all activity logs?')) return;
      await fetch('/api/logs', { method: 'DELETE' });
      loadAll();
    }

    loadAll();
    setInterval(() => {
      if (document.getElementById('auto-refresh').checked) {
        loadAll();
      }
    }, 5000);
  </script>
</body>
</html>`;

app.get('/admin', (req, res) => {
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.send(ADMIN_HTML);
});

app.listen(PORT, '0.0.0.0', () => {
  addLog('INFO', 'SERVER_STARTED', `EC print backend running on http://localhost:${PORT} (Admin: /admin)`);
});
