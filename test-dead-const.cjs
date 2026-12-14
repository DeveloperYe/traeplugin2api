// 死常量闸门（4.5.10）：顶层大写常量必须真的被用到
//   ① 扫描器自身有正/负样本单测
//   ② 对 lib/ + server.cjs + tools/ + deploy/ 做全量扫描，必须 0 命中
const fs = require('fs');
const path = require('path');
const { findUnusedTopConsts } = require('./tools/dead-const.cjs');

const ROOT = __dirname;
let pass = 0, fail = 0;
const check = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (extra === undefined ? '' : '  → ' + JSON.stringify(extra))); }
};

// ---------- ① 扫描器样本 ----------
{
  const dead = findUnusedTopConsts([{ file: 'a.cjs', text: "const UNUSED_LIST = ['x'];\nfunction f() { return 1; }\n" }]);
  check('只在定义处出现 → 判为未使用', dead.length === 1 && dead[0].name === 'UNUSED_LIST', dead);

  const used = findUnusedTopConsts([{ file: 'a.cjs', text: "const USED = ['x'];\nfunction f() { return USED; }\n" }]);
  check('本文件内被使用 → 不算', used.length === 0, used);

  const crossFile = findUnusedTopConsts([
    { file: 'a.cjs', text: "const SHARED = 1;\n" },
    { file: 'b.cjs', text: 'console.log(SHARED);\n' },
  ]);
  check('被别的文件引用 → 不算', crossFile.length === 0, crossFile);

  const exported = findUnusedTopConsts([{ file: 'a.cjs', text: "const EXPORTED = 1;\nmodule.exports = { EXPORTED };\n" }]);
  check('被 module.exports 导出 → 不算', exported.length === 0, exported);

  const commentOnly = findUnusedTopConsts([{ file: 'a.cjs', text: "const ONLY_IN_COMMENT = 1;\n// ONLY_IN_COMMENT 用不到\n" }]);
  check('只在注释里被提到 → 仍算未使用', commentOnly.length === 1, commentOnly);

  const marked = findUnusedTopConsts([{ file: 'a.cjs', text: "const KEEP = 1; // dead-const-ok: 留作文档示例\n" }]);
  check('dead-const-ok 可豁免（必须写理由）', marked.length === 0, marked);

  const lowercase = findUnusedTopConsts([{ file: 'a.cjs', text: 'const localVar = 1;\n' }]);
  check('小写/局部常量不参与（只查顶格大写）', lowercase.length === 0, lowercase);

  const indented = findUnusedTopConsts([{ file: 'a.cjs', text: 'function f() {\n  const INNER = 1;\n  return 2;\n}\n' }]);
  check('函数内缩进的常量不参与', indented.length === 0, indented);

  const noNewline = findUnusedTopConsts([{ file: 'a.cjs', text: 'const ABC = 1;' }]);
  check('单行文件也能判（无结尾换行）', noNewline.length === 1, noNewline);
}

// ---------- ② 全仓库扫描 ----------
{
  const targets = [];
  const addDir = (dir) => {
    const abs = path.join(ROOT, dir);
    if (!fs.existsSync(abs)) return;
    for (const f of fs.readdirSync(abs)) if (/\.cjs$/.test(f)) targets.push(path.join(dir, f));
  };
  addDir('lib');
  addDir('tools');
  addDir('deploy');
  targets.push('server.cjs');

  const sources = targets
    .filter((f) => fs.existsSync(path.join(ROOT, f)))
    .map((f) => ({ file: f, text: fs.readFileSync(path.join(ROOT, f), 'utf8') }));
  const dead = findUnusedTopConsts(sources);
  check('仓库 ' + sources.length + ' 个源文件里没有未引用的顶层常量', dead.length === 0, dead);
}

console.log('\n合计 ' + (pass + fail) + ' 项：' + pass + ' 通过，' + fail + ' 失败');
process.exit(fail ? 1 : 0);
