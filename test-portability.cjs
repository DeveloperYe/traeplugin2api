// 可移植性闸门（4.5.14，4.5.15 扩到 lib+server 并加"间接绝对路径 require"）
//   ① 扫描器自带正负样本（含"作为数据的 Windows 路径不应被报警"）
//   ② 对 测试 + lib + server.cjs 做扫描，必须 0 命中（例外须标 portability-ok: 理由）
// 目标：`feat/linux` 分支上测试与网关都能跑；换机器 clone 也能跑。
const fs = require('fs');
const path = require('path');
const { findPortabilityIssues, findIndirectAbsoluteRequires } = require('./tools/portability.cjs');

const ROOT = __dirname;
let pass = 0, fail = 0;
const check = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (extra === undefined ? '' : '  → ' + JSON.stringify(extra))); }
};

// ---------- ① 正/负样本 ----------
{
  const BAD = [
    ['require-abs', 'const x = require("D:/Users/Administrator/proj/a.cjs");'],
    ['require-abs', "const y = require('C:\\\\proj\\\\b.cjs');"],
    ['fs-abs', 'const t = fs.readFileSync("C:\\\\Windows\\\\win.ini", "utf8");'],
    ['win-only-cmd', 'execFileSync("powershell", ["-Command", "Get-Process"]);'],
    ['win-only-cmd', 'execFileSync("cmd.exe", ["/c", "start-trae2api.cmd"]);'],
    ['win-env-var', 'const home = process.env.USERPROFILE;'],
  ];
  for (const [kind, line] of BAD) {
    const hits = findPortabilityIssues(line, 't.cjs');
    check('检出 ' + kind + '：' + line.slice(0, 42), hits.length === 1 && hits[0].kind === kind, hits);
  }

  const GOOD = [
    // 作为「被测数据」出现的 Windows 路径：正当用法，不该报警
    'const r = parseCalls(\'CALL read {"path":"D:\\\\code\\\\main.py"}\');',
    'assert.strictEqual(isHeadlessShell("D:\\\\b\\\\chrome-headless-shell.exe"), true);',
    '// require("D:/x.cjs") 写在注释里不算',
    'const p = path.join(__dirname, "lib", "models.cjs");',
    'const tmp = os.tmpdir();',
  ];
  for (const line of GOOD) {
    const hits = findPortabilityIssues(line, 't.cjs');
    check('不误报：' + line.slice(0, 42), hits.length === 0, hits);
  }

  check('portability-ok 豁免可放行', findPortabilityIssues('require("D:/x.cjs"); // portability-ok: 这条就是要验绝对路径', 't.cjs').length === 0);
  check('上一行标记也能放行', findPortabilityIssues('// portability-ok: 理由\nrequire("D:/x.cjs");', 't.cjs').length === 0);
  check('空输入不炸', findPortabilityIssues('', 't.cjs').length === 0 && findPortabilityIssues(null).length === 0);
}

// ---------- ①b 间接绝对路径 require（4.5.15：test-creds-acl 就是这么漏过去的）----------
{
  const bad = [
    'const REPO = "D:/Users/Administrator/work/repo";',
    'const credsMod = require(REPO + "/lib/creds.cjs");',
  ].join('\n');
  const hits = findIndirectAbsoluteRequires(bad, 't.cjs');
  check('间接绝对路径 require 能被抓到', hits.length === 1 && hits[0].kind === 'require-abs-indirect', hits);

  const good = [
    'const EDGE = "C:\\\\Program Files (x86)\\\\Microsoft\\\\Edge\\\\Application\\\\msedge.exe";',
    'const args = launchArgs({ exe: EDGE, port: 9333 });',
  ].join('\n');
  check('绝对路径只作为被测数据 → 不误报', findIndirectAbsoluteRequires(good, 't.cjs').length === 0);

  check('相对路径常量不误报',
    findIndirectAbsoluteRequires('const LIB = "./lib";\nconst m = require(LIB + "/creds.cjs");', 't.cjs').length === 0);
}

// ---------- ② 全仓扫描：测试 + 产品模块（4.5.15 扩到 lib/ 与 server.cjs）----------
// 为什么扩到 lib/server：`feat/linux` 分支要整包跑在 Linux 上，lib 里一句
// `path.join(process.env.APPDATA, …)` 就能让网关起不来（4.5.15 真修了一个）。
// 允许 Windows 专属代码存在，但**必须显式标 portability-ok 并写理由** —— 这样新增的是"被审查过的一次性例外"，
// 而不是"悄悄进来一个只有 Windows 能跑的分支"。
{
  const SELF = 'test-portability.cjs';    // 含故意坏样本，跳过
  const scopes = [
    ...fs.readdirSync(ROOT).filter((f) => /^test-.*\.cjs$/.test(f) && f !== SELF).sort(),
    'server.cjs',
    ...fs.readdirSync(path.join(ROOT, 'lib')).filter((f) => f.endsWith('.cjs')).map((f) => 'lib/' + f).sort(),
  ];
  const found = [];
  for (const f of scopes) {
    const abs = path.join(ROOT, f);
    if (!fs.existsSync(abs)) continue;
    for (const hit of findPortabilityIssues(fs.readFileSync(abs, 'utf8'), f)) {
      found.push(hit.file + ':' + hit.line + ' [' + hit.kind + '] ' + hit.text);
    }
    // 间接写法（const REPO = "D:/…"; require(REPO + "/lib/x.cjs")）也要一起扫
    for (const hit of findIndirectAbsoluteRequires(fs.readFileSync(abs, 'utf8'), f)) {
      found.push(hit.file + ':' + hit.line + ' [' + hit.kind + '] ' + hit.text);
    }
  }
  check('测试 + lib + server.cjs 共 ' + scopes.length + ' 个文件没有未标记的平台假设', found.length === 0, found.slice(0, 6));
}

// ---------- ③ 平台加载：没有 Windows 环境变量时 lib 必须能 require（见 test-platform-load.cjs）----------
// 两者互补：静态扫描看得见"写了什么"，加载测试看得见"真的会不会炸"。

console.log('\n合计 ' + (pass + fail) + ' 项：' + pass + ' 通过，' + fail + ' 失败');
process.exit(fail ? 1 : 0);
