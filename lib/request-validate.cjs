// 请求体校验（纯函数，无 IO）—— 4.0.89
// 由来（第三轮审查）：畸形 tools/messages 会打成 500 并把内部 JS 异常回显给客户端；
// agent_type 没有白名单，乱传会被送上游、返回与真因脱节的 502。
// 这里把「哪些输入该 400」集中成一处，server.cjs 只调用一次。

// 允许的 agent 模式（与面板下拉、README 4.0.83/4.0.84 的实测口径一致）
const AGENT_TYPES = ['chat', 'builder', 'builder_with_mcp'];
// 允许的对话角色（developer 是 OpenAI 新名字，和 system 等价）
const ROLES = ['system', 'developer', 'user', 'assistant', 'tool'];
const TOOL_CHOICES = ['none', 'auto', 'required'];

const fail = (code, param, message) => ({ ok: false, code, param, message });

function isPlainObject(v) {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

function toolNameOf(t) {
  if (!isPlainObject(t)) return '';
  const fn = t.function;
  if (isPlainObject(fn) && typeof fn.name === 'string') return fn.name.trim();
  if (typeof t.name === 'string') return t.name.trim();
  return '';
}

/**
 * 校验 /v1/chat/completions 的 body。
 * 返回 { ok:true } 或 { ok:false, code, param, message }。
 * 设计原则：只拦「会造成 500 或结果与请求不符」的形态；上游不支持的采样参数（temperature 等）继续宽容接受。
 */
function validateChatBody(body) {
  if (!isPlainObject(body)) return fail('invalid_request_error', 'body', '请求体必须是 JSON 对象');

  // ---- messages ----
  if (!Array.isArray(body.messages) || body.messages.length === 0) {
    return fail('invalid_messages', 'messages', 'messages 不能为空');
  }
  for (let i = 0; i < body.messages.length; i++) {
    const m = body.messages[i];
    if (!isPlainObject(m)) return fail('invalid_messages', 'messages[' + i + ']', 'messages[' + i + '] 必须是对象（收到 ' + (m === null ? 'null' : typeof m) + '）');
    if (typeof m.role !== 'string' || !ROLES.includes(m.role)) {
      return fail('invalid_role', 'messages[' + i + '].role',
        'messages[' + i + '].role 必须是 ' + ROLES.join(' / ') + ' 之一（收到 ' + JSON.stringify(m.role) + '）');
    }
    const hasCalls = Array.isArray(m.tool_calls) && m.tool_calls.length > 0;
    const c = m.content;
    const contentOk = typeof c === 'string' || Array.isArray(c) || c === null || c === undefined;
    if (!contentOk) {
      return fail('invalid_content', 'messages[' + i + '].content',
        'messages[' + i + '].content 必须是字符串或内容数组（收到 ' + (Array.isArray(c) ? 'array' : typeof c) + '）');
    }
    if ((c === null || c === undefined) && !(m.role === 'assistant' && hasCalls)) {
      return fail('invalid_content', 'messages[' + i + '].content',
        'messages[' + i + '].content 为空只允许出现在「assistant 且带 tool_calls」的消息里');
    }
    if (m.tool_calls !== undefined) {
      if (!Array.isArray(m.tool_calls)) return fail('invalid_tool_calls', 'messages[' + i + '].tool_calls', 'tool_calls 必须是数组');
      for (let j = 0; j < m.tool_calls.length; j++) {
        const tc = m.tool_calls[j];
        if (!isPlainObject(tc)) return fail('invalid_tool_calls', 'messages[' + i + '].tool_calls[' + j + ']', 'tool_calls[' + j + '] 必须是对象');
        const fn = tc.function;
        if (!isPlainObject(fn) || typeof fn.name !== 'string' || !fn.name.trim()) {
          return fail('invalid_tool_calls', 'messages[' + i + '].tool_calls[' + j + '].function.name', 'tool_calls[' + j + '].function.name 必须是非空字符串');
        }
      }
    }
  }

  // ---- tools ----
  if (body.tools !== undefined) {
    if (!Array.isArray(body.tools)) {
      return fail('invalid_tools', 'tools', 'tools 必须是数组（收到 ' + typeof body.tools + '）');
    }
    for (let i = 0; i < body.tools.length; i++) {
      const t = body.tools[i];
      if (!isPlainObject(t)) return fail('invalid_tools', 'tools[' + i + ']', 'tools[' + i + '] 必须是对象（收到 ' + (t === null ? 'null' : typeof t) + '）');
      if (!toolNameOf(t)) return fail('invalid_tools', 'tools[' + i + ']', 'tools[' + i + '] 缺少 function.name（或 name）');
    }
  }

  // ---- tool_choice ----
  if (body.tool_choice !== undefined) {
    const c = body.tool_choice;
    if (typeof c === 'string') {
      if (!TOOL_CHOICES.includes(c)) {
        return fail('invalid_tool_choice', 'tool_choice', 'tool_choice 只能是 ' + TOOL_CHOICES.join(' / ') + '（收到 ' + JSON.stringify(c) + '）');
      }
    } else if (isPlainObject(c)) {
      const fn = c.function;
      if (!isPlainObject(fn) || typeof fn.name !== 'string' || !fn.name.trim()) {
        return fail('invalid_tool_choice', 'tool_choice.function.name', 'tool_choice 为对象时必须带 function.name');
      }
    } else if (c !== null) {
      return fail('invalid_tool_choice', 'tool_choice', 'tool_choice 必须是字符串、对象或 null');
    }
  }

  // ---- agent_type ----
  if (body.agent_type !== undefined && body.agent_type !== null && body.agent_type !== '') {
    const v = String(body.agent_type);
    if (!AGENT_TYPES.includes(v)) {
      return fail('invalid_agent_type', 'agent_type', 'agent_type 只能是 ' + AGENT_TYPES.join(' / ') + '（收到 ' + JSON.stringify(body.agent_type) + '）');
    }
  }

  // ---- 采样/预算数字 ----
  for (const k of ['max_tokens', 'max_completion_tokens']) {
    if (body[k] === undefined || body[k] === null) continue;
    const n = Number(body[k]);
    if (!Number.isFinite(n) || n < 0) {
      return fail('invalid_max_tokens', k, k + ' 必须是非负数（收到 ' + JSON.stringify(body[k]) + '）');
    }
  }

  // ---- n：只支持单候选 ----
  if (body.n !== undefined && body.n !== null) {
    const n = Number(body.n);
    if (!Number.isFinite(n)) return fail('invalid_n', 'n', 'n 必须是数字（收到 ' + JSON.stringify(body.n) + '）');
    if (n > 1) return fail('unsupported_parameter', 'n', '网关只支持 n=1（Trae 通道单候选）；请把 n 去掉或设为 1');
  }

  return { ok: true };
}

module.exports = { validateChatBody, AGENT_TYPES, ROLES, TOOL_CHOICES };
