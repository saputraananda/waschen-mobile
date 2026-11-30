// Semua query: SELECT saja. Kolom dicek dengan SHOW COLUMNS:
// mst_customer(name,phone), mst_method_laundry(name), tr_item_progress_photo(progress_id), mst_role(employee_id,employee_name,role).
const cfg = require('./config.cjs');

const IDS = cfg.OUTLET_IDS.join(',');
const W = `t.source='POS' AND t.order_no LIKE 'WL%' AND t.outlet_id IN (${IDS}) AND t.created_at BETWEEN ? AND ?`;
const P = [cfg.PERIOD_START, cfg.PERIOD_END];

async function getRoles(c) {
  const [r] = await c.query('SELECT employee_id,employee_name,role FROM mst_role');
  const m = {};
  for (const x of r) if (!m[x.employee_id]) m[x.employee_id] = { name: x.employee_name, role: x.role };
  return m;
}

async function getNotas(c) {
  const [r] = await c.query(
    `SELECT t.*, o.name AS outlet_name, cu.name AS cust_name, cu.phone AS cust_phone, sh.shift_number
     FROM tr_transaction t
     JOIN mst_outlet o ON o.id=t.outlet_id
     LEFT JOIN mst_customer cu ON cu.id=t.customer_id
     LEFT JOIN tr_cashier_shift sh ON sh.id=t.shift_id
     WHERE ${W} ORDER BY t.created_at, t.id`, P);
  return r;
}

async function getItems(c) {
  const [r] = await c.query(
    `SELECT d.*, m.name AS method_name
     FROM tr_transaction_detail d
     JOIN tr_transaction t ON t.id=d.transaction_id
     LEFT JOIN mst_method_laundry m ON m.id=d.laundry_method_id
     WHERE ${W} ORDER BY d.transaction_id, d.id`, P);
  return r;
}

async function getPayments(c) {
  const [r] = await c.query(
    `SELECT p.* FROM tr_payment_log p JOIN tr_transaction t ON t.id=p.transaction_id
     WHERE ${W} ORDER BY p.id`, P);
  return r;
}

async function getStatusLog(c) {
  const [r] = await c.query(
    `SELECT l.* FROM tr_transaction_status_log l JOIN tr_transaction t ON t.id=l.transaction_id
     WHERE ${W} ORDER BY l.id`, P);
  return r;
}

async function getRefunds(c) {
  const [r] = await c.query(
    `SELECT r.* FROM tr_transaction_refund r JOIN tr_transaction t ON t.id=r.transaction_id
     WHERE ${W} ORDER BY r.id`, P);
  return r;
}

async function getShifts(c) {
  const [r] = await c.query(
    `SELECT s.*, o.name AS outlet_name FROM tr_cashier_shift s JOIN mst_outlet o ON o.id=s.outlet_id
     WHERE s.outlet_id IN (${IDS}) AND s.opened_at BETWEEN ? AND ? ORDER BY s.opened_at, s.id`, P);
  return r;
}

// Semua pengerjaan produksi di outlet cakupan sejak awal periode (WL maupun Smartlink)
async function getProgress(c) {
  const [r] = await c.query(
    `SELECT p.*, t.order_no, t.source, d.service_name,
            (SELECT COUNT(*) FROM tr_item_progress_photo f WHERE f.progress_id=p.id) AS photos
     FROM tr_item_progress p
     JOIN tr_transaction t ON t.id=p.transaction_id
     LEFT JOIN tr_transaction_detail d ON d.id=p.transaction_detail_id
     WHERE p.outlet_id IN (${IDS}) AND p.created_at BETWEEN ? AND ? ORDER BY p.created_at, p.id`, P);
  return r;
}

async function getAll(c) {
  const [roles, notas, items, payments, statusLog, refunds, shifts, progress] = await Promise.all([
    getRoles(c), getNotas(c), getItems(c), getPayments(c), getStatusLog(c), getRefunds(c), getShifts(c), getProgress(c),
  ]);
  return { roles, notas, items, payments, statusLog, refunds, shifts, progress };
}

module.exports = { getRoles, getNotas, getItems, getPayments, getStatusLog, getRefunds, getShifts, getProgress, getAll };
