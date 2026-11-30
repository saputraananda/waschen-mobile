// Jalankan: node scripts/laporan-trial-pos/generate.cjs [--start YYYY-MM-DD --end YYYY-MM-DD --out file.pdf]
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const cfg = require('./config.cjs');
const q = require('./queries.cjs');
const { compute } = require('./metrics.cjs');
const { render } = require('./render.cjs');

const wibNow = () => {
  const p = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jakarta', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).formatToParts(new Date());
  const g = (t) => p.find((x) => x.type === t).value;
  return `${g('year')}-${g('month')}-${g('day')} ${g('hour')}:${g('minute')}:${g('second')}`;
};

(async () => {
  const c = await cfg.connect();
  const data = await q.getAll(c);
  await c.end();
  const m = compute(data, wibNow(), cfg.PERIOD_START, cfg.PERIOD_END);
  fs.mkdirSync(path.dirname(cfg.HTML_FILE), { recursive: true });
  fs.writeFileSync(cfg.HTML_FILE, render(m, data), 'utf8');
  const strip = (x) => JSON.parse(JSON.stringify(x, (k, v) => (k === 'items' || k === 'rumus' ? undefined : v)));
  fs.writeFileSync(path.join(path.dirname(cfg.HTML_FILE), 'metrics.json'), JSON.stringify({ summary: m.summary, pipeline: m.pipeline, perOutlet: strip(m.perOutlet), perKasir: strip(m.perKasir), perHari: m.perHari, perMetode: strip(m.perMetode), totalRumus: m.totalRumus, nota: m.notas.map((n) => n.order_no), period: [cfg.PERIOD_START, cfg.PERIOD_END], out: cfg.OUT_PDF }, null, 1));
  if (fs.existsSync(cfg.OUT_PDF)) fs.unlinkSync(cfg.OUT_PDF);
  const url = 'file:///' + cfg.HTML_FILE.replace(/\\/g, '/').replace(/ /g, '%20');
  execFileSync(cfg.EDGE_PATH, ['--headless=new', '--disable-gpu', '--no-pdf-header-footer', `--print-to-pdf=${cfg.OUT_PDF}`, url], { stdio: 'pipe', timeout: 120000 });
  console.log('PDF:', cfg.OUT_PDF, fs.statSync(cfg.OUT_PDF).size, 'bytes;', m.notas.length, 'nota');
})().catch((e) => { console.error('ERR', e.stack || e.message); process.exit(1); });
