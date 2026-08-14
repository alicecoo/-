/* 询单原声分析器 · 便携版 · 纯浏览器运行，数据存 IndexedDB */

const DB_NAME = 'InquiryVoiceAnalyzer';
const DB_VER = 1;
const PAGE_SIZE = 30;

let messages = [];
let meta = {
  lastIndexedAt: null, fileCount: 0, sources: [], activeProductId: '',
  dateFilter: { enabled: false, startDate: null, endDate: null, preset: 'all', pickMode: 'day' },
  importedFiles: {},
  dataFolder: '',
};
let searchOffset = 0;
let calendarState = { monthOffset: 0, pickStart: null, pickEnd: null, pickMode: 'day' };
let isBusy = false;
let useServerStore = false;

async function detectServerMode() {
  try {
    const r = await fetch('/api/server-info');
    if (!r.ok) return false;
    const info = await r.json();
    useServerStore = !!info.sharedStore;
    return useServerStore;
  } catch {
    useServerStore = false;
    return false;
  }
}

async function loadFromServer() {
  showProgress('正在加载团队共享数据', 10, '从服务器读取…');
  await yieldToUI();
  const r = await fetch('/api/store');
  if (!r.ok) throw new Error('无法读取服务器数据');
  const data = await r.json();
  messages = data.messages || [];
  if (data.meta) meta = { ...meta, ...data.meta };
  ensureImportedFiles();
  ensureDateFilter();
  meta.messageCount = messages.length;
  meta.fileCount = Object.keys(meta.importedFiles).length;
  showProgress('正在加载团队共享数据', 70, `已读取 ${messages.length.toLocaleString()} 条原声`);
  await yieldToUI();
}

async function saveToServer() {
  showProgress('正在保存到服务器', 85, `写入 ${messages.length.toLocaleString()} 条…`);
  await yieldToUI();
  meta.messageCount = messages.length;
  meta.fileCount = Object.keys(ensureImportedFiles()).length;
  meta.lastIndexedAt = new Date().toISOString();
  const r = await fetch('/api/store', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ messages, meta }),
  });
  if (!r.ok) throw new Error('保存到服务器失败');
}

// ─── IndexedDB ───
function openDB() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VER);
    req.onerror = () => reject(req.error);
    req.onupgradeneeded = (e) => {
      const db = e.target.result;
      if (!db.objectStoreNames.contains('messages')) {
        const store = db.createObjectStore('messages', { keyPath: 'id' });
        store.createIndex('stage', 'stage', { unique: false });
        store.createIndex('productId', 'productId', { unique: false });
      }
      if (!db.objectStoreNames.contains('meta')) {
        db.createObjectStore('meta', { keyPath: 'key' });
      }
    };
    req.onsuccess = () => resolve(req.result);
  });
}

async function loadFromDB() {
  if (useServerStore) return loadFromServer();
  showProgress('正在加载本地索引', 10, '读取 IndexedDB…');
  await yieldToUI();
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(['messages', 'meta'], 'readonly');
    const msgs = [];
    tx.objectStore('messages').openCursor().onsuccess = (e) => {
      const c = e.target.result;
      if (c) { msgs.push(c.value); c.continue(); }
    };
    tx.oncomplete = async () => {
      messages = msgs;
      showProgress('正在加载本地索引', 70, `已读取 ${msgs.length.toLocaleString()} 条原声`);
      await yieldToUI();
      const metaTx = db.transaction('meta', 'readonly');
      const getReq = metaTx.objectStore('meta').get('main');
      getReq.onsuccess = () => {
        if (getReq.result) meta = { ...meta, ...getReq.result.value };
        ensureImportedFiles();
        ensureDateFilter();
        meta.messageCount = messages.length;
        meta.fileCount = Object.keys(meta.importedFiles).length;
        resolve();
      };
      getReq.onerror = () => resolve();
    };
    tx.onerror = () => reject(tx.error);
  });
}

async function saveToDB() {
  if (useServerStore) return saveToServer();
  showProgress('正在保存索引', 85, `写入 ${messages.length.toLocaleString()} 条…`);
  await yieldToUI();
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(['messages', 'meta'], 'readwrite');
    tx.objectStore('messages').clear();
    const store = tx.objectStore('messages');
    for (const m of messages) store.put(m);
    tx.objectStore('meta').put({
      key: 'main',
      value: {
        ...meta,
        messageCount: messages.length,
        fileCount: Object.keys(ensureImportedFiles()).length,
        lastIndexedAt: new Date().toISOString(),
      },
    });
    tx.oncomplete = () => {
      meta.lastIndexedAt = new Date().toISOString();
      meta.messageCount = messages.length;
      meta.fileCount = Object.keys(ensureImportedFiles()).length;
      resolve();
    };
    tx.onerror = () => reject(tx.error);
  });
}

async function clearDB() {
  messages = [];
  meta = {
    lastIndexedAt: null, fileCount: 0, messageCount: 0, sources: [], activeProductId: '',
    dateFilter: { enabled: false, startDate: null, endDate: null, preset: 'all', pickMode: 'day' },
    importedFiles: {},
    dataFolder: '',
  };
  if (useServerStore) {
    await fetch('/api/store', { method: 'DELETE' });
    return;
  }
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(['messages', 'meta'], 'readwrite');
    tx.objectStore('messages').clear();
    tx.objectStore('meta').clear();
    tx.oncomplete = resolve;
    tx.onerror = () => reject(tx.error);
  });
}

// ─── CSV Parser ───
function parseCsvLine(line) {
  const fields = [];
  let cur = '';
  let inQ = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (c === '"') {
      if (inQ && line[i + 1] === '"') { cur += '"'; i++; }
      else inQ = !inQ;
      continue;
    }
    if (c === ',' && !inQ) { fields.push(cur); cur = ''; continue; }
    cur += c;
  }
  fields.push(cur);
  return fields;
}

function normalizeStage(s) {
  s = (s || '').trim();
  if (/售前/.test(s)) return '售前';
  if (/售后/.test(s)) return '售后';
  if (/发货前/.test(s)) return '发货前';
  if (/发货后/.test(s)) return '发货后';
  return s || '未知';
}

function hashId(...parts) {
  let h = 0;
  const s = parts.join('|');
  for (let i = 0; i < s.length; i++) h = (Math.imul(31, h) + s.charCodeAt(i)) | 0;
  return 'msg_' + Math.abs(h).toString(36);
}

function mapRow(cols, header, sourceFile) {
  const h = header.map((x) => (x || '').trim());
  const idx = (names) => {
    for (const n of names) {
      const i = h.findIndex((x) => x === n || x.includes(n));
      if (i >= 0) return i;
    }
    return -1;
  };
  const get = (names) => {
    const i = idx(names);
    return i >= 0 ? (cols[i] || '').trim() : '';
  };

  const isCleaned = idx(['来源文件']) >= 0 || idx(['消息类型']) >= 0;
  let row;
  if (isCleaned) {
    row = {
      sourceFile: get(['来源文件']) || sourceFile,
      agent: get(['卖家昵称']),
      buyer: get(['买家昵称']),
      content: get(['消息']),
      msgType: get(['消息类型']),
      stage: get(['销售阶段']),
      productId: get(['商品ID']),
      time: get(['时间']),
      tag: get(['问题']),
    };
  } else {
    row = {
      sourceFile: sourceFile,
      agent: cols[0] || '',
      buyer: cols[1] || '',
      content: cols[2] || '',
      msgType: cols[3] || '',
      stage: cols[5] || '',
      productId: cols[7] || '',
      time: cols[8] || '',
      tag: cols[9] || '',
    };
  }

  const isCustomer = (row.msgType || '').includes('客户消息') || (!isCleaned && row.content);
  if (!isCustomer || !row.content || row.content === '客户消息') return null;

  row.stage = normalizeStage(row.stage);
  row.id = hashId(row.sourceFile, row.buyer, row.time, row.content);
  return enrichMessage(row, sourceFile);
}

// ─── Date parsing (filename + message time) ───
function pad2(n) { return String(n).padStart(2, '0'); }

function formatDateObj(d) {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

function parseDateFromFilename(name) {
  if (!name) return null;
  const base = name.replace(/\.csv$/i, '');
  let m = base.match(/(\d{4})(\d{2})(\d{2})-(\d{4})(\d{2})(\d{2})/);
  if (m) {
    return {
      start: `${m[1]}-${m[2]}-${m[3]}`,
      end: `${m[4]}-${m[5]}-${m[6]}`,
    };
  }
  m = base.match(/(\d{4})(\d{2})(\d{2})/g);
  if (m && m.length) {
    const last = m[m.length - 1];
    const y = last.slice(0, 4), mo = last.slice(4, 6), da = last.slice(6, 8);
    const iso = `${y}-${mo}-${da}`;
    return { start: iso, end: iso };
  }
  return null;
}

function parseMsgDate(timeStr) {
  if (!timeStr || timeStr.includes('#')) return null;
  const s = timeStr.trim();
  let m = s.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
  if (m) return `${m[1]}-${pad2(+m[2])}-${pad2(+m[3])}`;
  m = s.match(/^(\d{4})(\d{2})(\d{2})/);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  return null;
}

function enrichMessage(row, sourceFile) {
  const file = sourceFile || row.sourceFile || '';
  const fileDates = parseDateFromFilename(file);
  row.fileDateStart = fileDates?.start || null;
  row.fileDateEnd = fileDates?.end || null;
  row.msgDate = parseMsgDate(row.time) || row.fileDateStart || null;
  return row;
}

function backfillMessageDates() {
  let changed = false;
  for (const m of messages) {
    if (!m.msgDate && !m.fileDateStart) {
      enrichMessage(m, m.sourceFile);
      changed = true;
    }
  }
  return changed;
}

function getMessageDate(m) {
  return m.msgDate || m.fileDateStart || null;
}

function ensureDateFilter() {
  if (!meta.dateFilter) {
    meta.dateFilter = { enabled: false, startDate: null, endDate: null, preset: 'all', pickMode: 'day' };
  }
  return meta.dateFilter;
}

function getDataDateBounds() {
  let min = null, max = null;
  for (const m of messages) {
    const d = getMessageDate(m);
    if (!d) continue;
    if (!min || d < min) min = d;
    if (!max || d > max) max = d;
  }
  return { min, max };
}

function getDatesWithData() {
  const set = new Set();
  for (const m of messages) {
    const d = getMessageDate(m);
    if (d) set.add(d);
  }
  return set;
}

function getFileDateIndex() {
  const map = {};
  for (const m of messages) {
    const file = m.sourceFile || '未知文件';
    if (!map[file]) {
      const fd = parseDateFromFilename(file);
      map[file] = {
        file,
        dateStart: fd?.start || m.fileDateStart || null,
        dateEnd: fd?.end || m.fileDateEnd || null,
        count: 0,
      };
    }
    map[file].count++;
  }
  return Object.values(map).sort((a, b) => {
    const da = a.dateStart || '9999', db = b.dateStart || '9999';
    return da.localeCompare(db) || b.count - a.count;
  });
}

function addDays(iso, n) {
  const d = new Date(iso + 'T12:00:00');
  d.setDate(d.getDate() + n);
  return formatDateObj(d);
}

function getWeekRange(iso) {
  const d = new Date(iso + 'T12:00:00');
  const day = d.getDay();
  const diffToMon = day === 0 ? -6 : 1 - day;
  const mon = new Date(d);
  mon.setDate(d.getDate() + diffToMon);
  const sun = new Date(mon);
  sun.setDate(mon.getDate() + 6);
  return { start: formatDateObj(mon), end: formatDateObj(sun) };
}

function messageInDateRange(m, start, end) {
  const d = getMessageDate(m);
  if (!d) return false;
  if (start && d < start) return false;
  if (end && d > end) return false;
  return true;
}

function messageMatchesDateFilter(m) {
  const df = ensureDateFilter();
  if (!df.enabled || (!df.startDate && !df.endDate)) return true;
  return messageInDateRange(m, df.startDate, df.endDate);
}

function parseCsvText(text, sourceFile) {
  const lines = text.split(/\r?\n/).filter((l) => l.trim());
  if (lines.length < 2) return [];
  const header = parseCsvLine(lines[0]);
  const out = [];
  for (let i = 1; i < lines.length; i++) {
    try {
      const row = mapRow(parseCsvLine(lines[i]), header, sourceFile);
      if (row) out.push(row);
    } catch {}
  }
  return out;
}

async function readFileText(file) {
  const buf = await file.arrayBuffer();
  let text = new TextDecoder('utf-8').decode(buf);
  if (text.includes('\ufffd')) {
    try { text = new TextDecoder('gbk').decode(buf); } catch {}
  }
  return text;
}

function upsertMessages(newMsgs, source) {
  const map = new Map(messages.map((m) => [m.id, m]));
  let added = 0, updated = 0;
  for (const m of newMsgs) {
    if (map.has(m.id)) { map.set(m.id, { ...map.get(m.id), ...m }); updated++; }
    else { map.set(m.id, m); added++; }
  }
  messages = Array.from(map.values());
  return { added, updated };
}

function ensureImportedFiles() {
  if (!meta.importedFiles) meta.importedFiles = {};
  return meta.importedFiles;
}

function getFileDateKey(name) {
  const fd = parseDateFromFilename(name);
  if (!fd) return null;
  return fd.start === fd.end ? fd.start : `${fd.start}_${fd.end}`;
}

function getImportedDateKeys() {
  const keys = new Set();
  for (const info of Object.values(ensureImportedFiles())) {
    if (info.dateKey) keys.add(info.dateKey);
  }
  return keys;
}

function isFileAlreadyImported(fileName) {
  const imp = ensureImportedFiles();
  if (imp[fileName]) return { reason: 'same_file', info: imp[fileName] };
  const dateKey = getFileDateKey(fileName);
  if (dateKey) {
    for (const info of Object.values(imp)) {
      if (info.dateKey === dateKey) return { reason: 'same_date', info, dateKey };
    }
  }
  return null;
}

function registerImportedFile(fileName, messageCount) {
  const imp = ensureImportedFiles();
  imp[fileName] = {
    name: fileName,
    dateKey: getFileDateKey(fileName),
    messageCount,
    importedAt: new Date().toISOString(),
  };
  if (!meta.sources.includes(fileName)) meta.sources.push(fileName);
  meta.fileCount = Object.keys(imp).length;
}

function rebuildImportedFilesFromMessages() {
  if (Object.keys(ensureImportedFiles()).length) return false;
  if (!messages.length) return false;
  const counts = {};
  for (const m of messages) {
    const f = m.sourceFile || '未知文件';
    counts[f] = (counts[f] || 0) + 1;
  }
  for (const [name, count] of Object.entries(counts)) {
    registerImportedFile(name, count);
  }
  return true;
}

function getImportedDayCount() {
  const dates = new Set();
  for (const info of Object.values(ensureImportedFiles())) {
    if (info.dateKey && !info.dateKey.includes('_')) dates.add(info.dateKey);
    else if (info.dateKey) dates.add(info.dateKey.split('_')[0]);
  }
  return dates.size;
}

async function importCsvByName(fileName, text) {
  const msgs = parseCsvText(text, fileName).map((m) => enrichMessage(m, fileName));
  const { added, updated } = upsertMessages(msgs, fileName);
  registerImportedFile(fileName, msgs.length);
  return { added, updated, count: msgs.length };
}

async function importCsvEntries(entries, progressTitle, { quiet = false } = {}) {
  const toImport = [];
  const skipped = [];
  for (const entry of entries) {
    const dup = isFileAlreadyImported(entry.name);
    if (dup) skipped.push({ name: entry.name, ...dup });
    else toImport.push(entry);
  }

  if (!toImport.length) {
    const msg = skipped.length === 1
      ? `「${skipped[0].name}」已导入过，已跳过`
      : skipped.length
        ? `全部 ${skipped.length} 个文件均已导入过，无需重复导入`
        : '文件夹中没有 CSV 文件';
    if (!quiet) toast(msg);
    setStatus(msg);
    renderImportFileList(skipped, []);
    return { totalAdded: 0, totalUpdated: 0, skipped, imported: [] };
  }

  setBusy(true);
  let totalAdded = 0, totalUpdated = 0;

  try {
    for (let i = 0; i < toImport.length; i++) {
      const entry = toImport[i];
      const pct = Math.round(((i + 0.2) / toImport.length) * 80);
      showProgress(progressTitle || '正在导入 CSV', pct, `${i + 1} / ${toImport.length}：${entry.name}`);
      setStatus(`正在索引 ${i + 1} / ${toImport.length}：${entry.name}`);
      await yieldToUI();
      try {
        const text = typeof entry.getText === 'function' ? await entry.getText() : entry.text;
        showProgress(progressTitle || '正在导入 CSV', pct + 5, `${entry.name} · 解析中…`);
        await yieldToUI();
        const { added, updated } = await importCsvByName(entry.name, text);
        totalAdded += added;
        totalUpdated += updated;
      } catch (e) {
        console.warn('skip', entry.name, e);
      }
    }

    showProgress('正在保存索引', 88, '写入本地数据库…');
    await saveToDB();
    showProgress('正在刷新分析', 95, '更新图表…');
    await refreshAll(false);

    const skipNote = skipped.length ? `，跳过 ${skipped.length} 个已导入文件` : '';
    setStatus(`完成：新增 ${totalAdded}，更新 ${totalUpdated}，共 ${messages.length.toLocaleString()} 条${skipNote}`);
    toast(`导入完成：${messages.length.toLocaleString()} 条原声${skipNote}`);
    renderImportFileList(skipped, toImport.map((e) => e.name));
    updateFilterUI();
    return { totalAdded, totalUpdated, skipped, imported: toImport.map((e) => e.name) };
  } finally {
    hideProgress();
    setBusy(false);
  }
}

async function importFiles(fileList) {
  const files = Array.from(fileList).filter((f) => f.name.toLowerCase().endsWith('.csv'));
  if (!files.length) { toast('未找到 CSV 文件'); return; }

  const entries = files.map((f) => ({
    name: f.name,
    getText: () => readFileText(f),
  }));
  await importCsvEntries(entries, '正在导入 CSV');
}

// ─── Fixed data folder (server API) ───
async function fetchServerConfig() {
  try {
    const res = await fetch('/api/config');
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

function updateDataFolderUI(cfg) {
  const input = document.getElementById('dataFolderPath');
  const status = document.getElementById('dataFolderStatus');
  const folder = cfg?.dataFolder || meta.dataFolder || '';
  if (input) input.value = folder;
  if (status) {
    if (!folder) {
      status.textContent = '尚未设置数据源文件夹 · 数据目前来自浏览器本地索引（IndexedDB）';
    } else if (cfg && cfg.valid === false) {
      status.textContent = `已保存路径但文件夹不存在：${folder}`;
    } else {
      const fc = cfg?.fileCount ?? '—';
      status.textContent = `当前固定读取：${folder}（发现 ${fc} 个 CSV）`;
    }
  }
}

async function saveDataFolderPath(silent) {
  const input = document.getElementById('dataFolderPath');
  const path = (input?.value || '').trim();
  showProgress('正在保存文件夹设置', 30, path || '清除设置');
  setBusy(true);
  try {
    const res = await fetch('/api/config', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ dataFolder: path }),
    });
    const data = await res.json();
    if (!data.ok) {
      toast(data.error || '保存失败');
      return false;
    }
    meta.dataFolder = data.dataFolder || path;
    await saveToDB();
    const cfg = await fetchServerConfig();
    updateDataFolderUI(cfg);
    if (!silent) toast(path ? '数据源文件夹已固定' : '已清除文件夹设置');
    return true;
  } catch {
    toast('无法连接本地服务，请通过 启动.bat 打开');
    return false;
  } finally {
    hideProgress();
    setBusy(false);
  }
}

async function pickDataFolder() {
  setBusy(true);
  showProgress('请选择文件夹', 20, '正在打开系统文件夹选择器…');
  try {
    const res = await fetch('/api/pick-folder', { method: 'POST' });
    const data = await res.json();
    if (data.cloud) {
      toast('云端模式请直接「导入 CSV」上传文件');
      return;
    }
    if (data.cancelled) {
      toast('已取消选择');
      return;
    }
    if (!data.ok || !data.dataFolder) {
      toast(data.error || '选择失败');
      return;
    }
    meta.dataFolder = data.dataFolder;
    const input = document.getElementById('dataFolderPath');
    if (input) input.value = data.dataFolder;
    await saveToDB();
    const cfg = await fetchServerConfig();
    updateDataFolderUI(cfg);
    toast(`已固定数据源：${data.dataFolder}`);
    await scanFixedFolder(false);
  } catch {
    toast('无法打开文件夹选择器，请通过 启动.bat 打开');
  } finally {
    hideProgress();
    setBusy(false);
  }
}

async function scanFixedFolder(showToastIfEmpty = true, quiet = false) {
  const cfg = await fetchServerConfig();
  if (!cfg?.dataFolder) {
    if (showToastIfEmpty) toast('请先在设置中选择数据源文件夹');
    updateDataFolderUI(cfg);
    return;
  }
  meta.dataFolder = cfg.dataFolder;
  updateDataFolderUI(cfg);

  showProgress('正在扫描文件夹', 15, cfg.dataFolder);
  setBusy(true);
  try {
    const listRes = await fetch('/api/list-files');
    const listData = await listRes.json();
    if (!listData.ok) {
      toast(listData.error || '扫描失败');
      return;
    }
    const files = listData.files || [];
    if (!files.length) {
      toast('该文件夹中没有 CSV 文件');
      setDataFolderStatus(`文件夹为空：${cfg.dataFolder}`);
      return;
    }

    const entries = files.map((f) => ({
      name: f.name,
      getText: async () => {
        const r = await fetch('/api/read-file?name=' + encodeURIComponent(f.name));
        if (!r.ok) throw new Error('read failed');
        return r.text();
      },
    }));

    await importCsvEntries(entries, '正在扫描数据源文件夹', { quiet });
  } catch (e) {
    toast('扫描失败：' + e.message);
  } finally {
    hideProgress();
    setBusy(false);
  }
}

function setDataFolderStatus(text) {
  const el = document.getElementById('dataFolderStatus');
  if (el) el.textContent = text;
}

async function loadServerDataFolder(autoScan) {
  const cfg = await fetchServerConfig();
  if (cfg?.dataFolder) meta.dataFolder = cfg.dataFolder;
  updateDataFolderUI(cfg);
  if (autoScan && cfg?.dataFolder && cfg.valid) {
    await scanFixedFolder(false, true);
  }
  return cfg;
}

// ─── Product ID filter ───
function normalizeProductId(id) {
  return (id || '').trim();
}

function messageMatchesProductId(m, productId) {
  if (!productId) return true;
  const pid = normalizeProductId(m.productId);
  const filter = normalizeProductId(productId);
  if (!pid || !filter) return false;
  return pid === filter || pid.includes(filter) || filter.includes(pid);
}

function getActiveMessages() {
  let list = messages;
  const filter = normalizeProductId(meta.activeProductId);
  if (filter) list = list.filter((m) => messageMatchesProductId(m, filter));
  list = list.filter((m) => messageMatchesDateFilter(m));
  return list;
}

function getProductIdList() {
  const counts = {};
  for (const m of messages) {
    const pid = normalizeProductId(m.productId);
    if (!pid) continue;
    counts[pid] = (counts[pid] || 0) + 1;
  }
  return Object.entries(counts)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 12)
    .map(([id, count]) => ({ id, count }));
}

function updateFilterUI() {
  const filter = normalizeProductId(meta.activeProductId);
  const input = document.getElementById('globalProductId');
  const status = document.getElementById('filterStatus');
  const chips = document.getElementById('productIdChips');
  if (!status) return;

  if (input && filter) input.value = filter;

  const active = getActiveMessages();
  if (filter) {
    status.textContent = `已筛选商品 ID：${filter} · 当前分析 ${active.length.toLocaleString()} / ${messages.length.toLocaleString()} 条原声`;
    status.classList.add('active');
  } else {
    status.textContent = messages.length
      ? `尚未筛选 · 共 ${messages.length.toLocaleString()} 条原声，填写商品 ID 后点击「应用筛选」`
      : '尚未筛选 · 导入 CSV 后填写商品 ID，全部分析将只基于该商品';
    status.classList.remove('active');
  }

  if (!chips) return;
  const list = getProductIdList();
  chips.innerHTML = list.length
    ? '<span class="chip-label">快捷选择：</span>' + list.map(({ id, count }) =>
        `<button type="button" class="product-chip" data-pid="${esc(id)}">${esc(id)}<small>(${count})</small></button>`
      ).join('')
    : '';
  chips.querySelectorAll('.product-chip').forEach((btn) => {
    btn.onclick = () => {
      document.getElementById('globalProductId').value = btn.dataset.pid;
      applyFilter();
    };
  });
}

async function applyFilter() {
  const val = normalizeProductId(document.getElementById('globalProductId').value);
  if (!val) {
    toast('请先填写商品 ID');
    return;
  }
  setBusy(true);
  showProgress('正在应用商品筛选', 20, `匹配商品 ID：${val}`);
  await yieldToUI();
  const matched = messages.filter((m) => messageMatchesProductId(m, val)).length;
  if (!matched) {
    hideProgress();
    setBusy(false);
    toast(`未找到商品 ID「${val}」相关的原声，请检查 ID 或导入数据`);
    return;
  }
  meta.activeProductId = val;
  showProgress('正在应用商品筛选', 55, `找到 ${matched.toLocaleString()} 条原声`);
  await saveToDB();
  showProgress('正在刷新分析', 80, '更新图表…');
  searchOffset = 0;
  await refreshAll(false);
  hideProgress();
  setBusy(false);
  toast(`已筛选商品 ${val}：${matched.toLocaleString()} 条原声`);
  if (document.getElementById('panel-search').classList.contains('active')) doSearch(true);
}

async function clearFilter() {
  setBusy(true);
  showProgress('正在取消商品筛选', 40, '恢复全部商品…');
  meta.activeProductId = '';
  const input = document.getElementById('globalProductId');
  if (input) input.value = '';
  await saveToDB();
  showProgress('正在刷新分析', 75, '…');
  searchOffset = 0;
  await refreshAll(false);
  hideProgress();
  setBusy(false);
  toast('已取消筛选，显示全部商品');
  if (document.getElementById('panel-search').classList.contains('active')) doSearch(true);
}

// ─── Date range filter & calendar ───
function formatDateRangeLabel(start, end) {
  if (!start && !end) return '全部日期';
  if (start === end) return start;
  return `${start} ~ ${end}`;
}

function updateDateFilterUI() {
  const df = ensureDateFilter();
  const display = document.getElementById('dateRangeDisplay');
  const status = document.getElementById('dateFilterStatus');
  const fileIndex = document.getElementById('fileDateIndex');
  const panel = document.getElementById('datePickerPanel');
  if (!display) return;

  display.textContent = df.enabled
    ? formatDateRangeLabel(df.startDate, df.endDate)
    : '全部日期';

  document.querySelectorAll('.date-preset').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.preset === df.preset);
  });

  if (status) {
    const active = getActiveMessages().length;
    if (df.enabled) {
      const modeLabel = df.pickMode === 'week' ? '按周' : '按天';
      status.textContent = `已筛选 ${formatDateRangeLabel(df.startDate, df.endDate)}（${modeLabel}）· 当前分析 ${active.toLocaleString()} 条`;
      status.classList.add('active');
    } else {
      status.textContent = messages.length
        ? '未限定日期 · 可选择下方快捷范围或在日历中点选'
        : '导入 CSV 后，文件名将自动识别日期（如 20260720-20260720）';
      status.classList.remove('active');
    }
  }

  if (fileIndex && messages.length) {
    const files = getFileDateIndex().slice(0, 20);
    fileIndex.innerHTML = files.length
      ? '<span class="chip-label">已索引文件（按日期）：</span>' + files.map((f) => {
          const label = f.dateStart
            ? (f.dateStart === f.dateEnd ? f.dateStart : `${f.dateStart}~${f.dateEnd}`)
            : '日期未知';
          return `<button type="button" class="file-date-chip" data-start="${esc(f.dateStart || '')}" data-end="${esc(f.dateEnd || f.dateStart || '')}" title="${esc(f.file)}">${esc(label)}<small>(${f.count})</small></button>`;
        }).join('')
      : '';
    fileIndex.querySelectorAll('.file-date-chip').forEach((btn) => {
      btn.onclick = () => {
        if (!btn.dataset.start) { toast('该文件无法从文件名识别日期'); return; }
        calendarState.pickStart = btn.dataset.start;
        calendarState.pickEnd = btn.dataset.end || btn.dataset.start;
        calendarState.pickMode = 'day';
        applyDateFilter('custom', calendarState.pickStart, calendarState.pickEnd, 'day');
      };
    });
  }

  if (panel && !panel.classList.contains('hidden')) renderCalendars();
}

function showDatePicker(show) {
  const panel = document.getElementById('datePickerPanel');
  if (!panel) return;
  panel.classList.toggle('hidden', !show);
  if (show) renderCalendars();
}

function renderCalendars() {
  const leftEl = document.getElementById('calLeft');
  const rightEl = document.getElementById('calRight');
  if (!leftEl || !rightEl) return;

  const now = new Date();
  const base = new Date(now.getFullYear(), now.getMonth() + calendarState.monthOffset, 1);
  const leftMonth = new Date(base);
  const rightMonth = new Date(base.getFullYear(), base.getMonth() + 1, 1);

  leftEl.innerHTML = renderMonthCalendar(leftMonth);
  rightEl.innerHTML = renderMonthCalendar(rightMonth);

  [leftEl, rightEl].forEach((el) => {
    el.querySelectorAll('.cal-day[data-date]').forEach((cell) => {
      cell.onclick = () => onCalendarDayClick(cell.dataset.date);
    });
  });
}

function renderMonthCalendar(monthDate) {
  const y = monthDate.getFullYear();
  const mo = monthDate.getMonth();
  const title = `${y}年 ${mo + 1}月`;
  const firstDow = new Date(y, mo, 1).getDay();
  const startPad = firstDow === 0 ? 6 : firstDow - 1;
  const daysInMonth = new Date(y, mo + 1, 0).getDate();
  const dataDates = getDatesWithData();
  const df = ensureDateFilter();
  const pickStart = calendarState.pickStart || df.startDate;
  const pickEnd = calendarState.pickEnd || df.endDate;

  let html = `<div class="cal-head"><span class="cal-title">${title}</span></div>`;
  html += '<div class="cal-weekdays"><span>一</span><span>二</span><span>三</span><span>四</span><span>五</span><span>六</span><span>日</span></div>';
  html += '<div class="cal-grid">';

  for (let i = 0; i < startPad; i++) html += '<span class="cal-day empty"></span>';

  for (let d = 1; d <= daysInMonth; d++) {
    const iso = `${y}-${pad2(mo + 1)}-${pad2(d)}`;
    let cls = 'cal-day';
    if (dataDates.has(iso)) cls += ' has-data';
    if (pickStart && pickEnd && iso >= pickStart && iso <= pickEnd) cls += ' in-range';
    if (iso === pickStart || iso === pickEnd) cls += ' selected';
    html += `<button type="button" class="${cls}" data-date="${iso}">${d}</button>`;
  }
  html += '</div>';
  return html;
}

function onCalendarDayClick(iso) {
  const mode = calendarState.pickMode || ensureDateFilter().pickMode || 'day';

  if (mode === 'week') {
    const wr = getWeekRange(iso);
    calendarState.pickStart = wr.start;
    calendarState.pickEnd = wr.end;
    renderCalendars();
    return;
  }

  if (!calendarState.pickStart || (calendarState.pickStart && calendarState.pickEnd)) {
    calendarState.pickStart = iso;
    calendarState.pickEnd = null;
  } else {
    if (iso < calendarState.pickStart) {
      calendarState.pickEnd = calendarState.pickStart;
      calendarState.pickStart = iso;
    } else {
      calendarState.pickEnd = iso;
    }
  }
  renderCalendars();
}

async function applyDateFilter(preset, start, end, pickMode) {
  const df = ensureDateFilter();
  const pick = pickMode || df.pickMode || 'day';

  setBusy(true);
  showProgress('正在应用日期筛选', 25, preset === 'all' ? '恢复全部日期…' : formatDateRangeLabel(start, end));
  await yieldToUI();

  if (preset !== 'all') {
    const productFilter = normalizeProductId(meta.activeProductId);
    const matched = messages.filter((m) => {
      if (productFilter && !messageMatchesProductId(m, productFilter)) return false;
      return messageInDateRange(m, start, end);
    }).length;
    if (!matched) {
      hideProgress();
      setBusy(false);
      toast('该日期范围内没有原声数据');
      return false;
    }
    showProgress('正在应用日期筛选', 50, `匹配 ${matched.toLocaleString()} 条原声`);
    await yieldToUI();
  }

  df.preset = preset;
  df.pickMode = pick;
  calendarState.pickMode = pick;

  if (preset === 'all') {
    df.enabled = false;
    df.startDate = null;
    df.endDate = null;
    calendarState.pickStart = null;
    calendarState.pickEnd = null;
  } else {
    df.enabled = true;
    df.startDate = start;
    df.endDate = end;
    calendarState.pickStart = start;
    calendarState.pickEnd = end;
  }

  showProgress('正在保存并刷新', 75, '…');
  await saveToDB();
  searchOffset = 0;
  await refreshAll(false);
  hideProgress();
  setBusy(false);
  if (document.getElementById('panel-search').classList.contains('active')) doSearch(true);
  return true;
}

async function confirmDatePicker() {
  const start = calendarState.pickStart;
  const end = calendarState.pickEnd || start;
  if (!start) {
    toast('请先在日历中选择日期');
    return;
  }
  const days = Math.round((new Date(end + 'T12:00:00') - new Date(start + 'T12:00:00')) / 86400000) + 1;
  if (days > 31 && calendarState.pickMode === 'day') {
    toast('按天模式最多选择 31 天');
    return;
  }
  const ok = await applyDateFilter('custom', start, end, calendarState.pickMode);
  if (ok) toast(`已应用：${formatDateRangeLabel(start, end)}`);
}

async function applyDatePreset(preset) {
  const bounds = getDataDateBounds();
  const maxDate = bounds.max || formatDateObj(new Date());
  let start = null, end = null, pickMode = 'day';

  if (preset === 'all') {
    showDatePicker(false);
    await applyDateFilter('all', null, null, 'day');
    toast('已显示全部日期');
    return;
  }

  if (preset === '7d') {
    start = addDays(maxDate, -6);
    end = maxDate;
  } else if (preset === '30d') {
    start = addDays(maxDate, -29);
    end = maxDate;
  } else if (preset === 'day') {
    pickMode = 'day';
    calendarState.pickMode = 'day';
    const hint = document.getElementById('calHint');
    if (hint) hint.textContent = '按天：点选起止日期（最多 31 天）';
    showDatePicker(true);
    updateDateFilterUI();
    return;
  } else if (preset === 'week') {
    pickMode = 'week';
    calendarState.pickMode = 'week';
    const hint = document.getElementById('calHint');
    if (hint) hint.textContent = '按周：点击任意一天，自动选中该周（周一至周日）';
    showDatePicker(true);
    updateDateFilterUI();
    return;
  } else if (preset === 'month') {
    const d = new Date(maxDate + 'T12:00:00');
    start = `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-01`;
    end = formatDateObj(new Date(d.getFullYear(), d.getMonth() + 1, 0));
  } else if (preset === 'custom') {
    showDatePicker(true);
    updateDateFilterUI();
    return;
  }

  showDatePicker(false);
  const ok = await applyDateFilter(preset, start, end, pickMode);
  if (ok) toast(`已筛选：${formatDateRangeLabel(start, end)}`);
}

async function clearDateFilter() {
  calendarState.pickStart = null;
  calendarState.pickEnd = null;
  showDatePicker(false);
  await applyDateFilter('all', null, null, 'day');
}

// ─── Analysis ───
const PRESALE = new Set(['售前', '发货前']);
const AFTERSALE = new Set(['售后', '发货后']);

function sortEntries(obj) {
  return Object.entries(obj).sort((a, b) => b[1] - a[1]).map(([name, count]) => ({ name, count }));
}

function analyzeOverview() {
  const list = getActiveMessages();
  const byStage = {}, byTag = {}, byMonth = {};
  for (const m of list) {
    byStage[m.stage] = (byStage[m.stage] || 0) + 1;
    const tag = m.tag || '未识别';
    byTag[tag] = (byTag[tag] || 0) + 1;
    const mo = (m.time || '').slice(0, 7);
    if (mo) byMonth[mo] = (byMonth[mo] || 0) + 1;
  }
  const presale = list.filter((m) => PRESALE.has(m.stage)).length;
  const aftersale = list.filter((m) => AFTERSALE.has(m.stage)).length;
  const total = list.length;
  return {
    total, presale, aftersale,
    presalePct: total ? ((presale / total) * 100).toFixed(1) : 0,
    aftersalePct: total ? ((aftersale / total) * 100).toFixed(1) : 0,
    byStage: sortEntries(byStage),
    topTags: sortEntries(byTag).slice(0, 20),
    byMonth: sortEntries(byMonth),
  };
}

function analyzeStage(stage) {
  const list = getActiveMessages().filter((m) => m.stage === stage);
  const byTag = {};
  const buyers = new Set();
  for (const m of list) {
    byTag[m.tag || '未识别'] = (byTag[m.tag || '未识别'] || 0) + 1;
    if (m.buyer) buyers.add(m.buyer);
  }
  return { total: list.length, uniqueBuyers: buyers.size, topTags: sortEntries(byTag).slice(0, 25) };
}

function searchMessages(q, stage, productId, offset, limit) {
  const tokens = (q || '').toLowerCase().split(/\s+/).filter(Boolean);
  let list = getActiveMessages();
  if (stage) list = list.filter((m) => m.stage === stage);
  if (productId) list = list.filter((m) => (m.productId || '').includes(productId));
  if (tokens.length) {
    list = list.filter((m) => {
      const hay = `${m.content} ${m.buyer} ${m.tag} ${m.productId}`.toLowerCase();
      return tokens.every((t) => hay.includes(t));
    });
  }
  const total = list.length;
  return { total, items: list.slice(offset, offset + limit) };
}

// ─── UI ───
function yieldToUI() {
  return new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0)));
}

function showProgress(title, pct, detail) {
  const box = document.getElementById('globalProgress');
  const fill = document.getElementById('globalProgressFill');
  const titleEl = document.getElementById('globalProgressTitle');
  const detailEl = document.getElementById('globalProgressDetail');
  if (!box) return;
  box.classList.remove('hidden');
  if (titleEl) titleEl.textContent = title || '处理中…';
  if (detailEl) detailEl.textContent = detail || '';
  if (fill) fill.style.width = `${Math.max(0, Math.min(100, pct || 0))}%`;
}

function hideProgress() {
  const box = document.getElementById('globalProgress');
  const fill = document.getElementById('globalProgressFill');
  if (fill) fill.style.width = '100%';
  setTimeout(() => {
    if (box) box.classList.add('hidden');
    if (fill) fill.style.width = '0%';
  }, 280);
}

function setBusy(busy) {
  isBusy = busy;
  document.body.classList.toggle('busy', busy);
}

function renderImportFileList(skipped, imported) {
  const el = document.getElementById('importFileList');
  if (!el) return;
  const parts = [];
  if (imported.length) {
    parts.push(`<div><strong>本次新导入 ${imported.length} 个：</strong>${imported.map(esc).join('、')}</div>`);
  }
  if (skipped.length) {
    parts.push(`<div><strong>已跳过 ${skipped.length} 个（本地已有）：</strong>${skipped.map((s) => {
      const note = s.reason === 'same_date' ? `同日已有 ${esc(s.info?.name || '')}` : '同名文件';
      return `${esc(s.name)}<small>（${note}）</small>`;
    }).join('、')}</div>`);
  }
  el.innerHTML = parts.join('') || '';
}

async function loadShareInfo() {
  const box = document.getElementById('shareUrls');
  const mode = document.getElementById('shareMode');
  if (!box) return;
  try {
    const r = await fetch('/api/server-info');
    if (!r.ok) throw new Error('no server');
    const info = await r.json();
    const items = [];
    if (info.publicUrl) {
      items.push({ label: '云端访问（发给同事）', url: info.publicUrl });
    } else if (info.cloud) {
      items.push({ label: '当前访问地址', url: location.origin + '/' });
    }
    if (info.local && !info.cloud) items.push({ label: '本机访问', url: info.local });
    (info.lan || []).forEach((u, i) => items.push({ label: `局域网同事 ${i + 1}`, url: u }));
    if (!items.length && info.local) items.push({ label: '本机访问', url: info.local });
    box.innerHTML = items.map((it) =>
      `<div class="share-url"><div class="label">${esc(it.label)}</div><a href="${esc(it.url)}" target="_blank" rel="noopener">${esc(it.url)}</a></div>`
    ).join('');
    if (mode) {
      const authNote = info.needsAuth ? ' · 已启用访问口令' : '';
      const cloudNote = info.cloud ? '云端模式 · 上传 CSV 即可，无需同一局域网' : '局域网团队模式';
      mode.textContent = `${cloudNote}${authNote} · 服务器 ${(info.messageCount || 0).toLocaleString()} 条原声`;
    }
    window.__teamShareUrl = info.publicUrl || (info.lan && info.lan[0]) || info.local || (location.origin + '/');
  } catch {
    box.innerHTML = '<p class="hint">请通过「启动.bat」或云端服务运行后，此处会显示访问链接</p>';
    if (mode) mode.textContent = '';
  }
}

function updateLoadedBanner() {
  const empty = document.getElementById('emptyBanner');
  const loaded = document.getElementById('loadedBanner');
  const text = document.getElementById('loadedBannerText');
  if (!empty || !loaded) return;
  if (messages.length) {
    empty.style.display = 'none';
    loaded.classList.remove('hidden');
    const days = getImportedDayCount();
    const files = Object.keys(ensureImportedFiles()).length;
    if (text) {
      const modeNote = useServerStore ? '（团队共享）' : '';
      text.textContent = `已加载 ${messages.length.toLocaleString()} 条原声${modeNote}（${days || files} 天 / ${files} 个文件）`;
    }
  } else {
    empty.style.display = 'block';
    loaded.classList.add('hidden');
  }
}

function toast(msg) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.classList.remove('hidden');
  setTimeout(() => el.classList.add('hidden'), 3500);
}

function setStatus(t) {
  document.getElementById('importStatus').textContent = t;
}

function esc(s) {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function highlight(text, q) {
  if (!q || !text) return esc(text);
  const re = new RegExp(`(${q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})`, 'gi');
  return esc(text).replace(re, '<mark>$1</mark>');
}

function renderBarList(el, items) {
  const max = items[0]?.count || 1;
  el.innerHTML = items.map((item) => `
    <div class="bar-item">
      <span class="name" title="${esc(item.name)}">${esc(item.name)}</span>
      <span class="count">${item.count}</span>
      <div class="track"><div class="fill" style="width:${(item.count / max) * 100}%"></div></div>
    </div>`).join('');
}

async function loadDashboard() {
  updateLoadedBanner();
  const d = analyzeOverview();
  const filter = normalizeProductId(meta.activeProductId);
  const df = ensureDateFilter();
  const filterLabel = filter
    ? `<div class="stat-card"><div class="value" style="font-size:1rem">${esc(filter)}</div><div class="label">当前商品 ID</div></div>`
    : '';
  const dateLabel = df.enabled
    ? `<div class="stat-card"><div class="value" style="font-size:0.95rem">${esc(formatDateRangeLabel(df.startDate, df.endDate))}</div><div class="label">日期范围</div></div>`
    : '';
  document.getElementById('statsGrid').innerHTML = `
    ${filterLabel}
    ${dateLabel}
    <div class="stat-card"><div class="value">${d.total.toLocaleString()}</div><div class="label">${filter ? '筛选后原声' : '客户原声总数'}</div></div>
    <div class="stat-card presale"><div class="value">${d.presale.toLocaleString()}</div><div class="label">售前 (${d.presalePct}%)</div></div>
    <div class="stat-card aftersale"><div class="value">${d.aftersale.toLocaleString()}</div><div class="label">售后 (${d.aftersalePct}%)</div></div>
    <div class="stat-card"><div class="value">${meta.fileCount || 0}</div><div class="label">已导入 CSV 文件</div></div>
    <div class="stat-card"><div class="value">${meta.lastIndexedAt ? new Date(meta.lastIndexedAt).toLocaleDateString('zh-CN') : '—'}</div><div class="label">最近索引</div></div>`;
  renderBarList(document.getElementById('stageChart'), d.byStage);
  renderBarList(document.getElementById('tagChart'), d.topTags);
  renderBarList(document.getElementById('monthChart'), d.byMonth);
}

function loadStagePanel(stage, statsId, tagsId) {
  const d = analyzeStage(stage);
  document.getElementById(statsId).innerHTML = `
    <span>消息数 <strong>${d.total.toLocaleString()}</strong></span>
    <span>独立买家 <strong>${d.uniqueBuyers.toLocaleString()}</strong></span>`;
  renderBarList(document.getElementById(tagsId), d.topTags);
}

function doSearch(reset = true) {
  if (reset) searchOffset = 0;
  const q = document.getElementById('searchInput').value.trim();
  const stage = document.getElementById('searchStage').value;
  const productId = document.getElementById('searchProduct').value.trim();
  const data = searchMessages(q, stage, productId, searchOffset, PAGE_SIZE);

  document.getElementById('searchMeta').textContent =
    `共 ${data.total.toLocaleString()} 条` + (q ? ` · 「${q}」` : '') + (stage ? ` · ${stage}` : '');

  const box = document.getElementById('searchResults');
  if (!data.items.length) {
    box.innerHTML = '<p style="color:var(--muted)">暂无结果，请先导入 CSV 或调整条件</p>';
  } else {
    box.innerHTML = data.items.map((m) => `
      <div class="result-item">
        <div class="result-meta">
          <span class="badge stage-${esc(m.stage)}">${esc(m.stage)}</span>
          <span class="badge">${esc(m.buyer)}</span>
          <span class="badge">${esc(m.productId)}</span>
          <span class="badge">${esc(m.time)}</span>
        </div>
        <div class="result-content">${highlight(m.content, q)}</div>
        ${m.tag ? `<div class="result-tag">标签：${esc(m.tag)}</div>` : ''}
      </div>`).join('');
  }

  document.getElementById('pageInfo').textContent =
    `${searchOffset + 1}–${Math.min(searchOffset + PAGE_SIZE, data.total)} / ${data.total}`;
  document.getElementById('btnPrev').disabled = searchOffset === 0;
  document.getElementById('btnNext').disabled = searchOffset + PAGE_SIZE >= data.total;
}

function loadSettings() {
  const filter = normalizeProductId(meta.activeProductId);
  const df = ensureDateFilter();
  const activeCount = getActiveMessages().length;
  const imp = Object.values(ensureImportedFiles()).sort((a, b) => (b.importedAt || '').localeCompare(a.importedAt || ''));
  document.getElementById('indexStatus').innerHTML = `
    <p>消息总数：<strong>${messages.length.toLocaleString()}</strong>${filter || df.enabled ? `（筛选后 <strong>${activeCount.toLocaleString()}</strong> 条）` : ''}</p>
    <p>当前商品筛选：<strong>${filter || '未设置（全店）'}</strong></p>
    <p>当前日期筛选：<strong>${df.enabled ? formatDateRangeLabel(df.startDate, df.endDate) : '未设置（全部）'}</strong></p>
    <p>当前数据源文件夹：<strong>${meta.dataFolder ? esc(meta.dataFolder) : '未设置（仅使用浏览器本地索引）'}</strong></p>
    <p>已导入文件：<strong>${imp.length}</strong>（${getImportedDayCount()} 天 · 同一天不重复导入）</p>
    <p>最近索引：<strong>${meta.lastIndexedAt || '尚未导入'}</strong></p>
    <p>来源文件（最近）：${imp.slice(0, 8).map((f) => esc(f.name)).join('、') || '—'}</p>`;
}

async function refreshAll(showRefreshProgress = false) {
  if (showRefreshProgress) {
    setBusy(true);
    showProgress('正在刷新分析', 40, '重新计算图表…');
    await yieldToUI();
  }
  updateFilterUI();
  updateDateFilterUI();
  await loadDashboard();
  if (showRefreshProgress) showProgress('正在刷新分析', 75, '更新售前售后…');
  await yieldToUI();
  loadStagePanel('售前', 'presaleStats', 'presaleTags');
  loadStagePanel('售后', 'aftersaleStats', 'aftersaleTags');
  loadSettings();
  loadShareInfo();
  if (showRefreshProgress) {
    hideProgress();
    setBusy(false);
  }
}

function exportBackup() {
  const blob = new Blob([JSON.stringify({ messages, meta, exportedAt: new Date().toISOString() }, null, 0)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `询单原声索引备份_${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
  toast('备份已下载');
}

async function importBackup(file) {
  setBusy(true);
  showProgress('正在恢复备份', 20, '读取文件…');
  const text = await file.text();
  const data = JSON.parse(text);
  if (!data.messages || !Array.isArray(data.messages)) throw new Error('无效的备份文件');
  showProgress('正在恢复备份', 55, `${data.messages.length.toLocaleString()} 条原声`);
  messages = data.messages;
  meta = { ...meta, ...(data.meta || {}) };
  ensureDateFilter();
  ensureImportedFiles();
  backfillMessageDates();
  rebuildImportedFilesFromMessages();
  if (meta.dateFilter) {
    calendarState.pickStart = meta.dateFilter.startDate;
    calendarState.pickEnd = meta.dateFilter.endDate;
    calendarState.pickMode = meta.dateFilter.pickMode || 'day';
  }
  showProgress('正在保存索引', 80, '…');
  await saveToDB();
  await refreshAll(false);
  hideProgress();
  setBusy(false);
  toast(`已恢复 ${messages.length.toLocaleString()} 条原声`);
}

// ─── Events ───
document.querySelectorAll('.tab').forEach((tab) => {
  tab.addEventListener('click', () => {
    document.querySelectorAll('.tab').forEach((t) => t.classList.remove('active'));
    document.querySelectorAll('.panel').forEach((p) => p.classList.remove('active'));
    tab.classList.add('active');
    document.getElementById('panel-' + tab.dataset.tab).classList.add('active');
  });
});

const modal = document.getElementById('importModal');
const showModal = () => modal.classList.remove('hidden');
const hideModal = () => modal.classList.add('hidden');

document.getElementById('btnImport').onclick = showModal;
document.getElementById('btnImport2').onclick = () => document.getElementById('fileInput').click();
document.getElementById('btnImportFolder').onclick = () => document.getElementById('folderInput').click();
document.getElementById('modalFiles').onclick = () => { hideModal(); document.getElementById('fileInput').click(); };
document.getElementById('modalFolder').onclick = () => { hideModal(); document.getElementById('folderInput').click(); };
document.getElementById('modalCancel').onclick = hideModal;

document.getElementById('fileInput').onchange = (e) => { if (e.target.files.length) importFiles(e.target.files); e.target.value = ''; };
document.getElementById('folderInput').onchange = (e) => { if (e.target.files.length) importFiles(e.target.files); e.target.value = ''; };

document.getElementById('btnPickDataFolder').onclick = pickDataFolder;
document.getElementById('btnSaveDataFolder').onclick = () => saveDataFolderPath(false);
document.getElementById('btnScanDataFolder').onclick = () => scanFixedFolder(true);

document.getElementById('btnRefresh').onclick = () => refreshAll(true);
document.getElementById('btnApplyFilter').onclick = applyFilter;
document.getElementById('btnClearFilter').onclick = clearFilter;
document.getElementById('globalProductId').onkeydown = (e) => { if (e.key === 'Enter') applyFilter(); };

document.querySelectorAll('.date-preset').forEach((btn) => {
  btn.onclick = () => applyDatePreset(btn.dataset.preset);
});
document.getElementById('btnClearDateFilter').onclick = clearDateFilter;
document.getElementById('btnDateConfirm').onclick = confirmDatePicker;
document.getElementById('calPrev').onclick = () => { calendarState.monthOffset--; renderCalendars(); };
document.getElementById('calNext').onclick = () => { calendarState.monthOffset++; renderCalendars(); };

document.getElementById('btnSearch').onclick = () => doSearch(true);
document.getElementById('searchInput').onkeydown = (e) => { if (e.key === 'Enter') doSearch(true); };
document.getElementById('btnPrev').onclick = () => { searchOffset = Math.max(0, searchOffset - PAGE_SIZE); doSearch(false); };
document.getElementById('btnNext').onclick = () => { searchOffset += PAGE_SIZE; doSearch(false); };

document.querySelectorAll('.tag-btn').forEach((btn) => {
  btn.onclick = () => {
    document.getElementById('searchInput').value = btn.dataset.kw;
    document.querySelector('[data-tab="search"]').click();
    doSearch(true);
  };
});

document.getElementById('btnCopyShare').onclick = () => {
  const url = window.__teamShareUrl || location.origin + '/';
  navigator.clipboard.writeText(url).then(() => toast('团队链接已复制：' + url)).catch(() => toast(url));
};

document.getElementById('btnSaveToken').onclick = () => {
  const v = (document.getElementById('accessToken')?.value || '').trim();
  if (v) localStorage.setItem('accessToken', v);
  else localStorage.removeItem('accessToken');
  toast(v ? '访问口令已保存' : '已清除访问口令');
};

document.getElementById('btnExport').onclick = exportBackup;
document.getElementById('btnImportBackup').onclick = () => document.getElementById('backupInput').click();
document.getElementById('backupInput').onchange = async (e) => {
  const f = e.target.files[0];
  if (f) try { await importBackup(f); } catch (err) { hideProgress(); setBusy(false); toast('导入失败：' + err.message); }
  e.target.value = '';
};

document.getElementById('btnClear').onclick = async () => {
  if (!confirm('确定清空全部索引？建议先导出备份。')) return;
  await clearDB();
  toast('已清空');
  await refreshAll(false);
};

// ─── Init ───
(function installApiFetch() {
  const rawFetch = window.fetch.bind(window);
  window.fetch = (url, opts = {}) => {
    if (String(url).includes('/api/')) {
      const token = localStorage.getItem('accessToken') || '';
      if (token) {
        opts.headers = { ...(opts.headers || {}), 'x-access-token': token };
      }
    }
    return rawFetch(url, opts);
  };
})();

(async () => {
  try {
    setBusy(true);
    showProgress('正在启动', 5, '初始化…');
    if (location.protocol === 'file:') {
      const banner = document.getElementById('emptyBanner');
      if (banner) {
        banner.style.display = 'block';
        banner.innerHTML = '<p style="color:#fbbf24">⚠️ 检测到 file:// 打开方式，按钮可能无法使用。<br>请关闭页面，双击文件夹里的 <strong>启动.bat</strong> 或 <strong>打开分析器.vbs</strong> 重新打开。</p>';
      }
      hideProgress();
      setBusy(false);
      return;
    }
    await detectServerMode();
    const savedToken = localStorage.getItem('accessToken');
    const tokenInput = document.getElementById('accessToken');
    if (tokenInput && savedToken) tokenInput.value = savedToken;
    await loadFromDB();
    if (backfillMessageDates()) await saveToDB();
    if (rebuildImportedFilesFromMessages()) await saveToDB();
    if (meta.dateFilter) {
      calendarState.pickStart = meta.dateFilter.startDate;
      calendarState.pickEnd = meta.dateFilter.endDate;
      calendarState.pickMode = meta.dateFilter.pickMode || 'day';
    }
    showProgress('正在加载本地索引', 90, '检查数据源文件夹…');
    await loadServerDataFolder(true);
    showProgress('正在加载本地索引', 95, '渲染界面…');
    await refreshAll(false);
    hideProgress();
    setBusy(false);
    if (messages.length) {
      toast(useServerStore
        ? `团队共享数据已加载：${messages.length.toLocaleString()} 条原声`
        : `已加载 ${messages.length.toLocaleString()} 条索引`);
    }
  } catch (e) {
    hideProgress();
    setBusy(false);
    toast('初始化失败：' + e.message);
    console.error(e);
  }
})();
