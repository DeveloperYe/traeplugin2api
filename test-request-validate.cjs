// 请求体校验（lib/request-validate.cjs）—— 4.0.89
// 由来（第三轮审查）：畸形 tools/messages 会打成 500 并把内部 JS 异常回显；
// agent_type 没白名单会把垃圾值送上游换来与真因脱节的 502。
const assert = require('assert');
const { validateChatBody, AGENT_TYPES, ROLES, TOOL_CHOICES } = require('./lib/request-validate.cjs');

let pass = 0, fail = 0;
const check = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (extra === undefined ? '' : '  → ' + JSON.stringify(extra))); }
};
const ok = (body) => validateChatBody(body).ok === true;
const code = (body) => validateChatBody(body).code;

const U = (content = 'hi') => [{ role: 'user', content }];

// ---------- 合法的常见形态 ----------
{
  check('最小合法请求', ok({ messages: U() }));
  check('带 system/developer', ok({ messages: [{ role: 'system', content: 's' }, { role: 'developer', content: 'd' }, ...U()] }));
  check('content 为数组部件', ok({ messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }] }));
  check('assistant content=null 且带 tool_calls', ok({
    messages: [...U(), { role: 'assistant', content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'read_file', arguments: '{}' } }] }],
  }));
  check('role=tool 带 tool_call_id', ok({ messages: [...U(), { role: 'tool', tool_call_id: 'c1', content: 'res' }] }));
  check('tools 合法', ok({ tools: [{ type: 'function', function: { name: 'read_file', description: 'd', parameters: { type: 'object', properties: {} } } }], messages: U() }));
  check('tools 用扁平 name 也接受', ok({ tools: [{ name: 'x' }], messages: U() }));
  check('tool_choice=required', ok({ tools: [{ type: 'function', function: { name: 'x' } }], tool_choice: 'required', messages: U() }));
  check('tool_choice 指定函数对象', ok({ tool_choice: { type: 'function', function: { name: 'x' } }, messages: U() }));
  // 4.5.8：原来写的是 AGENT_TYPES.every(...)，等于拿常量测自己 —— 白名单里删掉一个值它也不会红。
  // 改成对**字面量**断言，并额外锁死白名单内容本身。
  check('agent_type 三个合法值逐个放行', ['chat', 'builder', 'builder_with_mcp'].every((t) => ok({ agent_type: t, messages: U() })));
  check('AGENT_TYPES 白名单内容不被悄悄改动', JSON.stringify(AGENT_TYPES) === JSON.stringify(['chat', 'builder', 'builder_with_mcp']), AGENT_TYPES);
  check('agent_type 空串按未指定处理', ok({ agent_type: '', messages: U() }));
  check('max_tokens / max_completion_tokens 数字串也接受', ok({ max_tokens: '128', messages: U() }) && ok({ max_completion_tokens: 64, messages: U() }));
  check('n=1 合法', ok({ n: 1, messages: U() }));
  check('temperature 等无关字段不拦', ok({ temperature: 0.2, top_p: 0.9, stop: ['\n'], seed: 1, messages: U() }));
  check('stream_options 不拦', ok({ stream: true, stream_options: { include_usage: true }, messages: U() }));
}

// ---------- 畸形 messages ----------
{
  check('messages 缺失 → invalid_messages', code({}) === 'invalid_messages');
  check('messages 空数组 → invalid_messages', code({ messages: [] }) === 'invalid_messages');
  check('messages 不是数组 → invalid_messages', code({ messages: 'hi' }) === 'invalid_messages');
  check('messages 含 null → invalid_messages（以前 500）', code({ messages: [null] }) === 'invalid_messages');
  check('messages 含字符串 → invalid_messages', code({ messages: ['hi'] }) === 'invalid_messages');
  check('messages 含数组 → invalid_messages', code({ messages: [[]] }) === 'invalid_messages');
  check('role 数字 → invalid_role', code({ messages: [{ role: 1, content: 'x' }] }) === 'invalid_role');
  check('role 未知字符串 → invalid_role', code({ messages: [{ role: 'wizard', content: 'x' }] }) === 'invalid_role');
  check('role 缺失 → invalid_role', code({ messages: [{ content: 'x' }] }) === 'invalid_role');
  check('content 是数字 → invalid_content', code({ messages: [{ role: 'user', content: 123 }] }) === 'invalid_content');
  check('content 是对象 → invalid_content', code({ messages: [{ role: 'user', content: { a: 1 } }] }) === 'invalid_content');
  check('content 是布尔 → invalid_content', code({ messages: [{ role: 'user', content: true }] }) === 'invalid_content');
  check('user content=null → invalid_content', code({ messages: [{ role: 'user', content: null }] }) === 'invalid_content');
  check('assistant content=null 但无 tool_calls → invalid_content', code({ messages: [{ role: 'assistant', content: null }] }) === 'invalid_content');
  check('tool_calls 不是数组 → invalid_tool_calls', code({ messages: [{ role: 'assistant', content: 'x', tool_calls: {} }] }) === 'invalid_tool_calls');
  check('tool_calls 元素 null → invalid_tool_calls', code({ messages: [{ role: 'assistant', content: null, tool_calls: [null] }] }) === 'invalid_tool_calls');
  check('tool_calls 缺 function.name → invalid_tool_calls', code({ messages: [{ role: 'assistant', content: null, tool_calls: [{ function: {} }] }] }) === 'invalid_tool_calls');
  check('报错里带 param 路径', (() => { const r = validateChatBody({ messages: [{ role: 'user', content: 1 }] }); return r.param === 'messages[0].content'; })());
}

// ---------- 畸形 tools ----------
{
  check('tools 是字符串 → invalid_tools', code({ tools: 'nope', messages: U() }) === 'invalid_tools');
  check('tools 是对象 → invalid_tools', code({ tools: {}, messages: U() }) === 'invalid_tools');
  check('tools 元素 null → invalid_tools（以前 500）', code({ tools: [null], messages: U() }) === 'invalid_tools');
  check('tools 元素缺名字 → invalid_tools', code({ tools: [{ type: 'function', function: { description: 'd' } }], messages: U() }) === 'invalid_tools');
  check('tools 元素名字为空串 → invalid_tools', code({ tools: [{ function: { name: '   ' } }], messages: U() }) === 'invalid_tools');
  check('空 tools 数组放行', ok({ tools: [], messages: U() }));
}

// ---------- tool_choice / agent_type / 数字 ----------
{
  check('tool_choice 非法字符串 → invalid_tool_choice', code({ tool_choice: 'nonsense', messages: U() }) === 'invalid_tool_choice');
  check('tool_choice 对象缺 name → invalid_tool_choice', code({ tool_choice: { type: 'function' }, messages: U() }) === 'invalid_tool_choice');
  check('tool_choice 数字 → invalid_tool_choice', code({ tool_choice: 3, messages: U() }) === 'invalid_tool_choice');
  check('tool_choice=null 放行', ok({ tool_choice: null, messages: U() }));
  // 4.5.8：同样把「拿常量测自己」改成对字面量断言
check('tool_choice 三个枚举值逐个放行', ['none', 'auto', 'required'].every((v) => ok({ tool_choice: v, messages: U() })));
check('TOOL_CHOICES 白名单内容不被悄悄改动', JSON.stringify(TOOL_CHOICES) === JSON.stringify(['none', 'auto', 'required']), TOOL_CHOICES);

  check('agent_type 乱传 → invalid_agent_type（以前 502）', code({ agent_type: 'bogus_mode', messages: U() }) === 'invalid_agent_type');
  check('agent_type 大小写敏感（Chat 非法）', code({ agent_type: 'Chat', messages: U() }) === 'invalid_agent_type');

  check('max_tokens="abc" → invalid_max_tokens', code({ max_tokens: 'abc', messages: U() }) === 'invalid_max_tokens');
  check('max_tokens=-5 → invalid_max_tokens', code({ max_tokens: -5, messages: U() }) === 'invalid_max_tokens');
  check('max_tokens=0 放行', ok({ max_tokens: 0, messages: U() }));
  check('max_completion_tokens 非数字 → invalid_max_tokens', code({ max_completion_tokens: 'x', messages: U() }) === 'invalid_max_tokens');

  check('n=2 → unsupported_parameter', code({ n: 2, messages: U() }) === 'unsupported_parameter');
  check('n="2" → unsupported_parameter', code({ n: '2', messages: U() }) === 'unsupported_parameter');
  check('n="abc" → invalid_n', code({ n: 'abc', messages: U() }) === 'invalid_n');
  check('n=1 / n=0 放行', ok({ n: 1, messages: U() }) && ok({ n: 0, messages: U() }));
}

// ---------- 顶层与常量 ----------
{
  check('body 不是对象 → invalid_request_error', validateChatBody(null).code === 'invalid_request_error' && validateChatBody('x').code === 'invalid_request_error');
  check('ROLES 含 developer', ROLES.includes('developer'));
  check('错误对象结构固定（code/param/message）', (() => {
    const r = validateChatBody({ messages: [] });
    return typeof r.code === 'string' && typeof r.param === 'string' && typeof r.message === 'string' && r.ok === false;
  })());
  check('合法返回只有 ok:true', JSON.stringify(validateChatBody({ messages: U() })) === '{"ok":true}');
}

console.log('\n合计 ' + (pass + fail) + ' 项：' + pass + ' 通过，' + fail + ' 失败');
process.exit(fail ? 1 : 0);
