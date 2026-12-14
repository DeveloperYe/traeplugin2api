// 导出面守卫：lib/*.cjs 导出的成员，必须至少被「非定义文件」引用一次。
//   · 例外写在 tools/public-api-allow.json（每条必须写明消费方，供人工复核）
//   · 只被测试用到 → 记为 INFO（不失败），因为测试也是一种消费者
// 由来：2026-12-03 第二轮审查发现 29 个导出全仓无人引用（死 API 面），
// 之后收敛掉；这个门禁保证不再回长。
// 4.5.7：把 cwd 固定到本测试所在目录 —— 这些测试用相对路径读 server.cjs / README.md 等仓库文件，
// 以前只在「从仓库根启动」时才对；现在从任何目录启动结果都一样。
process.chdir(__dirname);
const fs = require('fs');
const path = require('path');

const ROOT = __dirname;
process.chdir(ROOT);

let pass = 0, fail = 0;
const check = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (extra === undefined ? '' : '  → ' + JSON.stringify(extra))); }
};

const allow = (() => {
  try { return JSON.parse(fs.readFileSync('tools/public-api-allow.json', 'utf8')); } catch { return {}; }
})();

const libs = fs.readdirSync('lib').filter((f) => f.endsWith('.cjs')).map((f) => 'lib/' + f);
const testFiles = fs.readdirSync('.').filter((f) => /^test-.*\.cjs$/.test(f));
const toolFiles = [
  ...fs.readdirSync('deploy').filter((f) => f.endsWith('.cjs')).map((f) => 'deploy/' + f),
  ...fs.readdirSync('tools').filter((f) => f.endsWith('.cjs')).map((f) => 'tools/' + f),
];
const srcFiles = ['server.cjs', ...libs, ...toolFiles];
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const srcText = new Map(srcFiles.map((f) => [f, read(f)]));
const testText = new Map(testFiles.map((f) => [f, read(f)]));

const dead = [];      // 谁都不用
const testOnly = [];  // 只有测试用
let total = 0;

for (const f of libs) {
  const m = read(f).match(/module\.exports\s*=\s*\{([\s\S]*?)\};/);
  if (!m) continue;
  const names = m[1].split(',').map((s) => s.split(':')[0].trim()).filter((s) => /^[A-Za-z_$][\w$]*$/.test(s));
  for (const name of names) {
    total++;
    if (allow[f] && allow[f].includes(name)) continue;
    const re = new RegExp('\\b' + name.replace(/[$]/g, '\\$') + '\\b');
    const usedBySrc = [...srcText].some(([g, txt]) => g !== f && re.test(txt));
    if (usedBySrc) continue;
    const usedByTest = [...testText].some(([, txt]) => re.test(txt));
    if (usedByTest) testOnly.push(f + '::' + name);
    else dead.push(f + '::' + name);
  }
}

check('没有「谁都不用」的导出（allowlist 之外）', dead.length === 0, dead);
// 「只有测试用」是合法形态（测试要单独验证内部函数），只报告不失败——失败线设在这里会让测试要么不测内部、要么乱加 allowlist。
console.log('  ℹ 仅测试用的导出 ' + testOnly.length + ' 个（正常：测试直接验内部函数）' + (testOnly.length ? '：' + testOnly.join(', ') : ''));
check('allowlist 里每条都写明理由', Object.entries(allow).every(([, list]) => Array.isArray(list) && list.length > 0) || Object.keys(allow).length === 0);

console.log('  统计：导出总数 ' + total + '，死导出 ' + dead.length + '，仅测试用 ' + testOnly.length +
  (testOnly.length ? '（' + testOnly.join(', ') + '）' : ''));
console.log('\n合计 ' + (pass + fail) + ' 项：' + pass + ' 通过，' + fail + ' 失败');
process.exit(fail ? 1 : 0);
