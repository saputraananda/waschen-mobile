import { myWaschenPool } from '../db/pool.js';

/**
 * Outlet kerja pilihan (karyawan backup): header `X-Work-Outlet-Id` dari halaman Produksi / Delivery.
 * Bila valid (outlet ada & aktif), req.user.assignedOutletId diganti outlet pilihan sehingga daftar,
 * QC, hold, dan detail memakai outlet tersebut. Outlet master tetap di req.user.homeOutletId.
 * Dipasang SETELAH requireAuth (dan setelah gerbang kebersihan, yang tetap pakai outlet master/absen).
 * Tanpa header / header = outlet master → tidak ada perubahan.
 */
const ACTIVE_CACHE_TTL_MS = 60 * 1000;
const activeCache = new Map(); // outletId -> { ok, at }

async function isActiveOutlet(outletId) {
  const hit = activeCache.get(outletId);
  if (hit && Date.now() - hit.at < ACTIVE_CACHE_TTL_MS) return hit.ok;
  const [rows] = await myWaschenPool.query(
    'SELECT COALESCE(is_active, 0) AS is_active FROM mst_outlet WHERE id = ? LIMIT 1',
    [outletId]
  );
  const ok = Number(rows[0]?.is_active) === 1;
  activeCache.set(outletId, { ok, at: Date.now() });
  return ok;
}

export const applyWorkOutlet = async (req, res, next) => {
  if (!req.user) return next();
  req.user.homeOutletId = req.user.assignedOutletId ?? null;
  const raw = req.headers['x-work-outlet-id'];
  const wanted = Number(raw) || null;
  if (!wanted || wanted === Number(req.user.assignedOutletId)) return next();
  try {
    if (!(await isActiveOutlet(wanted))) {
      return res.status(400).json({ success: false, message: 'Outlet pilihan tidak aktif. Pilih outlet lain.' });
    }
    req.user.assignedOutletId = wanted;
    req.user.isBackupOutlet = true;
    return next();
  } catch (err) {
    return next(err);
  }
};
