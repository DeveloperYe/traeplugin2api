// 端到端「用例勾选」一致性闸门（4.5.15）
// 判据：tools/verify-e2e.cjs 里声明了哪些 key，就必须**每个都被真正接线**（有 want('key') 调用）；
// 反过来，代码里 want('xxx') 用到的 key 也必须在 knownKeys 里（否则 E2E_ONLY 会拒收自己）。
// 由来：4.5.13 加了 E2E_ONLY，但"少接一条/写错名字"不会报错 —— 那条用例就被永久跳过而没人发现。
const fs = require('fs');
const path = require('path');

const ROOT = __dirname;
const SRC = path.join(ROOT, 'tools/verify-e2e.cjs');
const text = fs.readFileSync(SRC, 'utf8');

let pass = 0, fail = 0;
const check = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (extra === undefined ? '' : '  → ' + JSON.stringify(extra))); }
};

const knownMatch = text.match(/const knownKeys = \[([^\]]*)\]/);
check('能找到 knownKeys 声明', !!knownMatch);
const knownKeys = knownMatch ? [...knownMatch[1].matchAll(/'([^']+)'/g)].map((m) => m[1]) : [];

const wired = [...text.matchAll(/want\('([^']+)'\)/g)].map((m) => m[1]);
const wiredSet = [...new Set(wired)];

check('knownKeys 至少 6 个用例（chat/tool/toolStream/toolMulti/toolHistory/login）',
  knownKeys.length >= 6 && ['chat', 'tool', 'toolStream', 'toolMulti', 'toolHistory', 'login'].every((k) => knownKeys.includes(k)),
  knownKeys);

const notWired = knownKeys.filter((k) => !wiredSet.includes(k));
check('knownKeys 里每个 key 都有对应的 want(...) 接线', notWired.length === 0, notWired);

const unknownWired = wiredSet.filter((k) => !knownKeys.includes(k));
check('代码里 want(...) 用到的 key 都在 knownKeys 里（不会勾不到自己）', unknownWired.length === 0, unknownWired);

check('未知 key 会明确报错退出（不是静默全跑）',
  /E2E_ONLY 里有未知用例名/.test(text) && /process\.exit\(1\)/.test(text));

// 每条用例都要能在结论行里体现"已跳过"，否则勾选时看不出为什么没跑
const skippedInSummary = ['对话', '工具调用', '流式工具调用', '多工具', '工具历史', '防爆破', '正常登录']
  .filter((label) => !text.includes(label + '=') || !text.includes('（已跳过）'));
check('结论行覆盖全部 7 个条目（含 skipped 显示）', skippedInSummary.length === 0, skippedInSummary);

console.log('\n  声明 ' + knownKeys.length + ' 个 key，实际接线 ' + wiredSet.length + ' 个');
console.log('合计 ' + (pass + fail) + ' 项：' + pass + ' 通过，' + fail + ' 失败');
process.exit(fail ? 1 : 0);
