import { notaSearchPatterns } from '../../utils/notaSearch.js';
import { mainPool, myWaschenPool } from '../../db/pool.js';
import { loadItemPhotos } from '../../utils/itemPhotos.js';
import { parseIdList, loadItemGallery, downloadKeptItemPhotos, syncQcPhotosToPos, posPhotoUrl } from '../../utils/qcItemPhotoSync.js';
import { fetchSmartlinkWorkLog, groupSmartlinkWork, isSmartlinkTransaction, smartlinkEmployeeIds } from '../../utils/smartlinkWorkLog.js';
import {
  getProduksiPhotoPublicPath,
  deleteProduksiPhotoFile,
  saveProduksiPhotoBuffers
} from '../../middleware/upload.js';
import { findCoveringOvertime } from '../overtime/overtime.controller.js';
import { emitDataChange } from '../../socket/io.js';

const STAGES = ['frontliner', 'washing', 'ironing', 'packing'];
const ALL_QC_STAGES = [...STAGES, 'delivery', 'handover'];
// Tahap yang boleh mengisi rincian jenis pakaian kiloan (frontliner = juga pickup Delivery)
const KG_ENTRY_STAGES = ['frontliner', 'washing'];
// Tahap yang mencentang rincian jenis pakaian (✓ sesuai / ✗ tidak sesuai) alih-alih menghitung total
const KG_CHECK_STAGES = ['ironing', 'packing'];

const kgKey = (k) => (Number(k?.item_kg_id)
  ? `id:${Number(k.item_kg_id)}`
  : `name:${String(k?.item_name || '').trim().toLowerCase()}`);

/** Rincian jenis pakaian versi terbaru (Frontliner/Tim Cuci), digabung lintas plastik. */
async function loadLatestKgRows(db, detailId) {
  const [rows] = await db.query(
    `SELECT item_kg_id, item_name, qty_pcs FROM tr_item_kg_detail
     WHERE transaction_detail_id = ?
       AND progress_id = (SELECT MAX(progress_id) FROM tr_item_kg_detail WHERE transaction_detail_id = ?)
     ORDER BY bag_no ASC, id ASC`,
    [detailId, detailId]
  );
  const merged = new Map();
  for (const r of rows) {
    const key = kgKey(r);
    const row = merged.get(key);
    if (row) row.qty_pcs += Number(r.qty_pcs) || 0;
    else merged.set(key, { item_kg_id: r.item_kg_id || null, item_name: r.item_name, qty_pcs: Number(r.qty_pcs) || 0 });
  }
  return [...merged.values()];
}

// Mapping tahap → item_work_status yang sedang menunggu di tahap tsb
const STAGE_STATUS = {
  frontliner: 'Antrean',
  washing: 'Pencucian',
  ironing: 'Penyetrikaan',
  packing: 'Pengemasan',
  delivery: 'Siap Diantar',
  handover: 'Sedang Diantar'
};

// Persentase progress per item_work_status (mengikuti mst_work_status)
const STATUS_PERCENT = {
  'Antrean': 10,
  'Pencucian': 25,
  'Penyetrikaan': 50,
  'Pengemasan': 75,
  'Siap Diambil': 90,
  'Siap Diantar': 90,
  'Sedang Diantar': 95,
  'Selesai': 100,
  'Dibatalkan': 0
};

/**
 * QC lompat tahap (keputusan user 2026-11-26): lewat pencarian, tim tahap berikutnya boleh QC item
 * yang belum di-QC tahap sebelumnya. Tahap yang terlewat dicatat sebagai baris tr_item_progress
 * status 'skipped' ("Dilewati") — tidak dihitung KPI/payroll/lembur.
 */
const SKIP_FLOW = ['frontliner', 'washing', 'ironing', 'packing', 'delivery'];
const SKIP_TARGET_STAGES = ['washing', 'ironing', 'packing', 'delivery'];
const SKIP_STAGE_LABEL = {
  frontliner: 'Frontliner',
  washing: 'Tim Cuci',
  ironing: 'Tim Setrika',
  packing: 'Tim Packing',
  delivery: 'Delivery'
};

/** Tahap yang akan dilewati bila item di-QC di `targetStage`; null = tidak boleh lompat. */
const skippedStagesFor = (detail, targetStage) => {
  if (!SKIP_TARGET_STAGES.includes(targetStage)) return null;
  if (Number(detail.is_on_hold) === 1 || Number(detail.is_cleanox) === 1) return null;
  if (targetStage === 'delivery' && detail.fulfillment_type !== 'Delivery_Kurir') return null;
  if (targetStage === 'ironing' && Number(detail.requires_ironing) === 0) return null;
  const current = SKIP_FLOW.find((s) => STAGE_STATUS[s] === detail.item_work_status);
  const ci = SKIP_FLOW.indexOf(current);
  const ti = SKIP_FLOW.indexOf(targetStage);
  if (ci < 0 || ti < 0 || ci >= ti) return null;
  // Item tanpa setrika memang tidak pernah lewat Tim Setrika → bukan "dilewati"
  return SKIP_FLOW.slice(ci, ti).filter((s) => !(s === 'ironing' && Number(detail.requires_ironing) === 0));
};

/**
 * Ubah seluruh nota "Ambil di Outlet" → Delivery (mengikuti updateFulfillment di POS):
 * item aktif jadi Delivery_Kurir, "Siap Diambil" → "Siap Diantar", header is_delivery = 1,
 * alamat antar diisi alamat pelanggan bila kosong, dan dicatat di status log.
 */
export const convertNotaToDelivery = async (transactionId, employeeId) => {
  const [upd] = await myWaschenPool.query(
    `UPDATE tr_transaction_detail
     SET fulfillment_type = 'Delivery_Kurir',
         item_work_status = CASE WHEN item_work_status = 'Siap Diambil' THEN 'Siap Diantar' ELSE item_work_status END
     WHERE transaction_id = ? AND is_production = 1
       AND COALESCE(item_work_status, '') NOT IN ('Dibatalkan', 'Selesai')
       AND COALESCE(fulfillment_type, '') <> 'Delivery_Kurir'`,
    [transactionId]
  );
  if (!upd.affectedRows) return;
  await myWaschenPool.query(
    `UPDATE tr_transaction t
     LEFT JOIN mst_customer c ON c.id = t.customer_id
     SET t.is_delivery = 1,
         t.delivery_address = COALESCE(NULLIF(TRIM(t.delivery_address), ''), NULLIF(TRIM(c.full_address), ''), NULLIF(TRIM(c.address), '')),
         t.updated_at = NOW()
     WHERE t.id = ?`,
    [transactionId]
  );
  await myWaschenPool.query(
    'INSERT INTO tr_transaction_status_log (transaction_id, status, employee_id, notes) VALUES (?, ?, ?, ?)',
    [transactionId, 'Siap Diantar', employeeId, 'Pengambilan diubah ke Delivery otomatis saat QC Delivery (nota semula Ambil di Outlet)']
  );
};

const buildPhotoUrl = (req, photoPath) => {
  if (!photoPath) return null;
  const normalized = photoPath.startsWith('/') ? photoPath : `/${photoPath}`;
  return `${req.protocol}://${req.get('host')}${normalized}`;
};

const nextStatusFor = (stage, detail) => {
  if (stage === 'frontliner') return 'Pencucian';
  if (stage === 'washing') return Number(detail.requires_ironing) === 0 ? 'Pengemasan' : 'Penyetrikaan';
  if (stage === 'ironing') return 'Pengemasan';
  if (stage === 'packing') return detail.fulfillment_type === 'Delivery_Kurir' ? 'Siap Diantar' : 'Siap Diambil';
  if (stage === 'delivery') return 'Sedang Diantar';
  if (stage === 'handover') return 'Selesai';
  return null;
};

/** Rekalkulasi tr_transaction.work_status = rata-rata persentase item */
const recalcWorkStatus = async (conn, transactionId) => {
  const [items] = await conn.query(
    'SELECT item_work_status FROM tr_transaction_detail WHERE transaction_id = ? AND is_production = 1',
    [transactionId]
  );
  if (items.length === 0) return;
  const avg =
    items.reduce((sum, it) => sum + (STATUS_PERCENT[it.item_work_status] ?? 0), 0) / items.length;
  await conn.query('UPDATE tr_transaction SET work_status = ? WHERE id = ?', [
    Math.round(avg * 100) / 100,
    transactionId
  ]);
};

/**
 * Cegah aksi lintas outlet: data hanya boleh disentuh oleh karyawan outlet yang sama.
 * Dipakai di endpoint tulis (submitQC, resolveHold) dan baca per-ID.
 * Return true kalau lolos; kalau tidak, response 403 sudah dikirim.
 */
const assertSameOutlet = (req, res, rowOutletId) => {
  const mine = Number(req.user?.assignedOutletId) || null;
  const target = Number(rowOutletId) || null;
  if (!mine || !target || mine !== target) {
    res.status(403).json({ success: false, message: 'Data ini milik outlet lain' });
    return false;
  }
  return true;
};

/**
 * Drop point (mst_outlet.is_drop_point = 1) adalah outlet biasa yang terutama menerima cucian.
 * Item boleh didistribusikan ke cabang lain (d.production_outlet_id terisi): tahap Pencucian dst.
 * dikerjakan cabang tujuan. Item yang TIDAK didistribusikan (production_outlet_id NULL) dikerjakan
 * penuh oleh outlet nota (t.outlet_id), sama seperti outlet mana pun.
 */
const EFF_OUTLET_SQL = `(CASE WHEN d.production_outlet_id IS NOT NULL AND d.item_work_status <> 'Antrean' THEN d.production_outlet_id ELSE t.outlet_id END)`;
/**
 * Item yang sudah didistribusikan tapi belum QC awal (Antrean) tampil di DUA outlet: outlet nota
 * (t.outlet_id) dan cabang tujuan (production_outlet_id), karena barang bisa tiba di cabang
 * lebih dulu dan QC awal dikerjakan di sana. Siapa pun yang QC duluan menang (cek status di submitQC).
 * Dipakai sebagai `WHERE ${..._MATCH_SQL}` dengan SATU placeholder `?` = outlet yang melihat.
 */
const EFF_OUTLET_MATCH_SQL = `(? IN (
  ${EFF_OUTLET_SQL},
  CASE WHEN d.production_outlet_id IS NOT NULL AND d.item_work_status = 'Antrean' THEN d.production_outlet_id END
))`;
/** Join nama drop point: hanya terisi bila outlet nota adalah drop point. */
const DROP_POINT_JOIN_SQL = 'LEFT JOIN mst_outlet dpo ON dpo.id = t.outlet_id AND dpo.is_drop_point = 1';
const DROP_POINT_COLS_SQL = '(dpo.id IS NOT NULL) AS is_drop_point, dpo.name AS drop_point_name';
/**
 * Cleanox By Waschen (Phase 17): item is_cleanox hanya melewati QC frontliner (Antrean) di Waschen;
 * Pencucian dst. dikerjakan tim Cleanox (tr_cleanox_by_waschen), jadi tidak masuk antrean Washing/Ironing/Packing.
 */
const NOT_CLEANOX_PRODUCTION_SQL = `(d.is_cleanox = 0 OR d.item_work_status = 'Antrean')`;
const CLEANOX_SKIP_STAGES = ['washing', 'ironing', 'packing'];
const HOLD_OUTLET_SQL =`(CASE WHEN d.production_outlet_id IS NOT NULL AND COALESCE(p.returned_to_stage, p.stage) <> 'frontliner' THEN d.production_outlet_id ELSE t.outlet_id END)`;
// Hold tahap frontliner pada item yang sudah didistribusikan: terlihat di outlet nota dan cabang tujuan.
const HOLD_OUTLET_MATCH_SQL = `(? IN (
  ${HOLD_OUTLET_SQL},
  CASE WHEN d.production_outlet_id IS NOT NULL THEN d.production_outlet_id END
))`;

/** Item didistribusikan ke cabang lain untuk produksi/QC. */
const isDistributed = (row) => row.production_outlet_id != null;

/** Outlet tempat tahap tertentu dikerjakan untuk satu item (baris dengan kolom production_outlet_id, outlet_id). */
const workOutletOf = (row, stage) =>
  isDistributed(row) && stage !== 'frontliner' ? row.production_outlet_id : row.outlet_id;

/** Padanan JS dari EFF_OUTLET_MATCH_SQL untuk satu baris item (butuh outlet_id nota). */
const itemVisibleTo = (row, outletId) => {
  const mine = Number(outletId) || null;
  if (!mine) return false;
  if (!isDistributed(row)) return Number(row.outlet_id) === mine;
  if (Number(row.production_outlet_id) === mine) return true;
  return row.item_work_status === 'Antrean' && Number(row.outlet_id) === mine;
};

const resolveEmployeeName = async (employeeId, fallback) => {
  try {
    const [rows] = await myWaschenPool.query(
      `SELECT employee_name FROM mst_role
       WHERE employee_id = ?
         AND employee_name IS NOT NULL AND TRIM(employee_name) != ''
       LIMIT 1`,
      [employeeId]
    );
    return rows[0]?.employee_name || fallback || 'Unknown';
  } catch (_) {
    return fallback || 'Unknown';
  }
};

/**
 * Role asli karyawan dari mst_role. Dipakai untuk kolom audit `role_used`.
 * Sebelumnya nilai ini dikirim klien, jadi bisa dipalsukan — padahal ini satu-satunya
 * jejak "siapa yang mengerjakan tahap ini". Lintas-role tetap boleh (kurir QC pickup),
 * yang tercatat sekarang adalah role sebenarnya, bukan klaim klien.
 */
const resolveEmployeeRole = async (employeeId) => {
  try {
    const [rows] = await myWaschenPool.query(
      'SELECT role FROM mst_role WHERE employee_id = ? LIMIT 1',
      [employeeId]
    );
    return rows[0]?.role || null;
  } catch (_) {
    return null;
  }
};

/**
 * GET /api/progress/summary?outlet_id=
 * Count nota (distinct transaksi) per tahap untuk badge tab.
 */
export const getSummary = async (req, res) => {
  try {
    const outletId = Number(req.query.outlet_id) || req.user.assignedOutletId;
    if (!outletId) {
      return res.status(422).json({ success: false, message: 'Outlet belum ditetapkan' });
    }

    const [rows] = await myWaschenPool.query(
      `SELECT d.item_work_status AS status,
              COUNT(DISTINCT d.transaction_id) AS nota_count,
              COUNT(*) AS item_count
       FROM tr_transaction_detail d
       JOIN tr_transaction t ON t.id = d.transaction_id
       WHERE ${EFF_OUTLET_MATCH_SQL}
         AND d.item_work_status IN ('Antrean','Pencucian','Penyetrikaan','Pengemasan')
         AND ${NOT_CLEANOX_PRODUCTION_SQL}
       GROUP BY d.item_work_status`,
      [outletId]
    );

    const [holdRows] = await myWaschenPool.query(
      `SELECT COALESCE(p.returned_to_stage, p.stage) AS resolver_stage,
              COUNT(*) AS confirm_count
       FROM tr_transaction_detail d
       JOIN tr_transaction t ON t.id = d.transaction_id
       JOIN tr_item_progress p ON p.transaction_detail_id = d.id
         AND p.status IN ('hold','returned') AND p.hold_resolved_at IS NULL
       WHERE d.is_on_hold = 1 AND ${HOLD_OUTLET_MATCH_SQL}
       GROUP BY resolver_stage`,
      [outletId]
    );

    const summary = {};
    for (const stage of STAGES) {
      const row = rows.find((r) => r.status === STAGE_STATUS[stage]);
      const holdRow = holdRows.find((r) => r.resolver_stage === stage);
      summary[stage] = {
        nota_count: Number(row?.nota_count) || 0,
        item_count: Number(row?.item_count) || 0,
        confirm_count: Number(holdRow?.confirm_count) || 0
      };
    }

    return res.status(200).json({ success: true, message: 'OK', data: summary });
  } catch (error) {
    console.error('getSummary error:', error);
    return res.status(500).json({ success: false, message: 'Gagal mengambil ringkasan progres', error: error.message });
  }
};

/**
 * GET /api/progress/list?stage=&outlet_id=&date=
 * GET /api/progress/list?search=&outlet_id=  (lintas tahap: nota/nama/HP/barcode)
 * List nota + item untuk tahap tertentu, atau hasil pencarian lintas tahap.
 */
export const getList = async (req, res) => {
  try {
    const { stage, date } = req.query;
    const search = (req.query.search || '').trim();
    const outletId = Number(req.query.outlet_id) || req.user.assignedOutletId;
    if (!outletId) {
      return res.status(422).json({ success: false, message: 'Outlet belum ditetapkan' });
    }

    let whereClause;
    let params;
    let orderClause;
    let pageLimit = 0; // > 0 = respons berpaginasi
    let offset = 0;
    let total = 0;

    if (search) {
      // Angka saja = nomor nota / barcode dicocokkan dari digit terakhir (utils/notaSearch.js)
      const sp = notaSearchPatterns(search);
      whereClause = `${EFF_OUTLET_MATCH_SQL} AND (
        t.order_no = ? OR t.barcode = ? OR CAST(t.id AS CHAR) = ?
        OR t.order_no LIKE ? OR t.barcode LIKE ?
        OR c.name LIKE ? OR c.phone LIKE ?
      )`;
      params = [outletId, search, search, search, sp.nota, sp.nota, sp.text, sp.phone];
      orderClause = `ORDER BY
        CASE
          WHEN t.order_no = ? OR t.barcode = ? OR CAST(t.id AS CHAR) = ? THEN 0
          ELSE 1
        END,
        t.order_date DESC
        LIMIT 50`;
      params.push(search, search, search);
    } else {
      if (!STAGES.includes(stage)) {
        return res.status(422).json({ success: false, message: 'Tahap tidak valid' });
      }
      const stageStatus = STAGE_STATUS[stage];
      whereClause = `d.item_work_status = ? AND ${EFF_OUTLET_MATCH_SQL} AND ${NOT_CLEANOX_PRODUCTION_SQL}`;
      params = [stageStatus, outletId];
      if (stage === 'frontliner' && date) {
        whereClause += ' AND DATE(t.order_date) = ?';
        params.push(date);
      }
      orderClause = 'ORDER BY t.order_date ASC';

      // Paginasi (offset-based, terbaru dulu). Tanpa `limit` = perilaku lama (semua nota) agar
      // aplikasi versi lama yang masih ter-cache tetap jalan.
      const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 0, 0), 100);
      if (limit > 0) {
        offset = Math.max(parseInt(req.query.offset, 10) || 0, 0);
        pageLimit = limit;
        // t.id sebagai tie-breaker supaya urutan antar halaman stabil
        orderClause = `ORDER BY t.order_date DESC, t.id DESC LIMIT ${limit} OFFSET ${offset}`;
        const [[{ total: cnt }]] = await myWaschenPool.query(
          `SELECT COUNT(DISTINCT t.id) AS total
           FROM tr_transaction t
           JOIN tr_transaction_detail d ON d.transaction_id = t.id
           WHERE ${whereClause}`,
          params
        );
        total = Number(cnt) || 0;
      }
    }

    const [txns] = await myWaschenPool.query(
      `SELECT DISTINCT t.id, t.order_no, t.barcode, t.customer_id, t.order_category,
              t.cashier_employee_id,
              t.total_weight_kg, t.total_pcs, t.work_status, t.order_date,
              t.estimated_finished_at, t.special_notes, t.is_delivery, t.delivery_address,
              t.delivery_notes, ${DROP_POINT_COLS_SQL},
              c.name AS customer_name, c.phone AS customer_phone,
              c.full_address, c.address, c.block, c.house_number,
              c.sub_district, c.district, c.city, c.postal_code, c.landmark,
              COALESCE(
                NULLIF(TRIM(t.delivery_address), ''),
                NULLIF(TRIM(c.full_address), ''),
                NULLIF(TRIM(c.address), ''),
                '-'
              ) AS delivery_address_full
       FROM tr_transaction t
       JOIN tr_transaction_detail d ON d.transaction_id = t.id
       LEFT JOIN mst_customer c ON c.id = t.customer_id
       ${DROP_POINT_JOIN_SQL}
       WHERE ${whereClause}
       ${orderClause}`,
      params
    );

    const pagination = pageLimit > 0
      ? { total, offset, limit: pageLimit, hasMore: offset + txns.length < total }
      : undefined;

    if (txns.length === 0) {
      return res.status(200).json({ success: true, message: 'OK', data: [], pagination });
    }

    const txnIds = txns.map((t) => t.id);
    const [details] = await myWaschenPool.query(
      `SELECT d.id, d.transaction_id, d.service_id, d.service_name, d.qty, d.unit,
              d.item_work_status, d.has_finding, d.finding_note, d.is_on_hold, d.hold_stage,
              d.requires_ironing, d.fulfillment_type, d.brand, d.color, d.material, d.size,
              d.condition_notes, d.is_cleanox, d.production_outlet_id,
              s.category_id,
              cat.code AS category_code
       FROM tr_transaction_detail d
       JOIN tr_transaction t ON t.id = d.transaction_id
       LEFT JOIN mst_service s ON s.id = d.service_id
       LEFT JOIN mst_service_category cat ON cat.id = s.category_id
       WHERE d.transaction_id IN (?) AND d.is_production = 1
         AND ${EFF_OUTLET_MATCH_SQL}`,
      [txnIds, outletId]
    );

    // Nama pembuat nota ada di DB lain (waschen.mst_employee), jadi query terpisah.
    const cashierIds = [...new Set(txns.map((t) => t.cashier_employee_id).filter(Boolean))];
    const cashierNames = new Map();
    if (cashierIds.length) {
      const [empRows] = await mainPool.query(
        'SELECT employee_id, full_name FROM mst_employee WHERE employee_id IN (?)',
        [cashierIds]
      );
      empRows.forEach((e) => cashierNames.set(Number(e.employee_id), e.full_name));
    }

    const stageStatus = STAGE_STATUS[stage] || null;
    const data = txns.map((t) => {
      const items = details.filter((d) => d.transaction_id === t.id);
      const stageItems = stageStatus
        ? items.filter((d) => d.item_work_status === stageStatus && !(Number(d.is_cleanox) === 1 && CLEANOX_SKIP_STAGES.includes(stage)))
        : [];
      const clearedItems = items.length - stageItems.length;
      const isDeliveryItem = items.some((d) => d.fulfillment_type === 'Delivery_Kurir');
      return {
        ...t,
        cashier_name: cashierNames.get(Number(t.cashier_employee_id)) || null,
        // Badge Pickup Delivery: utamakan fulfillment_type item, fallback header is_delivery
        is_delivery: isDeliveryItem || Number(t.is_delivery) === 1 ? 1 : 0,
        has_finding: items.some((d) => Number(d.has_finding) === 1),
        has_hold: items.some((d) => Number(d.is_on_hold) === 1),
        total_items: items.length,
        stage_pending_items: stageItems.length,
        qc_progress_pct: items.length ? Math.round((clearedItems / items.length) * 100) : 0,
        items
      };
    });

    return res.status(200).json({ success: true, message: 'OK', data, pagination });
  } catch (error) {
    console.error('getList error:', error);
    return res.status(500).json({ success: false, message: 'Gagal mengambil daftar nota', error: error.message });
  }
};

/**
 * GET /api/progress/transaction/:id
 * Detail 1 nota: item + riwayat progress + foto + bags + packing.
 */
export const getTransactionDetail = async (req, res) => {
  try {
    const { id } = req.params;

    const [txns] = await myWaschenPool.query(
      `SELECT t.*, c.name AS customer_name, c.phone AS customer_phone, ${DROP_POINT_COLS_SQL}
       FROM tr_transaction t
       LEFT JOIN mst_customer c ON c.id = t.customer_id
       ${DROP_POINT_JOIN_SQL}
       WHERE t.id = ? LIMIT 1`,
      [id]
    );
    if (txns.length === 0) {
      return res.status(404).json({ success: false, message: 'Nota tidak ditemukan' });
    }

    let [details] = await myWaschenPool.query(
      `SELECT d.*, t.outlet_id, s.category_id, cat.code AS category_code
       FROM tr_transaction_detail d
       JOIN tr_transaction t ON t.id = d.transaction_id
       LEFT JOIN mst_service s ON s.id = d.service_id
       LEFT JOIN mst_service_category cat ON cat.id = s.category_id
       WHERE d.transaction_id = ? AND d.is_production = 1`,
      [id]
    );

    if (details.some(isDistributed)) {
      // Nota dengan item yang didistribusikan: tiap outlet hanya melihat item yang dikerjakannya
      // (aturan sama dengan antrean: item tidak didistribusikan → outlet nota; didistribusikan →
      // cabang tujuan, plus outlet nota selama masih Antrean).
      details = details.filter((d) => itemVisibleTo(d, req.user?.assignedOutletId));
      if (!details.length) {
        return res.status(403).json({ success: false, message: 'Data ini milik outlet lain' });
      }
    } else if (!assertSameOutlet(req, res, txns[0].outlet_id)) {
      return;
    }

    const detailIds = details.map((d) => d.id);
    let progress = [];
    let photos = [];
    let bags = [];
    let packings = [];

    if (detailIds.length > 0) {
      [[progress], [bags], [packings]] = await Promise.all([
        myWaschenPool.query(
          `SELECT * FROM tr_item_progress WHERE transaction_detail_id IN (?) ORDER BY created_at ASC`,
          [detailIds]
        ),
        myWaschenPool.query(
          `SELECT * FROM tr_item_bag_detail WHERE transaction_detail_id IN (?) ORDER BY bag_no ASC`,
          [detailIds]
        ),
        myWaschenPool.query(
          `SELECT * FROM tr_item_packing WHERE transaction_detail_id IN (?) ORDER BY packing_no ASC`,
          [detailIds]
        )
      ]);

      const progressIds = progress.map((p) => p.id);
      if (progressIds.length > 0) {
        const [photoRows] = await myWaschenPool.query(
          `SELECT * FROM tr_item_progress_photo WHERE progress_id IN (?) ORDER BY id ASC`,
          [progressIds]
        );
        photos = photoRows.map((p) => ({ ...p, photo_url: buildPhotoUrl(req, p.photo_path) }));
      }
    }

    // Nota Smartlink: riwayat pengerjaan lama (tr_smartlink_work_log) ikut tampil di riwayat item
    let smartlinkByDetail = {};
    if (isSmartlinkTransaction(txns[0]) && details.length) {
      const slRows = await fetchSmartlinkWorkLog((sql, params) => myWaschenPool.query(sql, params), txns[0].id);
      const empIds = smartlinkEmployeeIds(slRows);
      const nameMap = new Map();
      if (empIds.length) {
        try {
          const [emps] = await mainPool.query('SELECT employee_id, full_name FROM mst_employee WHERE employee_id IN (?)', [empIds]);
          emps.forEach((e) => nameMap.set(Number(e.employee_id), e.full_name));
        } catch (err) {
          console.warn('smartlink worker names:', err.message);
        }
      }
      // details sudah difilter (item produksi / outlet) → beri tahu semua id detail nota
      const [allDet] = await myWaschenPool.query('SELECT id FROM tr_transaction_detail WHERE transaction_id = ?', [txns[0].id]);
      const allDetailIds = new Set(allDet.map((r) => Number(r.id)));
      smartlinkByDetail = groupSmartlinkWork(details, slRows, (eid) => nameMap.get(eid) || null, allDetailIds);
    }

    // Foto kondisi item dari kasir (disimpan di server POS → URL absolut ke POS), helper sama dengan form QC
    const posUrl = posPhotoUrl;
    const itemPhotos = await loadItemPhotos((sql, params) => myWaschenPool.query(sql, params), details);

    const data = {
      ...txns[0],
      items: details.map((d) => ({
        ...d,
        item_photos: (itemPhotos[d.id] || []).map((p) => ({ id: p.id, photo_url: posUrl(p.photo_url) })),
        progress: [
          ...(smartlinkByDetail[d.id] || []),
          ...progress
            .filter((p) => p.transaction_detail_id === d.id)
            .map((p) => ({ ...p, photos: photos.filter((f) => f.progress_id === p.id) }))
        ],
        bags: bags.filter((b) => b.transaction_detail_id === d.id),
        packings: packings.filter((k) => k.transaction_detail_id === d.id)
      }))
    };

    return res.status(200).json({ success: true, message: 'OK', data });
  } catch (error) {
    console.error('getTransactionDetail error:', error);
    return res.status(500).json({ success: false, message: 'Gagal mengambil detail nota', error: error.message });
  }
};

/**
 * POST /api/progress/qc (multipart, photos[] max 5)
 * Fields: transaction_detail_id, stage, qc_status(aman|temuan),
 *         qc_decision(lanjut|hold|kembali), returned_to_stage?, notes?,
 *         wa_contacted?(0|1), requires_ironing?(0|1, khusus frontliner),
 *         role_used?, bags?(JSON [{bag_no, qty_pcs, notes}]),
 *         packings?(JSON [{packing_no, qty_pcs}])
 */
export const submitQC = async (req, res) => {
  // QC Frontliner dari app Mobile berbagi galeri dengan Foto Item nota (QC dari POS ditangani POS)
  const shareItemPhotos = req.body?.stage === 'frontliner' && !req.qcFromPos && Number(req.body?.transaction_detail_id) > 0;
  const newPhotos = req.files || [];
  const keepItemPhotoIds = shareItemPhotos ? parseIdList(req.body?.item_photo_ids) : [];
  const removedItemPhotoIds = shareItemPhotos
    ? parseIdList(req.body?.removed_item_photo_ids).filter((id) => !keepItemPhotoIds.includes(id))
    : [];
  const keptItemPhotos = keepItemPhotoIds.length
    ? await downloadKeptItemPhotos(Number(req.body.transaction_detail_id), keepItemPhotoIds).catch(() => [])
    : [];
  const incomingPhotos = [...keptItemPhotos, ...newPhotos];
  // Frontliner: Foto Item = foto QC. Bila unduhan Foto Item gagal (mis. POS tak terjangkau), foto yang
  // masih ada di galeri tetap dihitung memenuhi syarat foto QC (QC tersimpan tanpa salinan foto).
  let galleryPhotoCount = keptItemPhotos.length;
  if (shareItemPhotos && keepItemPhotoIds.length && !galleryPhotoCount) {
    const keep = new Set(keepItemPhotoIds.map(String));
    galleryPhotoCount = await loadItemGallery(Number(req.body.transaction_detail_id))
      .then((g) => g.filter((p) => keep.has(String(p.id))).length)
      .catch(() => 0);
  }
  const savedPhotoPaths = [];
  // Path foto QC yang tersimpan (urutan = incomingPhotos) -> foto baru ditautkan ke Foto Item
  let qcPhotoPaths = [];
  const cleanupFiles = async () => {
    await Promise.all(savedPhotoPaths.map((p) => deleteProduksiPhotoFile(p.filePath)));
  };

  let conn;
  try {
    const employeeId = req.user.employee_id;
    const {
      transaction_detail_id,
      stage,
      qc_status,
      qc_decision = 'lanjut',
      returned_to_stage,
      notes,
      wa_contacted,
      requires_ironing
    } = req.body;
    // role_used sengaja TIDAK diambil dari body — lihat resolveEmployeeRole.

    if (!ALL_QC_STAGES.includes(stage)) {
      await cleanupFiles();
      return res.status(422).json({ success: false, message: 'Tahap tidak valid' });
    }
    if (!['aman', 'temuan'].includes(qc_status)) {
      await cleanupFiles();
      return res.status(422).json({ success: false, message: 'Status QC tidak valid' });
    }
    if (!['lanjut', 'hold', 'kembali'].includes(qc_decision)) {
      await cleanupFiles();
      return res.status(422).json({ success: false, message: 'Keputusan QC tidak valid' });
    }
    // Semua QC wajib foto, kecuali Tim Cuci & Tim Setrika saat aman
    const photoOptional = ['washing', 'ironing'].includes(stage) && qc_status === 'aman';
    if (incomingPhotos.length === 0 && galleryPhotoCount === 0 && !photoOptional) {
      await cleanupFiles();
      return res.status(422).json({
        success: false,
        message: stage === 'handover'
          ? 'Serah terima wajib menyertakan minimal 1 foto bukti pengantaran'
          : 'QC wajib menyertakan minimal 1 foto'
      });
    }
    if (qc_decision === 'kembali') {
      if (stage === 'handover') {
        await cleanupFiles();
        return res.status(422).json({
          success: false,
          message: 'Serah terima tidak mendukung pengembalian. Gunakan lanjut dengan catatan jika ada temuan.'
        });
      }
      if (stage === 'delivery') {
        // QC final delivery selalu kembali ke packing — fall through
      } else if (!['frontliner', 'washing', 'ironing', 'packing'].includes(returned_to_stage)) {
        await cleanupFiles();
        return res.status(422).json({ success: false, message: 'Tahap tujuan pengembalian tidak valid' });
      }
    }

    // Serah terima hanya mendukung lanjut (aman/temuan + foto) → Selesai
    if (stage === 'handover' && qc_decision !== 'lanjut') {
      await cleanupFiles();
      return res.status(422).json({
        success: false,
        message: 'Serah terima hanya mendukung keputusan lanjut (tandai selesai).'
      });
    }

    const resolvedReturnStage =
      qc_decision === 'kembali'
        ? (stage === 'delivery' ? 'packing' : returned_to_stage)
        : null;

    let bags = [];
    let packings = [];
    let kgItems = [];
    try {
      if (req.body.bags) bags = JSON.parse(req.body.bags);
      if (req.body.packings) packings = JSON.parse(req.body.packings);
      if (req.body.kg_items) kgItems = JSON.parse(req.body.kg_items);
    } catch (_) {
      await cleanupFiles();
      return res.status(422).json({ success: false, message: 'Format rincian plastik/packing tidak valid' });
    }
    // Rincian jenis pakaian kiloan: wajib di Tim Cuci, opsional di Frontliner/Delivery (pickup)
    if (!Array.isArray(kgItems) || kgItems.length > 500 || (kgItems.length && !KG_ENTRY_STAGES.includes(stage))) {
      await cleanupFiles();
      return res.status(422).json({ success: false, message: 'Rincian jenis pakaian tidak valid' });
    }
    kgItems = kgItems.map((k) => ({
      bag_no: Number(k?.bag_no),
      item_kg_id: Number(k?.item_kg_id) || null,
      item_name: String(k?.item_name || '').trim().slice(0, 100),
      qty_pcs: Number(k?.qty_pcs)
    }));
    if (kgItems.some((k) => !Number.isInteger(k.qty_pcs) || k.qty_pcs < 1 || k.qty_pcs > 999 || (!k.item_kg_id && !k.item_name))) {
      await cleanupFiles();
      return res.status(422).json({ success: false, message: 'Rincian jenis pakaian: pilih jenis & isi jumlah (1–999)' });
    }
    if (kgItems.some((k) => k.item_kg_id)) {
      const ids = [...new Set(kgItems.filter((k) => k.item_kg_id).map((k) => k.item_kg_id))];
      const [masterRows] = await myWaschenPool.query(
        'SELECT id, name FROM mst_item_kg WHERE is_active = 1 AND id IN (?)', [ids]
      );
      const nameById = new Map(masterRows.map((r) => [r.id, r.name]));
      if (nameById.size !== ids.length) {
        await cleanupFiles();
        return res.status(422).json({ success: false, message: 'Jenis pakaian tidak ditemukan / nonaktif' });
      }
      // Nama selalu dari master, bukan dari klien
      kgItems.forEach((k) => { if (k.item_kg_id) k.item_name = nameById.get(k.item_kg_id); });
    }

    // Ambil item + validasi posisi
    const [detailRows] = await myWaschenPool.query(
      `SELECT d.*, t.outlet_id, t.id AS txn_id, t.payment_status, t.order_no,
              cat.code AS category_code
       FROM tr_transaction_detail d
       JOIN tr_transaction t ON t.id = d.transaction_id
       LEFT JOIN mst_service s ON s.id = d.service_id
       LEFT JOIN mst_service_category cat ON cat.id = s.category_id
       WHERE d.id = ? LIMIT 1`,
      [transaction_detail_id]
    );
    if (detailRows.length === 0) {
      await cleanupFiles();
      return res.status(404).json({ success: false, message: 'Item tidak ditemukan' });
    }
    const detail = detailRows[0];

    // Item didistribusikan: QC awal tidak dikunci outlet (staf drop point bisa dari outlet mana pun,
    // siapa duluan menang); tahap berikutnya hanya oleh cabang tujuan.
    // Item tidak didistribusikan: semua tahap oleh outlet nota, seperti outlet biasa.
    const isDistributedItem = isDistributed(detail);
    const workOutletId = workOutletOf(detail, stage);
    if (!(isDistributedItem && stage === 'frontliner') && !assertSameOutlet(req, res, workOutletId)) {
      await cleanupFiles();
      return;
    }

    // Nota "Ambil di Outlet" (mis. dari Smartlink) yang mendadak minta diantar: QC Delivery lewat
    // pencarian otomatis mengubah seluruh nota jadi Delivery (sama seperti ubah pengambilan di POS).
    if (stage === 'delivery' && detail.fulfillment_type !== 'Delivery_Kurir'
      && !['Selesai', 'Dibatalkan', 'Sedang Diantar'].includes(detail.item_work_status)) {
      await convertNotaToDelivery(detail.txn_id, Number(employeeId) || null);
      detail.fulfillment_type = 'Delivery_Kurir';
      if (detail.item_work_status === 'Siap Diambil') detail.item_work_status = 'Siap Diantar';
    }

    let skippedStages = [];
    if (detail.item_work_status !== STAGE_STATUS[stage]) {
      const skip = skippedStagesFor(detail, stage);
      if (!skip) {
        await cleanupFiles();
        return res.status(409).json({
          success: false,
          message: `Item tidak berada di tahap ini (posisi sekarang: ${detail.item_work_status})`
        });
      }
      skippedStages = skip;
    }
    if (Number(detail.is_on_hold) === 1) {
      await cleanupFiles();
      return res.status(409).json({ success: false, message: 'Item sedang di-hold, selesaikan konfirmasi terlebih dahulu' });
    }
    if (Number(detail.is_cleanox) === 1 && CLEANOX_SKIP_STAGES.includes(stage)) {
      await cleanupFiles();
      return res.status(409).json({ success: false, message: 'Item Cleanox By Waschen dikerjakan tim Cleanox, bukan produksi Waschen' });
    }

    const isKiloan = detail.category_code === 'KILOAN' || String(detail.unit).toLowerCase() === 'kg';
    // Rincian plastik Frontliner opsional (keputusan user 2026-11-26); Tim Cuci & Setrika tetap wajib total
    if (isKiloan && ['washing', 'ironing'].includes(stage) && bags.length === 0) {
      await cleanupFiles();
      return res.status(422).json({ success: false, message: 'Item kiloan wajib diisi rincian plastik' });
    }
    // Plastik hanya dihitung Frontliner. Tim Cuci merinci jenis pakaian satu daftar, dikirim
    // sebagai satu baris total (bag_no 1). Selisih dari Frontliner hanya peringatan di form.
    if (isKiloan && stage === 'washing') {
      const bagNos = new Set(bags.map((b) => Number(b.bag_no)));
      const sum = kgItems.reduce((s, k) => s + k.qty_pcs, 0);
      const total = bags.reduce((s, b) => s + (Number(b.qty_pcs) || 0), 0);
      let kgError = null;
      if (kgItems.some((k) => !bagNos.has(k.bag_no))) kgError = 'Rincian jenis pakaian tidak cocok dengan nomor plastik';
      else if (sum < 1) kgError = 'Rincian jenis pakaian wajib diisi';
      else if (sum !== total) kgError = `Total rincian (${sum}) tidak sama dengan total quantity (${total})`;
      if (kgError) {
        await cleanupFiles();
        return res.status(422).json({ success: false, message: kgError });
      }
    }
    // Frontliner/Delivery: rinci opsional per plastik, tapi plastik yang dirinci totalnya wajib cocok
    if (stage === 'frontliner' && kgItems.length) {
      const bagNos = new Set(bags.map((b) => Number(b.bag_no)));
      let kgError = !isKiloan
        ? 'Rincian jenis pakaian hanya untuk item kiloan'
        : kgItems.some((k) => !bagNos.has(k.bag_no)) ? 'Rincian jenis pakaian tidak cocok dengan nomor plastik' : null;
      for (const b of bags) {
        if (kgError) break;
        const no = Number(b.bag_no);
        const sum = kgItems.filter((k) => k.bag_no === no).reduce((s, k) => s + k.qty_pcs, 0);
        if (sum > 0 && sum !== Number(b.qty_pcs)) {
          kgError = `Plastik ${no}: total rincian (${sum}) tidak sama dengan jumlah plastik (${Number(b.qty_pcs)})`;
        }
      }
      if (kgError) {
        await cleanupFiles();
        return res.status(422).json({ success: false, message: kgError });
      }
    }
    // Rincian packing wajib saat item keluar dari packing. Kembali/hold belum dikemas, item tetap di
    // tahap ini dan QC ulang setelah konfirmasi.
    if (stage === 'packing' && isKiloan && qc_decision === 'lanjut' && packings.length === 0) {
      await cleanupFiles();
      return res.status(422).json({ success: false, message: 'Item kiloan wajib diisi rincian packing' });
    }

    // Tim Setrika & Tim Packing (kiloan): ceklis tiap baris rincian jenis pakaian versi terbaru.
    // ✗ wajib isi jumlah ditemukan → QC wajib Temuan, ringkasan selisih masuk catatan otomatis.
    // Nota tanpa rincian tetap memakai total quantity seperti sebelumnya.
    const kgChecks = [];
    let kgCheckSummary = null;
    if (isKiloan && KG_CHECK_STAGES.includes(stage)) {
      const expectedRows = await loadLatestKgRows(myWaschenPool, detail.id);
      if (expectedRows.length) {
        let rawChecks = null;
        try { rawChecks = JSON.parse(req.body.kg_checks || '[]'); } catch (_) { rawChecks = null; }
        let checkError = null;
        if (!Array.isArray(rawChecks) || rawChecks.length === 0) {
          checkError = 'Ceklis rincian jenis pakaian wajib diisi. Muat ulang aplikasi bila form masih meminta total quantity.';
        } else {
          const byKey = new Map(rawChecks.map((c) => [kgKey(c), c]));
          for (const e of expectedRows) {
            const c = byKey.get(kgKey(e));
            if (!c) { checkError = `Ceklis belum lengkap: ${e.item_name}`; break; }
            const match = c.is_match === true || Number(c.is_match) === 1;
            const actual = match ? e.qty_pcs : Number(c.actual_qty);
            if (!match && (c.actual_qty === '' || c.actual_qty == null || !Number.isInteger(actual) || actual < 0 || actual > 999 || actual === e.qty_pcs)) {
              checkError = `${e.item_name}: isi jumlah ditemukan (berbeda dari ${e.qty_pcs} pcs)`;
              break;
            }
            kgChecks.push({
              item_kg_id: e.item_kg_id,
              item_name: e.item_name,
              expected_qty: e.qty_pcs,
              actual_qty: actual,
              is_match: match ? 1 : 0
            });
          }
        }
        const wrong = kgChecks.filter((c) => !c.is_match);
        if (!checkError && wrong.length && qc_status !== 'temuan') {
          checkError = 'Ada jenis pakaian yang tidak sesuai, hasil QC wajib Temuan';
        }
        if (checkError) {
          await cleanupFiles();
          return res.status(422).json({ success: false, message: checkError });
        }
        if (wrong.length) {
          kgCheckSummary = `Tidak sesuai rincian: ${wrong
            .map((c) => `${c.item_name} tercatat ${c.expected_qty}, ditemukan ${c.actual_qty}`)
            .join('; ')}`;
        }
        // Tim Setrika: total tahap ini = jumlah yang ditemukan (riwayat plastik tetap terisi)
        if (stage === 'ironing') bags = [{ bag_no: 1, qty_pcs: kgChecks.reduce((s, c) => s + c.actual_qty, 0) }];
      }
    }
    const noteText = [kgCheckSummary, notes?.trim()].filter(Boolean).join('\n') || null;

    const employeeName = await resolveEmployeeName(employeeId, req.user.email);
    const roleUsed = await resolveEmployeeRole(employeeId);

    // MEMORY LEMBUR: flag KPI hanya jika completed_at jatuh di dalam [start_time, end_time]
    // slot tr_overtime aktif (pengajuan/disetujui). Kerja di luar end_time tanpa perpanjang → normal.
    let overtimeId = null;
    let workTimeFlag = 'normal';
    try {
      const cover = await findCoveringOvertime(employeeId, new Date());
      if (cover) {
        overtimeId = cover.overtime_id;
        workTimeFlag = cover.work_time_flag;
      }
    } catch (otErr) {
      console.warn('findCoveringOvertime skipped:', otErr.message);
    }

    conn = await myWaschenPool.getConnection();
    await conn.beginTransaction();

    const progressStatus =
      qc_decision === 'hold' ? 'hold' : qc_decision === 'kembali' ? 'returned' : 'done';

    for (const skipped of skippedStages) {
      await conn.query(
        `INSERT INTO tr_item_progress
           (transaction_id, transaction_detail_id, stage, employee_id, employee_name, role_used,
            outlet_id, qc_status, qc_decision, notes, status, work_time_flag)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'aman', 'lanjut', ?, 'skipped', 'normal')`,
        [
          detail.txn_id,
          detail.id,
          skipped,
          employeeId,
          employeeName,
          roleUsed,
          workOutletOf(detail, skipped),
          `Dilewati — langsung di-QC ${SKIP_STAGE_LABEL[stage] || stage}`
        ]
      );
    }

    const [progressResult] = await conn.query(
      `INSERT INTO tr_item_progress
         (transaction_id, transaction_detail_id, stage, employee_id, employee_name, role_used,
          outlet_id, qc_status, qc_decision, returned_to_stage, notes, wa_contacted, status,
          overtime_id, work_time_flag)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        detail.txn_id,
        detail.id,
        stage,
        employeeId,
        employeeName,
        roleUsed,
        workOutletId,
        qc_status,
        qc_decision,
        qc_decision === 'kembali' ? resolvedReturnStage : null,
        noteText,
        stage === 'frontliner' && (wa_contacted === '1' || wa_contacted === 1) ? 1 : 0,
        progressStatus,
        overtimeId,
        workTimeFlag
      ]
    );
    const progressId = progressResult.insertId;

    // Rincian plastik
    if (bags.length > 0) {
      const bagValues = bags.map((b, i) => [
        progressId,
        detail.id,
        Number(b.bag_no) || i + 1,
        Number(b.qty_pcs) || 0,
        b.notes?.trim() || null
      ]);
      await conn.query(
        'INSERT INTO tr_item_bag_detail (progress_id, transaction_detail_id, bag_no, qty_pcs, notes) VALUES ?',
        [bagValues]
      );
    }

    // Rincian jenis pakaian kiloan — satu versi per tahap (Frontliner & Tim Cuci disimpan
    // berdampingan sebagai riwayat). QC ulang di tahap yang sama menggantikan versi tahap itu saja.
    if (isKiloan && KG_ENTRY_STAGES.includes(stage)) {
      await conn.query(
        `DELETE k FROM tr_item_kg_detail k
         JOIN tr_item_progress p ON p.id = k.progress_id
         WHERE k.transaction_detail_id = ? AND p.stage = ?`,
        [detail.id, stage]
      );
      if (kgItems.length > 0) {
        await conn.query(
          'INSERT INTO tr_item_kg_detail (progress_id, transaction_detail_id, bag_no, item_kg_id, item_name, qty_pcs) VALUES ?',
          [kgItems.map((k) => [progressId, detail.id, k.bag_no, k.item_kg_id, k.item_name, k.qty_pcs])]
        );
      }
    }

    // Rincian packing (replace existing utk item ini)
    if (stage === 'packing' && packings.length > 0) {
      await conn.query('DELETE FROM tr_item_packing WHERE transaction_detail_id = ?', [detail.id]);
      const packValues = packings.map((p, i) => {
        const no = Number(p.packing_no) || i + 1;
        const qty = Number(p.qty_pcs) || 0;
        return [detail.txn_id, detail.id, progressId, no, qty, `Packing ${no} — ${qty} pcs`];
      });
      await conn.query(
        'INSERT INTO tr_item_packing (transaction_id, transaction_detail_id, progress_id, packing_no, qty_pcs, label) VALUES ?',
        [packValues]
      );
    }

    // Ceklis jenis pakaian Tim Setrika / Tim Packing — riwayat per aksi QC
    if (kgChecks.length > 0) {
      await conn.query(
        `INSERT INTO tr_item_kg_check
           (progress_id, transaction_detail_id, stage, item_kg_id, item_name, expected_qty, actual_qty, is_match)
         VALUES ?`,
        [kgChecks.map((c) => [progressId, detail.id, stage, c.item_kg_id, c.item_name, c.expected_qty, c.actual_qty, c.is_match])]
      );
    }

    // Update state item
    const detailUpdates = [];
    const detailParams = [];
    let nextStatus = null;

    if (qc_decision === 'lanjut') {
      nextStatus = nextStatusFor(stage, {
        ...detail,
        requires_ironing:
          stage === 'frontliner' && requires_ironing !== undefined
            ? Number(requires_ironing)
            : detail.requires_ironing
      });
      detailUpdates.push('item_work_status = ?');
      detailParams.push(nextStatus);
      if (['Siap Diambil', 'Siap Diantar', 'Sedang Diantar', 'Selesai'].includes(nextStatus)) {
        detailUpdates.push('item_completed_at = NOW()');
      }
      if (qc_status === 'temuan') {
        detailUpdates.push('has_finding = 1', 'finding_note = ?');
        detailParams.push(noteText || 'Temuan dilanjutkan dengan catatan');
      }
    } else if (qc_decision === 'kembali' && stage === 'delivery') {
      // QC final delivery gagal / temuan → kembalikan ke packing
      detailUpdates.push(
        "item_work_status = 'Pengemasan'",
        'item_completed_at = NULL',
        'is_on_hold = 0',
        'hold_stage = NULL'
      );
      if (qc_status === 'temuan') {
        detailUpdates.push('has_finding = 1', 'finding_note = ?');
        detailParams.push(noteText || 'Dikembalikan ke packing dari QC delivery');
      }
    } else {
      // hold / kembali (tahap lain) → item tetap di posisi, ditandai hold
      // (lompat tahap: posisinya dipindah dulu ke tahap ini)
      if (skippedStages.length) {
        detailUpdates.push('item_work_status = ?');
        detailParams.push(STAGE_STATUS[stage]);
      }
      detailUpdates.push('is_on_hold = 1', 'hold_stage = ?');
      detailParams.push(stage === 'delivery' ? 'packing' : stage);
      if (qc_status === 'temuan') {
        detailUpdates.push('finding_note = ?');
        detailParams.push(noteText || 'Temuan menunggu konfirmasi');
      }
    }

    if (stage === 'frontliner' && requires_ironing !== undefined) {
      detailUpdates.push('requires_ironing = ?');
      detailParams.push(Number(requires_ironing) === 0 ? 0 : 1);
    }

    detailParams.push(detail.id);
    await conn.query(
      `UPDATE tr_transaction_detail SET ${detailUpdates.join(', ')} WHERE id = ?`,
      detailParams
    );

    // Cleanox By Waschen: QC frontliner tercatat di antrean Cleanox (tidak mengunci Pickup Cleanox)
    if (Number(detail.is_cleanox) === 1 && stage === 'frontliner' && qc_decision === 'lanjut') {
      try {
        await conn.query(
          `UPDATE tr_cleanox_by_waschen
           SET qc_frontliner_at = NOW(), qc_frontliner_by = ?
           WHERE transaction_detail_id = ? AND qc_frontliner_at IS NULL`,
          [employeeId, detail.id]
        );
      } catch (err) {
        if (err?.code !== 'ER_NO_SUCH_TABLE') throw err; // tabel Phase 17 belum dimigrasi
      }
    }

    // Log: tahap dikerjakan. Delivery lanjut → Sedang Diantar; handover lanjut → Selesai.
    let logStatus = STAGE_STATUS[stage] || detail.item_work_status;
    if (stage === 'delivery' && qc_decision === 'lanjut') {
      logStatus = 'Sedang Diantar';
    } else if (stage === 'delivery' && qc_decision === 'kembali') {
      logStatus = 'Pengemasan';
    } else if (stage === 'handover' && qc_decision === 'lanjut') {
      logStatus = 'Selesai';
    }
    await conn.query(
      `INSERT INTO tr_transaction_status_log (transaction_id, transaction_detail_id, status, employee_id, notes)
       VALUES (?, ?, ?, ?, ?)`,
      [
        detail.txn_id,
        detail.id,
        logStatus,
        employeeId,
        `[${stage}] QC ${qc_status} — ${qc_decision}${skippedStages.length ? ` (melewati ${skippedStages.map((x) => SKIP_STAGE_LABEL[x] || x).join(', ')})` : ''}${noteText ? ` : ${noteText}` : ''}`
      ]
    );

    await recalcWorkStatus(conn, detail.txn_id);

    // Semua item aktif sudah Selesai → tandai picked_up_at (filter POS: Diambil)
    if (qc_decision === 'lanjut' && stage === 'handover') {
      const [activeItems] = await conn.query(
        `SELECT item_work_status FROM tr_transaction_detail
         WHERE transaction_id = ?
           AND COALESCE(item_work_status, '') != 'Dibatalkan'`,
        [detail.txn_id]
      );
      const allDone =
        activeItems.length > 0 &&
        activeItems.every((it) => it.item_work_status === 'Selesai');
      if (allDone) {
        await conn.query(
          `UPDATE tr_transaction
           SET picked_up_at = COALESCE(picked_up_at, NOW())
           WHERE id = ?`,
          [detail.txn_id]
        );
      }
    }

    // Simpan foto ke disk SETELAH data QC siap — baru catat path di DB
    if (incomingPhotos.length > 0) {
      const savedPhotos = await saveProduksiPhotoBuffers(stage, incomingPhotos, req);
      savedPhotoPaths.push(...savedPhotos);
      const photoType =
        stage === 'handover' && qc_status !== 'temuan'
          ? 'hasil'
          : qc_status === 'temuan'
            ? 'temuan'
            : 'qc';
      const publicPath = getProduksiPhotoPublicPath(stage);
      const photoValues = savedPhotos.map(({ fileName }) => [
        progressId,
        `${publicPath}/${fileName}`,
        photoType
      ]);
      await conn.query(
        'INSERT INTO tr_item_progress_photo (progress_id, photo_path, photo_type) VALUES ?',
        [photoValues]
      );
      qcPhotoPaths = photoValues.map((v) => v[1]);
    }

    await conn.commit();

    // Verifikasi balik
    const [verify] = await myWaschenPool.query(
      'SELECT id, item_work_status, has_finding, is_on_hold, hold_stage, requires_ironing FROM tr_transaction_detail WHERE id = ?',
      [detail.id]
    );

    emitDataChange({
      domain: 'progress',
      outletId: workOutletId,
      employeeId,
      action: 'qc',
      meta: { stage, transaction_id: detail.txn_id }
    });
    // Item didistribusikan tampil di dua outlet (nota & cabang tujuan): refresh outlet satunya juga
    const otherOutletId = isDistributedItem
      ? (Number(workOutletId) === Number(detail.outlet_id) ? detail.production_outlet_id : detail.outlet_id)
      : null;
    if (otherOutletId && Number(otherOutletId) !== Number(workOutletId)) {
      emitDataChange({
        domain: 'progress',
        outletId: otherOutletId,
        employeeId,
        action: 'qc',
        meta: { stage, transaction_id: detail.txn_id }
      });
    }
    // Halaman Delivery ikut di-refresh saat item masuk/keluar antrean kurir.
    // 'Siap Diantar' penting: itulah saat nota baru muncul di tab Delivery (hasil QC packing).
    const touchesDelivery =
      ['delivery', 'handover', 'frontliner'].includes(stage) ||
      nextStatus === 'Siap Diantar';
    if (touchesDelivery) {
      emitDataChange({
        domain: 'delivery',
        outletId: detail.outlet_id,
        employeeId,
        action: 'qc',
        meta: { stage, transaction_id: detail.txn_id }
      });
    }

    // QC tersimpan -> perbarui galeri Foto Item di POS (gagal di sini tidak membatalkan QC)
    const itemPhotos = shareItemPhotos
      ? await syncQcPhotosToPos({
        detailId: detail.id,
        // Foto Item yang dipertahankan disimpan lebih dulu; sisanya = foto baru QC ini
        photoPaths: qcPhotoPaths.slice(keptItemPhotos.length),
        removedIds: removedItemPhotoIds,
        employeeId
      })
      : null;

    const successMessage =
      stage === 'handover' && qc_decision === 'lanjut'
        ? 'Serah terima tersimpan, item selesai diantar'
        : qc_decision === 'lanjut'
          ? 'QC tersimpan, item lanjut ke tahap berikutnya'
          : qc_decision === 'hold'
            ? 'QC tersimpan, item di-hold menunggu konfirmasi'
            : 'QC tersimpan, item dikembalikan untuk konfirmasi';

    return res.status(201).json({
      success: true,
      message: successMessage,
      data: { progress_id: progressId, item: verify[0] },
      ...(itemPhotos ? { itemPhotos } : {})
    });
  } catch (error) {
    if (conn) { try { await conn.rollback(); } catch (_) { /* ignore */ } }
    await cleanupFiles();
    console.error('submitQC error:', error);
    return res.status(500).json({ success: false, message: 'Gagal menyimpan QC', error: error.message });
  } finally {
    if (conn) conn.release();
  }
};

/**
 * GET /api/progress/holds?stage=&outlet_id=
 * Daftar item hold per role/tahap penyelesaian (resolver).
 * Contoh: temuan cuci dikembalikan ke frontliner → muncul di holds?stage=frontliner
 */
export const getHolds = async (req, res) => {
  try {
    const { stage } = req.query;
    const outletId = Number(req.query.outlet_id) || req.user.assignedOutletId;
    if (!outletId) {
      return res.status(422).json({ success: false, message: 'Outlet belum ditetapkan' });
    }
    if (!stage || !STAGES.includes(stage)) {
      return res.status(422).json({ success: false, message: 'Tahap tidak valid' });
    }

    const [rows] = await myWaschenPool.query(
      `SELECT d.id AS detail_id, d.transaction_id, d.service_name, d.qty, d.unit,
              d.item_work_status, d.has_finding, d.finding_note, d.hold_stage,
              t.order_no, ${DROP_POINT_COLS_SQL},
              c.name AS customer_name, c.phone AS customer_phone,
              cat.code AS category_code,
              p.id AS progress_id, p.stage AS reported_stage, p.qc_decision, p.returned_to_stage,
              p.notes AS report_notes, p.employee_name AS reported_by, p.created_at AS reported_at,
              COALESCE(p.returned_to_stage, p.stage) AS resolver_stage
       FROM tr_transaction_detail d
       JOIN tr_transaction t ON t.id = d.transaction_id
       LEFT JOIN mst_customer c ON c.id = t.customer_id
       ${DROP_POINT_JOIN_SQL}
       LEFT JOIN mst_service s ON s.id = d.service_id
       LEFT JOIN mst_service_category cat ON cat.id = s.category_id
       JOIN tr_item_progress p ON p.transaction_detail_id = d.id AND p.status IN ('hold','returned')
         AND p.hold_resolved_at IS NULL
       WHERE d.is_on_hold = 1 AND ${HOLD_OUTLET_MATCH_SQL}
         AND COALESCE(p.returned_to_stage, p.stage) = ?
       ORDER BY p.created_at ASC`,
      [outletId, stage]
    );

    // Foto laporan hold
    const progressIds = rows.map((r) => r.progress_id);
    let photos = [];
    if (progressIds.length > 0) {
      const [photoRows] = await myWaschenPool.query(
        'SELECT * FROM tr_item_progress_photo WHERE progress_id IN (?)',
        [progressIds]
      );
      photos = photoRows.map((p) => ({ ...p, photo_url: buildPhotoUrl(req, p.photo_path) }));
    }

    const data = rows.map((r) => ({
      ...r,
      photos: photos.filter((p) => p.progress_id === r.progress_id)
    }));

    return res.status(200).json({ success: true, message: 'OK', data });
  } catch (error) {
    console.error('getHolds error:', error);
    return res.status(500).json({ success: false, message: 'Gagal mengambil daftar hold', error: error.message });
  }
};

/**
 * POST /api/progress/hold/:detailId/resolve
 * Body: { decision: 'lanjut'|'batal', note }
 * lanjut → hold dilepas, item tetap di tahap sekarang (dikerjakan ulang dgn label temuan)
 * batal  → item dibatalkan
 */
export const resolveHold = async (req, res) => {
  let conn;
  try {
    const employeeId = req.user.employee_id;
    const { detailId } = req.params;
    const { decision, note } = req.body;

    if (!['lanjut', 'batal'].includes(decision)) {
      return res.status(422).json({ success: false, message: 'Keputusan tidak valid' });
    }

    const [detailRows] = await myWaschenPool.query(
      `SELECT d.*, t.id AS txn_id, t.outlet_id FROM tr_transaction_detail d
       JOIN tr_transaction t ON t.id = d.transaction_id
       WHERE d.id = ? LIMIT 1`,
      [detailId]
    );
    if (detailRows.length === 0) {
      return res.status(404).json({ success: false, message: 'Item tidak ditemukan' });
    }
    const detail = detailRows[0];
    let holdResolverStage = 'frontliner';
    if (isDistributed(detail)) {
      const [holdRows] = await myWaschenPool.query(
        `SELECT COALESCE(returned_to_stage, stage) AS resolver_stage FROM tr_item_progress
         WHERE transaction_detail_id = ? AND status IN ('hold','returned') AND hold_resolved_at IS NULL
         ORDER BY id DESC LIMIT 1`,
        [detailId]
      );
      holdResolverStage = holdRows[0]?.resolver_stage || 'frontliner';
    }
    const holdWorkOutletId = workOutletOf(detail, holdResolverStage);
    const holdByDropPointStand = isDistributed(detail) && holdResolverStage === 'frontliner';
    if (!holdByDropPointStand && !assertSameOutlet(req, res, holdWorkOutletId)) return;
    if (Number(detail.is_on_hold) !== 1) {
      return res.status(409).json({ success: false, message: 'Item tidak sedang di-hold' });
    }

    const employeeName = await resolveEmployeeName(employeeId, req.user.email);

    conn = await myWaschenPool.getConnection();
    await conn.beginTransaction();

    // Tutup progress hold yang masih terbuka
    await conn.query(
      `UPDATE tr_item_progress
       SET hold_resolved_at = NOW(), hold_resolved_by = ?, hold_resolution_note = ?
       WHERE transaction_detail_id = ? AND status IN ('hold','returned') AND hold_resolved_at IS NULL`,
      [employeeId, note?.trim() || null, detailId]
    );

    if (decision === 'lanjut') {
      await conn.query(
        `UPDATE tr_transaction_detail
         SET is_on_hold = 0, hold_stage = NULL, has_finding = 1,
             finding_note = COALESCE(?, finding_note)
         WHERE id = ?`,
        [note?.trim() || null, detailId]
      );
    } else {
      await conn.query(
        `UPDATE tr_transaction_detail
         SET is_on_hold = 0, hold_stage = NULL, item_work_status = 'Dibatalkan'
         WHERE id = ?`,
        [detailId]
      );
    }

    await conn.query(
      `INSERT INTO tr_transaction_status_log (transaction_id, transaction_detail_id, status, employee_id, notes)
       VALUES (?, ?, ?, ?, ?)`,
      [
        detail.txn_id,
        detailId,
        decision === 'batal' ? 'Dibatalkan' : detail.item_work_status,
        employeeId,
        `Hold resolved (${decision}) oleh ${employeeName}${note ? ` : ${note.trim()}` : ''}`
      ]
    );

    await recalcWorkStatus(conn, detail.txn_id);
    await conn.commit();

    const [verify] = await myWaschenPool.query(
      'SELECT id, item_work_status, has_finding, is_on_hold FROM tr_transaction_detail WHERE id = ?',
      [detailId]
    );

    emitDataChange({
      domain: 'progress',
      outletId: holdWorkOutletId,
      employeeId,
      action: 'resolve_hold',
      meta: { transaction_id: detail.txn_id }
    });

    return res.status(200).json({
      success: true,
      message: decision === 'lanjut' ? 'Konfirmasi selesai, item dapat diproses kembali' : 'Item dibatalkan',
      data: verify[0]
    });
  } catch (error) {
    if (conn) { try { await conn.rollback(); } catch (_) { /* ignore */ } }
    console.error('resolveHold error:', error);
    return res.status(500).json({ success: false, message: 'Gagal menyelesaikan konfirmasi', error: error.message });
  } finally {
    if (conn) conn.release();
  }
};

/** GET /api/progress/item-kg — master jenis pakaian kiloan (aktif) untuk dropdown rincian */
export const getItemKgMaster = async (req, res) => {
  try {
    const [rows] = await myWaschenPool.query(
      'SELECT id, name FROM mst_item_kg WHERE is_active = 1 ORDER BY sort_order ASC, name ASC'
    );
    return res.status(200).json({ success: true, data: rows });
  } catch (error) {
    console.error('getItemKgMaster error:', error);
    return res.status(500).json({ success: false, message: 'Gagal memuat master jenis pakaian' });
  }
};

/**
 * GET /api/progress/item/:detailId/bag-history
 * Riwayat rincian plastik kiloan per tahap (frontliner, washing, …).
 */
/** GET /api/progress/item/:detailId/item-photos — Foto Item nota untuk mengisi form QC Frontliner */
export const getItemPhotosForQc = async (req, res) => {
  try {
    const detailId = Number(req.params.detailId);
    if (!detailId) return res.status(422).json({ success: false, message: 'Item tidak valid' });
    return res.json({ success: true, data: await loadItemGallery(detailId) });
  } catch (error) {
    console.error('getItemPhotosForQc:', error);
    return res.status(500).json({ success: false, message: 'Gagal memuat Foto Item' });
  }
};

export const getItemBagHistory = async (req, res) => {
  try {
    const detailId = Number(req.params.detailId);
    if (!detailId) {
      return res.status(422).json({ success: false, message: 'ID item tidak valid' });
    }

    const [ownerRows] = await myWaschenPool.query(
      `SELECT t.outlet_id, d.production_outlet_id FROM tr_transaction_detail d
       JOIN tr_transaction t ON t.id = d.transaction_id
       WHERE d.id = ? LIMIT 1`,
      [detailId]
    );
    if (ownerRows.length === 0) {
      return res.status(404).json({ success: false, message: 'Item tidak ditemukan' });
    }
    const mineOutlet = Number(req.user?.assignedOutletId) || null;
    const ownsBagHistory =
      mineOutlet &&
      (Number(ownerRows[0].outlet_id) === mineOutlet ||
        (isDistributed(ownerRows[0]) && Number(ownerRows[0].production_outlet_id) === mineOutlet));
    if (!ownsBagHistory) {
      return res.status(403).json({ success: false, message: 'Data ini milik outlet lain' });
    }

    const [rows] = await myWaschenPool.query(
      `SELECT b.bag_no, b.qty_pcs, b.notes,
              p.id AS progress_id, p.stage, p.employee_name, p.completed_at
       FROM tr_item_bag_detail b
       JOIN tr_item_progress p ON p.id = b.progress_id
       WHERE b.transaction_detail_id = ?
       ORDER BY FIELD(p.stage, 'frontliner', 'washing', 'ironing', 'packing'), p.id ASC, b.bag_no ASC`,
      [detailId]
    );

    // QC ulang di tahap yang sama (mis. setelah hold) menggantikan versi lama, bukan menambah total
    const grouped = {};
    for (const row of rows) {
      if (grouped[row.stage]?.progress_id !== row.progress_id) {
        grouped[row.stage] = {
          progress_id: row.progress_id,
          stage: row.stage,
          employee_name: row.employee_name,
          completed_at: row.completed_at,
          bags: []
        };
      }
      grouped[row.stage].bags.push({
        bag_no: row.bag_no,
        qty_pcs: row.qty_pcs,
        notes: row.notes
      });
    }

    const data = STAGES.filter((s) => grouped[s]).map((s) => ({
      ...grouped[s],
      total_pcs: grouped[s].bags.reduce((sum, b) => sum + Number(b.qty_pcs || 0), 0)
    }));

    // Rincian jenis pakaian per versi (Frontliner/Delivery, Tim Cuci). Versi terbaru = progress terakhir.
    const [kgRows] = await myWaschenPool.query(
      `SELECT k.bag_no, k.item_kg_id, k.item_name, k.qty_pcs,
              k.progress_id, p.stage, p.employee_name, p.completed_at
       FROM tr_item_kg_detail k
       LEFT JOIN tr_item_progress p ON p.id = k.progress_id
       WHERE k.transaction_detail_id = ?
       ORDER BY k.progress_id ASC, k.bag_no ASC, k.id ASC`,
      [detailId]
    );
    const kgVersions = [];
    for (const r of kgRows) {
      let v = kgVersions[kgVersions.length - 1];
      if (!v || v.progress_id !== r.progress_id) {
        v = {
          progress_id: r.progress_id,
          stage: r.stage,
          employee_name: r.employee_name,
          completed_at: r.completed_at,
          items: []
        };
        kgVersions.push(v);
      }
      v.items.push({ bag_no: r.bag_no, item_kg_id: r.item_kg_id, item_name: r.item_name, qty_pcs: r.qty_pcs });
    }
    const kgItems = kgVersions.length ? kgVersions[kgVersions.length - 1].items : [];

    return res.status(200).json({ success: true, message: 'OK', data, kg_items: kgItems, kg_versions: kgVersions });
  } catch (error) {
    console.error('getItemBagHistory error:', error);
    return res.status(500).json({ success: false, message: 'Gagal mengambil riwayat rincian plastik', error: error.message });
  }
};
