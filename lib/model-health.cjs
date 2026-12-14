// 模型健康汇总（纯函数）—— 4.5.2
//
// 用途：客户端选模型全靠猜。实测差异很大（Doubao p90 21s vs DeepSeek-V4-Pro p90 246s），
// 但 /v1/models 里没有任何"最近好不好用"的信号。这里从 journal 的行里按模型聚合出
// 最近一个窗口的成功率与延迟分位，供 /v1/models 的 x_health 字段与 /api/status 复用。

const OK_STATUSES = new Set(['ok', 'tool_calls']);

// 分位用 nearest-rank（不插值）：延迟分布的惯用口径，且不会产生小数毫秒
function quantile(sorted, p) {
  if (!sorted.length) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.floor(sorted.length * p)));
  return sorted[idx];
}

function isOkRow(row) {
  return OK_STATUSES.has(String(row && row.status));
}

/**
 * @param {object} o
 * @param {Array<object>} o.rows       journal 行（{ ts, model, status, ms }）
 * @param {number} [o.now]
 * @param {number} [o.windowMs]        统计窗口（默认 1 小时）
 * @param {number} [o.minSamples]      少于这个样本数就不给结论（默认 3，避免 1 次就当规律）
 * @returns {Record<string, {samples:number, ok:number, successRate:number, p50Ms:number, p90Ms:number, lastTs:number}>}
 */
function summarizeModelHealth(o = {}) {
  const now = Number(o.now) || Date.now();
  const windowMs = Math.max(60e3, Number(o.windowMs) || 3600e3);
  const minSamples = Math.max(1, Number(o.minSamples) || 3);
  const rows = Array.isArray(o.rows) ? o.rows : [];

  const acc = new Map();
  for (const r of rows) {
    if (!r || !r.model) continue;
    const ts = Number(r.ts) || 0;
    if (now - ts > windowMs) continue;
    const key = String(r.model);
    // 限流/内部错误那类行会把模型名记成 '-' 或 '?'，它们不是真实模型，不该出现在健康表里
    if (!key || key === '-' || key === '?') continue;
    const cur = acc.get(key) || { samples: 0, ok: 0, ms: [], lastTs: 0 };
    cur.samples += 1;
    if (isOkRow(r)) cur.ok += 1;
    const ms = Number(r.ms);
    if (Number.isFinite(ms) && ms >= 0) cur.ms.push(ms);
    if (ts > cur.lastTs) cur.lastTs = ts;
    acc.set(key, cur);
  }

  const out = {};
  for (const [model, cur] of acc) {
    if (cur.samples < minSamples) continue;             // 样本太少不给结论，客户端自然回落到"未知"
    const sorted = cur.ms.slice().sort((a, b) => a - b);
    out[model] = {
      samples: cur.samples,
      ok: cur.ok,
      successRate: Number((cur.ok / cur.samples).toFixed(3)),
      p50Ms: quantile(sorted, 0.5),
      p90Ms: quantile(sorted, 0.9),
      lastTs: cur.lastTs,
    };
  }
  return out;
}

module.exports = { summarizeModelHealth };
