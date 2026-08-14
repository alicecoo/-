/**
 * Parse CSV lines supporting quoted fields (UTF-8).
 */
export function parseCsvLine(line) {
  const fields = [];
  let current = '';
  let inQuotes = false;

  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
      continue;
    }
    if (ch === ',' && !inQuotes) {
      fields.push(current);
      current = '';
      continue;
    }
    current += ch;
  }
  fields.push(current);
  return fields;
}

function normalizeStage(raw) {
  const s = (raw || '').trim();
  if (/售前/.test(s)) return '售前';
  if (/售后/.test(s)) return '售后';
  if (/发货前/.test(s)) return '发货前';
  if (/发货后/.test(s)) return '发货后';
  return s || '未知';
}

function isCustomerMessage(row) {
  const msgType = row.msgType || row.messageType || '';
  if (msgType.includes('客户消息')) return true;
  // Raw export: column after message is often empty for customer msgs
  if (!row.reply && row.content && row.content.length > 0) return true;
  return false;
}

/**
 * Map a parsed CSV row to a normalized message object.
 * Supports cleaned format and raw 锐舞旗舰店 export format.
 */
export function mapRow(cols, header, sourceFile) {
  const headerLower = header.map((h) => (h || '').trim());

  const idx = (names) => {
    for (const name of names) {
      const i = headerLower.findIndex(
        (h) => h === name || h.includes(name)
      );
      if (i >= 0 && cols[i] !== undefined) return i;
    }
    return -1;
  };

  const get = (names) => {
    const i = idx(names);
    return i >= 0 ? (cols[i] || '').trim() : '';
  };

  // Cleaned: 来源文件,卖家昵称,买家昵称,消息,消息类型,销售阶段,...
  const isCleaned =
    idx(['来源文件']) >= 0 ||
    idx(['消息类型']) >= 0 ||
    idx(['商品ID']) >= 0;

  let row;
  if (isCleaned) {
    row = {
      sourceFile: get(['来源文件']) || sourceFile,
      agent: get(['卖家昵称', '客服']),
      buyer: get(['买家昵称', '买家']),
      content: get(['消息', '内容']),
      msgType: get(['消息类型']) || '客户消息',
      stage: get(['销售阶段', '阶段']),
      recognition: get(['意图识别', '识别']),
      productId: get(['商品ID']),
      time: get(['时间']),
      tag: get(['问题', '标签']),
    };
  } else {
    // Raw: 客服,买家,消息,客户消息,回复,阶段,识别,商品ID,时间,标签
    row = {
      sourceFile: sourceFile,
      agent: cols[0] || '',
      buyer: cols[1] || '',
      content: cols[2] || '',
      msgType: cols[3] || '',
      reply: cols[4] || '',
      stage: cols[5] || '',
      recognition: cols[6] || '',
      productId: cols[7] || '',
      time: cols[8] || '',
      tag: cols[9] || '',
    };
  }

  if (!isCustomerMessage(row)) return null;
  if (!row.content || row.content === '客户消息') return null;

  row.stage = normalizeStage(row.stage);
  row.sourceFile = row.sourceFile || sourceFile;
  row.id = hashId(row.sourceFile, row.buyer, row.time, row.content);

  return row;
}

function hashId(...parts) {
  let h = 0;
  const s = parts.join('|');
  for (let i = 0; i < s.length; i++) {
    h = (Math.imul(31, h) + s.charCodeAt(i)) | 0;
  }
  return 'msg_' + Math.abs(h).toString(36);
}

/**
 * Parse entire CSV text into message records.
 */
export function parseCsvText(text, sourceFile) {
  const lines = text.split(/\r?\n/).filter((l) => l.trim());
  if (lines.length < 2) return [];

  const header = parseCsvLine(lines[0]);
  const messages = [];

  for (let i = 1; i < lines.length; i++) {
    try {
      const cols = parseCsvLine(lines[i]);
      const row = mapRow(cols, header, sourceFile);
      if (row) messages.push(row);
    } catch {
      // skip malformed lines
    }
  }
  return messages;
}

export function readFileWithEncoding(buffer) {
  // Try UTF-8 first, fallback GBK via simple heuristic
  let text = buffer.toString('utf8');
  if (text.includes('\ufffd') || /[\x00-\x08]/.test(text)) {
    try {
      const decoder = new TextDecoder('gbk');
      text = decoder.decode(buffer);
    } catch {
      text = buffer.toString('utf8');
    }
  }
  return text;
}
