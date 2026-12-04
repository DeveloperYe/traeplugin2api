// 变异清单自检（4.5.6）：不跑变异，只验证清单没腐烂
//   · 每条的 helper / test 文件都存在
//   · from 锚点在该文件里恰好出现一次（漂了就会静默跳过 → 表里红）
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname);
process.chdir(ROOT);
let pass = 0, fail = 0;
const check = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (extra === undefined ? '' : '  → ' + JSON.stringify(extra))); }
};

const { stripJsonc } = require('./lib/trae.cjs');
const cases = JSON.parse(stripJsonc(fs.readFileSync('tools/mutation-cases.json', 'utf8')));   // 清单带注释，按 JSONC 读
check('清单非空且每条字段齐全', Array.isArray(cases) && cases.length > 0 &&
  cases.every((c) => c.name && c.helper && c.test && c.from && c.to), cases.length);

const names = cases.map((c) => c.name);
check('name 不重复', new Set(names).size === names.length, names);

const problems = [];
for (const c of cases) {
  if (!fs.existsSync(c.helper)) { problems.push(c.name + '：helper 不存在 ' + c.helper); continue; }
  if (!fs.existsSync(c.test)) { problems.push(c.name + '：test 不存在 ' + c.test); continue; }
  const src = fs.readFileSync(c.helper, 'utf8');
  const hits = src.split(c.from).length - 1;
  if (hits !== 1) problems.push(c.name + '：锚点在 ' + c.helper + ' 里出现 ' + hits + ' 次（必须恰好 1 次）');
  // 4.5.11：判据从「变异后的片段不许在文件里出现」改成「替换后文本必须真的变了」。
  //   原来的写法会误报：像 `if (started(res)) {` 这种片段在文件里本来就还有另一处，
  //   但变异仍然只改锚点那一处、并且确实改变了行为。
  const mutated = src.split(c.from).join(c.to);
  if (mutated === src) problems.push(c.name + '：替换后文本没变化（变异无意义）');
  // 变异只许落在纯函数模块里，不许改生产入口 server.cjs
  if (!/^(tools|lib)\//.test(c.helper)) problems.push(c.name + '：helper 必须在 tools/ 或 lib/ 下（不许改生产代码）');
// 4.5.21：这条已撤销 —— 4.5.7 起 mutation-check 是「原地改 + 立刻恢复」，不再把 helper 拷到临时目录，
//   所以"有本地依赖"不再影响变异执行。保留原来的判据会造成误伤：刚给 status-map 引入
//   lib/upstream-error.cjs 之后，它的 8 条变异全被判成"无法单独拷出"。
// if (/require\(\s*['"]\.\//.test(src)) problems.push(c.name + '：' + c.helper + ' 有其他本地依赖，变异体无法单独拷出');
}
check('每条变异体的锚点/目标都有效', problems.length === 0, problems);

console.log('\n合计 ' + (pass + fail) + ' 项：' + pass + ' 通过，' + fail + ' 失败');
process.exit(fail ? 1 : 0);
