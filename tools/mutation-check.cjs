// 变异测试：按 tools/mutation-cases.json 逐个改坏纯函数，看单测会不会红 —— 4.5.6，4.5.7 改为原地改+立即恢复
//
// 为什么进仓库：它是唯一能回答「这些测试真的有效吗」的手段。已靠它发现
// 「judgeStream 不再拦坏帧」存活（没人断言坏帧要判失败）、「judgeToolCall 没配测试」、
// 以及 lib/runtime-gc.cjs 里一段不可达代码。
//
// 4.5.7 改法：早期版本把 helper+test 拷到临时目录再改，但测试 4.5.7 起会
// `process.chdir(__dirname)` 并读仓库文件（public/index.html 等），拷贝就崩 ⇒ 改为
// **原地改、跑、立刻恢复**，并用 try/finally + 恢复后校验兜底。
//
// 用法：node tools/mutation-check.cjs [--quiet] [--only <子串>]
//   --only 按「变异体名字 / 模块路径」子串过滤，清单变长后可以先只跑关心的那几条
// 退出码：0 = 全部变异被杀（测试有效）；1 = 有变异存活（测试有洞）
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const quiet = process.argv.includes('--quiet');
const onlyIdx = process.argv.indexOf('--only');
const only = onlyIdx > 0 ? String(process.argv[onlyIdx + 1] || '') : '';
const { stripJsonc } = require('../lib/trae.cjs');
let cases = JSON.parse(stripJsonc(fs.readFileSync(path.join(__dirname, 'mutation-cases.json'), 'utf8')));
const allCount = cases.length;
if (only) {
  cases = cases.filter((c) => String(c.name).includes(only) || String(c.helper).includes(only));
  if (!cases.length) {
    console.log('  ⚠ --only "' + only + '" 没匹配到任何变异体（清单共 ' + allCount + ' 条）');
    process.exit(1);
  }
}

function runTest(testFile) {
  let out = '';
  let code = 0;
  try {
    out = execFileSync(process.execPath, [path.join(ROOT, testFile)], { encoding: 'utf8', cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (e) {
    out = String((e && (e.stdout || '')) || '') + String((e && e.stderr) || '');
    code = (e && e.status) || 1;
  }
  return { red: (out.match(/✗/g) || []).length, code, hasTotal: /合计/.test(out) };
}

// 4.5.19：变异是「原地改文件 + 恢复」，绝不允许与其它跑测试的进程并发（否则会读到改坏的 helper）。
const lockFile = require('./run-lock.cjs').lockPath(ROOT);
const lock = require('./run-lock.cjs').acquire(lockFile, { tool: 'mutation-check', cmd: 'node tools/mutation-check.cjs' });
if (!lock.ok) {
  console.log('  ⚠ 另一个变异任务正在跑：' + lock.reason);
  console.log('    ' + (lock.hint || '（变异原地改文件，并发会互相干扰；等它跑完或删掉 data/.run.lock）'));
  process.exit(3);   // 3 = 被占用，不是失败
}
process.on('exit', () => { try { require('./run-lock.cjs').release(lockFile); } catch {} });
process.on('SIGINT', () => { try { require('./run-lock.cjs').release(lockFile); } catch {} process.exit(130); });
// Linux 上 kill 默认发 SIGTERM（不是 SIGINT）；Windows 的 taskkill /F 无法被处理，靠 run-lock 的陈旧判据兜底
process.on('SIGTERM', () => { try { require('./run-lock.cjs').release(lockFile); } catch {} process.exit(143); });

let killed = 0;
const rows = [];
for (const c of cases) {
  const helperPath = path.join(ROOT, c.helper);
  const orig = fs.readFileSync(helperPath, 'utf8');
  const base = runTest(c.test);
  if (!orig.includes(c.from)) { rows.push({ name: c.name, note: '锚点缺失', killed: false }); continue; }

  let mut;
  try {
    fs.writeFileSync(helperPath, orig.replace(c.from, c.to));
    mut = runTest(c.test);
  } finally {
    fs.writeFileSync(helperPath, orig);          // 无论测试结果如何，必须恢复
  }
  const restored = fs.readFileSync(helperPath, 'utf8') === orig;
  // 被杀 = 基线绿 + 变异后失败（红点优先，崩掉也算检测到，但要单独标出来）
  const graceful = mut.red > 0;
  const crashed = mut.code !== 0 && !mut.hasTotal;
  const ok = base.red === 0 && base.code === 0 && (graceful || crashed);
  if (ok) killed++;
  rows.push({ name: c.name, base: base.red, mut: mut.red, code: mut.code, mode: graceful ? '红点' : crashed ? '崩溃' : '未检测', killed: ok, restored });
}
const unrestored = rows.filter((r) => r.restored === false);
if (!quiet) {
  console.log('  变异（改坏纯函数）→ 单测是否变红');
  for (const r of rows) {
    const tag = r.killed ? '✓' : '✗';
    const detail = r.note ? r.note
      : '基线红=' + r.base + ' 变异后红=' + r.mut + ' 退出码=' + r.code + ' 方式=' + r.mode;
    console.log('  ' + tag + ' ' + r.name.padEnd(48) + detail);
  }
}
console.log('  ' + killed + '/' + rows.length + ' 个变异被杀（0 存活 = 测试有效）' +
  (unrestored.length ? '  ⚠ 有 ' + unrestored.length + ' 个文件未恢复！' : ''));
process.exit(killed === rows.length && !unrestored.length ? 0 : 1);
