// Penghasil HTML laporan. Hanya string -> string; tidak menyentuh database.
const fs = require('fs');
const path = require('path');

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];
const HARI = ['Minggu', 'Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu'];
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const n0 = (x) => Math.round(Number(x) || 0).toString().replace(/\B(?=(\d{3})+(?!\d))/g, '.');
const rp = (x) => 'Rp ' + n0(x);
const rpS = (x) => { const v = Number(x) || 0; return v >= 1e6 ? 'Rp ' + (v / 1e6).toFixed(2).replace('.', ',') + ' jt' : 'Rp ' + Math.round(v / 1e3) + ' rb'; };
const qty = (x) => { const v = Number(x) || 0; return (Math.round(v * 100) / 100).toString().replace('.', ','); };
const dmy = (dt) => { const [y, m, d] = dt.slice(0, 10).split('-'); return `${+d} ${MON[+m - 1]} ${y}`; };
const dm = (dt) => { const [, m, d] = dt.slice(0, 10).split('-'); return `${+d} ${MON[+m - 1]}`; };
const hari = (dt) => HARI[new Date(dt.slice(0, 10) + 'T00:00:00Z').getUTCDay()];
const hdm = (dt) => `${hari(dt)}, ${dm(dt)}`;
const hm = (dt) => dt.slice(11, 16);
const dtl = (dt) => (dt ? `${hdm(dt)} ${hm(dt)}` : '–');
const dmh = (dt) => (dt ? `${dm(dt)} ${hm(dt)}` : '–');
const mask = (p) => { const s = String(p || '').replace(/\D/g, ''); return s.length >= 8 ? s.slice(0, 4) + '•••' + s.slice(-3) : (s || '–'); };
const tag = (t, c) => `<span class="tag t-${c}">${esc(t)}</span>`;
const statusTag = (s) => tag(s, s === 'Lunas' ? 'g' : s === 'DP' ? 'a' : 'r');
const th = (arr) => '<tr>' + arr.map((a) => (Array.isArray(a) ? `<th class="${a[1]}">${esc(a[0])}</th>` : `<th>${esc(a)}</th>`)).join('') + '</tr>';

// ---------- grafik SVG ----------
function chartBar(rows, { w = 520, color = '#0f8b8d', fmt = (v) => v } = {}) {
  const max = Math.max(1, ...rows.map((r) => r.value)); const lh = 20; const lw = 110; const h = rows.length * lh + 4;
  return `<svg width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">` + rows.map((r, i) => {
    const bw = Math.round(((w - lw - 70) * r.value) / max); const y = i * lh + 2;
    return `<text x="${lw - 6}" y="${y + 13}" font-size="9.5" text-anchor="end" fill="#1c2b36">${esc(r.label)}</text>` +
      `<rect x="${lw}" y="${y + 2}" width="${Math.max(bw, r.value ? 2 : 0)}" height="14" rx="2" fill="${color}"/>` +
      `<text x="${lw + bw + 5}" y="${y + 13}" font-size="9.5" font-weight="700" fill="#12324a">${esc(fmt(r.value))}</text>`;
  }).join('') + '</svg>';
}
function chartCol(rows, { w = 520, h = 120, color = '#12324a' } = {}) {
  const max = Math.max(1, ...rows.map((r) => r.value)); const bw = Math.min(46, (w - 20) / rows.length - 8); const gap = (w - 20 - bw * rows.length) / Math.max(1, rows.length);
  return `<svg width="${w}" height="${h + 30}" viewBox="0 0 ${w} ${h + 30}">` + rows.map((r, i) => {
    const bh = Math.round(((h - 20) * r.value) / max); const x = 10 + i * (bw + gap) + gap / 2; const y = h - bh;
    return `<rect x="${x}" y="${y}" width="${bw}" height="${bh}" rx="2" fill="${color}"/>` +
      `<text x="${x + bw / 2}" y="${y - 3}" font-size="9.5" font-weight="700" text-anchor="middle" fill="#12324a">${r.value}</text>` +
      `<text x="${x + bw / 2}" y="${h + 13}" font-size="8.5" text-anchor="middle" fill="#5d6d7a">${esc(r.label)}</text>` +
      (r.sub ? `<text x="${x + bw / 2}" y="${h + 25}" font-size="7.5" text-anchor="middle" fill="#5d6d7a">${esc(r.sub)}</text>` : '');
  }).join('') + '</svg>';
}
function chartPipeline(pipe, stages) {
  const w = 900; const bw = 130; const gap = (w - bw * stages.length) / (stages.length - 1);
  return `<svg class="pipe" width="${w}" height="74" viewBox="0 0 ${w} 74">` + stages.map((s, i) => {
    const x = i * (bw + gap); const v = pipe[s];
    return `<rect x="${x}" y="2" width="${bw}" height="70" rx="5" fill="${v ? '#e6f4f4' : '#f3f6f8'}" stroke="${v ? '#0f8b8d' : '#d8e0e6'}"/>` +
      `<text x="${x + bw / 2}" y="18" font-size="8" letter-spacing="1" text-anchor="middle" fill="#5d6d7a">${esc(s.toUpperCase())}</text>` +
      `<text x="${x + bw / 2}" y="47" font-size="22" font-weight="700" text-anchor="middle" fill="${v ? '#12324a' : '#98a2b3'}">${v}</text>` +
      `<text x="${x + bw / 2}" y="63" font-size="8" text-anchor="middle" fill="#5d6d7a">item</text>` +
      (i < stages.length - 1 ? `<text x="${x + bw + gap / 2}" y="42" font-size="14" text-anchor="middle" fill="#98a2b3">›</text>` : '');
  }).join('') + '</svg>';
}

// ---------- helpers data ----------
const prodLabel = (n) => { const u = [...new Set(n.items.map((i) => i.item_work_status))]; return u.join(' · '); };
function flagsOf(m, n) {
  const a = m.anomalies; const f = [];
  if (a.dobel.some((x) => x.id === n.id)) f.push(tag('Total dobel', 'r'));
  if (a.hapus.some((x) => x.id === n.id)) f.push(tag('Diajukan hapus', 'a'));
  if (a.refundPending.some((x) => x.order_no === n.order_no)) f.push(tag('Refund Pending', 'a'));
  if (n.is_delivery) f.push(tag('Antar kurir', 'b'));
  if (n.items.some((i) => i.item_work_status === 'Dibatalkan')) f.push(tag('Item dibatalkan', 'n'));
  return f.join('');
}
function orderedNotas(m) { // urut outlet (nota terbanyak dulu), lalu waktu; nomor urut global
  let k = 0; const groups = [];
  for (const o of m.perOutlet) { const ns = m.notas.filter((n) => n.outlet_name === o.outlet); ns.forEach((n) => { n.no = ++k; }); groups.push({ o, ns }); }
  return groups;
}
const periodeTxt = (m) => (m.summary.first ? `${dmy(m.summary.first)}, ${hm(m.summary.first)} -- ${dmy(m.summary.last)}` : `${dmy(m.periodStart)} -- ${dmy(m.periodEnd)}`);

// ---------- bagian ----------
function cover(m) {
  const s = m.summary; const diproses = m.notas.filter((n) => n.items.some((i) => !['Antrean', 'Dibatalkan'].includes(i.item_work_status))).length;
  return `<div class="cover"><div class="cover-l"><div class="co">PT WASCHEN ALORA INDONESIA</div>
<h1>Laporan<br>Trial POS<br>My Waschen</h1><div class="sub">Seluruh transaksi bernota WL</div>
<p class="sub">Periode ${esc(periodeTxt(m))}<br><span style="font-size:9pt;opacity:.85">Cakupan data ${dmy(m.periodStart)} – ${dmy(m.periodEnd)} · 5 outlet (tanpa Event Haji)</span></p>
<p class="sub" style="font-size:9.5pt">Pembuat nota · jam · item · tim produksi<br>outlet · pembayaran · shift kasir</p>
<div class="meta">Data ditarik ${dmy(m.nowStr)}, ${hm(m.nowStr)} WIB<br>Sumber: myWaschen_prod (akses baca saja) · Dokumen internal</div></div>
<div class="cover-r"><h3>Sekilas</h3><div class="kv">
<div><div class="big">${rp(s.total)}</div><div class="lbl">total nilai nota</div></div>
<div><div class="big">${s.nota}</div><div class="lbl">nota WL dibuat</div></div>
<div><div class="big">${s.kasir}</div><div class="lbl">kasir membuat nota</div></div>
<div><div class="big">${s.outlet}</div><div class="lbl">dari 5 outlet ikut trial</div></div>
<div><div class="big">${diproses}</div><div class="lbl">nota sudah diproses produksi</div></div>
<div><div class="big">${s.lunas}</div><div class="lbl">lunas</div></div>
<div><div class="big">${s.outst + s.dp}</div><div class="lbl">belum lunas (${s.outst} outstanding${s.dp ? ' · ' + s.dp + ' DP' : ''})</div></div></div>
<h3>Isi laporan</h3><div class="toc"><b>1</b> Ringkasan<br><b>2</b> Outlet &amp; kasir<br><b>3</b> Waktu, layanan &amp; pembayaran<br><b>4</b> Daftar nota<br><b>5</b> Detail per nota<br><b>A</b> Shift kasir<br><b>B</b> Aktivitas produksi<br><b>C</b> Catatan metode</div></div></div>`;
}

function secHead(n, t, s) { return `<div class="sec-t"><span class="n">${n}</span><h2>${esc(t)}</h2></div><p class="sec-s">${esc(s)}</p>`; }

function perluDicek(m, scope) {
  const a = m.anomalies; const li = [];
  if (scope === 'ringkasan') {
    if (a.dobel.length) li.push(`<b>${a.dobel.length} nota bertotal dobel</b> (grand total = 2 × subtotal − diskon, seharusnya subtotal + biaya kecepatan − diskon): ${a.dobel.map((n) => `<span class="mono">${esc(n.order_no)}</span> (${rp(n.grand_total)} vs ${rp(m.rumus(n))})`).join(', ')}. Selisih ${rp(a.selisihDobel)}; total menurut rumus ${rp(m.totalRumus)}, total tercatat ${rp(m.summary.total)}. Laporan memakai nilai database apa adanya.`);
    if (a.refundPending.length) li.push(`<b>${a.refundPending.length} pengajuan refund Pending</b>: ${a.refundPending.map((r) => `<span class="mono">${esc(r.order_no)}</span> ${rp(r.amount)} (${esc(r.reason)})`).join('; ')}.`);
    if (a.hapus.length) li.push(`<b>${a.hapus.length} nota diajukan hapus</b>: ${a.hapus.map((n) => `<span class="mono">${esc(n.order_no)}</span>`).join(', ')}. Tetap dihitung di laporan.`);
    if (a.antar.length) li.push(`<b>${a.antar.length} nota memakai pengantaran</b>: ${a.antar.map((n) => `<span class="mono">${esc(n.order_no)}</span>`).join(', ')}.`);
    if (a.tanpaProgres.length) li.push(`<b>Status produksi tidak sinkron</b>: ${a.tanpaProgres.map((i) => `item "${esc(i.service_name)}" berstatus ${esc(i.item_work_status)} tetapi tidak ada catatan tahap tersebut di tr_item_progress`).join('; ')}.`);
    if (m.pipeline.Dibatalkan) li.push(`<b>${m.pipeline.Dibatalkan} item berstatus Dibatalkan</b> tetap dihitung di jumlah baris item dan total.`);
    if (m.summary.lewat) li.push(`<b>${m.summary.lewat} nota sudah melewati estimasi selesai</b> padahal item belum selesai; perlu dipastikan apakah cucian sudah diproses tapi belum dicatat di aplikasi.`);
  } else {
    for (const s of a.shiftBeda) li.push(`Shift #${s.id} (${esc(s.outlet_name)}, ${esc(s.kasir)}): omzet sistem ${rp(s.system_cash_revenue)}, omzet dilaporkan ${rp(s.declared_revenue)}, selisih tercatat ${rp(s.difference)}.`);
    for (const s of a.shiftBuka) li.push(`Shift #${s.id} (${esc(s.outlet_name)}, ${esc(s.kasir)}) dibuka ${esc(dtl(s.opened_at))} dan masih berstatus Open.`);
    for (const s of a.shiftAlasan) li.push(`Shift #${s.id} dibuka dengan alasan selisih "${esc(s.open_imbalance_reason)}".`);
    li.push('Omzet sistem pada shift mencakup semua pembayaran di shift itu, termasuk pelunasan nota lama, sehingga tidak selalu sama dengan nilai nota WL.');
  }
  return li.length ? `<div class="box ${scope === 'ringkasan' && a.dobel.length ? 'red' : ''}"><h3>Perlu dicek</h3><ul>${li.map((x) => `<li>${x}</li>`).join('')}</ul></div>` : '';
}

function ringkasan(m) {
  const s = m.summary; const a = m.anomalies; const p = m.pipeline;
  const aktif = s.item - p.Antrean - p.Dibatalkan;
  const lain = [];
  lain.push(a.susulan.length ? `${a.susulan.length} pelunasan susulan` : 'tidak ada pelunasan susulan');
  lain.push(a.refundPending.length ? `${a.refundPending.length} refund (Pending)` : 'tidak ada refund');
  lain.push(a.deposit.length ? `${a.deposit.length} nota deposit` : 'tidak ada deposit');
  lain.push(a.hapus.length ? `${a.hapus.length} pengajuan hapus nota` : 'tidak ada pengajuan hapus nota');
  lain.push(a.antar.length ? `${a.antar.length} pengantaran kurir` : 'tidak ada pengantaran kurir');
  lain.push(a.alih.length ? `${a.alih.length} item dialihkan ke outlet produksi lain` : 'tidak ada pengalihan item ke outlet produksi lain');
  const prodMsg = aktif <= 0 ? 'Tim produksi belum mengerjakan satu pun nota WL' : `Produksi baru menyentuh ${aktif} dari ${s.item} item`;
  return `<div class="pb">${secHead(1, 'Ringkasan', 'Gambaran singkat hasil trial POS dari nota WL')}
<div class="cards">
<div class="card"><div class="t">Nota WL</div><div class="v">${s.nota}</div><div class="d">Kiloan ${s.kiloan} · Satuan ${s.satuan} · Campuran ${s.campuran}</div></div>
<div class="card"><div class="t">Baris item</div><div class="v">${s.item}</div><div class="d">rata-rata ${qty(s.avgItem)} item per nota</div></div>
<div class="card"><div class="t">Total nilai nota</div><div class="v">${rp(s.total)}</div><div class="d">rata-rata ${rp(s.avgRp)} per nota</div></div>
<div class="card"><div class="t">Outlet / kasir</div><div class="v">${s.outlet} / ${s.kasir}</div><div class="d">outlet dan kasir yang membuat nota WL</div></div>
<div class="card a"><div class="t">Lewat estimasi selesai</div><div class="v">${s.lewat}</div><div class="d">per tanggal laporan</div></div>
<div class="card"><div class="t">Pengerjaan produksi</div><div class="v">${s.produksiWL}</div><div class="d">pada nota WL</div></div>
<div class="card g"><div class="t">Sudah dibayar</div><div class="v">${rp(s.sudahDibayar)}</div><div class="d">${s.lunas} nota lunas${s.dp ? ' + ' + s.dp + ' DP' : ''} saat nota dibuat</div></div>
<div class="card r"><div class="t">Belum dibayar</div><div class="v">${rp(s.belumDibayar)}</div><div class="d">${s.outst} nota outstanding${s.dp ? ' + sisa ' + s.dp + ' DP' : ''}</div></div>
</div>
<p style="font-weight:700;color:#12324a;margin-bottom:1mm">${esc(prodMsg)}</p>
<p class="mut" style="margin-bottom:3mm">${p.Antrean} dari ${s.item} item masih berstatus Antrean${p.Dibatalkan ? `, ${p.Dibatalkan} Dibatalkan` : ''}${p.Pencucian ? `, ${p.Pencucian} Pencucian` : ''}. Pengerjaan di aplikasi produksi (Waschen Mobile) pada nota WL: ${s.produksiWL} catatan${s.produksiSmartlink ? `; ${s.produksiSmartlink} untuk nota lama Smartlink (lihat Lampiran B)` : ''}.</p>
<div class="h3">Alur produksi nota WL saat ini (jumlah item per tahap)</div>${chartPipeline(p, m.STAGES)}
<p class="mut" style="margin-bottom:2mm">Hal lain: ${lain.join(', ')}.</p>
${perluDicek(m, 'ringkasan')}</div>`;
}

function outletKasir(m) {
  const po = m.perOutlet;
  const kasirCell = (k) => k.hari.map((h) => `${esc(hdm(h.tgl))}: ${h.first}-${h.last} (${h.nota} nota)`).join('<br>');
  return `<div class="pb">${secHead(2, 'Outlet & kasir', 'Siapa yang membuat nota, di outlet mana, dan berapa nilainya')}
<div class="two"><div><div class="h3">Jumlah nota per outlet</div>${chartBar(po.map((o) => ({ label: o.outlet, value: o.nota })), { w: 440, fmt: (v) => v + ' nota' })}</div>
<div><div class="h3">Nilai nota per outlet</div>${chartBar(po.map((o) => ({ label: o.outlet, value: o.total })), { w: 440, color: '#12324a', fmt: (v) => rpS(v) })}
<p class="mut" style="font-size:7.5pt">${po.map((o) => `${esc(o.kode)}: dibayar ${rpS(o.dibayar)} · belum ${rpS(o.belum)}`).join(' &nbsp;|&nbsp; ')}</p></div></div>
<table><thead>${th(['Outlet', 'Kasir pembuat nota', ['Nota', 'r'], ['Item', 'r'], 'Nota pertama', 'Nota terakhir', ['Total nilai', 'r'], ['Dibayar', 'r'], ['Outstanding', 'r']])}</thead><tbody>
${po.map((o) => `<tr><td>${esc(o.outlet)} (${o.kode})</td><td>${o.kasir.length ? esc(o.kasir.join(', ')) : '<span class="mut">tidak ada nota WL</span>'}</td><td class="r">${o.nota}</td><td class="r">${o.item}</td><td>${o.first ? esc(dtl(o.first)) : '–'}</td><td>${o.last ? esc(dtl(o.last)) : '–'}</td><td class="r">${rp(o.total)}</td><td class="r">${rp(o.dibayar)}</td><td class="r">${rp(o.belum)}</td></tr>`).join('')}
</tbody><tfoot><tr><td>Total</td><td></td><td class="r">${m.summary.nota}</td><td class="r">${m.summary.item}</td><td></td><td></td><td class="r">${rp(m.summary.total)}</td><td class="r">${rp(m.summary.sudahDibayar)}</td><td class="r">${rp(m.summary.belumDibayar)}</td></tr></tfoot></table></div>
<div class="pb">${secHead(2, 'Outlet & kasir (lanjutan)', 'Rincian per kasir yang membuat nota')}
<div class="h3">Jumlah nota per kasir</div>${chartBar(m.perKasir.map((k) => ({ label: k.nama, value: k.nota })), { w: 520, fmt: (v) => v + ' nota' })}
<div class="h3">Rincian kasir &amp; jam kerja di POS (nota pertama – terakhir per hari)</div>
<table><thead>${th(['Kasir', 'ID karyawan', 'Outlet', ['Nota', 'r'], ['Lunas', 'r'], ['Belum lunas', 'r'], ['Total nilai', 'r'], 'Jam kerja per hari'])}</thead><tbody>
${m.perKasir.map((k) => `<tr><td>${esc(k.nama)}</td><td>${k.id}</td><td>${esc(k.outlet)}</td><td class="r">${k.nota}</td><td class="r">${k.lunas}</td><td class="r">${k.outst}</td><td class="r">${rp(k.total)}</td><td>${kasirCell(k)}</td></tr>`).join('')}
</tbody></table></div>`;
}

function waktuLayananBayar(m) {
  const s = m.summary; const sel = m.anomalies.selisihDobel;
  const rumusTxt = `Subtotal item ${rp(s.subtotal)} + biaya kecepatan ${rp(s.speed)} − diskon ${rp(s.diskon)} = ${rp(m.totalRumus)}` +
    (sel ? `; grand total tercatat ${rp(s.total)} (selisih ${rp(sel)} dari ${m.anomalies.dobel.length} nota bertotal dobel)` : ` = grand total ${rp(s.total)}`) + '.';
  const sumQty = m.perLayanan.reduce((x, l) => x + l.baris, 0);
  return `<div class="pb">${secHead(3, 'Waktu, layanan & pembayaran', 'Kapan nota dibuat, apa yang dicuci, dan bagaimana pelanggan membayar')}
<div class="two"><div><div class="h3">Nota per hari</div>${chartCol(m.perHari.map((h) => ({ label: hari(h.tgl) + ' ' + dm(h.tgl), value: h.nota, sub: h.total ? rpS(h.total) : '' })), { w: 440 })}</div>
<div><div class="h3">Nota per jam (semua hari)</div>${chartCol(m.perJam.map((j) => ({ label: String(j.jam).padStart(2, '0'), value: j.nota })), { w: 440, color: '#0f8b8d' })}</div></div>
<div class="h3">Metode pembayaran</div>
<table><thead>${th(['Status', 'Metode pembayaran', ['Nota', 'r'], ['Nilai', 'r'], 'Outlet'])}</thead><tbody>
${m.perMetode.map((x) => `<tr><td>${statusTag(x.status)}</td><td>${x.metode === '-' ? '-- (belum bayar)' : esc(x.metode)}</td><td class="r">${x.nota}</td><td class="r">${x.status === 'Outstanding' ? rp(x.nilai) : rp(x.nilai)}${x.status === 'DP' ? ' <span class="mut">(dibayar)</span>' : ''}</td><td>${esc(x.outlets.join(', '))}</td></tr>`).join('')}
</tbody></table></div>
<div class="pb">${secHead(3, 'Waktu, layanan & pembayaran (lanjutan)', 'Item / layanan yang dipesan, diurutkan dari nilai terbesar')}
<table><thead>${th(['Layanan', 'Satuan', ['Baris', 'r'], ['Total qty', 'r'], ['Harga', 'r'], ['Subtotal', 'r']])}</thead><tbody>
${m.perLayanan.map((l) => `<tr><td>${esc(l.layanan)}</td><td>${esc(l.satuan)}</td><td class="r">${l.baris}</td><td class="r">${qty(l.qty)}</td><td class="r">${l.harga.map(rp).join(' / ')}</td><td class="r">${rp(l.subtotal)}</td></tr>`).join('')}
</tbody><tfoot><tr><td>Total</td><td></td><td class="r">${sumQty}</td><td></td><td></td><td class="r">${rp(s.subtotal)}</td></tr></tfoot></table>
<p class="mut" style="margin-top:2mm">${rumusTxt}</p></div>`;
}

function daftarNota(m, groups) {
  return `<div class="pb">${secHead(4, 'Daftar nota', 'Seluruh nota WL, dikelompokkan per outlet')}` + groups.map(({ o, ns }) => `
<div class="og">${esc(o.outlet)} ${o.nota} nota · ${rp(o.total)}</div>${ns.length ? `<table><thead>${th(['#', 'No. nota', 'Dibuat', 'Kasir', 'Pelanggan', 'Jenis', ['Item', 'r'], 'Estimasi selesai', ['Total', 'r'], 'Pembayaran', 'Metode', 'Produksi', 'Catatan'])}</thead><tbody>
${ns.map((n) => `<tr><td>${n.no}</td><td class="mono">${esc(n.order_no)}</td><td>${esc(dtl(n.created_at))}</td><td>${esc(n.kasir)}</td><td>${esc(n.cust_name || '–')}</td><td>${esc(n.order_category)}</td><td class="r">${n.items.length}</td><td>${esc(dmh(n.estimated_finished_at))}${n.estimated_finished_at < m.nowStr && n.items.some((i) => !['Selesai', 'Dibatalkan'].includes(i.item_work_status)) ? ' ' + tag('lewat', 'a') : ''}</td><td class="r">${rp(n.grand_total)}</td><td>${statusTag(n.payment_status)}</td><td>${esc(n.payment_method === '-' ? '--' : n.payment_method)}</td><td>${esc(prodLabel(n))}</td><td>${flagsOf(m, n)}</td></tr>`).join('')}
</tbody></table>` : '<p class="mut">Tidak ada nota WL pada periode ini.</p>'}`).join('') + '</div>';
}

function detailNota(m, d, groups) {
  const payBy = {}; for (const p of d.payments) (payBy[p.transaction_id] ||= []).push(p);
  const logBy = {}; for (const l of d.statusLog) (logBy[l.transaction_id] ||= []).push(l);
  const nm = (id) => (d.roles[id] ? d.roles[id].name : id ? `ID ${id}` : '–');
  return `<div class="pb">${secHead(5, 'Detail per nota', 'Kartu lengkap setiap nota: siapa, kapan, item apa, bayar bagaimana, siapa yang memproses')}
<p class="mut" style="margin-bottom:3mm">Nomor telepon pelanggan disamarkan sebagian. Kolom "Merek / warna / bahan" berisi "-" bila kasir tidak mengisi.</p>` +
    groups.filter((g) => g.ns.length).map(({ o, ns }) => `<div class="og">Outlet ${esc(o.outlet)} · ${ns.length} nota</div>` + ns.map((n) => `
<div class="nc"><div class="nc-h"><span><b>#${n.no} ${esc(n.order_no)}</b> &nbsp; ${esc(n.outlet_name)} · ${esc(dtl(n.created_at))}</span><span>${statusTag(n.payment_status)} &nbsp; Produksi: ${esc(prodLabel(n))}</span></div>
<div class="nc-g">
<div><div class="l">Kasir pembuat</div><div class="x">${esc(n.kasir)} · shift #${esc(n.shift_number ?? '–')}</div></div>
<div><div class="l">Pelanggan</div><div class="x">${esc(n.cust_name || '–')} · ${esc(mask(n.cust_phone))}</div></div>
<div><div class="l">Jenis / berat / pcs</div><div class="x">${esc(n.order_category)} · ${qty(n.total_weight_kg)} kg · ${n.total_pcs} pcs</div></div>
<div><div class="l">Kecepatan / parfum</div><div class="x">${esc(n.speed_name || '–')} · ${esc(n.parfume_name || '–')}</div></div>
<div><div class="l">Estimasi selesai</div><div class="x">${esc(dtl(n.estimated_finished_at))}</div></div>
<div><div class="l">Grand total</div><div class="x">${rp(n.grand_total)} · diskon ${rp(n.discount_amount)}${Number(n.speed_surcharge) ? ' · kecepatan ' + rp(n.speed_surcharge) : ''}</div></div>
<div><div class="l">Dibayar / kembalian</div><div class="x">${rp(n.paid_amount)} / ${rp(n.change_amount)}</div></div>
<div><div class="l">Metode bayar</div><div class="x">${esc(n.payment_method === '-' ? '--' : n.payment_method)}</div></div></div>
<table><thead>${th(['Item / layanan', ['Qty', 'r'], ['Harga', 'r'], ['Subtotal', 'r'], 'Metode cuci', 'Setrika', 'Merek / warna / bahan / ukuran', 'Kondisi', 'Status'])}</thead><tbody>
${n.items.map((i) => `<tr><td>${esc(i.service_name)}</td><td class="r">${qty(i.qty)} ${esc(i.unit)}</td><td class="r">${rp(i.unit_price)}</td><td class="r">${rp(i.subtotal)}</td><td>${esc(i.method_name || '–')}</td><td>${i.requires_ironing ? 'Ya' : 'Tidak'}</td><td>${[i.brand, i.color, i.material, i.size].map((x) => esc(x || '-')).join(' / ')}</td><td>${esc(i.condition_notes || '-')}${i.has_finding ? ' ' + tag('temuan' + (i.finding_note ? ': ' + i.finding_note : ''), 'a') : ''}</td><td>${esc(i.item_work_status)}</td></tr>`).join('')}
</tbody></table>
<div class="nc-f">${flagsOf(m, n) ? flagsOf(m, n) + '<br>' : ''}<b>Pembayaran:</b> ${(payBy[n.id] || []).map((p) => `${esc(p.log_type)} ${rp(p.amount)}${p.payment_method && p.payment_method !== '-' ? ' (' + esc(p.payment_method) + ')' : ''} · ${esc(dmh(p.created_at))}`).join(' ; ') || '–'}<br>
<b>Riwayat status:</b> ${(logBy[n.id] || []).map((l) => `${esc(dmh(l.created_at))} ${esc(l.status)}${l.notes ? ' – ' + esc(l.notes) : ''} (${esc(nm(l.employee_id))})`).join(' ; ') || '–'}${n.delete_reason ? `<br><b>Alasan pengajuan hapus:</b> ${esc(n.delete_reason)}` : ''}${n.special_notes ? `<br><b>Catatan:</b> ${esc(n.special_notes)}` : ''}</div></div>`).join('')).join('') + '</div>';
}

function lampiranA(m) {
  return `<div class="pb">${secHead('A', 'Lampiran A · Shift kasir', 'Semua shift kasir yang dibuka pada periode laporan (outlet cakupan)')}
<table><thead>${th(['Outlet', 'Kasir', ['Shift', 'c'], 'Dibuka', 'Ditutup', 'Jenis', ['Kas awal', 'r'], ['Petty cash', 'r'], ['Omzet sistem', 'r'], ['Omzet dilaporkan', 'r'], ['Selisih', 'r'], 'Alasan selisih saat buka'])}</thead><tbody>
${m.shifts.length ? m.shifts.map((s) => `<tr><td>${esc(s.outlet_name)}</td><td>${esc(s.kasir)}</td><td class="c">#${s.shift_number} (id ${s.id})</td><td>${esc(dtl(s.opened_at))}</td><td>${s.closed_at ? esc(dtl(s.closed_at)) : tag('Masih buka', 'a')}</td><td>${esc(s.close_type || '–')}</td><td class="r">${rp(s.initial_cash)}</td><td class="r">${rp(s.initial_petty_cash)}</td><td class="r">${rp(s.system_cash_revenue)}</td><td class="r">${s.declared_revenue == null ? '–' : rp(s.declared_revenue)}</td><td class="r">${rp(s.difference)}</td><td>${esc(s.open_imbalance_reason || '-')}</td></tr>`).join('') : '<tr><td colspan="12" class="mut">Tidak ada shift pada periode ini.</td></tr>'}
</tbody></table>${perluDicek(m, 'shift')}</div>`;
}

function lampiranB(m) {
  const p = m.progress; const wl = p.filter((x) => x.source === 'POS').length;
  const byK = {}; for (const x of p) { const o = (byK[x.nama] ||= { nama: x.nama, role: x.role_used || '–', outlet: x.outlet_id, n: 0, tahap: new Set(), notas: new Set(), first: x.completed_at || x.created_at, last: x.completed_at || x.created_at }); o.n++; o.tahap.add(x.stage); o.notas.add(x.order_no); const t = x.completed_at || x.created_at; if (t < o.first) o.first = t; if (t > o.last) o.last = t; }
  const outletName = (id) => ({ 1: 'Raffles Hills', 2: 'Citra Gran', 3: 'Legenda', 4: 'Canadian', 5: 'Sentra Eropa' }[id] || id);
  return `<div class="pb">${secHead('B', 'Lampiran B · Aktivitas tim produksi', `Semua pengerjaan di aplikasi produksi (outlet cakupan) pada periode laporan — ${wl} terkait nota WL, ${p.length - wl} terkait nota lain`)}
${p.length ? `<table><thead>${th(['Karyawan', 'Peran', 'Outlet', ['Pengerjaan', 'r'], 'Tahap', ['Nota', 'r'], 'Pertama', 'Terakhir'])}</thead><tbody>
${Object.values(byK).map((k) => `<tr><td>${esc(k.nama)}</td><td>${esc(k.role)}</td><td>${esc(outletName(k.outlet))}</td><td class="r">${k.n}</td><td>${esc([...k.tahap].join(', '))}</td><td class="r">${k.notas.size}</td><td>${esc(dtl(k.first))}</td><td>${esc(dtl(k.last))}</td></tr>`).join('')}</tbody></table>
<div class="h3">Rincian pengerjaan</div><table><thead>${th(['Waktu selesai', 'Karyawan', 'Tahap', 'Outlet', 'No. nota', 'Sumber nota', 'Item', 'QC', ['Foto', 'r']])}</thead><tbody>
${p.map((x) => `<tr><td>${esc(dtl(x.completed_at || x.created_at))}</td><td>${esc(x.nama)}</td><td>${esc(x.stage)}</td><td>${esc(outletName(x.outlet_id))}</td><td class="mono">${esc(x.order_no)}</td><td>${x.source === 'POS' ? 'POS (WL)' : esc(x.source)}</td><td>${esc(x.service_name || '–')}</td><td>${esc(x.qc_status || '–')}</td><td class="r">${x.photos}</td></tr>`).join('')}</tbody></table>`
    : '<p class="mut">Tidak ada pengerjaan produksi tercatat pada periode ini.</p>'}
${m.anomalies.tanpaProgres.length ? `<div class="box"><h3>Perlu dicek</h3><ul>${m.anomalies.tanpaProgres.map((i) => `<li>Item "${esc(i.service_name)}" (nota ${esc((m.notas.find((n) => n.id === i.transaction_id) || {}).order_no)}) berstatus ${esc(i.item_work_status)}, tetapi tidak ada catatan tahap tersebut di tr_item_progress.</li>`).join('')}</ul></div>` : ''}</div>`;
}

function lampiranC(m) {
  return `<div class="pb">${secHead('C', 'Catatan metode', 'Cara data diambil dan dihitung')}
<div class="box blue"><ul>
<li><b>Cakupan:</b> tabel tr_transaction dengan nomor nota diawali WL, sumber POS, outlet Raffles Hills, Legenda, Canadian, Sentra Eropa, Citra Gran (Event Haji dan Drop Point tidak diikutkan), dibuat ${esc(dtl(m.periodStart))} s.d. ${esc(dtl(m.periodEnd))}. Data ditarik ${dmy(m.nowStr)} ${hm(m.nowStr)} WIB.</li>
<li>Nota lama dari Smartlink yang kebetulan juga berawalan WL tidak diikutkan.</li>
<li>Item dari tr_transaction_detail; pembayaran dari tr_payment_log; status dari tr_transaction_status_log; produksi dari tr_item_progress; shift dari tr_cashier_shift; refund dari tr_transaction_refund. Nama karyawan dari mst_role.</li>
<li><b>Sudah dibayar</b> = grand total untuk nota Lunas + uang muka untuk nota DP. <b>Belum dibayar</b> = grand total − sudah dibayar (Outstanding dihitung penuh, DP dihitung sisanya).</li>
<li>Angka total memakai nilai grand_total di database apa adanya. Nota yang grand_total-nya tidak sama dengan subtotal + biaya kecepatan − diskon ditandai "Total dobel" dan dirinci di bagian Ringkasan.</li>
<li>Nota yang diajukan hapus, nota dengan refund Pending, dan item Dibatalkan tetap dihitung dan diberi label.</li>
<li>Lewat estimasi = estimasi selesai sebelum waktu penarikan data dan masih ada item yang belum Selesai/Dibatalkan.</li>
<li>Data dibaca langsung dari database myWaschen_prod dengan sesi READ ONLY — tidak ada data yang diubah.</li></ul></div></div>`;
}

function render(m, d) {
  const css = fs.readFileSync(path.join(__dirname, 'report.css'), 'utf8')
    .replace('var(--hdr-right)', JSON.stringify(`Nota WL · ${periodeTxt(m)}`));
  const groups = orderedNotas(m);
  return `<!doctype html><html lang="id"><head><meta charset="utf-8"><title>Laporan Trial POS My Waschen</title><style>${css}</style></head><body>` +
    [cover(m), ringkasan(m), outletKasir(m), waktuLayananBayar(m), daftarNota(m, groups), detailNota(m, d, groups), lampiranA(m), lampiranB(m), lampiranC(m)].join('') + '</body></html>';
}

module.exports = { render, chartBar, chartCol, chartPipeline, cover, ringkasan, outletKasir, waktuLayananBayar, daftarNota, detailNota, lampiranA, lampiranB, lampiranC };
