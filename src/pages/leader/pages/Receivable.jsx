import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Loader2, AlertCircle, MessageCircle, Search, X, ChevronLeft, ChevronRight, Users } from 'lucide-react';
import { leaderApi, cutoffFor, cutoffRange } from '../utils/leaderUtils.js';
import PeriodPicker from '../components/PeriodPicker.jsx';

const rp = (n) => `Rp ${Math.round(Number(n) || 0).toLocaleString('id-ID')}`;
const PAGE_SIZES = [25, 50, 100];
// Lebar kolom tetap, dipakai header dan setiap baris supaya sejajar.
const COLS = 'grid-cols-[minmax(0,1fr)_136px_88px]';

/** 6287897974000 -> 0878 9797 4000 (tampilan saja; tautan WA tetap memakai nomor penuh). */
function fmtPhone(phone) {
  const d = String(phone ?? '').replace(/\D/g, '');
  if (!d) return '—';
  const local = d.startsWith('62') ? `0${d.slice(2)}` : d.startsWith('8') ? `0${d}` : d;
  return local.replace(/^(\d{4})(\d{4})(\d+)$/, '$1 $2 $3');
}

/** Nomor ke tautan WhatsApp (format 62...). Null bila bukan nomor yang valid. */
function waUrl(phone) {
  const digits = String(phone ?? '').replace(/\D/g, '');
  if (digits.length < 8) return null;
  if (digits.startsWith('62')) return `https://wa.me/${digits}`;
  if (digits.startsWith('0')) return `https://wa.me/62${digits.slice(1)}`;
  if (digits.startsWith('8')) return `https://wa.me/62${digits}`;
  return `https://wa.me/${digits}`;
}

const FILTERS = [
  { key: '', label: 'Semua' },
  { key: 'Outstanding', label: 'Belum bayar', param: { status: 'Outstanding' }, sum: 'outstanding' },
  { key: 'DP', label: 'DP', param: { status: 'DP' }, sum: 'dp' },
  { key: 'taken', label: 'Sudah diambil', param: { pickup: 'taken' }, sum: 'taken' },
];

/**
 * Tab Piutang: sama dengan halaman Piutang My Waschen di SuperApp — sisa tagihan nota
 * Outstanding / DP outlet ini (semua periode), digabung per customer, 25/50/100 per halaman.
 */
export default function Receivable({ reloadKey }) {
  const [filter, setFilter] = useState('');
  // Periode nota: satu bulan cutoff seperti tab Sales (default) atau Semua periode
  const now = cutoffFor();
  const [allPeriods, setAllPeriods] = useState(false);
  const [month, setMonth] = useState(now.month);
  const [year, setYear] = useState(now.year);
  const period = useMemo(() => cutoffRange(month, year), [month, year]);
  const [availablePeriods, setAvailablePeriods] = useState([]);

  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState('');
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  // Cari ditunda 350 ms supaya tidak memanggil API di setiap ketikan.
  useEffect(() => {
    const t = setTimeout(() => { setQuery(search.trim()); setPage(1); }, 350);
    return () => clearTimeout(t);
  }, [search]);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const r = await leaderApi.get('/receivable', {
        params: {
          page, pageSize, search: query || undefined, ...(FILTERS.find((f) => f.key === filter)?.param || {}),
          ...(allPeriods ? {} : { startDate: period.startDate, endDate: period.endDate }),
        },
      });
      setData(r.data);
      if (r.data?.meta?.availablePeriods) setAvailablePeriods(r.data.meta.availablePeriods);
    } catch (e) {
      setError(e.response?.data?.message || 'Gagal memuat data piutang.');
      setData(null);
    } finally { setLoading(false); }
  }, [page, pageSize, query, filter, allPeriods, period.startDate, period.endDate]);

  useEffect(() => { load(); }, [load, reloadKey]);

  const rows = data?.rows || [];
  const pg = data?.pagination || { page: 1, pageSize, total: 0, totalPages: 1 };
  const from = pg.total ? (pg.page - 1) * pg.pageSize + 1 : 0;
  const to = Math.min(pg.page * pg.pageSize, pg.total);

  return (
    <>
      <div className="mx-4 mt-3 pb-4 space-y-3">
        <div className="bg-white rounded-[24px] shadow-[0_8px_32px_rgba(0,0,0,0.06)] border border-slate-100 p-4">
          <div className="flex gap-1.5 bg-slate-50 border border-slate-100 p-1 rounded-xl">
            {[[false, 'Per periode'], [true, 'Semua periode']].map(([v, l]) => (
              <button key={l} type="button" onClick={() => { setAllPeriods(v); setPage(1); }}
                className={`flex-1 py-1.5 rounded-lg text-[11.5px] font-extrabold transition ${allPeriods === v ? 'bg-white text-[#5f1340] shadow-sm' : 'text-slate-500'}`}>{l}</button>
            ))}
          </div>
          {!allPeriods && (
            <PeriodPicker month={month} year={year} availablePeriods={availablePeriods} startDate={period.startDate} endDate={period.endDate}
              onChange={(m, y) => { setMonth(m); setYear(y); setPage(1); }} />
          )}
          <p className="text-[10.5px] font-semibold text-slate-400 mt-1.5 px-0.5">
            {allPeriods ? 'Semua nota belum lunas, dari periode mana pun.' : 'Hanya nota yang dibuat di periode ini.'}
          </p>
        </div>

        <div className="bg-white rounded-[22px] border border-rose-100 p-4 shadow-[0_2px_10px_rgba(0,0,0,0.03)]">
          <p className="text-[10px] font-extrabold uppercase tracking-wider text-slate-400">{data?.meta?.outlet || 'Piutang outlet'}</p>
          <p className="text-[24px] font-black text-rose-600 leading-tight mt-1">{rp(data?.summary?.total)}</p>
          <p className="text-[11px] font-semibold text-slate-400">
            {data ? `${data.summary.customers} customer · ${data.summary.notas} nota belum lunas${allPeriods ? ' (semua periode)' : ''}` : '—'}
          </p>
          {data?.summary?.over30?.notas > 0 && (
            <p className="text-[10.5px] font-bold text-amber-700 mt-1">{data.summary.over30.notas} nota lebih dari 30 hari · {rp(data.summary.over30.amount)}</p>
          )}
        </div>

        <div className="grid grid-cols-2 gap-2">
          {FILTERS.map((f) => {
            const sum = f.sum ? data?.summary?.[f.sum] : { notas: data?.summary?.notas, amount: data?.summary?.total };
            const on = filter === f.key;
            return (
              <button key={f.key || 'all'} type="button" onClick={() => { setFilter(f.key); setPage(1); }}
                className={`text-left rounded-2xl border px-3 py-2 transition ${on ? 'border-[#5f1340] bg-[#5f1340]/[0.06]' : 'border-slate-100 bg-white'}`}>
                <p className={`text-[9.5px] font-extrabold uppercase tracking-wider ${on ? 'text-[#5f1340]' : 'text-slate-400'}`}>{f.label}</p>
                <p className="text-[13.5px] font-black text-slate-800 leading-tight mt-0.5">{rp(sum?.amount)}</p>
                <p className="text-[10px] font-semibold text-slate-400">{Number(sum?.notas) || 0} nota</p>
              </button>
            );
          })}
        </div>

        <div className="relative">
          <Search className="w-4 h-4 text-slate-300 absolute left-3 top-1/2 -translate-y-1/2" />
          <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Cari nama, nomor telepon, atau no. nota…"
            className="w-full h-[40px] rounded-xl border border-slate-200 bg-white pl-9 pr-8 text-[12.5px] font-semibold text-slate-700 outline-none focus:border-[#5f1340]" />
          {search && (
            <button type="button" onClick={() => setSearch('')} aria-label="Hapus pencarian" className="absolute right-2 top-1/2 -translate-y-1/2">
              <X className="w-3.5 h-3.5 text-slate-400" />
            </button>
          )}
        </div>

        <div className="bg-white rounded-[22px] border border-slate-100 shadow-[0_2px_10px_rgba(0,0,0,0.03)] overflow-hidden">
          <div className="px-4 pt-3.5 pb-2.5 bg-gradient-to-b from-[#5f1340]/[0.07] to-transparent border-b border-slate-100">
            <div className="flex items-center justify-between gap-2">
              <h4 className="text-[13px] font-black text-slate-800 flex items-center gap-1.5">
                <span className="w-6 h-6 rounded-lg bg-[#5f1340]/10 text-[#5f1340] grid place-items-center"><Users className="w-3.5 h-3.5" /></span>
                Daftar Customer
              </h4>
              <span className="text-[10.5px] font-extrabold text-[#5f1340] bg-[#5f1340]/10 rounded-full px-2 py-0.5">{pg.total} orang</span>
            </div>
            <div className={`grid ${COLS} gap-x-3 mt-3 text-[9.5px] font-extrabold uppercase tracking-wider text-slate-400`}>
              <span>Customer</span>
              <span className="text-center">No Telp</span>
              <span className="text-right">Jumlah</span>
            </div>
          </div>

          {loading && <div className="py-10 flex justify-center"><Loader2 className="w-5 h-5 animate-spin text-slate-400" /></div>}
          {!loading && error && (
            <div className="p-4 flex items-start gap-2 bg-rose-50">
              <AlertCircle className="w-4 h-4 text-rose-500 mt-0.5 shrink-0" />
              <p className="text-[12px] font-bold text-rose-700">{error}</p>
            </div>
          )}
          {!loading && !error && !rows.length && (
            <p className="py-10 text-center text-[12px] font-semibold text-slate-400">{query ? 'Tidak ada customer yang cocok.' : 'Tidak ada piutang.'}</p>
          )}
          {!loading && !error && rows.map((r, i) => {
            const url = waUrl(r.phone);
            return (
              <div key={`${r.customer}-${r.phone}-${i}`} className={`grid ${COLS} items-center gap-x-3 px-4 py-2.5 border-b border-slate-50 last:border-0 ${i % 2 ? 'bg-slate-50/50' : ''}`}>
                <div className="min-w-0">
                  <p className="text-[12.5px] font-extrabold text-slate-800 truncate">{r.customer}</p>
                  <p className="text-[10px] font-semibold text-slate-400">
                    {r.notas} nota · {r.max_age} hari{r.taken > 0 && <span className="text-amber-700"> · {r.taken} sudah diambil</span>}
                  </p>
                </div>
                {url ? (
                  <a href={url} target="_blank" rel="noreferrer" aria-label={`Chat WhatsApp ${r.customer}`}
                    className="w-full inline-flex items-center justify-center gap-1 rounded-full bg-emerald-50 ring-1 ring-emerald-200 px-2 py-1 text-[10.5px] font-bold text-emerald-700 active:scale-95 transition">
                    <MessageCircle className="w-3 h-3 shrink-0" />
                    <span className="tabular-nums whitespace-nowrap">{fmtPhone(r.phone)}</span>
                  </a>
                ) : <span className="text-center text-[10.5px] font-semibold text-slate-300">{fmtPhone(r.phone)}</span>}
                <span className="text-[12px] font-black text-slate-800 tabular-nums text-right whitespace-nowrap">{rp(r.amount)}</span>
              </div>
            );
          })}
        </div>

        <div className="flex items-center justify-between gap-2">
          <label className="flex items-center gap-1.5 text-[11px] font-bold text-slate-400">
            Tampil
            <select value={pageSize} onChange={(e) => { setPageSize(Number(e.target.value)); setPage(1); }}
              className="text-[12px] font-bold text-slate-700 bg-white border border-slate-200 rounded-lg px-2 py-1 outline-none">
              {PAGE_SIZES.map((n) => <option key={n} value={n}>{n}</option>)}
            </select>
          </label>
          <span className="text-[10.5px] font-semibold text-slate-400">{from}–{to} dari {pg.total}</span>
          <div className="flex items-center gap-1">
            <button type="button" onClick={() => setPage((p) => Math.max(1, p - 1))} disabled={pg.page <= 1 || loading} aria-label="Halaman sebelumnya"
              className="w-8 h-8 rounded-lg border border-slate-200 bg-white flex items-center justify-center disabled:opacity-40 active:scale-95">
              <ChevronLeft className="w-4 h-4 text-slate-600" />
            </button>
            <span className="text-[11px] font-extrabold text-slate-600 tabular-nums px-1">{pg.page}/{pg.totalPages}</span>
            <button type="button" onClick={() => setPage((p) => Math.min(pg.totalPages, p + 1))} disabled={pg.page >= pg.totalPages || loading} aria-label="Halaman berikutnya"
              className="w-8 h-8 rounded-lg border border-slate-200 bg-white flex items-center justify-center disabled:opacity-40 active:scale-95">
              <ChevronRight className="w-4 h-4 text-slate-600" />
            </button>
          </div>
        </div>
      </div>
    </>
  );
}