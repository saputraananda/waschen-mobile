/**
 * Pola pencarian nota (sama dengan my-waschen-new/api/utils/notaSearch.js).
 *
 * - Ketik ANGKA saja (mis. 123456)  → nomor nota / barcode dicocokkan dari DIGIT TERAKHIR:
 *   WLCG22123456 cocok, WLCG12345677 tidak.
 * - Ketik selain angka (mis. WLCG22 / nama) → "mengandung" seperti biasa.
 * - No. HP: angka < 8 digit tidak dicocokkan ke no. HP (potongan pendek nota sering kebetulan
 *   ada di tengah no. HP pelanggan lain). No. HP lengkap / nama tetap "mengandung".
 *
 * Pola null dipakai di `col LIKE ?` → hasilnya NULL (tidak cocok), aman di dalam OR.
 */
/**
 * Kondisi cari Update Progres (Produksi & Delivery): HANYA nomor nota & nama customer.
 * - Angka saja → nomor nota berakhiran angka itu (digit terakhir sama persis); tidak ke nama.
 * - Selain itu → nomor nota mengandung teks (nomor lengkap) atau nama customer mengandung teks.
 * Tidak mencocokkan ID internal, barcode, atau no. HP. Butuh alias t (tr_transaction) & c (mst_customer).
 */
export function notaSearchWhere(sp) {
  return sp.digitsOnly
    ? { sql: '(t.order_no LIKE ?)', params: [sp.nota] }
    : { sql: '(t.order_no LIKE ? OR c.name LIKE ?)', params: [sp.nota, sp.text] };
}

export function notaSearchPatterns(raw) {
  const q = String(raw ?? '').trim();
  const digitsOnly = /^\d+$/.test(q);
  return {
    q,
    digitsOnly,
    nota: digitsOnly ? `%${q}` : `%${q}%`,
    text: `%${q}%`,
    phone: digitsOnly && q.length < 8 ? null : `%${q}%`
  };
}
