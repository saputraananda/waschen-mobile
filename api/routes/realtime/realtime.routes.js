import express from 'express';
import path from 'path';
import fs from 'fs';
import { emitDataChange, getIO } from '../../socket/io.js';
import { myWaschenPool } from '../../db/pool.js';
import { uploadProduksiPhotos } from '../../middleware/upload.js';
import { requireCleanlinessForProgress } from '../../middleware/cleanlinessGate.js';
import { submitQC, resolveHold } from '../../controllers/produksi/produksi.controller.js';
import {
  deleteAttendancePhotoFile,
  deleteLeaveDocFile,
  deleteKasbonProofFile,
  deleteProduksiPhotoFile,
  deleteGroomingPhotoFile,
  deleteCleanlinessPhotoFile,
  uploadKasbonPaymentProof,
  uploadWaschenPayslip,
  deleteWaschenPayslipFile,
  payslipAbsPath,
  KASBON_UPLOAD_PUBLIC_PATH
} from '../../middleware/upload.js';

const router = express.Router();

function assertRealtimeSecret(req, res) {
  const secret = req.headers['x-realtime-secret'] || req.headers['x-api-key'];
  const expected = process.env.REALTIME_SECRET || process.env.SESSION_SECRET || 'waschensecret';
  if (!secret || secret !== expected) {
    res.status(401).json({ success: false, message: 'Unauthorized' });
    return false;
  }
  return true;
}

/**
 * POST /api/realtime/notify
 * Dipakai Alsa (atau service lain) setelah ACC/reject agar mobile ikut update.
 * Header: X-Realtime-Secret: <REALTIME_SECRET | SESSION_SECRET>
 * Body: { domain, outletId?, employeeId?, action?, meta? }
 */
router.post('/notify', (req, res) => {
  if (!assertRealtimeSecret(req, res)) return;

  const domain = String(req.body?.domain || '').trim();
  if (!domain) {
    return res.status(422).json({ success: false, message: 'domain wajib' });
  }

  if (!getIO()) {
    return res.status(503).json({ success: false, message: 'Socket belum siap' });
  }

  emitDataChange({
    domain,
    outletId: req.body.outletId ?? null,
    employeeId: req.body.employeeId ?? null,
    action: req.body.action || 'notify',
    meta: req.body.meta || null
  });

  return res.json({ success: true, message: 'Broadcast terkirim' });
});

/**
 * POST /api/realtime/upload-kasbon-payment (multipart, field "proof")
 * Alsa menitipkan bukti pembayaran kasbon ke disk Waschen Mobile.
 * Header: X-Realtime-Secret
 * Response: { success, path: '/uploads/assets/kasbon/bayar_....jpg' }
 */
router.post('/upload-kasbon-payment', (req, res) => {
  if (!assertRealtimeSecret(req, res)) return;

  uploadKasbonPaymentProof.single('proof')(req, res, (err) => {
    if (err) {
      const message = err.code === 'LIMIT_FILE_SIZE'
        ? 'Ukuran bukti terlalu besar (maks 6MB).'
        : (err.message || 'Gagal mengunggah bukti.');
      return res.status(400).json({ success: false, message });
    }
    if (!req.file) {
      return res.status(422).json({ success: false, message: 'File bukti wajib dikirim' });
    }
    return res.json({ success: true, path: `${KASBON_UPLOAD_PUBLIC_PATH}/${req.file.filename}` });
  });
});

const PAYSLIP_MIME = {
  '.pdf': 'application/pdf',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp'
};

/**
 * POST /api/realtime/upload-payslip
 * Alsa menitipkan file slip gaji ke disk Waschen Mobile (tidak publik).
 */
router.post('/upload-payslip', (req, res) => {
  if (!assertRealtimeSecret(req, res)) return;
  uploadWaschenPayslip.single('file')(req, res, (err) => {
    if (err) {
      const message = err.code === 'LIMIT_FILE_SIZE'
        ? 'Ukuran slip terlalu besar (maks 10MB).'
        : (err.message || 'Gagal mengunggah slip gaji.');
      return res.status(400).json({ success: false, message });
    }
    if (!req.file) return res.status(422).json({ success: false, message: 'File slip gaji wajib' });
    return res.json({ success: true, file_path: req.file.filename });
  });
});

router.post('/delete-payslip', async (req, res) => {
  if (!assertRealtimeSecret(req, res)) return;
  const fileName = path.basename(String(req.body?.file_path || req.body?.fileName || ''));
  if (!fileName) return res.status(422).json({ success: false, message: 'file_path wajib' });
  await deleteWaschenPayslipFile(fileName);
  return res.json({ success: true });
});

router.get('/payslip-file/:name', (req, res) => {
  if (!assertRealtimeSecret(req, res)) return;
  const abs = payslipAbsPath(req.params.name);
  if (!abs || !fs.existsSync(abs)) {
    return res.status(404).json({ success: false, message: 'File tidak ditemukan' });
  }
  const ext = path.extname(abs).toLowerCase();
  res.setHeader('Content-Type', PAYSLIP_MIME[ext] || 'application/octet-stream');
  return fs.createReadStream(abs).pipe(res);
});

/**
 * POST /api/realtime/delete-upload
 * Alsa minta hapus file di server Waschen Mobile (prod HTTP mode).
 * Body: { type: 'attendance'|'leave'|'kasbon'|'produksi', fileName?, filePath?, stage? }
 */
router.post('/delete-upload', async (req, res) => {
  if (!assertRealtimeSecret(req, res)) return;

  try {
    const type = String(req.body?.type || '').trim().toLowerCase();
    const fileName = path.basename(String(req.body?.fileName || req.body?.filename || '').trim());
    const filePath = String(req.body?.filePath || req.body?.path || '').trim();
    const stage = String(req.body?.stage || '').trim();

    if (!type) {
      return res.status(422).json({ success: false, message: 'type wajib' });
    }

    if (type === 'attendance') {
      if (!fileName) return res.status(422).json({ success: false, message: 'fileName wajib' });
      await deleteAttendancePhotoFile(fileName);
    } else if (type === 'grooming') {
      if (!fileName) return res.status(422).json({ success: false, message: 'fileName wajib' });
      await deleteGroomingPhotoFile(fileName);
    } else if (type === 'cleanliness') {
      if (!fileName) return res.status(422).json({ success: false, message: 'fileName wajib' });
      await deleteCleanlinessPhotoFile(fileName);
    } else if (type === 'leave') {
      if (!fileName) return res.status(422).json({ success: false, message: 'fileName wajib' });
      await deleteLeaveDocFile(fileName);
    } else if (type === 'kasbon') {
      const target = filePath || fileName;
      if (!target) return res.status(422).json({ success: false, message: 'filePath/fileName wajib' });
      await deleteKasbonProofFile(target);
    } else if (type === 'produksi') {
      if (filePath) {
        await deleteProduksiPhotoFile(filePath);
      } else if (stage && fileName) {
        await deleteProduksiPhotoFile(stage, fileName);
      } else {
        return res.status(422).json({ success: false, message: 'filePath atau stage+fileName wajib' });
      }
    } else {
      return res.status(422).json({ success: false, message: 'type tidak dikenal' });
    }

    return res.json({ success: true, message: 'File dihapus' });
  } catch (err) {
    console.error('[realtime delete-upload]', err);
    return res.status(500).json({ success: false, message: 'Gagal menghapus file' });
  }
});

async function bindPosEmployee(req, res) {
  const employeeId = Number(req.body?.employee_id);
  if (!employeeId) {
    res.status(422).json({ success: false, message: 'Karyawan wajib' });
    return false;
  }
  const [rows] = await myWaschenPool.query(
    'SELECT outlet_id FROM mst_role WHERE employee_id = ? LIMIT 1',
    [employeeId]
  );
  let outletId = Number(rows[0]?.outlet_id) || null;
  const requestedOutletId = Number(req.body?.outlet_id) || null;
  if (!outletId) {
    // Akun tanpa outlet di mst_role (mis. Manajemen) memakai outlet yang dipilih di POS.
    // Aman: endpoint ini hanya bisa dipanggil server POS (X-Realtime-Secret) yang sudah
    // memverifikasi sesi login (qc.controller resolveActor, sama dengan aturan POS).
    if (requestedOutletId) {
      const [o] = await myWaschenPool.query('SELECT id FROM mst_outlet WHERE id = ? LIMIT 1', [requestedOutletId]);
      if (o.length) outletId = requestedOutletId;
    }
    if (!outletId) {
      res.status(403).json({ success: false, message: 'Outlet karyawan belum ditetapkan. Pilih outlet di POS.' });
      return false;
    }
  }
  // Outlet kerja = outlet aktif yang dipilih di POS (backup / drop point), sama seperti header
  // X-Work-Outlet-Id di app Mobile. Dipakai untuk mencatat di outlet mana QC dikerjakan.
  if (requestedOutletId && requestedOutletId !== outletId) {
    const [active] = await myWaschenPool.query(
      'SELECT id FROM mst_outlet WHERE id = ? AND COALESCE(is_active, 0) = 1 LIMIT 1',
      [requestedOutletId]
    );
    if (active.length) outletId = requestedOutletId;
  }
  req.user = {
    employee_id: employeeId,
    employeeId,
    // Dipakai resolveEmployeeName sebagai cadangan nama bila karyawan tidak punya mst_role
    email: String(req.body?.employee_name || '').trim() || null,
    assignedOutletId: outletId
  };
  return true;
}

const uploadQcPhotos = (req, res, next) => {
  uploadProduksiPhotos.array('photos')(req, res, (err) => {
    if (err) {
      const message = err.code === 'LIMIT_FILE_SIZE'
        ? 'Ukuran foto terlalu besar (maks 6MB per foto).'
        : err.code === 'LIMIT_FILE_COUNT'
          ? 'Maksimal 5 foto per pengiriman.'
          : (err.message || 'Gagal mengunggah foto.');
      return res.status(400).json({ success: false, message });
    }
    return next();
  });
};

/**
 * POST /api/realtime/progress-qc
 * My Waschen POS meneruskan QC frontliner / delivery. Secret hanya di server POS.
 * employee_id dipakai untuk jejak dan outlet; role_used tetap dari mst_role di submitQC.
 */
router.post('/progress-qc', (req, res) => {
  if (!assertRealtimeSecret(req, res)) return;
  uploadQcPhotos(req, res, async () => {
    if (res.headersSent) return;
    if (!(await bindPosEmployee(req, res))) return;
    // Galeri Foto Item untuk QC dari POS sudah diurus POS (jangan disinkron dua kali)
    req.qcFromPos = true;
    return requireCleanlinessForProgress(req, res, () => submitQC(req, res));
  });
});

/**
 * POST /api/realtime/progress-hold-resolve
 * Body JSON: { employee_id, detailId, decision, note }
 */
router.post('/progress-hold-resolve', async (req, res) => {
  if (!assertRealtimeSecret(req, res)) return;
  if (!(await bindPosEmployee(req, res))) return;
  req.params.detailId = req.body.detailId;
  return requireCleanlinessForProgress(req, res, () => resolveHold(req, res));
});

export default router;
