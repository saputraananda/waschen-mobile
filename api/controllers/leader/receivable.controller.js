// Menu Leader > Piutang. Sumber: DB My Waschen (bukan Smartlink lagi).
// Definisi sama dengan halaman Piutang My Waschen di SuperApp
// (AloraSuperApp backend/controllers/MyWaschen/Dashboard/DashboardController.js getReceivables):
// piutang = sisa tagihan (grand_total − paid_amount) nota Outstanding / DP yang tidak diajukan hapus,
// semua periode. Outlet dikunci ke outlet leader di server; daftar digabung per customer.
import { myWaschenPool } from '../../db/pool.js';
import { availablePeriodsFor } from './sales.controller.js';

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const PAGE_SIZES = [25, 50, 100];
const todayWib = () => new Date(Date.now() + 7 * 3600 * 1000).toISOString().slice(0, 10);

/** GET /api/leader/receivable?page&pageSize&search&status=Outstanding|DP&pickup=taken|not_taken&startDate&endDate
 *  startDate/endDate (opsional) = hanya nota yang dibuat di periode itu; kosong = semua periode. */
export const getReceivable = async (req, res) => {
  try {
    const { outletId } = req.leader;
    const today = todayWib();
    const remaining = 'GREATEST(t.grand_total - t.paid_amount, 0)';
    const { startDate, endDate } = req.query;
    const byPeriod = DATE_RE.test(startDate || '') && DATE_RE.test(endDate || '');
    const periodSql = byPeriod ? 'AND t.order_date >= ? AND t.order_date <= ?' : '';
    const periodParams = byPeriod ? [`${startDate} 00:00:00`, `${endDate} 23:59:59`] : [];

    const [[[outlet]], [rows], availablePeriods] = await Promise.all([
      myWaschenPool.query('SELECT name, full_name FROM mst_outlet WHERE id = ?', [outletId]),
      myWaschenPool.query(
        `SELECT t.id, t.order_no, t.payment_status, t.customer_id, t.picked_up_at,
                ${remaining} AS remaining, DATEDIFF(?, DATE(t.order_date)) AS age_days,
                c.name AS customer_name, c.phone AS customer_phone
         FROM tr_transaction t
         LEFT JOIN mst_customer c ON c.id = t.customer_id
         WHERE t.outlet_id = ?
           AND t.is_delete_requested = 0
           AND t.payment_status IN ('Outstanding','DP')
           AND ${remaining} > 0
           ${periodSql}`,
        [today, outletId, ...periodParams]
      ),
      availablePeriodsFor(outletId),
    ]);

    const all = rows.map((r) => ({
      ...r,
      remaining: Number(r.remaining) || 0,
      age_days: Number(r.age_days) || 0,
      taken: !!r.picked_up_at,
    }));

    const sumOf = (list) => ({ notas: list.length, amount: list.reduce((s, r) => s + r.remaining, 0) });
    const summary = {
      total: sumOf(all).amount,
      notas: all.length,
      customers: new Set(all.map((r) => r.customer_id)).size,
      outstanding: sumOf(all.filter((r) => r.payment_status === 'Outstanding')),
      dp: sumOf(all.filter((r) => r.payment_status === 'DP')),
      taken: sumOf(all.filter((r) => r.taken)),
      over30: sumOf(all.filter((r) => r.age_days > 30)),
    };

    // Filter daftar (kartu ringkasan tetap total outlet)
    let list = all;
    if (req.query.status === 'Outstanding' || req.query.status === 'DP') list = list.filter((r) => r.payment_status === req.query.status);
    if (req.query.pickup === 'taken') list = list.filter((r) => r.taken);
    if (req.query.pickup === 'not_taken') list = list.filter((r) => !r.taken);

    // Gabung per customer
    const byCustomer = new Map();
    for (const r of list) {
      const key = r.customer_id || `nota-${r.id}`;
      const cur = byCustomer.get(key) || {
        customer_id: r.customer_id, customer: String(r.customer_name || '-').trim(), phone: String(r.customer_phone || '').trim(),
        amount: 0, notas: 0, taken: 0, max_age: 0, order_nos: [],
      };
      cur.amount += r.remaining;
      cur.notas += 1;
      if (r.taken) cur.taken += 1;
      cur.max_age = Math.max(cur.max_age, r.age_days);
      cur.order_nos.push(r.order_no);
      byCustomer.set(key, cur);
    }
    let customers = [...byCustomer.values()].sort((a, b) => b.amount - a.amount || a.customer.localeCompare(b.customer, 'id'));

    const search = String(req.query.search || '').trim().toLowerCase();
    if (search) {
      const digits = search.replace(/\D/g, '');
      customers = customers.filter((r) => r.customer.toLowerCase().includes(search)
        || (digits && r.phone.replace(/\D/g, '').includes(digits))
        || r.order_nos.some((n) => String(n).toLowerCase().includes(search)));
    }

    const pageSize = PAGE_SIZES.includes(Number(req.query.pageSize)) ? Number(req.query.pageSize) : 25;
    const totalPages = Math.max(1, Math.ceil(customers.length / pageSize));
    const page = Math.min(Math.max(1, Number(req.query.page) || 1), totalPages);

    return res.json({
      success: true,
      summary,
      rows: customers.slice((page - 1) * pageSize, page * pageSize).map(({ order_nos, ...r }) => r),
      pagination: { page, pageSize, total: customers.length, totalPages },
      meta: {
        outlet: outlet?.full_name || outlet?.name || `Outlet #${outletId}`, today,
        startDate: byPeriod ? startDate : null, endDate: byPeriod ? endDate : null, availablePeriods,
      },
    });
  } catch (err) {
    console.error('[leader.getReceivable]', err);
    return res.status(500).json({ success: false, message: 'Gagal memuat data piutang.' });
  }
};
