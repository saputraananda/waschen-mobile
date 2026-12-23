// Aturan Revenue / Top Up / Target My Waschen untuk menu Leader.
// SALINAN dari AloraSuperApp backend/controllers/MyWaschen/utils/{revenue,topupRevenue,targetWaschen}.js
// (sama dengan POS my-waschen-new/api/utils/revenue.js). Dua repo terpisah — ubah bersamaan bila aturan berubah.
//
// Revenue = uang masuk dari pembayaran nota (tr_payment_log DP / Lunas / Pelunasan) pada tanggal bayar.
//   - Potong Saldo Kompensasi / Partnership / KOL bukan revenue.
//   - Nota lama tanpa log pembayaran (migrasi Smartlink) = satu pembayaran pada paid_at.
//   - Nota ber-item Cleanox hanya 30% bagian Waschen (70% milik Cleanox).
//   - Nota yang diajukan hapus tidak dihitung.
//   - "Dengan Deposit": top up Membership / Deposit ikut dihitung saat dibayar, dan pembayaran
//     Potong Saldo Member / Deposit bernilai 0 (uangnya sudah dihitung saat top up).
import { myWaschenPool } from '../../db/pool.js';

export const REVENUE_LOG_TYPES = "('DP','Lunas','Pelunasan')";
export const TUNAI_SQL = (col) => `(LOWER(COALESCE(${col}, '')) REGEXP 'tunai|cash')`;
const NON_REVENUE_SQL = (col) => `(LOWER(COALESCE(${col}, '')) REGEXP 'potong saldo (kompensasi|partnership|kol)')`;
const WALLET_PAY_SQL = (col) => `(LOWER(COALESCE(${col}, '')) REGEXP 'potong saldo (member|deposit)')`;

export const REVENUE_PAYMENTS_SQL = `
  SELECT pl.transaction_id, pl.amount, pl.payment_method AS method, pl.created_at AS paid_at
  FROM tr_payment_log pl
  WHERE pl.log_type IN ${REVENUE_LOG_TYPES} AND pl.amount > 0
    AND pl.created_at >= ? AND pl.created_at <= ?
    AND NOT ${NON_REVENUE_SQL('pl.payment_method')}
  UNION ALL
  SELECT t0.id, COALESCE(NULLIF(t0.paid_amount, 0), t0.grand_total), t0.payment_method, t0.paid_at
  FROM tr_transaction t0
  WHERE t0.payment_status <> 'Outstanding' AND t0.paid_at IS NOT NULL
    AND t0.paid_at >= ? AND t0.paid_at <= ?
    AND NOT ${NON_REVENUE_SQL('t0.payment_method')}
    AND NOT EXISTS (
      SELECT 1 FROM tr_payment_log p0
      WHERE p0.transaction_id = t0.id AND p0.log_type IN ${REVENUE_LOG_TYPES} AND p0.amount > 0
    )`;
export const revenuePaymentParams = (from, to) => [from, to, from, to];

/** 0.30 untuk nota ber-item Cleanox, selain itu 1. */
export const WASCHEN_SHARE = (alias = 't') =>
  `(CASE WHEN EXISTS (SELECT 1 FROM tr_transaction_detail cx WHERE cx.transaction_id = ${alias}.id AND cx.is_cleanox = 1) THEN 0.30 ELSE 1 END)`;

export const revenueAmountSql = (withDeposit, amountCol = 'rp.amount', methodCol = 'rp.method') =>
  withDeposit ? `(CASE WHEN ${WALLET_PAY_SQL(methodCol)} THEN 0 ELSE ${amountCol} END)` : amountCol;

/* ── Top up uang masuk ─────────────────────────────────────────── */
const BONUS_RE = /Bonus\s*Rp\s*([\d.]+)/i;
const topupBonusOf = (notes) => {
  const m = BONUS_RE.exec(String(notes || ''));
  return m ? Number(m[1].replace(/\./g, '')) || 0 : 0;
};
export const isTunai = (method) => /tunai|cash/i.test(String(method || ''));

/** [{ day, amount, method }] top up Member/Deposit (bukan KOL, tanpa bonus) di [from, to]. */
export async function loadTopupRows(from, to, outletId) {
  const [rows] = await myWaschenPool.query(
    `SELECT DATE_FORMAT(d.created_at, '%Y-%m-%d') AS day, d.amount, d.payment_method AS method, d.notes
     FROM tr_customer_deposit d
     LEFT JOIN tr_membership m ON m.id = d.membership_id
     LEFT JOIN mst_membership_package p ON p.id = m.package_id
     WHERE d.type = 'Topup'
       AND COALESCE(d.wallet, 'Member') IN ('Member', 'Deposit')
       AND d.amount > 0
       AND d.created_at >= ? AND d.created_at <= ?
       AND COALESCE(p.tier, '') <> 'KOL'
       AND d.outlet_id = ?`,
    [from, to, outletId]
  );
  return rows
    .filter((r) => !/\bKOL\b/.test(String(r.notes || '')))
    .map((r) => ({ day: r.day, amount: Math.max(0, (Number(r.amount) || 0) - topupBonusOf(r.notes)), method: r.method }))
    .filter((r) => r.amount > 0);
}

/* ── Target (mst_target_waschen; bulan kosong ikut bulan sebelumnya) ── */
export const toYm = (tahun, bulan) => Number(tahun) * 100 + Number(bulan);
export function addMonths(ym, n) {
  const idx = Math.floor(ym / 100) * 12 + ((ym % 100) - 1) + n;
  return Math.floor(idx / 12) * 100 + (idx % 12) + 1;
}

/** Map<YYYYMM, nominal> target efektif satu outlet s/d untilYm. */
export async function loadOutletTargets(outletId, untilYm) {
  const [rows] = await myWaschenPool.query(
    'SELECT tahun, bulan, nominal FROM mst_target_waschen WHERE outlet_id = ? ORDER BY tahun, bulan',
    [outletId]
  );
  const out = new Map();
  if (!rows.length) return out;
  const explicit = new Map(rows.map((r) => [toYm(r.tahun, r.bulan), Number(r.nominal) || 0]));
  const yms = [...explicit.keys()].sort((a, b) => a - b);
  const end = Math.max(yms[yms.length - 1], untilYm);
  let last = null;
  for (let ym = yms[0]; ym <= end; ym = addMonths(ym, 1)) {
    if (explicit.has(ym)) last = explicit.get(ym);
    if (last != null) out.set(ym, last);
  }
  return out;
}
