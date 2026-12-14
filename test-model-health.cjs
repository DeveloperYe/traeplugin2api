// 模型健康汇总（4.5.2）
const { summarizeModelHealth } = require('./lib/model-health.cjs');

let pass = 0, fail = 0;
const check = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (extra === undefined ? '' : '  → ' + JSON.stringify(extra))); }
};
const NOW = 1_800_000_000_000;
const R = (model, status, ms, agoMs = 1000) => ({ ts: NOW - agoMs, model, status, ms });

// ---------- 基本聚合 ----------
{
  const rows = [
    R('m1', 'ok', 1000, 5000), R('m1', 'tool_calls', 3000, 4000),
    R('m1', 'error', 500, 3000), R('m1', 'ok', 9000, 2000),
    R('m2', 'ok', 200, 1000), R('m2', 'ok', 300, 900),
  ];
  const h = summarizeModelHealth({ rows, now: NOW, minSamples: 3 });
  check('样本 ≥minSamples 的模型才出现', !!h.m1 && !h.m2, Object.keys(h));
  check('成功 = ok + tool_calls（3/4）', h.m1.samples === 4 && h.m1.ok === 3 && h.m1.successRate === 0.75, h.m1);
  check('p50 用 nearest-rank（4 条取第 3 个 = 3000）', h.m1.p50Ms === 3000, h.m1);
  check('p90 落在高分位（9000）', h.m1.p90Ms === 9000, h.m1);
  check('lastTs 取最新', h.m1.lastTs === NOW - 2000, h.m1);
}

// ---------- 窗口与样本门槛 ----------
{
  const rows = [R('a', 'ok', 100, 1000), R('a', 'ok', 100, 10 * 3600e3), R('a', 'ok', 100, 20 * 3600e3)];
  const h1h = summarizeModelHealth({ rows, now: NOW, windowMs: 3600e3, minSamples: 1 });
  check('窗口内只有 1 条 → samples=1', h1h.a.samples === 1, h1h.a);
  const hAll = summarizeModelHealth({ rows, now: NOW, windowMs: 24 * 3600e3, minSamples: 1 });
  check('放宽窗口到 24h → samples=3', hAll.a.samples === 3, hAll.a);
  const hMin = summarizeModelHealth({ rows, now: NOW, windowMs: 24 * 3600e3, minSamples: 5 });
  check('样本不足 minSamples → 不输出该模型', hMin.a === undefined);
}

// ---------- 边界 ----------
{
  check('空输入 → 空对象', JSON.stringify(summarizeModelHealth({ rows: [], now: NOW })) === '{}');
  check('rows 非数组不炸', JSON.stringify(summarizeModelHealth({ rows: null, now: NOW })) === '{}');
  const bad = [{ ts: NOW, model: '', status: 'ok', ms: 1 }, { ts: NOW, model: 'x', status: 'ok', ms: 'NaN' }, { ts: NOW, model: 'x', status: 'ok', ms: 5 }];
  const h = summarizeModelHealth({ rows: bad, now: NOW, minSamples: 1 });
  check('空模型名被丢弃', h[''] === undefined && !!h.x);
  check('非法 ms 不计入分位但不丢样本', h.x.samples === 2 && h.x.p50Ms === 5, h.x);
  check('successRate 保留 3 位小数', summarizeModelHealth({ rows: [R('z', 'ok', 1), R('z', 'error', 1), R('z', 'error', 1)], now: NOW, minSamples: 1 }).z.successRate === 0.333);
  const placeholder = summarizeModelHealth({ rows: [R('-', 'error', 0), R('-', 'error', 0), R('?', 'error', 0), R('?', 'error', 0)], now: NOW, minSamples: 1 });
  check('占位模型名（- / ?）不进健康表', Object.keys(placeholder).length === 0, Object.keys(placeholder));
}

console.log('\n合计 ' + (pass + fail) + ' 项：' + pass + ' 通过，' + fail + ' 失败');
process.exit(fail ? 1 : 0);
