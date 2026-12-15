/**
 * PPIC Gondowangi — penghubung website <-> Google Sheet "MRP PPIC GTK" (PROJECT 2: MRP)
 *
 * Dipasang di: MRP PPIC GTK → Extensions → Apps Script (terpisah dari Apps Script MONITORING PO).
 * - doGet  : website membaca BOM, master material, dan PEMBAGIAN_WEEK dari DATABASE PPIC GTK,
 *            serta isi tab perencanaan di file ini (SKU_MRP, RENCANA_PRODUKSI, STOK, STOK_GANTUNG, STOK_KOREKSI,
 *            INCOMING_MANUAL, KONFIRMASI_PRODUKSI, PC_CP_MO, LOG_MRP).
 * - doPost : simpan rencana produksi, parameter SKU, upload stok, koreksi stok, dan incoming manual
 *            dari website. Semua dilindungi PIN.
 *
 * PIN diatur di: Project Settings → Script Properties → UPLOAD_PIN (boleh sama dengan PIN MONITORING PO).
 * Pemasangan pertama: Deploy → New deployment → Web app → Execute as: Me, Who has access: Anyone → Deploy,
 *                     lalu kirim alamat Web app (…/exec) untuk dipasang di website.
 * Setelah kode diganti: Deploy → Manage deployments → Edit (ikon pensil) → Version: New version → Deploy.
 */

const MRP_CONFIG = {
  DATABASE_ID: '1Qp8FkQXPLtV89e9NBoIMY5oLY6_DXLzQEr3HemkHI6g', // DATABASE PPIC GTK
  MASTER_SHEET: 'MASTER_MATERIAL',
  BOM_SHEET: 'BOM_LIST',
  BOM_DETAIL_SHEET: 'BOM_DETAIL',
  WEEK_SHEET: 'PEMBAGIAN_WEEK',
  // Tab di file MRP ini
  SKU_SHEET: 'SKU_MRP',
  PLAN_SHEET: 'RENCANA_PRODUKSI',
  MONTH_SHEET: 'PLAN_BULAN',
  STOCK_SHEET: 'STOK',
  GANTUNG_SHEET: 'STOK_GANTUNG',
  ADJ_SHEET: 'STOK_KOREKSI',
  INC_SHEET: 'INCOMING_MANUAL',
  LOG_SHEET: 'LOG_MRP',
  KONF_SHEET: 'KONFIRMASI_PRODUKSI',
  CONS_SHEET: 'PC_CP_MO',
  INCK_SHEET: 'KONFIRMASI_INCOMING',
  RAKITAN_SHEET: 'BOM_RAKITAN',
  PAKAI_SHEET: 'BOM_RAKITAN_PAKAI',
  KURANG_SHEET: 'PENGURANGAN_MANUAL',
  SUBS_SHEET: 'MATERIAL_PENGGANTI',
  RMSUB_SHEET: 'PENGGANTI_RM',
  DISC_SHEET: 'MATERIAL_DISCONTINUED',
  LT_SHEET: 'MATERIAL_LT',
  CALC_SHEET: 'PENGATURAN_HITUNG',
  GABUNG_SHEET: 'SO_GABUNG_KODE',
};

// Judul kolom tiap tab + kolom yang harus berformat teks (supaya "01" / "2026-11" tidak diubah Google Sheet)
const MRP_HEAD = {
  // Tanggal hitung & bulan aktif untuk semua perhitungan kebutuhan (Formulir PR, Proyeksi Stok, Suggest). Kosong = otomatis.
  PENGATURAN_HITUNG: { head: ['TANGGAL HITUNG', 'BULAN AKTIF', 'DIUBAH'], text: [1, 2, 3] },
  // SO kode lama yang dijumlah ke kode baru (Control Material: rata-rata Sell In & forecast)
  SO_GABUNG_KODE: { head: ['KODE LAMA', 'KODE BARU', 'CATATAN', 'DIUBAH'], text: [1, 2, 3, 4] },
  SKU_MRP: { head: ['KODE', 'NAMA', 'JENIS', 'BOM ID AKTIF', 'UKURAN BATCH (KG)', 'AKTIF', 'CATATAN', 'DIUBAH'], text: [1, 2, 3, 4, 5, 6, 7, 8] },
  RENCANA_PRODUKSI: { head: ['BULAN', 'WEEK', 'KODE', 'QTY KG', 'BOM ID', 'SUMBER', 'DIUBAH'], text: [1, 2, 3, 5, 6, 7] },
  // Plan satu bulan per SKU (kg; pcs untuk Banded/2in1/KIT). Hanya pembanding: hitungan kebutuhan tetap dari plan per week.
  PLAN_BULAN: { head: ['BULAN', 'KODE', 'QTY', 'SUMBER', 'DIUBAH'], text: [1, 2, 4, 5] },
  STOK: { head: ['TANGGAL STOK', 'KODE', 'NAMA', 'QTY', 'UoM', 'SUMBER', 'CATATAN'], text: [1, 2, 3, 5, 6, 7] },
  // Stok Gantung: stok yang ada tetapi tidak bisa dipakai (diupload sendiri). Stok Tersedia = Stok Awal − Stok Gantung.
  STOK_GANTUNG: { head: ['TANGGAL', 'KODE', 'NAMA', 'QTY', 'UoM', 'SUMBER', 'CATATAN'], text: [1, 2, 3, 5, 6, 7] },
  STOK_KOREKSI: { head: ['ID', 'TANGGAL', 'KODE', 'QTY (+/-)', 'ALASAN', 'DIBUAT'], text: [1, 2, 3, 5, 6] },
  INCOMING_MANUAL: { head: ['ID', 'BULAN', 'WEEK', 'KODE', 'QTY (+/-)', 'KETERANGAN', 'DIBUAT'], text: [1, 2, 3, 4, 6, 7] },
  LOG_MRP: { head: ['WAKTU', 'AKSI', 'RINGKASAN'], text: [1, 2, 3] },
  // Konfirmasi Produksi: satu baris = satu MO Odoo (dari LIST_MO). BOM ID & konversi kg dikunci saat disimpan.
  KONFIRMASI_PRODUKSI: { head: ['NO MO', 'KODE', 'NAMA PRODUK', 'QTY', 'UoM', 'BOM ID', 'KONVERSI KG', 'BULAN', 'WEEK', 'KODE EKSTRAK', 'KEBUTUHAN EKSTRAK KG', 'MO EKSTRAK', 'CATATAN', 'DIUBAH', 'TANGGAL PRODUKSI'], text: [1, 2, 3, 5, 6, 8, 9, 10, 12, 13, 14, 15] },
  // PC (Products to Consume) & CP (Consumed Products) per MO dari Odoo. Baris tanpa KODE MATERIAL = penanda MO ada di file tapi kosong.
  // Daftar produk rakitan (Banded / 2in1 / KIT) yang dikelola di menu "BoM Banded/2in1/KIT". BOM ID kosong = BOM pertama di DATABASE.
  BOM_RAKITAN: { head: ['KODE', 'BOM ID', 'AKTIF', 'CATATAN', 'DIUBAH'], text: [1, 2, 3, 4, 5] },
  // Pengurangan stok manual (ADD / FOH / RS) per permintaan; week dihitung dari TANGGAL di website
  PENGURANGAN_MANUAL: { head: ['ID', 'TANGGAL', 'KODE', 'QTY', 'KETERANGAN', 'DIBUAT'], text: [1, 2, 3, 5, 6] },
  // Material yang DIGUNAKAN per produk rakitan (hanya yang "Y" disimpan; tidak ada baris = Tidak digunakan).
  // SUMBER = kode FG asal material (dipecah lewat BoM FG) atau RAKITAN untuk kemasan langsung di BoM rakitan.
  BOM_RAKITAN_PAKAI: { head: ['KODE RAKITAN', 'SUMBER', 'KODE MATERIAL', 'DIGUNAKAN', 'DIUBAH'], text: [1, 2, 3, 4, 5] },
  // Konfirmasi incoming: jadwal kirim PO (Monitoring PO) yang dikonfirmasi datang → Incoming di Proyeksi Stok. Kunci = NO PO + KODE + JADWAL KE.
  // BULAN/WEEK DATANG = perkiraan week barang datang yang dipilih saat konfirmasi (kosong = ikut tanggal jadwal PO)
  KONFIRMASI_INCOMING: { head: ['NO PO', 'KODE', 'JADWAL KE', 'QTY', 'TGL JADWAL SAAT KONFIRMASI', 'CATATAN', 'DIUBAH', 'BULAN DATANG', 'WEEK DATANG', 'TANGGAL DATANG'], text: [1, 2, 3, 5, 6, 7, 8, 9, 10] },
  // Material pengganti (RM / PM): hanya untuk perhitungan PR. Kebutuhan, stok, dan OS PO LAMA + BARU digabung; PR diusulkan untuk BARU.
  // Pengganti RM per SKU: formula RM disesuaikan (List Adjustment). BARIS = JSON [{c: kode, o: takaran lama, n: takaran baru per 1.000 kg, m: 'H' habiskan dulu / 'F' ikut pergantian formula / 'L' langsung mulai hari ini}]
  // Material discontinued: tidak bisa dibuka PR lagi (stok & PO yang ada tetap dihitung)
  MATERIAL_DISCONTINUED: { head: ['KODE', 'CATATAN', 'DIUBAH'], text: [1, 2, 3] },
  PENGGANTI_RM: { head: ['SKU', 'BOM ACUAN', 'AKTIF', 'BARIS', 'CATATAN', 'DIUBAH', 'KELOMPOK', 'IKUT L6M'], text: [1, 2, 3, 4, 5, 6, 7, 8] },
  MATERIAL_PENGGANTI: { head: ['LAMA', 'BARU', 'PAKAI STOK LAMA', 'AKTIF', 'CATATAN', 'DIUBAH', 'SKU'], text: [1, 2, 3, 4, 5, 6, 7] },
  PC_CP_MO: { head: ['JENIS', 'NO MO', 'KODE SKU', 'KODE MATERIAL', 'NAMA MATERIAL', 'QTY', 'UoM', 'FILE', 'DIUBAH'], text: [1, 2, 3, 4, 5, 7, 8, 9] },
};

/* ================= Baca data ================= */

function doGet(e) {
  try {
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const tz = ss.getSpreadsheetTimeZone();
    // BOM, master, dan week dari DATABASE PPIC GTK jarang berubah: disimpan di cache Apps Script 10 menit.
    // Tombol "Muat ulang data" di website mengirim fresh=1 sehingga selalu dibaca langsung.
    const D = dbData_(tz, e && e.parameter && e.parameter.fresh === '1');
    const master = D.master, boms = D.boms, details = D.details, weeks = D.weeks;

    const skus = rows_(ss.getSheetByName(MRP_CONFIG.SKU_SHEET), 8)
      .map(r => [s_(r[0]), s_(r[1]), s_(r[2]), s_(r[3]), s_(r[4]), s_(r[5]), s_(r[6]), d_(r[7], tz, 'yyyy-MM-dd HH:mm')]);
    const plan = rows_(ss.getSheetByName(MRP_CONFIG.PLAN_SHEET), 7)
      .map(r => [d_(r[0], tz, 'yyyy-MM'), s_(r[1]), s_(r[2]), n_(r[3]), s_(r[4]), s_(r[5]), d_(r[6], tz, 'yyyy-MM-dd HH:mm')]);
    const planMon = rows_(ss.getSheetByName(MRP_CONFIG.MONTH_SHEET), 5)
      .map(r => [d_(r[0], tz, 'yyyy-MM'), s_(r[1]), n_(r[2]), s_(r[3]), d_(r[4], tz, 'yyyy-MM-dd HH:mm')]);
    // gantung: [tanggal, kode, nama, qty, uom, sumber, catatan]
    const gantung = rows_(ss.getSheetByName(MRP_CONFIG.GANTUNG_SHEET), 7)
      .map(r => [d_(r[0], tz, 'yyyy-MM-dd'), s_(r[1]), s_(r[2]), n_(r[3]), s_(r[4]), s_(r[5]), s_(r[6])]);
    const stock = rows_(ss.getSheetByName(MRP_CONFIG.STOCK_SHEET), 7)
      .map(r => [d_(r[0], tz, 'yyyy-MM-dd'), s_(r[1]), s_(r[2]), n_(r[3]), s_(r[4]), s_(r[5]), s_(r[6])]);
    const adj = rows_(ss.getSheetByName(MRP_CONFIG.ADJ_SHEET), 6)
      .map(r => [s_(r[0]), d_(r[1], tz, 'yyyy-MM-dd'), s_(r[2]), n_(r[3]), s_(r[4]), d_(r[5], tz, 'yyyy-MM-dd HH:mm')]);
    const inc = rows_(ss.getSheetByName(MRP_CONFIG.INC_SHEET), 7)
      .map(r => [s_(r[0]), d_(r[1], tz, 'yyyy-MM'), s_(r[2]), s_(r[3]), n_(r[4]), s_(r[5]), d_(r[6], tz, 'yyyy-MM-dd HH:mm')]);
    const log = rows_(ss.getSheetByName(MRP_CONFIG.LOG_SHEET), 3)
      .map(r => [d_(r[0], tz, 'yyyy-MM-dd HH:mm'), s_(r[1]), s_(r[2])]).slice(-60).reverse();

    return json_({
      ok: true, master, boms, details, weeks, skus, plan, planMon, stock, gantung, adj, inc, log, konf: readKonf_(ss, tz), cons: readCons_(ss, tz), incK: readIncK_(ss, tz), rakitan: readRakitan_(ss, tz), rakitanPakai: readPakai_(ss, tz), kurang: readKurang_(ss, tz), subs: readSubs_(ss, tz), rmSubs: readRmSubs_(ss, tz), disc: readDisc_(ss, tz), calc: readCalc_(ss, tz), gabung: readGabung_(ss, tz), lt: readLt_(ss, tz),
      databaseUrl: D.dbUrl, mrpUrl: ss.getUrl(), cached: !!D.cached,
      readAt: Utilities.formatDate(new Date(), tz, 'yyyy-MM-dd HH:mm'),
    });
  } catch (err) {
    return json_({ ok: false, error: String(err.message || err) });
  }
}

// master  : [kode, nama, uom, kategori]
// boms    : [bomId, kodeProduk, namaProduk, qtyBatch, uom, reference, jumlahKomponen, catatan]
// details : [bomId, kodeMaterial, namaMaterial, qtyMaterial, uom, kategori]
// weeks   : [bulan yyyy-MM, week, tanggal awal, tanggal akhir] — diringkas dari PEMBAGIAN_WEEK
function dbData_(tz, fresh) {
  const cache = CacheService.getScriptCache();
  if (!fresh) {
    const hit = getBig_(cache, 'mrp_db');
    if (hit) { hit.cached = true; return hit; }
  }
  const db = SpreadsheetApp.openById(MRP_CONFIG.DATABASE_ID);
  const master = rows_(db.getSheetByName(MRP_CONFIG.MASTER_SHEET), 4)
    .map(r => [s_(r[0]), s_(r[1]), s_(r[2]), s_(r[3])]);
  const boms = rows_(db.getSheetByName(MRP_CONFIG.BOM_SHEET), 8)
    .map(r => [s_(r[0]), s_(r[1]), s_(r[2]), n_(r[3]), s_(r[4]), s_(r[5]), n_(r[6]), s_(r[7])]);
  const details = rows_(db.getSheetByName(MRP_CONFIG.BOM_DETAIL_SHEET), 10)
    .map(r => [s_(r[0]), s_(r[5]), s_(r[6]), n_(r[7]), s_(r[8]), s_(r[9])]);
  const weeks = [];
  rows_(db.getSheetByName(MRP_CONFIG.WEEK_SHEET), 4).forEach(r => {
    const d = d_(r[0], tz, 'yyyy-MM-dd'), w = s_(r[2]), b = d_(r[3], tz, 'yyyy-MM') || d.slice(0, 7);
    if (!d || !w) return;
    const last = weeks[weeks.length - 1];
    if (last && last[0] === b && last[1] === w) last[3] = d; else weeks.push([b, w, d, d]);
  });
  const out = { master, boms, details, weeks, dbUrl: db.getUrl() };
  putBig_(cache, 'mrp_db', out, 600);
  out.cached = false;
  return out;
}
// Cache Apps Script maksimal 100 KB per kunci: data dipecah beberapa kunci
function putBig_(cache, key, obj, ttl) {
  try {
    const s = JSON.stringify(obj), size = 90000, parts = {};
    const n = Math.ceil(s.length / size);
    if (n > 60) return;                                   // terlalu besar: tidak di-cache
    for (let i = 0; i < n; i++) parts[key + '_' + i] = s.slice(i * size, (i + 1) * size);
    parts[key + '_n'] = String(n);
    cache.putAll(parts, ttl);
  } catch (e) { /* cache gagal: data tetap dibaca langsung */ }
}
function getBig_(cache, key) {
  try {
    const n = Number(cache.get(key + '_n'));
    if (!n) return null;
    const keys = []; for (let i = 0; i < n; i++) keys.push(key + '_' + i);
    const got = cache.getAll(keys);
    let s = '';
    for (let i = 0; i < n; i++) { if (got[keys[i]] == null) return null; s += got[keys[i]]; }
    return JSON.parse(s);
  } catch (e) { return null; }
}

/* ================= Tulis data ================= */

function doPost(e) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) return json_({ ok: false, error: 'Sedang ada proses lain yang berjalan. Coba lagi dalam satu menit.' });
  try {
    const body = JSON.parse(e.postData.contents);
    const pin = PropertiesService.getScriptProperties().getProperty('UPLOAD_PIN');
    if (!pin) return json_({ ok: false, error: 'PIN belum diatur. Isi UPLOAD_PIN di Apps Script MRP → Project Settings → Script Properties.' });
    if (String(body.pin || '') !== String(pin)) return json_({ ok: false, error: 'PIN salah. Periksa lagi PIN Anda.' });
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const tz = ss.getSpreadsheetTimeZone();
    const now = Utilities.formatDate(new Date(), tz, 'yyyy-MM-dd HH:mm');
    const action = body.action || '';
    let res;
    if (action === 'verify') return json_({ ok: true });
    else if (action === 'saveKonf') res = saveKonf_(ss, body.rows || [], body.del || [], body.file || '', now);
    else if (action === 'savePlan') {
      res = (body.cells || []).length ? savePlan_(ss, body.cells, now) : { saved: 0 };
      if (body.monthCells) res.monthSaved = saveMonth_(ss, body.monthCells, now);
    }
    else if (action === 'replacePlan') {
      res = replacePlan_(ss, body.months || [], body.rows || [], body.file || '', now);
      if (body.monthRows && (body.monthMonths || []).length) res.monthSaved = replaceMonth_(ss, body.monthMonths, body.monthRows, body.file || '', now);
    }
    else if (action === 'saveSku') res = saveSku_(ss, body.sku || {}, now);
    else if (action === 'uploadStock') res = uploadStock_(ss, body.date, body.rows || [], body.file || '', now);
    else if (action === 'saveKurang') res = saveKurang_(ss, body, now);
    else if (action === 'delKurang') res = delKurang_(ss, body, now);
    else if (action === 'uploadKurang') res = uploadKurang_(ss, body.rows || [], body.file || '', now);
    else if (action === 'setPakai') res = setPakai_(ss, body.items || [], now);
    else if (action === 'saveRakitan') res = saveRakitan_(ss, body.rows || [], body.del || [], now);
    else if (action === 'setIncK') res = setIncK_(ss, body, now);
    else if (action === 'uploadCons') res = uploadCons_(ss, body.jenis, body.mos || [], body.rows || [], body.file || '', now);
    else if (action === 'uploadGantung') res = uploadGantung_(ss, body.date, body.rows || [], body.file || '', now);
    else if (action === 'addBoms') res = addBoms_(body.boms || [], body.file || '', now, ss, body.master || []);
    else if (action === 'addAdj') res = addAdj_(ss, body, now);
    else if (action === 'addInc') res = addInc_(ss, body, now);
    else if (action === 'saveSubs') res = saveSubs_(ss, body.rows || [], now);
    else if (action === 'saveRmSub') res = saveRmSub_(ss, body.row || {}, now);
    else if (action === 'delRmSub') res = delRmSub_(ss, body.sku || '', now);
    else if (action === 'saveDisc') res = saveDisc_(ss, body.row || {}, now);
    else if (action === 'delDisc') res = delDisc_(ss, body.code || '', now);
    else if (action === 'saveLt') res = saveLt_(ss, body.rows || [], now);
    else if (action === 'setCalc') res = setCalc_(ss, body, now);
    else if (action === 'saveGabung') res = saveGabung_(ss, body.rows || [], now);
    else if (action === 'delRow') res = delRow_(ss, body.kind, body.id, now);
    else return json_({ ok: false, error: 'Aksi tidak dikenal: ' + action });
    return json_(Object.assign({ ok: true, time: now }, res || {}));
  } catch (err) {
    return json_({ ok: false, error: String(err.message || err) });
  } finally {
    lock.releaseLock();
  }
}

/* ---------- Tambah BoM ke DATABASE PPIC GTK (upload export BoM Odoo dari website) ----------
 * boms: [{ code, name, batch, uom, ref, odoo, lines: [[kodeMaterial, namaMaterial, qty, uom, kategori]] }]
 * BOM ID baru = nomor BOM-xxxx terbesar + 1. BoM lama tidak diubah. Catatan berisi id Odoo & nama file. */
function addBoms_(boms, file, now, ss, master) {
  if (!boms.length) throw new Error('Tidak ada BoM yang dikirim.');
  const db = SpreadsheetApp.openById(MRP_CONFIG.DATABASE_ID);
  // Material / produk baru → MASTER_MATERIAL [kode, nama, UoM, kategori]; kode yang sudah ada dilewati
  let addedMaster = [];
  if (master && master.length) {
    const ms = db.getSheetByName(MRP_CONFIG.MASTER_SHEET);
    if (!ms) throw new Error('Tab MASTER_MATERIAL tidak ditemukan di DATABASE PPIC GTK.');
    const have = new Set(rows_(ms, 1).map(r => s_(r[0])));
    const M = [];
    master.forEach(m => { const k = s_(m[0]); if (k && !have.has(k)) { have.add(k); M.push([k, s_(m[1]), s_(m[2]), s_(m[3])]); } });
    if (M.length) {
      const r0 = ms.getLastRow() + 1;
      ms.getRange(r0, 1, M.length, 4).setNumberFormat('@').setValues(M);
      addedMaster = M.map(r => r[0]);
    }
  }
  const bl = db.getSheetByName(MRP_CONFIG.BOM_SHEET), bd = db.getSheetByName(MRP_CONFIG.BOM_DETAIL_SHEET);
  if (!bl || !bd) throw new Error('Tab BOM_LIST / BOM_DETAIL tidak ditemukan di DATABASE PPIC GTK.');
  let max = 0;
  rows_(bl, 1).forEach(r => { const m = s_(r[0]).match(/^BOM-(\d+)$/i); if (m) max = Math.max(max, Number(m[1])); });
  const L = [], D = [], ids = [];
  boms.forEach(b => {
    const code = s_(b.code), lines = (b.lines || []).filter(l => s_(l[0]) && Number(l[2]));
    if (!code || !lines.length) throw new Error('BoM ' + (code || '(tanpa kode)') + ' tidak punya komponen.');
    const batch = Number(b.batch);
    if (!(batch > 0)) throw new Error('Qty batch BoM ' + code + ' tidak valid.');
    const id = 'BOM-' + String(++max).padStart(4, '0');
    ids.push([id, code, s_(b.ref)]);
    L.push([id, code, s_(b.name), batch, s_(b.uom), s_(b.ref), lines.length, ('Upload Odoo ' + now + (b.odoo ? ' · ' + s_(b.odoo) : '') + (file ? ' · ' + s_(file) : '')).slice(0, 250)]);
    lines.forEach(l => D.push([id, code, s_(b.name), batch, s_(b.ref), s_(l[0]), s_(l[1]), Number(l[2]), s_(l[3]), s_(l[4])]));
  });
  const put = (sh, rows, textCols) => {
    const r0 = sh.getLastRow() + 1;
    textCols.forEach(c => sh.getRange(r0, c, rows.length, 1).setNumberFormat('@'));
    sh.getRange(r0, 1, rows.length, rows[0].length).setValues(rows);
  };
  put(bl, L, [1, 2, 3, 5, 6, 8]);
  put(bd, D, [1, 2, 3, 5, 6, 7, 9, 10]);
  try { CacheService.getScriptCache().remove('mrp_db_n'); } catch (e) { /* abaikan */ }
  log_(ss, now, 'Tambah BoM', `${ids.length} BoM dari ${file || 'upload'}: ` + ids.map(x => `${x[0]} ${x[1]}${x[2] ? ' (' + x[2] + ')' : ''}`).join(', ')
    + (addedMaster.length ? ` · master baru: ${addedMaster.join(', ')}` : ''));
  return { added: ids, addedMaster };
}

// Simpan beberapa sel rencana sekaligus (dari edit per sel di website). kg kosong/0 tanpa BOM = baris dihapus.
function savePlan_(ss, cells, now) {
  const sh = sheet_(ss, MRP_CONFIG.PLAN_SHEET);
  const last = sh.getLastRow();
  const keys = last > 1 ? sh.getRange(2, 1, last - 1, 3).getDisplayValues().map(r => r[0] + '|' + r[1] + '|' + r[2]) : [];
  const idx = new Map(keys.map((k, i) => [k, i + 2]));
  const del = [], add = [];
  let n = 0;
  cells.forEach(c => {
    const bulan = s_(c.bulan), week = s_(c.week), kode = s_(c.kode);
    if (!/^\d{4}-\d{2}$/.test(bulan) || !/^W[1-5]$/.test(week) || !kode) return;
    const kg = c.kg === '' || c.kg === null || c.kg === undefined ? '' : Number(c.kg);
    const bom = s_(c.bom);
    const row = [bulan, week, kode, kg === '' || isNaN(kg) ? '' : kg, bom, 'Website', now];
    const at = idx.get(bulan + '|' + week + '|' + kode);
    const empty = !(Number(kg) > 0) && !bom;
    if (at) { if (empty) del.push(at); else sh.getRange(at, 1, 1, 7).setValues([row]); }
    else if (!empty) add.push(row);
    n++;
  });
  if (add.length) sh.getRange(sh.getLastRow() + 1, 1, add.length, 7).setValues(add);
  del.sort((a, b) => b - a).forEach(r => sh.deleteRow(r));
  if (n === 1) {
    const c = cells[0];
    log_(ss, now, 'Edit rencana', `${c.kode} ${c.bulan} ${c.week}: ${c.kg === '' ? 'dikosongkan' : c.kg + ' kg'}`);
  } else if (n) log_(ss, now, 'Edit rencana', `${n} sel diubah`);
  return { saved: n };
}

// Upload rencana: semua baris di bulan yang ada di file diganti dengan isi file
function replacePlan_(ss, months, rows, file, now) {
  const sh = sheet_(ss, MRP_CONFIG.PLAN_SHEET);
  const mset = new Set(months.map(s_));
  const last = sh.getLastRow();
  const tz = ss.getSpreadsheetTimeZone();
  const keep = last > 1 ? sh.getRange(2, 1, last - 1, 7).getValues()
    .map(r => [d_(r[0], tz, 'yyyy-MM'), s_(r[1]), s_(r[2]), n_(r[3]), s_(r[4]), s_(r[5]), d_(r[6], tz, 'yyyy-MM-dd HH:mm')])
    .filter(r => r[0] && !mset.has(r[0])) : [];
  const fresh = rows.map(r => [s_(r[0]), s_(r[1]), s_(r[2]), Number(r[3]) || 0, s_(r[4]), 'Upload' + (file ? ': ' + file : ''), now])
    .filter(r => mset.has(r[0]) && /^W[1-5]$/.test(r[1]) && r[2] && r[3] > 0);
  const all = keep.concat(fresh);
  if (last > 1) sh.getRange(2, 1, last - 1, 7).clearContent();
  if (all.length) sh.getRange(2, 1, all.length, 7).setValues(all);
  log_(ss, now, 'Upload rencana', `${file || 'file'} · bulan ${[...mset].join(', ')} · ${fresh.length} sel`);
  return { saved: fresh.length };
}

/* ---------- Material pengganti (tab MATERIAL_PENGGANTI) ---------- */
// [lama, baru, pakaiStokLama Y/N, aktif Y/N, catatan, diubah, sku "A;B" (kosong = semua SKU berganti)]
function readSubs_(ss, tz) {
  const sh = ss.getSheetByName(MRP_CONFIG.SUBS_SHEET);
  return rows_(sh, sh ? Math.min(7, sh.getMaxColumns()) : 7)
    .map(r => [s_(r[0]), s_(r[1]), s_(r[2]) || 'Y', s_(r[3]) || 'Y', s_(r[4]), d_(r[5], tz, 'yyyy-MM-dd HH:mm'), s_(r[6])]);
}
// rows: daftar lengkap [lama, baru, pakai, aktif, catatan, sku] — isi tab diganti seluruhnya; baris yang tidak berubah tetap memakai waktu lamanya
function saveSubs_(ss, rows, now) {
  const sh = sheet_(ss, MRP_CONFIG.SUBS_SHEET), tz = ss.getSpreadsheetTimeZone();
  if (sh.getMaxColumns() < 7) sh.insertColumnsAfter(sh.getMaxColumns(), 7 - sh.getMaxColumns());
  sh.getRange(1, 7).setValue('SKU').setFontWeight('bold');
  // kunci pasangan = LAMA|BARU (satu material lama boleh punya beberapa pengganti untuk SKU yang berbeda)
  const old = new Map(readSubs_(ss, tz).map(r => [r[0] + '|' + r[1], r]));
  const seen = new Set();
  const out = rows.map(r => [s_(r[0]), s_(r[1]), s_(r[2]) === 'N' ? 'N' : 'Y', s_(r[3]) === 'N' ? 'N' : 'Y', s_(r[4]), s_(r[5])])
    .filter(r => r[0] && r[1] && r[0] !== r[1] && !seen.has(r[0] + '|' + r[1]) && seen.add(r[0] + '|' + r[1]))
    .map(r => { const o = old.get(r[0] + '|' + r[1]); const same = o && [o[1], o[2], o[3], o[4], o[6]].join('|') === r.slice(1, 6).join('|'); return [r[0], r[1], r[2], r[3], r[4], same ? o[5] : now, r[5]]; });
  const last = sh.getLastRow();
  if (last > 1) sh.getRange(2, 1, last - 1, 7).clearContent();
  if (out.length) sh.getRange(2, 1, out.length, 7).setValues(out);
  log_(ss, now, 'Material pengganti', `${out.length} pasangan: ${out.map(r => r[0] + '→' + r[1] + (r[3] === 'N' ? ' (nonaktif)' : '')).join(', ')}`.slice(0, 500));
  return { subs: readSubs_(ss, tz) };
}

/* ---------- Pengganti RM per SKU (tab PENGGANTI_RM) ---------- */
// [sku, bom acuan, aktif Y/N, baris JSON, catatan, diubah, kelompok, ikut L6M Y/N]
function readRmSubs_(ss, tz) {
  const sh = ss.getSheetByName(MRP_CONFIG.RMSUB_SHEET);
  return rows_(sh, sh ? Math.max(6, Math.min(8, sh.getMaxColumns())) : 8).map(r => [s_(r[0]), s_(r[1]), s_(r[2]) || 'Y', s_(r[3]), s_(r[4]), d_(r[5], tz, 'yyyy-MM-dd HH:mm'), s_(r[6]), s_(r[7]) || 'Y']);
}
// Simpan satu SKU (tambah atau ganti baris SKU yang sama)
function saveRmSub_(ss, row, now) {
  const sh = sheet_(ss, MRP_CONFIG.RMSUB_SHEET), tz = ss.getSpreadsheetTimeZone();
  const sku = s_(row.sku); if (!sku) throw new Error('SKU kosong.');
  let lines = row.lines || [];
  if (typeof lines === 'string') lines = JSON.parse(lines);
  const json = JSON.stringify(lines.map(x => ({ c: s_(x.c), o: Number(x.o) || 0, n: Number(x.n) || 0, m: ['L', 'F'].indexOf(s_(x.m)) >= 0 ? s_(x.m) : 'H' })).filter(x => x.c));
  if (sh.getMaxColumns() < 8) sh.insertColumnsAfter(sh.getMaxColumns(), 8 - sh.getMaxColumns());
  sh.getRange(1, 7, 1, 2).setValues([['KELOMPOK', 'IKUT L6M']]).setFontWeight('bold');
  const out = [sku, s_(row.bom), s_(row.aktif) === 'N' ? 'N' : 'Y', json, s_(row.catatan), now, s_(row.grp), s_(row.l6m) === 'N' ? 'N' : 'Y'];
  const last = sh.getLastRow(), keys = last > 1 ? sh.getRange(2, 1, last - 1, 1).getValues().map(r => s_(r[0])) : [];
  const i = keys.indexOf(sku);
  if (i >= 0) sh.getRange(i + 2, 1, 1, 8).setValues([out]); else sh.getRange(last + 1, 1, 1, 8).setValues([out]);
  log_(ss, now, 'Pengganti RM', `${sku} · BoM ${out[1]} · ${lines.length} baris${out[2] === 'N' ? ' (nonaktif)' : ''}${out[7] === 'N' ? ' · tidak ikut L6M' : ''}${out[6] ? ' · kelompok ' + out[6] : ''}`);
  return { rmSubs: readRmSubs_(ss, tz) };
}
function delRmSub_(ss, sku, now) {
  const sh = sheet_(ss, MRP_CONFIG.RMSUB_SHEET), tz = ss.getSpreadsheetTimeZone();
  const last = sh.getLastRow(), keys = last > 1 ? sh.getRange(2, 1, last - 1, 1).getValues().map(r => s_(r[0])) : [];
  const i = keys.indexOf(s_(sku));
  if (i >= 0) { sh.deleteRow(i + 2); log_(ss, now, 'Hapus Pengganti RM', s_(sku)); }
  return { rmSubs: readRmSubs_(ss, tz) };
}

/* ---------- Material discontinued (tab MATERIAL_DISCONTINUED) ---------- */
function readDisc_(ss, tz) {
  const sh = ss.getSheetByName(MRP_CONFIG.DISC_SHEET);
  return rows_(sh, 3).map(r => [s_(r[0]), s_(r[1]), d_(r[2], tz, 'yyyy-MM-dd HH:mm')]);
}
function saveDisc_(ss, row, now) {
  const sh = sheet_(ss, MRP_CONFIG.DISC_SHEET), tz = ss.getSpreadsheetTimeZone(), code = s_(row.code);
  if (!code) throw new Error('Kode material kosong.');
  const out = [code, s_(row.catatan), now];
  const last = sh.getLastRow(), keys = last > 1 ? sh.getRange(2, 1, last - 1, 1).getValues().map(r => s_(r[0])) : [];
  const i = keys.indexOf(code);
  if (i >= 0) sh.getRange(i + 2, 1, 1, 3).setValues([out]); else sh.getRange(last + 1, 1, 1, 3).setValues([out]);
  log_(ss, now, 'Material discontinued', `${code}${out[1] ? ' · ' + out[1] : ''}`);
  return { disc: readDisc_(ss, tz) };
}
function delDisc_(ss, code, now) {
  const sh = sheet_(ss, MRP_CONFIG.DISC_SHEET), tz = ss.getSpreadsheetTimeZone();
  const last = sh.getLastRow(), keys = last > 1 ? sh.getRange(2, 1, last - 1, 1).getValues().map(r => s_(r[0])) : [];
  const i = keys.indexOf(s_(code));
  if (i >= 0) { sh.deleteRow(i + 2); log_(ss, now, 'Hapus material discontinued', s_(code)); }
  return { disc: readDisc_(ss, tz) };
}

/* ---------- Material lead time panjang (tab MATERIAL_LT) ---------- */
// [kode, lead time (bulan), catatan, aktif Y/N, diubah]
/* ---------- Tanggal hitung & bulan aktif (satu baris; kosong = otomatis: hari ini & bulan dari besok) ---------- */
function readCalc_(ss, tz) {
  const r = rows_(ss.getSheetByName(MRP_CONFIG.CALC_SHEET), 3)[0];
  return r ? [d_(r[0], tz, 'yyyy-MM-dd'), d_(r[1], tz, 'yyyy-MM'), d_(r[2], tz, 'yyyy-MM-dd HH:mm')] : [];
}
function setCalc_(ss, b, now) {
  const tgl = s_(b.tgl), bulan = s_(b.bulan), tz = ss.getSpreadsheetTimeZone();
  const sh = sheet_(ss, MRP_CONFIG.CALC_SHEET);
  sh.getRange(2, 1, 1, 3).setNumberFormat('@');
  if (!tgl && !bulan) {
    if (sh.getLastRow() > 1) sh.getRange(2, 1, sh.getLastRow() - 1, 3).clearContent();
    log_(ss, now, 'Tanggal hitung', 'Kembali otomatis (hari ini, bulan aktif = bulan dari besok)');
    return { calc: [] };
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(tgl)) throw new Error('Tanggal hitung tidak dikenal: ' + tgl);
  if (!/^\d{4}-\d{2}$/.test(bulan)) throw new Error('Bulan aktif tidak dikenal: ' + bulan);
  const m0 = tgl.slice(0, 7), y = Number(m0.slice(0, 4)), m = Number(m0.slice(5, 7)), m1 = m === 12 ? (y + 1) + '-01' : y + '-' + ('0' + (m + 1)).slice(-2);
  if (bulan !== m0 && bulan !== m1) throw new Error('Bulan aktif harus bulan tanggal hitung atau bulan sesudahnya.');
  if (tgl > Utilities.formatDate(new Date(), tz, 'yyyy-MM-dd')) throw new Error('Tanggal hitung tidak boleh lewat hari ini.');
  sh.getRange(2, 1, 1, 3).setValues([[tgl, bulan, now]]);
  log_(ss, now, 'Tanggal hitung', `Perhitungan per ${tgl} · bulan aktif ${bulan}`);
  return { calc: readCalc_(ss, tz) };
}
function readGabung_(ss, tz) {
  return rows_(ss.getSheetByName(MRP_CONFIG.GABUNG_SHEET), 4).filter((r) => s_(r[0]) && s_(r[1])).map((r) => [s_(r[0]), s_(r[1]), s_(r[2]), d_(r[3], tz, 'yyyy-MM-dd HH:mm')]);
}
function saveGabung_(ss, rows, now) {
  const tz = ss.getSpreadsheetTimeZone(), sh = sheet_(ss, MRP_CONFIG.GABUNG_SHEET);
  const out = (rows || []).map((r) => [s_(r[0]), s_(r[1]), s_(r[2]), now]).filter((r) => r[0] && r[1] && r[0] !== r[1]);
  if (sh.getLastRow() > 1) sh.getRange(2, 1, sh.getLastRow() - 1, 4).clearContent();
  if (out.length) { sh.getRange(2, 1, out.length, 4).setNumberFormat('@'); sh.getRange(2, 1, out.length, 4).setValues(out); }
  log_(ss, now, 'Gabung kode SO', out.map((r) => r[0] + '→' + r[1]).join(', ') || '(kosong)');
  return { gabung: readGabung_(ss, tz) };
}
function readLt_(ss, tz) {
  const sh = ss.getSheetByName(MRP_CONFIG.LT_SHEET);
  return rows_(sh, 5).map(r => [s_(r[0]), Number(r[1]) || 0, s_(r[2]), s_(r[3]) || 'Y', d_(r[4], tz, 'yyyy-MM-dd HH:mm')]);
}
function saveLt_(ss, rows, now) {
  let sh = ss.getSheetByName(MRP_CONFIG.LT_SHEET);
  if (!sh) { sh = ss.insertSheet(MRP_CONFIG.LT_SHEET); sh.getRange(1, 1, 1, 5).setValues([['KODE', 'LEAD TIME (BULAN)', 'CATATAN', 'AKTIF', 'DIUBAH']]).setFontWeight('bold'); sh.setFrozenRows(1); sh.getRange('A:A').setNumberFormat('@'); }
  const tz = ss.getSpreadsheetTimeZone(), old = new Map(readLt_(ss, tz).map(r => [r[0], r])), seen = new Set();
  const out = rows.map(r => [s_(r[0]), Number(r[1]) || 0, s_(r[2]), s_(r[3]) === 'N' ? 'N' : 'Y'])
    .filter(r => r[0] && r[1] > 0 && !seen.has(r[0]) && seen.add(r[0]))
    .map(r => { const o = old.get(r[0]); const same = o && [o[1], o[2], o[3]].join('|') === [r[1], r[2], r[3]].join('|'); return r.concat([same ? o[4] : now]); });
  const last = sh.getLastRow();
  if (last > 1) sh.getRange(2, 1, last - 1, 5).clearContent();
  if (out.length) sh.getRange(2, 1, out.length, 5).setValues(out);
  log_(ss, now, 'Material LT panjang', `${out.length} material: ${out.map(r => r[0] + ' ' + r[1] + ' bln' + (r[3] === 'N' ? ' (nonaktif)' : '')).join(', ')}`.slice(0, 500));
  return { lt: readLt_(ss, tz) };
}

/* ---------- Plan satu bulan (tab PLAN_BULAN) ---------- */
// monthCells: [{ bulan, kode, qty }] — qty kosong/0 = baris dihapus
function saveMonth_(ss, cells, now) {
  const sh = sheet_(ss, MRP_CONFIG.MONTH_SHEET), tz = ss.getSpreadsheetTimeZone();
  const last = sh.getLastRow();
  const keys = last > 1 ? sh.getRange(2, 1, last - 1, 2).getValues().map(r => d_(r[0], tz, 'yyyy-MM') + '|' + s_(r[1])) : [];
  const idx = new Map(keys.map((k, i) => [k, i + 2]));
  const del = [], add = [];
  let n = 0;
  cells.forEach(c => {
    const bulan = s_(c.bulan), kode = s_(c.kode), qty = Number(c.qty);
    if (!/^\d{4}-\d{2}$/.test(bulan) || !kode) return;
    const at = idx.get(bulan + '|' + kode), row = [bulan, kode, qty > 0 ? qty : '', 'Website', now];
    if (at) { if (qty > 0) sh.getRange(at, 1, 1, 5).setValues([row]); else del.push(at); }
    else if (qty > 0) add.push(row);
    n++;
  });
  if (add.length) sh.getRange(sh.getLastRow() + 1, 1, add.length, 5).setValues(add);
  del.sort((a, b) => b - a).forEach(r => sh.deleteRow(r));
  if (n === 1) log_(ss, now, 'Edit plan bulan', `${cells[0].kode} ${cells[0].bulan}: ${Number(cells[0].qty) > 0 ? cells[0].qty : 'dikosongkan'}`);
  else if (n) log_(ss, now, 'Edit plan bulan', `${n} SKU diubah`);
  return n;
}
// Upload: plan bulan untuk bulan yang punya kolom bulanan di file diganti isi file
function replaceMonth_(ss, months, rows, file, now) {
  const sh = sheet_(ss, MRP_CONFIG.MONTH_SHEET), tz = ss.getSpreadsheetTimeZone();
  const mset = new Set(months.map(s_)), last = sh.getLastRow();
  const keep = last > 1 ? sh.getRange(2, 1, last - 1, 5).getValues()
    .map(r => [d_(r[0], tz, 'yyyy-MM'), s_(r[1]), n_(r[2]), s_(r[3]), d_(r[4], tz, 'yyyy-MM-dd HH:mm')])
    .filter(r => r[0] && !mset.has(r[0])) : [];
  const fresh = rows.map(r => [s_(r[0]), s_(r[1]), Number(r[2]) || 0, 'Upload' + (file ? ': ' + file : ''), now])
    .filter(r => mset.has(r[0]) && r[1] && r[2] > 0);
  const all = keep.concat(fresh);
  if (last > 1) sh.getRange(2, 1, last - 1, 5).clearContent();
  if (all.length) sh.getRange(2, 1, all.length, 5).setValues(all);
  log_(ss, now, 'Upload plan bulan', `${file || 'file'} · bulan ${[...mset].join(', ')} · ${fresh.length} SKU`);
  return fresh.length;
}

function saveSku_(ss, k, now) {
  const kode = s_(k.kode);
  if (!kode) throw new Error('Kode SKU wajib diisi.');
  const sh = sheet_(ss, MRP_CONFIG.SKU_SHEET);
  const last = sh.getLastRow();
  const codes = last > 1 ? sh.getRange(2, 1, last - 1, 1).getDisplayValues().map(r => r[0]) : [];
  const at = codes.indexOf(kode);
  const row = [kode, s_(k.nama), s_(k.jenis) || 'SKU', s_(k.bom), s_(k.batch), (s_(k.aktif) || 'Y').toUpperCase() === 'N' ? 'N' : 'Y', s_(k.catatan), now];
  if (at >= 0) sh.getRange(at + 2, 1, 1, 8).setValues([row]);
  else sh.getRange(last + 1, 1, 1, 8).setValues([row]);
  log_(ss, now, at >= 0 ? 'Ubah SKU' : 'Tambah SKU', `${kode} · BOM ${row[3] || '-'} · batch ${row[4] || '-'} · aktif ${row[5]}`);
  return {};
}

// Upload stok: snapshot lama diganti seluruhnya
function uploadStock_(ss, date, rows, file, now) {
  const tgl = s_(date);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(tgl)) throw new Error('Tanggal stok wajib diisi.');
  const sh = sheet_(ss, MRP_CONFIG.STOCK_SHEET);
  const last = sh.getLastRow();
  if (last > 1) sh.getRange(2, 1, last - 1, 7).clearContent();
  const out = rows.map(r => [tgl, s_(r[0]), s_(r[1]), Number(r[2]) || 0, s_(r[3]), 'Upload' + (file ? ': ' + file : ''), ''])
    .filter(r => r[1]);
  if (out.length) sh.getRange(2, 1, out.length, 7).setValues(out);
  log_(ss, now, 'Upload stok', `${file || 'file'} · per ${tgl} · ${out.length} material`);
  return { saved: out.length };
}

// Upload stok gantung: isi lama diganti seluruhnya (qty 0 tidak disimpan)
function uploadGantung_(ss, date, rows, file, now) {
  const tgl = s_(date);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(tgl)) throw new Error('Tanggal stok gantung wajib diisi.');
  const sh = sheet_(ss, MRP_CONFIG.GANTUNG_SHEET);
  const last = sh.getLastRow();
  if (last > 1) sh.getRange(2, 1, last - 1, 7).clearContent();
  const out = rows.map(r => [tgl, s_(r[0]), s_(r[1]), Number(r[2]) || 0, s_(r[3]), 'Upload' + (file ? ': ' + file : ''), ''])
    .filter(r => r[1] && r[3]);
  if (out.length) sh.getRange(2, 1, out.length, 7).setValues(out);
  log_(ss, now, 'Upload stok gantung', `${file || 'file'} · per ${tgl} · ${out.length} material`);
  return { saved: out.length };
}

function addAdj_(ss, b, now) {
  const kode = s_(b.kode), qty = Number(b.qty);
  if (!kode || !qty) throw new Error('Kode dan qty koreksi wajib diisi.');
  if (!s_(b.alasan)) throw new Error('Alasan koreksi wajib diisi.');
  const sh = sheet_(ss, MRP_CONFIG.ADJ_SHEET);
  const id = 'K' + Date.now();
  sh.getRange(sh.getLastRow() + 1, 1, 1, 6).setValues([[id, s_(b.tanggal) || now.slice(0, 10), kode, qty, s_(b.alasan), now]]);
  log_(ss, now, 'Koreksi stok', `${kode} ${qty > 0 ? '+' : ''}${qty} · ${s_(b.alasan)}`);
  return { id };
}

function addInc_(ss, b, now) {
  const kode = s_(b.kode), qty = Number(b.qty);
  if (!kode || !qty) throw new Error('Kode dan qty incoming wajib diisi.');
  if (!/^\d{4}-\d{2}$/.test(s_(b.bulan)) || !/^W[1-5]$/.test(s_(b.week))) throw new Error('Pilih bulan dan week.');
  if (!s_(b.ket)) throw new Error('Keterangan wajib diisi.');
  const sh = sheet_(ss, MRP_CONFIG.INC_SHEET);
  const id = 'I' + Date.now();
  sh.getRange(sh.getLastRow() + 1, 1, 1, 7).setValues([[id, s_(b.bulan), s_(b.week), kode, qty, s_(b.ket), now]]);
  log_(ss, now, 'Incoming manual', `${kode} ${qty > 0 ? '+' : ''}${qty} · ${s_(b.bulan)} ${s_(b.week)} · ${s_(b.ket)}`);
  return { id };
}

/* ================= BoM Banded / 2in1 / KIT ================= */
// rakitan: [kode, bomId, aktif, catatan, diubah]
function readRakitan_(ss, tz) {
  return rows_(ss.getSheetByName(MRP_CONFIG.RAKITAN_SHEET), 5).map(r => [s_(r[0]), s_(r[1]), s_(r[2]) || 'Y', s_(r[3]), d_(r[4], tz, 'yyyy-MM-dd HH:mm')]);
}
// upsert per KODE; del = daftar kode yang dihapus dari menu
function saveRakitan_(ss, rows, del, now) {
  const tz = ss.getSpreadsheetTimeZone();
  const map = new Map(readRakitan_(ss, tz).map(r => [r[0], r]));
  (del || []).forEach(k => map.delete(s_(k)));
  rows.forEach(r => { const k = s_(r[0]); if (!k) return; map.set(k, [k, s_(r[1]), s_(r[2]).toUpperCase() === 'N' ? 'N' : 'Y', s_(r[3]), now]); });
  const all = [...map.values()].sort((a, b) => (a[0] < b[0] ? -1 : 1));
  const sh = sheet_(ss, MRP_CONFIG.RAKITAN_SHEET);
  const last = sh.getLastRow();
  if (last > 1) sh.getRange(2, 1, last - 1, 5).clearContent();
  if (all.length) sh.getRange(2, 1, all.length, 5).setValues(all);
  log_(ss, now, 'BoM rakitan', `${rows.length} disimpan${(del || []).length ? ', ' + del.length + ' dihapus (' + del.join(', ') + ')' : ''}`);
  return { rakitan: readRakitan_(ss, tz) };
}

/* ================= Pengurangan stok manual (ADD / FOH / RS) ================= */
// kurang: [id, tanggal, kode, qty, keterangan, dibuat]
function readKurang_(ss, tz) {
  return rows_(ss.getSheetByName(MRP_CONFIG.KURANG_SHEET), 6).map(r => [s_(r[0]), d_(r[1], tz, 'yyyy-MM-dd'), s_(r[2]), n_(r[3]), s_(r[4]), d_(r[5], tz, 'yyyy-MM-dd HH:mm')]);
}
function writeKurang_(ss, all) {
  const sh = sheet_(ss, MRP_CONFIG.KURANG_SHEET);
  const last = sh.getLastRow();
  if (last > 1) sh.getRange(2, 1, last - 1, 6).clearContent();
  if (all.length) sh.getRange(2, 1, all.length, 6).setValues(all);
}
// tambah / ubah satu permintaan (id kosong = baru)
function saveKurang_(ss, b, now) {
  const tgl = s_(b.tanggal), kode = s_(b.kode), qty = Number(b.qty) || 0;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(tgl)) throw new Error('Tanggal permintaan wajib diisi.');
  if (!kode) throw new Error('Kode material wajib ada.');
  if (!(qty > 0)) throw new Error('Qty harus lebih dari 0.');
  const tz = ss.getSpreadsheetTimeZone();
  const all = readKurang_(ss, tz);
  const id = s_(b.id) || ('K' + Date.now() + Math.floor(Math.random() * 1000));
  const i = all.findIndex(r => r[0] === id);
  const row = [id, tgl, kode, qty, s_(b.ket), now];
  if (i >= 0) all[i] = row; else all.push(row);
  writeKurang_(ss, all);
  log_(ss, now, i >= 0 ? 'Ubah pengurangan' : 'Pengurangan ADD/FOH/RS', `${kode} · ${qty} · ${tgl}${b.ket ? ' · ' + s_(b.ket) : ''}`);
  return { kurang: readKurang_(ss, tz) };
}
// Upload Excel: baris ditambahkan (tidak mengganti); baris yang persis sama (tanggal+kode+qty+keterangan) dilewati
function uploadKurang_(ss, rows, file, now) {
  const tz = ss.getSpreadsheetTimeZone();
  const all = readKurang_(ss, tz);
  const seen = new Set(all.map(r => [r[1], r[2], Number(r[3]), r[4]].join('|')));
  let add = 0, skip = 0;
  rows.forEach((r, i) => {
    const tgl = s_(r[0]), kode = s_(r[1]), qty = Number(r[2]) || 0, ket = s_(r[3]);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(tgl) || !kode || !(qty > 0)) { skip++; return; }
    const k = [tgl, kode, qty, ket].join('|');
    if (seen.has(k)) { skip++; return; }
    seen.add(k);
    all.push(['K' + Date.now() + '-' + i, tgl, kode, qty, ket, now]); add++;
  });
  writeKurang_(ss, all);
  log_(ss, now, 'Upload ADD/FOH/RS', `${file || 'file'} · ${add} baris ditambahkan${skip ? ', ' + skip + ' dilewati (kosong/sama)' : ''}`);
  return { kurang: readKurang_(ss, tz), added: add, skipped: skip };
}
function delKurang_(ss, b, now) {
  const tz = ss.getSpreadsheetTimeZone();
  const all = readKurang_(ss, tz), r = all.find(x => x[0] === s_(b.id));
  if (!r) throw new Error('Data tidak ditemukan. Muat ulang data lalu coba lagi.');
  writeKurang_(ss, all.filter(x => x[0] !== r[0]));
  log_(ss, now, 'Hapus pengurangan', `${r[2]} · ${r[3]} · ${r[1]}${r[4] ? ' · ' + r[4] : ''}`);
  return { kurang: readKurang_(ss, tz) };
}

// pakai: [kodeRakitan, sumber, kodeMaterial, digunakan, diubah]
function readPakai_(ss, tz) {
  return rows_(ss.getSheetByName(MRP_CONFIG.PAKAI_SHEET), 5).map(r => [s_(r[0]), s_(r[1]), s_(r[2]), s_(r[3]) || 'Y', d_(r[4], tz, 'yyyy-MM-dd HH:mm')]);
}
// items: [[kodeRakitan, sumber, kodeMaterial, 'Y'|'N']] — Y disimpan, N dihapus
function setPakai_(ss, items, now) {
  const tz = ss.getSpreadsheetTimeZone();
  const map = new Map(readPakai_(ss, tz).map(r => [r[0] + '|' + r[1] + '|' + r[2], r]));
  let y = 0, n = 0;
  items.forEach(it => {
    const k = s_(it[0]) + '|' + s_(it[1]) + '|' + s_(it[2]);
    if (!s_(it[0]) || !s_(it[2])) return;
    if (s_(it[3]).toUpperCase() === 'Y') { map.set(k, [s_(it[0]), s_(it[1]), s_(it[2]), 'Y', now]); y++; } else { map.delete(k); n++; }
  });
  const all = [...map.values()].sort((a, b) => (a[0] + a[1] + a[2] < b[0] + b[1] + b[2] ? -1 : 1));
  const sh = sheet_(ss, MRP_CONFIG.PAKAI_SHEET);
  const last = sh.getLastRow();
  if (last > 1) sh.getRange(2, 1, last - 1, 5).clearContent();
  if (all.length) sh.getRange(2, 1, all.length, 5).setValues(all);
  const rk = [...new Set(items.map(it => s_(it[0])))].join(', ');
  log_(ss, now, 'Material rakitan', `${rk}: ${y} Ya, ${n} Tidak`);
  return { rakitanPakai: readPakai_(ss, tz) };
}

/* ================= Konfirmasi incoming (jadwal PO) ================= */
// incK: [noPo, kode, jadwalKe, qty, tglJadwal, catatan, diubah, bulanDatang, weekDatang, tanggalDatang]
// TANGGAL DATANG terisi bila dicentang "Sudah datang hari ini" (Diterima di Monitoring PO ikut diisi dari website)
function readIncK_(ss, tz) {
  return rows_(ss.getSheetByName(MRP_CONFIG.INCK_SHEET), 10).map(r => [s_(r[0]), s_(r[1]), s_(r[2]), n_(r[3]), d_(r[4], tz, 'yyyy-MM-dd'), s_(r[5]), d_(r[6], tz, 'yyyy-MM-dd HH:mm'), s_(r[7]), s_(r[8]), d_(r[9], tz, 'yyyy-MM-dd')]);
}
// Upsert satu jadwal; qty 0 / kosong = batalkan konfirmasi
function setIncK_(ss, b, now) {
  const po = s_(b.po), kode = s_(b.kode), ke = s_(b.ke), qty = Number(b.qty) || 0;
  if (!po || !kode || !ke) throw new Error('No PO, kode, dan jadwal ke wajib ada.');
  if (qty < 0) throw new Error('Qty konfirmasi tidak boleh minus.');
  const bulan = s_(b.bulan), week = s_(b.week);
  if ((bulan || week) && (!/^\d{4}-\d{2}$/.test(bulan) || !/^W[1-5]$/.test(week))) throw new Error('Week datang tidak dikenal: ' + bulan + ' ' + week);
  const tz = ss.getSpreadsheetTimeZone();
  const all = readIncK_(ss, tz).filter(r => !(r[0] === po && r[1] === kode && r[2] === ke));
  const datang = /^\d{4}-\d{2}-\d{2}$/.test(s_(b.datang)) ? s_(b.datang) : '';
  if (qty > 0) all.push([po, kode, ke, qty, s_(b.tgl), s_(b.note), now, bulan, week, datang]);
  const sh = sheet_(ss, MRP_CONFIG.INCK_SHEET);
  const head = MRP_HEAD[MRP_CONFIG.INCK_SHEET].head;
  sh.getRange(1, 1, 1, head.length).setValues([head]).setFontWeight('bold');   // tab lama (7 kolom) ikut diperbarui
  sh.getRange(2, 8, Math.max(1, all.length), 3).setNumberFormat('@');
  const last = sh.getLastRow();
  if (last > 1) sh.getRange(2, 1, last - 1, 10).clearContent();
  if (all.length) sh.getRange(2, 1, all.length, 10).setValues(all);
  log_(ss, now, qty > 0 ? 'Konfirmasi incoming' : 'Batal konfirmasi incoming', `${po} · ${kode} · jadwal ${ke}${qty > 0 ? ' · ' + qty + (datang ? ' · sudah datang ' + datang : week ? ' · datang ' + week + ' ' + bulan : '') : ''}`);
  return { incK: readIncK_(ss, tz) };
}

/* ================= Konfirmasi Produksi ================= */
const KONF_COLS = 15;
// konf: [noMo, kode, nama, qty, uom, bomId, konversiKg, bulan, week, kodeEkstrak, kebutuhanEkstrakKg, moEkstrak, catatan, diubah, tanggalProduksi]
// TANGGAL PRODUKSI = Plotting Harian (1 MO = 1 tanggal, selalu di dalam BULAN/WEEK-nya)
function readKonf_(ss, tz) {
  return rows_(ss.getSheetByName(MRP_CONFIG.KONF_SHEET), KONF_COLS).map(r => [s_(r[0]), s_(r[1]), s_(r[2]), n_(r[3]), s_(r[4]), s_(r[5]), n_(r[6]),
    d_(r[7], tz, 'yyyy-MM'), s_(r[8]), s_(r[9]), n_(r[10]), s_(r[11]), s_(r[12]), d_(r[13], tz, 'yyyy-MM-dd HH:mm'), d_(r[14], tz, 'yyyy-MM-dd')]);
}
// rows: baris lengkap (tanpa DIUBAH) — ditambah / diganti per NO MO; del: daftar NO MO yang dihapus
function saveKonf_(ss, rows, del, file, now) {
  const sh = sheet_(ss, MRP_CONFIG.KONF_SHEET);
  const tz = ss.getSpreadsheetTimeZone();
  const map = new Map(readKonf_(ss, tz).map(r => [r[0], r]));
  let nAdd = 0, nUpd = 0, nDel = 0;
  (del || []).forEach(no => { if (map.delete(s_(no))) nDel++; });
  rows.forEach(r => {
    const no = s_(r[0]); if (!no || !s_(r[1])) return;
    const bulan = s_(r[7]), week = s_(r[8]);
    if (bulan && !/^\d{4}-\d{2}$/.test(bulan)) throw new Error('Bulan tidak dikenal untuk MO ' + no + ': ' + bulan);
    if (week && !/^W[1-5]$/.test(week)) throw new Error('Week tidak dikenal untuk MO ' + no + ': ' + week);
    const tgl = s_(r[13]);
    if (tgl && !/^\d{4}-\d{2}-\d{2}$/.test(tgl)) throw new Error('Tanggal produksi tidak valid untuk MO ' + no + ': ' + tgl);
    if (map.has(no)) nUpd++; else nAdd++;
    map.set(no, [no, s_(r[1]), s_(r[2]), Number(r[3]) || 0, s_(r[4]), s_(r[5]), r[6] === '' || r[6] === null ? '' : Number(r[6]) || 0,
      bulan, week, s_(r[9]), r[10] === '' || r[10] === null ? '' : Number(r[10]) || 0, s_(r[11]), s_(r[12]), now, tgl]);
  });
  const all = [...map.values()];
  if (s_(sh.getRange(1, KONF_COLS).getValue()) !== 'TANGGAL PRODUKSI') sh.getRange(1, KONF_COLS).setValue('TANGGAL PRODUKSI');
  const last = sh.getLastRow();
  if (last > 1) sh.getRange(2, 1, last - 1, KONF_COLS).clearContent();
  if (all.length) sh.getRange(2, 1, all.length, KONF_COLS).setValues(all);
  log_(ss, now, 'Konfirmasi produksi', `${file ? file + ' · ' : ''}${nAdd} MO baru, ${nUpd} diubah${nDel ? ', ' + nDel + ' dihapus' : ''}`);
  return { added: nAdd, updated: nUpd, deleted: nDel, konf: readKonf_(ss, tz) };
}

/* ================= PC / CP per MO ================= */
const CONS_COLS = 9;
// cons: [jenis, noMo, kodeSku, kodeMaterial, namaMaterial, qty, uom, file, diubah]
function readCons_(ss, tz) {
  return rows_(ss.getSheetByName(MRP_CONFIG.CONS_SHEET), CONS_COLS).map(r => [s_(r[0]), s_(r[1]), s_(r[2]), s_(r[3]), s_(r[4]), n_(r[5]), s_(r[6]), s_(r[7]),
    d_(r[8], tz, 'yyyy-MM-dd HH:mm')]);
}
// Ganti per MO: baris lama dengan JENIS sama dan NO MO yang ada di file dihapus, lalu diisi isi file.
// mos: [[noMo, kodeSku]] semua MO di file (termasuk yang barisnya kosong); rows: [[noMo, kodeSku, kodeMaterial, nama, qty, uom]]
function uploadCons_(ss, jenis, mos, rows, file, now) {
  const j = s_(jenis).toUpperCase();
  if (j !== 'PC' && j !== 'CP') throw new Error('Jenis file harus PC atau CP.');
  if (!mos.length) throw new Error('Tidak ada No MO di file.');
  const tz = ss.getSpreadsheetTimeZone();
  const set = new Set(mos.map(m => s_(m[0])));
  const keep = readCons_(ss, tz).filter(r => !(r[0] === j && set.has(r[1])));
  const has = new Set();
  const add = rows.map(r => { has.add(s_(r[0])); return [j, s_(r[0]), s_(r[1]), s_(r[2]), s_(r[3]), Number(r[4]) || 0, s_(r[5]), file, now]; })
    .filter(r => r[1] && r[3]);
  mos.forEach(m => { if (!has.has(s_(m[0]))) add.push([j, s_(m[0]), s_(m[1]), '', '', 0, '', file, now]); });
  const all = keep.concat(add);
  const sh = sheet_(ss, MRP_CONFIG.CONS_SHEET);
  const last = sh.getLastRow();
  if (last > 1) sh.getRange(2, 1, last - 1, CONS_COLS).clearContent();
  if (all.length) sh.getRange(2, 1, all.length, CONS_COLS).setValues(all);
  log_(ss, now, 'Upload ' + j, `${file || 'file'} · ${set.size} MO · ${add.filter(r => r[3]).length} baris material`);
  return { saved: add.length, mos: set.size, cons: readCons_(ss, tz) };
}

function delRow_(ss, kind, id, now) {
  const name = kind === 'adj' ? MRP_CONFIG.ADJ_SHEET : kind === 'inc' ? MRP_CONFIG.INC_SHEET : '';
  if (!name || !id) throw new Error('Baris yang dihapus tidak jelas.');
  const sh = sheet_(ss, name);
  const last = sh.getLastRow();
  const ids = last > 1 ? sh.getRange(2, 1, last - 1, 1).getDisplayValues().map(r => r[0]) : [];
  const at = ids.indexOf(String(id));
  if (at < 0) throw new Error('Baris sudah tidak ada. Muat ulang data.');
  const info = sh.getRange(at + 2, 1, 1, sh.getLastColumn()).getDisplayValues()[0].join(' · ');
  sh.deleteRow(at + 2);
  log_(ss, now, kind === 'adj' ? 'Hapus koreksi stok' : 'Hapus incoming manual', info);
  return {};
}

/* ================= Bantuan ================= */

// Ambil tab; kalau belum ada, dibuat lengkap dengan judul kolom dan format teks
function sheet_(ss, name) {
  let sh = ss.getSheetByName(name);
  const def = MRP_HEAD[name];
  if (!sh) {
    sh = ss.insertSheet(name);
    if (def) {
      sh.getRange(1, 1, 1, def.head.length).setValues([def.head]).setFontWeight('bold');
      sh.setFrozenRows(1);
    }
  }
  if (def && !sh.getRange(2, def.text[0]).getNumberFormat().startsWith('@')) {
    def.text.forEach(c => sh.getRange(2, c, sh.getMaxRows() - 1, 1).setNumberFormat('@'));
  }
  return sh;
}
function log_(ss, now, aksi, ringkasan) {
  const sh = sheet_(ss, MRP_CONFIG.LOG_SHEET);
  sh.getRange(sh.getLastRow() + 1, 1, 1, 3).setValues([[now, aksi, ringkasan]]);
}
function rows_(sh, cols) {
  if (!sh) return [];
  const last = sh.getLastRow();
  if (last < 2) return [];
  return sh.getRange(2, 1, last - 1, cols).getValues().filter(r => s_(r[0]) !== '');
}
function s_(v) { return String(v === null || v === undefined ? '' : v).trim(); }
function n_(v) { if (v === '' || v === null || v === undefined) return ''; const x = Number(v); return isNaN(x) ? '' : x; }
function d_(v, tz, f) {
  if (Object.prototype.toString.call(v) === '[object Date]') return Utilities.formatDate(v, tz, f);
  return s_(v);
}
function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}
