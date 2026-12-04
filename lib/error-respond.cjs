// 请求处理异常时的兜底应答：保证客户端一定能拿到「结束信号」，不会无限挂住
// 背景（2026-11-30）：handleChat 只有 try/finally 没有 catch，异常走 process 级
// unhandledRejection 只记日志 ⇒ HTTP 连接一直挂着，客户端只能等自己的超时。

const SSE_CT = 'text/event-stream';

/** res 是否已经开始发响应体（流式已经开跑） */
function started(res) {
  return !!(res && res.headersSent);
}

/** res 是否已经结束/不可写 */
function finished(res) {
  if (!res) return true;
  if (res.writableEnded) return true;
  if (res.destroyed) return true;
  return false;
}

/**
 * 把一个内部异常变成一个明确的响应收尾。
 * @returns {'skip'|'json'|'stream'} 实际做了哪种收尾
 */
function respondInternalError(res, err, opts) {
  const o = opts || {};
  const message = String((err && err.message) || err || 'internal error');
  if (finished(res)) return 'skip';

  const isSse = started(res) && String(res.getHeader ? res.getHeader('Content-Type') || '' : '').includes(SSE_CT);
  if (started(res) && isSse) {
    // 流已经开始：补一个 OpenAI 风格的错误事件 + [DONE]，客户端据此能立刻结束
    const payload = { error: { message: '网关内部错误：' + message + '（本次请求已中止，可重试）', type: 'internal_error' } };
    try { res.write('data: ' + JSON.stringify(payload) + '\n\n'); } catch {}
    try { res.write('data: [DONE]\n\n'); } catch {}
    try { res.end(); } catch {}
    return 'stream';
  }

  if (started(res)) {
    // 已经发过头但不是 SSE（极少见）：只能直接断开
    try { res.end(); } catch {}
    return 'stream';
  }

  // 还没发头：给正常的 500 JSON
  try {
    if (o.headers && typeof o.headers === 'object') {
      for (const [k, v] of Object.entries(o.headers)) {
        try { res.setHeader(k, v); } catch {}
      }
    }
    res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify({ error: { message: '网关内部错误：' + message, type: 'internal_error' } }));
  } catch {
    return 'skip';
  }
  return 'json';
}

module.exports = { respondInternalError, started, finished };
