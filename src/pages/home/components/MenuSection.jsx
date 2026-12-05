import React from 'react';
import { Calendar, Sun, CreditCard, RefreshCw, Timer, Lock, Receipt, Package, Users, TrendingUp, GraduationCap, ClipboardCheck } from 'lucide-react';
import getDisplayRole from '../../../utils/getDisplayRole.js';
import { canOpenDelivery } from '../../../utils/deliveryAccess.js';

function MotorbikeIcon({ className = 'w-5 h-5' }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
    >
      <circle cx="5.5" cy="17.5" r="2.5" />
      <circle cx="18.5" cy="17.5" r="2.5" />
      <path d="M8 17.5h5.5l1.2-3.2H18" />
      <path d="M12 8.5h3.2L18 14.3" />
      <path d="M8.2 14.3 10 10h2.8" />
      <path d="M5.5 15.2 8 10.5l1.2-2H12" />
    </svg>
  );
}

export default function MenuSection({
  onMenuClick,
  menusLocked = false,
  progressLocked = false,
  progressLockMessage = null,
  currentUser = null
}) {
  const role = getDisplayRole(currentUser);
  const isDailyWorker = role === 'Daily Worker';
  // Delivery: Tim Delivery & Daily Worker langsung; Frontliner/Cuci/Setrika/Packing boleh buka dengan konfirmasi
  const isDeliveryStaff = canOpenDelivery(role) || isDailyWorker;
  const isLeader = [1, '1', true].includes(currentUser?.is_leader) || [1, '1', true].includes(currentUser?.isLeader);
  const lockBadge = menusLocked ? (
    <span className="absolute top-2.5 right-2.5 z-10 inline-flex items-center gap-1 rounded-full bg-rose-50 border border-rose-200 px-1.5 py-0.5 text-[9px] font-black text-rose-700">
      <Lock className="w-2.5 h-2.5" /> Lock
    </span>
  ) : null;
  const progressLockBadge = !menusLocked && progressLocked ? (
    <span className="absolute top-2.5 right-2.5 z-10 inline-flex items-center gap-1 rounded-full bg-amber-50 border border-amber-200 px-1.5 py-0.5 text-[9px] font-black text-amber-800">
      <Lock className="w-2.5 h-2.5" /> Kebersihan
    </span>
  ) : null;

  return (
    <div className="mx-4 mt-6 relative z-20">
      <div className="flex justify-between items-center mb-3.5 px-1">
        <h3 className="text-[13px] font-black text-slate-800 uppercase tracking-tight">
          Menu Utama
        </h3>
        <span className="text-[10px] text-slate-400 font-bold uppercase tracking-wider">
          Waschen Mobile
        </span>
      </div>

      <div className="grid grid-cols-2 gap-3.5">
        <button
          id="menu-absensi-btn"
          type="button"
          disabled={menusLocked}
          onClick={() => !menusLocked && onMenuClick('/attendance', 'Absensi')}
          className={`bg-white border border-slate-100 rounded-[22px] p-4 text-left shadow-[0_4px_16px_rgba(0,0,0,0.03)] transition-all relative overflow-hidden flex flex-col justify-between min-h-[120px] group ${
            menusLocked ? 'opacity-55 cursor-not-allowed' : 'hover:shadow-[0_8px_24px_rgba(16,185,129,0.12)] hover:-translate-y-0.5 active:scale-[0.97] cursor-pointer'
          }`}
        >
          <div className="absolute top-0 right-0 w-16 h-16 bg-gradient-to-bl from-emerald-100/70 to-transparent rounded-bl-[40px] pointer-events-none" />
          {lockBadge}
          <div className="w-10 h-10 rounded-2xl bg-emerald-500/10 text-emerald-600 flex items-center justify-center group-hover:scale-110 transition-transform">
            <Calendar className="w-5 h-5" />
          </div>
          <div>
            <h4 className="text-[13.5px] font-black text-slate-800 leading-tight">Absensi</h4>
            <span className="text-[10.5px] text-slate-400 font-medium block mt-0.5">
              {menusLocked ? 'Tutup lembur dulu' : 'Absen Masuk & Pulang GPS'}
            </span>
          </div>
        </button>

        {!isDailyWorker && (
        <button
          id="menu-izin-btn"
          type="button"
          disabled={menusLocked}
          onClick={() => !menusLocked && onMenuClick('/leave', 'Izin / Libur')}
          className={`bg-white border border-slate-100 rounded-[22px] p-4 text-left shadow-[0_4px_16px_rgba(0,0,0,0.03)] transition-all relative overflow-hidden flex flex-col justify-between min-h-[120px] group ${
            menusLocked ? 'opacity-55 cursor-not-allowed' : 'hover:shadow-[0_8px_24px_rgba(245,158,11,0.12)] hover:-translate-y-0.5 active:scale-[0.97] cursor-pointer'
          }`}
        >
          <div className="absolute top-0 right-0 w-16 h-16 bg-gradient-to-bl from-amber-100/70 to-transparent rounded-bl-[40px] pointer-events-none" />
          {lockBadge}
          <div className="w-10 h-10 rounded-2xl bg-amber-500/10 text-amber-600 flex items-center justify-center group-hover:scale-110 transition-transform">
            <Sun className="w-5 h-5" />
          </div>
          <div>
            <h4 className="text-[13.5px] font-black text-slate-800 leading-tight">Izin / Libur</h4>
            <span className="text-[10.5px] text-slate-400 font-medium block mt-0.5">
              {menusLocked ? 'Tutup lembur dulu' : 'Pengajuan Sakit & Cuti'}
            </span>
          </div>
        </button>
        )}

        {!isDailyWorker && (
        <button
          id="menu-kasbon-btn"
          type="button"
          disabled={menusLocked}
          onClick={() => !menusLocked && onMenuClick('/kasbon', 'Kasbon & Pinjaman')}
          className={`bg-white border border-slate-100 rounded-[22px] p-4 text-left shadow-[0_4px_16px_rgba(0,0,0,0.03)] transition-all relative overflow-hidden flex flex-col justify-between min-h-[120px] group ${
            menusLocked ? 'opacity-55 cursor-not-allowed' : 'hover:shadow-[0_8px_24px_rgba(168,85,247,0.12)] hover:-translate-y-0.5 active:scale-[0.97] cursor-pointer'
          }`}
        >
          <div className="absolute top-0 right-0 w-16 h-16 bg-gradient-to-bl from-purple-100/70 to-transparent rounded-bl-[40px] pointer-events-none" />
          {lockBadge}
          <div className="w-10 h-10 rounded-2xl bg-purple-500/10 text-purple-600 flex items-center justify-center group-hover:scale-110 transition-transform">
            <CreditCard className="w-5 h-5" />
          </div>
          <div>
            <h4 className="text-[13.5px] font-black text-slate-800 leading-tight">Kasbon & Pinjaman</h4>
            <span className="text-[10.5px] text-slate-400 font-medium block mt-0.5">
              {menusLocked ? 'Tutup lembur dulu' : 'Pengajuan & Limit Gaji'}
            </span>
          </div>
        </button>
        )}

        <button
          id="menu-lembur-btn"
          type="button"
          onClick={() => onMenuClick('/overtime', 'Lembur')}
          className="bg-white border border-slate-100 rounded-[22px] p-4 text-left shadow-[0_4px_16px_rgba(0,0,0,0.03)] hover:shadow-[0_8px_24px_rgba(14,165,233,0.12)] hover:-translate-y-0.5 active:scale-[0.97] transition-all relative overflow-hidden flex flex-col justify-between min-h-[120px] group cursor-pointer"
        >
          <div className="absolute top-0 right-0 w-16 h-16 bg-gradient-to-bl from-sky-100/70 to-transparent rounded-bl-[40px] pointer-events-none" />
          <div className="w-10 h-10 rounded-2xl bg-sky-500/10 text-sky-600 flex items-center justify-center group-hover:scale-110 transition-transform">
            <Timer className="w-5 h-5" />
          </div>
          <div>
            <h4 className="text-[13.5px] font-black text-slate-800 group-hover:text-sky-600 transition-colors leading-tight">Lembur</h4>
            <span className="text-[10.5px] text-slate-400 font-medium block mt-0.5">Start / Close Sesi</span>
          </div>
        </button>

        {!isDailyWorker && (
        <button
          id="menu-payslip-btn"
          type="button"
          disabled={menusLocked}
          onClick={() => !menusLocked && onMenuClick('/payslip', 'Slip Gaji')}
          className={`bg-white border border-slate-100 rounded-[22px] p-4 text-left shadow-[0_4px_16px_rgba(0,0,0,0.03)] transition-all relative overflow-hidden flex flex-col justify-between min-h-[120px] group ${
            menusLocked ? 'opacity-55 cursor-not-allowed' : 'hover:shadow-[0_8px_24px_rgba(16,185,129,0.12)] hover:-translate-y-0.5 active:scale-[0.97] cursor-pointer'
          }`}
        >
          <div className="absolute top-0 right-0 w-16 h-16 bg-gradient-to-bl from-teal-100/70 to-transparent rounded-bl-[40px] pointer-events-none" />
          {lockBadge}
          <div className="w-10 h-10 rounded-2xl bg-teal-500/10 text-teal-600 flex items-center justify-center group-hover:scale-110 transition-transform">
            <Receipt className="w-5 h-5" />
          </div>
          <div>
            <h4 className="text-[13.5px] font-black text-slate-800 leading-tight">Slip Gaji</h4>
            <span className="text-[10.5px] text-slate-400 font-medium block mt-0.5">
              {menusLocked ? 'Tutup lembur dulu' : 'Lihat slip gaji'}
            </span>
          </div>
        </button>
        )}

        {!isDailyWorker && (
        <button
          id="menu-stock-btn"
          type="button"
          disabled={menusLocked}
          onClick={() => !menusLocked && onMenuClick('/stock', 'Stok Barang')}
          className={`bg-white border border-slate-100 rounded-[22px] p-4 text-left shadow-[0_4px_16px_rgba(0,0,0,0.03)] transition-all relative overflow-hidden flex flex-col justify-between min-h-[120px] group ${
            menusLocked ? 'opacity-55 cursor-not-allowed' : 'hover:shadow-[0_8px_24px_rgba(95,19,64,0.12)] hover:-translate-y-0.5 active:scale-[0.97] cursor-pointer'
          }`}
        >
          <div className="absolute top-0 right-0 w-16 h-16 bg-gradient-to-bl from-rose-100/70 to-transparent rounded-bl-[40px] pointer-events-none" />
          {lockBadge}
          <div className="w-10 h-10 rounded-2xl bg-[#5f1340]/10 text-[#5f1340] flex items-center justify-center group-hover:scale-110 transition-transform">
            <Package className="w-5 h-5" />
          </div>
          <div>
            <h4 className="text-[13.5px] font-black text-slate-800 leading-tight">Stok Barang</h4>
            <span className="text-[10.5px] text-slate-400 font-medium block mt-0.5">
              {menusLocked ? 'Tutup lembur dulu' : 'Stok opname per tim'}
            </span>
          </div>
        </button>
        )}
      </div>

      <button
        id="menu-progress-btn"
        type="button"
        disabled={menusLocked || progressLocked}
        onClick={() => !menusLocked && !progressLocked && onMenuClick('/produksi', 'Update Progress')}
        className={`mt-3.5 w-full bg-white border border-slate-100 rounded-[22px] p-4 text-left shadow-[0_4px_16px_rgba(0,0,0,0.03)] transition-all relative overflow-hidden flex items-center gap-4 min-h-[88px] group ${
          menusLocked || progressLocked
            ? 'opacity-55 cursor-not-allowed'
            : 'hover:shadow-[0_8px_24px_rgba(95,19,64,0.14)] hover:-translate-y-0.5 active:scale-[0.97] cursor-pointer'
        }`}
      >
        <div className="absolute top-0 right-0 w-24 h-24 bg-gradient-to-bl from-[#5f1340]/15 to-transparent rounded-bl-[48px] pointer-events-none" />
        {lockBadge || progressLockBadge}
        <div className="w-12 h-12 rounded-2xl bg-gradient-to-br from-[#5f1340]/15 to-[#8c2060]/10 text-[#5f1340] border border-[#5f1340]/10 flex items-center justify-center group-hover:scale-110 transition-transform shrink-0">
          <RefreshCw className="w-5 h-5" />
        </div>
        <div className="min-w-0 flex-1 relative z-10">
          <h4 className="text-[14px] font-black text-slate-800 group-hover:text-[#5f1340] transition-colors leading-tight">
            Update Progress
          </h4>
          <span className="text-[11px] text-slate-400 font-medium block mt-0.5">
            {menusLocked
              ? 'Tutup lembur dulu sebelum update progress'
              : progressLocked
                ? (progressLockMessage || 'Upload foto kebersihan dulu di Absensi')
                : 'Status Pipeline Pakaian — cuci, setrika, packing'}
          </span>
        </div>
      </button>

      {isDeliveryStaff && (
        <button
          id="menu-delivery-btn"
          type="button"
          disabled={menusLocked || progressLocked}
          onClick={() => !menusLocked && !progressLocked && onMenuClick('/delivery', 'Delivery')}
          className={`mt-3.5 w-full bg-white border border-slate-100 rounded-[22px] p-4 text-left shadow-[0_4px_16px_rgba(0,0,0,0.03)] transition-all relative overflow-hidden flex items-center gap-4 min-h-[88px] group ${
            menusLocked || progressLocked
              ? 'opacity-55 cursor-not-allowed'
              : 'hover:shadow-[0_8px_24px_rgba(234,88,12,0.14)] hover:-translate-y-0.5 active:scale-[0.97] cursor-pointer'
          }`}
        >
          <div className="absolute top-0 right-0 w-24 h-24 bg-gradient-to-bl from-orange-100/90 to-transparent rounded-bl-[48px] pointer-events-none" />
          {lockBadge || progressLockBadge}
          <div className="w-12 h-12 rounded-2xl bg-gradient-to-br from-orange-50 to-amber-100/80 text-orange-600 border border-orange-100 flex items-center justify-center group-hover:scale-110 transition-transform shrink-0">
            <MotorbikeIcon className="w-5 h-5" />
          </div>
          <div className="min-w-0 flex-1 relative z-10">
            <h4 className="text-[14px] font-black text-slate-800 group-hover:text-orange-600 transition-colors leading-tight">
              Delivery
            </h4>
            <span className="text-[11px] text-slate-400 font-medium block mt-0.5">
              {menusLocked
                ? 'Tutup lembur dulu'
                : progressLocked
                  ? (progressLockMessage || 'Upload foto kebersihan dulu di Absensi')
                  : 'Pickup QC & pengantaran nota delivery'}
            </span>
          </div>
        </button>
      )}

      {isLeader && (
        <>
          <div className="flex justify-between items-center mt-7 mb-3.5 px-1">
            <h3 className="text-[13px] font-black text-slate-800 uppercase tracking-tight">
              Menu Leader
            </h3>
            <span className="text-[10px] text-slate-400 font-bold uppercase tracking-wider">
              Outlet Anda
            </span>
          </div>
          <div className="grid grid-cols-2 gap-3.5">
            <button
              id="menu-leader-employee-btn"
              type="button"
              disabled={menusLocked}
              onClick={() => !menusLocked && onMenuClick('/leader/employee', 'Pantau Karyawan')}
              className={`bg-white border border-slate-100 rounded-[22px] p-4 text-left shadow-[0_4px_16px_rgba(0,0,0,0.03)] transition-all relative overflow-hidden flex flex-col justify-between min-h-[120px] group ${
                menusLocked ? 'opacity-55 cursor-not-allowed' : 'hover:shadow-[0_8px_24px_rgba(95,19,64,0.12)] hover:-translate-y-0.5 active:scale-[0.97] cursor-pointer'
              }`}
            >
              <div className="absolute top-0 right-0 w-16 h-16 bg-gradient-to-bl from-sky-100/70 to-transparent rounded-bl-[40px] pointer-events-none" />
              {lockBadge}
              <div className="w-10 h-10 rounded-2xl bg-sky-500/10 text-sky-600 flex items-center justify-center group-hover:scale-110 transition-transform">
                <Users className="w-5 h-5" />
              </div>
              <div>
                <h4 className="text-[13.5px] font-black text-slate-800 leading-tight">Pantau Karyawan</h4>
                <span className="text-[10.5px] text-slate-400 font-medium block mt-0.5">
                  {menusLocked ? 'Tutup lembur dulu' : 'Absensi, telat, izin & libur'}
                </span>
              </div>
            </button>

            <button
              id="menu-leader-sales-btn"
              type="button"
              disabled={menusLocked}
              onClick={() => !menusLocked && onMenuClick('/leader/sales', 'Sales & Piutang')}
              className={`bg-white border border-slate-100 rounded-[22px] p-4 text-left shadow-[0_4px_16px_rgba(0,0,0,0.03)] transition-all relative overflow-hidden flex flex-col justify-between min-h-[120px] group ${
                menusLocked ? 'opacity-55 cursor-not-allowed' : 'hover:shadow-[0_8px_24px_rgba(95,19,64,0.12)] hover:-translate-y-0.5 active:scale-[0.97] cursor-pointer'
              }`}
            >
              <div className="absolute top-0 right-0 w-16 h-16 bg-gradient-to-bl from-emerald-100/70 to-transparent rounded-bl-[40px] pointer-events-none" />
              {lockBadge}
              <div className="w-10 h-10 rounded-2xl bg-emerald-500/10 text-emerald-600 flex items-center justify-center group-hover:scale-110 transition-transform">
                <TrendingUp className="w-5 h-5" />
              </div>
              <div>
                <h4 className="text-[13.5px] font-black text-slate-800 leading-tight">Sales & Piutang</h4>
                <span className="text-[10.5px] text-slate-400 font-medium block mt-0.5">
                  {menusLocked ? 'Tutup lembur dulu' : 'Capaian & piutang outlet'}
                </span>
              </div>
            </button>
          </div>
        </>
      )}

      {!isDailyWorker && (
      <>
      <div className="flex justify-between items-center mt-7 mb-3.5 px-1">
        <h3 className="text-[13px] font-black text-slate-800 uppercase tracking-tight">
          Alora Academy
        </h3>
        <span className="text-[10px] text-slate-400 font-bold uppercase tracking-wider">
          Training & Penilaian
        </span>
      </div>
      <div className="grid grid-cols-2 gap-3.5">
        <button
          id="menu-academy-training-btn"
          type="button"
          disabled={menusLocked}
          onClick={() => !menusLocked && onMenuClick('/academy', 'Training')}
          className={`bg-white border border-slate-100 rounded-[22px] p-4 text-left shadow-[0_4px_16px_rgba(0,0,0,0.03)] transition-all relative overflow-hidden flex flex-col justify-between min-h-[120px] group ${
            menusLocked ? 'opacity-55 cursor-not-allowed' : 'hover:shadow-[0_8px_24px_rgba(79,70,229,0.14)] hover:-translate-y-0.5 active:scale-[0.97] cursor-pointer'
          }`}
        >
          <div className="absolute top-0 right-0 w-16 h-16 bg-gradient-to-bl from-indigo-100/70 to-transparent rounded-bl-[40px] pointer-events-none" />
          {lockBadge}
          <div className="w-10 h-10 rounded-2xl bg-indigo-500/10 text-indigo-600 flex items-center justify-center group-hover:scale-110 transition-transform">
            <GraduationCap className="w-5 h-5" />
          </div>
          <div>
            <h4 className="text-[13.5px] font-black text-slate-800 leading-tight">Training</h4>
            <span className="text-[10.5px] text-slate-400 font-medium block mt-0.5">
              {menusLocked ? 'Tutup lembur dulu' : 'Test, rapor, dan materi'}
            </span>
          </div>
        </button>

        <button
          id="menu-academy-penilaian-btn"
          type="button"
          disabled={menusLocked}
          onClick={() => !menusLocked && onMenuClick('/academy/penilaian', 'Penilaian')}
          className={`bg-white border border-slate-100 rounded-[22px] p-4 text-left shadow-[0_4px_16px_rgba(0,0,0,0.03)] transition-all relative overflow-hidden flex flex-col justify-between min-h-[120px] group ${
            menusLocked ? 'opacity-55 cursor-not-allowed' : 'hover:shadow-[0_8px_24px_rgba(139,92,246,0.14)] hover:-translate-y-0.5 active:scale-[0.97] cursor-pointer'
          }`}
        >
          <div className="absolute top-0 right-0 w-16 h-16 bg-gradient-to-bl from-violet-100/70 to-transparent rounded-bl-[40px] pointer-events-none" />
          {lockBadge}
          <div className="w-10 h-10 rounded-2xl bg-violet-500/10 text-violet-600 flex items-center justify-center group-hover:scale-110 transition-transform">
            <ClipboardCheck className="w-5 h-5" />
          </div>
          <div>
            <h4 className="text-[13.5px] font-black text-slate-800 leading-tight">Penilaian</h4>
            <span className="text-[10.5px] text-slate-400 font-medium block mt-0.5">
              {menusLocked ? 'Tutup lembur dulu' : 'Mentor, OJT, dan nilaimu'}
            </span>
          </div>
        </button>
      </div>
      </>
      )}
    </div>
  );
}
