import express from 'express';
import cors from 'cors';
import multer from 'multer';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import os from 'os';
import {
  loadStore,
  saveStore,
  clearAll,
  getStorePayload,
  replaceStore,
} from './store.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const DATA_DIR = path.join(ROOT, 'data');
const CSV_DIR = path.join(DATA_DIR, 'csv');
const CONFIG_PATH = path.join(DATA_DIR, 'config.json');
const PUBLIC_DIR = path.join(ROOT, 'public');
const ACCESS_TOKEN = process.env.ACCESS_TOKEN || '';
const PORT = parseInt(process.env.PORT || '3847', 10);
const HOST = process.env.HOST || '0.0.0.0';
const PUBLIC_URL = process.env.PUBLIC_URL || '';

for (const dir of [DATA_DIR, CSV_DIR]) {
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
}

function loadAppConfig() {
  const defaults = { dataFolder: CSV_DIR };
  if (fs.existsSync(CONFIG_PATH)) {
    try {
      return { ...defaults, ...JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8')) };
    } catch {}
  }
  return defaults;
}

function saveAppConfig(cfg) {
  fs.writeFileSync(CONFIG_PATH, JSON.stringify(cfg, null, 2), 'utf8');
}

let appConfig = loadAppConfig();

function getDataFolder() {
  const p = appConfig.dataFolder || CSV_DIR;
  return fs.existsSync(p) ? p : CSV_DIR;
}

function collectCsvFiles(folder) {
  const out = [];
  if (!folder || !fs.existsSync(folder)) return out;
  const walk = (dir, depth = 0) => {
    if (depth > 4) return;
    for (const name of fs.readdirSync(dir)) {
      const full = path.join(dir, name);
      let st;
      try { st = fs.statSync(full); } catch { continue; }
      if (st.isDirectory()) walk(full, depth + 1);
      else if (name.toLowerCase().endsWith('.csv')) {
        out.push({ name, fullPath: full, size: st.size, modified: st.mtime.toISOString() });
      }
    }
  };
  walk(folder);
  return out;
}

function resolveCsvFile(fileName) {
  const safe = path.basename(fileName);
  if (safe !== fileName) return null;
  return collectCsvFiles(getDataFolder()).find((f) => f.name === safe)?.fullPath || null;
}

function getLanUrls() {
  const urls = [];
  for (const nets of Object.values(os.networkInterfaces())) {
    for (const net of nets || []) {
      if (net.family === 'IPv4' && !net.internal) urls.push(`http://${net.address}:${PORT}/`);
    }
  }
  return [...new Set(urls)];
}

loadStore();

const upload = multer({ dest: path.join(DATA_DIR, 'upload-tmp') });
const csvUpload = multer({ dest: CSV_DIR, limits: { fileSize: 100 * 1024 * 1024 } });

const app = express();
app.use(cors());
app.use(express.json({ limit: '100mb' }));

app.use((req, res, next) => {
  if (!ACCESS_TOKEN || !req.path.startsWith('/api/')) return next();
  const token = req.headers['x-access-token'] || req.query.token;
  if (token === ACCESS_TOKEN) return next();
  res.status(401).json({ ok: false, error: '需要访问口令，请联系管理员' });
});

app.get('/api/health', (_, res) => res.json({ ok: true }));

app.get('/api/server-info', (_, res) => {
  const store = getStorePayload();
  const cloud = !!process.env.RAILWAY_ENVIRONMENT || !!process.env.RENDER || !!process.env.FLY_APP_NAME || HOST === '0.0.0.0';
  res.json({
    ok: true,
    local: `http://127.0.0.1:${PORT}/`,
    lan: getLanUrls(),
    publicUrl: PUBLIC_URL || null,
    hostname: os.hostname(),
    port: PORT,
    sharedStore: true,
    cloud,
    messageCount: store.messages.length,
    needsAuth: !!ACCESS_TOKEN,
  });
});

app.get('/api/store', (_, res) => {
  const store = getStorePayload();
  res.json({ ok: true, messages: store.messages, meta: store.meta });
});

app.post('/api/store', (req, res) => {
  try {
    replaceStore(req.body || {});
    res.json({ ok: true, messageCount: getStorePayload().messages.length });
  } catch (e) {
    res.status(400).json({ ok: false, error: e.message });
  }
});

app.delete('/api/store', (_, res) => {
  clearAll();
  saveStore();
  res.json({ ok: true });
});

app.get('/api/config', (_, res) => {
  const folder = getDataFolder();
  res.json({
    dataFolder: appConfig.dataFolder || folder,
    valid: fs.existsSync(folder),
    fileCount: collectCsvFiles(folder).length,
    cloud: true,
  });
});

app.post('/api/config', (req, res) => {
  const dataFolder = (req.body?.dataFolder || '').trim();
  if (dataFolder && !fs.existsSync(dataFolder)) {
    return res.status(400).json({ ok: false, error: 'Folder not found on server' });
  }
  appConfig.dataFolder = dataFolder || CSV_DIR;
  saveAppConfig(appConfig);
  res.json({ ok: true, dataFolder: appConfig.dataFolder });
});

app.post('/api/pick-folder', (_, res) => {
  res.json({
    ok: false,
    cloud: true,
    error: '云端模式请使用「上传 CSV」或将文件放到服务器 data/csv 目录',
  });
});

app.get('/api/list-files', (_, res) => {
  const folder = getDataFolder();
  const files = collectCsvFiles(folder).map((f) => ({
    name: f.name,
    size: f.size,
    modified: f.modified,
  }));
  res.json({ ok: true, dataFolder: folder, files });
});

app.get('/api/read-file', (req, res) => {
  const full = resolveCsvFile(req.query.name || '');
  if (!full) return res.status(404).json({ ok: false, error: 'File not found' });
  res.type('text/csv').send(fs.readFileSync(full, 'utf8'));
});

app.post('/api/upload-csv', csvUpload.array('files', 100), (req, res) => {
  const saved = (req.files || []).map((f) => {
    const target = path.join(CSV_DIR, f.originalname);
    fs.renameSync(f.path, target);
    return f.originalname;
  });
  res.json({ ok: true, files: saved, count: saved.length });
});

app.post('/api/upload', upload.array('files', 50), (_, res) => {
  res.json({ ok: true, message: '请使用网页「导入 CSV」功能，数据会保存到共享索引' });
});

app.use(express.static(PUBLIC_DIR));

app.get('*', (_, res) => {
  res.sendFile(path.join(PUBLIC_DIR, 'index.html'));
});

app.listen(PORT, HOST, () => {
  console.log('');
  console.log('  =============================================');
  console.log('  询单原声分析器 · 云端/团队版');
  console.log('  =============================================');
  console.log(`  Local:  http://127.0.0.1:${PORT}/`);
  for (const u of getLanUrls()) console.log(`  LAN:    ${u}`);
  if (PUBLIC_URL) console.log(`  Public: ${PUBLIC_URL}`);
  if (ACCESS_TOKEN) console.log('  Auth:   ACCESS_TOKEN enabled');
  console.log(`  CSV dir: ${getDataFolder()}`);
  console.log('');
});
