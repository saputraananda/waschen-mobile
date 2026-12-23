// Menu Leader > Sales. Sumber: DB My Waschen (bukan Smartlink lagi).
// Hitungan sama dengan Dashboard Revenue My Waschen di SuperApp
// (AloraSuperApp backend/controllers/MyWaschen/Dashboard/DashboardController.js getRevenueDashboard):
// revenue per tanggal bayar, Cleanox 30%, opsi Dengan Deposit (default aktif), target Master Outlet
// dibagi rata per hari dalam periode cutoff 26–25. Outlet dikunci ke outlet leader di server.
import { myWaschenPool } from '../../db/pool.js';
import {
  REVENUE_PAYMENTS_SQL, revenuePaymentParams, TUNAI_SQL, WASCHEN_SHARE, revenueAmountSql,
  loadTopupRows, isTunai, loadOutletTargets, toYm, addMonths,
} from './waschenRevenue.js';

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const todayWib = () => new Date(Date.now() + 7 * 3600 * 1000).toISOString().slice(0, 10);
function addDays(ymd, n) {
  const d = new Date(`${ymd}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
const daysBetween = (a, b) => Math.round((new Date(`${b}T00:00:00Z`) - new Date(`${a}T00:00:00Z`)) / 86400000);

/** Periode cutoff (YYYYMM): tanggal 26 ke atas masuk bulan berikutnya. */
function cutoffYmOf(ymd) {
  const [y, m, d] = ymd.split('-').map(Number);
  const ym = toYm(y, m);
  return d >= 26 ? addMonths(ym, 1) : ym;
}
function cutoffRangeOf(ym) {
  const prev = addMonths(ym, -1);
  const pad = (n) => String(n).padStart(2, '0');
  return {
    dateFrom: `${Math.floor(prev / 100)}-${pad(prev % 100)}-26`,
    dateTo: `${Math.floor(ym / 100)}-${pad(ym % 100)}-25`,
  };
}
/** Periode cutoff sejak nota pertama outlet s/d periode berjalan. */
export async function availablePeriodsFor(outletId) {
  const [[first]] = await myWaschenPool.query(
    "SELECT DATE_FORMAT(MIN(order_date), '%Y-%m-%d') AS first_day FROM tr_transaction WHERE outlet_id = ?", [outletId]
  );
  const out = [];
  if (!first?.first_day) return out;
  const endYm = cutoffYmOf(todayWib());
  for (let ym = cutoffYmOf(first.first_day); ym <= endYm; ym = addMonths(ym, 1)) {
    out.push({ year: Math.floor(ym / 100), month: ym % 100 });
  }
  return out;
}
const cutoffDays = (ym) => {
  const r = cutoffRangeOf(ym);
  return daysBetween(r.dateFrom, r.dateTo) + 1;
};

/** GET /api/leader/sales?startDate&endDate&withDeposit=1&method=tunai|non_tunai (kosong = semua) */
export const getSales = async (req, res) => {
  try {
    const { outletId } = req.leader;
    const today = todayWib();
    let { startDate, endDate } = req.query;
    if ([startDate, endDate].some((v) => v && !DATE_RE.test(v))) {
      return res.status(400).json({ success: false, message: 'Format tanggal harus YYYY-MM-DD.' });
    }
    const def = cutoffRangeOf(cutoffYmOf(today));
    const dateFrom = startDate && endDate ? startDate : def.dateFrom;
    const dateTo = startDate && endDate ? endDate : def.dateTo;
    const withDeposit = !['0', 'false', 'no'].includes(String(req.query.withDeposit ?? '1').toLowerCase());
    const lastDay = dateTo < today ? dateTo : today; // "s.d hari ini"
    const method = ['tunai', 'non_tunai'].includes(req.query.method) ? req.query.method : '';

    const from = `${dateFrom} 00:00:00`;
    const to = `${dateTo} 23:59:59`;
    const GROSS = revenueAmountSql(withDeposit);
    const AMT = `(${GROSS} * ${WASCHEN_SHARE('t')})`;
    const baseSql = `FROM (${REVENUE_PAYMENTS_SQL}) rp JOIN tr_transaction t ON t.id = rp.transaction_id
                     WHERE t.is_delete_requested = 0 AND t.outlet_id = ?`;
    const baseParams = [...revenuePaymentParams(from, to), outletId];
    // Filter Tunai / Non Tunai (per baris pembayaran, jadi split payment ikut terpisah)
    const fromSql = method ? `${baseSql} AND ${method === 'tunai' ? '' : 'NOT '}${TUNAI_SQL('rp.method')}` : baseSql;
    const params = baseParams;

    const [[[s]], [dailyRows], [[outlet]], availablePeriods, targets, allTopups, [methodRows]] = await Promise.all([
      myWaschenPool.query(
        `SELECT COUNT(DISTINCT rp.transaction_id) AS nota_count,
                COALESCE(SUM(${AMT}), 0) AS revenue,
                COALESCE(SUM(CASE WHEN ${TUNAI_SQL('rp.method')} THEN ${AMT} ELSE 0 END), 0) AS tunai,
                COALESCE(SUM(${GROSS} * (1 - ${WASCHEN_SHARE('t')})), 0) AS cleanox_cut,
                COUNT(DISTINCT CASE WHEN ${WASCHEN_SHARE('t')} < 1 THEN rp.transaction_id END) AS cleanox_nota_count
         ${fromSql}`,
        params
      ),
      myWaschenPool.query(
        `SELECT DATE_FORMAT(rp.paid_at, '%Y-%m-%d') AS day, COALESCE(SUM(${AMT}), 0) AS revenue,
                COUNT(DISTINCT rp.transaction_id) AS nota_count
         ${fromSql} GROUP BY day`,
        params
      ),
      myWaschenPool.query('SELECT id, name, full_name FROM mst_outlet WHERE id = ?', [outletId]),
      availablePeriodsFor(outletId),
      loadOutletTargets(outletId, cutoffYmOf(dateTo)),
      withDeposit ? loadTopupRows(from, to, outletId) : Promise.resolve([]),
      myWaschenPool.query(
        `SELECT ${TUNAI_SQL('rp.method')} AS is_tunai, COALESCE(SUM(${AMT}), 0) AS amount
         ${baseSql} GROUP BY is_tunai`,
        baseParams
      ),
    ]);
    const topups = method ? allTopups.filter((t) => isTunai(t.method) === (method === 'tunai')) : allTopups;

    // Nominal Tunai & Non Tunai periode ini (nota + top up), tidak ikut filter
    const split = { tunai: 0, non_tunai: 0 };
    methodRows.forEach((r) => { split[Number(r.is_tunai) ? 'tunai' : 'non_tunai'] += Number(r.amount) || 0; });
    allTopups.forEach((t) => { split[isTunai(t.method) ? 'tunai' : 'non_tunai'] += t.amount; });
    const methods = [
      { key: 'tunai', label: 'Tunai', amount: Math.round(split.tunai) },
      { key: 'non_tunai', label: 'Non Tunai', amount: Math.round(split.non_tunai) },
    ];

    const topupDaily = new Map();
    let topupTotal = 0;
    let topupTunai = 0;
    for (const t of topups) {
      topupTotal += t.amount;
      if (isTunai(t.method)) topupTunai += t.amount;
      topupDaily.set(t.day, (topupDaily.get(t.day) || 0) + t.amount);
    }

    const dailyTargetOf = (day) => {
      const ym = cutoffYmOf(day);
      return (targets.get(ym) || 0) / cutoffDays(ym);
    };
    const dailyMap = new Map(dailyRows.map((r) => [r.day, r]));
    const totalDays = daysBetween(dateFrom, dateTo) + 1;
    const trend = [];
    let targetPeriod = 0;
    let targetToDate = 0;
    for (let i = 0; i < totalDays; i += 1) {
      const day = addDays(dateFrom, i);
      const dt = dailyTargetOf(day);
      targetPeriod += dt;
      if (day <= lastDay) targetToDate += dt;
      const topup = topupDaily.get(day) || 0;
      trend.push({
        date: day,
        revenue: day > today ? null : (Number(dailyMap.get(day)?.revenue) || 0) + topup,
        topup: day > today ? null : topup,
        nota_count: Number(dailyMap.get(day)?.nota_count) || 0,
        target: Math.round(dt),
      });
    }

    const revenue = (Number(s?.revenue) || 0) + topupTotal;
    const tunai = (Number(s?.tunai) || 0) + topupTunai;
    const todayRow = trend.find((d) => d.date === lastDay);


    res.json({
      success: true,
      outlet: { id: outletId, name: outlet?.full_name || outlet?.name || `Outlet #${outletId}` },
      summary: {
        revenue: Math.round(revenue),
        revenue_nota: Math.round(Number(s?.revenue) || 0),
        tunai: Math.round(tunai),
        non_tunai: Math.round(revenue - tunai),
        topup: Math.round(topupTotal),
        topup_count: topups.length,
        nota_count: Number(s?.nota_count) || 0,
        cleanox_cut: Math.round(Number(s?.cleanox_cut) || 0),
        cleanox_nota_count: Number(s?.cleanox_nota_count) || 0,
        last_day_revenue: Math.round(todayRow?.revenue || 0),
        target_period: Math.round(targetPeriod),
        target_to_date: Math.round(targetToDate),
        target_to_date_pct: targetPeriod > 0 ? (targetToDate / targetPeriod) * 100 : 0,
        achievement_pct: targetPeriod > 0 ? (revenue / targetPeriod) * 100 : null,
        gap: Math.round(revenue - targetToDate),
        has_target: targetPeriod > 0,
      },
      trend,
      meta: { dateFrom, dateTo, today, lastDay, withDeposit, method: method || null, methods, availablePeriods },
    });
  } catch (err) {
    console.error('[leader.getSales]', err);
    res.status(500).json({ success: false, message: 'Gagal memuat data penjualan.' });
  }
};
