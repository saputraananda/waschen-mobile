// Stok outlet Waschen — model WMS (AloraSuperApp/agent/WarehouseWaschen.md bagian B, Tahap 5).
// Mobile hanya "Set" sisa stok (SO Outlet). Logika sama dengan POS & SuperApp (outletStock.js).
import { formatWibSqlDateTime } from './wib.js';

const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

export async function setOutletStock(conn, {
  outletId, itemId, qty, employeeId = null, notes = 'Set Waschen Mobile'
}) {
  const when = formatWibSqlDateTime();
  const [rows] = await conn.query(
    'SELECT id, qty_current FROM tr_inventory_stock WHERE outlet_id = ? AND item_id = ? AND is_active = 1 FOR UPDATE',
    [outletId, itemId]
  );
  const stock = rows[0];
  if (!stock) return null;
  const before = r2(stock.qty_current);
  const after = r2(qty);
  const [count] = await conn.query(
    `INSERT INTO tr_stock_count
       (location_type, location_id, item_id, qty_counted, qty_system_before, source, employee_id, counted_at, notes)
     VALUES ('outlet', ?, ?, ?, ?, 'outlet', ?, ?, ?)`,
    [outletId, itemId, after, before, employeeId, when, notes]
  );
  await conn.query('UPDATE tr_inventory_stock SET qty_current = ?, updated_at = NOW() WHERE id = ?', [after, stock.id]);
  await conn.query(
    `INSERT INTO tr_inventory_log
       (outlet_id, item_id, stock_id, movement_type, qty, qty_before, qty_after, employee_id, reference_type, reference_id, notes, created_at)
     VALUES (?, ?, ?, 'Adjust', ?, ?, ?, ?, 'set', ?, ?, ?)`,
    [outletId, itemId, stock.id, r2(Math.abs(after - before)), before, after, employeeId, count.insertId, notes, when]
  );
  return { qtyBefore: before, qtyAfter: after, at: when };
}

/**
 * Kabari POS My Waschen agar layar Inventory langsung memuat ulang.
 * Env: WASCHEN_POS_API_URL / WASCHEN_POS_PUBLIC_URL + WASCHEN_POS_TOKEN (sama dengan POS).
 */
export function notifyPosDistribution(outletIds) {
  const token = process.env.WASCHEN_POS_TOKEN || '';
  const base = String(process.env.WASCHEN_POS_API_URL || process.env.WASCHEN_POS_PUBLIC_URL || '').replace(/\/+$/, '');
  const ids = [...new Set((outletIds || []).map(Number).filter(Boolean))];
  if (!token || !base || !ids.length) return;
  fetch(`${base}/api/internal/distribution-updated`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Complaint-Sync-Token': token },
    body: JSON.stringify({ outletIds: ids }),
    signal: AbortSignal.timeout(5000)
  }).catch((err) => console.warn('[notifyPosDistribution] skipped:', err.cause?.code || err.message));
}

/** Kabari POS bahwa stok outlet berubah. */
export function notifyPosStock(outletId) {
  const token = process.env.WASCHEN_POS_TOKEN || '';
  const base = String(process.env.WASCHEN_POS_API_URL || process.env.WASCHEN_POS_PUBLIC_URL || '').replace(/\/+$/, '');
  if (!token || !base || !outletId) return;
  fetch(`${base}/api/internal/stock-updated`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Complaint-Sync-Token': token },
    body: JSON.stringify({ outletIds: [outletId], kind: 'stock', source: 'mobile' }),
    signal: AbortSignal.timeout(5000)
  }).catch((err) => console.warn('[notifyPosStock] skipped:', err.cause?.code || err.message));
}
