// 双端验证（4.5.16）：本机（Windows）与 Linux（WSL）各跑一遍全量单测 + 变异，并对比结论。
//
// 由来：第十五轮才发现「feat/linux 的网关在 Linux 上根本起不来」—— 前十四轮全在 Windows 上验，
// 跨平台可运行性一直是推理而不是证据。这个脚本把「两端都跑」做成一条命令，避免再靠手工敲 wsl。
//
// 用法：
//   node tools/verify-both.cjs                # 全量（单测 + 变异）
//   node tools/verify-both.cjs --skip-mutation
//   node tools/verify-both.cjs --distro Ubuntu2604   # 指定 WSL 发行版（默认自动探测）
//
// 退出码：两端都通过 = 0；任一失败 = 1；Linux 端不可用（没有 WSL）= 2（明确区分"没验"与"验失败"）。
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
// 子进程跑 run-tests 时带上这个标记，避免它再打印「只跑了本机」提醒（我们自己就在验双端）
const CHILD_ENV_BASE = { ...process.env, TRAE2API_VERIFYING_BOTH: '1' };

const ROOT = path.join(__dirname, '..');
const args = process.argv.slice(2);
const SKIP_MUTATION = args.includes('--skip-mutation');
const distroArg = (() => {
  const i = args.indexOf('--distro');
  return i >= 0 ? args[i + 1] : '';
})();

function run(cmd, cmdArgs, opts = {}) {
  try {
    const out = execFileSync(cmd, cmdArgs, { encoding: 'utf8', cwd: ROOT, env: CHILD_ENV_BASE, stdio: ['ignore', 'pipe', 'pipe'], ...opts });
    return { ok: true, out };
  } catch (e) {
    return { ok: false, out: String((e && (e.stdout || e.stderr)) || (e && e.message) || '') };
  }
}

// ---------- WSL 是否可用 ----------
function pickDistro() {
  if (distroArg) return distroArg;
  const r = run('wsl.exe', ['-l', '-q']);
  if (!r.ok) return '';
  // wsl -l -q 输出是 UTF-16LE，Node 按 utf8 读会带 \u0000；两种都兼容
  const text = r.out.replace(/\u0000/g, '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  return text[0] || '';
}

const distro = pickDistro();
const linuxPath = (() => {
  // D:\a\b → /mnt/d/a/b
  const norm = ROOT.replace(/\\/g, '/');
  const m = /^([A-Za-z]):\/(.*)$/.exec(norm);
  return m ? '/mnt/' + m[1].toLowerCase() + '/' + m[2] : norm;
})();

function wsl(cmd) {
  return run('wsl.exe', ['-d', distro, '-e', 'bash', '-lc', 'cd ' + linuxPath + ' && ' + cmd], { timeout: 15 * 60 * 1000 });
}

// ---------- 汇总行解析 ----------
function parseSuite(out) {
  const m = /(\d+)\s*文件\s*\/\s*(\d+)\s*例\s*\/\s*失败文件\s*(\d+)/.exec(out);
  return m ? { files: Number(m[1]), cases: Number(m[2]), bad: Number(m[3]) } : null;
}
function parseMutation(out) {
  const m = /(\d+)\/(\d+)\s*个变异被杀/.exec(out);
  return m ? { killed: Number(m[1]), total: Number(m[2]) } : null;
}

const results = {};

// ---------- 本机 ----------
{
  const suite = run(process.execPath, [path.join(ROOT, 'tools/run-tests.cjs')]);
  results.win = { suite: { ...parseSuite(suite.out), ok: suite.ok && (parseSuite(suite.out) || {}).bad === 0 } };
  if (!SKIP_MUTATION) {
    const mut = run(process.execPath, [path.join(ROOT, 'tools/mutation-check.cjs'), '--quiet']);
    const p = parseMutation(mut.out);
    results.win.mutation = { ...p, ok: mut.ok && p && p.killed === p.total };
  }
  results.win.raw = { suiteOk: suite.ok, suiteTail: (suite.out.trim().split(/\r?\n/).pop() || '') };
}

// ---------- Linux ----------
if (!distro) {
  console.log('  ⚠ 没有可用的 WSL 发行版 ⇒ Linux 端未验证（退出码 2）');
} else {
  const probe = wsl('node -v');
  if (!probe.ok) {
    console.log('  ⚠ WSL(' + distro + ') 里没有 node ⇒ Linux 端未验证（退出码 2）');
  } else {
    const suite = wsl('node tools/run-tests.cjs 2>&1 | tail -6');
    const s = parseSuite(suite.out);
    results.linux = { suite: { ...s, ok: !!s && s.bad === 0 }, node: probe.out.trim() };
    if (!SKIP_MUTATION) {
      const mut = wsl('node tools/mutation-check.cjs --quiet 2>&1 | tail -3');
      const p = parseMutation(mut.out);
      results.linux.mutation = { ...p, ok: !!p && p.killed === p.total };
    }
  }
}

// ---------- 报告 ----------
const pad = (s, n) => String(s).padEnd(n);
const fmt = (r) => (r ? (r.ok ? '✅' : '❌') : '—');
console.log('\n  == 双端验证（' + path.basename(ROOT) + '）==');
console.log('  平台      单测                                  变异');
const winS = results.win.suite;
console.log('  ' + pad('Windows', 9) + pad(winS ? winS.files + ' 文件 / ' + winS.cases + ' 例 / 失败 ' + winS.bad : '解析失败', 37) +
  (results.win.mutation ? (results.win.mutation.killed + '/' + results.win.mutation.total + ' ') + fmt(results.win.mutation) : '—'));
if (results.linux) {
  const ls = results.linux.suite;
  console.log('  ' + pad('Linux', 9) + pad(ls ? ls.files + ' 文件 / ' + ls.cases + ' 例 / 失败 ' + ls.bad : '解析失败', 37) +
    (results.linux.mutation ? (results.linux.mutation.killed + '/' + results.linux.mutation.total + ' ') + fmt(results.linux.mutation) : '—') +
    '   (node ' + results.linux.node + ', ' + distro + ')');
}

// 案例数差异是正常现象（@windows-only 在 Linux 跳过），但**失败数必须为 0**
const winOk = results.win.suite && results.win.suite.ok && (!results.win.mutation || results.win.mutation.ok);
const linuxOk = results.linux ? (results.linux.suite && results.linux.suite.ok && (!results.linux.mutation || results.linux.mutation.ok)) : null;

if (results.linux && results.win.suite && results.linux.suite) {
  const diff = results.win.suite.cases - results.linux.suite.cases;
  console.log('\n  案例数差异: Windows - Linux = ' + diff +
    (diff === 0 ? '（两端一致）' : '（应为 @windows-only 跳过的部分；若不是请查 test-files.cjs 判据）'));
}

console.log('\n  结论: Windows=' + fmt({ ok: winOk }) + '  Linux=' + (linuxOk === null ? '未验证' : fmt({ ok: linuxOk })));
if (!results.linux) process.exit(2);
process.exit(winOk && linuxOk ? 0 : 1);
