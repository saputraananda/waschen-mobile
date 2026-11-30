/**
 * Foto Item nota ⇄ QC Frontliner = satu galeri per item (sama dengan QC Frontliner di POS).
 * Cara TAUTKAN: file foto QC hanya disimpan di server Mobile; Foto Item mencatat alamatnya.
 *
 * - Foto Item yang dipertahankan di form QC diunduh (dari POS / tautan Mobile) lalu disimpan
 *   sebagai bukti QC.
 * - Setelah QC tersimpan, PATH foto baru + Foto Item yang dibuang dikirim ke POS
 *   (POST {POS}/api/internal/qc-item-photos, JSON, header X-Realtime-Secret); POS yang mencatat
 *   tautannya (URL absolut ke server Mobile) & menghapus Foto Item yang dibuang.
 *
 * QC yang diteruskan dari POS (route /api/realtime/progress-qc) TIDAK lewat sini:
 * POS sudah menangani galerinya sendiri (my-waschen-new/api/utils/qcItemPhotos.js).
 *
 * Env: WASCHEN_POS_API_URL (opsional) atau WASCHEN_POS_PUBLIC_URL = alamat server POS;
 *      REALTIME_SECRET / SESSION_SECRET = sama dengan WASCHEN_MOBILE_REALTIME_SECRET di POS.
 */
import path from 'path';
import { myWaschenPool } from '../db/pool.js';
import { loadItemPhotos } from './itemPhotos.js';

const EXT_MIME = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp' };

export function posBase() {
  return String(process.env.WASCHEN_POS_API_URL || process.env.WASCHEN_POS_PUBLIC_URL || '').replace(/\/+$/, '');
}

/**
 * Alamat POS untuk FILE yang dibuka browser (Foto Item disimpan & dilayani server POS).
 * Utamakan WASCHEN_POS_PUBLIC_URL; bila kosong pakai WASCHEN_POS_API_URL. Tanpa keduanya, URL relatif
 * akan jatuh ke server Mobile sendiri (file tidak ada → gambar rusak).
 */
const PROD_POS_PUBLIC_URL = 'https://pos.mywaschen.com';

export function posPublicBase() {
  const fromEnv = process.env.WASCHEN_POS_PUBLIC_URL || process.env.WASCHEN_POS_API_URL || '';
  // Cadangan prod: tanpa env, URL relatif jatuh ke server Mobile (app.mywaschen.com → 422)
  const base = fromEnv || (process.env.NODE_ENV === 'production' ? PROD_POS_PUBLIC_URL : '');
  return String(base).replace(/\/+$/, '');
}

/** URL Foto Item (relatif di DB) → URL absolut ke server POS. */
export function posPhotoUrl(u) {
  if (!u || /^https?:\/\//i.test(u)) return u;
  const base = posPublicBase();
  if (!base) console.warn('[item-photo] WASCHEN_POS_PUBLIC_URL belum diset — Foto Item dari POS tidak bisa tampil:', u);
  return `${base}${String(u).startsWith('/') ? '' : '/'}${u}`;
}

function realtimeSecret() {
  return process.env.REALTIME_SECRET || process.env.SESSION_SECRET || '';
}

/** Daftar id dari body (JSON array / "1,2,3"). */
export function parseIdList(raw) {
  if (raw == null || raw === '') return [];
  let list = raw;
  if (typeof raw === 'string') {
    try {
      list = JSON.parse(raw);
    } catch {
      list = raw.split(',');
    }
  }
  return (Array.isArray(list) ? list : [list]).map((v) => String(v).trim()).filter(Boolean);
}

/** Galeri Foto Item satu item (URL absolut ke POS). */
export async function loadItemGallery(detailId) {
  const [[detail]] = await myWaschenPool.query(
    'SELECT id, photo_url FROM tr_transaction_detail WHERE id = ? LIMIT 1',
    [detailId]
  );
  if (!detail) return [];
  const byDetail = await loadItemPhotos((sql, params) => myWaschenPool.query(sql, params), [detail]);
  return (byDetail[detail.id] || []).map((p) => ({ id: p.id, photo_url: posPhotoUrl(p.photo_url) }));
}

/**
 * Unduh Foto Item yang dipertahankan di form QC → file (format multer) untuk disimpan sebagai bukti QC.
 * Hanya foto milik item ini; foto yang gagal diunduh dilewati.
 */
export async function downloadKeptItemPhotos(detailId, keepIds) {
  if (!keepIds.length) return [];
  const keep = new Set(keepIds.map(String));
  const gallery = (await loadItemGallery(detailId)).filter((p) => keep.has(String(p.id)));
  const files = [];
  for (const p of gallery) {
    try {
      const res = await fetch(p.photo_url, { signal: AbortSignal.timeout(15000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const buffer = Buffer.from(await res.arrayBuffer());
      const name = path.basename(new URL(p.photo_url).pathname) || 'foto-item.jpg';
      const type = String(res.headers.get('content-type') || '').split(';')[0];
      files.push({
        buffer,
        originalname: name,
        mimetype: /^image\//.test(type) ? type : (EXT_MIME[path.extname(name).toLowerCase()] || 'image/jpeg')
      });
    } catch (err) {
      console.warn('[qc-item-photo] Foto Item gagal diunduh dari POS, dilewati:', p.photo_url, err?.message);
    }
  }
  return files;
}

/**
 * Setelah QC Frontliner tersimpan: foto baru masuk galeri Foto Item, Foto Item yang dibuang dihapus.
 * Gagal di sini tidak membatalkan QC. @returns {{added,skipped,removed}|{error:true}|null}
 */
export async function syncQcPhotosToPos({ detailId, photoPaths, removedIds, employeeId }) {
  if (!photoPaths.length && !removedIds.length) return null;
  const base = posBase();
  if (!base) {
    console.warn('[qc-item-photo] WASCHEN_POS_PUBLIC_URL belum diset, Foto Item tidak diperbarui');
    return { error: true };
  }
  try {
    const res = await fetch(`${base}/api/internal/qc-item-photos`, {
      method: 'POST',
      headers: { 'X-Realtime-Secret': realtimeSecret(), 'Content-Type': 'application/json' },
      body: JSON.stringify({
        transaction_detail_id: detailId,
        photo_paths: photoPaths,
        removed_item_photo_ids: removedIds,
        uploaded_by: employeeId || null
      }),
      signal: AbortSignal.timeout(30000)
    });
    const payload = await res.json().catch(() => ({}));
    if (!res.ok || payload.success === false) throw new Error(payload.message || `HTTP ${res.status}`);
    return payload.data || { added: 0, skipped: 0, removed: 0 };
  } catch (err) {
    console.error('[qc-item-photo] sinkron Foto Item ke POS gagal:', err?.message || err);
    return { error: true };
  }
}
