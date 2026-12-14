import { mainPool, myWaschenPool } from '../../db/pool.js';
import { ATTENDANCE_UPLOAD_PUBLIC_PATH, deleteAttendancePhotoFile, deleteGroomingPhotoFile } from '../../middleware/upload.js';
import { emitDataChange } from '../../socket/io.js';
import { eventColumnSql, isEventOutlet } from '../../utils/eventOutlet.js';
import { getAttendanceWorkDate, getWibHoursMinutes } from '../../utils/wib.js';
import { requiresGrooming, deriveGroomingStatus } from '../../utils/groomingCleanliness.js';
import {
  getTimeMasterConfig,
  evaluateAttendanceStatus,
  evaluateGroomingStatus,
  timeToMinutes,
  formatHm,
  getWorkDateNow,
  requiresShift,
  findShift,
  DEFAULT_SHIFT_CODE,
  TIME_MASTER_DEFAULTS
} from '../../utils/timeMaster.js';

const MAX_DIST_M = 1000;
/**
 * Tanggal kerja yang boleh absen pulang TANPA absen masuk (keputusan user 2026-12-14:
 * server Biznet down pagi itu, absen masuk tercatat di server lama / tidak sempat).
 * Grooming juga tidak mengunci absen pulang di tanggal ini.
 */
const CHECKOUT_WITHOUT_CHECKIN_DATES = new Set(['2026-12-14']);
const allowsCheckoutWithoutCheckin = (workDate) => CHECKOUT_WITHOUT_CHECKIN_DATES.has(String(workDate || '').slice(0, 10));
const SKIP_GPS_EMPLOYEE_IDS = new Set([165, 163]);
/** >= 5 km dari semua titik absen: absen tetap diterima, foto wajib bertuliskan Diluar Jangkauan. */
const OUT_OF_RANGE_M = 5000;

/** Catatan absen masuk wajib bila absen lewat jam ini (menit dari 00:00 WIB). */
const NOTE_REQUIRED_AFTER_MIN = 8 * 60; // 08:00
const NOTE_MAX_LEN = 255;

const NOTE_REQUIRED_AFTER_HM = `${String(Math.floor(NOTE_REQUIRED_AFTER_MIN / 60)).padStart(2, '0')}:${String(NOTE_REQUIRED_AFTER_MIN % 60).padStart(2, '0')}`;

/** Menit WIB dari nilai DATETIME MySQL (Date maupun string 'YYYY-MM-DD HH:mm:ss'). */
function wibMinutesOf(value) {
  if (!value) return null;
  if (typeof value === 'string') {
    const m = value.match(/(\d{1,2}):(\d{2})/);
    if (m) return Number(m[1]) * 60 + Number(m[2]);
  }
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) return null;
  const { hours, minutes } = getWibHoursMinutes(d);
  return hours * 60 + minutes;
}

async function getEmployeeRole(employeeId) {
  try {
    const [rows] = await myWaschenPool.query(
      'SELECT role FROM mst_role WHERE employee_id = ? LIMIT 1',
      [employeeId]
    );
    return rows[0]?.role || null;
  } catch (_) {
    return null;
  }
}

/**
 * Aturan jam untuk satu absensi.
 * Frontliner: batas telat = open_time shift, pulang cepat = close_time shift
 * (shift kosong = Pagi). Role lain: batas telat 08:00, pulang cepat = close_time Shift Pagi
 * (default 17:00, dari mst_time_shift) — catatan pulang wajib bila absen pulang sebelum jam itu.
 */
async function resolveShiftRule(role, shiftCode) {
  const cfg = await getTimeMasterConfig();
  if (!requiresShift(role)) {
    const pagi = findShift(cfg.shifts, DEFAULT_SHIFT_CODE) || findShift(TIME_MASTER_DEFAULTS.shifts, DEFAULT_SHIFT_CODE);
    const earlyBeforeMin = timeToMinutes(pagi?.close_time);
    return {
      shift: null,
      lateAfterMin: NOTE_REQUIRED_AFTER_MIN,
      lateAfterHm: NOTE_REQUIRED_AFTER_HM,
      earlyBeforeMin,
      earlyBeforeHm: earlyBeforeMin != null ? formatHm(pagi.close_time) : null
    };
  }
  const shift = findShift(cfg.shifts, shiftCode || DEFAULT_SHIFT_CODE) || findShift(cfg.shifts, DEFAULT_SHIFT_CODE);
  const lateAfterMin = timeToMinutes(shift?.open_time) ?? NOTE_REQUIRED_AFTER_MIN;
  const earlyBeforeMin = timeToMinutes(shift?.close_time);
  return {
    shift,
    lateAfterMin,
    lateAfterHm: formatHm(shift?.open_time) || NOTE_REQUIRED_AFTER_HM,
    earlyBeforeMin,
    earlyBeforeHm: earlyBeforeMin != null ? formatHm(shift.close_time) : null
  };
}

/**
 * Catatan wajib bila JAM ABSEN TERCATAT melewati batas: masuk >= batas telat,
 * pulang < jam selesai shift (Frontliner). Sengaja memakai jam tercatat, bukan jam
 * sekarang — catatan diisi setelah absen.
 */
function noteRequirement(punchType, punchTime, rule) {
  const min = wibMinutesOf(punchTime);
  if (min == null) return null;
  if (punchType === 'in' && min >= rule.lateAfterMin) {
    return `Absen masuk setelah pukul ${rule.lateAfterHm} WIB wajib disertai catatan.`;
  }
  // Absen pulang lewat tengah malam (sebelum cutoff work_date) bukan pulang cepat.
  if (punchType === 'out' && rule.earlyBeforeMin != null && min < rule.earlyBeforeMin && min >= rule.lateAfterMin) {
    return `Absen pulang sebelum pukul ${rule.earlyBeforeHm} WIB wajib disertai catatan.`;
  }
  return null;
}

/**
 * Validasi + normalisasi catatan absen.
 * @returns {{ ok: true, value: string|null } | { ok: false, message: string }}
 */
function normalizeNote(raw, { punchType, punchTime, rule }) {
  const text = String(raw ?? '').trim().replace(/\s+/g, ' ');

  if (!text) {
    const required = noteRequirement(punchType, punchTime, rule);
    if (required) return { ok: false, message: required };
    return { ok: true, value: null };
  }

  if (text.length > NOTE_MAX_LEN) {
    return { ok: false, message: `Catatan maksimal ${NOTE_MAX_LEN} karakter.` };
  }
  return { ok: true, value: text };
}

/**
 * Gate absen pulang: Frontliner / Delivery Staff yang grooming-nya belum lengkap
 * wajib mengisi alasan dulu. Tanpa alasan, absen keluar ditolak.
 * @returns {{ ok: true } | { ok: false, message: string }}
 */
async function checkGroomingGateForCheckout(attendanceRow, role) {
  if (!requiresGrooming(role)) return { ok: true };

  const cfg = await getTimeMasterConfig();
  const gCfg = cfg.grooming;
  if (Number(gCfg.feature_enabled) !== 1) return { ok: true };

  const { hours, minutes } = getWibHoursMinutes();
  const gEval = evaluateGroomingStatus(gCfg, hours * 60 + minutes);
  // Sebelum jam kunci karyawan masih bisa melengkapi foto; jangan blokir dulu.
  if (!gEval.pastLock || Number(gCfg.require_reason_after_lock) !== 1) return { ok: true };

  let photoCount = 0;
  try {
    const [cnt] = await myWaschenPool.query(
      'SELECT COUNT(*) AS n FROM tr_attendance_grooming_photo WHERE attendance_id = ?',
      [attendanceRow.attendance_id]
    );
    photoCount = Number(cnt[0]?.n || 0);
  } catch (err) {
    // Tabel grooming belum ada → jangan kunci absen pulang.
    if (err.code === 'ER_NO_SUCH_TABLE') return { ok: true };
    throw err;
  }

  if (deriveGroomingStatus(photoCount, role) === 'lengkap') return { ok: true };

  const reason = String(attendanceRow.grooming_incomplete_reason || '').trim();
  if (reason) return { ok: true };

  return {
    ok: false,
    message: `Grooming belum lengkap dan terkunci sejak pukul ${formatHm(gCfg.lock_after_time)} WIB. Isi alasan grooming dulu sebelum absen pulang.`
  };
}

/** Jam absen dari mst_time_attendance (fallback hardcode di timeMaster) */
export const getTimeStatus = async () => {
  const { hours, minutes } = getWibHoursMinutes();
  const totalMin = hours * 60 + minutes;
  const cfg = await getTimeMasterConfig();
  const att = cfg.attendance;
  const evaluated = evaluateAttendanceStatus(att, totalMin);
  const workDate = await getWorkDateNow();

  return {
    isOpen: evaluated.isOpen,
    isLocked: evaluated.isLocked,
    lockReason: evaluated.lockReason,
    workDate,
    // Catatan diisi setelah absen; wajib/tidaknya dihitung dari jam absen tercatat,
    // jadi di sini cukup kirim ambang + batas panjang.
    note: {
      requiredAfter: formatHm(NOTE_REQUIRED_AFTER_HM),
      maxLength: NOTE_MAX_LEN
    },
    windows: {
      open: formatHm(att.open_time),
      close: formatHm(att.close_time),
      lockEnabled: Number(att.lock_enabled) === 1,
      lockStart: formatHm(att.lock_start_time),
      lockEnd: formatHm(att.lock_end_time),
      workDateCutoff: formatHm(att.work_date_cutoff_time)
    }
  };
};

function haversineMeters(lat1, lon1, lat2, lon2) {
  const R = 6371000;
  const toRad = (x) => (x * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

const buildPhotoUrl = (req, photoPath, photoName) => {
  if (!photoPath || !photoName) return null;
  const normalized = photoPath.startsWith('/') ? photoPath : `/${photoPath}`;
  return `${req.protocol}://${req.get('host')}${normalized}/${encodeURIComponent(photoName)}`;
};

function mapAbsenLocation(row) {
  if (!row) return null;
  return {
    id: row.id,
    name: row.location_name,
    full_name: row.location_name,
    address: row.location_id || null,
    lat: row.latitude,
    lon: row.longitude
  };
}

async function getAbsenLocationById(locationId) {
  try {
    const [rows] = await myWaschenPool.query(
      `SELECT id, location_id, location_name, latitude, longitude
       FROM mst_location_absen WHERE id = ? LIMIT 1`,
      [locationId]
    );
    return mapAbsenLocation(rows[0]);
  } catch (err) {
    if (err.code === 'ER_NO_SUCH_TABLE') return null;
    throw err;
  }
}

async function getOutletById(outletId) {
  const [rows] = await myWaschenPool.query(
    'SELECT id, name, full_name, address, lat, lon FROM mst_outlet WHERE id = ? LIMIT 1',
    [outletId]
  );
  if (rows[0]) return rows[0];
  return getAbsenLocationById(outletId);
}

/** Karyawan sengaja memilih outlet pengganti (penugasan di luar cabang mst_role). */
function isAlternateOutletRequest(body) {
  const flag = String(body?.alternate_outlet ?? '').toLowerCase();
  return (flag === '1' || flag === 'true') && Number(body?.outlet_id) > 0;
}

async function validateLocation(lat, lng, outletId) {
  if (lat == null || lng == null) {
    return { ok: false, message: 'Lokasi tidak tersedia. Aktifkan GPS dan izinkan akses lokasi.' };
  }

  const outlet = await getOutletById(outletId);
  if (!outlet) {
    return { ok: false, message: 'Outlet tidak ditemukan.' };
  }

  const oLat = parseFloat(outlet.lat);
  const oLng = parseFloat(outlet.lon);
  if (!Number.isFinite(oLat) || !Number.isFinite(oLng)) {
    return { ok: false, message: 'Koordinat outlet belum dikonfigurasi. Hubungi admin.' };
  }

  const dist = haversineMeters(parseFloat(lat), parseFloat(lng), oLat, oLng);
  if (dist > MAX_DIST_M) {
    const nearest = await nearestAbsenMeters(lat, lng);
    if (nearest != null && nearest >= OUT_OF_RANGE_M) {
      return { ok: true, outsideRange: true, distance: dist, nearest, outlet };
    }
    return {
      ok: false,
      message: `Anda berada ${Math.round(dist)} meter dari ${outlet.full_name || outlet.name}. Maksimal ${MAX_DIST_M / 1000} km.`,
      distance: dist,
      outlet
    };
  }

  return { ok: true, outsideRange: false, distance: dist, outlet };
}

async function listAbsenPoints() {
  const points = [];
  const push = (lat, lon) => {
    const la = parseFloat(lat);
    const lo = parseFloat(lon);
    if (Number.isFinite(la) && Number.isFinite(lo)) points.push({ lat: la, lon: lo });
  };
  const [rows] = await myWaschenPool.query('SELECT lat, lon FROM mst_outlet');
  rows.forEach((r) => push(r.lat, r.lon));
  try {
    const [locRows] = await myWaschenPool.query(
      'SELECT latitude, longitude FROM mst_location_absen'
    );
    locRows.forEach((r) => push(r.latitude, r.longitude));
  } catch (err) {
    if (err.code !== 'ER_NO_SUCH_TABLE') throw err;
  }
  return points;
}

async function nearestAbsenMeters(lat, lng) {
  const points = await listAbsenPoints();
  if (!points.length) return null;
  const la = parseFloat(lat);
  const lo = parseFloat(lng);
  let min = Infinity;
  for (const p of points) {
    const d = haversineMeters(la, lo, p.lat, p.lon);
    if (d < min) min = d;
  }
  return min;
}

/**
 * GET /api/attendance/today
 */
export const getTodayAttendance = async (req, res) => {
  try {
    const employeeId = req.user.employee_id;
    const workDate = await getWorkDateNow();
    const timeStatus = await getTimeStatus();

    let rows;
    try {
      [rows] = await myWaschenPool.query(
        `SELECT attendance_id, outlet_id, work_date, shift_code,
                check_in_time, check_in_lat, check_in_lng, check_in_photo_path, check_in_photo_name, check_in_note,
                check_out_time, check_out_lat, check_out_lng, check_out_photo_path, check_out_photo_name, check_out_note,
                grooming_status, grooming_incomplete_reason, grooming_locked_at
         FROM tr_attendance
         WHERE employee_id = ? AND work_date = ?
         LIMIT 1`,
        [employeeId, workDate]
      );
    } catch (colErr) {
      if (colErr.code !== 'ER_BAD_FIELD_ERROR') throw colErr;
      [rows] = await myWaschenPool.query(
        `SELECT attendance_id, outlet_id, work_date,
                check_in_time, check_in_lat, check_in_lng, check_in_photo_path, check_in_photo_name,
                check_out_time, check_out_lat, check_out_lng, check_out_photo_path, check_out_photo_name
         FROM tr_attendance
         WHERE employee_id = ? AND work_date = ?
         LIMIT 1`,
        [employeeId, workDate]
      );
    }

    let record = null;
    if (rows.length > 0) {
      record = rows[0];
      record.check_in_photo_url = buildPhotoUrl(req, record.check_in_photo_path, record.check_in_photo_name);
      record.check_out_photo_url = buildPhotoUrl(req, record.check_out_photo_path, record.check_out_photo_name);
    }

    let assignedOutlet = null;
    if (req.user.assignedOutletId) {
      assignedOutlet = await getOutletById(req.user.assignedOutletId);
    }

    const role = await getEmployeeRole(employeeId);
    const shiftRequired = requiresShift(role);
    const cfg = shiftRequired ? await getTimeMasterConfig() : null;
    const rule = await resolveShiftRule(role, record?.shift_code);
    const shift = {
      required: shiftRequired,
      options: shiftRequired
        ? cfg.shifts.map((s) => ({ code: s.code, name: s.name, open: formatHm(s.open_time), close: formatHm(s.close_time) }))
        : [],
      current: shiftRequired ? (record?.shift_code || null) : null,
      lateAfter: rule.lateAfterHm,
      earlyBefore: rule.earlyBeforeHm
    };

    // Catatan wajib yang BELUM diisi (absen sudah tersimpan, catatan menyusul). Frontend memakai ini
    // untuk membuka lagi modal catatan setelah refresh / buka ulang aplikasi. Hanya dihitung bila
    // kolom catatan ada (skema lama tanpa kolom catatan tidak bisa menyimpannya).
    const notePending = { in: null, out: null };
    if (record && 'check_in_note' in record) {
      if (record.check_in_time && !String(record.check_in_note || '').trim()) {
        notePending.in = noteRequirement('in', record.check_in_time, rule);
      }
      if (record.check_out_time && !String(record.check_out_note || '').trim()) {
        notePending.out = noteRequirement('out', record.check_out_time, rule);
      }
    }

    return res.status(200).json({
      success: true,
      message: 'Data absensi hari ini',
      data: {
        record,
        workDate,
        timeStatus,
        assignedOutletId: req.user.assignedOutletId,
        assignedOutlet,
        maxDistanceM: MAX_DIST_M,
        shift,
        notePending,
        allowOutWithoutIn: allowsCheckoutWithoutCheckin(workDate)
      }
    });
  } catch (error) {
    console.error('getTodayAttendance error:', error);
    if (error.code === 'ER_NO_SUCH_TABLE') {
      return res.status(500).json({
        success: false,
        message: 'Fitur absensi sedang dalam perbaikan. Silakan coba lagi nanti atau hubungi admin.'
      });
    }
    return res.status(500).json({ success: false, message: 'Gagal mengambil data absensi', error: error.message });
  }
};

/**
 * GET /api/attendance/outlets
 */
export const getOutlets = async (req, res) => {
  try {
    const [rows] = await myWaschenPool.query(
      `SELECT id, name, full_name, address, lat, lon, ${await eventColumnSql()} FROM mst_outlet ORDER BY name ASC`
    );
    let absenLocations = [];
    try {
      const [locRows] = await myWaschenPool.query(
        `SELECT id, location_id, location_name, latitude, longitude
         FROM mst_location_absen
         ORDER BY location_name ASC`
      );
      absenLocations = locRows.map(mapAbsenLocation);
    } catch (locErr) {
      if (locErr.code !== 'ER_NO_SUCH_TABLE') throw locErr;
    }
    return res.status(200).json({ success: true, data: [...rows, ...absenLocations] });
  } catch (error) {
    console.error('getOutlets error:', error);
    return res.status(500).json({ success: false, message: 'Gagal mengambil daftar outlet', error: error.message });
  }
};

/**
 * POST /api/attendance/check-location
 * Body: { lat, lng, outlet_id }
 */
export const checkLocation = async (req, res) => {
  try {
    const { lat, lng, outlet_id } = req.body;
    const outletId = isAlternateOutletRequest(req.body) ? Number(outlet_id) : req.user.assignedOutletId;

    if (!outletId) {
      return res.status(400).json({ success: false, message: 'Outlet belum ditetapkan untuk akun Anda.' });
    }

    // Outlet event (stand): tanpa cek GPS
    if (await isEventOutlet(outletId)) {
      return res.status(200).json({
        success: true,
        data: {
          inZone: true, outsideRange: false, distance: null, maxDistanceM: MAX_DIST_M, outOfRangeM: OUT_OF_RANGE_M,
          outlet: null, skipGps: true, message: 'Outlet event — absen tanpa cek lokasi.'
        }
      });
    }

    const result = await validateLocation(lat, lng, outletId);
    return res.status(200).json({
      success: true,
      data: {
        inZone: result.ok && !result.outsideRange,
        outsideRange: !!result.outsideRange,
        distance: result.distance != null ? Math.round(result.distance) : null,
        maxDistanceM: MAX_DIST_M,
        outOfRangeM: OUT_OF_RANGE_M,
        outlet: result.outlet || null,
        message: result.outsideRange
          ? 'Di luar jangkauan semua lokasi absen. Absen tetap dicatat.'
          : (result.ok ? 'Anda berada dalam zona outlet.' : result.message)
      }
    });
  } catch (error) {
    console.error('checkLocation error:', error);
    return res.status(500).json({ success: false, message: 'Gagal memeriksa lokasi', error: error.message });
  }
};

/**
 * POST /api/attendance/punch-selfie (multipart)
 * Fields: punch_type (in|out), lat, lng, outlet_id, selfie(file)
 */
export const punchSelfie = async (req, res) => {
  const uploadedName = req.file?.filename || null;
  const cleanupUpload = async () => {
    if (uploadedName) await deleteAttendancePhotoFile(uploadedName);
  };

  try {
    if (!req.file) {
      return res.status(400).json({ success: false, message: 'Foto selfie wajib diambil dari kamera.' });
    }

    const userId = req.user.user_id;
    const employeeId = req.user.employee_id;
    const { punch_type, lat, lng, outlet_id } = req.body;

    if (!['in', 'out'].includes(punch_type)) {
      await cleanupUpload();
      return res.status(400).json({ success: false, message: 'Parameter punch_type tidak valid' });
    }

    const timeStatus = await getTimeStatus();
    if (!timeStatus.isOpen) {
      await cleanupUpload();
      return res.status(400).json({ success: false, message: timeStatus.lockReason });
    }

    const workDate = await getWorkDateNow();
    const [rows] = await myWaschenPool.query(
      'SELECT * FROM tr_attendance WHERE employee_id = ? AND work_date = ? LIMIT 1',
      [employeeId, workDate]
    );

    // Cabang absen = penugasan di mst_role (req.user.assignedOutletId dibaca terkini).
    // Cabang lain hanya diterima bila karyawan memilih "outlet pengganti" secara eksplisit
    // (alternate_outlet=1). Absen pulang tanpa penanda mengikuti cabang saat absen masuk,
    // dan nilai outlet_id dari aplikasi tanpa penanda diabaikan (bisa basi / salah).
    const wantsAlternate = isAlternateOutletRequest(req.body);
    const outletId = wantsAlternate
      ? Number(outlet_id)
      : (punch_type === 'out' && rows[0]?.outlet_id) || req.user.assignedOutletId;
    if (!outletId) {
      await cleanupUpload();
      return res.status(400).json({ success: false, message: 'Outlet absensi belum dipilih.' });
    }

    // Karyawan tertentu, atau outlet event (stand event) → tanpa cek GPS
    const skipGps = SKIP_GPS_EMPLOYEE_IDS.has(Number(employeeId)) || await isEventOutlet(outletId);
    if (!skipGps) {
      const locCheck = await validateLocation(lat, lng, outletId);
      if (!locCheck.ok) {
        await cleanupUpload();
        return res.status(400).json({ success: false, message: locCheck.message });
      }
    }
    const saveLat = lat === '' || lat == null ? null : lat;
    const saveLng = lng === '' || lng == null ? null : lng;

    const photo_path = ATTENDANCE_UPLOAD_PUBLIC_PATH;
    const photo_name = req.file.filename;

    const employeeRole = await getEmployeeRole(employeeId);
    const groomingStatus = requiresGrooming(employeeRole) ? 'kosong' : 'tidak_wajib';

    let shiftCode = null;
    if (punch_type === 'in' && requiresShift(employeeRole)) {
      const cfg = await getTimeMasterConfig();
      shiftCode = String(req.body.shift_code || '').trim();
      if (!findShift(cfg.shifts, shiftCode)) {
        await cleanupUpload();
        return res.status(400).json({ success: false, message: 'Pilih shift (Pagi / Siang) sebelum absen masuk.' });
      }
    }

    if (punch_type === 'in') {
      if (rows.length > 0 && rows[0].check_in_time) {
        await cleanupUpload();
        return res.status(400).json({ success: false, message: 'Anda sudah absen masuk hari ini.' });
      }

      if (rows.length === 0) {
        try {
          await myWaschenPool.query(
            `INSERT INTO tr_attendance
             (user_id, employee_id, outlet_id, work_date, shift_code, check_in_time, check_in_lat, check_in_lng,
              check_in_photo_path, check_in_photo_name, grooming_status)
             VALUES (?, ?, ?, ?, ?, NOW(), ?, ?, ?, ?, ?)`,
            [userId, employeeId, outletId, workDate, shiftCode, saveLat, saveLng, photo_path, photo_name, groomingStatus]
          );
        } catch (insErr) {
          if (insErr.code !== 'ER_BAD_FIELD_ERROR') throw insErr;
          await myWaschenPool.query(
            `INSERT INTO tr_attendance
             (user_id, employee_id, outlet_id, work_date, check_in_time, check_in_lat, check_in_lng, check_in_photo_path, check_in_photo_name)
             VALUES (?, ?, ?, ?, NOW(), ?, ?, ?, ?)`,
            [userId, employeeId, outletId, workDate, saveLat, saveLng, photo_path, photo_name]
          );
        }
      } else {
        const oldInPhoto = rows[0].check_in_photo_name;
        try {
          await myWaschenPool.query(
            `UPDATE tr_attendance
             SET user_id=?, outlet_id=?, shift_code=?, check_in_time=NOW(), check_in_lat=?, check_in_lng=?,
                 check_in_photo_path=?, check_in_photo_name=?, check_in_note=NULL,
                 grooming_status=COALESCE(NULLIF(grooming_status,''), ?)
             WHERE employee_id=? AND work_date=?`,
            [userId, outletId, shiftCode, saveLat, saveLng, photo_path, photo_name, groomingStatus, employeeId, workDate]
          );
        } catch (updErr) {
          if (updErr.code !== 'ER_BAD_FIELD_ERROR') throw updErr;
          await myWaschenPool.query(
            `UPDATE tr_attendance
             SET user_id=?, outlet_id=?, check_in_time=NOW(), check_in_lat=?, check_in_lng=?, check_in_photo_path=?, check_in_photo_name=?
             WHERE employee_id=? AND work_date=?`,
            [userId, outletId, saveLat, saveLng, photo_path, photo_name, employeeId, workDate]
          );
        }
        if (oldInPhoto && oldInPhoto !== photo_name) {
          await deleteAttendancePhotoFile(oldInPhoto);
        }
      }

      emitDataChange({
        domain: 'attendance',
        outletId,
        employeeId,
        action: 'check_in'
      });
      emitDataChange({ domain: 'history', employeeId, action: 'check_in' });
      return res.status(200).json({ success: true, message: 'Absen masuk berhasil dicatat.' });
    }

    const outWithoutIn = allowsCheckoutWithoutCheckin(workDate);
    if (!outWithoutIn && (rows.length === 0 || !rows[0].check_in_time)) {
      await cleanupUpload();
      return res.status(400).json({ success: false, message: 'Anda belum absen masuk hari ini.' });
    }
    if (rows[0]?.check_out_time) {
      await cleanupUpload();
      return res.status(400).json({ success: false, message: 'Anda sudah absen keluar hari ini.' });
    }

    // Tanggal khusus: belum ada baris absensi → buat baris hanya berisi absen pulang
    // (check_in_time NULL; absen masuk dari server lama bisa diisi menyusul).
    if (rows.length === 0) {
      await myWaschenPool.query(
        `INSERT INTO tr_attendance
         (user_id, employee_id, outlet_id, work_date, check_out_time, check_out_lat, check_out_lng,
          check_out_photo_path, check_out_photo_name, grooming_status)
         VALUES (?, ?, ?, ?, NOW(), ?, ?, ?, ?, ?)`,
        [userId, employeeId, outletId, workDate, saveLat, saveLng, photo_path, photo_name, groomingStatus]
      );
      emitDataChange({ domain: 'attendance', outletId, employeeId, action: 'check_out' });
      emitDataChange({ domain: 'history', employeeId, action: 'check_out' });
      return res.status(200).json({ success: true, message: 'Absen keluar berhasil dicatat.' });
    }

    const groomingGate = outWithoutIn ? { ok: true } : await checkGroomingGateForCheckout(rows[0], employeeRole);
    if (!groomingGate.ok) {
      await cleanupUpload();
      return res.status(422).json({ success: false, message: groomingGate.message, code: 'GROOMING_REASON_REQUIRED' });
    }

    const oldOutPhoto = rows[0].check_out_photo_name;
    try {
      await myWaschenPool.query(
        `UPDATE tr_attendance
         SET check_out_time=NOW(), check_out_lat=?, check_out_lng=?,
             check_out_photo_path=?, check_out_photo_name=?, check_out_note=NULL, outlet_id=?
         WHERE employee_id=? AND work_date=?`,
        [saveLat, saveLng, photo_path, photo_name, outletId, employeeId, workDate]
      );
    } catch (updErr) {
      if (updErr.code !== 'ER_BAD_FIELD_ERROR') throw updErr;
      await myWaschenPool.query(
        `UPDATE tr_attendance
         SET check_out_time=NOW(), check_out_lat=?, check_out_lng=?, check_out_photo_path=?, check_out_photo_name=?, outlet_id=?
         WHERE employee_id=? AND work_date=?`,
        [saveLat, saveLng, photo_path, photo_name, outletId, employeeId, workDate]
      );
    }
    if (oldOutPhoto && oldOutPhoto !== photo_name) {
      await deleteAttendancePhotoFile(oldOutPhoto);
    }

    emitDataChange({
      domain: 'attendance',
      outletId,
      employeeId,
      action: 'check_out'
    });
    emitDataChange({ domain: 'history', employeeId, action: 'check_out' });
    return res.status(200).json({ success: true, message: 'Absen keluar berhasil dicatat.' });
  } catch (error) {
    console.error('punchSelfie error:', error);
    await cleanupUpload();
    if (error.code === 'ER_NO_SUCH_TABLE') {
      return res.status(500).json({
        success: false,
        message: 'Fitur absensi sedang dalam perbaikan. Silakan coba lagi nanti atau hubungi admin.'
      });
    }
    return res.status(500).json({ success: false, message: 'Gagal menyimpan absensi', error: error.message });
  }
};

/**
 * POST /api/attendance/note
 * Body: { punch_type: 'in'|'out', note }
 * Catatan diisi SETELAH absen tersimpan. Wajib untuk absen masuk >= 08:00 WIB.
 */
export const savePunchNote = async (req, res) => {
  try {
    const employeeId = req.user.employee_id;
    const { punch_type, note } = req.body;

    if (!['in', 'out'].includes(punch_type)) {
      return res.status(400).json({ success: false, message: 'Parameter punch_type tidak valid' });
    }

    const workDate = await getWorkDateNow();
    let rows;
    try {
      [rows] = await myWaschenPool.query(
        'SELECT check_in_time, check_out_time, shift_code FROM tr_attendance WHERE employee_id = ? AND work_date = ? LIMIT 1',
        [employeeId, workDate]
      );
    } catch (colErr) {
      if (colErr.code !== 'ER_BAD_FIELD_ERROR') throw colErr;
      [rows] = await myWaschenPool.query(
        'SELECT check_in_time, check_out_time FROM tr_attendance WHERE employee_id = ? AND work_date = ? LIMIT 1',
        [employeeId, workDate]
      );
    }
    const rec = rows[0];
    const punchTime = punch_type === 'in' ? rec?.check_in_time : rec?.check_out_time;
    if (!punchTime) {
      return res.status(400).json({
        success: false,
        message: punch_type === 'in' ? 'Anda belum absen masuk hari ini.' : 'Anda belum absen pulang hari ini.'
      });
    }

    const rule = await resolveShiftRule(await getEmployeeRole(employeeId), rec.shift_code);
    const check = normalizeNote(note, { punchType: punch_type, punchTime: punchTime, rule });
    if (!check.ok) {
      return res.status(422).json({ success: false, message: check.message });
    }

    const column = punch_type === 'in' ? 'check_in_note' : 'check_out_note';
    await myWaschenPool.query(
      `UPDATE tr_attendance SET ${column}=? WHERE employee_id=? AND work_date=?`,
      [check.value, employeeId, workDate]
    );

    emitDataChange({ domain: 'attendance', employeeId, action: `note_${punch_type}` });
    return res.status(200).json({ success: true, message: 'Catatan tersimpan.', data: { note: check.value } });
  } catch (error) {
    console.error('savePunchNote error:', error);
    if (error.code === 'ER_BAD_FIELD_ERROR') {
      return res.status(500).json({
        success: false,
        message: 'Fitur catatan absensi sedang dalam perbaikan. Silakan coba lagi nanti atau hubungi admin.'
      });
    }
    return res.status(500).json({ success: false, message: 'Gagal menyimpan catatan', error: error.message });
  }
};

/**
 * POST /api/attendance/shift
 * Body: { shift_code }
 * Frontliner boleh ganti shift setelah absen masuk, selama belum absen pulang.
 */
export const updateShift = async (req, res) => {
  try {
    const employeeId = req.user.employee_id;
    if (!requiresShift(await getEmployeeRole(employeeId))) {
      return res.status(403).json({ success: false, message: 'Pilihan shift hanya untuk Frontliner.' });
    }
    const cfg = await getTimeMasterConfig();
    const shiftCode = String(req.body.shift_code || '').trim();
    if (!findShift(cfg.shifts, shiftCode)) {
      return res.status(400).json({ success: false, message: 'Shift tidak valid.' });
    }

    const workDate = await getWorkDateNow();
    const [rows] = await myWaschenPool.query(
      'SELECT check_in_time, check_out_time FROM tr_attendance WHERE employee_id = ? AND work_date = ? LIMIT 1',
      [employeeId, workDate]
    );
    if (!rows[0]?.check_in_time) {
      return res.status(400).json({ success: false, message: 'Anda belum absen masuk hari ini.' });
    }
    if (rows[0].check_out_time) {
      return res.status(400).json({ success: false, message: 'Shift tidak bisa diganti setelah absen pulang.' });
    }

    await myWaschenPool.query(
      'UPDATE tr_attendance SET shift_code=? WHERE employee_id=? AND work_date=?',
      [shiftCode, employeeId, workDate]
    );
    emitDataChange({ domain: 'attendance', employeeId, action: 'shift' });
    return res.status(200).json({ success: true, message: 'Shift diperbarui.' });
  } catch (error) {
    console.error('updateShift error:', error);
    if (error.code === 'ER_BAD_FIELD_ERROR') {
      return res.status(500).json({
        success: false,
        message: 'Fitur shift absensi sedang dalam perbaikan. Silakan coba lagi nanti atau hubungi admin.'
      });
    }
    return res.status(500).json({ success: false, message: 'Gagal mengganti shift', error: error.message });
  }
};

/**
 * POST /api/attendance/delete-punch
 * Body: { punch_type: 'in'|'out' }
 * Hapus foto di server dan reset data absen agar bisa absen ulang.
 */
export const deletePunch = async (req, res) => {
  try {
    const employeeId = req.user.employee_id;
    const { punch_type } = req.body;

    if (!['in', 'out'].includes(punch_type)) {
      return res.status(400).json({ success: false, message: 'Parameter punch_type tidak valid' });
    }

    const workDate = await getWorkDateNow();
    let photoName = null;

    if (punch_type === 'in') {
      const [existing] = await myWaschenPool.query(
        `SELECT check_in_time, check_in_photo_name, check_out_time
         FROM tr_attendance
         WHERE employee_id = ? AND work_date = ?
         LIMIT 1`,
        [employeeId, workDate]
      );

      if (existing.length === 0 || !existing[0].check_in_time) {
        return res.status(400).json({ success: false, message: 'Data absen masuk tidak ditemukan.' });
      }

      if (existing[0].check_out_time) {
        return res.status(400).json({
          success: false,
          message: 'Tidak dapat menghapus absen masuk karena absen pulang sudah tercatat.'
        });
      }

      photoName = existing[0].check_in_photo_name;

      // Hapus foto grooming milik absensi ini sebelum reset check-in
      try {
        const [gPhotos] = await myWaschenPool.query(
          `SELECT photo_name FROM tr_attendance_grooming_photo
           WHERE employee_id = ? AND work_date = ?`,
          [employeeId, workDate]
        );
        for (const gp of gPhotos) {
          await deleteGroomingPhotoFile(gp.photo_name);
        }
        await myWaschenPool.query(
          `DELETE FROM tr_attendance_grooming_photo WHERE employee_id = ? AND work_date = ?`,
          [employeeId, workDate]
        );
      } catch (_) { /* tabel mungkin belum ada */ }

      try {
        await myWaschenPool.query(
          `UPDATE tr_attendance
           SET check_in_time=NULL, check_in_lat=NULL, check_in_lng=NULL,
               check_in_photo_path=NULL, check_in_photo_name=NULL, check_in_note=NULL
           WHERE employee_id=? AND work_date=?`,
          [employeeId, workDate]
        );
      } catch (updErr) {
        if (updErr.code !== 'ER_BAD_FIELD_ERROR') throw updErr;
        await myWaschenPool.query(
          `UPDATE tr_attendance
           SET check_in_time=NULL, check_in_lat=NULL, check_in_lng=NULL,
               check_in_photo_path=NULL, check_in_photo_name=NULL
           WHERE employee_id=? AND work_date=?`,
          [employeeId, workDate]
        );
      }

      await myWaschenPool.query(
        `DELETE FROM tr_attendance
         WHERE employee_id=? AND work_date=?
           AND check_in_time IS NULL AND check_out_time IS NULL`,
        [employeeId, workDate]
      );
    } else {
      const [existing] = await myWaschenPool.query(
        `SELECT check_out_photo_name, check_out_time
         FROM tr_attendance
         WHERE employee_id = ? AND work_date = ?
         LIMIT 1`,
        [employeeId, workDate]
      );

      if (existing.length === 0 || !existing[0].check_out_time) {
        return res.status(400).json({ success: false, message: 'Data absen pulang tidak ditemukan.' });
      }

      photoName = existing[0].check_out_photo_name;

      try {
        await myWaschenPool.query(
          `UPDATE tr_attendance
           SET check_out_time=NULL, check_out_lat=NULL, check_out_lng=NULL,
               check_out_photo_path=NULL, check_out_photo_name=NULL, check_out_note=NULL
           WHERE employee_id=? AND work_date=?`,
          [employeeId, workDate]
        );
      } catch (updErr) {
        if (updErr.code !== 'ER_BAD_FIELD_ERROR') throw updErr;
        await myWaschenPool.query(
          `UPDATE tr_attendance
           SET check_out_time=NULL, check_out_lat=NULL, check_out_lng=NULL,
               check_out_photo_path=NULL, check_out_photo_name=NULL
           WHERE employee_id=? AND work_date=?`,
          [employeeId, workDate]
        );
      }
    }

    if (photoName) {
      await deleteAttendancePhotoFile(photoName);
    }

    return res.status(200).json({
      success: true,
      message: 'Absensi berhasil dihapus. Silakan absen ulang.'
    });
  } catch (error) {
    console.error('deletePunch error:', error);
    return res.status(500).json({ success: false, message: 'Gagal menghapus absensi', error: error.message });
  }
};
