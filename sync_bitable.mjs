#!/usr/bin/env node
import { execSync } from 'child_process';
import { readFileSync, writeFileSync } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const INDEX_FILE = path.join(__dirname, 'index.html');

const APP_TOKEN = 'Vkxjb5GJha3N0AsCr5vcnJz6n1f';
const TABLE_ID  = 'tbl8Q79yvNf1k04J';

// 2026-03-15 00:00:00 CST 的毫秒时间戳
const DATE_CUTOFF = new Date('2026-03-15T00:00:00+08:00').getTime();

const FIELDS = [
  '任务描述','上线状态','需求提单人','最后更新时间',
  '预期对外时间','版本发版日（客户端）','版本发版日（服务端）',
  '父记录','成本中心（一级）','人员所属一级分组'
];

function larkPost(filter) {
  const body = JSON.stringify({ filter, field_names: FIELDS });
  try {
    const out = execSync(
      `lark-cli api POST "https://open.feishu.cn/open-apis/bitable/v1/apps/${APP_TOKEN}/tables/${TABLE_ID}/records/search?page_size=500" --data ${JSON.stringify(body)} --as user`,
      { encoding: 'utf-8', stdio: ['pipe','pipe','pipe'], maxBuffer: 50*1024*1024 }
    );
    return JSON.parse(out);
  } catch(e) {
    process.stderr.write(`[WARN] ${e.stderr||e.message}\n`);
    return null;
  }
}

function larkPostPage(filter, pageToken) {
  const url = `https://open.feishu.cn/open-apis/bitable/v1/apps/${APP_TOKEN}/tables/${TABLE_ID}/records/search?page_size=500${pageToken ? '&page_token='+pageToken : ''}`;
  const body = JSON.stringify({ filter, field_names: FIELDS });
  try {
    const out = execSync(
      `lark-cli api POST "${url}" --data ${JSON.stringify(body)} --as user`,
      { encoding: 'utf-8', stdio: ['pipe','pipe','pipe'], maxBuffer: 50*1024*1024 }
    );
    return JSON.parse(out);
  } catch(e) {
    process.stderr.write(`[WARN] ${e.stderr||e.message}\n`);
    return null;
  }
}

function larkPostPageWithSort(filter, sort, pageToken) {
  const url = `https://open.feishu.cn/open-apis/bitable/v1/apps/${APP_TOKEN}/tables/${TABLE_ID}/records/search?page_size=500${pageToken ? '&page_token='+pageToken : ''}`;
  const body = JSON.stringify({ filter, sort, field_names: FIELDS });
  try {
    const out = execSync(
      `lark-cli api POST "${url}" --data ${JSON.stringify(body)} --as user`,
      { encoding: 'utf-8', stdio: ['pipe','pipe','pipe'], maxBuffer: 50*1024*1024 }
    );
    return JSON.parse(out);
  } catch(e) {
    process.stderr.write(`[WARN] ${e.stderr||e.message}\n`);
    return null;
  }
}

// 普通全量分页（用于待上线）
async function fetchByFilter(label, filter) {
  const items = [];
  let pageToken = '';
  let page = 1;
  while (true) {
    process.stderr.write(`  [${label}] 第${page}页...`);
    const resp = larkPostPage(filter, pageToken);
    if (!resp || resp.code !== 0) { process.stderr.write(' 失败\n'); break; }
    const batch = resp.data.items || [];
    items.push(...batch);
    process.stderr.write(` ${batch.length} 条\n`);
    if (!resp.data.has_more) break;
    pageToken = resp.data.page_token;
    page++;
  }
  return items;
}

// 按日期字段降序，遇到早于 DATE_CUTOFF 的记录即停止（用于已上线/已完成）
async function fetchByFilterWithDateStop(label, filter, dateField) {
  const sort = [{ field_name: dateField, desc: true }];
  const items = [];
  let pageToken = '';
  let page = 1;
  let stopped = false;
  while (true) {
    process.stderr.write(`  [${label}] 第${page}页...`);
    const resp = larkPostPageWithSort(filter, sort, pageToken);
    if (!resp || resp.code !== 0) { process.stderr.write(' 失败\n'); break; }
    const batch = resp.data.items || [];
    let kept = 0;
    for (const item of batch) {
      const ts = item.fields[dateField];
      if (typeof ts === 'number' && ts < DATE_CUTOFF) { stopped = true; break; }
      items.push(item);
      kept++;
    }
    process.stderr.write(` 保留${kept}/${batch.length} 条${stopped?' (已达截止日期，停止)':''}\n`);
    if (stopped || !resp.data.has_more) break;
    pageToken = resp.data.page_token;
    page++;
  }
  return items;
}

// 毫秒时间戳 → "YYYY.MM.DD"（北京时间）
function tsToDate(ts) {
  if (!ts || typeof ts !== 'number') return '';
  const d = new Date(ts + 8 * 3600 * 1000);
  return `${d.getUTCFullYear()}.${String(d.getUTCMonth()+1).padStart(2,'0')}.${String(d.getUTCDate()).padStart(2,'0')}`;
}

// ── 三次精准查询 ──
process.stderr.write('读取 平台排期汇总表...\n');

// 查询1：待上线（全量）
const q1 = await fetchByFilter('待上线', {
  conjunction: 'and',
  conditions: [{ field_name: '上线状态', operator: 'is', value: ['待上线'] }]
});

// 查询2：已上线 且 有服务端发版日（降序，早于截止日期即停止）
const q2 = await fetchByFilterWithDateStop('已上线/服务端', {
  conjunction: 'and',
  conditions: [
    { field_name: '上线状态', operator: 'is', value: ['已上线'] },
    { field_name: '版本发版日（服务端）', operator: 'isNotEmpty', value: [] }
  ]
}, '版本发版日（服务端）');

// 查询3：已上线 且 有客户端发版日（降序，早于截止日期即停止）
const q3 = await fetchByFilterWithDateStop('已上线/客户端', {
  conjunction: 'and',
  conditions: [
    { field_name: '上线状态', operator: 'is', value: ['已上线'] },
    { field_name: '版本发版日（客户端）', operator: 'isNotEmpty', value: [] }
  ]
}, '版本发版日（客户端）');

// 查询4：已完成（无需发布）且 有服务端发版日（降序，早于截止日期即停止）
const q4 = await fetchByFilterWithDateStop('已完成/服务端', {
  conjunction: 'and',
  conditions: [
    { field_name: '上线状态', operator: 'is', value: ['已完成（无需发布）'] },
    { field_name: '版本发版日（服务端）', operator: 'isNotEmpty', value: [] }
  ]
}, '版本发版日（服务端）');

// 查询5：已完成（无需发布）且 有客户端发版日（降序，早于截止日期即停止）
const q5 = await fetchByFilterWithDateStop('已完成/客户端', {
  conjunction: 'and',
  conditions: [
    { field_name: '上线状态', operator: 'is', value: ['已完成（无需发布）'] },
    { field_name: '版本发版日（客户端）', operator: 'isNotEmpty', value: [] }
  ]
}, '版本发版日（客户端）');

// 合并去重（按 record_id）
const seen = new Set();
const rawItems = [];
for (const item of [...q1, ...q2, ...q3, ...q4, ...q5]) {
  if (!seen.has(item.record_id)) {
    seen.add(item.record_id);
    rawItems.push(item);
  }
}
process.stderr.write(`\n合并去重后：${rawItems.length} 条\n`);

// ── 过滤 & 映射 ──
const allRecords = [];
let skipChild = 0, skipDate = 0;

for (const item of rawItems) {
  const f = item.fields;

  // 只保留父级需求（父记录为空对象或无内容）
  const 父记录 = f['父记录'];
  const isChild = 父记录 && typeof 父记录 === 'object' && !Array.isArray(父记录)
    ? Object.keys(父记录).length > 0
    : (Array.isArray(父记录) && 父记录.length > 0 && (父记录[0].text_arr || []).length > 0);
  if (isChild) { skipChild++; continue; }

  const rawStatus = (f['上线状态'] || '').trim();

  // 已上线/已完成：发版日 >= 截止日期
  if (rawStatus === '已上线' || rawStatus === '已完成（无需发布）') {
    const clientTs = f['版本发版日（客户端）'] || 0;
    const serverTs = f['版本发版日（服务端）'] || 0;
    const releaseTs = Math.max(clientTs, serverTs);
    if (releaseTs < DATE_CUTOFF) { skipDate++; continue; }
  }

  const taskCell = f['任务描述'];
  const taskName = (typeof taskCell === 'object' && taskCell !== null)
    ? (taskCell.text || '').trim()
    : (taskCell || '').toString().trim();
  const taskLink = (typeof taskCell === 'object' && taskCell !== null) ? (taskCell.link || '') : '';
  if (!taskName) continue;

  const submitterArr = f['需求提单人'];
  const submitter = Array.isArray(submitterArr) && submitterArr.length
    ? (submitterArr[0].name || '').trim() : '';
  if (!submitter) continue;

  const status = rawStatus === '已完成（无需发布）' ? '已上线' : rawStatus;
  const updateDate = tsToDate(f['最后更新时间']);
  const expect     = tsToDate(f['预期对外时间']);
  const etaTs      = f['版本发版日（客户端）'] || f['版本发版日（服务端）'];
  const eta        = tsToDate(etaTs);
  const game       = (f['成本中心（一级）'] || '').trim();
  const studio     = (f['人员所属一级分组'] || '技术中台').trim();

  allRecords.push({
    studio, game,
    task: taskName, link: taskLink,
    submitter, avatar: '',
    status,
    update: '',
    updateDate, expect, eta,
    anomaly: '无',
  });
}

process.stderr.write(`过滤子任务：${skipChild} 条 | 日期不符：${skipDate} 条\n`);
process.stderr.write(`\n共 ${allRecords.length} 条有效记录\n`);

// 按 studio 统计
const cnt = {};
allRecords.forEach(r => { cnt[r.studio] = (cnt[r.studio]||0)+1; });
Object.entries(cnt).sort((a,b)=>b[1]-a[1]).forEach(([s,c]) =>
  process.stderr.write(`  ${s}: ${c} 条\n`)
);

// ── 更新 index.html ──
let html = readFileSync(INDEX_FILE, 'utf-8');
const syncVersion = Date.now().toString();
const newBlock = `const ALL_DATA = ${JSON.stringify(allRecords, null, 2)};`;
let newHtml = html.replace(/const ALL_DATA = \[[\s\S]*?\n\];/, newBlock);
newHtml = newHtml.replace(/const DATA_VERSION = '[^']*';/, `const DATA_VERSION = '${syncVersion}';`);

const submitters = [...new Set(allRecords.map(r=>r.submitter).filter(Boolean))]
  .sort((a,b) => a.localeCompare(b,'zh'));
const submitterOptions = '<option value="">全部提单人</option>' +
  submitters.map(s=>`<option value="${s}">${s}</option>`).join('');
newHtml = newHtml.replace(
  /(<select[^>]+id="f-submitter"[^>]*>)[\s\S]*?(<\/select>)/,
  `$1\n            ${submitterOptions}\n          $2`
);

if (newHtml === html) {
  process.stderr.write('❌ 未匹配到 ALL_DATA\n'); process.exit(1);
}
writeFileSync(INDEX_FILE, newHtml, 'utf-8');
process.stderr.write('✅ index.html 更新完成\n');
