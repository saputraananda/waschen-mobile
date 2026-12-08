import React from 'react';

/**
 * Penanda nota dari outlet lain (hasil cari/scan lintas outlet; API mengirim is_other_outlet +
 * outlet_name). Nota tetap boleh di-QC; tahap berikutnya tetap di alur outlet semula.
 * Nota drop point sudah membawa nama outlet di DropPointBadge, jadi cukup "Outlet lain".
 */
export default function OtherOutletBadge({ txn, className = '' }) {
  if (Number(txn?.is_other_outlet) !== 1) return null;
  const label = txn.drop_point_name ? 'Outlet lain' : (txn.outlet_name || 'Outlet lain');
  return (
    <span
      title={`Nota outlet ${txn.outlet_name || 'lain'}`}
      className={`inline-flex items-center text-[9px] font-black px-1.5 py-0.5 rounded-full border bg-amber-50 text-amber-800 border-amber-300 flex-shrink-0 uppercase tracking-wide ${className}`}
    >
      {label}
    </span>
  );
}
