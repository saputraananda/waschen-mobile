// Fungsi murni: data mentah -> angka laporan. Tidak menyentuh database.
const OUTLET_CODE = { 'Raffles Hills': 'RH', Legenda: 'LEG', Canadian: 'CAN', 'Sentra Eropa': 'SE', 'Citra Gran': 'CG' };
const STAGES = ['Antrean', 'Pencucian', 'Penyetrikaan', 'Pengemasan', 'Siap Diambil', 'Selesai'];
const num = (x) => Number(x) || 0;
const sum = (a, f) => a.reduce((s, x) => s + f(x), 0);
const day = (dt) => dt.slice(0, 10);

// Dibayar: Lunas = grand_total, DP = paid_amount, Outstanding = 0
const dibayar = (n) => (n.payment_status === 'Lunas' ? num(n.grand_total) : n.payment_status === 'DP' ? num(n.paid_amount) : 0);
const rumus = (n) => num(n.subtotal) + num(n.speed_surcharge) - num(n.discount_amount);

function compute(d, nowStr, periodStart, periodEnd) {
  const { notas, items, shifts, progress, refunds, roles } = d;
  const name = (id) => (roles[id] ? roles[id].name : `ID ${id}`);
  const itemsBy = {};
  for (const i of items) (itemsBy[i.transaction_id] ||= []).push(i);
  for (const n of notas) { n.items = itemsBy[n.id] || []; n.kasir = name(n.cashier_employee_id); n.dibayar = dibayar(n); n.belum = num(n.grand_total) - n.dibayar; }

  const total = sum(notas, (n) => num(n.grand_total));
  const lunas = notas.filter((n) => n.payment_status === 'Lunas');
  const outst = notas.filter((n) => n.payment_status === 'Outstanding');
  const dp = notas.filter((n) => n.payment_status === 'DP');
  const lewat = notas.filter((n) => n.estimated_finished_at < nowStr && n.items.some((i) => !['Selesai', 'Dibatalkan'].includes(i.item_work_status)));
  const kasirIds = [...new Set(notas.map((n) => n.cashier_employee_id))];
  const outletsAda = [...new Set(notas.map((n) => n.outlet_name))];

  const summary = {
    nota: notas.length, item: items.length, total,
    avgItem: notas.length ? items.length / notas.length : 0, avgRp: notas.length ? total / notas.length : 0,
    kiloan: notas.filter((n) => n.order_category === 'Kiloan').length,
    satuan: notas.filter((n) => n.order_category === 'Satuan').length,
    campuran: notas.filter((n) => n.order_category === 'Campuran').length,
    kasir: kasirIds.length, outlet: outletsAda.length,
    lunas: lunas.length, outst: outst.length, dp: dp.length,
    sudahDibayar: sum(notas, (n) => n.dibayar), belumDibayar: sum(notas, (n) => n.belum),
    lewat: lewat.length, subtotal: sum(notas, (n) => num(n.subtotal)), speed: sum(notas, (n) => num(n.speed_surcharge)),
    diskon: sum(notas, (n) => num(n.discount_amount)),
    first: notas.length ? notas[0].created_at : null, last: notas.length ? notas[notas.length - 1].created_at : null,
    produksiWL: progress.filter((p) => p.source === 'POS').length,
    produksiSmartlink: progress.filter((p) => p.source !== 'POS').length,
  };

  const pipeline = Object.fromEntries(STAGES.map((s) => [s, items.filter((i) => i.item_work_status === s).length]));
  pipeline.Dibatalkan = items.filter((i) => i.item_work_status === 'Dibatalkan').length;
  pipeline.lainnya = items.length - STAGES.reduce((s, k) => s + pipeline[k], 0) - pipeline.Dibatalkan;

  const hariIni = [];
  for (let t = new Date(periodStart.slice(0, 10) + 'T00:00:00Z'); day(t.toISOString()) <= periodEnd.slice(0, 10); t = new Date(t.getTime() + 86400000)) hariIni.push(day(t.toISOString()));
  const perHari = hariIni.map((h) => { const x = notas.filter((n) => day(n.created_at) === h); return { tgl: h, nota: x.length, total: sum(x, (n) => num(n.grand_total)) }; });

  const jam = notas.map((n) => +n.created_at.slice(11, 13));
  const perJam = [];
  if (jam.length) for (let h = Math.min(...jam); h <= Math.max(...jam); h++) perJam.push({ jam: h, nota: jam.filter((x) => x === h).length });

  const perOutlet = ['Citra Gran', 'Legenda', 'Canadian', 'Raffles Hills', 'Sentra Eropa'].map((o) => {
    const x = notas.filter((n) => n.outlet_name === o);
    return {
      outlet: o, kode: OUTLET_CODE[o], nota: x.length, item: sum(x, (n) => n.items.length),
      kasir: [...new Set(x.map((n) => n.kasir))],
      first: x.length ? x[0].created_at : null, last: x.length ? x[x.length - 1].created_at : null,
      total: sum(x, (n) => num(n.grand_total)), dibayar: sum(x, (n) => n.dibayar), belum: sum(x, (n) => n.belum),
      lunasRp: sum(x.filter((n) => n.payment_status === 'Lunas'), (n) => num(n.grand_total)),
    };
  }).sort((a, b) => b.nota - a.nota || a.outlet.localeCompare(b.outlet));

  const perKasir = kasirIds.map((id) => {
    const x = notas.filter((n) => n.cashier_employee_id === id);
    const hari = [...new Set(x.map((n) => day(n.created_at)))].map((h) => {
      const y = x.filter((n) => day(n.created_at) === h);
      return { tgl: h, first: y[0].created_at.slice(11, 16), last: y[y.length - 1].created_at.slice(11, 16), nota: y.length };
    });
    return {
      id, nama: name(id), outlet: [...new Set(x.map((n) => n.outlet_name))].join(', '), nota: x.length,
      lunas: x.filter((n) => n.payment_status === 'Lunas').length, outst: x.filter((n) => n.payment_status !== 'Lunas').length,
      total: sum(x, (n) => num(n.grand_total)), hari,
    };
  }).sort((a, b) => b.nota - a.nota || a.nama.localeCompare(b.nama));

  const mm = {};
  for (const n of notas) {
    const k = n.payment_status + '|' + (n.payment_method || '-');
    const o = (mm[k] ||= { status: n.payment_status, metode: n.payment_method || '-', nota: 0, nilai: 0, outlets: new Set() });
    o.nota++; o.nilai += n.payment_status === 'DP' ? n.dibayar : num(n.grand_total); o.outlets.add(n.outlet_name);
  }
  const rank = { Lunas: 0, DP: 1, Outstanding: 2 };
  const perMetode = Object.values(mm).map((o) => ({ ...o, outlets: [...o.outlets].sort() }))
    .sort((a, b) => rank[a.status] - rank[b.status] || b.nota - a.nota || b.nilai - a.nilai);

  const ll = {};
  for (const i of items) {
    const o = (ll[i.service_name + '|' + i.unit] ||= { layanan: i.service_name, satuan: i.unit, baris: 0, qty: 0, hargaSet: new Set(), subtotal: 0 });
    o.baris++; o.qty += num(i.qty); o.hargaSet.add(num(i.unit_price)); o.subtotal += num(i.subtotal);
  }
  const perLayanan = Object.values(ll).map((o) => ({ ...o, harga: [...o.hargaSet].sort((a, b) => a - b) })).sort((a, b) => b.subtotal - a.subtotal);

  // ---- anomali ("Perlu dicek") ----
  const dobel = notas.filter((n) => Math.abs(num(n.grand_total) - rumus(n)) > 0.5);
  const refundPending = refunds.filter((r) => r.status === 'Pending').map((r) => ({ ...r, order_no: (notas.find((n) => n.id === r.transaction_id) || {}).order_no }));
  const hapus = notas.filter((n) => n.is_delete_requested);
  const antar = notas.filter((n) => n.is_delivery);
  const STAGE_OF = { Pencucian: 'washing', Penyetrikaan: 'ironing', Pengemasan: 'packing' };
  const adaProgres = new Set(progress.map((p) => p.transaction_detail_id + '|' + p.stage));
  const tanpaProgres = items.filter((i) => STAGE_OF[i.item_work_status] && !adaProgres.has(i.id + '|' + STAGE_OF[i.item_work_status]));
  const shiftRows = shifts.map((s) => ({ ...s, kasir: name(s.cashier_employee_id) }));
  const shiftBeda = shiftRows.filter((s) => s.status === 'Closed' && num(s.system_cash_revenue) !== num(s.declared_revenue));
  const shiftBuka = shiftRows.filter((s) => s.status === 'Open');
  const shiftAlasan = shiftRows.filter((s) => s.open_imbalance_reason);
  const temuan = items.filter((i) => i.has_finding);
  const alih = items.filter((i) => i.production_outlet_id);
  const susulan = notas.filter((n) => n.settled_at);
  const deposit = notas.filter((n) => /deposit/i.test(n.payment_method || ''));

  return {
    nowStr, periodStart, periodEnd, notas, items, summary, pipeline, perHari, perJam, perOutlet, perKasir, perMetode, perLayanan,
    shifts: shiftRows, progress: progress.map((p) => ({ ...p, nama: p.employee_name || name(p.employee_id) })),
    anomalies: { dobel, selisihDobel: sum(dobel, (n) => num(n.grand_total) - rumus(n)), refundPending, hapus, antar, tanpaProgres, shiftBeda, shiftBuka, shiftAlasan, temuan, alih, susulan, deposit, lewat },
    totalRumus: summary.subtotal + summary.speed - summary.diskon,
    rumus, STAGES, OUTLET_CODE,
  };
}

module.exports = { compute, rumus, dibayar, OUTLET_CODE, STAGES };
