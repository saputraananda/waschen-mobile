// Konfigurasi laporan Trial POS My Waschen. Semua akses DB: SELECT saja, sesi READ ONLY.
const path = require('path');
const ROOT = path.resolve(__dirname, '..', '..');
require(path.join(ROOT, 'node_modules', 'dotenv')).config({ path: path.join(ROOT, '.env') });
const mysql = require(path.join(ROOT, 'node_modules', 'mysql2', 'promise'));

// Argumen opsional: --start YYYY-MM-DD --end YYYY-MM-DD --out nama.pdf (mode kontrol 12-14 Nov memakai ini)
const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i > -1 ? process.argv[i + 1] : d; };

const START = arg('start', '2026-11-15');
const END = arg('end', '2026-11-18');

module.exports = {
  ROOT,
  PERIOD_START: `${START} 00:00:00`,
  PERIOD_END: `${END} 23:59:59`,
  OUTLET_IDS: [1, 2, 3, 4, 5],
  OUTLET_ORDER: ['Raffles Hills', 'Legenda', 'Canadian', 'Sentra Eropa', 'Citra Gran'],
  DB_NAME: 'myWaschen_prod',
  HTML_FILE: path.join(ROOT, 'build', 'laporan.html'),
  OUT_PDF: path.join(ROOT, arg('out', 'Laporan_Trial_POS_My_Waschen_15-18_Nov_2026.pdf')),
  EDGE_PATH: 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  async connect() {
    const c = await mysql.createConnection({
      host: process.env.DB_HOST_MY_WASCHEN, port: +process.env.DB_PORT_MY_WASCHEN,
      user: process.env.DB_USER_MY_WASCHEN, password: process.env.DB_PASS_MY_WASCHEN,
      database: 'myWaschen_prod', dateStrings: true,
    });
    await c.query('SET SESSION TRANSACTION READ ONLY'); // MySQL menolak tulis apa pun di sesi ini
    return c;
  },
};
