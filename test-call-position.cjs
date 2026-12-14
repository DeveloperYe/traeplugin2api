// CALL 位置约束（A+B 的 B 部分）：行首唯一真源、句中判违规、anywhere 兼容旧行为
const {
  parseCalls, findCallCandidatesEx, isLineStartCall, callPositionHint, LINE_START_CALL_RE,
} = require('./lib/call-parse.cjs');

let pass = 0, fail = 0;
const check = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (extra === undefined ? '' : '  → ' + JSON.stringify(extra))); }
};

// ---------- 行首判定 ----------
check('开头就是 CALL → 行首', isLineStartCall('CALL a {}', 0) === true);
check('换行后 CALL → 行首', isLineStartCall('前言\nCALL a {}', 3) === true);
check('行首缩进（空格）→ 行首', isLineStartCall('前言\n   CALL a {}', 5) === true);
check('行首缩进（Tab）→ 行首', isLineStartCall('前言\n\tCALL a {}', 3) === true);
check('CRLF 后 → 行首', isLineStartCall('前言\r\nCALL a {}', 4) === true);
check('句中 → 不是行首', isLineStartCall('好的，CALL a {}', 3) === false);
check('前有标点 → 不是行首', isLineStartCall('结论：CALL a {}', 3) === false);

// ---------- 共用正则（流式与解析同一真源） ----------
check('LINE_START_CALL_RE 命中行首', LINE_START_CALL_RE.test('\nCALL get_weather {"city":"北京"}') === true);
check('LINE_START_CALL_RE 不命中句中', LINE_START_CALL_RE.test('好的，CALL get_weather {}') === false);
check('LINE_START_CALL_RE 无 g 标志（可重复使用）', LINE_START_CALL_RE.global !== true && (LINE_START_CALL_RE.test('\nCALL a {}'), LINE_START_CALL_RE.test('\nCALL a {}')) === true);

// ---------- 解析：默认 line-start ----------
const inline = parseCalls('好的，我马上帮你查，CALL get_weather {"city":"北京"}');
check('句中 CALL 不算调用', inline.calls.length === 0, inline.calls);
check('句中 CALL 被记为 violations', inline.violations.length === 1 && inline.violations[0].name === 'get_weather', inline.violations);
check('句中 CALL 从正文剔除', !/CALL\s*get_weather/.test(inline.content), inline.content);
check('正文保留前后文字', inline.content.includes('好的，我马上帮你查'), inline.content);

const normal = parseCalls('CALL get_weather {"city":"北京"}\n\n北京今天晴。');
check('行首 CALL 正常解析', normal.calls.length === 1 && normal.calls[0].name === 'get_weather');
check('行首 CALL 无 violations', normal.violations.length === 0);
check('CALL 之后的正文保留', normal.content.includes('北京今天晴'));

const prefixed = parseCalls('我先查一下。\nCALL get_weather {"city":"上海"}');
check('前面有正文行、CALL 自成一行 → 正常解析', prefixed.calls.length === 1 && prefixed.violations.length === 0);

const indented = parseCalls('  CALL read {"path":"a.txt"}');
check('行首带缩进也算行首', indented.calls.length === 1);

const fenced = parseCalls('```json\nCALL read {"path":"a.txt"}\n```');
check('代码块里的行首 CALL 正常解析', fenced.calls.length === 1, fenced.calls);

const multi = parseCalls('CALL a {"x":1}\nCALL b {"y":2}');
check('两行连续 CALL 都解析', multi.calls.length === 2 && multi.calls.map((c) => c.name).join(',') === 'a,b');

const mixed = parseCalls('CALL a {"x":1}\n我顺便提一下，CALL b {"y":2}\n结尾。');
check('一个合法 + 一个句中 → 只收合法的', mixed.calls.length === 1 && mixed.calls[0].name === 'a', mixed.calls);
check('混合场景仍报 violation', mixed.violations.length === 1 && mixed.violations[0].name === 'b', mixed.violations);
check('混合场景剔除句中 CALL', !/CALL b/.test(mixed.content), mixed.content);

// ---------- anywhere 兼容旧行为 ----------
const anywhere = parseCalls('好的，我马上帮你查，CALL get_weather {"city":"北京"}', { position: 'anywhere' });
check('anywhere 模式下句中 CALL 也算调用', anywhere.calls.length === 1, anywhere.calls);
check('anywhere 模式没有 violations', anywhere.violations.length === 0);

// ---------- findCallCandidatesEx ----------
const ex = findCallCandidatesEx('普通正文 CALL x {"a":1}\nCALL y {"b":2}', { position: 'line-start' });
check('候选里只有行首那个', ex.cands.length === 1 && ex.cands[0].name === 'y', ex.cands.map((c) => c.name));
check('违规里是句中那个', ex.violations.length === 1 && ex.violations[0].name === 'x');
const exAll = findCallCandidatesEx('普通正文 CALL x {"a":1}\nCALL y {"b":2}', { position: 'anywhere' });
check('anywhere 下两个都是候选', exAll.cands.length === 2 && exAll.violations.length === 0);

// ---------- 回灌文案 ----------
const hint = callPositionHint(['get_weather']);
check('文案点名工具', hint.includes('`get_weather`'));
check('文案说明只认行首', /行首/.test(hint) && /句子中间/.test(hint));
check('文案给出正确格式', /CALL <工具名> <参数JSON>/.test(hint) && /第一行/.test(hint));
check('文案不复述工具清单', !/write_file/.test(hint));
check('空名字时也能生成文案', typeof callPositionHint([]) === 'string' && callPositionHint([]).length > 20);

// ---------- 与 strict 的配合 ----------
check('第一行 CALL → strict=true', parseCalls('CALL a {"x":1}\n正文').strict === true);
check('前面有正文 → strict=false', parseCalls('正文\nCALL a {"x":1}').strict === false);

console.log('\n合计 ' + (pass + fail) + ' 项：' + pass + ' 通过，' + fail + ' 失败');
process.exit(fail ? 1 : 0);
