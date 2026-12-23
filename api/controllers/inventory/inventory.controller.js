import { myWaschenPool } from '../../db/pool.js';
import { setOutletStock, notifyPosStock } from '../../utils/outletStock.js';
import { emitDataChange } from '../../socket/io.js';

const OWNER_ROLES = ['Frontliner', 'Washing Staff', 'Ironing Staff', 'Packing Staff', 'Delivery Staff'];

export const listMyStock = async (req, res) => {
  try {
    const outletId = Number(req.user.assignedOutletId);
    if (!outletId) {
      return res.status(400).json({ success: false, message: 'Outlet belum ditetapkan untuk akun ini.' });
    }
    const role = String(req.query.role || '').trim();
    if (role && !OWNER_ROLES.includes(role)) {
      return res.status(400).json({ success: false, message: 'Role tidak valid' });
    }

    const params = [outletId];
    let roleSql = '';
    if (role) {
      roleSql = ' AND FIND_IN_SET(?, i.owner_role)';
      params.push(role);
    }

    const [[outlet]] = await myWaschenPool.query(
      'SELECT name, full_name FROM mst_outlet WHERE id = ? LIMIT 1',
      [outletId]
    );
    const [rows] = await myWaschenPool.query(
      `SELECT s.id AS stock_id, i.id AS item_id, i.name, i.owner_role, u.symbol AS unit,
              s.qty_current, s.min_stock
       FROM tr_inventory_stock s
       INNER JOIN mst_inventory_item i ON i.id = s.item_id AND i.is_active = 1
       LEFT JOIN mst_unit u ON u.id = i.unit_id
       WHERE s.outlet_id = ? AND s.is_active = 1${roleSql}
       ORDER BY i.name ASC`,
      params
    );
    // Set / SO terakhir per item (tabel WMS dibuat SuperApp saat start)
    let last = [];
    try {
      [last] = await myWaschenPool.query(
        `SELECT c.item_id, c.qty_counted, c.source, DATE_FORMAT(c.counted_at, '%Y-%m-%dT%H:%i:%s+07:00') AS counted_at
         FROM tr_stock_count c
         JOIN (SELECT item_id, MAX(id) AS id FROM tr_stock_count
               WHERE location_type = 'outlet' AND location_id = ? GROUP BY item_id) x ON x.id = c.id`,
        [outletId]
      );
    } catch (err) {
      if (err?.code !== 'ER_NO_SUCH_TABLE') throw err;
    }
    const lastMap = new Map(last.map((c) => [Number(c.item_id), c]));
    rows.forEach((r) => {
      const c = lastMap.get(Number(r.item_id));
      r.last_set_at = c?.counted_at || null;
      r.last_set_source = c?.source || null;
    });

    return res.json({
      success: true,
      data: {
        outletId,
        outletName: outlet?.full_name || outlet?.name || '',
        items: rows
      }
    });
  } catch (error) {
    console.error('listMyStock:', error);
    return res.status(500).json({ success: false, message: 'Gagal memuat stok' });
  }
};

/**
 * POST /api/inventory/opname  { item_id, qty }
 * Model WMS: hanya "Set" sisa stok (SO Outlet). Input pemakaian sudah tidak dipakai.
 */
export const saveOpname = async (req, res) => {
  const outletId = Number(req.user.assignedOutletId);
  const itemId = Number(req.body?.item_id);
  const qty = Number(req.body?.qty);
  if (!outletId) {
    return res.status(400).json({ success: false, message: 'Outlet belum ditetapkan untuk akun ini.' });
  }
  if (req.body?.mode && req.body.mode !== 'set') {
    return res.status(410).json({ success: false, message: 'Input pemakaian sudah tidak dipakai. Gunakan Set sisa stok.' });
  }
  if (!itemId || !Number.isFinite(qty) || qty < 0) {
    return res.status(400).json({ success: false, message: 'Sisa stok tidak valid' });
  }

  const employeeId = Number(req.user.employee_id) || null;
  const conn = await myWaschenPool.getConnection();
  try {
    await conn.beginTransaction();
    const r = await setOutletStock(conn, { outletId, itemId, qty, employeeId });
    if (!r) {
      await conn.rollback();
      return res.status(404).json({ success: false, message: 'Stok item tidak ditemukan di outlet ini.' });
    }
    await conn.commit();
    // Realtime: layar Mobile lain di outlet ini + POS
    emitDataChange({ domain: 'stock', outletId, action: 'set' });
    notifyPosStock(outletId);
    return res.json({
      success: true,
      message: 'Stok diperbarui',
      data: { qty_current: r.qtyAfter, last_set_at: r.at.replace(' ', 'T') + '+07:00', last_set_source: 'outlet' }
    });
  } catch (error) {
    await conn.rollback();
    console.error('saveOpname:', error);
    return res.status(500).json({ success: false, message: 'Gagal menyimpan stok' });
  } finally {
    conn.release();
  }
};
