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
 * 能否安全重试一次「上游数据库忙」。
 * 判据刻意保守：只要已经向客户端发过任何 delta（正文或思考），就不重试——
 * 否则客户端会收到重复内容。SSE 头与 role 帧重复无害，不在判据内。
 *
 * @param {object} o
 * @param {boolean} o.retried      本轮是否已经重试过（只允许一次）
 * @param {boolean} o.fastEnough   首轮耗时是否在重试上限内（长尾不救，避免把 2 分钟变 4 分钟）
 * @param {boolean} o.clientGone   客户端是否已断开
 * @param {boolean} o.anyDeltaSent 是否已发过正文或思考帧
 * @returns {boolean}
 */
function canRetryDbBusy(o = {}) {
  if (o.retried) return false;
  if (!o.fastEnough) return false;
  if (o.clientGone) return false;
  if (o.anyDeltaSent) return false;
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

module.exports = { canRetryDbBusy, isFailedNoContent, COMPLETED_STATUS };
