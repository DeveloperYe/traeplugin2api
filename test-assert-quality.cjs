// 断言质量闸门（4.5.9）：不允许「恒真断言」混进测试
//   ① 扫描器自身有单测（正/负样本）
//   ② 对全仓库的 test-*.cjs 做一次全量扫描，必须 0 命中
// 说明：本文件自身含故意写的坏样本，所以扫描时排除自己（下面的 SELF 常量）。
const fs = require('fs');
const path = require('path');
const { findTautologies } = require('./tools/assert-quality.cjs');

let pass = 0, fail = 0;
const check = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (extra === undefined ? '' : '  → ' + JSON.stringify(extra))); }
};

// ---------- ① 扫描器的正/负样本 ----------
const BAD = [
  "const x = AGENT_TYPES.every((t) => ok({ agent_type: t }));",
  "check('a', ROLES.every((r) => ok({ role: r })));",
  "check('b', cfg.value === cfg.value);",
  "check('c', list.length >= 0);",
  "check('d', true);",
  "check('e', TOOL_CHOICES.includes(TOOL_CHOICES[0]));",
];
const GOOD = [
  "check('白名单逐个放行', ['chat', 'builder'].every((t) => ok({ agent_type: t })));",
  "check('值不相等', a.value !== b.value);",
  "check('非空', list.length > 0);",
  "check('别名命中', resolveToolName('x', declared, { x: 'y' }) === 'y');",
  "const ok = Object.keys(cfg).length === 2;",
];
{
  const badHits = BAD.map((line) => findTautologies(line));
  check('坏样本每条都能被检出', badHits.every((h) => h.length === 1), badHits.map((h, i) => [i, h.length]));
  const goodHits = GOOD.map((line) => findTautologies(line));
  check('好样本一条都不误报', goodHits.every((h) => h.length === 0), GOOD.filter((_, i) => goodHits[i].length));
  check('注释行不参与扫描', findTautologies("// check('x', true)").length === 0);
  check('tautology-ok 标记可放行（必须写理由）', findTautologies("check('x', true); // tautology-ok: 这里就是要写死真").length === 0);
  const kinds = [...new Set(BAD.flatMap((l) => findTautologies(l).map((h) => h.kind)))].sort();
  check('五类模式都覆盖到', kinds.length >= 5, kinds);
}

// ---------- ② 全仓库扫描 ----------
{
  const SELF = 'test-assert-quality.cjs';      // 含故意坏样本，跳过
  const files = fs.readdirSync(__dirname).filter((f) => /^test-.*\.cjs$/.test(f) && f !== SELF).sort();
  const found = [];
  for (const f of files) {
    for (const hit of findTautologies(fs.readFileSync(path.join(__dirname, f), 'utf8'))) {
      found.push(f + ':' + hit.line + ' [' + hit.kind + '] ' + hit.why);
    }
  }
  check('全仓库 ' + files.length + ' 个测试文件里没有恒真断言', found.length === 0, found.slice(0, 6));
}

console.log('\n合计 ' + (pass + fail) + ' 项：' + pass + ' 通过，' + fail + ' 失败');
process.exit(fail ? 1 : 0);
