import { useState, useRef, useEffect, useCallback, useMemo } from 'react';
import {
  api, isKiloanItem, prevBagStagesFor, bagGap, bagTotal, mergeKgRows
} from '../../../utils/produksiShared.js';
import useLockBodyScroll from '../../../hooks/useLockBodyScroll.js';
import { buildProduksiPhotoLines, burnPhotoOverlay, getCurrentUserName } from '../../../utils/photoStamp.js';

const MAX_PHOTOS = Infinity; // jumlah foto QC tidak dibatasi
const QC_PHOTO = { maxEdge: 2560, quality: 0.95 };

const TEMUAN_NOTE = {
  frontliner: {
    kiloan: 'Contoh : Ada 1 pcs baju kaos yang robek dibagian ketiak',
    satuan: 'Contoh : Ada noda tinta di bagian lengan'
  },
  washing: {
    kiloan: 'Contoh : Ada 1 pcs baju kaos yang robek dibagian ketiak',
    satuan: 'Contoh : Ada noda tinta di bagian lengan'
  },
  ironing: {
    kiloan: 'Contoh : Ada 1 pcs baju kaos yang robek dibagian ketiak',
    satuan: 'Contoh : Ada noda membandel dibagian dada'
  },
  packing: {
    kiloan: 'Contoh : Ada beberapa baju yang lecak, baju biru, dst.',
    satuan: 'Contoh : Masih ada noda di kerah kemeja'
  },
  delivery: {
    kiloan: 'Contoh : Packing tidak berurutan dan tidak presisi',
    satuan: 'Contoh : Packing tidak sempurna, plastik robek sedikit'
  }
};

export function qcNotePlaceholder(stage, kiloan, status) {
  if (status !== 'temuan') return 'Boleh Kosong Jika Aman';
  const row = TEMUAN_NOTE[stage === 'handover' ? 'delivery' : stage] || TEMUAN_NOTE.frontliner;
  return kiloan ? row.kiloan : row.satuan;
}

/** Bentuk state plastik (kg map + lainnya) → payload kg_items untuk API. */
function bagsToKgItems(bags) {
  return bags.flatMap((b, i) => [
    ...Object.entries(b.kg || {})
      .filter(([, q]) => Number(q) > 0)
      .map(([id, q]) => ({ bag_no: i + 1, item_kg_id: Number(id), qty_pcs: Number(q) })),
    ...(b.others || [])
      .filter((o) => Number(o.qty) > 0)
      .map((o) => ({ bag_no: i + 1, item_name: o.name.trim(), qty_pcs: Number(o.qty) }))
  ]);
}

/** Rincian tersimpan (per plastik) → satu daftar total, untuk prefill form Tim Cuci. */
function kgItemsToTotalBag(kgItems) {
  const rows = mergeKgRows(kgItems);
  return [{
    bag_no: 1,
    qty_pcs: '',
    kg: Object.fromEntries(rows.filter((k) => k.item_kg_id).map((k) => [k.item_kg_id, String(k.qty_pcs)])),
    others: rows.filter((k) => !k.item_kg_id).map((k) => ({ name: k.item_name || '', qty: String(k.qty_pcs) }))
  }];
}

/** Kunci baris rincian (sama dengan server): id master, atau nama untuk "Lainnya". */
export const kgRowKey = (k) => (k.item_kg_id ? `id:${k.item_kg_id}` : `name:${String(k.item_name || '').trim().toLowerCase()}`);

const RETURN_STAGE_OPTIONS = {
  washing: ['frontliner'],
  ironing: ['washing', 'frontliner'],
  packing: ['ironing', 'washing', 'frontliner'],
  delivery: ['packing']
};

export function useQcSheet({ open, stage, item, txn, onClose, onDone }) {
  const fileInputRef = useRef(null);
  const [cameraOpen, setCameraOpen] = useState(false);
  const [qcStatus, setQcStatus] = useState('aman');
  const [decision, setDecision] = useState('lanjut');
  const [returnedStage, setReturnedStage] = useState('frontliner');
  const [notes, setNotes] = useState('');
  const [waContacted, setWaContacted] = useState(false);
  const [requiresIroning, setRequiresIroning] = useState(true);
  const [bags, setBags] = useState([{ bag_no: 1, qty_pcs: '' }]);
  const [totalQty, setTotalQty] = useState('');
  const [packings, setPackings] = useState([{ packing_no: 1, qty_pcs: '' }]);
  const [photos, setPhotos] = useState([]);
  // QC Frontliner berbagi galeri dengan Foto Item nota: terisi otomatis, bisa dibuang/ditambah
  const shareItemPhotos = stage === 'frontliner';
  const [itemPhotos, setItemPhotos] = useState([]);
  const [removedItemPhotoIds, setRemovedItemPhotoIds] = useState([]);
  const [itemPhotosLoading, setItemPhotosLoading] = useState(false);
  // Tahap lain (cuci, setrika, packing, delivery): Foto Item / foto QC Frontliner sebagai acuan, LIHAT SAJA
  const [refPhotos, setRefPhotos] = useState([]);
  const [refPhotosLoading, setRefPhotosLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState(null);
  const [bagHistory, setBagHistory] = useState([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [photoProcessing, setPhotoProcessing] = useState(false);
  const [photoPreview, setPhotoPreview] = useState(null);
  const [kgMaster, setKgMaster] = useState([]);
  const [kgHistory, setKgHistory] = useState([]);
  const [kgSource, setKgSource] = useState(null);
  // Ceklis jenis pakaian Tim Setrika / Tim Packing: { [kgRowKey]: { match: true|false, actual: '' } }
  const [kgChecks, setKgChecks] = useState({});

  const buildPhotoOverlay = useCallback((date = new Date()) => buildProduksiPhotoLines({
    orderNo: txn?.order_no,
    stage,
    photographerName: getCurrentUserName(),
    date
  }), [txn?.order_no, stage]);

  const kiloan = isKiloanItem(item);
  const carriedFinding = Number(item?.has_finding) === 1;
  const isHandover = stage === 'handover';
  // Hitung per plastik hanya di Frontliner; tahap berikutnya memakai total
  const needBags = kiloan && stage === 'frontliner';
  const askIroning = stage === 'frontliner' && !kiloan;
  // Rincian packing diisi saat item lanjut, termasuk Temuan + Lanjutkan (samakan dengan submitQC)
  const needPackings = kiloan && stage === 'packing' && decision === 'lanjut';
  const needKgItems = kiloan && stage === 'washing';
  // Rincian terbaru (Frontliner / Tim Cuci) digabung → dasar ceklis Tim Setrika & Tim Packing
  const kgRows = useMemo(() => mergeKgRows(kgHistory), [kgHistory]);
  const needKgCheck = kiloan && ['ironing', 'packing'].includes(stage) && kgRows.length > 0;
  // Nota tanpa rincian jenis pakaian: Tim Setrika tetap isi total quantity seperti dulu
  const needTotal = kiloan && stage === 'ironing' && !historyLoading && kgRows.length === 0;
  const wrongChecks = needKgCheck
    ? kgRows.filter((k) => kgChecks[kgRowKey(k)]?.match === false)
    : [];
  // Ada ✗ → wajib Temuan; ringkasan selisih jadi catatan otomatis (server menyusun dari data yang sama)
  const lockTemuan = wrongChecks.length > 0;
  const autoNote = lockTemuan
    ? `Tidak sesuai rincian: ${wrongChecks.map((k) => {
      const actual = kgChecks[kgRowKey(k)]?.actual;
      return `${k.item_name} tercatat ${k.qty_pcs}, ditemukan ${actual === '' || actual == null ? '?' : Number(actual)}`;
    }).join('; ')}`
    : '';
  // Foto opsional hanya untuk Tim Cuci & Tim Setrika saat aman (samakan dengan submitQC)
  const photoRequired = !(['washing', 'ironing'].includes(stage) && qcStatus === 'aman');
  // Frontliner / Pickup Delivery boleh membantu merinci (opsional) saat load Tim Cuci penuh
  const optionalKg = kiloan && stage === 'frontliner';
  const draftKey = `qc-kg-draft:${item?.id}`;
  const showBagHistory = kiloan && prevBagStagesFor(stage).length > 0;
  const returnStageOptions = RETURN_STAGE_OPTIONS[stage] || ['frontliner'];

  useEffect(() => {
    if (!open) return;
    const opts = RETURN_STAGE_OPTIONS[stage] || ['frontliner'];
    setReturnedStage(opts[0]);
  }, [open, stage]);

  useEffect(() => {
    if (!open || !(needKgItems || optionalKg)) return undefined;
    let cancelled = false;
    api.get('/progress/item-kg')
      .then((res) => { if (!cancelled) setKgMaster(res.data?.data || []); })
      .catch(() => { if (!cancelled) setKgMaster([]); });
    return () => { cancelled = true; };
  }, [open, needKgItems, optionalKg]);

  useEffect(() => {
    if (!open || !item?.id || !kiloan || stage === 'frontliner') {
      setBagHistory([]);
      setKgHistory([]);
      setKgSource(null);
      return undefined;
    }

    let cancelled = false;
    setHistoryLoading(true);
    api.get(`/progress/item/${item.id}/bag-history`)
      .then((res) => {
        if (cancelled) return;
        const kgItems = res.data?.kg_items || [];
        const versions = res.data?.kg_versions || [];
        setKgHistory(kgItems);
        setKgSource(versions[versions.length - 1] || null);
        const all = res.data?.data || [];
        const allowed = prevBagStagesFor(stage);
        setBagHistory(all.filter((h) => allowed.includes(h.stage)));

        if (needKgItems) {
          let draft = null;
          try {
            draft = JSON.parse(localStorage.getItem(draftKey) || 'null');
          } catch { /* draft rusak, abaikan */ }
          // Draft versi lama masih per plastik → gabungkan
          if (Array.isArray(draft) && draft.length) setBags(draft.length > 1 ? kgItemsToTotalBag(bagsToKgItems(draft)) : draft);
          // Sudah dirinci Frontliner/Delivery → form Tim Cuci terisi otomatis, tinggal cek & ubah
          else if (kgItems.length) setBags(kgItemsToTotalBag(kgItems));
        }
      })
      .catch(() => { if (!cancelled) { setBagHistory([]); setKgHistory([]); setKgSource(null); } })
      .finally(() => { if (!cancelled) setHistoryLoading(false); });

    return () => { cancelled = true; };
  }, [open, item?.id, stage, kiloan, needKgItems, draftKey]);

  // QC Frontliner ulang (item dikembalikan ke Antrean): isi otomatis plastik & rincian Frontliner sebelumnya
  const [rincianPrefilled, setRincianPrefilled] = useState(false);
  useEffect(() => {
    setRincianPrefilled(false);
    if (!open || !item?.id || !needBags) return undefined;
    let cancelled = false;
    api.get(`/progress/item/${item.id}/bag-history`)
      .then((res) => {
        if (cancelled) return;
        const prevBags = (res.data?.data || []).find((h) => h.stage === 'frontliner')?.bags || [];
        const prevKg = [...(res.data?.kg_versions || [])].reverse().find((v) => v.stage === 'frontliner')?.items || [];
        if (!prevBags.length && !prevKg.length) return;
        const nos = [...new Set([...prevBags.map((b) => Number(b.bag_no) || 1), ...prevKg.map((k) => Number(k.bag_no) || 1)])].sort((a, b) => a - b);
        setBags(nos.map((no) => {
          const qty = Number(prevBags.find((b) => (Number(b.bag_no) || 1) === no)?.qty_pcs) || 0;
          const rows = prevKg.filter((k) => (Number(k.bag_no) || 1) === no);
          return {
            bag_no: no,
            qty_pcs: qty > 0 ? String(qty) : '',
            kg: Object.fromEntries(rows.filter((k) => k.item_kg_id).map((k) => [k.item_kg_id, String(k.qty_pcs)])),
            others: rows.filter((k) => !k.item_kg_id).map((k) => ({ name: k.item_name || '', qty: String(k.qty_pcs) }))
          };
        }));
        setRincianPrefilled(true);
      })
      .catch(() => { /* tanpa rincian lama: form kosong seperti biasa */ });
    return () => { cancelled = true; };
  }, [open, item?.id, needBags]);

  useEffect(() => {
    if (!open || !needKgItems || historyLoading) return;
    if (bags.some((b) => Object.values(b.kg || {}).some(Boolean) || (b.others || []).length)) {
      localStorage.setItem(draftKey, JSON.stringify(bags));
    }
  }, [open, needKgItems, historyLoading, bags, draftKey]);

  useEffect(() => {
    if (!open || !shareItemPhotos || !item?.id) {
      setItemPhotos([]);
      setRemovedItemPhotoIds([]);
      return undefined;
    }
    let cancelled = false;
    setItemPhotosLoading(true);
    api.get(`/progress/item/${item.id}/item-photos`)
      .then((res) => { if (!cancelled) setItemPhotos(Array.isArray(res.data?.data) ? res.data.data : []); })
      .catch(() => { if (!cancelled) setItemPhotos([]); })
      .finally(() => { if (!cancelled) setItemPhotosLoading(false); });
    return () => { cancelled = true; };
  }, [open, shareItemPhotos, item?.id]);

  useEffect(() => {
    if (!open || shareItemPhotos || !item?.id) {
      setRefPhotos([]);
      return undefined;
    }
    let cancelled = false;
    setRefPhotosLoading(true);
    api.get(`/progress/item/${item.id}/item-photos`)
      .then((res) => { if (!cancelled) setRefPhotos(Array.isArray(res.data?.data) ? res.data.data : []); })
      .catch(() => { if (!cancelled) setRefPhotos([]); })
      .finally(() => { if (!cancelled) setRefPhotosLoading(false); });
    return () => { cancelled = true; };
  }, [open, shareItemPhotos, item?.id]);

  const photoCount = itemPhotos.length + photos.length;

  const removeItemPhoto = (photo) => {
    setItemPhotos((prev) => prev.filter((p) => p.id !== photo.id));
    if (/^\d+$/.test(String(photo.id))) setRemovedItemPhotoIds((prev) => [...prev, photo.id]);
  };

  useLockBodyScroll(open || !!photoPreview);

  useEffect(() => {
    if (!lockTemuan || qcStatus === 'temuan') return;
    setQcStatus('temuan');
    setDecision('kembali');
  }, [lockTemuan, qcStatus]);

  const setKgCheck = (row, patch) => {
    const key = kgRowKey(row);
    setKgChecks((prev) => ({ ...prev, [key]: { actual: '', ...prev[key], ...patch } }));
  };

  // Patokan selisih Tim Cuci & Tim Setrika. 0 = tidak ada hitungan Frontliner (nota lama)
  const frontlinerTotal = bagTotal(bagHistory.find((h) => h.stage === 'frontliner')?.bags);
  const bagSum = (b) =>
    Object.values(b.kg || {}).reduce((s, v) => s + (Number(v) || 0), 0) +
    (b.others || []).reduce((s, o) => s + (Number(o.qty) || 0), 0);

  const pushPhoto = (file) => {
    setPhotos((prev) => [...prev, { file, preview: URL.createObjectURL(file) }]);
  };

  const addPhoto = async (file, { alreadyStamped = false } = {}) => {
    if (!file || photos.length >= MAX_PHOTOS || photoProcessing) return;
    setPhotoProcessing(true);
    setError(null);
    try {
      const finalFile = alreadyStamped
        ? file
        : await burnPhotoOverlay(file, buildPhotoOverlay(), QC_PHOTO);
      pushPhoto(finalFile);
    } catch {
      setError('Gagal memproses foto. Coba lagi.');
    } finally {
      setPhotoProcessing(false);
    }
  };

  const removePhoto = (idx) => {
    setPhotos((prev) => {
      URL.revokeObjectURL(prev[idx]?.preview);
      return prev.filter((_, i) => i !== idx);
    });
  };

  const handlePickFile = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (file) await addPhoto(file);
  };

  const resetAndClose = () => {
    if (submitting) return;
    photos.forEach((p) => URL.revokeObjectURL(p.preview));
    setPhotos([]);
    setItemPhotos([]);
    setRemovedItemPhotoIds([]);
    setQcStatus('aman');
    setDecision('lanjut');
    setNotes('');
    setWaContacted(false);
    setRequiresIroning(true);
    setBags([{ bag_no: 1, qty_pcs: '' }]);
    setTotalQty('');
    setPackings([{ packing_no: 1, qty_pcs: '' }]);
    setBagHistory([]);
    setKgHistory([]);
    setKgSource(null);
    setKgChecks({});
    setHistoryLoading(false);
    setPhotoPreview(null);
    setError(null);
    onClose();
  };

  const handleSubmit = async () => {
    setError(null);

    if (kiloan && ['ironing', 'packing'].includes(stage) && historyLoading) {
      setError('Rincian jenis pakaian masih dimuat, tunggu sebentar.');
      return;
    }
    if (needKgCheck) {
      const unchecked = kgRows.find((k) => kgChecks[kgRowKey(k)]?.match == null);
      if (unchecked) {
        setError(`Cek semua jenis pakaian (✓ / ✗). Belum dicek: ${unchecked.item_name}.`);
        return;
      }
      const badQty = wrongChecks.find((k) => {
        const raw = kgChecks[kgRowKey(k)]?.actual;
        const n = Number(raw);
        return raw === '' || raw == null || !Number.isInteger(n) || n < 0 || n > 999 || n === Number(k.qty_pcs);
      });
      if (badQty) {
        setError(`${badQty.item_name}: isi jumlah yang ditemukan (berbeda dari ${badQty.qty_pcs} pcs).`);
        return;
      }
    }
    if (qcStatus === 'temuan' && !notes.trim() && !autoNote) {
      setError('Catatan temuan wajib diisi.');
      return;
    }
    if (shareItemPhotos && itemPhotosLoading) {
      setError('Foto Item masih dimuat, tunggu sebentar.');
      return;
    }
    if (photoRequired && photoCount === 0) {
      setError(isHandover
        ? 'Serah terima wajib menyertakan minimal 1 foto bukti pengantaran.'
        : 'QC wajib menyertakan minimal 1 foto.');
      return;
    }
    if (needKgItems) {
      if (bags.reduce((sum, b) => sum + bagSum(b), 0) < 1) {
        setError('Isi rincian jenis pakaian (qty) terlebih dahulu.');
        return;
      }
      if (bags.some((b) => (b.others || []).some((o) => Number(o.qty) > 0 && !o.name.trim()))) {
        setError('Rincian "Lainnya": nama jenis pakaian wajib diisi.');
        return;
      }
    } else if (needTotal) {
      if (!(Number(totalQty) > 0)) {
        setError('Isi total quantity terlebih dahulu.');
        return;
      }
    } else if (needBags) {
      // Jumlah per plastik opsional; tapi plastik yang dirinci jenis pakaiannya wajib ada jumlahnya
      const noQtyIdx = bags.findIndex((b) => !(Number(b.qty_pcs) > 0) && (optionalKg ? bagSum(b) > 0 : false));
      if (noQtyIdx >= 0) {
        setError(`Plastik ${noQtyIdx + 1}: isi jumlah pakaian, atau kosongkan rinciannya.`);
        return;
      }
      if (optionalKg) {
        const mismatchIdx = bags.findIndex((b) => bagSum(b) > 0 && bagSum(b) !== Number(b.qty_pcs));
        if (mismatchIdx >= 0) {
          const b = bags[mismatchIdx];
          setError(`Plastik ${mismatchIdx + 1}: total rincian (${bagSum(b)}) harus sama dengan jumlah plastik (${Number(b.qty_pcs)}), atau kosongkan rinciannya.`);
          return;
        }
        if (bags.some((b) => (b.others || []).some((o) => Number(o.qty) > 0 && !o.name.trim()))) {
          setError('Rincian "Lainnya": nama jenis pakaian wajib diisi.');
          return;
        }
      }
    }
    if (needPackings) {
      const valid = packings.every((p) => Number(p.qty_pcs) > 0);
      if (!valid) {
        setError('Isi jumlah pcs per packing (semua packing).');
        return;
      }
    }

    setSubmitting(true);
    try {
      const fd = new FormData();
      fd.append('transaction_detail_id', String(item.id));
      fd.append('stage', stage);
      fd.append('qc_status', qcStatus);
      fd.append('qc_decision', isHandover ? 'lanjut' : (qcStatus === 'aman' ? 'lanjut' : decision));
      if (!isHandover && qcStatus === 'temuan' && decision === 'kembali') {
        fd.append('returned_to_stage', returnedStage);
      }
      if (notes.trim()) fd.append('notes', notes.trim());
      fd.append('wa_contacted', stage === 'frontliner' && waContacted ? '1' : '0');
      if (askIroning) fd.append('requires_ironing', requiresIroning ? '1' : '0');
      if (needBags) {
        // Plastik yang dikosongkan tidak dikirim (rincian plastik Frontliner opsional)
        const filledBags = bags
          .map((b, i) => ({ bag_no: i + 1, qty_pcs: Number(b.qty_pcs) }))
          .filter((b) => b.qty_pcs > 0);
        if (filledBags.length) fd.append('bags', JSON.stringify(filledBags));
      } else if (needKgItems || needTotal || (needKgCheck && stage === 'ironing')) {
        // Tim Cuci & Tim Setrika: satu baris total (Setrika ceklis = jumlah yang ditemukan)
        const total = needTotal
          ? Number(totalQty)
          : needKgItems
            ? bags.reduce((sum, b) => sum + bagSum(b), 0)
            : kgRows.reduce((sum, k) => {
              const c = kgChecks[kgRowKey(k)];
              return sum + (c?.match === false ? Number(c.actual) : Number(k.qty_pcs));
            }, 0);
        fd.append('bags', JSON.stringify([{ bag_no: 1, qty_pcs: total }]));
      }
      if (needKgCheck) {
        fd.append('kg_checks', JSON.stringify(kgRows.map((k) => {
          const c = kgChecks[kgRowKey(k)];
          return {
            item_kg_id: k.item_kg_id || null,
            item_name: k.item_name,
            is_match: c?.match === false ? 0 : 1,
            actual_qty: c?.match === false ? Number(c.actual) : Number(k.qty_pcs)
          };
        })));
      }
      if (needKgItems || optionalKg) {
        const kgItems = bagsToKgItems(bags);
        if (needKgItems || kgItems.length) fd.append('kg_items', JSON.stringify(kgItems));
      }
      if (needPackings) {
        fd.append('packings', JSON.stringify(packings.map((p, i) => ({ packing_no: i + 1, qty_pcs: Number(p.qty_pcs) }))));
      }
      photos.forEach((p) => fd.append('photos', p.file, p.file.name));
      if (shareItemPhotos) {
        fd.append('item_photo_ids', JSON.stringify(itemPhotos.map((p) => p.id)));
        if (removedItemPhotoIds.length) fd.append('removed_item_photo_ids', JSON.stringify(removedItemPhotoIds));
      }

      const res = await api.post('/progress/qc', fd);
      localStorage.removeItem(draftKey);
      resetAndClose();
      const sync = res.data?.itemPhotos;
      const syncNote = sync?.error
        ? ' · Foto Item gagal diperbarui'
        : sync?.skipped
          ? ` · ${sync.skipped} foto tidak masuk Foto Item (maks 10 per item)`
          : '';
      onDone(`${res.data?.message || (isHandover ? 'Serah terima tersimpan' : 'QC tersimpan')}${syncNote}`);
    } catch (e) {
      setError(e.response?.data?.message || (isHandover ? 'Gagal menyimpan serah terima' : 'Gagal menyimpan QC'));
    } finally {
      setSubmitting(false);
    }
  };

  return {
    open: !!(open && item),
    stage,
    item,
    txn,
    fileInputRef,
    cameraOpen, setCameraOpen,
    qcStatus, setQcStatus,
    decision, setDecision,
    returnedStage, setReturnedStage,
    notes, setNotes,
    waContacted, setWaContacted,
    requiresIroning, setRequiresIroning,
    bags, setBags,
    totalQty, setTotalQty,
    packings, setPackings,
    photos,
    photoCount,
    shareItemPhotos,
    itemPhotos,
    itemPhotosLoading,
    refPhotos,
    refPhotosLoading,
    removeItemPhoto,
    photoRequired,
    submitting,
    error, setError,
    bagHistory,
    historyLoading,
    photoProcessing,
    photoPreview, setPhotoPreview,
    kgMaster,
    kgHistory,
    kgSource,
    kiloan,
    carriedFinding,
    isHandover,
    needBags,
    askIroning,
    needPackings,
    needKgItems,
    needTotal,
    needKgCheck,
    kgRows,
    kgChecks,
    setKgCheck,
    lockTemuan,
    autoNote,
    optionalKg,
    rincianPrefilled,
    showBagHistory,
    returnStageOptions,
    frontlinerTotal,
    bagSum,
    bagGap,
    addPhoto,
    removePhoto,
    handlePickFile,
    resetAndClose,
    handleSubmit,
    buildPhotoOverlay,
    maxPhotos: MAX_PHOTOS,
    photoQuality: QC_PHOTO,
    notePlaceholder: qcNotePlaceholder(stage, kiloan, qcStatus)
  };
}
