import { getMessages, getMeta } from './store.js';

const PRESALE = new Set(['售前', '发货前']);
const AFTERSALE = new Set(['售后', '发货后']);

export function analyzeOverview() {
  const messages = getMessages();
  const meta = getMeta();

  const byStage = {};
  const byTag = {};
  const byProduct = {};
  const byMonth = {};
  const keywords = {};

  for (const m of messages) {
    byStage[m.stage] = (byStage[m.stage] || 0) + 1;

    const tag = m.tag || '未识别';
    byTag[tag] = (byTag[tag] || 0) + 1;

    const pid = m.productId || '未知';
    byProduct[pid] = (byProduct[pid] || 0) + 1;

    const month = (m.time || '').slice(0, 7);
    if (month) byMonth[month] = (byMonth[month] || 0) + 1;

    // Simple keyword extraction from tag
    if (m.tag && m.tag.length > 1) {
      keywords[m.tag] = (keywords[m.tag] || 0) + 1;
    }
  }

  const presaleCount = messages.filter((m) => PRESALE.has(m.stage)).length;
  const aftersaleCount = messages.filter((m) => AFTERSALE.has(m.stage)).length;

  return {
    meta,
    total: messages.length,
    presaleCount,
    aftersaleCount,
    presalePct: messages.length ? ((presaleCount / messages.length) * 100).toFixed(1) : 0,
    aftersalePct: messages.length ? ((aftersaleCount / messages.length) * 100).toFixed(1) : 0,
    byStage: sortEntries(byStage),
    byTag: sortEntries(byTag).slice(0, 30),
    byProduct: sortEntries(byProduct),
    byMonth: sortEntries(byMonth),
    topTags: sortEntries(byTag).slice(0, 20),
  };
}

export function analyzeStage(stageFilter) {
  const messages = getMessages().filter((m) => !stageFilter || m.stage === stageFilter);
  const byTag = {};
  const buyers = new Set();

  for (const m of messages) {
    byTag[m.tag || '未识别'] = (byTag[m.tag || '未识别'] || 0) + 1;
    if (m.buyer) buyers.add(m.buyer);
  }

  return {
    stage: stageFilter,
    total: messages.length,
    uniqueBuyers: buyers.size,
    topTags: sortEntries(byTag).slice(0, 25),
  };
}

export function analyzeKeyword(keyword) {
  const q = keyword.toLowerCase();
  const messages = getMessages().filter(
    (m) =>
      (m.content && m.content.toLowerCase().includes(q)) ||
      (m.tag && m.tag.toLowerCase().includes(q))
  );

  const byStage = {};
  for (const m of messages) {
    byStage[m.stage] = (byStage[m.stage] || 0) + 1;
  }

  return {
    keyword,
    total: messages.length,
    byStage: sortEntries(byStage),
    samples: messages.slice(0, 20).map((m) => ({
      id: m.id,
      buyer: m.buyer,
      content: m.content,
      stage: m.stage,
      productId: m.productId,
      time: m.time,
      tag: m.tag,
    })),
  };
}

function sortEntries(obj) {
  return Object.entries(obj)
    .sort((a, b) => b[1] - a[1])
    .map(([name, count]) => ({ name, count }));
}
