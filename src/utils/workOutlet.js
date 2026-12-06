/**
 * Outlet kerja pilihan (karyawan backup) untuk halaman Produksi, Delivery & Stok.
 * Disimpan di sessionStorage: berlaku selama aplikasi dibuka; buka ulang aplikasi / login lagi
 * kembali ke outlet master (mst_role.outlet_id). Dikirim ke server lewat header X-Work-Outlet-Id.
 */
const KEY = 'wm.workOutlet';

const currentUserKey = () => {
  try {
    const u = JSON.parse(localStorage.getItem('user') || '{}');
    return String(u.employee_id || u.employeeId || u.id || '');
  } catch {
    return '';
  }
};

const homeOutletId = () => {
  try {
    const u = JSON.parse(localStorage.getItem('user') || '{}');
    return Number(u.assignedOutletId) || null;
  } catch {
    return null;
  }
};

/** { id, name } outlet pilihan, atau null bila memakai outlet master. */
export const getWorkOutlet = () => {
  try {
    const v = JSON.parse(sessionStorage.getItem(KEY) || 'null');
    if (!v || v.user !== currentUserKey() || !Number(v.id)) return null;
    if (Number(v.id) === homeOutletId()) return null;
    return { id: Number(v.id), name: v.name || '' };
  } catch {
    return null;
  }
};

export const setWorkOutlet = (outlet) => {
  if (!outlet || Number(outlet.id) === homeOutletId()) {
    sessionStorage.removeItem(KEY);
  } else {
    sessionStorage.setItem(KEY, JSON.stringify({ id: Number(outlet.id), name: outlet.name || '', user: currentUserKey() }));
  }
  window.dispatchEvent(new Event('wm:work-outlet-changed'));
};

export const clearWorkOutlet = () => sessionStorage.removeItem(KEY);

/** Endpoint yang mengikuti outlet pilihan. */
export const usesWorkOutlet = (url = '') => /^\/?(progress|delivery)(\/|$|\?)/.test(String(url));
