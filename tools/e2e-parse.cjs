// SSE / OpenAI 响应解析（纯函数）—— 4.5.5
//
// 由来：`tools/verify-e2e.cjs` 里原来把「拆 SSE 帧 / 累正文 / 认工具调用 / 判成功」全写在一个函数里，
// 于是这类解析逻辑没有任何单测（tools/ 下 6 个脚本都没测试）。抽成纯函数后：
//   · 端到端脚本只负责发请求，判据可单测；
//   · 工具调用形态（delta.tool_calls 分片累积）也能覆盖。

const DONE = '[DONE]';

/**
 * 解析流式 SSE 文本。
 * @param {string} text  完整的响应体（含 \n\n 分隔的帧）
 * @param {object} [o]
 * @param {number} [o.minChars] 正文最少字数（判 ok 用，默认 1）
 * @returns {{content:string, frames:number, badFrames:number, done:boolean, finish:string|null,
 *            toolCalls:Array<{name:string, args:string}>}}
 */
function parseSse(text, o = {}) {
  const src = String(text || '');
  let buf = src;
  let content = '';
  let frames = 0;
  let badFrames = 0;
  let done = false;
  let finish = null;
  const calls = new Map();   // index → { name, args }

  let idx;
  while ((idx = buf.indexOf('\n\n')) >= 0) {
    const frame = buf.slice(0, idx);
    buf = buf.slice(idx + 2);
    if (!frame.trim()) continue;
    if (frame.startsWith(':')) continue;              // 心跳注释帧，合法
    let sawData = false;
    for (const line of frame.split('\n')) {
      if (!line.startsWith('data: ')) continue;
      sawData = true;
      const data = line.slice(6).trim();
      if (data === DONE) { done = true; continue; }
      try {
        const j = JSON.parse(data);
        frames++;
        const ch = j && j.choices && j.choices[0];
        if (!ch) continue;
        if (ch.delta) {
          if (ch.delta.content) content += ch.delta.content;
          if (Array.isArray(ch.delta.tool_calls)) {
            for (const tc of ch.delta.tool_calls) {
              const i = Number.isFinite(tc.index) ? tc.index : (calls.size ? Math.max(...calls.keys()) : 0);
              const cur = calls.get(i) || { name: '', args: '' };
              const fn = tc.function || {};
              if (fn.name) cur.name += String(fn.name);
              if (fn.arguments) cur.args += String(fn.arguments);
              calls.set(i, cur);
            }
          }
        }
        if (ch.finish_reason) finish = ch.finish_reason;
      } catch { badFrames++; }
    }
    if (!sawData && frame.trim()) badFrames++;         // data 之外有内容但不是注释帧 → 坏帧
  }

  const toolCalls = [...calls.entries()].sort((a, b) => a[0] - b[0]).map(([, v]) => ({ name: v.name, args: v.args }));
  return { content, frames, badFrames, done, finish, toolCalls };
}

/**
 * 判断流式结果是否通过。
 * @param {ReturnType<typeof parseSse>} r
 * @param {object} [o]
 * @param {number} [o.minChars=1]
 * @param {boolean} [o.expectTools=false] 是否要求工具调用
 */
function judgeStream(r, o = {}) {
  const minChars = Math.max(0, Number(o.minChars ?? 1) || 0);
  const baseOk = r.badFrames === 0 && r.done === true;
  if (o.expectTools) {
    const called = Array.isArray(r.toolCalls) && r.toolCalls.length > 0;
    const named = called && r.toolCalls.every((c) => c.name && c.name.length > 0);
    const argsOk = called && r.toolCalls.every((c) => {
      try { JSON.parse(c.args || '{}'); return true; } catch { return false; }
    });
    return {
      ok: baseOk && called && named && argsOk && r.finish === 'tool_calls',
      reason: !baseOk ? 'bad_frame_or_missing_done'
        : !called ? 'no_tool_calls'
          : !named ? 'tool_name_missing'
            : !argsOk ? 'tool_args_not_json'
              : r.finish !== 'tool_calls' ? 'finish_reason=' + r.finish : 'ok',
    };
  }
  const ok = baseOk && r.content.length >= minChars && r.finish === 'stop';
  return {
    ok,
    reason: !baseOk ? 'bad_frame_or_missing_done'
      : r.content.length < minChars ? 'content_too_short'
        : r.finish !== 'stop' ? 'finish_reason=' + r.finish : 'ok',
  };
}

/**
 * 判断非流式响应体是否通过。
 * @param {object} j   解析后的 JSON（可能是错误对象）
 * @param {object} [o]
 * @param {number} [o.minChars=1]
 * @param {string} [o.finish='stop']
 */
function judgeJson(j, o = {}) {
  const minChars = Math.max(0, Number(o.minChars ?? 1) || 0);
  const err = j && j.error;
  const ch = j && j.choices && j.choices[0];
  const content = (ch && ch.message && ch.message.content) || '';
  const finish = (ch && ch.finish_reason) || null;
  const code = err && (err.code || err.type) ? String(err.code || err.type) : null;
  return {
    ok: !err && String(content).length >= minChars && finish === (o.finish || 'stop'),
    content: String(content),
    finish,
    code,
    reason: err ? 'error:' + (code || 'unknown')
      : String(content).length < minChars ? 'content_too_short'
        : finish !== (o.finish || 'stop') ? 'finish_reason=' + finish : 'ok',
  };
}

/**
 * 判断「工具调用形态」的非流式响应是否通过。
 * 允许两种 finish_reason：`tool_calls`（原生）与 `stop`（部分兼容层把 tool_calls 当正文/额外字段返回）——
 * 只要真给了 tool_calls 且名字非空、参数是合法 JSON，就算通。
 * @param {object} j
 * @param {object} [o]
 * @param {string} [o.expectName] 期望的工具名（给了就必须匹配）
 * @param {string[]} [o.allowedFinish] 允许的 finish_reason 列表
 */
function judgeToolCall(j, o = {}) {
  const allowed = Array.isArray(o.allowedFinish) && o.allowedFinish.length ? o.allowedFinish : ['tool_calls', 'stop'];
  const ch = j && j.choices && j.choices[0];
  const calls = (ch && ch.message && Array.isArray(ch.message.tool_calls)) ? ch.message.tool_calls : [];
  const finish = (ch && ch.finish_reason) || null;
  const fnOf = (c) => (c && c.function) || {};
  if (!calls.length) {
    return { ok: false, reason: (j && j.error) ? 'error:' + ((j.error.code || j.error.type) || 'unknown') : 'no_tool_calls', calls: [] };
  }
  const named = calls.every((c) => String(fnOf(c).name || '').length > 0);
  const argsOk = calls.every((c) => {
    try { JSON.parse(String(fnOf(c).arguments || '{}')); return true; } catch { return false; }
  });
  const nameOk = !o.expectName || calls.some((c) => String(fnOf(c).name) === String(o.expectName));
  const finishOk = allowed.includes(finish);
  return {
    ok: named && argsOk && nameOk && finishOk,
    calls: calls.map((c) => ({ name: String(fnOf(c).name || ''), args: String(fnOf(c).arguments || '') })),
    finish,
    reason: !named ? 'tool_name_missing'
      : !argsOk ? 'tool_args_not_json'
        : !nameOk ? 'unexpected_tool_name'
          : !finishOk ? 'finish_reason=' + finish
            : 'ok',
  };
}

module.exports = { parseSse, judgeStream, judgeJson, judgeToolCall };
