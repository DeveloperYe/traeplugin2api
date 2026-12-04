// 发布闸门（4.5.17）：一次跑完所有必过项，任何一步失败就不许推。
//
// 由来：第十五轮才发现「feat/linux 在 Linux 上起不来」，而当时本机单测是绿的 ——
// 因为「只在本机绿」这种状态没有任何东西能拦住。于是把"本机 + Linux 双端"变成发布前的必经步骤，
// 并且**默认就包含 Linux**：想跳过必须显式 --skip-linux，且会被打上醒目的免责标记（退出码 3）。
//
// 用法：
//   node tools/verify-release.cjs              # 全量（推荐，推代码前跑这条）
//   node tools/verify-release.cjs --skip-linux # 只跑本机（不推荐，退出码 3）
//   node tools/verify-release.cjs --fast       # 跳过变异（改文档/注释时用，仍跑双端单测）
//   node tools/verify-release.cjs --only lock   # 只跑名字含 "lock" 的静态闸门（改文档/局部时省时间）
//
// 退出码：0 全过；1 有失败；3 跳过了 Linux（不算通过，但也不算失败——刻意区分）。
//
// 4.5.18：通过时写 data/release-gate.json（不入库），push 脚本读它决定放不放行 ——
// 这样"忘了跑闸门"不再能靠记性避免（判据在 lib/release-gate.cjs，有 15 例单测）。
const fs = require('fs');
const { buildStamp } = require('./release-gate.cjs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const argv = process.argv.slice(2);
const SKIP_LINUX = argv.includes('--skip-linux');
const FAST = argv.includes('--fast');
const onlyIdx = argv.indexOf('--only');
const ONLY = onlyIdx >= 0 ? String(argv[onlyIdx + 1] || '') : '';   // 4.5.19：只跑名字含该子串的静态闸门

const NL = process.platform === 'win32' ? '\r\n' : '\n';

function runStep(label, args, { allowFailNoisy = false } = {}) {
  const started = Date.now();
  let ok = true;
  let out = '';
  let code = 0;                       // 4.5.19：3 = 被占用（不是失败），单独标出来
  try {
    out = execFileSync(process.execPath, args, { encoding: 'utf8', cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (e) {
    ok = false;
    code = (e && e.status) || 0;
    out = String((e && (e.stdout || e.stderr)) || (e && e.message) || '');
  }
  const ms = Date.now() - started;
  const tail = out.trim().split(/\r?\n/).filter(Boolean).pop() || '';
  const busy = code === 3;            // 3 = 被占用（不是失败）
  const mark = ok ? '✅' : (busy ? '🚫' : (allowFailNoisy ? '⚠️ ' : '❌'));
  console.log('  ' + mark + ' ' + label.padEnd(30) + (ms / 1000).toFixed(1) + 's  ' + tail.slice(0, 90));
  if (!ok) {
    out.trim().split(/\r?\n/).filter((l) => /✗|❌|Error|未包含|不一致/.test(l)).slice(0, 6)
      .forEach((l) => console.log('        ' + l.trim().slice(0, 150)));
  }
  return { label, ok, ms, out, code };
}

console.log('== 发布闸门（' + path.basename(ROOT) + '）==');
const steps = [];

// ① 版本/文档一致性（改文档最容易漏这两步）
steps.push(runStep('check-version（226+ 项清单）', [path.join(ROOT, 'deploy/check-version.cjs'), '--dir', ROOT]));
steps.push(runStep('verify-docs（8 项文档校对）', [path.join(ROOT, 'tools/verify-docs.cjs')]));

// ② 静态闸门（都很快，失败信息也最直接）
const GATES = ['test-mutation-manifest.cjs', 'test-mutation-backlog.cjs', 'test-assert-quality.cjs',
  'test-dead-const.cjs', 'test-portability.cjs', 'test-platform-load.cjs', 'test-e2e-keys.cjs',
  'test-test-files.cjs', 'test-creds-pure.cjs', 'test-release-gate.cjs', 'test-run-lock.cjs',
  'test-doc-parse.cjs', 'test-parse-sse.cjs', 'test-addon-resolve.cjs'];
const gatesToRun = ONLY ? GATES.filter((t) => t.includes(ONLY)) : GATES;
if (ONLY && !gatesToRun.length) {
  console.log('  ⚠ --only "' + ONLY + '" 没匹配到任何静态闸门（可选：' + GATES.join(', ') + '）');
  process.exit(1);
}
for (const t of gatesToRun) {
  steps.push(runStep('静态闸门 ' + t.replace('test-', '').replace('.cjs', ''), [path.join(ROOT, t)]));
}

// ③ 双端单测 + 变异（核心）
if (SKIP_LINUX) {
  steps.push(runStep('双端单测（跳过 Linux）', [path.join(ROOT, 'tools/run-tests.cjs')]));
  if (!FAST) steps.push(runStep('变异（本机）', [path.join(ROOT, 'tools/mutation-check.cjs'), '--quiet']));
  console.log('\n  ⚠️  本次跳过了 Linux 端 —— 这只证明"本机能跑"，不证明 feat/linux 能跑。');
} else {
  steps.push(runStep('双端单测 + 变异', [path.join(ROOT, 'tools/verify-both.cjs')].concat(FAST ? ['--skip-mutation'] : [])));
}

const failed = steps.filter((s) => !s.ok);
const totalS = (steps.reduce((a, s) => a + s.ms, 0) / 1000).toFixed(0);
console.log('\n  ' + steps.length + ' 步，总耗时 ' + totalS + 's，失败 ' + failed.length);
if (failed.length) {
  console.log('  失败项: ' + failed.map((f) => f.label).join('、'));
  const busyOnes = failed.filter((f) => f.code === 3);
  if (busyOnes.length) {
    console.log('  其中 ' + busyOnes.length + ' 项是「被占用」（退出码 3），不是失败：' + busyOnes.map((f) => f.label).join('、'));
    console.log('  等变异任务跑完再重试；若确认是残留锁，删掉 data/.run.lock');
  }
  process.exit(1);
}
if (SKIP_LINUX) {
  console.log('  结论: 本机全过，但**没有验证 Linux 端**（退出码 3，别把它当通过）');
  process.exit(3);
}
// 4.5.18：写发布凭据。数字全部从 verify-both / run-tests 的**实际输出**解析，不写占位值。
try {
  const { execFileSync: ex } = require('child_process');
  const head = ex('git', ['rev-parse', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).trim();
  const branch = ex('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).trim();
  const bothStep = steps.find((x) => x.label.indexOf('双端单测') >= 0);
  const bothOut = bothStep ? String(bothStep.out || '') : '';
  // verify-both 的输出形如：Windows  64 文件 / 1482 例 / 失败 0   91/91 ✅
  const lineOf = (name) => (bothOut.split(/\r?\n/).find((l) => l.indexOf(name) >= 0) || '');
  const parseLine = (line) => {
    const m = /(\d+)\s*文件\s*\/\s*(\d+)\s*例\s*\/\s*失败\s*(\d+)/.exec(line);
    const k = /(\d+)\/(\d+)/.exec(line);
    return {
      files: m ? Number(m[1]) : 0, cases: m ? Number(m[2]) : 0,
      ok: !!m && Number(m[3]) === 0,
      killed: k ? Number(k[1]) : null, total: k ? Number(k[2]) : null,
    };
  };
  const winLine = parseLine(lineOf('Windows'));
  const linLine = parseLine(lineOf('Linux'));
  // SKIP_LINUX 时只跑了本机：Linux 记 ok=false（凭据就不该被 push 认）
  const stamp = buildStamp({
    head, branch, now: Date.now(), fast: FAST && !SKIP_LINUX, only: ONLY,
    windows: { files: winLine.files, cases: winLine.cases, ok: winLine.ok },
    linux: SKIP_LINUX ? { files: 0, cases: 0, ok: false } : { files: linLine.files, cases: linLine.cases, ok: linLine.ok },
    mutation: (FAST || !winLine.total) ? null
      : { killed: winLine.killed, total: winLine.total, ok: winLine.killed === winLine.total },
  });
  const outDir = require('path').join(ROOT, 'data');
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(require('path').join(outDir, 'release-gate.json'), JSON.stringify(stamp, null, 2), 'utf8');
  console.log('  已写发布凭据: data/release-gate.json（HEAD ' + stamp.head + '，分支 ' + branch +
    '，Windows ' + stamp.windows.cases + ' 例，Linux ' + stamp.linux.cases + ' 例' +
    (stamp.mutation ? '，变异 ' + stamp.mutation.killed + '/' + stamp.mutation.total : '，未跑变异') + '）');
} catch (e) {
  console.log('  ⚠ 写发布凭据失败（不影响本次结论）: ' + (e && e.message));
}
if (ONLY) console.log('  ⚠ 本次是 --only "' + ONLY + '"，凭据会标记为部分闸门 ⇒ 不能用来推送');
console.log('  结论: 全过（含 Linux 端）');
process.exit(0);
