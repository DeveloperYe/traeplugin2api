// 流式输出时的「疑似 CALL 扣留 + 尾部剥离」
//
// 背景（2026-11-29 生产实测）：模型把 CALL 写在句子里时，流式只按行首判定，
// 于是 "…，CALL write_file {...}" 这段会被当成正文先流出去，之后解析又判为位置违规。
// 结果是客户端同时看到裸 CALL 文本和（回灌后的）tool_calls。
//
// 这里的策略：
//   1. 缓冲区里只要出现 CALL（任意位置）就先扣住，不要往外流；
//   2. 能判定「这是真调用」（CALL 后紧跟名字 + JSON 起点）→ 一直扣到流结束（由解析层处理）；
//   3. 判定「只是正文里提到 CALL」（到行尾都没有 JSON）→ 放行，恢复正常流式；
//   4. 兜底：扣留超过 maxHold 字符就放行，避免长段落卡住流。
// 5. 流结束 flush 时，把完整的 CALL 片段从尾部剔除，绝不把裸 CALL 发给客户端。

const HOLD_TAIL = 12;          // 常规尾部保留（防 CALL 被切断）
const SUSPECT_MAX = 400;       // 疑似调用最多扣留多少字符

/** 判断 holdBuf 里从 at 起的 CALL 是不是「真调用」：CALL 后面跟着标识符，再往后（4 字符内）出现 { 或 [ */
function looksLikeCall(holdBuf, at) {
  const after = holdBuf.slice(at);
  const m = /^CALL[ \t]*[:：]?[ \t]*[\[\(]?[ \t]*([A-Za-z_][\w.\-]*)[ \t]*[\]\)]?/.exec(after);
  if (!m) return { isCall: false };
  const rest = after.slice(m[0].length);
  const braceIdx = rest.search(/[{[]/);
  if (braceIdx >= 0 && braceIdx <= 4) return { isCall: true };
  // 还没到 JSON：只有在「本行尚未结束」时才算待定
  return { isCall: false, pending: !/\n/.test(rest) };
}

/**
 * 决定这次要把 holdBuf 的哪一段发出去。
 * @returns {{emit: string, hold: string}} emit 可安全发出；hold 需要继续扣留
 */
function planFlush(holdBuf, opts) {
  const o = opts || {};
  const tail = Number.isFinite(Number(o.tail)) ? Number(o.tail) : HOLD_TAIL;
  const maxHold = Number.isFinite(Number(o.maxHold)) ? Number(o.maxHold) : SUSPECT_MAX;

  if (!holdBuf) return { emit: '', hold: '' };

  // 0) 行尾出现「还没写完的围栏」（```ca 这种）：先扣住，等能判定是 ```call 还是普通正文
  const partialFence = /(^|\n)[ \t]*`{1,3}[ \t]*[A-Za-z0-9_+-]{0,12}$/.exec(holdBuf);
  if (partialFence) {
    const at = partialFence.index + (partialFence[1] === '\n' ? 1 : 0);
    if (at < holdBuf.length) return { emit: holdBuf.slice(0, at), hold: holdBuf.slice(at) };
  }

  const at = holdBuf.search(/\bCALL\b/i);
  if (at < 0) {
    if (holdBuf.length <= tail) return { emit: '', hold: holdBuf };
    return { emit: holdBuf.slice(0, holdBuf.length - tail), hold: holdBuf.slice(-tail) };
  }

  // 出现 CALL：先看是不是真调用
  const probe = looksLikeCall(holdBuf, at);
  if (probe.isCall) {
    // 真调用：CALL 之前的部分照常发，CALL 之后一直扣着（解析层会用全文）
    return { emit: holdBuf.slice(0, at), hold: holdBuf.slice(at) };
  }
  if (probe.pending) {
    // 还没法判定：扣住 CALL 之后的部分；但扣太多就放行，避免卡流
    if (holdBuf.length - at > maxHold) {
      return { emit: holdBuf.slice(0, holdBuf.length - tail), hold: holdBuf.slice(-tail) };
    }
    return { emit: holdBuf.slice(0, at), hold: holdBuf.slice(at) };
  }
  // 明确不是调用（到行尾都没有 JSON）→ 正常按尾部保留放行
  if (holdBuf.length <= tail) return { emit: '', hold: holdBuf };
  return { emit: holdBuf.slice(0, holdBuf.length - tail), hold: holdBuf.slice(-tail) };
}

/** 流结束时：把尾部里完整的 CALL 片段剔掉（宁可少发，也不发裸 CALL） */
function stripCallsFromTail(text, findCandidates) {
  const s = String(text || '');
  if (!s || !/\bCALL\b/i.test(s)) return s;
  try {
    const { cands, violations } = findCandidates(s, { position: 'anywhere' });
    const spans = cands.map((c) => [c.index, c.end]).concat(violations.map((v) => [v.index, v.end]));
    if (!spans.length) return s;
    let out = s;
    for (const [a, b] of spans.sort((x, y) => y[0] - x[0])) out = out.slice(0, a) + out.slice(b);
    return out.trim();
  } catch {
    return s;
  }
}

module.exports = {
  planFlush,
  looksLikeCall,
  stripCallsFromTail,
};
