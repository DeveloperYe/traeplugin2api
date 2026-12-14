// 全量单测跑分器 —— 4.5.6，4.5.12 加 --only
//
// 用法：node tools/run-tests.cjs [目录] [--only <子串>]
//   目录默认仓库根；--only 按文件名子串过滤（对齐 tools/mutation-check.cjs），
//   全量变长后可以只跑关心的那几个，不匹配时明确报错退 1（不会静默通过）。
// 口径：跑所有 test-*.cjs，**除非**文件头注释里写了 @needs-runtime（见 tools/test-files.cjs）。
// 为什么要有这个脚本：以前「跑哪些测试」只存在于我临时写的脚本里（不进仓库），
// 于是两个人/两轮之间口径会漂；现在它是仓库的一部分，且 verify-docs 用同一套判据。
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { slowReport } = require('./timing.cjs');   // 4.5.20：慢文件报告（只提示，不改退出码）
const { pickRunnable } = require('./test-files.cjs');

// 位置参数里第一个不是 --only 的东西才算目录
const argv = process.argv.slice(2);
const onlyIdx = argv.indexOf('--only');
const only = onlyIdx >= 0 ? String(argv[onlyIdx + 1] || '') : '';
const dirArg = argv.filter((a, i) => !a.startsWith('--') && i !== onlyIdx + 1)[0];

const ROOT = dirArg ? path.resolve(dirArg) : path.join(__dirname, '..');
const all = fs.readdirSync(ROOT).filter((f) => /^test-.*\.cjs$/.test(f)).sort();
let files = pickRunnable(all.map((name) => ({ name, head: fs.readFileSync(path.join(ROOT, name), 'utf8').slice(0, 600) })));
if (only) {
  const matched = files.filter((f) => f.includes(only));
  if (!matched.length) {
    console.log('  ⚠ --only "' + only + '" 没匹配到任何测试（可跑 ' + files.length + ' 个）');
    process.exit(1);
  }
  files = matched;
}

// 4.5.19：变异在跑时会原地改 lib/tools 的文件 —— 此时跑单测会读到改坏的 helper，结果不可信。
// 被占用就退 3（与"通过 0 / 失败 1"区分），并明确告诉用户为什么。
try {
  const lockMod = require('./run-lock.cjs');
  const lf = lockMod.lockPath(ROOT);
  const v = lockMod.judgeLock({ lock: lockMod.readLock(lf), now: Date.now(), pidAlive: lockMod.pidAlive });
  if (v.busy) {
    console.log('  ⚠ 变异任务正在跑（' + v.reason + '），此时单测结果不可信');
    if (v.hint) console.log('    ' + v.hint);
    else console.log('    等它跑完再跑单测；若确认是残留锁，删掉 data/.run.lock');
    process.exit(3);
  }
} catch { /* 锁模块缺失时按老行为继续 */ }

let total = 0;
let bad = 0;
const per = {};
const timings = [];
for (const f of files) {
  let out = '';
  let code = 0;
  const t0 = Date.now();
  try {
    out = execFileSync(process.execPath, [f], { encoding: 'utf8', cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (e) {
    out = String((e && (e.stdout || e.stderr)) || '');
    code = (e && e.status) || 1;
  }
  const m = out.match(/合计\s*(\d+)(?:\s*\/\s*(\d+))?/);
  const n = m ? Number(m[2] || m[1]) : 0;
  per[f] = n;
  timings.push({ file: f, ms: Date.now() - t0 });
  total += n;
  const failed = /(\d+)\s*失败/.exec(out);
  if (code || (failed && Number(failed[1]))) {
    bad++;
    console.log('  ✗ ' + f);
    out.split(/\r?\n/).filter((l) => l.includes('✗')).slice(0, 3).forEach((l) => console.log('     ' + l.trim()));
  }
}
const skipped = all.filter((f) => !files.includes(f));
// 4.5.12：--only 过滤掉的不能说成「带 @needs-runtime」，否则日志会误导（两种跳过原因要分开报）
// 4.5.15：再加一种 —— 非 Windows 上被 @windows-only 跳过的（如 icacls 那类测试）
const skippedWinOnly = skipped.filter((f) => {
  const head = fs.readFileSync(path.join(ROOT, f), 'utf8').slice(0, 600);
  return /@windows-only/.test(head) && process.platform !== 'win32';
});
const skippedRuntime = skipped.filter((f) => !skippedWinOnly.includes(f));
const parts = [];
if (only) parts.push('--only "' + only + '" 过滤掉 ' + skipped.length + ' 个');
else {
  if (skippedRuntime.length) parts.push('跳过 ' + skippedRuntime.length + ' 个带 @needs-runtime');
  if (skippedWinOnly.length) parts.push('跳过 ' + skippedWinOnly.length + ' 个 @windows-only（当前平台非 Windows）');
}
const note = parts.length ? '（' + parts.join('；') + '）' : '';
console.log('  ' + files.length + ' 文件 / ' + total + ' 例 / 失败文件 ' + bad + note);
// 4.5.20：慢文件报告（第十九轮教训：偶发红的那次，它很可能就是最慢的一个，但没人看得见）
const slow = slowReport(timings);
if (slow) console.log('  ' + slow);
for (const k of ['test-p2-features.cjs', 'test-parse-sse.cjs', 'test-doc-parse.cjs', 'test-mutation-manifest.cjs']) {
  if (per[k] !== undefined) console.log('    ' + k + ' = ' + per[k]);
}
// 4.5.17：本机绿 ≠ 双端绿。第十五轮就因为「只在本机验」而漏掉 feat/linux 起不来。
//   · 由 verify-both / verify-release 调起时（TRAE2API_VERIFYING_BOTH=1）不打印；
//   · 仓库模式 + Windows 上单独跑时，明确提示发版前必须跑发布闸门。
const IN_REPO = fs.existsSync(path.join(ROOT, '.git'));
const VERIFYING_BOTH = process.env.TRAE2API_VERIFYING_BOTH === '1';
if (IN_REPO && process.platform === 'win32' && !VERIFYING_BOTH) {
  console.log('  ⚠ 只跑了本机（Windows）。发版前请跑: node tools/verify-release.cjs（含 Linux 端）');
}

process.exit(bad ? 1 : 0);
