// Prometheus 文本输出：纯函数，便于单测
// 覆盖：请求数（按状态）、在途、延迟分位、token 累计、工具/回灌计数、上游连通性、运行时长

const esc = (v) => String(v).replace(/\\/g, '\\\\').replace(/\n/g, ' ').replace(/"/g, '\\"');

/** 从 journal 里算延迟分位（毫秒），只统计有 ms 的行 */
function latencyQuantiles(rows, qs) {
  const list = (rows || []).map((r) => Number(r.ms)).filter((n) => Number.isFinite(n) && n >= 0).sort((a, b) => a - b);
  const out = {};
  for (const q of qs) {
    if (!list.length) { out[q] = null; continue; }
    const idx = Math.min(list.length - 1, Math.max(0, Math.ceil(q * list.length) - 1));
    out[q] = list[idx];
  }
  return out;
}

/** 按状态聚合 journal（最近 500 条，够看趋势） */
function statusCounts(rows) {
  const m = new Map();
  for (const r of rows || []) {
    const k = String(r.status || 'unknown');
    m.set(k, (m.get(k) || 0) + 1);
  }
  return [...m.entries()].sort((a, b) => b[1] - a[1]);
}

function renderMetrics(input) {
  const o = input || {};
  const stats = o.stats || {};
  const journal = o.journal || [];
  const lines = [];
  const emitted = new Set();   // 同一指标名只输出一次 HELP/TYPE（重复 HELP 会被严格解析器判非法）
  const add = (name, help, type, value, labels) => {
    if (!emitted.has(name)) {
      lines.push('# HELP ' + name + ' ' + help);
      lines.push('# TYPE ' + name + ' ' + type);
      emitted.add(name);
    }
    if (labels) {
      const l = Object.entries(labels).map(([k, v]) => k + '="' + esc(v) + '"').join(',');
      lines.push(name + '{' + l + '} ' + value);
    } else {
      lines.push(name + ' ' + value);
    }
  };

  add('trae2api_up', '网关自身存活（进程能响应即为 1）', 'gauge', 1);
  add('trae2api_upstream_connected', '与 Trae 运行时的 ZeroMQ 连接状态', 'gauge', o.connected ? 1 : 0);
  add('trae2api_uptime_seconds', '进程运行时长（秒）', 'gauge', Math.round((o.uptimeMs || 0) / 1000));
  add('trae2api_inflight_requests', '当前在途聊天请求数', 'gauge', o.inflight || 0);
  add('trae2api_version_info', '版本信息（label 里是版本号）', 'gauge', 1, { version: o.version || '' });

  // 请求计数：优先用累计 stats，缺失时退回 journal 聚合
  const total = Number(stats.total || 0);
  add('trae2api_requests_total', '累计聊天请求数（按结果）', 'counter', Number(stats.ok || 0), { status: 'ok' });
  add('trae2api_requests_total', '累计聊天请求数（按结果）', 'counter', Number(stats.fail || 0), { status: 'fail' });
  add('trae2api_requests_total', '累计聊天请求数（按结果）', 'counter', total, { status: 'all' });
  for (const [status, n] of statusCounts(journal)) {
    add('trae2api_journal_status', '最近 500 条请求里各状态的出现次数', 'gauge', n, { status });
  }

  add('trae2api_tool_calls_total', '解析出工具调用的请求数', 'counter', Number(stats.toolCalls || 0));
  add('trae2api_tool_retries_total', 'tool_choice 纠偏重试次数', 'counter', Number(stats.toolRetries || 0));
  add('trae2api_tool_misses_total', '要求调用却没解析到 CALL 的次数', 'counter', Number(stats.toolMisses || 0));
  add('trae2api_call_position_violations_total', 'CALL 不在行首的次数', 'counter', Number(stats.callPositionViolations || 0));
  add('trae2api_call_position_retries_total', '位置违规回灌次数', 'counter', Number(stats.callPositionRetries || 0));
  add('trae2api_call_position_fixed_total', '位置违规回灌后纠正成功的次数', 'counter', Number(stats.callPositionFixed || 0));
  add('trae2api_undeclared_tool_calls_total', '调用了未声明工具次数', 'counter', Number(stats.undeclaredCalls || 0));
  add('trae2api_undeclared_tool_retries_total', '未声明回灌次数', 'counter', Number(stats.undeclaredRetries || 0));
  add('trae2api_undeclared_tool_fixed_total', '未声明回灌后纠正成功次数', 'counter', Number(stats.undeclaredFixed || 0));
  add('trae2api_reasoning_aborts_total', '思考被掐断次数', 'counter', Number(stats.reasoningAborts || 0));
  add('trae2api_empty_content_total', '只出思考无正文无调用次数', 'counter', Number(stats.emptyContent || 0));
  add('trae2api_empty_retries_total', '只思考不输出后的自动纠偏重试次数', 'counter', Number(stats.emptyRetries || 0));
  add('trae2api_client_gone_total', '客户端提前断开次数', 'counter', Number(stats.clientGone || 0));
  add('trae2api_db_busy_retries_total', '上游数据库忙（SQLITE_BUSY）自动重试次数', 'counter', Number(stats.dbBusyRetries || 0));

  add('trae2api_prompt_tokens_total', '累计输入 token', 'counter', Number(stats.promptTokens || 0));
  add('trae2api_completion_tokens_total', '累计输出 token', 'counter', Number(stats.completionTokens || 0));
  add('trae2api_cached_tokens_total', '累计命中缓存的输入 token', 'counter', Number(stats.cachedTokens || 0));

  const qs = latencyQuantiles(journal, [0.5, 0.9, 0.95]);
  for (const [q, v] of Object.entries(qs)) {
    add('trae2api_latency_ms', '最近 500 条请求的端到端延迟分位（毫秒）', 'gauge', v === null ? 0 : v, { quantile: q });
  }
  add('trae2api_journal_rows', 'journal 里可统计的请求条数', 'gauge', journal.length);

  return lines.join('\n') + '\n';
}

module.exports = { renderMetrics, latencyQuantiles, statusCounts };
