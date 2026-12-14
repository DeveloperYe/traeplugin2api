// 变异覆盖 backlog 一致性闸门（4.5.13）
//   ① 从 tools/mutation-backlog.md 里解析出"当前缺口"表格列出的模块
//   ② 与「可变异（无本地依赖）但清单里没有变异体」的真实集合比对，必须完全一致
// 目的：让"还剩哪些模块没变异覆盖"成为可核对的清单，而不是每轮口头记。
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname);
process.chdir(ROOT);
const { stripJsonc } = require('./lib/trae.cjs');

let pass = 0, fail = 0;
const check = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (extra === undefined ? '' : '  → ' + JSON.stringify(extra))); }
};

// ---------- 解析 backlog ----------
const mdPath = path.join(ROOT, 'tools/mutation-backlog.md');
const md = fs.readFileSync(mdPath, 'utf8');
// 只取「## 当前缺口」到下一个二级标题之间的表格
const secStart = md.indexOf('## 当前缺口');
const secEnd = md.indexOf('\n## ', secStart + 3);
const section = secStart < 0 ? '' : md.slice(secStart, secEnd < 0 ? undefined : secEnd);
const listed = [...section.matchAll(/^\|\s*`?(lib\/[\w.-]+\.cjs)`?\s*\|/gm)].map((m) => m[1]);
check('backlog 能解析出模块列表', listed.length > 0, listed.length);
check('backlog 里没有重复模块', new Set(listed).size === listed.length, listed);

// ---------- 真实缺口 ----------
const cases = JSON.parse(stripJsonc(fs.readFileSync(path.join(ROOT, 'tools/mutation-cases.json'), 'utf8')));
const covered = new Set(cases.map((c) => c.helper));
const libs = fs.readdirSync(path.join(ROOT, 'lib')).filter((f) => f.endsWith('.cjs')).map((f) => 'lib/' + f);
const mutable = libs.filter((f) => !/require\(\s*['"]\.\//.test(fs.readFileSync(path.join(ROOT, f), 'utf8')));
const gap = mutable.filter((f) => !covered.has(f)).sort();

// ---------- 比对 ----------
const listedSorted = [...listed].sort();
check('backlog 恰好列出全部未覆盖模块', JSON.stringify(listedSorted) === JSON.stringify(gap),
  { backlog: listedSorted, 实际缺口: gap });

// 反向：清单里有的模块必须真的还有变异体（防止"补了却没删行"）
const staleInCases = cases.filter((c) => listed.includes(c.helper)).map((c) => c.helper);
check('backlog 里的模块确实都还没有变异体', staleInCases.length === 0, staleInCases);

console.log('\n  可变异模块 ' + mutable.length + ' 个；已覆盖 ' + (mutable.length - gap.length) + '；缺口 ' + gap.length + '（与 backlog 一致）');
console.log('合计 ' + (pass + fail) + ' 项：' + pass + ' 通过，' + fail + ' 失败');
process.exit(fail ? 1 : 0);
