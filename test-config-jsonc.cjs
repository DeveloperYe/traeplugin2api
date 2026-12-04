// config.json 的 JSONC 容错：示例文件带注释与尾逗号，旧版会解析失败并静默退回默认值。
// 这里验证 stripJsonc 后能正确解析，且不误删字符串里的 "//"。
const path = require('path');
const fs = require('fs');
const { stripJsonc } = require('./lib/trae.cjs');

let pass = 0, fail = 0;
// 4.5.10：解析失败也要产出「红」，不能让异常把整个测试进程掀翻（否则变异测试只会看到崩溃、看不到哪条断言红）
function safeParse(text) {
  try { return JSON.parse(stripJsonc(text)); } catch { return null; }
}
function check(name, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (extra ? '  → ' + extra : '')); }
}

// 1) 纯 JSON 不需要改动
const plain = '{"a":1,"b":[1,2]}';
const p0 = safeParse(plain);
check('纯 JSON 原样可解析', !!p0 && JSON.stringify(p0) === plain, JSON.stringify(p0));

// 2) 行注释
const line = '{\n  "a": 1, // 这是注释\n  "b": 2\n}';
const ln = safeParse(line);
check('去掉 // 行注释', !!ln && ln.a === 1 && ln.b === 2, JSON.stringify(ln));

// 3) 块注释
const block = '{ /* 前言 */ "a": 1, "b": 2 /* 结尾 */ }';
const bl = safeParse(block);
check('去掉 /* */ 块注释', !!bl && bl.b === 2, JSON.stringify(bl));

// 4) 尾逗号
const trailing = '{"a":1,"b":[1,2,],"c":{"d":1,},}';
const t = safeParse(trailing);
check('去掉对象/数组尾逗号', !!t && t.b.length === 2 && t.c.d === 1, JSON.stringify(t));

// 5) 字符串里的 // 与 /* 不能被当注释
const inStr = '{"url":"http://127.0.0.1:18790/v1","glob":"a/*/b","n":1}';
const s = safeParse(inStr);
check('字符串内 // 不被删', !!s && s.url === 'http://127.0.0.1:18790/v1', s && s.url);
check('字符串内 /* 不被删', !!s && s.glob === 'a/*/b', s && s.glob);

// 6) 转义引号里的 // 也不能被删
const esc = '{"note":"引号 \\" 后面 // 不是注释"}';
const es = safeParse(esc);
check('转义引号后的 // 不被删', !!es && es.note.includes('//'), JSON.stringify(es));

// 7) 真正坏的 JSON 仍然会抛错（不能把错误吞掉）
let threw = false;
try { JSON.parse(stripJsonc('{"a": 1,, "b":}')); } catch { threw = true; }
check('坏 JSON 仍抛错', threw);

// 9) 4.5.10 修的真问题：字符串里的 ",}"、",]"、"{2,}" 不能被当尾逗号删掉
//    旧实现是对整段文本做 /,(\s*[}\]])/g 替换，配置里的提示词/正则风格字符串会被**静默改一个字**。
{
  const cases = [
    ['字符串里的 ,}', '{"s":"a,}"}', (v) => v.s === 'a,}'],
    ['字符串里的 ,]', '{"s":"x,]"}', (v) => v.s === 'x,]'],
    ['正则风格 {2,}', '{"re":"^/{2,}$"}', (v) => v.re === '^/{2,}$'],
    ['字符串里的 ", }"（带空格）', '{"s":"a, }"}', (v) => v.s === 'a, }'],
    ['字符串里的 ",\\n}"（带换行转义）', '{"s":"a,\\n}"}', (v) => v.s === 'a,\n}'],
  ];
  for (const [label, text, pred] of cases) {
    let v = null, ok = true;
    try { v = JSON.parse(stripJsonc(text)); } catch { ok = false; }
    check('字符串内容不被尾逗号规则改写：' + label, ok && pred(v), ok ? JSON.stringify(v) : '解析失败');
  }
  // 行注释后的尾逗号仍然要删（这条曾是上一条修复的回归风险）
  const withComment = '{"a":1, // 注释\n}';
  let cOk = true;
  try { JSON.parse(stripJsonc(withComment)); } catch { cOk = false; }
  check('行注释后的尾逗号仍然会删掉', cOk);
  // 块注释后同理
  const withBlock = '{"a":1, /* 注释 */}';
  let bOk = true;
  try { JSON.parse(stripJsonc(withBlock)); } catch { bOk = false; }
  check('块注释后的尾逗号仍然会删掉', bOk);
}

// 10) 4.5.11：**不动点性质** —— stripJsonc 作用在「已经是合法 JSON」的文本上必须原样返回。
//     这条比逐条样例更强：任何"会把字符串内容改掉"的实现都会破坏它，且不需要穷举字符组合。
{
  const tricky = {
    prompt: '输出 {a, }',
    re: '^/{2,}$',
    csv: 'a,b,}c',
    mixed: '{"not":"json", }',
    arr: '[1,2,]',
    quote: '引号 " 之后 ,}',
  };
  const asJson = JSON.stringify(tricky);                      // 纯 JSON，没有注释也没有尾逗号
  check('不动点：纯 JSON 过 stripJsonc 后逐字节不变', stripJsonc(asJson) === asJson, stripJsonc(asJson).slice(0, 120));
  const back = JSON.parse(stripJsonc(asJson));
  check('不动点：所有含逗号的值都原样回来', JSON.stringify(back) === JSON.stringify(tricky), JSON.stringify(back));

  // 示例配置也要满足：解出来的对象再序列化再剥注释，必须一模一样
  const exampleText = fs.readFileSync(path.join(__dirname, 'config.example.json'), 'utf8');
  const once = JSON.parse(stripJsonc(exampleText));
  const json2 = JSON.stringify(once);
  let fixed = '';
  try { fixed = stripJsonc(json2); } catch { fixed = '__THREW__'; }
  check('不动点：示例配置 parse→stringify→stripJsonc 与原 JSON 一致', fixed === json2);
}

// 8) 仓库里的示例文件剥注释后可解析，且包含本文档提到的容量覆盖表
const example = stripJsonc(fs.readFileSync(path.join(__dirname, 'config.example.json'), 'utf8'));
const ex = JSON.parse(example);
check('config.example.json 剥注释后可解析', !!ex && typeof ex === 'object');
check('示例含 context_window_override', !!ex.context_window_override && ex.context_window_override['DeepSeek-V4-Pro'] === 1048576);
check('示例含 max_tokens_override', !!ex.max_tokens_override && ex.max_tokens_override['DeepSeek-V4-Pro'] === 131072);
check('示例含 idle_timeout_ms / stream_keepalive_ms', ex.idle_timeout_ms > 0 && ex.stream_keepalive_ms > 0);
check('示例含 prompt_max_tokens_override', !!ex.prompt_max_tokens_override);
check('示例含 max_tokens_note', !!ex.max_tokens_note && !!ex.max_tokens_note['DeepSeek-V4-Pro']);

console.log('\n合计 ' + (pass + fail) + ' 项：' + pass + ' 通过，' + fail + ' 失败');
process.exit(fail ? 1 : 0);
