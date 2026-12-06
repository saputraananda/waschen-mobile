import React, { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown, MapPin, Search, X } from 'lucide-react';
import ConfirmModal from './ConfirmModal.jsx';
import useLockBodyScroll from '../hooks/useLockBodyScroll.js';
import { api } from '../utils/produksiShared.js';
import { getWorkOutlet, setWorkOutlet } from '../utils/workOutlet.js';

const readHome = () => {
  try {
    const u = JSON.parse(localStorage.getItem('user') || '{}');
    return { id: Number(u.assignedOutletId) || null, name: u.assignedOutletName || '' };
  } catch {
    return { id: null, name: '' };
  }
};

/**
 * Pilih outlet kerja (karyawan backup) — Produksi & Delivery.
 * Default = outlet master; pindah ke outlet lain wajib konfirmasi. Pilihan berlaku sampai aplikasi ditutup.
 * Props: endpoint ('/progress/outlets' | '/delivery/outlets'), onChange(outlet|null).
 */
export function useWorkOutlet() {
  const [work, setWork] = useState(() => getWorkOutlet());
  useEffect(() => {
    const sync = () => setWork(getWorkOutlet());
    window.addEventListener('wm:work-outlet-changed', sync);
    return () => window.removeEventListener('wm:work-outlet-changed', sync);
  }, []);
  return work;
}

export default function WorkOutletPicker({ endpoint = '/progress/outlets', onChange }) {
  const home = readHome();
  const work = useWorkOutlet();
  const [open, setOpen] = useState(false);
  const [outlets, setOutlets] = useState([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [q, setQ] = useState('');
  const [pending, setPending] = useState(null);
  useLockBodyScroll(open);

  const currentId = work?.id || home.id;
  const currentName = work?.name || home.name || 'Outlet saya';

  useEffect(() => {
    if (!open || outlets.length) return;
    let alive = true;
    setLoading(true);
    setError(null);
    api.get(endpoint)
      .then((res) => { if (alive) setOutlets(res.data?.data?.outlets || []); })
      .catch((e) => { if (alive) setError(e.response?.data?.message || 'Gagal memuat daftar outlet'); })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [open, endpoint, outlets.length]);

  const shown = useMemo(() => {
    const s = q.trim().toLowerCase();
    const list = s
      ? outlets.filter((o) => `${o.name} ${o.code || ''}`.toLowerCase().includes(s))
      : outlets;
    // Outlet master di paling atas
    return [...list].sort((a, b) => (b.id === home.id) - (a.id === home.id));
  }, [outlets, q, home.id]);

  const apply = (outlet) => {
    setWorkOutlet(outlet && outlet.id !== home.id ? outlet : null);
    setOpen(false);
    setQ('');
    onChange?.(outlet && outlet.id !== home.id ? outlet : null);
  };

  const pick = (o) => {
    if (o.id === currentId) { setOpen(false); return; }
    if (o.id === home.id) { apply(null); return; } // kembali ke outlet master tanpa konfirmasi
    setPending(o);
  };

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className={`mt-1 inline-flex max-w-full items-center gap-1 rounded-full px-2.5 py-1 text-[10.5px] font-extrabold ${
          work ? 'bg-amber-300 text-amber-950' : 'bg-white/15 text-white'
        }`}
        aria-label="Pilih outlet"
      >
        <MapPin className="h-3 w-3 flex-shrink-0" />
        <span className="truncate">{work ? `Backup · ${currentName}` : currentName}</span>
        <ChevronDown className="h-3 w-3 flex-shrink-0" />
      </button>

      {open && createPortal(
        <div className="fixed inset-0 z-[90] flex items-end justify-center bg-slate-900/50" onClick={() => setOpen(false)}>
          <div
            className="w-full max-w-[430px] rounded-t-[24px] bg-white pb-[max(16px,env(safe-area-inset-bottom))] max-h-[80vh] flex flex-col"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between px-5 pt-4 pb-2">
              <div>
                <h3 className="text-[14px] font-black text-slate-800">Pilih Outlet</h3>
                <p className="text-[10.5px] font-semibold text-slate-400">Untuk karyawan backup di outlet lain</p>
              </div>
              <button type="button" onClick={() => setOpen(false)} className="grid h-8 w-8 place-items-center rounded-full bg-slate-100 text-slate-500" aria-label="Tutup">
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="px-5 pb-2">
              <div className="flex items-center gap-2 rounded-[12px] border border-slate-200 px-3 py-2">
                <Search className="h-4 w-4 text-slate-400" />
                <input
                  value={q}
                  onChange={(e) => setQ(e.target.value)}
                  placeholder="Cari outlet…"
                  className="min-w-0 flex-1 bg-transparent text-[12.5px] font-semibold text-slate-700 outline-none placeholder:text-slate-300"
                />
              </div>
            </div>
            <div className="flex-1 overflow-y-auto px-3 pb-2">
              {loading && <p className="py-6 text-center text-[12px] font-semibold text-slate-400">Memuat outlet…</p>}
              {error && <p className="py-6 text-center text-[12px] font-semibold text-rose-500">{error}</p>}
              {!loading && !error && shown.length === 0 && (
                <p className="py-6 text-center text-[12px] font-semibold text-slate-400">Outlet tidak ditemukan</p>
              )}
              {shown.map((o) => {
                const active = o.id === currentId;
                const isHome = o.id === home.id;
                return (
                  <button
                    key={o.id}
                    type="button"
                    onClick={() => pick(o)}
                    className={`flex w-full items-center gap-3 rounded-[14px] px-3 py-3.5 text-left ${active ? 'bg-[#5f1340]/8' : 'active:bg-slate-50'}`}
                  >
                    <MapPin className={`h-4 w-4 flex-shrink-0 ${active ? 'text-[#5f1340]' : 'text-slate-300'}`} />
                    <p className={`min-w-0 flex-1 text-[14px] font-extrabold leading-snug ${active ? 'text-[#5f1340]' : 'text-slate-700'}`}>
                      {o.name}
                    </p>
                    {isHome && (
                      <span className="flex-shrink-0 rounded-full bg-[#5f1340]/10 px-2 py-0.5 text-[9.5px] font-black text-[#5f1340]">Outlet saya</span>
                    )}
                    {active && <Check className="h-4 w-4 flex-shrink-0 text-[#5f1340]" />}
                  </button>
                );
              })}
            </div>
          </div>
        </div>,
        document.body
      )}

      {pending && createPortal(<ConfirmModal
        isOpen={!!pending}
        onClose={() => setPending(null)}
        onConfirm={() => { const o = pending; setPending(null); apply(o); }}
        title="Pindah ke Outlet Lain?"
        message={pending
          ? `Outlet Anda ${home.name || 'saat ini'}. Yakin ingin membuka nota outlet ${pending.name}? Pastikan Anda sedang bertugas (backup) di outlet tersebut. QC yang Anda kerjakan tetap tercatat atas nama Anda.`
          : ''}
        confirmText="Ya, Pindah"
        cancelText="Batal"
        variant="warning"
      />, document.body)}
    </>
  );
}

/** Pita peringatan saat sedang memakai outlet backup. */
export function WorkOutletBanner({ onReset }) {
  const work = useWorkOutlet();
  if (!work) return null;
  return (
    <div className="mx-4 mt-3 flex items-center gap-2 rounded-[14px] border border-amber-200 bg-amber-50 px-3 py-2">
      <MapPin className="h-4 w-4 flex-shrink-0 text-amber-600" />
      <p className="min-w-0 flex-1 text-[11px] font-bold leading-snug text-amber-900">
        Mode backup: menampilkan nota outlet <span className="font-black">{work.name}</span>
      </p>
      <button
        type="button"
        onClick={() => { setWorkOutlet(null); onReset?.(); }}
        className="flex-shrink-0 rounded-full bg-amber-200 px-2.5 py-1 text-[10px] font-black text-amber-900"
      >
        Outlet saya
      </button>
    </div>
  );
}
