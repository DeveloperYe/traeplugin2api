// 端到端解析判据（4.5.5）
// 文件名故意不带 e2e：suite 与 verify-docs 会把 /e2e/ 当成「需要活运行时的脚本」跳过，
// 而这个是纯函数单测（真正需要运行时的那个是 tools/verify-e2e.cjs）。
const { parseSse, judgeStream, judgeJson, judgeToolCall } = require('./tools/e2e-parse.cjs');

let pass = 0, fail = 0;
const check = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (extra === undefined ? '' : '  → ' + JSON.stringify(extra))); }
};
const sse = (obj) => 'data: ' + JSON.stringify(obj) + '\n\n';
const delta = (content) => sse({ choices: [{ index: 0, delta: { content } }] });
const toolDelta = (index, name, args) => sse({ choices: [{ index: 0, delta: { tool_calls: [{ index, function: { name, arguments: args } }] } }] });
const FIN = (reason) => sse({ choices: [{ index: 0, delta: {}, finish_reason: reason }] });

// ---------- parseSse：基本 ----------
{
  const text = delta('你好') + ': keep-alive\n\n' + delta('，世界') + FIN('stop') + 'data: [DONE]\n\n';
  const r = parseSse(text);
  check('累正文', r.content === '你好，世界', r.content);
  check('帧数只数 data 帧（3 个 JSON）', r.frames === 3, r.frames);
  check('注释帧不计坏帧', r.badFrames === 0, r.badFrames);
  check('[DONE] 被识别', r.done === true);
  check('finish_reason 取到 stop', r.finish === 'stop');
}

// ---------- parseSse：坏帧与半包 ----------
{
  const r1 = parseSse('data: {oops\n\n' + delta('x') + 'data: [DONE]\n\n');
  check('非法 JSON 记坏帧', r1.badFrames === 1 && r1.content === 'x', { bad: r1.badFrames, c: r1.content });
  const r2 = parseSse('event: x\n\n' + delta('y') + 'data: [DONE]\n\n');
  check('非 data 帧算坏帧', r2.badFrames === 1, r2.badFrames);
  const r3 = parseSse('data: {"choices":[{"delta":{"content":"半包"}}]}');   // 缺结尾 \n\n，不应被当成一帧
  check('没有 \\n\\n 的半包不算一帧', r3.content === '' && r3.done === false, { c: r3.content });
  check('空输入不炸', JSON.stringify(parseSse('')) === JSON.stringify({ content: '', frames: 0, badFrames: 0, done: false, finish: null, toolCalls: [] }));
}

// ---------- parseSse：工具调用分片累积 ----------
{
  const text = toolDelta(0, 'read_', '') + toolDelta(0, 'file', '{"file_path":') + toolDelta(0, '', '"/tmp/a"}') + FIN('tool_calls') + 'data: [DONE]\n\n';
  const r = parseSse(text);
  check('工具名分片拼起来', r.toolCalls.length === 1 && r.toolCalls[0].name === 'read_file', r.toolCalls);
  check('参数分片拼成合法 JSON', r.toolCalls[0].args === '{"file_path":"/tmp/a"}', r.toolCalls);
  check('finish=tool_calls', r.finish === 'tool_calls');
}

// ---------- judgeStream ----------
{
  const ok = parseSse(delta('一二三四五') + FIN('stop') + 'data: [DONE]\n\n');
  check('正常正文 → ok', judgeStream(ok, { minChars: 5 }).ok === true);
  check('正文字数不足 → 不 ok 且给理由', (() => { const j = judgeStream(ok, { minChars: 99 }); return j.ok === false && j.reason === 'content_too_short'; })());
  const noDone = parseSse(delta('一二三四五') + FIN('stop'));
  check('缺 [DONE] → bad_frame_or_missing_done', judgeStream(noDone).reason === 'bad_frame_or_missing_done');
  // 变异测试补出来的缺口：坏帧必须单独被判失败（此前只测了「缺 [DONE]」，badFrames 条件形同虚设）
  const withBad = parseSse('data: {坏帧\n\n' + delta('一二三四五') + FIN('stop') + 'data: [DONE]\n\n');
  check('有坏帧 → 即使正文/完成都对也要判失败', withBad.badFrames === 1 && judgeStream(withBad).ok === false && judgeStream(withBad).reason === 'bad_frame_or_missing_done', judgeStream(withBad));
  const badFinish = parseSse(delta('xxxxxxxxxx') + FIN('length') + 'data: [DONE]\n\n');
  check('finish 不是 stop → 报具体值', judgeStream(badFinish).reason === 'finish_reason=length', judgeStream(badFinish));
  const tools = parseSse(toolDelta(0, 'read_file', '{"a":1}') + FIN('tool_calls') + 'data: [DONE]\n\n');
  check('expectTools + 工具调用 → ok', judgeStream(tools, { expectTools: true }).ok === true, judgeStream(tools, { expectTools: true }));
  const noTools = parseSse(delta('我不会调工具') + FIN('stop') + 'data: [DONE]\n\n');
  check('expectTools 但没调用 → no_tool_calls', judgeStream(noTools, { expectTools: true }).reason === 'no_tool_calls');
  const badArgs = parseSse(toolDelta(0, 'read_file', '{bad') + FIN('tool_calls') + 'data: [DONE]\n\n');
  check('工具参数不是 JSON → tool_args_not_json', judgeStream(badArgs, { expectTools: true }).reason === 'tool_args_not_json');
  const noName = parseSse(toolDelta(0, '', '{}') + FIN('tool_calls') + 'data: [DONE]\n\n');
  check('工具名为空 → tool_name_missing', judgeStream(noName, { expectTools: true }).reason === 'tool_name_missing');
}

// ---------- judgeJson ----------
{
  const good = { choices: [{ message: { content: 'okok' }, finish_reason: 'stop' }] };
  const g = judgeJson(good, { minChars: 2 });
  check('非流式正常 → ok', g.ok === true && g.content === 'okok' && g.finish === 'stop', g);
  const short = judgeJson(good, { minChars: 10 });
  check('非流式正文不足 → content_too_short', short.ok === false && short.reason === 'content_too_short');
  const err = judgeJson({ error: { message: 'x', code: 'upstream_error' } });
  check('非流式错误体 → error:code', err.ok === false && err.reason === 'error:upstream_error' && err.code === 'upstream_error', err);
  const errNoCode = judgeJson({ error: { message: 'x', type: 'invalid_request_error' } });
  check('错误体无 code 时退回 type', errNoCode.reason === 'error:invalid_request_error', errNoCode);
  const lenFinish = judgeJson({ choices: [{ message: { content: 'aaaaa' }, finish_reason: 'length' }] });
  check('finish 不符 → 报具体值', lenFinish.reason === 'finish_reason=length', lenFinish);
  check('空对象不炸', judgeJson({}).ok === false && judgeJson(null).ok === false);
}

// ---------- judgeToolCall（4.5.6：工具调用形态的非流式判据）----------
{
  const tc = (name, args) => ({ choices: [{ message: { tool_calls: [{ function: { name, arguments: args } }] }, finish_reason: 'tool_calls' }] });
  const native = judgeToolCall(tc('read_file', '{"file_path":"a"}'));
  check('原生形态（finish=tool_calls）→ ok', native.ok === true && native.calls.length === 1, native);
  // 兼容层会把 tool_calls 放在 message 里、finish 报 stop —— 这也得算通
  const compat = judgeToolCall({ choices: [{ message: { tool_calls: [{ function: { name: 'read_file', arguments: '{"a":1}' } }] }, finish_reason: 'stop' }] });
  check('兼容形态（finish=stop + tool_calls）→ ok', compat.ok === true, compat);
  check('缺少 tool_calls → no_tool_calls', judgeToolCall({ choices: [{ message: { content: 'hi' }, finish_reason: 'stop' }] }).reason === 'no_tool_calls');
  check('工具名为空 → tool_name_missing', judgeToolCall(tc('', '{}')).reason === 'tool_name_missing');
  check('参数不是合法 JSON → tool_args_not_json', judgeToolCall(tc('read_file', '{bad')).reason === 'tool_args_not_json');
  check('expectName 不匹配 → unexpected_tool_name', judgeToolCall(tc('read_file', '{}'), { expectName: 'write_file' }).reason === 'unexpected_tool_name');
  check('expectName 匹配 → ok', judgeToolCall(tc('read_file', '{}'), { expectName: 'read_file' }).ok === true);
  check('finish 不在允许列表 → 报具体值', judgeToolCall(tc('read_file', '{}'), { allowedFinish: ['tool_calls'] }).ok === true &&
    judgeToolCall({ choices: [{ message: { tool_calls: [{ function: { name: 'x', arguments: '{}' } }] }, finish_reason: 'length' }] }).reason === 'finish_reason=length');
  check('错误响应体 → error:code', judgeToolCall({ error: { message: 'x', code: 'upstream_error' } }).reason === 'error:upstream_error');
  check('空对象不炸', judgeToolCall({}).ok === false && judgeToolCall(null).ok === false);
}

console.log('\n合计 ' + (pass + fail) + ' 项：' + pass + ' 通过，' + fail + ' 失败');
process.exit(fail ? 1 : 0);
