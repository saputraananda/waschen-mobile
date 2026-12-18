import React, { useState, useEffect, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import axios from 'axios';
import Navbar from '../../../components/Navbar';
import useLockBodyScroll from '../../../hooks/useLockBodyScroll.js';
import ConfirmModal, { AlertModal } from '../../../components/ConfirmModal.jsx';
import { createPortal } from 'react-dom';
import { useRealtimeRefresh } from '../../../context/SocketContext.jsx';
import { setPageTitle } from '../../../utils/pageTitle.js';
import useSoftRefresh from '../../../hooks/useSoftRefresh.js';
import formatName from '../../../utils/FormatName.js';
import DataUpdatedModal from '../../../components/DataUpdatedModal.jsx';
import {
  Lock,
  Calendar,
  Clock,
  ChevronLeft,
  ChevronRight,
  ChevronDown,
  Sparkles,
  History as HistoryIcon,
  CalendarDays,
  X,
  Loader2,
  Palmtree,
  Send,
  Trash2,
  RefreshCw
} from 'lucide-react';
import { todayWibISO } from '../../../utils/wib.js';

// Tanggal yang dikunci: karyawan tidak bisa mengajukan libur (hardcode sementara).
// Samakan dengan BLOCKED_DAY_OFF_DATES di api/controllers/history/history.controller.js
const BLOCKED_DAY_OFF_DATES = {
  '2027-01-01': 'Tanggal 1 Januari 2027 tidak bisa diajukan libur. Semua karyawan wajib masuk di hari tersebut.',
};

const api = axios.create({ baseURL: '/api', timeout: 45000 });
api.interceptors.request.use((config) => {
  const token = localStorage.getItem('token');
  if (token) config.headers.Authorization = `Bearer ${token}`;
  return config;
});

const DAYS = ['Min', 'Sen', 'Sel', 'Rab', 'Kam', 'Jum', 'Sab'];
const MONTHS_ID = [
  'Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni',
  'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'
];
const AVAILABLE_YEARS = [2023, 2024, 2025, 2026, 2027, 2028, 2029, 2030];
const MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];

function isoFromDate(dt) {
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
}

/** Periode bulan X = 26 bulan sebelumnya s/d 25 bulan X. monthIndex 0-based. */
function cutoffBounds(year, monthIndex) {
  const startDate = new Date(year, monthIndex - 1, 26);
  const endDate = new Date(year, monthIndex, 25);
  return { startDate, endDate, start: isoFromDate(startDate), end: isoFromDate(endDate) };
}

/** Tanggal pengajuan rules: "20", range "18-22", atau custom "1,3,5" → [hari] urut unik. */
function parseOpenDays(spec) {
  const days = new Set();
  for (const part of String(spec ?? '').replace(/\s+/g, '').split(',').filter(Boolean)) {
    const m = part.match(/^(\d{1,2})(?:-(\d{1,2}))?$/);
    if (!m) return [];
    const from = Number(m[1]);
    const to = m[2] ? Number(m[2]) : from;
    if (from < 1 || to > 31 || from > to) return [];
    for (let d = from; d <= to; d += 1) days.add(d);
  }
  return [...days].sort((a, b) => a - b);
}

const formatOpenDays = (spec) => String(spec).replace(/-/g, '–').replace(/,/g, ', ');

function requestPeriodOnDay(todayKey, openDays = '20') {
  const allowed = parseOpenDays(openDays);
  const [y, m, d] = String(todayKey || '').split('-').map(Number);
  if (!allowed.includes(d) || !y || !m) return null;
  const day = d;
  const pad = (n) => String(n).padStart(2, '0');
  let startY = y;
  let startM = m;
  if (day >= 26) {
    startM += 1;
    if (startM > 12) { startM = 1; startY += 1; }
  }
  const start = `${startY}-${pad(startM)}-26`;
  let endM = startM + 1;
  let endY = startY;
  if (endM > 12) { endM = 1; endY += 1; }
  return { start, end: `${endY}-${pad(endM)}-25` };
}

function cutoffPeriodFromKey(key) {
  const [y, m, d] = key.split('-').map(Number);
  if (d >= 26) return m === 12 ? { year: y + 1, monthIndex: 0 } : { year: y, monthIndex: m };
  return { year: y, monthIndex: m - 1 };
}

function formatKey(key) {
  const [y, m, d] = key.split('-').map(Number);
  return `${d} ${MONTHS_ID[m - 1]} ${y}`;
}

const UI_BY_KIND = {
  hadir: {
    label: 'Hadir',
    color: 'text-emerald-700 bg-emerald-50 border-emerald-200',
    badgeBg: 'bg-emerald-500/20 text-emerald-300 border-emerald-400/20',
    dot: 'bg-emerald-500',
    listColor: 'text-emerald-700',
    listBg: 'bg-emerald-50 text-emerald-600 border-emerald-100'
  },
  leave: {
    color: 'text-red-700 bg-red-50 border-red-200',
    badgeBg: 'bg-red-500/20 text-red-300 border-red-400/20',
    dot: 'bg-red-500',
    listColor: 'text-red-700',
    listBg: 'bg-red-50 text-red-600 border-red-100'
  },
  libur: {
    label: 'Jadwal Libur',
    color: 'text-purple-700 bg-purple-50 border-purple-200',
    badgeBg: 'bg-purple-500/20 text-purple-300 border-purple-400/20',
    dot: 'bg-purple-500',
    listColor: 'text-purple-700',
    listBg: 'bg-purple-50 text-purple-600 border-purple-100'
  },
  libur_pengajuan: {
    label: 'Pengajuan Libur',
    color: 'text-purple-700 bg-purple-50 border-purple-200',
    badgeBg: 'bg-purple-500/20 text-purple-300 border-purple-400/20',
    dot: 'bg-purple-400 ring-2 ring-purple-300 ring-offset-1',
    listColor: 'text-purple-600',
    listBg: 'bg-purple-50/80 text-purple-500 border-purple-100 border-dashed'
  },
  tidak_masuk: {
    label: 'Tidak Masuk',
    color: 'text-red-700 bg-red-50 border-red-200',
    badgeBg: 'bg-red-500/20 text-red-300 border-red-400/20',
    dot: 'bg-red-500',
    listColor: 'text-red-700',
    listBg: 'bg-red-50 text-red-600 border-red-100'
  }
};

const mapDayRecord = (raw) => {
  if (!raw) return null;
  const base = UI_BY_KIND[raw.kind] || UI_BY_KIND.leave;
  return {
    ...raw,
    label: raw.label || base.label || 'Izin',
    color: base.color,
    badgeBg: base.badgeBg,
    dot: base.dot,
    listColor: base.listColor,
    listBg: base.listBg,
    in: raw.check_in || '-',
    out: raw.check_out || '-'
  };
};

const OUTLET_BADGE = [
  'bg-pink-100 text-pink-900 border-pink-200',
  'bg-sky-100 text-sky-900 border-sky-200',
  'bg-emerald-100 text-emerald-900 border-emerald-200',
  'bg-violet-100 text-violet-900 border-violet-200',
  'bg-orange-100 text-orange-900 border-orange-200',
  'bg-teal-100 text-teal-900 border-teal-200',
  'bg-rose-100 text-rose-900 border-rose-200',
  'bg-indigo-100 text-indigo-900 border-indigo-200',
];

function PersonChip({ person, className }) {
  return (
    <span className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-black ${className}`}>
      {formatName(person.name)}
      <span className="text-[9px] font-bold opacity-70">{person.status_label}</span>
    </span>
  );
}

function BackupDuty({ items }) {
  if (!items?.length) return null;
  return (
    <div className="bg-sky-50 rounded-[14px] p-3 mt-2 border border-sky-100 text-left space-y-1.5">
      {items.map((row) => (
        <p key={row.day_off_id} className="text-[11.5px] font-bold text-sky-800">
          Anda backup {formatName(row.employee_name || 'karyawan')}
          {row.outlet_name ? ` · ${formatName(row.outlet_name)}` : ''}
          {row.role_name ? ` · sebagai ${row.role_name}` : ''}
        </p>
      ))}
    </div>
  );
}

function OutletBoard({ board }) {
  const own = board?.own;
  const others = (board?.others || []).filter((g) => g.people?.length);
  if (!own?.people?.length && !others.length) return null;
  return (
    <div className="text-left space-y-2.5">
      {own?.people?.length > 0 && (
        <div>
          <div className="text-[12px] font-black text-slate-800 mb-1.5">{formatName(own.outlet_name) || 'Outlet Anda'}</div>
          <div className="flex flex-wrap gap-1.5">
            {own.people.map((p) => (
              <PersonChip key={p.employee_id} person={p} className="bg-amber-100 text-amber-900 border-amber-200" />
            ))}
          </div>
        </div>
      )}
      {others.length > 0 && (
        <div>
          <div className="text-[10px] font-extrabold uppercase tracking-wider text-slate-400 mb-1.5">Outlet lain</div>
          <div className="space-y-2">
            {others.map((g, i) => (
              <div key={g.outlet_id}>
                <div className="text-[12px] font-black text-slate-800 mb-1">{formatName(g.outlet_name)}</div>
                <div className="flex flex-wrap gap-1.5">
                  {g.people.map((p) => (
                    <PersonChip key={`${g.outlet_id}-${p.employee_id}`} person={p} className={OUTLET_BADGE[i % OUTLET_BADGE.length]} />
                  ))}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

export default function History() {
  const navigate = useNavigate();
  const todayKey = todayWibISO();
  const periodNow = cutoffPeriodFromKey(todayKey);

  const [calMonth, setCalMonth] = useState(periodNow.monthIndex);
  const [calYear, setCalYear] = useState(periodNow.year);
  const [selectedDate, setSelectedDate] = useState(null);

  const [calendarDays, setCalendarDays] = useState({});
  const [stats, setStats] = useState({ hadir: 0, izin: 0, sakit: 0, cuti: 0, libur: 0, pengajuan_libur: 0, tidak_masuk: 0 });
  const [policy, setPolicy] = useState({ max_days_per_month: 4, request_open_day: 20 });
  const [dayOffList, setDayOffList] = useState([]);
  const [blockedMsg, setBlockedMsg] = useState('');
  const [backupList, setBackupList] = useState([]);
  const [outletBoard, setOutletBoard] = useState(null);
  const [isLeader, setIsLeader] = useState(false);
  // Daily Worker: pekerja lepas, tanpa jadwal libur
  const [isDailyWorker, setIsDailyWorker] = useState(false);
  const [leaderQueue, setLeaderQueue] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const [listTab, setListTab] = useState('');
  const [showPickerModal, setShowPickerModal] = useState(false);
  const [showRequestModal, setShowRequestModal] = useState(false);
  const [requestReason, setRequestReason] = useState('');
  const [requestLoading, setRequestLoading] = useState(false);
  const [requestError, setRequestError] = useState('');
  const [cancelTarget, setCancelTarget] = useState(null);
  const [cancelLoading, setCancelLoading] = useState(false);

  const [tempPickerMonth, setTempPickerMonth] = useState(periodNow.monthIndex);
  const [tempPickerYear, setTempPickerYear] = useState(periodNow.year);

  useLockBodyScroll(showPickerModal || showRequestModal);

  useEffect(() => {
    setPageTitle('Riwayat Absensi Karyawan');
    const token = localStorage.getItem('token');
    if (!token) { navigate('/login'); return; }
    const storedUser = localStorage.getItem('user');
    if (storedUser) {
      try {
        const parsed = JSON.parse(storedUser);
        const leader = parsed.is_leader === 1 || parsed.is_leader === true || parsed.isLeader === 1 || parsed.is_leader === '1';
        setIsLeader(!!leader);
        setIsDailyWorker((parsed.assignedRole || parsed.mst_role) === 'Daily Worker');
      } catch { /* ignore */ }
    }
  }, [navigate]);

  const monthParam = calMonth + 1;

  const fetchCalendar = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const { data } = await api.get('/history/calendar', {
        params: { year: calYear, month: monthParam }
      });
      if (!data.success) throw new Error(data.message || 'Gagal memuat data');
      const mapped = {};
      Object.entries(data.data.days || {}).forEach(([key, val]) => {
        mapped[key] = mapDayRecord(val);
      });
      setCalendarDays(mapped);
      setStats(data.data.stats || { hadir: 0, izin: 0, sakit: 0, cuti: 0, libur: 0, pengajuan_libur: 0, tidak_masuk: 0 });
      setPolicy(data.data.policy || { max_days_per_month: 4, request_open_day: '20' });
    } catch (err) {
      setError(err.response?.data?.message || err.message || 'Gagal memuat kalender');
      setCalendarDays({});
    } finally {
      setLoading(false);
    }
  }, [calYear, monthParam]);

  const fetchDayOffs = useCallback(async () => {
    try {
      const { data } = await api.get('/history/day-offs', {
        params: { year: calYear, month: monthParam, status: 'all' }
      });
      if (data.success) setDayOffList(data.data || []);
    } catch {
      setDayOffList([]);
    }
  }, [calYear, monthParam]);

  const fetchBackups = useCallback(async () => {
    try {
      const { data } = await api.get('/history/day-off/backups', {
        params: { year: calYear, month: monthParam }
      });
      if (data.success) setBackupList(data.data || []);
    } catch {
      setBackupList([]);
    }
  }, [calYear, monthParam]);

  useEffect(() => {
    fetchCalendar();
    fetchDayOffs();
    fetchBackups();
  }, [fetchCalendar, fetchDayOffs, fetchBackups]);

  const bounds = cutoffBounds(calYear, calMonth);
  const calCells = [];
  for (let i = 0; i < bounds.startDate.getDay(); i++) calCells.push(null);
  for (let cur = new Date(bounds.startDate); cur <= bounds.endDate; cur.setDate(cur.getDate() + 1)) {
    calCells.push(isoFromDate(cur));
  }
  const selectedKey = selectedDate;
  const selectedRecord = selectedKey ? calendarDays[selectedKey] : null;

  const fetchOutletMates = useCallback(async (dateKey) => {
    if (!dateKey) {
      setOutletBoard(null);
      return;
    }
    try {
      const { data } = await api.get('/history/day-offs/outlet', { params: { date: dateKey } });
      setOutletBoard(data.success ? data.data || null : null);
    } catch {
      setOutletBoard(null);
    }
  }, []);

  const fetchLeaderQueue = useCallback(async () => {
    if (!isLeader) {
      setLeaderQueue([]);
      return;
    }
    try {
      const { data } = await api.get('/history/day-off/approvals');
      setLeaderQueue(data.success ? data.data || [] : []);
    } catch {
      setLeaderQueue([]);
    }
  }, [isLeader]);

  useEffect(() => { fetchLeaderQueue(); }, [fetchLeaderQueue]);

  useEffect(() => {
    if (!selectedKey) {
      setOutletBoard(null);
      return;
    }
    fetchOutletMates(selectedKey);
  }, [selectedKey, fetchOutletMates]);

  useRealtimeRefresh(['history', 'attendance', 'leave'], () => {
    fetchCalendar();
    fetchDayOffs();
    fetchBackups();
    fetchLeaderQueue();
    if (selectedKey) fetchOutletMates(selectedKey);
  });

  const softRefresh = useCallback(async () => {
    await Promise.all([
      fetchCalendar(),
      fetchDayOffs(),
      fetchBackups(),
      fetchLeaderQueue(),
      selectedKey ? fetchOutletMates(selectedKey) : Promise.resolve()
    ]);
  }, [fetchCalendar, fetchDayOffs, fetchBackups, fetchLeaderQueue, fetchOutletMates, selectedKey]);
  const { refreshing, showUpdated, setShowUpdated, handleRefresh } = useSoftRefresh(softRefresh);

  const prevMonth = () => {
    if (calMonth === 0) { setCalMonth(11); setCalYear((y) => y - 1); }
    else setCalMonth((m) => m - 1);
    setSelectedDate(null);
  };

  const nextMonth = () => {
    if (calMonth === 11) { setCalMonth(0); setCalYear((y) => y + 1); }
    else setCalMonth((m) => m + 1);
    setSelectedDate(null);
  };

  const openPickerModal = () => {
    setTempPickerMonth(calMonth);
    setTempPickerYear(calYear);
    setShowPickerModal(true);
  };

  const applyMonthYearPicker = () => {
    setCalMonth(tempPickerMonth);
    setCalYear(tempPickerYear);
    setSelectedDate(null);
    setShowPickerModal(false);
  };

  const openRequestModal = () => {
    setRequestReason('');
    setRequestError('');
    setShowRequestModal(true);
  };

  const submitDayOffRequest = async () => {
    if (!selectedKey || !requestReason.trim()) {
      setRequestError('Alasan libur wajib diisi');
      return;
    }
    setRequestLoading(true);
    setRequestError('');
    try {
      const { data } = await api.post('/history/day-off', {
        off_date: selectedKey,
        reason: requestReason.trim()
      });
      if (!data.success) throw new Error(data.message);
      setShowRequestModal(false);
      await fetchCalendar();
      await fetchDayOffs();
    } catch (err) {
      setRequestError(err.response?.data?.message || err.message || 'Gagal mengajukan libur');
    } finally {
      setRequestLoading(false);
    }
  };

  const cancelDayOff = (dayOffId, offDate) => setCancelTarget({ id: dayOffId, offDate });

  const confirmCancelDayOff = async () => {
    if (!cancelTarget) return;
    setCancelLoading(true);
    try {
      await api.delete(`/history/day-off/${cancelTarget.id}`);
      setCancelTarget(null);
      await fetchCalendar();
      await fetchDayOffs();
    } catch (err) {
      setCancelTarget(null);
      setError(err.response?.data?.message || 'Gagal membatalkan pengajuan');
    } finally {
      setCancelLoading(false);
    }
  };

  const monthLogKeys = Object.keys(calendarDays).sort();
  const filteredLogKeys = monthLogKeys;
  const backupOnSelected = selectedKey
    ? backupList.filter((row) => String(row.off_date).slice(0, 10) === selectedKey)
    : [];
  const highlightedDates = new Set(
    (listTab === 'libur' ? dayOffList : listTab === 'backup' ? backupList : [])
      .map((row) => String(row.off_date).slice(0, 10))
  );

  const openDays = parseOpenDays(policy.request_open_day).length ? String(policy.request_open_day) : '20';
  const openDayLabel = formatOpenDays(openDays);
  const requestWindow = requestPeriodOnDay(todayKey, openDays);
  const canRequestDayOff = Boolean(
    !isDailyWorker &&
    requestWindow &&
    selectedKey &&
    selectedKey >= requestWindow.start &&
    selectedKey <= requestWindow.end &&
    !BLOCKED_DAY_OFF_DATES[selectedKey] &&
    !selectedRecord &&
    !loading
  );

  const decideLeader = async (dayOffId, decision) => {
    try {
      await api.patch(`/history/day-off/${dayOffId}/leader-${decision}`);
      await fetchLeaderQueue();
      if (selectedKey) await fetchOutletMates(selectedKey);
    } catch (err) {
      setError(err.response?.data?.message || 'Gagal menyimpan keputusan leader');
    }
  };

  const tidakMasukTotal = (stats.izin || 0) + (stats.sakit || 0) + (stats.cuti || 0) + (stats.tidak_masuk || 0);

  return (
    <div className="min-h-screen bg-slate-100 flex justify-center items-start antialiased font-sans">
      <div className="w-full max-w-[430px] min-h-screen bg-slate-50 shadow-2xl flex flex-col relative pb-safe-nav">

        <div className="bg-gradient-to-br from-[#210415] via-[#450d2e] to-[#5f1340] pt-safe-header pb-12 px-5 relative overflow-hidden flex-shrink-0 text-white rounded-b-[32px] shadow-xl shadow-[#5f1340]/25">
          <div className="absolute inset-0 opacity-[0.07] pointer-events-none z-0 overflow-hidden select-none">
            <div className="absolute -top-2 left-2 transform -rotate-12"><Calendar className="w-20 h-20 text-white" /></div>
            <div className="absolute top-3 right-10 transform rotate-12"><Clock className="w-16 h-16 text-white" /></div>
            <div className="absolute bottom-2 left-1/3 transform -rotate-6"><HistoryIcon className="w-14 h-14 text-white" /></div>
            <div className="absolute top-1/2 right-2 transform -rotate-12"><Sparkles className="w-12 h-12 text-white" /></div>
          </div>
          <div className="absolute top-0 right-0 w-[220px] h-[220px] bg-gradient-to-br from-pink-500/20 to-transparent rounded-full blur-2xl pointer-events-none z-0" />

          <div className="relative z-10 flex items-start gap-3 mb-5 pt-1">
            <div className="w-10 shrink-0" aria-hidden="true" />
            <div className="flex-1 min-w-0 text-center">
              <h1 className="text-[17.5px] font-black text-white tracking-tight drop-shadow-[0_2px_8px_rgba(0,0,0,0.3)]">
                Riwayat Absensi Karyawan
              </h1>
              <span className="text-[11px] text-pink-200/80 font-medium block mt-0.5">
                Rekapitulasi Kehadiran &amp; Jadwal Libur
              </span>
            </div>
            <button
              type="button"
              onClick={handleRefresh}
              disabled={refreshing}
              className="w-10 h-10 shrink-0 rounded-2xl bg-white/10 hover:bg-white/20 border border-white/20 text-white flex items-center justify-center active:scale-95 transition-all disabled:opacity-60"
              aria-label="Muat ulang"
            >
              <RefreshCw className={`w-5 h-5 text-white pointer-events-none ${refreshing ? 'animate-spin' : ''}`} />
            </button>
          </div>

          <div className="relative z-10 grid grid-cols-4 gap-2">
            {[
              { key: 'hadir', label: 'Hadir', dot: 'bg-emerald-400', val: stats.hadir, sub: 'text-emerald-300', subBg: 'bg-emerald-500/20 border-emerald-400/20' },
              { key: 'tidak_masuk', label: 'Tidak Masuk', dot: 'bg-red-400', val: tidakMasukTotal, sub: 'text-red-300', subBg: 'bg-red-500/20 border-red-400/20' },
              { key: 'libur', label: 'Libur', dot: 'bg-purple-400', val: stats.libur, sub: 'text-purple-300', subBg: 'bg-purple-500/20 border-purple-400/20' },
              { key: 'pending', label: 'Pending', dot: 'bg-purple-300', val: stats.pengajuan_libur, sub: 'text-purple-200', subBg: 'bg-purple-400/20 border-purple-300/20' }
            ].map((s) => (
              <div key={s.key} className="bg-white/12 backdrop-blur-md border border-white/15 rounded-[16px] p-2 text-center flex flex-col items-center justify-center shadow-sm">
                <div className="flex items-center gap-1 mb-0.5">
                  <span className={`w-1.5 h-1.5 rounded-full ${s.dot}`} />
                  <span className="text-[9px] text-pink-100/90 font-extrabold uppercase tracking-wider">{s.label}</span>
                </div>
                <span className="text-[18px] font-black text-white font-mono leading-none">{s.val}</span>
                <span className={`text-[8.5px] font-bold mt-1 px-1.5 py-0.5 rounded-full border ${s.sub} ${s.subBg}`}>Hari</span>
              </div>
            ))}
          </div>
        </div>

        <div className="w-full relative">
          <AlertModal message={error} onClose={() => setError('')} />
          <AlertModal title="Tidak Bisa Libur" variant="warning" message={blockedMsg} onClose={() => setBlockedMsg('')} />
          {createPortal(
            <ConfirmModal
              isOpen={!!cancelTarget}
              onClose={() => !cancelLoading && setCancelTarget(null)}
              onConfirm={confirmCancelDayOff}
              title="Batalkan Pengajuan Libur?"
              message={`Pengajuan libur tanggal ${cancelTarget?.offDate ? new Date(`${String(cancelTarget.offDate).slice(0, 10)}T12:00:00`).toLocaleDateString('id-ID', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }) : 'ini'} akan dibatalkan.`}
              confirmText="Ya, Batalkan"
              cancelText="Tidak"
              variant="danger"
              isLoading={cancelLoading}
              closeOnOverlayClick={!cancelLoading}
            />,
            document.body
          )}

          <div className="mx-4 -mt-6 relative z-20 bg-white rounded-[24px] shadow-[0_8px_32px_rgba(0,0,0,0.06)] border border-slate-100 overflow-hidden">
            <div className="flex items-center justify-between px-4 pt-3.5 pb-2.5 border-b border-slate-100">
              <button onClick={prevMonth} className="w-8.5 h-8.5 rounded-xl bg-slate-100 text-slate-600 hover:bg-[#5f1340]/10 hover:text-[#5f1340] active:scale-95 transition-all flex items-center justify-center flex-shrink-0">
                <ChevronLeft className="w-4.5 h-4.5" />
              </button>
              <button onClick={openPickerModal} className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-slate-50 border border-slate-200/80 hover:bg-[#5f1340]/5 hover:border-[#5f1340]/30 transition-all active:scale-95 group">
                <CalendarDays className="w-4 h-4 text-[#5f1340]" />
                <span className="flex flex-col items-start leading-tight">
                  <span className="text-[14px] font-black text-slate-800 tracking-tight group-hover:text-[#5f1340] transition-colors">
                    {MONTHS_ID[calMonth]} {calYear}
                  </span>
                  <span className="text-[9px] font-bold text-slate-400">
                    {bounds.startDate.getDate()} {MONTHS_SHORT[bounds.startDate.getMonth()]} – {bounds.endDate.getDate()} {MONTHS_SHORT[bounds.endDate.getMonth()]}
                  </span>
                </span>
                <ChevronDown className="w-3.5 h-3.5 text-slate-400 group-hover:text-[#5f1340] transition-colors" />
              </button>
              <button onClick={nextMonth} className="w-8.5 h-8.5 rounded-xl bg-slate-100 text-slate-600 hover:bg-[#5f1340]/10 hover:text-[#5f1340] active:scale-95 transition-all flex items-center justify-center flex-shrink-0">
                <ChevronRight className="w-4.5 h-4.5" />
              </button>
            </div>

            <div className="px-4 py-2 border-b border-slate-100 flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 min-w-0">
                <button
                  onClick={() => setListTab((v) => (v === 'libur' ? '' : 'libur'))}
                  className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl text-[10.5px] font-black transition-all ${
                    listTab === 'libur'
                      ? 'bg-purple-600 text-white shadow-md shadow-purple-500/25'
                      : 'bg-purple-50 text-purple-700 border border-purple-200 hover:bg-purple-100'
                  }`}
                >
                  <Palmtree className="w-3.5 h-3.5" />
                  Jadwal Libur Anda
                </button>
                <button
                  onClick={() => setListTab((v) => (v === 'backup' ? '' : 'backup'))}
                  className={`px-2.5 py-1.5 rounded-xl text-[10.5px] font-black transition-all ${
                    listTab === 'backup'
                      ? 'bg-sky-600 text-white shadow-md shadow-sky-500/25'
                      : 'bg-sky-50 text-sky-800 border border-sky-200 hover:bg-sky-100'
                  }`}
                >
                  Jadwal Backup
                </button>
              </div>
            </div>

            <div className="px-4 py-2 flex flex-wrap gap-3 text-[9.5px] font-bold text-slate-500 border-b border-slate-50">
              <span className="flex items-center gap-1"><span className="w-2 h-2 rounded-full bg-emerald-500" /> Masuk</span>
              <span className="flex items-center gap-1"><span className="w-2 h-2 rounded-full bg-red-500" /> Tidak Masuk</span>
              <span className="flex items-center gap-1"><span className="w-2 h-2 rounded-full bg-purple-500" /> Libur</span>
            </div>

            {loading ? (
              <div className="py-12 flex flex-col items-center gap-2 text-slate-400">
                <Loader2 className="w-6 h-6 animate-spin text-[#5f1340]" />
                <span className="text-[12px] font-bold">Memuat data...</span>
              </div>
            ) : (
              <>
                <div className="grid grid-cols-7 px-3 pt-3 pb-1">
                  {DAYS.map((d) => (
                    <div key={d} className="text-center text-[10px] font-black py-1 text-slate-400 uppercase tracking-wider">
                      {d}
                    </div>
                  ))}
                </div>

                <div className="grid grid-cols-7 gap-y-1.5 px-3 pb-4">
                  {calCells.map((key, i) => {
                    if (!key) return <div key={`empty-${i}`} />;
                    const rec = calendarDays[key];
                    const isSelected = selectedDate === key;
                    const today = key === todayKey;
                    const marked = highlightedDates.has(key);
                    const dotColor = marked ? '' : (rec?.dot || '');
                    const blocked = !!BLOCKED_DAY_OFF_DATES[key];

                    return (
                      <button
                        key={key}
                        onClick={() => {
                          if (blocked && !rec && !marked) { setBlockedMsg(BLOCKED_DAY_OFF_DATES[key]); return; }
                          setSelectedDate(isSelected ? null : key);
                        }}
                        title={blocked ? 'Tidak bisa libur di tanggal ini' : undefined}
                        className={`relative flex flex-col items-center justify-center rounded-[14px] py-2 gap-0.5 transition-all duration-150 active:scale-90 ${
                          blocked && !isSelected && !marked
                            ? 'bg-rose-50 text-rose-300'
                            : marked
                            ? isSelected ? 'scale-[1.08]' : ''
                            : isSelected
                              ? 'bg-[#5f1340] text-white scale-[1.08] shadow-md shadow-[#5f1340]/25'
                              : today
                                ? 'bg-[#5f1340]/10 text-[#5f1340] border border-[#5f1340]/30 font-black'
                                : 'hover:bg-slate-50 text-slate-700'
                        }`}
                      >
                        <span className={`text-[12.5px] font-extrabold leading-none inline-flex items-center justify-center ${
                          marked
                            ? 'h-7 min-w-7 rounded-full bg-purple-600 text-white shadow-sm'
                            : isSelected
                              ? 'text-white'
                              : today
                                ? 'text-[#5f1340]'
                                : 'text-slate-800'
                        }`}>
                          <span className={blocked && !isSelected && !marked ? 'text-rose-300 line-through' : ''}>{Number(key.slice(8, 10))}</span>
                        </span>
                        {blocked && <Lock className={`absolute top-1 right-1.5 w-2.5 h-2.5 ${isSelected ? 'text-white/80' : 'text-rose-400'}`} />}
                        {dotColor && <span className={`w-1.5 h-1.5 rounded-full ${isSelected ? 'bg-white' : dotColor}`} />}
                        {!dotColor && <span className="w-1.5 h-1.5 rounded-full bg-transparent" />}
                      </button>
                    );
                  })}
                </div>
              </>
            )}
          </div>

          {isLeader && leaderQueue.length > 0 && (
            <div className="mx-4 mt-3 bg-white rounded-[22px] border border-slate-100 shadow-sm p-4">
              <span className="text-[11px] text-slate-400 font-extrabold uppercase tracking-wider block mb-2">Persetujuan libur cabang</span>
              <div className="flex flex-col gap-2">
                {leaderQueue.map((row) => (
                  <div key={row.day_off_id} className="rounded-2xl border border-slate-100 bg-slate-50 px-3 py-2.5">
                    <div className="text-[13px] font-black text-slate-800">{formatName(row.employee_name)}</div>
                    <div className="text-[11px] text-slate-500 font-bold">{formatKey(String(row.off_date).slice(0, 10))} · {row.reason}</div>
                    <div className="mt-2 flex gap-2">
                      <button type="button" onClick={() => decideLeader(row.day_off_id, 'approve')} className="flex-1 py-2 rounded-xl bg-emerald-600 text-white text-[11px] font-black">Setujui</button>
                      <button type="button" onClick={() => decideLeader(row.day_off_id, 'reject')} className="flex-1 py-2 rounded-xl bg-white border border-rose-200 text-rose-600 text-[11px] font-black">Tolak</button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {selectedDate && !loading && (
            <div className="mx-4 mt-3 relative z-10 animate-fade-in">
              {selectedRecord ? (
                <div className="bg-white rounded-[22px] border border-slate-100 shadow-[0_6px_20px_rgba(0,0,0,0.04)] p-4">
                  <div className="flex items-start justify-between mb-3">
                    <div>
                      <span className="text-[10px] text-slate-400 font-extrabold uppercase tracking-wider block">Detail Absensi</span>
                      <span className="text-[14px] font-black text-slate-800">{formatKey(selectedKey)}</span>
                    </div>
                    <span className={`px-3 py-1 rounded-full text-[11px] font-black border ${selectedRecord.color}`}>
                      {selectedRecord.label}
                    </span>
                  </div>

                  {selectedRecord.kind === 'hadir' && (
                    <div className="grid grid-cols-2 gap-2 mt-2">
                      {[
                        { label: 'Absen Masuk', value: selectedRecord.in },
                        { label: 'Absen Keluar', value: selectedRecord.out }
                      ].map((item) => (
                        <div key={item.label} className="bg-slate-50 rounded-[14px] p-2.5 text-center border border-slate-100">
                          <span className="text-[9.5px] text-slate-400 uppercase font-extrabold tracking-wider block">{item.label}</span>
                          <span className="text-[13px] font-black text-slate-800 font-mono">{item.value}</span>
                        </div>
                      ))}
                    </div>
                  )}

                  {selectedRecord.kind === 'libur' && (
                    <div className="bg-purple-50/70 rounded-[14px] p-3 text-center mt-1 border border-purple-100">
                      <span className="text-[12px] text-purple-800 font-bold block">Jadwal libur disetujui</span>
                      {selectedRecord.reason && (
                        <span className="text-[10.5px] text-purple-600 font-medium block mt-1">{selectedRecord.reason}</span>
                      )}
                      {selectedRecord.backup_name && (
                        <span className="text-[11px] text-sky-800 font-bold block mt-1">Backup: {formatName(selectedRecord.backup_name)}</span>
                      )}
                    </div>
                  )}

                  {selectedRecord.kind === 'libur_pengajuan' && (
                    <div className="bg-purple-50/70 rounded-[14px] p-3 mt-1 border border-purple-100">
                      <span className="text-[12px] text-purple-800 font-bold block">{selectedRecord.label}</span>
                      {selectedRecord.reason && (
                        <span className="text-[10.5px] text-purple-600 font-medium block mt-1">{selectedRecord.reason}</span>
                      )}
                      {(selectedRecord.can_cancel ?? selectedRecord.day_off_status === 'pengajuan') && selectedRecord.day_off_id && (
                        <button
                          onClick={() => cancelDayOff(selectedRecord.day_off_id, selectedKey)}
                          className="mt-3 w-full py-2 rounded-xl bg-white border border-red-200 text-red-600 text-[11px] font-black flex items-center justify-center gap-1.5"
                        >
                          <Trash2 className="w-3.5 h-3.5" /> Batalkan Pengajuan
                        </button>
                      )}
                    </div>
                  )}
                  <BackupDuty items={backupOnSelected} />
                  <div className="mt-3">
                    <OutletBoard board={outletBoard} />
                  </div>

                  {(selectedRecord.kind === 'leave' || selectedRecord.kind === 'tidak_masuk') && (
                    <div className="bg-red-50 rounded-[16px] p-3 text-center mt-1 border border-red-100">
                      <span className="text-[13px] font-bold text-red-700">
                        {selectedRecord.kind === 'tidak_masuk'
                          ? 'Tidak masuk kerja — tidak ada absensi'
                          : `Tidak masuk kerja (${selectedRecord.label})`}
                      </span>
                      {selectedRecord.reason && (
                        <span className="text-[11.5px] font-medium text-red-600 leading-relaxed block mt-2 text-left">
                          <strong className="font-extrabold">Catatan: </strong>{selectedRecord.reason}
                        </span>
                      )}
                    </div>
                  )}
                </div>
              ) : (
                <div className="bg-white rounded-[22px] border border-slate-100 shadow-[0_6px_20px_rgba(0,0,0,0.03)] p-4">
                  <BackupDuty items={backupOnSelected} />
                  <span className="text-[12px] text-slate-500 font-bold block text-center mb-3">
                    Belum ada data absensi untuk tanggal ini.
                  </span>
                  {isDailyWorker ? null : canRequestDayOff ? (
                    <button
                      onClick={openRequestModal}
                      className="w-full mb-3 py-3 rounded-2xl bg-purple-600 text-white text-[12.5px] font-black shadow-md shadow-purple-500/25 flex items-center justify-center gap-2"
                    >
                      <Palmtree className="w-4 h-4" /> Permintaan Libur
                    </button>
                  ) : BLOCKED_DAY_OFF_DATES[selectedKey] ? (
                    <p className="text-[11px] text-rose-600 font-bold text-center mb-3 flex items-center justify-center gap-1.5">
                      <Lock className="w-3 h-3" /> Tanggal ini dikunci, tidak bisa diajukan libur.
                    </p>
                  ) : (
                    <p className="text-[11px] text-slate-400 font-bold text-center mb-3">
                      {requestWindow
                        ? `Pengajuan hari ini hanya untuk ${formatKey(requestWindow.start)} – ${formatKey(requestWindow.end)}.`
                        : `Pengajuan libur hanya dibuka tanggal ${openDayLabel}.`}
                    </p>
                  )}
                  <OutletBoard board={outletBoard} />
                </div>
              )}
            </div>
          )}

          <div className="mx-4 mt-5 mb-4">
            <div className="flex justify-between items-center mb-3 px-1">
              <span className="text-[11px] text-slate-400 font-extrabold uppercase tracking-wider block">
                {listTab === 'libur' ? 'Jadwal Libur Periode Ini' : listTab === 'backup' ? 'Jadwal Backup Periode Ini' : 'Riwayat Absensi Periode Ini'}
              </span>
              <span className="text-[10px] text-[#5f1340] font-black uppercase tracking-wider bg-[#5f1340]/10 px-2.5 py-0.5 rounded-full">
                {(listTab === 'libur' ? dayOffList.length : listTab === 'backup' ? backupList.length : filteredLogKeys.length)} Hari
              </span>
            </div>

            {listTab === 'libur' && dayOffList.length === 0 && !loading && (
              <div className="bg-white rounded-[20px] border border-dashed border-purple-200 p-6 text-center text-[12px] text-purple-600 font-bold">
                Belum ada jadwal libur di periode ini. Tap tanggal di kalender untuk permintaan libur.
              </div>
            )}
            {listTab === 'backup' && backupList.length === 0 && !loading && (
              <div className="bg-white rounded-[20px] border border-dashed border-sky-200 p-6 text-center text-[12px] text-sky-700 font-bold">
                Belum ada jadwal backup di periode ini.
              </div>
            )}

            <div className="flex flex-col gap-2.5">
              {(listTab === 'libur' ? dayOffList.map((row) => {
                const d = new Date(`${String(row.off_date).slice(0, 10)}T12:00:00`);
                const dayNum = d.getDate();
                const dayName = DAYS[d.getDay()];
                const statusLabel = row.status_label || {
                  disetujui: 'Jadwal Libur',
                  disetujui_leader: 'Disetujui leader',
                  ditolak_leader: 'Ditolak leader',
                  pengajuan: 'Menunggu leader'
                }[row.status] || 'Pengajuan Libur';
                const rec = mapDayRecord({
                  kind: row.status === 'disetujui' ? 'libur' : 'libur_pengajuan',
                  label: statusLabel,
                  reason: row.reason
                });
                return (
                  <div key={row.day_off_id} className="bg-white rounded-[20px] border border-slate-100 p-3.5 flex items-center gap-3.5 shadow-[0_4px_16px_rgba(0,0,0,0.03)]">
                    <div className={`w-10.5 h-10.5 rounded-2xl flex flex-col items-center justify-center flex-shrink-0 border ${rec.listBg}`}>
                      <span className="text-[14.5px] font-black leading-none">{dayNum}</span>
                      <span className="text-[8.5px] font-extrabold uppercase mt-0.5 opacity-80">{dayName}</span>
                    </div>
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span className={`w-2 h-2 rounded-full ${rec.dot}`} />
                        <span className={`text-[13px] font-black ${rec.listColor}`}>{rec.label}</span>
                      </div>
                      <span className="text-[11px] text-slate-400 font-bold block mt-0.5 truncate">{row.reason}</span>
                      {row.status === 'disetujui' && row.backup_name && (
                        <span className="text-[11px] text-sky-700 font-bold block mt-0.5 truncate">Backup: {formatName(row.backup_name)}</span>
                      )}
                    </div>
                    {(row.can_cancel ?? row.status === 'pengajuan') && (
                      <button onClick={() => cancelDayOff(row.day_off_id, row.off_date)} className="p-2 rounded-xl text-red-500 hover:bg-red-50">
                        <Trash2 className="w-4 h-4" />
                      </button>
                    )}
                  </div>
                );
              }) : listTab === 'backup' ? backupList.map((row) => {
                const d = new Date(`${String(row.off_date).slice(0, 10)}T12:00:00`);
                const dayNum = d.getDate();
                const dayName = DAYS[d.getDay()];
                return (
                  <div key={row.day_off_id} className="bg-white rounded-[20px] border border-slate-100 p-3.5 flex items-center gap-3.5 shadow-[0_4px_16px_rgba(0,0,0,0.03)]">
                    <div className="w-10.5 h-10.5 rounded-2xl flex flex-col items-center justify-center flex-shrink-0 border bg-sky-50 text-sky-700 border-sky-100">
                      <span className="text-[14.5px] font-black leading-none">{dayNum}</span>
                      <span className="text-[8.5px] font-extrabold uppercase mt-0.5 opacity-80">{dayName}</span>
                    </div>
                    <div className="flex-1 min-w-0">
                      <span className="text-[13px] font-black text-sky-800 block truncate">Backup {formatName(row.employee_name || 'karyawan')}</span>
                      <span className="text-[11px] text-slate-500 font-bold block mt-0.5 truncate">
                        {formatName(row.outlet_name || 'Tanpa outlet')}
                        {row.role_name ? ` · sebagai ${row.role_name}` : ''}
                      </span>
                    </div>
                  </div>
                );
              }) : filteredLogKeys.slice().reverse().map((key) => {
                const rec = calendarDays[key];
                const [yy, mm, d] = key.split('-').map(Number);
                const dateObj = new Date(yy, mm - 1, d);
                const dayName = DAYS[dateObj.getDay()];
                return (
                  <div key={key} className="bg-white rounded-[20px] border border-slate-100 p-3.5 flex items-center gap-3.5 shadow-[0_4px_16px_rgba(0,0,0,0.03)] hover:shadow-md transition-all">
                    <div className={`w-10.5 h-10.5 rounded-2xl flex flex-col items-center justify-center flex-shrink-0 border ${rec.listBg}`}>
                      <span className="text-[14.5px] font-black leading-none">{d}</span>
                      <span className="text-[8.5px] font-extrabold uppercase mt-0.5 opacity-80">{dayName}</span>
                    </div>
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span className={`w-2 h-2 rounded-full ${rec.dot}`} />
                        <span className={`text-[13px] font-black ${rec.listColor}`}>{rec.label}</span>
                      </div>
                      {rec.kind === 'hadir' ? (
                        <span className="text-[11px] text-slate-400 font-bold block mt-0.5 leading-relaxed">
                          <span className="block">Absen Masuk <span className="font-mono text-slate-600">{rec.in}</span></span>
                          <span className="block">Absen Keluar <span className="font-mono text-slate-600">{rec.out}</span></span>
                        </span>
                      ) : (
                        <span className="text-[11px] text-slate-400 font-bold block mt-0.5">{rec.reason || '—'}</span>
                      )}
                    </div>
                  </div>
                );
              }))}
            </div>
          </div>
        </div>

        {showPickerModal && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-safe-modal animate-fade-in">
            <div className="w-full max-w-[360px] bg-white rounded-[28px] shadow-2xl p-5 border border-slate-100 flex flex-col gap-4">
              <div className="flex items-center justify-between border-b border-slate-100 pb-3">
                <div className="flex items-center gap-2">
                  <CalendarDays className="w-5 h-5 text-[#5f1340]" />
                  <h3 className="text-[15px] font-black text-slate-800">Pilih Bulan &amp; Tahun</h3>
                </div>
                <button onClick={() => setShowPickerModal(false)} className="w-8 h-8 rounded-full bg-slate-100 text-slate-500 hover:bg-slate-200 flex items-center justify-center">
                  <X className="w-4 h-4" />
                </button>
              </div>
              <div>
                <span className="text-[11px] text-slate-400 font-extrabold uppercase tracking-wider block mb-2">Tahun</span>
                <div className="grid grid-cols-4 gap-2">
                  {AVAILABLE_YEARS.map((y) => (
                    <button key={y} onClick={() => setTempPickerYear(y)} className={`py-2 rounded-xl text-[12.5px] font-black transition-all ${tempPickerYear === y ? 'bg-[#5f1340] text-white shadow-md shadow-[#5f1340]/25' : 'bg-slate-50 text-slate-700 hover:bg-slate-100 border border-slate-200/80'}`}>
                      {y}
                    </button>
                  ))}
                </div>
              </div>
              <div>
                <span className="text-[11px] text-slate-400 font-extrabold uppercase tracking-wider block mb-2">Bulan</span>
                <div className="grid grid-cols-3 gap-2">
                  {MONTHS_ID.map((m, idx) => (
                    <button key={m} onClick={() => setTempPickerMonth(idx)} className={`py-2.5 px-2 rounded-xl text-[12px] font-black transition-all text-center ${tempPickerMonth === idx ? 'bg-[#5f1340] text-white shadow-md shadow-[#5f1340]/25' : 'bg-slate-50 text-slate-700 hover:bg-slate-100 border border-slate-200/80'}`}>
                      {m}
                    </button>
                  ))}
                </div>
              </div>
              <div className="flex items-center gap-2 pt-2 border-t border-slate-100">
                <button onClick={() => setShowPickerModal(false)} className="flex-1 py-3 rounded-2xl bg-slate-100 text-slate-600 text-[12.5px] font-extrabold hover:bg-slate-200 transition-all">Batal</button>
                <button onClick={applyMonthYearPicker} className="flex-1 py-3 rounded-2xl bg-[#5f1340] text-white text-[12.5px] font-black shadow-md shadow-[#5f1340]/25 hover:bg-[#4d0f34] transition-all">Terapkan Filter</button>
              </div>
            </div>
          </div>
        )}

        {showRequestModal && selectedKey && (
          <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/60 backdrop-blur-sm p-safe-modal animate-fade-in">
            <div className="w-full max-w-[430px] bg-white rounded-t-[28px] sm:rounded-[28px] shadow-2xl p-5 border border-slate-100 flex flex-col gap-4">
              <div className="flex items-center justify-between border-b border-slate-100 pb-3">
                <div>
                  <h3 className="text-[15px] font-black text-slate-800">Permintaan Libur</h3>
                  <span className="text-[11px] text-slate-400 font-bold">{selectedKey}</span>
                </div>
                <button onClick={() => setShowRequestModal(false)} className="w-8 h-8 rounded-full bg-slate-100 text-slate-500 hover:bg-slate-200 flex items-center justify-center">
                  <X className="w-4 h-4" />
                </button>
              </div>
              <textarea
                value={requestReason}
                onChange={(e) => setRequestReason(e.target.value)}
                rows={4}
                placeholder="Contoh : Pulang Kampung"
                className="w-full rounded-2xl border border-slate-200 p-3 text-[13px] font-medium text-slate-700 resize-none focus:outline-none focus:ring-2 focus:ring-purple-400/40"
              />
              <AlertModal message={requestError} onClose={() => setRequestError('')} />
              <button
                onClick={submitDayOffRequest}
                disabled={requestLoading}
                className="w-full py-3.5 rounded-2xl bg-purple-600 text-white text-[13px] font-black shadow-md shadow-purple-500/25 flex items-center justify-center gap-2 disabled:opacity-60"
              >
                {requestLoading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
                Kirim Pengajuan Libur
              </button>
            </div>
          </div>
        )}

        <DataUpdatedModal isOpen={showUpdated} onClose={() => setShowUpdated(false)} />
        <Navbar />
      </div>
    </div>
  );
}
