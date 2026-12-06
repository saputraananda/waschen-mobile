import { myWaschenPool } from '../../db/pool.js';

/**
 * Daftar outlet aktif untuk pilihan outlet kerja (karyawan backup) di halaman Produksi & Delivery.
 * homeOutletId = outlet master karyawan (default pilihan).
 */
export const getWorkOutlets = async (req, res) => {
  try {
    const [rows] = await myWaschenPool.query(
      `SELECT id, name, full_name, outlet_code, COALESCE(is_drop_point, 0) AS is_drop_point
         FROM mst_outlet
        WHERE COALESCE(is_active, 0) = 1
        ORDER BY COALESCE(full_name, name) ASC`
    );
    return res.json({
      success: true,
      data: {
        homeOutletId: req.user?.homeOutletId ?? req.user?.assignedOutletId ?? null,
        outlets: rows.map((r) => ({
          id: r.id,
          name: r.full_name || r.name,
          code: r.outlet_code || null,
          isDropPoint: Number(r.is_drop_point) === 1,
        })),
      },
    });
  } catch (err) {
    console.error('[getWorkOutlets]', err);
    return res.status(500).json({ success: false, message: 'Gagal memuat daftar outlet' });
  }
};
