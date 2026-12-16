// P2 #5 include_usage / #6 并行早公告 / #7 工具自测 / #8 X-Call-Format 收口
// 4.5.7：把 cwd 固定到本测试所在目录 —— 这些测试用相对路径读 server.cjs / README.md 等仓库文件，
// 以前只在「从仓库根启动」时才对；现在从任何目录启动结果都一样。
process.chdir(__dirname);
const fs = require('fs');
const server = fs.readFileSync('server.cjs', 'utf8');
const panel = fs.readFileSync('public/index.html', 'utf8');

let pass = 0, fail = 0;
const check = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (extra === undefined ? '' : '  → ' + JSON.stringify(extra))); }
};

// ---------- #5 stream_options.include_usage ----------
check('读取 body.stream_options.include_usage', /const includeUsage = !!\(body\.stream_options && body\.stream_options\.include_usage\);/.test(server));
check('流式收尾发纯 usage 帧（choices 空数组）', /if \(includeUsage\) sendSse\(res, \{[^}]*choices: \[\], usage: toClientUsage\(usage\)/.test(server));
check('usage 帧在 [DONE] 之前', /if \(includeUsage\)[\s\S]{0,200}\[DONE\]/.test(server));
check('非流式本来就带 usage', /usage: toClientUsage\(usage\)/.test(server));

// ---------- #6 并行早公告 ----------
check('earlyCalls 是数组', server.includes('const earlyCalls = [];'));
check('announceCall 统一公告', /const announceCall = \(rawName, tag\) => \{/.test(server));
check('同名只公告一次', /earlyCalls\.some\(\(e\) => e\.name === name\)/.test(server));
check('最多公告 4 个', /earlyCalls\.length >= 4/.test(server));
check('公告的 index 递增', /const idx = earlyCalls\.length;/.test(server) && /index: idx, id: rec\.id/.test(server));
check('toolMode 之后继续扫描', /if \(toolMode\) \{ scanMoreCalls\(d\); return; \}/.test(server));
check('scanMoreCalls 同时认代码块与裸 CALL', /scanMoreCalls = \(d\) => \{[\s\S]{0,700}FENCE\.exec\(scanBuf\)[\s\S]{0,300}BARE\.exec\(scanBuf\)/.test(server));
check('回灌守卫用 earlyCalls.length', /!earlyCalls\.length/.test(server) && !/!earlyCall\b(?!s)/.test(server));
check('流尾按位置/名字复用早公告 id', /const reuse = \(earlyCalls\[i\] && String\(c\.function\.name\) === earlyCalls\[i\]\.name\)/.test(server));
check('复用后标记 used 防止重复占用', /if \(reuse\) \{ c\.id = reuse\.id; reuse\.used = true; \}/.test(server));
check('resetEmitter 清空 earlyCalls 与 scanBuf', /earlyCalls\.length = 0; scanBuf = ''/.test(server));

// ---------- #7 工具自测 ----------
check('服务端有 apiToolTest', /async function apiToolTest\(req, res\)/.test(server));
check('自测走内部回环 /v1（复用真实链路）', /fetch\('http:\/\/127\.0\.0\.1:' \+ PORT \+ '\/v1\/chat\/completions'/.test(server));
check('自测用配置里的 key 授权', /const \{ key \} = authCfg\(\);\s*\n\s*const t0 = Date\.now\(\);\s*\n\s*const headers = \{ 'Content-Type': 'application\/json', Authorization: 'Bearer ' \+ key \};/.test(server));
check('自测支持按请求切形态', /headers\['X-Call-Format'\] = fmt/.test(server));
check('自测校验参数合法性并检测泄漏', server.includes('argsValid') && server.includes('const leak = /(^|\\n)\\s*CALL'));
check('注册 /api/tooltest 路由', server.includes("p === '/api/tooltest' && req.method === 'POST'"));
check('面板有工具自测 tab', panel.includes('data-tab="tooltest"') && panel.includes('id="tab-tooltest"'));
for (const id of ['tt-model', 'tt-format', 'tt-max', 'tt-tools', 'tt-prompt', 'tt-run', 'tt-result']) {
  check('面板有 #' + id, panel.includes('id="' + id + '"'));
}
check('面板预置了 3 个示例工具', /id="tt-tools"[\s\S]{0,2000}write_file[\s\S]{0,600}read_file[\s\S]{0,600}list_files/.test(panel));
check('面板 tab 切换会初始化模型下拉', panel.includes("btn.dataset.tab === 'tooltest'") && panel.includes('async function initToolTest'));
check('面板渲染调用表与泄漏标记', panel.includes('正文无泄漏') && panel.includes('没有解析出工具调用'));

// ---------- #8 X-Call-Format 收口 ----------
check('默认只对回环生效', /const fmtHeaderAllowed = !fmtHeader \|\| isLoopback\(req\) \|\| trae\.cfg\.allow_call_format_header === true;/.test(server));
check('非回环忽略该头，回落配置值', /fmtHeaderAllowed && fmtHeader \? fmtHeader : String\(\(trae\.cfg && trae\.cfg\.call_format\) \|\| 'fence'\)/.test(server));
check('有配置开关 allow_call_format_header', server.includes('allow_call_format_header'));

// ---------- 面板结构 ----------
{
  const o = (panel.match(/<div\b/g) || []).length, c = (panel.match(/<\/div>/g) || []).length;
  check('面板 div 配平', o === c, { o, c });
  const sec = panel.slice(panel.indexOf('id="tab-tooltest"'), panel.indexOf('<!-- ============ 设置'));
  check('自测页 div 配平', (sec.match(/<div\b/g) || []).length === (sec.match(/<\/div>/g) || []).length);
  check('自测页用 grid3 + 整行卡片', sec.includes('class="card wide"') && sec.includes('class="grid3"'));
}

// ---------- 日志降噪（4.0.88）----------
{
  const aha = fs.readFileSync('lib/aha.cjs', 'utf8');
  check('日志降噪：轮询命令进静默表', /QUIET_COMMANDS = new Set\(\[/.test(aha)
    && aha.includes("'icube.common.getDynamicConfig'") && aha.includes("'icube.event.getABTestConfigByKey'"));
  check('日志降噪：noteQuiet 在调试模式下不静默', /function noteQuiet\(cmdId\) \{[\s\S]{0,120}if \(AHA_DEBUG\) return false;/.test(aha));
  check('日志降噪：已代答行不再打完整 answer（调试时才打）', /→ 已答复' \+ \(AHA_DEBUG \?/.test(aha));
  check('日志降噪：未代答行的 args 只在调试时打', /'（未代答，交上游）' \+ \(AHA_DEBUG \?/.test(aha));
  check('日志降噪：已知配置键应答只在调试时打', /if \(AHA_DEBUG\) moduleLog\('\[aha\] 配置键 '/.test(aha));
  check('日志降噪：每 500 次打一行汇总，保留可观测性', /quietHits % 500 === 0/.test(aha));
  check('日志降噪：未知配置键仍然始终记录', /moduleLog\('\[aha\] 配置键 ' \+ key \+ ' → null（未知键，回未设置）'\)/.test(aha));
}


// ---------- 运行时看护器守卫（4.0.91）----------
{
  check('有看护器探测函数（异步）', /function supervisorCheckAsync\(cb\) \{/.test(server));
  check('探测的是 trae-runtime-super 计划任务', /trae-runtime-super/.test(server) && /Get-ScheduledTask/.test(server));
  check('没有看护器时告警（4.2.0 两路判据）', /没有存活的运行时看护器/.test(server) && /请启用计划任务 trae-runtime-super/.test(server));
  check('看护器在线时打一行 boot', /运行时看护器在线（/.test(server));
  check('runtime_heal 关闭时说明不再自动杀进程', /runtime_heal 已关闭/.test(server));
  check('告警出现在 healer 创建之后（确保配置已加载）', server.indexOf('supervisorCheckAsync((sup)') > server.indexOf('const healer = createHealer({'));
  check('探测失败与「不存在」分开报（状态=unknown vs none）', /mode: 'unknown'/.test(fs.readFileSync('lib/guardian.cjs', 'utf8')) && /没有存活的运行时看护器/.test(fs.readFileSync('lib/guardian.cjs', 'utf8')));
}

// ---------- 代答观测（4.0.92）----------
{
  const ahaSrc = fs.readFileSync('lib/aha.cjs', 'utf8');
  check('代答计数对象存在', /const ANSWER_STATS = \{ answered: 0, unanswered: 0, off: 0 \}/.test(ahaSrc));
  check('命中代答时计数 +1', /ANSWER_STATS\.answered \+= 1/.test(ahaSrc));
  check('未代答/关闭时也计数', /ANSWER_STATS\[__mode === 'off' \? 'off' : 'unanswered'\] \+= 1/.test(ahaSrc));
  check('导出 answerStats()', /function answerStats\(\) \{ return \{ \.\.\.ANSWER_STATS \}; \}/.test(ahaSrc));
  check('/api/status 暴露 answer_mode 与三个计数', ['answer_mode: answerMode()', 'aha_answered', 'aha_unanswered', 'aha_off'].every((k) => server.includes(k)));
  const { answerStats } = require('./lib/aha.cjs');
  const st = answerStats();
  check('answerStats 返回三个数字字段', ['answered', 'unanswered', 'off'].every((k) => typeof st[k] === 'number'));
}

// ---------- 中途断开收尾（4.1.0）----------
{
  const traeSrc = fs.readFileSync("lib/trae.cjs", "utf8");
  check("chat() 的 await 都走 raceAbort（6 处）", (traeSrc.match(/raceAbort\(/g) || []).length >= 6);
  check("abort 时清理看门狗与订阅", /onAbortCleanup/.test(traeSrc));
  check("server 跟踪 sentPayload", server.includes("let sentPayload = false;") && server.includes("sentPayload = true;"));
  check("server 有中途断开守卫", /isUpstreamInterrupted\(out\.status\)/.test(server));
  check("未发送过内容时只重试一次", server.includes("interruptRetried") && server.includes("!sentPayload && !clientGone && !interruptRetried"));
  check("中断时发 upstream_interrupted 错误帧并 [DONE]", /type: .upstream_interrupted./.test(server));
  check("中断记审计 upstream_interrupted", /status: .upstream_interrupted./.test(server));
  check("trae.chat 的 catch 会分类传输层错误", /isTransportError\(e\) \? .upstream_interrupted./.test(server));
  const ahaSrc2 = fs.readFileSync("lib/aha.cjs", "utf8");
  check("断链通知在飞流（connection_lost）", /__stream_end__.*connection_lost/.test(ahaSrc2) && ahaSrc2.includes("已通知"));
  check("socket 挂了 error/close 监听", /sock\.on\(.error./.test(ahaSrc2) && /sock\.on\(.close./.test(ahaSrc2));
  check("__stream_end__ 区分 connection_lost → upstream_interrupted", /lost \? .upstream_interrupted./.test(traeSrc));
}

// ---------- 第五轮审查（4.1.1）----------
{
  check("早公告即置位 sentPayload（避免重复工具调用）", /sentPayload = true;   \/\/ 早公告/.test(server));
  check("最终 tool_calls 帧也置位 sentPayload", /sentPayload = true;   \/\/ 最终工具调用帧/.test(server));
  check("中断日志用重算后的 partial2", /const partial2 =/.test(server) && /已收内容 . \+ partial2/.test(server));
  check("端口占用 → 退出码 3（不打重启风暴）", /EADDRINUSE/.test(server) && /process\.exit\(3\)/.test(server));
  const ahaSrc3 = fs.readFileSync("lib/aha.cjs", "utf8");
  check("_rpcOnce 接收 signal", /async _rpcOnce\([^)]*signal/.test(ahaSrc3));
  check("中止后跳过流注册", /跳过注册/.test(ahaSrc3) && /onStream && !aborted/.test(ahaSrc3));
  const traeSrc3 = fs.readFileSync("lib/trae.cjs", "utf8");
  check("trae 把 signal 传给 aha", /onStream: handle, timeout: [\w.]+, signal/.test(traeSrc3));
}

// ---------- 传输层错误归因（4.2.1）----------
{
  const ahaSrc4 = fs.readFileSync("lib/aha.cjs", "utf8");
  check("aha 记录最近一次传输层错误", /this\.lastTransportError = \{ message/.test(ahaSrc4));
  check("aha 提供 transportErrorSince()", /transportErrorSince\(ts\)/.test(ahaSrc4));
  check("server 把 transportError 传给 diagnoseEmpty", /transportError: \(aha\.transportErrorSince/.test(server));
}

// ---------- 活性判据与自愈宽限（4.4.0）----------
{
  const healthSrc = fs.readFileSync("lib/health.cjs", "utf8");
  check("healthz 用 fresh 判定运行时", /fresh/.test(healthSrc) && /没有任何入站帧/.test(healthSrc));
  check("server 把 lastPongAgeMs 传进 healthz", /lastPongAgeMs/.test(server));
  check("probe 会因通道签名变化重置宽限", /lastRuntimeSig/.test(server) && /运行时通道已变化/.test(server));
  check("GC 同时清两个目录", /function gcDirs/.test(server) && /marscode.*server-main.*aha/.test(server));
}

// ---------- 手动自愈门控（4.5.0）----------
{
  check("apiHeal 走准入判据", /const gate = checkHealRequest\(/.test(server));
  check("拒绝时返回 gate.code 且记日志", /return json\(res, gate\.code/.test(server) && /拒绝手动自愈/.test(server));
  check("force 会写进日志文案", /force/.test(server) && /manual via \/api\/heal/.test(server));
}

// ---------- 4.5.1：重试前清缓冲 / connectedAt / GC 绝对路径 ----------
{
  check("两次重试前都 resetEmitter（builder 回落 + 中断重试）", (server.match(/resetEmitter\(\);   \/\/ 4\.5\.1/g) || []).length === 2);
  check("aha 维护 connectedAt", /this\.connectedAt = Date\.now\(\)/.test(fs.readFileSync("lib/aha.cjs", "utf8")));
  const gcSrc = fs.readFileSync("lib/runtime-gc.cjs", "utf8");
  check("GC 删除路径用绝对路径（f.path）", /String\(f\.path \|\| f\.name\)/.test(gcSrc));
  check("GC 未拿到进程清单时不动活 pid", /inventoryOk/.test(gcSrc) && /inventoryOk/.test(server));
}

// ---------- 4.5.2：冷启动护栏 / 在飞可见 / 首字可见 / x_health ----------
{
  check("服务端接了冷启动护栏", /shouldRetryWarmup\(\{ uptimeMs: bootUptimeMs/.test(server));
  check("护栏计入统计", /bootWarmupRetries/.test(server));
  check("在飞明细三个字段都暴露", /oldestInflightMs: oldestInflightMs\(\)/.test(server) && /inflightByModel: inflightModelSnapshot\(\)/.test(server));
  check("首字记进 journal 且面板有列", /firstByteMs: firstByteMs \|\| null/.test(server) && /首字/.test(fs.readFileSync("public/index.html", "utf8")));
  check("/v1/models 附 x_health", /x_health: \{ window/.test(server));
  check("模型健康在 /api/status 也有", /model_health: summarizeModelHealth/.test(server));
}

// ---------- 4.5.3：导出面 / 5xx 错误码 / 端到端可换模型 ----------
{
  // 判据要「向前看 6 行」：400/500 的对象可能跨多行（例如 apiSettings 的 unknown_settings）
  const statusLines = server.split(/\r?\n/);
  const missingCode = [];
  statusLines.forEach((l, i) => {
    if (!/json\(res,\s*[45]\d\d,/.test(l)) return;
    const win = statusLines.slice(i, i + 6).join("\n");
    if (!/code:/.test(win)) missingCode.push(i + 1);
  });
  check("4xx/5xx 全都带 error.code（含跨行写法）", missingCode.length === 0, missingCode.slice(0, 5));
  check("最外层兜底统一成 error 对象", /type: 'internal_error', code: 'internal_error'/.test(server));
  check("导出面门禁存在且有例外清单", fs.existsSync("test-unused-exports.cjs") && fs.existsSync("tools/public-api-allow.json"));
  // 4.5.3 加固：checkGuardian 被 setInterval 以 void 方式调用，自己没 catch 的话抛错只会进 unhandledRejection，
  // 看护器自检就静默失效了（而它正是用来发现「没人看着运行时」的）。
  check("周期自检函数自带 try/catch", /async function checkGuardian\(reasonTag\) \{\n  try \{/.test(server));
  check("端到端支持 E2E_MODEL", /process\.env\.E2E_MODEL/.test(fs.readFileSync("tools/verify-e2e.cjs", "utf8")));
}

console.log('\n合计 ' + (pass + fail) + ' 项：' + pass + ' 通过，' + fail + ' 失败');
process.exit(fail ? 1 : 0);
