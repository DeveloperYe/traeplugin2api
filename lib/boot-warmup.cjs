// 重启后冷启动护栏（纯函数）—— 4.5.2
//
// 由来：2026-12-03 部署后第一次 e2e 在 171ms 内失败（`create_chat_session 未返回 chat_session_id`），
// 隔 30 秒重跑同一请求即成功。把 90 个启动点与 journal 对齐后发现：重启后 90 秒内的 14 个请求里有 3 个这样速败。
// 原因是运行时要热身（aiserver 刚起来、ai-agent 还没注册完），网关却把这次失败当最终结果返回给客户端。
// 处理：仅在「启动后不久」且「失败原因属于运行时未就绪」时，允许重试一次；其它失败照旧不重试（避免掩盖真故障）。

const DEFAULT_GRACE_MS = 90 * 1000;

// 这些失败形态说明「运行时还没准备好」，跟模型/内容无关
const WARMUP_DETAIL_RE = /create_chat_session|send_message|chat_session_id|没有存活的\s*ai-agent|agent\s*offline|not registered/i;

/**
 * @param {object} o
 * @param {number} o.uptimeMs   进程已运行时长（= now - bootedAt）
 * @param {number} [o.graceMs]  冷启动窗口（默认 90s）
 * @param {string} [o.status]   本轮结果的 status
 * @param {string} [o.errMsg]   本轮结果的错误摘要
 * @returns {boolean} true = 应重试一次
 */
function shouldRetryWarmup(o = {}) {
  const graceMs = Math.max(0, Number(o.graceMs ?? DEFAULT_GRACE_MS) || DEFAULT_GRACE_MS);
  const up = Number(o.uptimeMs);
  if (!Number.isFinite(up) || up < 0) return false;
  if (up > graceMs) return false;                       // 不在冷启动窗口内，一律不重试
  if (!WARMUP_DETAIL_RE.test(String(o.errMsg || ''))) return false;
  const st = String(o.status || '');
  // 只接受「上游/运行时侧」的状态；超时类不算（超时重试会翻倍用户的等待时间）
  return st === '' || st === 'upstream_error' || st === 'upstream_interrupted' || st === 'agent_offline';
}

module.exports = { shouldRetryWarmup, DEFAULT_GRACE_MS };
