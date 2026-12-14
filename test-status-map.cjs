// 状态判定（lib/status-map.cjs）：把生产真实出现过的 status 全部钉住
// 由来（2026-12-01 覆盖审计）：这些判定原先内联在 server.cjs，零测试；而生产 journal 1132 条里
// upstream_empty 44 / idle_timeout 37 / empty_content 18 / upstream_error 12 / client_gone 10 / truncated_call 5
// 都是这些函数产出的。抽成纯函数后在此逐条覆盖，并做三方一致性校验（status-map ↔ stream-meta ↔ 面板标签）。
// 4.5.7：把 cwd 固定到本测试所在目录 —— 这些测试用相对路径读 server.cjs / README.md 等仓库文件，
// 以前只在「从仓库根启动」时才对；现在从任何目录启动结果都一样。
process.chdir(__dirname);
const assert = require('assert');
const fs = require('fs');
const {
  diagnoseEmpty, statusOfRunAbort, TIMEOUT_MESSAGES, isTimeoutStatus, timeoutMessage,
  isCompactionPrompt, isTruncatedCall, successStatus, isAgentOffline,
} = require('./lib/status-map.cjs');
const { STATUS, FAIL_LEVEL } = require('./lib/stream-meta.cjs');

let pass = 0, fail = 0;
const check = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (extra === undefined ? '' : '  → ' + JSON.stringify(extra))); }
};
const produced = new Set();

// ---------- ① 空结果归因 ----------
{
  const err = diagnoseEmpty({ status: 'error' });
  produced.add(err.status);
  check('上游 status=error → upstream_error', err.status === 'upstream_error');
  check('upstream_error 带 detail', err.detail === 'status=error');
  check('upstream_error 的文案含排查顺序', /排查顺序/.test(err.message) && /IPC/.test(err.message));

  const err2 = diagnoseEmpty({ errMsg: 'create_chat_session 未返回 chat_session_id' });
  produced.add(err2.status);
  check('只有 errMsg 也判 upstream_error', err2.status === 'upstream_error');
  check('detail 用 errMsg 原文', err2.detail === 'create_chat_session 未返回 chat_session_id');
  check('文案里带出上游错误摘要', err2.message.includes('create_chat_session 未返回 chat_session_id'));

  const empty = diagnoseEmpty({ status: 'stream_end' });
  produced.add(empty.status);
  check('无错误但空 → upstream_empty', empty.status === 'upstream_empty');
  check('upstream_empty 的 detail 是 empty', empty.detail === 'empty');
  check('upstream_empty 给三种常见原因', (empty.message.match(/①|②|③/g) || []).length >= 3);
  check('diagnoseEmpty 不传参也不崩', diagnoseEmpty().status === 'upstream_empty');
  check('status=null 且无 errMsg 判 empty', diagnoseEmpty({ status: null, errMsg: null }).status === 'upstream_empty');
}

// ---------- ② 中止状态 ----------
{
  const a = statusOfRunAbort({ clientGone: true, abortedForReasoning: true });
  produced.add(a);
  check('客户端先断优先判 client_gone', a === 'client_gone');
  const b = statusOfRunAbort({ clientGone: false, abortedForReasoning: true });
  produced.add(b);
  check('思考超预算判 reasoning_aborted', b === 'reasoning_aborted');
  const c = statusOfRunAbort({});
  produced.add(c);
  check('其余判 error', c === 'error');
  check('诊断字段缺失也不崩', statusOfRunAbort() === 'error');
}

// ---------- ③ 超时 ----------
{
  check('idle_timeout 属于超时', isTimeoutStatus('idle_timeout') === true);
  check('timeout 属于超时', isTimeoutStatus('timeout') === true);
  check('ok 不属于超时', isTimeoutStatus('ok') === false);
  check('null 不属于超时', isTimeoutStatus(null) === false);
  produced.add('idle_timeout');
  produced.add('timeout');
  check('idle_timeout 文案点明阈值与可调环境变量', /TRAE2API_IDLE_TIMEOUT_MS/.test(timeoutMessage('idle_timeout')));
  check('timeout 文案点明绝对上限变量', /TRAE2API_REQUEST_TIMEOUT_MS/.test(timeoutMessage('timeout')));
  check('未知状态回落到 idle_timeout 文案', timeoutMessage('oops') === TIMEOUT_MESSAGES.idle_timeout);
  check('TIMEOUT_MESSAGES 只有两个键', Object.keys(TIMEOUT_MESSAGES).length === 2);
}

// ---------- ④ 摘要请求识别 ----------
{
  check('识别 compaction engine 指令', isCompactionPrompt('You are a compaction engine. Summarize...') === true);
  check('识别 <compacted-summary> 标记', isCompactionPrompt('前面的摘要 <compacted-summary> ...') === true);
  check('大小写不敏感', isCompactionPrompt('COMPACTION ENGINE') === true);
  check('普通提问不误判', isCompactionPrompt('帮我读一下 D:/tmp/a.txt') === false);
  check('空/null 不崩', isCompactionPrompt('') === false && isCompactionPrompt(null) === false && isCompactionPrompt(undefined) === false);
}

// ---------- ⑤ 截断守卫 ----------
{
  check('带工具 + 无调用 + 未闭合 CALL → 截断', isTruncatedCall({ useTools: true, hasCalls: 0, unterminatedCall: true }) === true);
  check('带工具 + 无调用 + 未闭合围栏 → 截断', isTruncatedCall({ useTools: true, hasCalls: 0, unterminatedFence: true }) === true);
  check('没带工具不算截断', isTruncatedCall({ useTools: false, unterminatedCall: true }) === false);
  check('已经有调用不算截断', isTruncatedCall({ useTools: true, hasCalls: 2, unterminatedCall: true }) === false);
  check('摘要请求放行', isTruncatedCall({ useTools: true, isCompactionReq: true, unterminatedCall: true }) === false);
  check('没有未闭合痕迹不算截断', isTruncatedCall({ useTools: true, hasCalls: 0 }) === false);
  check('空参数不崩', isTruncatedCall() === false);
  produced.add('truncated_call');
}

// ---------- ⑥ 成功路径状态 ----------
{
  const s1 = successStatus({ hasCalls: true });
  produced.add(s1);
  check('有调用 → tool_calls', s1 === 'tool_calls');

  const s2 = successStatus({ hasCalls: false, undeclared: ['fake_tool'] });
  produced.add(s2);
  check('有未声明工具 → undeclared_tool', s2 === 'undeclared_tool');

  const s3 = successStatus({ hasCalls: false, violations: [{ name: 'read_file' }] });
  produced.add(s3);
  check('有位置违规 → call_position_violation', s3 === 'call_position_violation');

  const s4 = successStatus({ hasCalls: false, onlyThinking: true });
  produced.add(s4);
  check('只出思考（流式）→ empty_content', s4 === 'empty_content');

  const s5 = successStatus({ hasCalls: false, capHit: true });
  produced.add(s5);
  check('打满上限（流式）→ truncated_output', s5 === 'truncated_output');

  const s6 = successStatus({ hasCalls: false });
  produced.add(s6);
  check('都不命中 → ok', s6 === 'ok');

  check('优先级：调用 > 未声明', successStatus({ hasCalls: true, undeclared: ['x'] }) === 'tool_calls');
  check('优先级：未声明 > 违规', successStatus({ hasCalls: false, undeclared: ['x'], violations: [{ name: 'y' }] }) === 'undeclared_tool');
  check('优先级：违规 > 只出思考', successStatus({ hasCalls: false, violations: [{ name: 'y' }], onlyThinking: true }) === 'call_position_violation');
  check('优先级：只出思考 > 打满上限', successStatus({ hasCalls: false, onlyThinking: true, capHit: true }) === 'empty_content');
  check('空数组不算命中（undeclared/violations）', successStatus({ hasCalls: false, undeclared: [], violations: [] }) === 'ok');
  check('非流式忽略 onlyThinking', successStatus({ hasCalls: false, onlyThinking: true, stream: false }) === 'ok');
  check('非流式忽略 capHit', successStatus({ hasCalls: false, capHit: true, stream: false }) === 'ok');
  check('非流式仍判未声明与违规',
    successStatus({ hasCalls: false, undeclared: ['x'], stream: false }) === 'undeclared_tool'
    && successStatus({ hasCalls: false, violations: [{ name: 'y' }], stream: false }) === 'call_position_violation');
  check('空参数不崩', successStatus() === 'ok');
}

// ---------- ⑦ agent 未运行 ----------
{
  produced.add('agent_offline');
  check('AGENT_OFFLINE 识别', isAgentOffline({ code: 'AGENT_OFFLINE' }) === true);
  check('其他 code 不识别', isAgentOffline({ code: 'ECONNRESET' }) === false);
  check('普通错误不识别', isAgentOffline(new Error('boom')) === false);
  check('null/undefined 不崩', isAgentOffline(null) === false && isAgentOffline(undefined) === false);
}

// ---------- ⑧ 三方一致性：status-map ↔ stream-meta ↔ 面板 ----------
{
  const vals = [...produced];
  const notInStatus = vals.filter((v) => !Object.values(STATUS).includes(v));
  check('status-map 产出的状态都在 STATUS 词表里', notInStatus.length === 0, notInStatus);

  const noLevel = vals.filter((v) => !Object.prototype.hasOwnProperty.call(FAIL_LEVEL, v));
  check('status-map 产出的状态都有失败等级', noLevel.length === 0, noLevel);

  const html = fs.readFileSync('public/index.html', 'utf8');
  const labelBlock = html.slice(html.indexOf('const STATUS_LABEL'), html.indexOf('const stKey'));
  // 面板标签用的是无引号键（ok: ['ok','ok']），所以按「键名 + 冒号」判定
  const missing = vals.filter((v) => !new RegExp('(^|\\s)' + v + ':').test(labelBlock));
  check('status-map 产出的状态都有面板标签', missing.length === 0, missing);

  check('覆盖了生产出现过的 status（≥11 种）', vals.length >= 11, vals.length);
  const prodSeen = ['ok', 'tool_calls', 'upstream_empty', 'upstream_error', 'idle_timeout', 'empty_content', 'truncated_call', 'truncated_output', 'undeclared_tool', 'call_position_violation', 'client_gone', 'reasoning_aborted'];
  const missed = prodSeen.filter((v) => !vals.includes(v));
  check('生产 journal 里出现过的 status 全部有测试覆盖', missed.length === 0, missed);
}

// ---------- 上游中途断开（4.1.0）----------
{
  const { isUpstreamInterrupted, upstreamInterruptedMessage, isTimeoutStatus } = require("./lib/status-map.cjs");
  check("isUpstreamInterrupted 认 upstream_interrupted", isUpstreamInterrupted("upstream_interrupted") === true);
  check("isUpstreamInterrupted 不认 ok/error", isUpstreamInterrupted("ok") === false && isUpstreamInterrupted("error") === false);
  check("upstream_interrupted 不算超时状态", isTimeoutStatus("upstream_interrupted") === false);
  check("中断文案提到「不完整」与「重试」", /不完整/.test(upstreamInterruptedMessage()) && /重试/.test(upstreamInterruptedMessage()));
}

// ---------- 空回答归因到「通道」而不是「模型」（4.2.1）----------
{
  const { diagnoseEmpty } = require("./lib/status-map.cjs");
  check("没有错误时仍是 upstream_empty", diagnoseEmpty({ status: "stream_end" }).status === "upstream_empty");
  const t = diagnoseEmpty({ status: "stream_end", transportError: "RPC 超时 lite/create_chat_session" });
  check("有连接层错误 → upstream_interrupted", t.status === "upstream_interrupted", t.status);
  check("详情带上原始错误", /create_chat_session/.test(t.detail), t.detail);
  check("文案明确「不是模型空回答」并给出排查顺序", /不是模型空回答/.test(t.message) && /重启运行时/.test(t.message));
  check("显式上游错误仍优先归因 upstream_error", diagnoseEmpty({ status: "error", errMsg: "模型 400" }).status === "upstream_error");
  check("errMsg 优先于 transportError（有明确上游错误时）", diagnoseEmpty({ status: "error", errMsg: "模型 400", transportError: "x" }).status === "upstream_error");
}


// ===== 数据库忙（4.5.21）：2026-12-05 03:55 的真实故障 =====
// 原文 statusDetail: Database error: Execution Error: error returned from database: (code: 5) database is locked
const REAL_DB = 'Database error: Execution Error: error returned from database: (code: 5) database is locked';
const dbDiag = diagnoseEmpty({ status: 'error', errMsg: REAL_DB });
check('库忙仍归因 upstream_error（不新增状态码，面板不用改）', dbDiag.status === 'upstream_error', dbDiag.status);
check('库忙的 detail 保留上游原文（便于事后取证）', /database is locked/i.test(String(dbDiag.detail)), dbDiag.detail);
check('库忙的提示说明是上游库的问题，不是请求的问题', /数据库正忙/.test(dbDiag.message) && /不是你的请求内容有问题/.test(dbDiag.message), dbDiag.message.slice(0, 120));
check('库忙的提示给出可操作项：重启运行时', /重启运行时/.test(dbDiag.message), dbDiag.message.slice(-60));
check('库忙不再给「IPC 是否已连接」这种误导建议', !/IPC/.test(dbDiag.message), dbDiag.message.slice(0, 80));
// 反例：别的上游错误仍走原建议（别把所有人都改成库忙）
const otherDiag = diagnoseEmpty({ status: 'error', errMsg: '模型 400 bad request' });
check('其它上游错误仍给 IPC/RPC 排查建议（没有被库忙逻辑吞掉）', /IPC/.test(otherDiag.message), otherDiag.message.slice(0, 80));
check('其它上游错误不提「数据库正忙」', !/数据库正忙/.test(otherDiag.message), otherDiag.message.slice(0, 60));

console.log('\n合计 ' + (pass + fail) + ' 项：' + pass + ' 通过，' + fail + ' 失败');
process.exit(fail ? 1 : 0);
