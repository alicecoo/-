import fs from 'fs';
import path from 'path';
import FlexSearch from 'flexsearch';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = path.join(__dirname, '..', 'data');
const MESSAGES_FILE = path.join(DATA_DIR, 'messages.json');
const META_FILE = path.join(DATA_DIR, 'meta.json');

let messages = [];
let meta = { lastIndexedAt: null, fileCount: 0, messageCount: 0, sources: [] };
let searchIndex = null;

function ensureDataDir() {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
}

function buildSearchIndex() {
searchIndex = new FlexSearch.Document({
    document: { id: 'id', index: ['content', 'buyer', 'tag', 'productId', 'stage'] },
    tokenize: 'forward',
    context: true,
  });
  for (const m of messages) {
    searchIndex.add(m);
  }
}

export function loadStore() {
  ensureDataDir();
  if (fs.existsSync(MESSAGES_FILE)) {
    messages = JSON.parse(fs.readFileSync(MESSAGES_FILE, 'utf8'));
  }
  if (fs.existsSync(META_FILE)) {
    meta = JSON.parse(fs.readFileSync(META_FILE, 'utf8'));
  }
  buildSearchIndex();
  return { messages, meta };
}

export function saveStore() {
  ensureDataDir();
  fs.writeFileSync(MESSAGES_FILE, JSON.stringify(messages, null, 0), 'utf8');
  meta.messageCount = messages.length;
  meta.lastIndexedAt = new Date().toISOString();
  fs.writeFileSync(META_FILE, JSON.stringify(meta, null, 2), 'utf8');
  buildSearchIndex();
}

export function getMessages() {
  return messages;
}

export function getMeta() {
  return meta;
}

export function upsertMessages(newMsgs, sourceLabel) {
  const byId = new Map(messages.map((m) => [m.id, m]));
  let added = 0;
  let updated = 0;

  for (const m of newMsgs) {
    if (byId.has(m.id)) {
      byId.set(m.id, { ...byId.get(m.id), ...m, updatedAt: new Date().toISOString() });
      updated++;
    } else {
      byId.set(m.id, { ...m, indexedAt: new Date().toISOString() });
      added++;
    }
  }

  messages = Array.from(byId.values());
  if (sourceLabel && !meta.sources.includes(sourceLabel)) {
    meta.sources.push(sourceLabel);
  }
  return { added, updated, total: messages.length };
}

export function search(query, filters = {}) {
  const { stage, productId, limit = 50, offset = 0 } = filters;
  let ids = null;

  if (query && query.trim()) {
    const results = searchIndex.search(query.trim(), { enrich: true, limit: 10000 });
    const idSet = new Set();
    for (const group of results) {
      for (const hit of group.result) {
        idSet.add(typeof hit === 'object' ? hit.id : hit);
      }
    }
    ids = idSet;
  }

  let list = messages;
  if (ids) list = list.filter((m) => ids.has(m.id));
  if (stage) list = list.filter((m) => m.stage === stage);
  if (productId) list = list.filter((m) => m.productId.includes(productId));

  const total = list.length;
  list = list.slice(offset, offset + limit);
  return { total, items: list };
}

export function clearAll() {
  messages = [];
  meta = { lastIndexedAt: null, fileCount: 0, messageCount: 0, sources: [], activeProductId: '', dateFilter: { enabled: false, startDate: null, endDate: null, preset: 'all', pickMode: 'day' }, importedFiles: {}, dataFolder: '' };
  buildSearchIndex();
}

export function getStorePayload() {
  return { messages, meta };
}

export function replaceStore(payload) {
  messages = payload.messages || [];
  meta = { ...meta, ...(payload.meta || {}) };
  saveStore();
}
