import fs from 'fs';
import path from 'path';
import { parseCsvText, readFileWithEncoding } from './parser.js';
import { upsertMessages, saveStore, getMeta, clearAll } from './store.js';

function collectCsvFiles(folders, patterns = ['*.csv']) {
  const files = [];
  for (const folder of folders) {
    if (!folder || !fs.existsSync(folder)) continue;
    walkDir(folder, files);
  }
  return [...new Set(files)];
}

function walkDir(dir, acc, depth = 0) {
  if (depth > 5) return;
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (e.name === 'node_modules' || e.name === '.git') continue;
      walkDir(full, acc, depth + 1);
    } else if (e.isFile() && e.name.toLowerCase().endsWith('.csv')) {
      acc.push(full);
    }
  }
}

function indexFile(filePath) {
  const buffer = fs.readFileSync(filePath);
  const text = readFileWithEncoding(buffer);
  const msgs = parseCsvText(text, path.basename(filePath));
  return msgs;
}

export function indexFromPaths(folders, { replace = false } = {}) {
  if (replace) clearAll();

  const files = collectCsvFiles(folders);
  let totalAdded = 0;
  let totalUpdated = 0;
  const fileResults = [];

  for (const file of files) {
    try {
      const msgs = indexFile(file);
      if (msgs.length === 0) continue;
      const { added, updated } = upsertMessages(msgs, file);
      totalAdded += added;
      totalUpdated += updated;
      fileResults.push({ file, count: msgs.length, added, updated });
    } catch (err) {
      fileResults.push({ file, error: err.message });
    }
  }

  const meta = getMeta();
  meta.fileCount = files.length;
  saveStore();

  return {
    filesScanned: files.length,
    added: totalAdded,
    updated: totalUpdated,
    fileResults: fileResults.slice(0, 100),
  };
}

export function indexUploadedFiles(filePaths) {
  let totalAdded = 0;
  let totalUpdated = 0;
  const fileResults = [];

  for (const file of filePaths) {
    try {
      const msgs = indexFile(file);
      const { added, updated } = upsertMessages(msgs, file);
      totalAdded += added;
      totalUpdated += updated;
      fileResults.push({ file: path.basename(file), count: msgs.length, added, updated });
    } catch (err) {
      fileResults.push({ file: path.basename(file), error: err.message });
    }
  }

  saveStore();
  return { added: totalAdded, updated: totalUpdated, fileResults };
}
