// 状态判定（纯函数，无 IO、无全局状态）
//   —— 从 server.cjs 抽出来，只为可单测；server 侧调用点保持同样的输入/输出，行为不变。
//   覆盖的 status（与 lib/stream-meta.cjs 的 STATUS 对齐）：
//     upstream_error / upstream_empty / idle_timeout / timeout / truncated_call /
//     tool_calls / undeclared_tool / call_position_violation / empty_content /
//     truncated_output / ok / client_gone / reasoning_aborted / agent_offline

const { classifyUpstreamError } = require('./upstream-error.cjs');   // 4.5.21：上游错误可归因分类

// ---------- ① 空结果归因：只报证据，不猜 ----------
//   status: 上游返回的状态（'error' / 'completed' / 'stream_end' / null…）
//   errMsg: 上游 error 的摘要（有则几乎可以确定是连接/会话层失败）
function diagnoseEmpty({ status, errMsg, transportError } = {}) {
  const base = '上游没有返回任何内容（既无正文也无 usage）';
  const tips = [];

  // 上游明确报错 → 不是空回答，是失败（显式 errMsg 优先级最高：那是上游自己说的原因）
  if (status === 'error' || errMsg) {
    // 4.5.21：数据库忙（SQLITE_BUSY）跟"IPC 没连上"是两回事，建议必须分开给
    const cls = classifyUpstreamError(errMsg);
    if (cls.kind === 'db-locked') {
      return {
        status: 'upstream_error',
        detail: String(errMsg || '').slice(0, 160),
        message: base + '，且上游返回了错误：它的本地数据库正忙（database is locked）。' + cls.advice,
      };
    }
    tips.push(errMsg ? ('上游错误: ' + errMsg) : '上游返回 status=error');
    tips.push('多半是运行时/套接字问题：看日志里同时间的 [aha] 行，确认面板「IPC 连接」是否已连接');
    return {
      status: 'upstream_error',
      detail: errMsg || 'status=error',
      message: base + '，且上游返回了错误：' + (errMsg || 'status=error') +
        '。排查顺序：① 面板 IPC 是否「已连接」；② 日志里 [aha] RPC 失败/重连记录；' +
        '③ 运行时是否刚被重启（登录后会重启一次，约 15–20 秒）。',
    };
  }

  // 4.2.1：本次请求期间发生过连接层错误（RPC 超时 / socket 失效）→ 这不是「模型空回答」，是通道断了。
  // 2026-11-21 16:11 的「qwen 45 秒空回答」就是 create_chat_session 超时被记成 upstream_empty，把排查引到模型上。
  // 放在 errMsg 之后：上游自己给出的错误优先；只有「上游什么都没说、但通道报过错」才归到通道。
  if (transportError) {
    const m = String(transportError).slice(0, 160);
    return {
      status: 'upstream_interrupted',
      detail: m,
      message: base + '：上游通道在本次请求期间出过故障（' + m + '）。这不是模型空回答。'
        + '排查顺序：① 面板「IPC 连接」是否已连接；② 运行时是否刚重启/已崩溃（看日志同时间的 [aha] 行）；③ 若是 create_chat_session 超时，多半是 ai-agent 半死，重启运行时即可。',
    };
  }

  // 没有错误、就是空：给出更可能的三种原因（网关不做 token 估算，见 README 4.0.55）
  tips.push('常见原因：① 运行时刚重启/通道未就绪（重试一次多半就好）');
  tips.push('② 该模型不在当前账号/租户的白名单里（换一个模型试试）');
  tips.push('③ 上游瞬时故障或输入过长（同 prompt 重试；确需处理长输入就先压缩上下文）');
  return {
    status: 'upstream_empty',
    detail: 'empty',
    message: base + '。' + tips.join('；') + '。',
  };
}

// ---------- ② 一轮生成被中止后的状态 ----------
// 上游 promise 走 catch 时用：客户端先断 → client_gone；思考超预算被掐断 → reasoning_aborted；其余 error
function statusOfRunAbort({ clientGone, abortedForReasoning } = {}) {
  if (clientGone) return 'client_gone';
  if (abortedForReasoning) return 'reasoning_aborted';
  return 'error';
}

// ---------- ②b 上游中途断开（已输出一部分，不能重试）----------
const UPSTREAM_INTERRUPTED_MESSAGE = '上游在你已经收到部分输出之后断开了（运行时崩溃/套接字断开，不是模型回答完）；'
  + '前面的内容可能不完整，建议重试这一条请求。';

function isUpstreamInterrupted(status) {
  return status === 'upstream_interrupted';
}

function upstreamInterruptedMessage() {
  return UPSTREAM_INTERRUPTED_MESSAGE;
}

// ---------- ③ 看门狗超时 ----------
const TIMEOUT_MESSAGES = {
  idle_timeout: '上游连续无输出已超过看门狗阈值，连接已断开（TRAE2API_IDLE_TIMEOUT_MS 可调，默认 600000ms=10分钟）',
  timeout: '上游达到绝对时长上限被强制结束（TRAE2API_REQUEST_TIMEOUT_MS）',
};

function isTimeoutStatus(status) {
  return status === 'idle_timeout' || status === 'timeout';
}

function timeoutMessage(status) {
  return TIMEOUT_MESSAGES[status] || TIMEOUT_MESSAGES.idle_timeout;
}

// ---------- ④ 摘要请求识别（DSH 上下文压缩）----------
// 这类请求带 tools，模型可能把摘要写成 CALL 或被截断守卫误判 → 单独放行
function isCompactionPrompt(prompt) {
  return /compaction engine|<compacted-summary>/i.test(String(prompt || ''));
}

// ---------- ⑤ 截断守卫 ----------
// 模型在 CALL 参数 JSON 里被切断：既解析不出调用、正文又是半截 JSON，不能当普通文本返回
function isTruncatedCall({ useTools, hasCalls, isCompactionReq, unterminatedCall, unterminatedFence } = {}) {
  if (!useTools || hasCalls) return false;
  if (isCompactionReq) return false;
  return !!(unterminatedCall || unterminatedFence);
}

// ---------- ⑥ 成功路径的状态 ----------
// 与 server.cjs 原三元链完全一致：
//   hasCalls → tool_calls
//   未声明工具 → undeclared_tool
//   CALL 位置违规 → call_position_violation
//   只出思考没正文（仅流式判定）→ empty_content
//   打满输出上限（仅流式判定）→ truncated_output
//   其余 → ok
//   stream=false 时不做 empty_content / truncated_output 判定（与原非流式路径一致）
function successStatus({ hasCalls, undeclared, violations, onlyThinking, capHit, stream = true } = {}) {
  if (hasCalls) return 'tool_calls';
  if (Array.isArray(undeclared) && undeclared.length) return 'undeclared_tool';
  if (Array.isArray(violations) && violations.length) return 'call_position_violation';
  if (!stream) return 'ok';
  if (onlyThinking) return 'empty_content';
  if (capHit) return 'truncated_output';
  return 'ok';
}

// ---------- ⑦ 上游 agent 未运行 ----------
function isAgentOffline(err) {
  return !!(err && err.code === 'AGENT_OFFLINE');
}

module.exports = {
  isUpstreamInterrupted, upstreamInterruptedMessage,
  diagnoseEmpty,
  statusOfRunAbort,
  TIMEOUT_MESSAGES,
  isTimeoutStatus,
  timeoutMessage,
  isCompactionPrompt,
  isTruncatedCall,
  successStatus,
  isAgentOffline,
};
