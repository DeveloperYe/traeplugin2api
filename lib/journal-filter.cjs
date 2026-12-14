// 请求日志（journal）的筛选与分页：纯函数，便于单测
// 支持：状态档位（全部/工具调用/失败/警告/精确状态名）、关键字、kind、模型、工具名、分页
const { levelOf, isFailure } = require('./stream-meta.cjs');

// 语义（与历史面板保持一致，别混）：
//   status=error  → 仅 err 级（error / upstream_* / *_timeout / agent_offline / internal_error …）
//   status=fail   → 非正常（err + warn，含 tool_calls 之外的警告级）
//   status=warn   → 仅 warn 级（truncated_output / undeclared_tool / call_position_violation …）
const STATUS_ALIASES = {
  '': null,
  all: null,
  error: 'err',
  fail: 'fail',
  failure: 'fail',
  abnormal: 'fail',
  warn: 'warn',
  tool: 'tool',
};

function matchStatus(row, status) {
  const alias = Object.prototype.hasOwnProperty.call(STATUS_ALIASES, status)
    ? STATUS_ALIASES[status]
    : status;
  if (alias === null || alias === undefined) return true;
  if (alias === 'err') return row.status === 'error' || levelOf(row.status) === 'err';
  if (alias === 'fail') return isFailure(row.status);
  if (alias === 'warn') return levelOf(row.status) === 'warn';
  if (alias === 'tool') return row.status === 'tool_calls';
  return row.status === alias;   // 精确状态名
}

/** 关键字命中：模型名、工具名、状态、错误文本、状态细节、档位 */
function matchText(row, q) {
  if (!q) return true;
  const needle = String(q).toLowerCase();
  const hay = [
    row.model,
    row.kind,
    row.status,
    row.statusDetail,
    row.error,
    row.blockMode,
    row.agentType,
    Array.isArray(row.callNames) ? row.callNames.join(' ') : row.callNames,
    Array.isArray(row.undeclared) ? row.undeclared.join(' ') : row.undeclared,
    Array.isArray(row.callPositionViolation) ? row.callPositionViolation.join(' ') : row.callPositionViolation,
  ].filter((x) => x !== undefined && x !== null).join(' ').toLowerCase();
  return hay.includes(needle);
}

/**
 * @param {object[]} rows 时间正序的 journal
 * @param {{status?:string,q?:string,kind?:string,model?:string,call?:string,agent?:string,offset?:number,limit?:number}} query
 * @returns {{rows:object[], matched:number, total:number, offset:number, limit:number}}
 */
function filterJournal(rows, query) {
  const qy = query || {};
  const total = rows.length;
  const limit = Math.max(1, Math.min(Number(qy.limit) || 100, 500));
  const offset = Math.max(0, Number(qy.offset) || 0);
  const status = qy.status === undefined || qy.status === null ? '' : String(qy.status);
  const q = (qy.q || '').trim();
  const kind = (qy.kind || '').trim().toLowerCase();
  const model = (qy.model || '').trim().toLowerCase();
  const call = (qy.call || '').trim().toLowerCase();
  const agent = (qy.agent || '').trim().toLowerCase();

  const matched = [];
  for (const r of rows) {
    if (!matchStatus(r, status)) continue;
    if (!matchText(r, q)) continue;
    if (kind && String(r.kind || '').toLowerCase() !== kind) continue;
    if (model && !String(r.model || '').toLowerCase().includes(model)) continue;
    // 4.2.2：agent 用族匹配 —— 上游有 builder 与 builder_with_mcp 两种模式，
    // 面板只给「仅 builder」一个入口，用精确相等会让 builder_with_mcp 的行整类消失。
    if (agent) {
      const at = String(r.agentType || '').toLowerCase();
      const hit = at === agent || at === agent + '_with_mcp';
      if (!hit) continue;
    }
    if (call) {
      const names = Array.isArray(r.callNames) ? r.callNames.map((n) => String(n).toLowerCase()) : [];
      if (!names.some((n) => n.includes(call))) continue;
    }
    matched.push(r);
  }
  // 最新的在前，再按 offset/limit 取页
  const newestFirst = matched.slice().reverse();
  const page = newestFirst.slice(offset, offset + limit);
  return { rows: page, matched: matched.length, total, offset, limit };
}

module.exports = {
  filterJournal,
  matchStatus,
};
