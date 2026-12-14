// 面板「设置」里新增键的校验与写入（纯函数，便于单测）
// 只负责这 8 个键：call_format / call_position / call_position_retry /
// undeclared_tool_mode / undeclared_tool_retries / tool_aliases / rate_limit_per_min / max_concurrent
// 其它历史键仍由 server.cjs 的 apiSettings 自己处理，避免改动面过大。

const CALL_FORMATS = ['fence', 'raw'];
const CALL_POSITIONS = ['line-start', 'anywhere'];
const UNDECLARED_MODES = ['feedback', 'strip', 'passthrough'];

const isInt = (v) => Number.isInteger(Number(v)) && String(v).trim() !== '' && Number.isFinite(Number(v));

function parseAliases(input) {
  // 允许传对象，也允许传 JSON 字符串（面板是 textarea）
  let obj = input;
  if (typeof input === 'string') {
    const t = input.trim();
    if (!t) return { value: {} };
    try { obj = JSON.parse(t); } catch (e) { return { error: '工具别名必须是 JSON 对象，例如 {"写文件":"write_file"}' }; }
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return { error: '工具别名必须是 JSON 对象' };
  const entries = Object.entries(obj);
  if (entries.length > 100) return { error: '工具别名最多 100 条' };
  const out = {};
  for (const [k, v] of entries) {
    if (typeof k !== 'string' || !k.trim()) return { error: '工具别名的键不能为空' };
    if (typeof v !== 'string' || !v.trim()) return { error: '工具别名的值必须是字符串：' + k };
    if (k.length > 64 || v.length > 64) return { error: '工具别名的键和值都不能超过 64 字符' };
    out[k.trim()] = v.trim();
  }
  return { value: out };
}

/**
 * 把面板提交的 body 应用到 cfg 上（就地修改），返回 { applied, errors }。
 * 未出现在 body 里的键不动；非法值进 errors，且不会写进 cfg。
 */
function applySettings(cfg, body) {
  const applied = [];
  const errors = [];
  const b = body || {};

  if (b.call_format !== undefined) {
    const v = String(b.call_format).toLowerCase();
    if (!CALL_FORMATS.includes(v)) errors.push({ key: 'call_format', message: 'call_format 只能是 fence 或 raw' });
    else { cfg.call_format = v; applied.push('call_format'); }
  }

  if (b.call_position !== undefined) {
    const v = String(b.call_position).toLowerCase();
    if (!CALL_POSITIONS.includes(v)) errors.push({ key: 'call_position', message: 'call_position 只能是 line-start 或 anywhere' });
    else { cfg.call_position = v; applied.push('call_position'); }
  }

  if (b.call_position_retry !== undefined) {
    if (!isInt(b.call_position_retry) || Number(b.call_position_retry) < 0 || Number(b.call_position_retry) > 3) {
      errors.push({ key: 'call_position_retry', message: 'call_position_retry 必须是 0-3 的整数' });
    } else { cfg.call_position_retry = Number(b.call_position_retry); applied.push('call_position_retry'); }
  }

  if (b.undeclared_tool_mode !== undefined) {
    const v = String(b.undeclared_tool_mode).toLowerCase();
    if (!UNDECLARED_MODES.includes(v)) errors.push({ key: 'undeclared_tool_mode', message: 'undeclared_tool_mode 只能是 feedback / strip / passthrough' });
    else { cfg.undeclared_tool_mode = v; applied.push('undeclared_tool_mode'); }
  }

  if (b.undeclared_tool_retries !== undefined) {
    if (!isInt(b.undeclared_tool_retries) || Number(b.undeclared_tool_retries) < 0 || Number(b.undeclared_tool_retries) > 3) {
      errors.push({ key: 'undeclared_tool_retries', message: 'undeclared_tool_retries 必须是 0-3 的整数' });
    } else { cfg.undeclared_tool_retries = Number(b.undeclared_tool_retries); applied.push('undeclared_tool_retries'); }
  }

  if (b.tool_aliases !== undefined) {
    const r = parseAliases(b.tool_aliases);
    if (r.error) errors.push({ key: 'tool_aliases', message: r.error });
    else { cfg.tool_aliases = r.value; applied.push('tool_aliases'); }
  }

  if (b.rate_limit_per_min !== undefined) {
    if (!isInt(b.rate_limit_per_min) || Number(b.rate_limit_per_min) < 0 || Number(b.rate_limit_per_min) > 10000) {
      errors.push({ key: 'rate_limit_per_min', message: 'rate_limit_per_min 必须是 0-10000 的整数（0 = 不限）' });
    } else { cfg.rate_limit_per_min = Number(b.rate_limit_per_min); applied.push('rate_limit_per_min'); }
  }

  if (b.max_concurrent !== undefined) {
    if (!isInt(b.max_concurrent) || Number(b.max_concurrent) < 0 || Number(b.max_concurrent) > 64) {
      errors.push({ key: 'max_concurrent', message: 'max_concurrent 必须是 0-64 的整数（0 = 不限）' });
    } else { cfg.max_concurrent = Number(b.max_concurrent); applied.push('max_concurrent'); }
  }

  return { applied, errors };
}

/** 面板展示用：当前生效值（缺省按代码默认） */
function viewOf(cfg) {
  const c = cfg || {};
  return {
    call_format: String(c.call_format || 'fence'),
    call_position: String(c.call_position || 'line-start'),
    call_position_retry: Number(c.call_position_retry ?? 1),
    undeclared_tool_mode: String(c.undeclared_tool_mode || 'feedback'),
    undeclared_tool_retries: Number(c.undeclared_tool_retries ?? 1),
    tool_aliases: (c.tool_aliases && typeof c.tool_aliases === 'object') ? c.tool_aliases : {},
    rate_limit_per_min: Number(c.rate_limit_per_min || 0),
    max_concurrent: Number(c.max_concurrent || 0),
  };
}

module.exports = {
  applySettings,
  viewOf,
  parseAliases,
};
