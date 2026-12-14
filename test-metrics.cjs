// Prometheus 文本输出（lib/metrics.cjs）：分位、状态聚合、格式合法性
// 4.5.7：把 cwd 固定到本测试所在目录 —— 这些测试用相对路径读 server.cjs / README.md 等仓库文件，
// 以前只在「从仓库根启动」时才对；现在从任何目录启动结果都一样。
process.chdir(__dirname);
const { renderMetrics, latencyQuantiles, statusCounts } = require('./lib/metrics.cjs');

let pass = 0, fail = 0;
const check = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (extra === undefined ? '' : '  → ' + JSON.stringify(extra))); }
};

// ---------- 延迟分位 ----------
{
  const rows = [{ ms: 100 }, { ms: 300 }, { ms: 200 }, { ms: 0 }, { ms: undefined }, { ms: 'x' }];
  const q = latencyQuantiles(rows, [0.5, 0.9, 0.95]);
  check('分位只统计有效 ms（最近秩 p50=100）', q[0.5] === 100, q);
  check('p90 落在最大附近', q[0.9] === 300, q);
  check('p95 不超过最大值', q[0.95] === 300, q);
  const empty = latencyQuantiles([], [0.5]);
  check('空 journal → 分位为 null', empty[0.5] === null);
}

// ---------- 状态聚合 ----------
{
  const rows = [{ status: 'ok' }, { status: 'ok' }, { status: 'tool_calls' }, { status: 'error' }, {}];
  const c = statusCounts(rows);
  check('按状态聚合且按次数倒序', c[0][0] === 'ok' && c[0][1] === 2, c);
  check('缺 status 记 unknown', c.some(([k]) => k === 'unknown'));
}

// ---------- 输出格式 ----------
{
  const out = renderMetrics({
    stats: { ok: 10, fail: 2, total: 12, toolCalls: 7, toolRetries: 1, toolMisses: 0, callPositionViolations: 2, callPositionFixed: 1, undeclaredCalls: 3, undeclaredFixed: 2, promptTokens: 1000, completionTokens: 500, cachedTokens: 200 },
    journal: [{ status: 'ok', ms: 100 }, { status: 'error', ms: 300 }],
    inflight: 1, uptimeMs: 125000, connected: true, version: '4.0.82',
  });
  const lines = out.split('\n').filter(Boolean);
  check('有 HELP/TYPE 头', lines.some((l) => l.startsWith('# HELP trae2api_up ')) && lines.some((l) => l.startsWith('# TYPE trae2api_up ')));
  check('每个指标行都是 "name value" 或 "name{labels} value"', lines.filter((l) => !l.startsWith('#')).every((l) => /^[a-zA-Z_:][a-zA-Z0-9_:]*(\{[^}]*\})? -?\d+(\.\d+)?$/.test(l)), lines.filter((l) => !l.startsWith('#')).filter((l) => !/^[a-zA-Z_:][a-zA-Z0-9_:]*(\{[^}]*\})? -?\d+(\.\d+)?$/.test(l)));
  check('数值都是数字（无 NaN/undefined）', !/NaN|undefined|null/.test(out));
  check('up=1 与 upstream_connected=1', out.includes('trae2api_up 1') && out.includes('trae2api_upstream_connected 1'));
  check('uptime 秒数正确', out.includes('trae2api_uptime_seconds 125'));
  check('在途数为 1', out.includes('trae2api_inflight_requests 1'));
  check('版本放 label', out.includes('trae2api_version_info{version="4.0.82"} 1'));
  check('请求计数带 status label', out.includes('trae2api_requests_total{status="ok"} 10') && out.includes('trae2api_requests_total{status="fail"} 2'));
  check('回灌计数都在', out.includes('trae2api_call_position_violations_total 2') && out.includes('trae2api_undeclared_tool_calls_total 3') && out.includes('trae2api_undeclared_tool_fixed_total 2'));
  // 4.5.21：库忙自动重试也要有计数（否则「到底触发过没有」只能翻日志）
  check('库忙重试计数在', out.includes('trae2api_db_busy_retries_total 0'));
  check('token 计数都在', out.includes('trae2api_prompt_tokens_total 1000') && out.includes('trae2api_completion_tokens_total 500') && out.includes('trae2api_cached_tokens_total 200'));
  check('延迟分位带 quantile label', out.includes('trae2api_latency_ms{quantile="0.5"} 100') && out.includes('trae2api_latency_ms{quantile="0.95"} 300'));
  check('journal 状态计数', out.includes('trae2api_journal_status{status="error"} 1'));
  check('末尾有换行', out.endsWith('\n'));
  const helps = lines.filter((l) => l.startsWith('# HELP ')).map((l) => l.split(' ')[2]);
  const types = lines.filter((l) => l.startsWith('# TYPE ')).map((l) => l.split(' ')[2]);
  check('HELP 去重（同名只出现一次）', new Set(helps).size === helps.length, helps.filter((v, i) => helps.indexOf(v) !== i));
  check('TYPE 去重', new Set(types).size === types.length);
}

// ---------- 无数据时不崩 ----------
{
  let threw = false, out = '';
  try { out = renderMetrics({}); } catch { threw = true; }
  check('空入参不抛', threw === false);
  check('空入参仍输出 up=1', out.includes('trae2api_up 1'));
  check('空入参分位为 0 而不是 NaN', out.includes('trae2api_latency_ms{quantile="0.5"} 0'));
}

// ---------- label 转义 ----------
{
  const out = renderMetrics({ version: 'a"b\\c\nd' });
  check('label 里的引号/反斜杠被转义', out.includes('version="a\\"b\\\\c d"'), out.split('\n').find((l) => l.includes('version_info')));
}

// ---------- server 接线 ----------
{
  const fs = require('fs');
  const s = fs.readFileSync('server.cjs', 'utf8');
  check('server 引入 metrics', s.includes("require('./lib/metrics.cjs')"));
  check('注册 /metrics 路由', s.includes("p === '/metrics'"));
  check('/metrics 用 text/plain + version=0.0.4', s.includes("text/plain; version=0.0.4"));
  check('/metrics 需要回环或 Bearer key', /p === '\/metrics'[\s\S]{0,600}isLoopback\(req\)[\s\S]{0,200}bearer === key/.test(s));
  check('未授权返回 401', /p === '\/metrics'[\s\S]{0,700}json\(res, 401/.test(s));
}

console.log('\n合计 ' + (pass + fail) + ' 项：' + pass + ' 通过，' + fail + ' 失败');
process.exit(fail ? 1 : 0);
