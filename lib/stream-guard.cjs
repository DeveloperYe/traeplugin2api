// lib/stream-guard.cjs —— 流式请求的两个「保守判据」（纯函数，便于单测与变异）
//
// 由来（4.5.24，2026-12-14 真实故障）：
//   ① db-busy 自动重试长期失效：4.5.21 用 `!res.headersSent` 判断"还没给客户端发东西"，
//      但 stream 请求一开始就 beginSse() 发了 SSE 头 ⇒ 条件恒 false ⇒ 重试从未触发
//      （metrics 里 trae2api_db_busy_retries_total 一直是 0）。真实表现：
//      create_chat_session 12352ms 撞上 database is locked 后直接失败，用户看到对话失败。
//   ② 上游明确报错但已吐过思考时静默成功：空结果守卫只在「连思考都没有」时触发，
//      于是走了 onlyThinking 分支返回 200 + 只有思考 + finish=stop —— 客户端表现为空手停。

/**
 * 能否安全地再重试一次「上游数据库忙」。
 * 判据刻意保守：只要已经向客户端发过任何 delta（正文或思考），就不重试——
 * 否则客户端会收到重复内容。SSE 头与 role 帧重复无害，不在判据内。
 *
 * 4.5.30：从「只重试一次 + 首轮超 20s 就不救」改成「多次 + 总预算」。
 *   根因（解 ai-agent 的 alaudalog 看到，2026-12-18）：ai-agent 的 model_mgr 批量同步
 *   （22 个 function，约 30s 一轮）平时 ~150ms，偶尔涨到 21–45s；期间 SQLite 写锁被它占着，
 *   create_chat_session 等 busy_timeout(10s) 耗尽后报 (code 5) database is locked。
 *   实测两类失败：~0.9s 速败、~21.5s（10s×2）——旧策略一类都没救到。
 *
 * @param {object} o
 * @param {number} o.retries        本次请求内已重试次数
 * @param {number} o.maxRetries     最多重试次数（缺省/非法 → 不重试，保守）
 * @param {boolean} o.budgetExhausted 总预算是否已用完（由调用方按耗时+退避算）
 * @param {boolean} o.clientGone    客户端是否已断开
 * @param {boolean} o.anyDeltaSent  是否已发过正文或思考帧
 * @returns {boolean}
 */
function canRetryDbBusy(o = {}) {
  if (o.clientGone) return false;
  if (o.anyDeltaSent) return false;
  if (o.budgetExhausted) return false;
  const max = Number(o.maxRetries);
  if (!Number.isFinite(max) || max <= 0) return false;
  const used = Number(o.retries) || 0;
  if (used >= max) return false;
  return true;
}

/** status 视为"完成"的取值（这些不带 errMsg 也算正常结束） */
const COMPLETED_STATUS = /^(completed|complete|success|ok|done)$/i;

/**
 * 上游明确失败、且这一轮没有任何正文/工具调用时，必须报错而不是静默成功。
 * 注意与「模型只思考完就停」（无 errMsg、status=completed）区分：那种不受影响。
 *
 * @param {object} o
 * @param {string} o.content     本轮正文
 * @param {number} o.calls       解析出的工具调用数
 * @param {string|null} o.errMsg 上游错误摘要
 * @param {string|null} o.status 上游状态
 * @returns {boolean}
 */
function isFailedNoContent(o = {}) {
  if (String(o.content || '').trim()) return false;
  if (Number(o.calls) > 0) return false;
  if (!o.errMsg) return false;
  const st = String(o.status || '');
  if (!st) return false;
  if (COMPLETED_STATUS.test(st)) return false;
  return true;
}

/**
 * 解析「空闲超时」毫秒数：0 表示不限时（调用方不挂定时器）。
 *
 * 4.5.26 由来：原写法是 `Number(env || cfg || 600000)`，`0` 被 `||` 吃掉变成 600000，
 * 于是「配置 0 = 不限时」根本无法生效（而消费侧明确有 `if (!idleMs) return;`）。
 * 这里改成按「是否显式设置」取值：显式 0 就是不限时。
 *
 * @param {object} o
 * @param {*} o.envVal 环境变量原值（字符串/undefined）
 * @param {*} o.cfgVal 配置文件值（数字/undefined/null）
 * @param {number} [o.dflt=600000] 未设置时的默认值
 * @returns {number} >=0 的毫秒数；0 = 不限时
 */
function resolveIdleMs(o = {}) {
  const dflt = Number.isFinite(Number(o.dflt)) && Number(o.dflt) > 0 ? Number(o.dflt) : 600000;
  const hasEnv = o.envVal !== undefined && o.envVal !== null && String(o.envVal).trim() !== '';
  const hasCfg = o.cfgVal !== undefined && o.cfgVal !== null;
  let raw;
  if (hasEnv) raw = Number(String(o.envVal).trim());
  else if (hasCfg) raw = Number(o.cfgVal);
  else return dflt;
  if (!Number.isFinite(raw) || raw < 0) return dflt;
  return raw;   // 0 = 不限时
}

module.exports = { canRetryDbBusy, isFailedNoContent, COMPLETED_STATUS, resolveIdleMs };
