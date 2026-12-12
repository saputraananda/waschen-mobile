import React, { useState, useEffect, useCallback, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import formatName from '../../../utils/FormatName.js';
import getDisplayRole, { getRoleLabel } from '../../../utils/getDisplayRole.js';
import fetchAssignedRole from '../../../utils/fetchAssignedRole.js';
import { ArrowLeft, Loader2, PauseCircle, RefreshCw, PackageSearch, Search, ScanLine, X } from 'lucide-react';
import { api, STAGES, stageForRole } from '../../../utils/produksiShared.js';
import { evaluateNotaForStage, STAGE_ITEM_STATUS, skippedStagesForItem, skipLabel } from '../../../utils/notaScan.js';
import TransactionCard from './TransactionCard.jsx';
import ItemQCSheet from '../pages/ItemQCSheet.jsx';
import HoldList from './HoldList.jsx';
import TransactionDetailModal from './TransactionDetailModal.jsx';
import BarcodeScannerModal from '../../../components/BarcodeScannerModal.jsx';
import ConfirmModal, { AlertModal } from '../../../components/ConfirmModal.jsx';
import { useRealtimeRefresh } from '../../../context/SocketContext.jsx';
import { setPageTitle } from '../../../utils/pageTitle.js';
import useSoftRefresh from '../../../hooks/useSoftRefresh.js';
import DataUpdatedModal from '../../../components/DataUpdatedModal.jsx';
import WorkOutletPicker, { WorkOutletBanner, useWorkOutlet } from '../../../components/WorkOutletPicker.jsx';

const PAGE_SIZE = 10;
const MAX_SOFT_REFRESH = 100; // batas jumlah nota yang dimuat ulang diam-diam (limit maks API)

export default function Produksi() {
  const navigate = useNavigate();

  const [currentUser, setCurrentUser] = useState({ fullName: 'Karyawan Waschen', role: null });
  const [activeStage, setActiveStage] = useState('frontliner');
  const [showHolds, setShowHolds] = useState(false);

  const [summary, setSummary] = useState({});
  const [txns, setTxns] = useState([]);
  const [listTotal, setListTotal] = useState(0);
  const [loadingMore, setLoadingMore] = useState(false);
  const txnsLenRef = useRef(0);
  const listSeqRef = useRef(0); // hanya respons request terbaru yang boleh mengisi daftar
  txnsLenRef.current = txns.length;
  const [holds, setHolds] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [toast, setToast] = useState(null);

  // Sheet QC
  const [qcTarget, setQcTarget] = useState(null); // { txn, item }
  const [detailTxnId, setDetailTxnId] = useState(null);

  // Search bar (nota / nama / HP / barcode) + scan barcode
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState(null); // null = tidak sedang search
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState(null);
  const [scannerOpen, setScannerOpen] = useState(false);
  const [scanNotice, setScanNotice] = useState(null);
  const searchDebounceRef = useRef(null);
  const skipSearchEffectRef = useRef(false);
  // Nomor urut pencarian: respons lama (ketikan sebelumnya / scan) yang datang belakangan diabaikan
  const searchSeqRef = useRef(0);
  const [stageSwitchPrompt, setStageSwitchPrompt] = useState(null);
  // QC lompat tahap dari hasil pencarian: konfirmasi dulu sebelum buka lembar QC
  const [skipPrompt, setSkipPrompt] = useState(null);
  const handleItemClick = useCallback((target) => {
    if (target?.skipped?.length) setSkipPrompt(target);
    else setQcTarget(target);
  }, []);

  const handleAuthError = useCallback((err) => {
    if (err?.response?.status === 401) {
      localStorage.removeItem('token');
      localStorage.removeItem('user');
      navigate('/login');
      return true;
    }
    return false;
  }, [navigate]);

  // Init user + default tab dari role
  useEffect(() => {
    setPageTitle('Progres Pengerjaan');
    const token = localStorage.getItem('token');
    if (!token) {
      navigate('/login');
      return;
    }
    const stored = localStorage.getItem('user');
    let parsed = null;
    if (stored) {
      try { parsed = JSON.parse(stored); } catch (_) { /* ignore */ }
    }
    if (parsed) {
      const role = getDisplayRole(parsed);
      setCurrentUser({
        fullName: parsed.fullName || parsed.name || 'Karyawan Waschen',
        role,
        assignedOutletName: parsed.assignedOutletName || null
      });
      if (role) {
        setActiveStage(stageForRole(role));
      } else {
        fetchAssignedRole(token).then((r) => {
          if (r) {
            setCurrentUser((prev) => ({ ...prev, role: r }));
            setActiveStage(stageForRole(r));
          }
        });
      }
    }
  }, [navigate]);

  const loadData = useCallback(async (stage, { silent = false } = {}) => {
    const seq = ++listSeqRef.current;
    if (!silent) setLoading(true);
    setError(null);
    // Refresh diam-diam (realtime/refresh manual) memuat ulang sebanyak yang sudah tampil,
    // supaya daftar yang sedang dibaca tidak menyusut kembali ke 10 nota.
    const size = silent
      ? Math.min(Math.max(txnsLenRef.current, PAGE_SIZE), MAX_SOFT_REFRESH)
      : PAGE_SIZE;
    try {
      const [summaryRes, listRes, holdsRes] = await Promise.allSettled([
        api.get('/progress/summary'),
        api.get('/progress/list', { params: { stage, limit: size, offset: 0 } }),
        api.get('/progress/holds', { params: { stage } }),
      ]);
      if (seq !== listSeqRef.current) return;

      if (summaryRes.status === 'fulfilled') setSummary(summaryRes.value.data?.data || {});
      if (holdsRes.status === 'fulfilled') setHolds(holdsRes.value.data?.data || []);

      if (listRes.status === 'fulfilled') {
        const list = listRes.value.data?.data || [];
        setTxns(list);
        setListTotal(listRes.value.data?.pagination?.total ?? list.length);
      } else {
        if (handleAuthError(listRes.reason)) return;
        setError(listRes.reason?.response?.data?.message || 'Gagal memuat daftar nota');
      }
    } catch (e) {
      if (seq !== listSeqRef.current) return;
      if (!handleAuthError(e)) setError('Gagal memuat data');
    } finally {
      if (seq === listSeqRef.current) setLoading(false); // request terbaru (silent atau tidak) selalu menutup spinner
    }
  }, [handleAuthError]);

  const loadMore = useCallback(async () => {
    const seq = listSeqRef.current;
    setLoadingMore(true);
    try {
      const res = await api.get('/progress/list', {
        params: { stage: activeStage, limit: PAGE_SIZE, offset: txnsLenRef.current },
      });
      if (seq !== listSeqRef.current) return; // tahap/refresh berganti saat menunggu
      const next = res.data?.data || [];
      setTxns((prev) => {
        const seen = new Set(prev.map((t) => t.id));
        return [...prev, ...next.filter((t) => !seen.has(t.id))];
      });
      setListTotal(res.data?.pagination?.total ?? 0);
    } catch (e) {
      if (!handleAuthError(e)) setToast('Gagal memuat nota berikutnya');
    } finally {
      setLoadingMore(false);
    }
  }, [activeStage, handleAuthError]);

  const openDetail = useCallback((t) => setDetailTxnId(t.id), []);

  useEffect(() => {
    setShowHolds(false);
    loadData(activeStage);
  }, [activeStage, loadData]);

  // Ganti outlet (karyawan backup): tutup lembar terbuka, kosongkan pencarian, muat ulang daftar outlet baru
  const workOutlet = useWorkOutlet();
  const workOutletId = workOutlet?.id || null;
  const prevWorkOutletRef = useRef(workOutletId);
  useEffect(() => {
    if (prevWorkOutletRef.current === workOutletId) return;
    prevWorkOutletRef.current = workOutletId;
    setQcTarget(null);
    setDetailTxnId(null);
    setSearchQuery('');
    setSearchResults(null);
    setShowHolds(false);
    loadData(activeStage);
  }, [workOutletId, activeStage, loadData]);

  const runSearch = useCallback(async (q) => {
    const seq = ++searchSeqRef.current;
    setSearching(true);
    setSearchError(null);
    try {
      const res = await api.get('/progress/list', { params: { search: q } });
      if (seq !== searchSeqRef.current) return;
      setSearchResults(res.data?.data || []);
    } catch (e) {
      if (seq !== searchSeqRef.current) return;
      if (handleAuthError(e)) return;
      setSearchError(e.response?.data?.message || 'Gagal mencari nota');
      setSearchResults([]);
    } finally {
      if (seq === searchSeqRef.current) setSearching(false);
    }
  }, [handleAuthError]);

  const softRefresh = useCallback(async () => {
    const q = searchQuery.trim();
    if (q) await runSearch(q);
    else await loadData(activeStage);
  }, [searchQuery, runSearch, loadData, activeStage]);
  const { refreshing, showUpdated, setShowUpdated, handleRefresh } = useSoftRefresh(softRefresh);

  useRealtimeRefresh('progress', () => {
    loadData(activeStage, { silent: true });
    const q = searchQuery.trim();
    if (q) runSearch(q);
  });

  useEffect(() => {
    if (skipSearchEffectRef.current) {
      skipSearchEffectRef.current = false;
      return;
    }
    if (searchDebounceRef.current) clearTimeout(searchDebounceRef.current);
    const q = searchQuery.trim();
    if (!q) {
      searchSeqRef.current += 1; // batalkan respons pencarian yang masih berjalan
      setSearchResults(null);
      setSearchError(null);
      setSearching(false);
      return;
    }
    // Langsung pindah ke tampilan hasil ("Mencari…") supaya daftar tahap tidak terlihat
    // seperti hasil pencarian selama menunggu jeda ketik + respons server.
    setSearching(true);
    setSearchResults((prev) => prev ?? []);
    searchDebounceRef.current = setTimeout(() => runSearch(q), 400);
    return () => clearTimeout(searchDebounceRef.current);
  }, [searchQuery, runSearch]);

  const showToast = (msg) => {
    setToast(msg);
  };

  const pickExactTxn = (list, key) => {
    const q = String(key || '').trim().toLowerCase();
    if (!q || !Array.isArray(list)) return null;
    return (
      list.find((t) => String(t.order_no || '').toLowerCase() === q) ||
      list.find((t) => String(t.barcode || '').toLowerCase() === q) ||
      list.find((t) => String(t.id) === q) ||
      list[0] ||
      null
    );
  };

  const handleBarcodeDetected = useCallback(async (code) => {
    setScannerOpen(false);
    const key = String(code || '').trim();
    if (!key) return;

    if (searchDebounceRef.current) clearTimeout(searchDebounceRef.current);
    const seq = ++searchSeqRef.current;
    skipSearchEffectRef.current = true;
    setSearchQuery(key);
    setSearching(true);
    setSearchError(null);
    setScanNotice(null);

    const stageLabel = STAGES.find((s) => s.key === activeStage)?.label || activeStage;
    const stageStatus = STAGE_ITEM_STATUS[activeStage];

    try {
      const res = await api.get('/progress/list', { params: { search: key } });
      if (seq !== searchSeqRef.current) return;
      const list = res.data?.data || [];
      const txn = pickExactTxn(list, key);

      if (!txn) {
        setSearchResults([]);
        setSearching(false);
        setScanNotice({
          title: 'Nota Tidak Ditemukan',
          message: `Nota "${key}" tidak ditemukan di semua outlet. Pastikan QR/barcode sesuai nota Waschen.`,
          variant: 'warning',
        });
        return;
      }

      const verdict = evaluateNotaForStage(txn, activeStage, stageLabel);
      if (verdict.ok) {
        const matched = list.filter((t) =>
          (t.items || []).some((it) => it.item_work_status === stageStatus || skippedStagesForItem(it, activeStage).length > 0)
        );
        setSearchResults(matched.length ? matched : [txn]);
        setSearching(false);
        showToast(`Nota ${txn.order_no} siap QC di ${stageLabel}`);
        return;
      }

      setSearchResults(null);
      setSearchQuery('');
      setSearching(false);
      setScanNotice({
        title: verdict.title,
        message: verdict.message,
        variant: verdict.variant === 'success' ? 'success' : verdict.variant === 'info' ? 'info' : 'warning',
      });
    } catch (e) {
      if (handleAuthError(e)) return;
      setSearching(false);
      setSearchResults([]);
      setScanNotice({
        title: 'Gagal Memuat Nota',
        message: e.response?.data?.message || 'Tidak dapat mencari nota dari hasil scan.',
        variant: 'danger',
      });
    }
  }, [activeStage, handleAuthError]);

  const clearSearch = () => {
    searchSeqRef.current += 1;
    setSearchQuery('');
    setSearchResults(null);
    setSearchError(null);
  };

  const handleQCDone = (msg) => {
    setQcTarget(null);
    showToast(msg);
    if (searchResults !== null) runSearch(searchQuery.trim());
    else loadData(activeStage, { silent: true });
  };

  const stageStatusLabel = STAGES.find((s) => s.key === activeStage)?.label || '';
  const holdCount = summary[activeStage]?.confirm_count || 0;
  const userStage = stageForRole(currentUser.role);

  const applyStageSwitch = (stageKey) => {
    setShowHolds(false);
    setActiveStage(stageKey);
  };

  const requestStageSwitch = (stageKey) => {
    if (stageKey === activeStage) {
      setShowHolds(false);
      return;
    }
    // Daily Worker bisa bekerja sebagai role apa saja → tanpa konfirmasi pindah tahap
    if (stageKey === userStage || currentUser.role === 'Daily Worker') {
      applyStageSwitch(stageKey);
      return;
    }
    const targetLabel = STAGES.find((s) => s.key === stageKey)?.label || stageKey;
    const userLabel = STAGES.find((s) => s.key === userStage)?.label || 'Anda';
    setStageSwitchPrompt({ stageKey, targetLabel, userLabel });
  };

  const confirmStageSwitch = () => {
    if (stageSwitchPrompt?.stageKey) applyStageSwitch(stageSwitchPrompt.stageKey);
    setStageSwitchPrompt(null);
  };

  return (
    <div className="min-h-[calc(var(--dvh)*100)] bg-slate-100 flex justify-center antialiased font-sans">
      <div className="w-full max-w-[430px] bg-slate-50 min-h-[calc(var(--dvh)*100)] shadow-2xl flex flex-col relative pb-[max(16px,env(safe-area-inset-bottom))]">

        {/* Header */}
        <div className="bg-[#5f1340] px-5 pt-safe-header pb-16 rounded-b-[28px] relative overflow-hidden">
          <div className="absolute top-0 right-0 w-40 h-40 bg-white/5 rounded-full -translate-y-1/2 translate-x-1/3 pointer-events-none" />
          <div className="flex items-center gap-3 relative z-10">
            <button
              type="button"
              onClick={() => navigate('/')}
              className="w-9 h-9 rounded-[12px] bg-white/10 grid place-items-center text-white"
              aria-label="Kembali"
            >
              <ArrowLeft className="w-4.5 h-4.5" />
            </button>
            <div className="min-w-0">
              <h1 className="text-white text-[16px] font-black leading-tight">Progres Pengerjaan</h1>
              <p className="text-pink-100/70 text-[10.5px] font-semibold truncate">
                {[formatName(currentUser.fullName || currentUser.full_name), getRoleLabel(currentUser.role)].filter(Boolean).join(' · ')}
              </p>
              <WorkOutletPicker endpoint="/progress/outlets" />
            </div>
            <button
              type="button"
              onClick={handleRefresh}
              disabled={refreshing || loading || searching}
              className="ml-auto w-9 h-9 rounded-[12px] bg-white/10 grid place-items-center text-white disabled:opacity-60"
              aria-label="Muat ulang"
            >
              <RefreshCw className={`w-4 h-4 ${refreshing || loading || searching ? 'animate-spin' : ''}`} />
            </button>
          </div>
        </div>

        {/* Search bar: nota / nama / HP / barcode */}
        <div className="px-4 -mt-10 relative z-10">
          <div className="bg-white rounded-[16px] border border-slate-200 shadow-[0_10px_30px_rgba(95,19,64,0.18)] flex items-center gap-2 px-3 py-2.5">
            <Search className="w-4 h-4 text-slate-400 flex-shrink-0" />
            <input
              type="text"
              inputMode="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Contoh : WLCG202609150001 / Budi / 0877…"
              className="flex-1 min-w-0 text-[12.5px] font-semibold text-slate-700 placeholder:text-slate-300 outline-none bg-transparent"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={clearSearch}
                className="w-6 h-6 rounded-full bg-slate-100 grid place-items-center text-slate-400 flex-shrink-0"
                aria-label="Bersihkan pencarian"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
            <button
              type="button"
              onClick={() => setScannerOpen(true)}
              className="w-8 h-8 rounded-[10px] bg-[#5f1340]/10 text-[#5f1340] grid place-items-center flex-shrink-0"
              aria-label="Scan barcode"
            >
              <ScanLine className="w-4 h-4" />
            </button>
          </div>
        </div>

        <WorkOutletBanner />

        {/* Tabs tahap */}
        <div className={`px-4 mt-3 relative z-10 ${searchResults !== null ? 'hidden' : ''}`}>
          <div className="bg-white rounded-[18px] border border-slate-200 shadow-[0_10px_30px_rgba(95,19,64,0.18)] p-1.5 grid grid-cols-4 gap-1">
            {STAGES.map((s) => {
              const count = summary[s.key]?.nota_count || 0;
              const active = activeStage === s.key && !showHolds;
              return (
                <button
                  key={s.key}
                  type="button"
                  onClick={() => requestStageSwitch(s.key)}
                  className={`relative py-2 rounded-[13px] text-[11px] font-extrabold transition ${
                    active ? 'bg-[#5f1340] text-white' : 'text-slate-500'
                  }`}
                >
                  {s.label}
                  {count > 0 && (
                    <span className={`absolute -top-1 -right-0.5 min-w-[16px] h-4 px-1 rounded-full text-[9px] font-black grid place-items-center ${
                      active ? 'bg-white text-[#5f1340]' : 'bg-[#5f1340] text-white'
                    }`}>
                      {count}
                    </span>
                  )}
                </button>
              );
            })}
          </div>

          {/* Tombol hold */}
          <button
            type="button"
            onClick={() => setShowHolds((v) => !v)}
            className={`mt-3 w-full py-2.5 rounded-[14px] border text-[12px] font-extrabold flex items-center justify-center gap-1.5 transition shadow-[0_4px_16px_rgba(0,0,0,0.04)] ${
              showHolds
                ? 'bg-amber-500 text-white border-amber-500'
                : holdCount > 0
                  ? 'bg-amber-50 text-amber-700 border-amber-300'
                  : 'bg-white text-slate-500 border-slate-200'
            }`}
          >
            <PauseCircle className="w-4 h-4" />
            Perlu Konfirmasi {stageStatusLabel}{holdCount > 0 ? ` (${holdCount})` : ''}
          </button>
        </div>

        {/* Content */}
        <div className="px-4 mt-4 flex flex-col gap-3">
          <AlertModal message={toast} variant="success" onClose={() => setToast(null)} />

          {searchResults !== null ? (
            <>
              <div className="text-[10.5px] font-bold text-slate-400 px-0.5">
                {searching ? 'Mencari…' : `${searchResults.length} nota ditemukan`}
              </div>
              {searching ? (
                <div className="flex items-center justify-center py-12">
                  <Loader2 className="w-6 h-6 text-[#5f1340] animate-spin" />
                </div>
              ) : searchError ? (
                <div className="bg-rose-50 border border-rose-200 rounded-[16px] p-4 text-[12px] text-rose-700 font-semibold text-center">
                  {searchError}
                </div>
              ) : searchResults.length === 0 ? (
                <div className="bg-white rounded-[20px] border border-slate-100 p-8 text-center">
                  <Search className="w-10 h-10 text-slate-200 mx-auto mb-2" />
                  <p className="text-[12px] font-bold text-slate-400">Nota tidak ditemukan</p>
                </div>
              ) : (
                searchResults.map((txn) => (
                  <TransactionCard
                    key={txn.id}
                    txn={txn}
                    activeStage={activeStage}
                    onOpen={openDetail}
                    onItemClick={handleItemClick}
                    allowSkip
                  />
                ))
              )}
            </>
          ) : showHolds ? (
            <HoldList holds={holds} loading={loading} stage={activeStage} onResolved={() => loadData(activeStage)} />
          ) : loading ? (
            <div className="flex items-center justify-center py-12">
              <Loader2 className="w-6 h-6 text-[#5f1340] animate-spin" />
            </div>
          ) : error ? (
            <div className="bg-rose-50 border border-rose-200 rounded-[16px] p-4 text-[12px] text-rose-700 font-semibold text-center">
              {error}
            </div>
          ) : txns.length === 0 ? (
            <div className="bg-white rounded-[20px] border border-slate-100 p-8 text-center">
              <PackageSearch className="w-10 h-10 text-slate-200 mx-auto mb-2" />
              <p className="text-[12px] font-bold text-slate-400">
                Tidak ada nota di tahap {stageStatusLabel}
              </p>
            </div>
          ) : (
            <>
              <div className="text-[10.5px] font-bold text-slate-400 px-0.5">
                Menampilkan {txns.length} dari {listTotal} nota
              </div>
              {txns.map((txn) => (
                <TransactionCard
                  key={txn.id}
                  txn={txn}
                  activeStage={activeStage}
                  onOpen={openDetail}
                  onItemClick={setQcTarget}
                />
              ))}
              {txns.length < listTotal && (
                <button
                  type="button"
                  onClick={loadMore}
                  disabled={loadingMore}
                  className="w-full py-3 rounded-[14px] bg-white border border-slate-200 text-[12px] font-extrabold text-[#5f1340] flex items-center justify-center gap-2 disabled:opacity-60 active:bg-slate-50"
                >
                  {loadingMore && <Loader2 className="w-4 h-4 animate-spin" />}
                  {loadingMore ? 'Memuat…' : `Muat lebih banyak (${Math.min(PAGE_SIZE, listTotal - txns.length)} dari ${listTotal - txns.length} nota lagi)`}
                </button>
              )}
            </>
          )}
        </div>

        <ItemQCSheet
          open={!!qcTarget}
          stage={activeStage}
          item={qcTarget?.item}
          txn={qcTarget?.txn}
          onClose={() => setQcTarget(null)}
          onDone={handleQCDone}
        />

        <TransactionDetailModal
          open={!!detailTxnId}
          transactionId={detailTxnId}
          onClose={() => setDetailTxnId(null)}
        />

        <BarcodeScannerModal
          open={scannerOpen}
          onDetect={handleBarcodeDetected}
          onClose={() => setScannerOpen(false)}
        />

        <ConfirmModal
          isOpen={!!scanNotice}
          onClose={() => setScanNotice(null)}
          onConfirm={() => setScanNotice(null)}
          title={scanNotice?.title || 'Info Scan'}
          message={scanNotice?.message || ''}
          confirmText="Mengerti"
          cancelText=""
          variant={scanNotice?.variant || 'info'}
        />

        <ConfirmModal
          isOpen={!!stageSwitchPrompt}
          onClose={() => setStageSwitchPrompt(null)}
          onConfirm={confirmStageSwitch}
          title="Buka Tab Tahap Lain?"
          message={
            stageSwitchPrompt
              ? `Anda login sebagai ${currentUser.role || 'karyawan'} (tahap ${stageSwitchPrompt.userLabel}). Yakin ingin melihat tahap ${stageSwitchPrompt.targetLabel}? Pastikan Anda berwenang mengakses tahap tersebut.`
              : ''
          }
          confirmText="Ya, Lanjutkan"
          cancelText="Batal"
          variant="warning"
        />
        <ConfirmModal
          isOpen={!!skipPrompt}
          onClose={() => setSkipPrompt(null)}
          onConfirm={() => {
            const target = skipPrompt;
            setSkipPrompt(null);
            setQcTarget(target);
          }}
          title="Lewati Tahap Sebelumnya?"
          message={
            skipPrompt
              ? `${skipPrompt.item?.service_name || 'Item'} masih di tahap ${skipPrompt.item?.item_work_status}. QC di ${stageStatusLabel} akan menandai ${skipLabel(skipPrompt.skipped)} sebagai "Dilewati".`
              : ''
          }
          confirmText="Ya, Lewati & QC"
          cancelText="Batal"
          variant="warning"
        />
        <DataUpdatedModal isOpen={showUpdated} onClose={() => setShowUpdated(false)} />
      </div>
    </div>
  );
}
