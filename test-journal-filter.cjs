// journal 筛选与分页（lib/journal-filter.cjs）+ 面板/服务端接线
// 4.5.7：把 cwd 固定到本测试所在目录 —— 这些测试用相对路径读 server.cjs / README.md 等仓库文件，
// 以前只在「从仓库根启动」时才对；现在从任何目录启动结果都一样。
process.chdir(__dirname);
const fs = require('fs');
const { filterJournal, matchStatus } = require('./lib/journal-filter.cjs');

let pass = 0, fail = 0;
const check = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (extra === undefined ? '' : '  → ' + JSON.stringify(extra))); }
};

// 造一批时间正序的 journal（旧 → 新）
const rows = [];
const push = (o) => rows.push(Object.assign({ ts: 1700000000000 + rows.length * 1000 }, o));
push({ status: 'ok', model: 'Doubao-Seed-Code', kind: 'sse', callNames: [] });
push({ status: 'tool_calls', model: 'Doubao-Seed-Code', kind: 'sse', callNames: ['write_file', 'read_file'] });
push({ status: 'tool_calls', model: 'DeepSeek-V4-Flash', kind: 'sse', callNames: ['grep'] });
push({ status: 'error', model: 'Doubao-Seed-Code', kind: 'json', error: 'upstream 502' });
push({ status: 'upstream_timeout', model: 'GLM-5', kind: 'sse', error: 'timeout after 25s' });
push({ status: 'call_position_violation', model: 'Doubao-Seed-Code', kind: 'sse', callPositionViolation: ['write_file'] });
push({ status: 'undeclared_tool', model: 'Kimi-K2', kind: 'sse', undeclared: ['get_weather'] });
push({ status: 'internal_error', model: '-', kind: 'json', error: 'internal: boom' });
push({ status: 'truncated_output', model: 'Doubao-Seed-Code', kind: 'sse', blockMode: 'signature' });

// ---------- 默认：最新在前 ----------
{
  const r = filterJournal(rows, {});
  check('默认返回全部（默认 limit 100）', r.rows.length === rows.length && r.matched === rows.length && r.total === rows.length, { n: r.rows.length, m: r.matched });
  check('默认顺序是最新在前', r.rows[0].status === 'truncated_output' && r.rows[r.rows.length - 1].status === 'ok', r.rows.map((x) => x.status));
}

// ---------- 状态档位 ----------
{
  const fail1 = filterJournal(rows, { status: 'error' });   // 仅 err 级
  const fail2 = filterJournal(rows, { status: 'fail' });    // err + warn
  check('status=error（旧语义）= 所有 err 级（error / upstream_timeout / internal_error）', fail1.matched === 3 && fail1.rows.every((x) => ['error', 'upstream_timeout', 'internal_error'].includes(x.status)), fail1.rows.map((x) => x.status));
  check('status=fail = err + warn（3+3=6）', fail2.matched === 6, fail2.rows.map((x) => x.status));
  const warn = filterJournal(rows, { status: 'warn' });
  check('status=warn 只含警告级', warn.matched === 3, warn.rows.map((x) => x.status));
  const tool = filterJournal(rows, { status: 'tool' });
  check('status=tool 只含 tool_calls', tool.matched === 2, tool.rows.map((x) => x.status));
  const exact = filterJournal(rows, { status: 'undeclared_tool' });
  check('status=精确状态名', exact.matched === 1 && exact.rows[0].status === 'undeclared_tool');
  const all = filterJournal(rows, { status: '' });
  check('status 为空 = 不过滤', all.matched === rows.length);
}

// ---------- 关键字 ----------
{
  check('关键字命中模型名', filterJournal(rows, { q: 'deepseek' }).matched === 1);
  check('关键字命中工具名', filterJournal(rows, { q: 'grep' }).matched === 1);
  check('关键字命中错误文本', filterJournal(rows, { q: 'timeout' }).matched === 1);
  check('关键字命中未声明列表', filterJournal(rows, { q: 'get_weather' }).matched === 1);
  check('关键字命中档位', filterJournal(rows, { q: 'signature' }).matched === 1);
  check('关键字大小写不敏感', filterJournal(rows, { q: 'DOUBAO' }).matched === 5);
  check('关键字无命中返回空', filterJournal(rows, { q: 'zzz-not-exist' }).matched === 0);
  check('关键字空白等同不过滤', filterJournal(rows, { q: '   ' }).matched === rows.length);
}

// ---------- kind / model / call ----------
{
  check('kind=json 只含非流式', filterJournal(rows, { kind: 'json' }).matched === 2, filterJournal(rows, { kind: 'json' }).rows.map((x) => x.status));
  check('model 模糊匹配（Doubao 共 5 条）', filterJournal(rows, { model: 'doubao' }).matched === 5, filterJournal(rows, { model: 'doubao' }).matched);
  check('call 匹配工具名', filterJournal(rows, { call: 'read' }).matched === 1);
  check('组合筛选（状态+关键字）', filterJournal(rows, { status: 'warn', q: 'doubao' }).matched === 2);
}

// ---------- 分页 ----------
{
  const p1 = filterJournal(rows, { limit: 3, offset: 0 });
  const p2 = filterJournal(rows, { limit: 3, offset: 3 });
  check('第一页 3 条', p1.rows.length === 3 && p1.offset === 0);
  check('第二页 3 条', p2.rows.length === 3 && p2.offset === 3);
  check('两页不重叠', !p1.rows.some((a) => p2.rows.some((b) => a.ts === b.ts)));
  check('matched/total 不随分页变', p1.matched === rows.length && p2.matched === rows.length && p2.total === rows.length);
  const tail = filterJournal(rows, { limit: 5, offset: 20 });
  check('越界 offset 返回空页但 matched 仍正确', tail.rows.length === 0 && tail.matched === rows.length);
  const big = filterJournal(rows, { limit: 9999 });
  check('limit 上限截到 500', big.limit === 500, big.limit);
  const neg = filterJournal(rows, { limit: 3, offset: -5 });
  check('负 offset 归零', neg.offset === 0 && neg.rows.length === 3);
  check('过滤后分页按过滤结果的顺序', filterJournal(rows, { status: 'tool', limit: 1, offset: 0 }).rows[0].status === 'tool_calls');
}

// ---------- matchStatus 直接测 ----------
{
  check('matchStatus 未知状态名精确匹配', matchStatus({ status: 'custom' }, 'custom') === true && matchStatus({ status: 'other' }, 'custom') === false);
  check('matchStatus all 表示全部', matchStatus({ status: 'error' }, 'all') === true);
}

// ---------- agentType 过滤（4.0.86） ----------
{
  const withAgent = [
    { status: 'tool_calls', model: 'x', agentType: 'chat', ms: 100 },
    { status: 'tool_calls', model: 'y', agentType: 'builder', ms: 200, builderFallback: true },
    { status: 'ok', model: 'z', agentType: 'chat', ms: 300 },
    { status: 'ok', model: 'w', ms: 400 },
  ];
  check('agent=chat 只留 chat', filterJournal(withAgent, { agent: 'chat' }).matched === 2);
  check('agent=builder 只留 builder', filterJournal(withAgent, { agent: 'builder' }).matched === 1);
  check('agent 不区分大小写', filterJournal(withAgent, { agent: 'CHAT' }).matched === 2);
  check('agent 空串不过滤', filterJournal(withAgent, { agent: '' }).matched === 4);
  check('没有 agentType 的行不会被 chat 命中', !filterJournal(withAgent, { agent: 'chat' }).rows.some((r) => !r.agentType));
  check('agent + status 组合', filterJournal(withAgent, { agent: 'builder', status: 'tool' }).matched === 1);
  check('关键字能命中 agentType', filterJournal(withAgent, { q: 'builder' }).matched === 1);

// ---------- agent 族匹配（4.2.2）----------
const withMcp = [
  { status: 'tool_calls', model: 'a', agentType: 'builder', ms: 100 },
  { status: 'tool_calls', model: 'b', agentType: 'builder_with_mcp', ms: 200 },
  { status: 'ok', model: 'c', agentType: 'chat', ms: 300 },
];
check('agent=builder 覆盖 builder_with_mcp（面板没有单独入口）', filterJournal(withMcp, { agent: 'builder' }).matched === 2);
check('agent=chat 不受 builder 族影响', filterJournal(withMcp, { agent: 'chat' }).matched === 1);
check('agent=builder_with_mcp 仍可精确指定', filterJournal(withMcp, { agent: 'builder_with_mcp' }).matched === 1);
check('agent=构建器拼错时不误命中', filterJournal(withMcp, { agent: 'builder_with' }).matched === 0);

// ---------- 面板选项与后端别名一致（防止以后加选项但后端不认）----------
{
  const html = fs.readFileSync('public/index.html', 'utf8');
  const sel = html.match(/<select id="reqStatus"[^>]*>([\s\S]*?)<\/select>/);
  const values = sel ? [...sel[1].matchAll(/<option value="([^"]*)"/g)].map((m) => m[1]) : [];
  const aliases = ['', 'all', 'error', 'fail', 'warn', 'tool', 'failure', 'abnormal'];
  const bad = values.filter((v) => aliases.indexOf(v) < 0);
  check('面板每个状态选项后端都认（避免选了等于没筛）', bad.length === 0, bad);
  check('面板提供「仅警告」', values.indexOf('warn') >= 0, values);
}
}

// ---------- 服务端与面板接线 ----------
{
  const s = fs.readFileSync('server.cjs', 'utf8');
  check('server 引入 journal-filter', s.includes("require('./lib/journal-filter.cjs')"));
  check('apiRequests 走 filterJournal', /function apiRequests[\s\S]{0,700}filterJournal\(JOURNAL, query\)/.test(s));
  check('apiRequests 支持 q/kind/model/call/offset', /'q'/.test(s) && /'call'/.test(s) && /'offset'/.test(s));
  check('返回 matched/total 供面板显示', /matched: out\.matched/.test(s));
  check('apiRequests 支持 agent 参数', /agent: url\.searchParams\.get\('agent'\)/.test(s));

  const h = fs.readFileSync('public/index.html', 'utf8');
  for (const id of ['reqQ', 'btnReqPrev', 'btnReqNext', 't-posviol', 't-posfix', 't-undcalls', 't-undfix', 't-rabt', 't-cgone']) {
    check('面板有 #' + id, h.includes('id="' + id + '"'));
  }
  check('面板状态标签含 internal_error', /internal_error: \['err', '网关内部错误'\]/.test(h));
  check('面板请求带 q 与 offset', /qs\.set\('q', q\)/.test(h) && /offset: String\(reqOffset\)/.test(h));
  check('面板显示命中数', /命中 \$\{matched\} 条/.test(h));
  check('面板有模式筛选 #reqAgent', h.includes('id="reqAgent"'));
  check('面板请求带 agent 参数', /qs\.set\('agent', agent\)/.test(h));
  check('面板行内渲染 agentType', h.includes('r.agentType'));
  check('面板行内渲染 builderFallback', h.includes('r.builderFallback'));
  {
    const head = h.split('\n').find((l) => l.includes('<th>时间</th>'));
    const thCount = (head.match(/<th[ >]/g) || []).length;   // 允许带属性的表头（4.5.2 起「首字」列带 title）
    const body = h.slice(h.indexOf('async function refreshRequests'), h.indexOf('// ---------- 错误汇总 ----------'));
    const tdCount = (body.match(/<td/g) || []).length;
    check('请求日志表头与行单元格数量一致（13）', thCount === 13 && tdCount === 13, { thCount, tdCount });
    check('表头有「模式」「兜底」两列', head.includes('<th>模式</th>') && head.includes('<th>兜底</th>'));
  }
  check('旧提示行已移除（不会覆盖命中提示）', !/共 \$\{d\.total \?\? 0\} 条记录/.test(h));
  check('筛选变化回到第一页', /reqOffset = 0; refreshRequests\(\)/.test(h));
  check('翻页按钮禁用逻辑', /btnReqNext'\)\.disabled = to >= matched/.test(h));
}

console.log('\n合计 ' + (pass + fail) + ' 项：' + pass + ' 通过，' + fail + ' 失败');
process.exit(fail ? 1 : 0);
