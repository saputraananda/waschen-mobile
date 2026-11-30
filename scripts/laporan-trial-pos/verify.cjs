// Jalankan: node scripts/laporan-trial-pos/verify.cjs [--ref]
// Membaca build/metrics.json + teks PDF (pdftotext). --ref: bandingkan dengan angka PDF acuan 12-14 Nov.
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const ROOT = path.resolve(__dirname, '..', '..');
const M = JSON.parse(fs.readFileSync(path.join(ROOT, 'build', 'metrics.json'), 'utf8'));
const PDFTOTEXT = 'C:\\Program Files\\Git\\mingw64\\bin\\pdftotext.exe';
const txt = execFileSync(PDFTOTEXT, ['-enc', 'UTF-8', '-layout', M.out, '-'], { maxBuffer: 1 << 26 }).toString('utf8');
const n0 = (x) => Math.round(x).toString().replace(/\B(?=(\d{3})+(?!\d))/g, '.');
const res = [];
const check = (name, ok, info = '') => res.push({ name, ok: !!ok, info });
const s = M.summary;

// 1. angka utama muncul di PDF
check('total nilai tercetak', txt.includes('Rp ' + n0(s.total)), 'Rp ' + n0(s.total));
check('jumlah nota di sampul', new RegExp(`${s.nota}\\s*nota WL dibuat`).test(txt) || txt.includes(`${s.nota} nota WL dibuat`));
check('sudah dibayar tercetak', txt.includes('Rp ' + n0(s.sudahDibayar)));
check('belum dibayar tercetak', txt.includes('Rp ' + n0(s.belumDibayar)));
for (const o of M.perOutlet) check(`outlet ${o.outlet}: ${o.nota} nota`, txt.includes(`${o.outlet} ${o.nota} nota`));
// 2. konsistensi internal
check('perOutlet menjumlah ke total nota', M.perOutlet.reduce((a, o) => a + o.nota, 0) === s.nota);
check('perHari menjumlah ke total nota', M.perHari.reduce((a, h) => a + h.nota, 0) === s.nota);
check('perKasir menjumlah ke total nota', M.perKasir.reduce((a, k) => a + k.nota, 0) === s.nota);
check('perMetode menjumlah ke total nota', M.perMetode.reduce((a, x) => a + x.nota, 0) === s.nota);
check('lunas + outstanding + dp = nota', s.lunas + s.outst + s.dp === s.nota);
// 3. daftar nota = kartu detail = jumlah nota
const cards = (txt.match(/#\d+ WL[A-Z]+\d+/g) || []);
check(`kartu detail = ${s.nota}`, new Set(cards).size === s.nota, `ditemukan ${new Set(cards).size}`);
const missing = M.nota.filter((no) => (txt.split(no).length - 1) < 2);
check('tiap nomor nota muncul di Daftar dan Detail', missing.length === 0, missing.join(','));
// 4. kebersihan
check('tidak ada Event Haji / Drop Point sebagai data', !/(WLHJ|WLDP)\d+/.test(txt));
check('tidak ada U+FFFD', !txt.includes('\uFFFD'));
const pages = [...txt.matchAll(/Halaman (\d+)/g)].map((x) => +x[1]);
check('nomor halaman berurutan 2..N', pages.length > 0 && pages.every((p, i) => p === i + 2), `1..${pages.length + 1}`);

// 5. mode kontrol vs PDF acuan 12-14 Nov
if (process.argv.includes('--ref')) {
  const ref = { nota: 44, item: 69, total: 4114250, lunas: 29, outst: 15, kiloan: 13, satuan: 24, campuran: 7, kasir: 9, outlet: 5, sudahDibayar: 2896650, belumDibayar: 1217600, subtotal: 3677250, diskon: 62000, speed: 0 };
  for (const [k, v] of Object.entries(ref)) check(`ref ${k} = ${v}`, s[k] === v, `dapat ${s[k]}`);
  const po = Object.fromEntries(M.perOutlet.map((o) => [o.outlet, o.nota]));
  check('ref per outlet CG20 LEG7 CAN7 RH5 SE5', po['Citra Gran'] === 20 && po.Legenda === 7 && po.Canadian === 7 && po['Raffles Hills'] === 5 && po['Sentra Eropa'] === 5, JSON.stringify(po));
  check('ref hari 12/13/14 = 2/37/5', M.perHari.map((h) => h.nota).join('/') === '2/37/5', M.perHari.map((h) => h.nota).join('/'));
}

let bad = 0;
for (const r of res) { if (!r.ok) bad++; console.log((r.ok ? 'OK   ' : 'GAGAL'), r.name, r.info ? '— ' + r.info : ''); }
console.log(bad ? `\n${bad} cek GAGAL` : '\nSemua cek lulus');
process.exit(bad ? 1 : 0);
