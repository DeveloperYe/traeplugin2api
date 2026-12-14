// call_format=fence（```call 代码块）解析与提示词变体（A/B 实验的产物）
const { parseCalls, findFencedCandidates, hasUnterminatedFenceCall } = require('./lib/call-parse.cjs');
const { buildToolInstruction } = require('./lib/tools-bridge.cjs');

const B3 = String.fromCharCode(96).repeat(3);   // ```
let pass = 0, fail = 0;
const check = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (extra === undefined ? '' : '  → ' + JSON.stringify(extra))); }
};

// ---------- 基本形态 ----------
const t1 = parseCalls([B3 + 'call', 'write_file {"path":"D:/a.txt","content":"hi"}', B3].join('\n'));
check('单个 call 代码块 → 解析出 1 个调用', t1.calls.length === 1 && t1.calls[0].name === 'write_file', t1.calls);
check('代码块被完整剔除，正文为空', t1.content === '', t1.content);
check('form 标记为 fence', t1.calls[0].form === 'fence');
check('参数正确解析', JSON.parse(t1.calls[0].argumentsText).path === 'D:/a.txt');

const t2 = parseCalls(['我先写文件。', B3 + 'call', 'write_file {"path":"D:/b.txt"}', B3].join('\n'));
check('前面有正文 → 正文保留', t2.content === '我先写文件。', t2.content);

const t3 = parseCalls([B3 + 'call', 'write_file {"path":"D:/c.txt"}', B3, B3 + 'call', 'read_file {"path":"D:/c.txt"}', B3].join('\n'));
check('两个代码块 → 两个调用', t3.calls.length === 2 && t3.calls.map((c) => c.name).join(',') === 'write_file,read_file', t3.calls.map((c) => c.name));
check('两个代码块都被剔除', !t3.content.includes('write_file') && !t3.content.includes('read_file'), t3.content);

// ---------- 非 call 代码块不受影响 ----------
const t4 = parseCalls([B3 + 'json', '{"a":1}', B3, '正文如下'].join('\n'));
check('普通 json 代码块 → 不算调用', t4.calls.length === 0);
check('普通 json 代码块原样保留在正文', t4.content.includes('{"a":1}'), t4.content.slice(0, 40));

// ---------- 兼容：块内写 CALL 关键字 / 裸 CALL ----------
const t5 = parseCalls([B3 + 'call', 'CALL write_file {"path":"D:/e.txt"}', B3].join('\n'));
check('块内写 CALL 关键字 → 只算 1 个调用（名字是 write_file 而不是 CALL）', t5.calls.length === 1 && t5.calls[0].name === 'write_file', t5.calls.map((c) => c.name));
const t6 = parseCalls('CALL write_file {"path":"D:/d.txt"}');
check('裸 CALL 行仍然可用（两种形态并存）', t6.calls.length === 1 && t6.calls[0].name === 'write_file');

// ---------- 多行参数 ----------
const t7 = parseCalls([B3 + 'call', 'write_file {', '  "path": "D:/f.txt",', '  "content": "多行内容"', '}', B3].join('\n'));
check('多行参数正常解析', t7.calls.length === 1 && JSON.parse(t7.calls[0].argumentsText).content === '多行内容');

// ---------- 参数里含三连反引号（真实长文里常见） ----------
const inner = B3 + 'js\nconsole.log(1)\n' + B3;
const t8 = parseCalls([B3 + 'call', 'write_file {"path":"D:/g.txt","content":"示例：' + inner.replace(/\n/g, '\\n') + ' 结束"}', B3].join('\n'));
check('参数内含 ``` 也能解析', t8.calls.length === 1, t8.calls);
const t9 = parseCalls([B3 + 'call', 'write_file {"path":"D:/h.txt","content":"```code```"}', B3].join('\n'));
check('参数内含完整围栏不截断调用', t9.calls.length === 1 && JSON.parse(t9.calls[0].argumentsText).content === '```code```', t9.calls);

// ---------- 截断守卫 ----------
check('参数没闭合 → 判为未完成', hasUnterminatedFenceCall([B3 + 'call', 'write_file {"path":"D:/x.txt","content":"写到一半'].join('\n')) === true);
check('完整块 → 不算未完成', hasUnterminatedFenceCall([B3 + 'call', 'write_file {"path":"D:/x.txt"}', B3].join('\n')) === false);
check('没有 call 代码块 → 不算未完成', hasUnterminatedFenceCall('普通正文，没有任何调用') === false);
check('普通 json 代码块未闭合 → 不算（不是 call 块）', hasUnterminatedFenceCall([B3 + 'json', '{"a":'].join('\n')) === false);

// ---------- findFencedCandidates ----------
const cands = findFencedCandidates([B3 + 'call', 'write_file {"path":"D:/a.txt"}', B3].join('\n'));
check('findFencedCandidates 返回 fence 候选', cands.length === 1 && cands[0].form === 'fence');

// ---------- 提示词变体 ----------
const tools = [{ type: 'function', function: { name: 'write_file', description: '写文件', parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] } } }];
const pRaw = buildToolInstruction(tools, null, { callFormat: 'raw', nativeBan: false });
const pFence = buildToolInstruction(tools, null, { callFormat: 'fence', nativeBan: false });
check('raw 提示词要求 CALL 第一行', pRaw.includes('CALL 必须是回答的第一行') && pRaw.includes('CALL <工具名> <参数JSON>'));
check('fence 提示词给出代码块格式', pFence.includes(B3 + 'call') && pFence.includes('<工具名> <参数JSON>'));
check('fence 提示词不再要求写 CALL 关键字行', !pFence.includes('CALL <工具名> <参数JSON>'));
check('两档提示词都提醒不要写在句子里', pRaw.includes('千万不要把 CALL 夹在句子里') && pFence.includes('不要把块夹在句子里'));

console.log('\n合计 ' + (pass + fail) + ' 项：' + pass + ' 通过，' + fail + ' 失败');
process.exit(fail ? 1 : 0);
