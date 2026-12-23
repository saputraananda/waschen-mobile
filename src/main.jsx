import React from 'react';
import ReactDOM from 'react-dom/client';
import { registerSW } from 'virtual:pwa-register';
import App from './App.jsx';
import { SocketProvider } from './context/SocketContext.jsx';
import { initPwaInstallCapture } from './utils/pwaInstall.js';
import './index.css';

initPwaInstallCapture();

// Scroll di atas input angka jangan menambah/mengurangi nilainya.
document.addEventListener('wheel', () => {
  const el = document.activeElement;
  if (el?.type === 'number') el.blur();
}, { passive: true });
// ── Update PWA tanpa menyela pekerjaan (2026-12-23) ─────────────────────────────────────────────
// Mode autoUpdate: saat SW baru aktif plugin memanggil onNeedReload. Reload langsung bisa menghapus isian
// yang belum disimpan (form QC, Set stok, modal). Jadi: kalau sedang sibuk → tunda, reload saat pindah halaman.
const SW_RELOAD_KEY = 'waschen-mobile:sw-reload-times';
const SW_RELOAD_WINDOW_MS = 2 * 60 * 1000;
const SW_RELOAD_MAX = 2;
let updatePending = false;

const TEXT_INPUT = 'input:not([type=hidden]):not([type=checkbox]):not([type=radio]):not([type=search]):not([type=button]):not([type=submit]):not([readonly]):not([disabled]), textarea:not([readonly]):not([disabled])';

function isBusy() {
    // Sedang mengetik / memilih
    const el = document.activeElement;
    if (el && el.matches?.(TEXT_INPUT + ', select')) return true;
    // Ada modal / bottom sheet terbuka
    if (document.querySelector('[role="dialog"], [aria-modal="true"], .fixed.inset-0')) return true;
    // Ada isian yang sudah diketik (selain kotak cari)
    return [...document.querySelectorAll(TEXT_INPUT)].some((i) =>
        i.value && !/cari|search/i.test(i.placeholder || '') && i.offsetParent !== null);
}

function reloadNow() {
    const now = Date.now();
    let times = [];
    try {
        times = JSON.parse(sessionStorage.getItem(SW_RELOAD_KEY) || '[]').filter((t) => now - t < SW_RELOAD_WINDOW_MS);
    } catch { /* sessionStorage diblokir */ }
    if (times.length >= SW_RELOAD_MAX) return; // pengaman loop reload
    try { sessionStorage.setItem(SW_RELOAD_KEY, JSON.stringify([...times, now])); } catch { /* abaikan */ }
    window.location.reload();
}

function reloadForUpdate() {
    if (isBusy()) {
        updatePending = true; // SW baru sudah aktif; JS baru dipakai saat reload berikutnya
        return;
    }
    reloadNow();
}

// Update tertunda → jalankan saat pengguna pindah halaman (isian halaman lama memang ditinggalkan)
let lastPath = window.location.pathname;
const onNavigate = () => {
    const path = window.location.pathname;
    if (path === lastPath) return;
    lastPath = path;
    if (updatePending) setTimeout(reloadNow, 0);
};
const pushState = history.pushState.bind(history);
history.pushState = (...args) => { pushState(...args); onNavigate(); };
window.addEventListener('popstate', onNavigate);

// iOS PWA standalone tidak reload saat resume dari background -> update SW tak pernah terdeteksi.
// Paksa cek update saat app kembali foreground + tiap 1 jam.
registerSW({
    immediate: true,
    onNeedReload: reloadForUpdate,
    onRegisteredSW(_url, reg) {
        if (!reg) return;
        const check = () => { if (document.visibilityState === 'visible') reg.update(); };
        document.addEventListener('visibilitychange', check);
        window.addEventListener('focus', check);
        setInterval(check, 60 * 60 * 1000);
    },
});

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <SocketProvider>
      <App />
    </SocketProvider>
  </React.StrictMode>
);
