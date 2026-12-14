// 覆盖闸门（2026-12-01 审计产物）：lib 下每个模块都必须
//   ① 被至少一个测试引用  ② 登记在 deploy/check-version.cjs  ③ 被 server.cjs 或其它 lib 真正 require
// 由来：审计发现 check-version 的清单是硬编码的，新模块可以静默无测试（lib/attachments.cjs 就是这么漏的）。
// 4.5.7：把 cwd 固定到本测试所在目录 —— 这些测试用相对路径读 server.cjs / README.md 等仓库文件，
// 以前只在「从仓库根启动」时才对；现在从任何目录启动结果都一样。
process.chdir(__dirname);
const fs = require('fs');
const path = require('path');

let pass = 0, fail = 0;
const check = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (extra === undefined ? '' : '  → ' + JSON.stringify(extra))); }
};

const libDir = 'lib';
const libs = fs.readdirSync(libDir).filter((f) => f.endsWith('.cjs')).sort();
const tests = fs.readdirSync('.').filter((f) => /^test-.*\.cjs$/.test(f)).sort();
const testSrc = new Map(tests.map((f) => [f, fs.readFileSync(f, 'utf8')]));
const allTestText = [...testSrc.values()].join('\n');
const checkVersion = fs.readFileSync('deploy/check-version.cjs', 'utf8');
const server = fs.readFileSync('server.cjs', 'utf8');

check('lib 目录至少有 20 个模块（防止误清空）', libs.length >= 20, libs.length);
check('测试文件至少 30 个（防止误删）', tests.length >= 30, tests.length);

// ---------- ① 每个模块都被某测试引用 ----------
{
  const unref = libs.filter((f) => {
    const base = f.replace(/\.cjs$/, '');
    return !allTestText.includes(base + '.cjs') && !allTestText.includes("'" + base + "'") && !allTestText.includes('"' + base + '"');
  });
  check('lib 下每个模块都被至少一个测试引用', unref.length === 0, unref);
}

// ---------- ② 每个模块都登记在 check-version ----------
{
  const unlisted = libs.filter((f) => !checkVersion.includes('"lib/' + f + '"'));
  check('lib 下每个模块都登记在 deploy/check-version.cjs', unlisted.length === 0, unlisted);
}

// ---------- ③ 每个模块都被真正 require（不是孤儿文件） ----------
{
  const libTexts = libs.map((f) => fs.readFileSync(path.join(libDir, f), 'utf8')).join('\n');
  const orphans = libs.filter((f) => {
    // require 写法是 ./lib/<name>.cjs，所以按 "lib/<name>.cjs" 判，别按裸文件名
    // server 里是 ./lib/<name>.cjs；lib 之间是 ./<name>.cjs
    const inServer = server.includes('lib/' + f);
    const inLibs = libTexts.includes("'./" + f + "'") || libTexts.includes('"./' + f + '"') || libTexts.includes('lib/' + f);
    return !inServer && !inLibs;
  });
  check('没有孤儿 lib 模块（都被 server 或其它 lib require）', orphans.length === 0, orphans);
}

// ---------- ④ 每个模块都导出东西 ----------
{
  const noExports = libs.filter((f) => {
    const s = fs.readFileSync(path.join(libDir, f), 'utf8');
    return !/module\.exports\s*=/.test(s);
  });
  check('每个 lib 模块都有 module.exports', noExports.length === 0, noExports);
}

// ---------- ⑤ 反向：测试里引用的 lib 模块必须真实存在 ----------
{
  const bad = [];
  for (const [f, s] of testSrc) {
    for (const m of s.matchAll(/require\(['"][^'"]*lib\/([a-z0-9-]+)(?:\.cjs)?['"]\)/gi)) {
      if (!libs.includes(m[1] + '.cjs')) bad.push(f + ' → lib/' + m[1]);
    }
  }
  check('测试引用的 lib 模块都真实存在', bad.length === 0, bad);
}

// ---------- ⑥ 每个 lib 模块在 server.cjs 里有对应的能力登记？ ----------
{
  // 只要求「模块名在 check-version 里出现」这一条已经覆盖部署校验，这里再钉住状态词表一致性
  const meta = fs.readFileSync(path.join(libDir, 'stream-meta.cjs'), 'utf8');
  const statusBlock = meta.slice(meta.indexOf('const STATUS'), meta.indexOf('};', meta.indexOf('const STATUS')));
  const statuses = [...statusBlock.matchAll(/:\s*'([a-z_]+)'/g)].map((m) => m[1]);
  check('stream-meta 的状态词表非空（≥12）', statuses.length >= 12, statuses.length);

  const statusMap = fs.readFileSync(path.join(libDir, 'status-map.cjs'), 'utf8');
  const produced = [...statusMap.matchAll(/'(upstream_[a-z]+|idle_timeout|timeout|truncated_[a-z]+|tool_calls|undeclared_tool|call_position_violation|empty_content|ok|client_gone|reasoning_aborted|agent_offline)'/g)].map((m) => m[1]);
  const unknown = [...new Set(produced)].filter((s) => !statuses.includes(s));
  check('status-map 只会产出 STATUS 里有的状态', unknown.length === 0, unknown);
}

// ---------- ⑦ 新测试文件都进了 README 用例表（仅 git 检出仓库严格检查）----------
{
  const isRepo = fs.existsSync('.git');
  if (!isRepo) {
    console.log('  ⊘ 每个测试文件都在 README 第 7 节用例表里（部分部署目录跳过：本地可能只装子集）');
    pass++;
  } else {
    const readme = fs.readFileSync('README.md', 'utf8');
    // 只对 git 跟踪的文件提要求：部署目录里残留的手工探针不该被当成本套件的一部分
    let tracked = tests;
    try {
      const out = require('child_process').execFileSync('git', ['ls-files'], { encoding: 'utf8' });
      const set = new Set(out.split('\n'));
      tracked = tests.filter((f) => set.has(f));
    } catch {}
    const missingInReadme = tracked.filter((f) => !readme.includes(f));
    check('每个（git 跟踪的）测试文件都在 README 第 7 节用例表里', missingInReadme.length === 0, missingInReadme);
  }
}

console.log('\n合计 ' + (pass + fail) + ' 项：' + pass + ' 通过，' + fail + ' 失败');
process.exit(fail ? 1 : 0);
