/* Words for the report of /api/gust-log (src/gust-log.js), and the page that shows them */

const WEEK = '日一二三四五六';
const day = (d) => `${+d.slice(5, 7)}/${+d.slice(8, 10)}`;
const clock = (t) => t.slice(11, 16);
const when = (t) => `${day(t)} ${clock(t)}`;
const range = (r) => (r ? (r[0] === r[1] ? `${r[0]}` : `${r[0]} 到 ${r[1]}`) : '-');
const long = (m) => (m % 60 ? `${m} 分鐘` : `${m / 60} 小時`);

/* What came back, in words. null: the request was made, but what came back was never written down */
export function answer(got) {
  const [, code] = /^HTTP (\d+)$/.exec(got) || [];
  if (code) return code === '404' ? '還沒有' : ['401', '403', '429', '451'].includes(code) ? `被拒絕（${code}）` : `網站錯誤（${code}）`;
  return { ok: '取到', 'not readable': '檔案不完整', 'no gusts': '檔案裡沒有陣風', 'no answer': '等不到回應', 'no connection': '連線中斷', 'not saved': '取到但沒有存成' }[got] || '沒有留下結果';
}

const END = { read: '後來取到', 'given up': '放棄', open: '還沒取到' };

function missedItem({ file, asked, end, wait, next }) {
  const last = asked[asked.length - 1], [from, to] = wait;
  return [`${when(file)} 的檔案`, END[end], [
    asked.map((r) => `${clock(r.at)} ${answer(r.got)}`).join('、') + (end === 'read' ? `，是觀測後 ${last.age} 分鐘。` : '。'),
    next ? `下一個檔案 ${clock(next.file)}：${clock(next.at)} 去取，${next.late > 1 ? `晚了 ${next.late} 分鐘` : '準時'}，${answer(next.got)}。` : '下一個檔案：還沒去取。',
    to == null || from === to ? `等候時間 ${from} 分鐘，沒有改變。` : `等候時間從 ${from} 分鐘改成 ${to} 分鐘。`,
  ]];
}

function otherItem(o) {
  const file = o.file && `${when(o.file)} 的檔案`;
  return {
    refused: ['被拒絕', `${file}：${answer(o.got)}，停 ${long(o.minutes)}。`],
    paused: ['暫停', `連續 ${o.fails} 次沒有取到，停 ${long(o.minutes)}。`],
    'no answer known': ['沒有留下結果', `${file}去取之後，沒有留下結果。`],
    'not saved': ['沒有存成', `${file}取到了，但沒有存成。`],
    'few stations': ['測站偏少', `${file}只有 ${o.n} 個測站，平常 ${o.usual} 個；${o.then == null ? '還沒再讀一次' : `再讀一次有 ${o.then} 個`}。`],
    'too close': ['隔太近', `下一次請求只隔 ${o.minutes} 分鐘，應該至少 5 分鐘。`],
    silent: ['太久沒有請求', `之後 ${long(o.minutes)}沒有請求${o.paused ? `，其中 ${long(o.paused)}是暫停` : ''}。`],
  }[o.what] || [o.what, ''];
}

/* Report -> [heading, [[title, right, lines]], text when there is nothing] of each section */
export function sections(r) {
  return [
    ['取不到的檔案', r.missed.map(missedItem), '沒有。每個檔案第一次去取就取到。'],
    ['其他情況', r.other.map((o) => { const [what, text] = otherItem(o); return [what, when(o.at), [text]]; }), '沒有。沒有被拒絕、暫停、測站偏少，請求的間隔也都正常。'],
    ['每天', r.days.map((d) => [`${day(d.day)}（${WEEK[new Date(`${d.day}T00:00:00Z`).getUTCDay()]}）`, `取到 ${d.read}／${d.due} 個檔案`, [
      `請求 ${d.asked} 次，相隔 ${range(d.gap)} 分鐘。觀測後 ${range(d.age)} 分鐘取到，等候時間 ${range(d.wait)} 分鐘。`,
      `第一次取不到 ${d.missed} 個，放棄 ${d.quit} 個。被拒絕 ${d.refused} 次，暫停 ${d.paused} 次，測站偏少 ${d.few} 次。`,
    ]]), ''],
    ['等候時間的改變', r.waits.map((w) => [`${w.from} → ${w.to} 分鐘`, when(w.at), [`${when(w.file)} 的檔案：${answer(w.got)}。`]]), '沒有改變。'],
  ];
}

/* The lines above the sections */
export function summary(r) {
  if (!r.since) return ['還沒有紀錄。'];
  const { total: t, last: l } = r;
  return [
    `紀錄從 ${when(r.since)} 開始，現在是 ${when(r.now)}。`,
    `應有 ${t.due} 個檔案，取到 ${t.read} 個。第一次取不到的有 ${t.missed} 個：後來取到 ${t.came} 個，放棄 ${t.quit} 個，還沒取到 ${t.open} 個。`,
    `最近一次：${when(l.at)} 取 ${clock(l.file)} 的檔案，${answer(l.got)}。現在的等候時間是觀測後 ${l.wait} 分鐘${l.until ? `，暫停到 ${when(l.until)}` : ''}。`,
  ];
}

async function show(box) {
  const el = (tag, text, ...kids) => { const e = document.createElement(tag); if (text) e.textContent = text; e.append(...kids); return e; };
  try {
    const base = document.querySelector('meta[name="api-base"]')?.content || '', res = await fetch(`${base}/api/gust-log`), r = await res.json();
    if (!res.ok) throw new Error(r.error);
    box.replaceChildren(...summary(r).map((t) => el('p', t)), ...(r.since ? sections(r).flatMap(([title, items, none]) => [el('h2', title), items.length
      ? el('ul', '', ...items.map(([name, right, lines]) => el('li', '', el('b', name), el('span', right), ...lines.map((t) => el('p', t))))) : el('p', none)]) : []));
  } catch (e) { box.replaceChildren(el('p', `讀不到紀錄：${e.message || '連線失敗'}。請重新整理再試。`)); }
}

if (typeof document !== 'undefined') show(document.getElementById('log'));
