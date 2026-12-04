// 运行锁的判据测试（4.5.19）
// 这份锁的作用是"别让审计与变异并发"，判据错了会造成两种坏结果：
//   ① 误判占用 → 正常流程被拦（工具没法用）；② 该拦没拦 → 又出现假故障。
// 所以每条分支都要有正反用例，且**不碰真文件系统**（judgeLock 是纯函数）。
const assert = require('assert');
const { judgeLock, describeLock, pidAlive, DEFAULT_STALE_MS } = require('./tools/run-lock.cjs');

let n = 0, fail = 0;
const t = (name, fn) => {
  n++;
  try { fn(); console.log('  ✓ ' + name); }
  catch (e) { fail++; console.log('  ✗ ' + name + '  →  ' + e.message); }
};

const NOW = 1_800_000_000_000;
const ALIVE = () => true;
const DEAD = () => false;

// ---------- 不忙 ----------
t('没有锁 → 不忙', () => {
  const v = judgeLock({ lock: null, now: NOW, pidAlive: ALIVE });
  assert.strictEqual(v.busy, false);
  assert.strictEqual(v.stale, false);
  assert.ok(/没有锁/.test(v.reason), v.reason);
});

t('空对象也当没锁', () => {
  assert.strictEqual(judgeLock({ lock: {}, now: NOW, pidAlive: ALIVE }).busy, false);
});

t('pid 已不在 → 不忙且标 stale（进程被强杀后的残留）', () => {
  const v = judgeLock({ lock: { pid: 1234, at: NOW - 5000, tool: 'mutation-check' }, now: NOW, pidAlive: DEAD });
  assert.strictEqual(v.busy, false);
  assert.strictEqual(v.stale, true);
  assert.ok(/已不在/.test(v.reason), v.reason);
});

t('锁过期 → 不忙且标 stale（防 pid 复用）', () => {
  const v = judgeLock({ lock: { pid: 1234, at: NOW - DEFAULT_STALE_MS - 1000 }, now: NOW, pidAlive: ALIVE });
  assert.strictEqual(v.busy, false);
  assert.strictEqual(v.stale, true);
  assert.ok(/过期/.test(v.reason), v.reason);
});

t('pid 非法（0/负数/缺失）→ 当陈旧', () => {
  for (const pid of [0, -5, undefined, null, 'abc']) {
    const v = judgeLock({ lock: { pid, at: NOW - 1000 }, now: NOW, pidAlive: ALIVE });
    assert.strictEqual(v.busy, false, 'pid=' + String(pid));
    assert.strictEqual(v.stale, true, 'pid=' + String(pid));
  }
});

t('pidAlive 抛异常 → 当不在（保守但不崩）', () => {
  const boom = () => { throw new Error('EPERM'); };
  const v = judgeLock({ lock: { pid: 42, at: NOW - 1000 }, now: NOW, pidAlive: boom });
  assert.strictEqual(v.busy, false);
  assert.strictEqual(v.stale, true);
});

// ---------- 忙 ----------
t('pid 存活且未过期 → 忙，且理由里带工具名与 pid', () => {
  const v = judgeLock({ lock: { pid: 4321, at: NOW - 20e3, tool: 'mutation-check' }, now: NOW, pidAlive: ALIVE });
  assert.strictEqual(v.busy, true);
  assert.strictEqual(v.stale, false);
  assert.ok(/mutation-check/.test(v.reason) && /4321/.test(v.reason) && /20s/.test(v.reason), v.reason);
});

t('刚好在过期边界上（age == staleMs）→ 仍算忙（不许提前放行）', () => {
  const v = judgeLock({ lock: { pid: 4321, at: NOW - DEFAULT_STALE_MS, tool: 'x' }, now: NOW, pidAlive: ALIVE });
  assert.strictEqual(v.busy, true, v.reason);
});

t('没写 tool 时理由里给默认名（不出现 undefined）', () => {
  const v = judgeLock({ lock: { pid: 7, at: NOW, }, now: NOW, pidAlive: ALIVE });
  assert.ok(/未知工具/.test(v.reason), v.reason);
});

// ---------- 真 pidAlive ----------
t('pidAlive(自己) → true', () => {
  assert.strictEqual(pidAlive(process.pid), true);
});

t('pidAlive(不可能存在的 pid) → false', () => {
  // Windows 上 2^31-1 不可能是有效 pid；POSIX 上同理（超出 pid_max）
  assert.strictEqual(pidAlive(2147483646), false);
});

t('DEFAULT_STALE_MS 是 30 分钟（足够覆盖一次全量变异）', () => {
  assert.strictEqual(DEFAULT_STALE_MS, 30 * 60e3);
});

// ---------- describeLock（4.5.20：锁要能告诉人"该等哪条命令"）----------
t('describeLock：写出工具名/命令/pid/已跑秒数', () => {
  const d = describeLock({ pid: 4321, at: NOW - 42e3, tool: 'mutation-check', cmd: 'node tools/mutation-check.cjs' }, NOW);
  assert.ok(/mutation-check/.test(d), d);
  assert.ok(/node tools\/mutation-check\.cjs/.test(d), d);
  assert.ok(/4321/.test(d), d);
  assert.ok(/42s/.test(d), d);
  assert.ok(/跑完再试/.test(d), d);
});

t('describeLock：没有 cmd 时不出现空括号', () => {
  const d = describeLock({ pid: 9, at: NOW - 1000, tool: 'run-tests' }, NOW);
  assert.ok(!d.includes('（）'), d);
  assert.ok(/run-tests/.test(d), d);
});

t('describeLock：没有锁 / 空值 → 空串', () => {
  assert.strictEqual(describeLock(null, NOW), '');
  assert.strictEqual(describeLock(undefined, NOW), '');
  assert.strictEqual(describeLock('x', NOW), '');
});

t('describeLock：pid 非法时用 ? 占位，不出现 NaN', () => {
  const d = describeLock({ pid: 0, at: NOW, tool: 'x' }, NOW);
  assert.ok(!/NaN/.test(d), d);
  assert.ok(/pid \?/.test(d), d);
});

t('describeLock：时钟倒退时不出现负数秒', () => {
  const d = describeLock({ pid: 7, at: NOW + 60e3, tool: 'x' }, NOW);
  assert.ok(!/-\d+s/.test(d), d);
});

t('judgeLock 忙时带 hint（可直接展示给用户）', () => {
  const v = judgeLock({ lock: { pid: 4321, at: NOW - 5e3, tool: 'mutation-check', cmd: 'node tools/mutation-check.cjs' }, now: NOW, pidAlive: ALIVE });
  assert.strictEqual(v.busy, true);
  assert.ok(/等 mutation-check/.test(v.hint || ''), v.hint);
});

// ---------- acquire 的真实路径（4.5.20 审查补：纯函数测不到"字段有没有传出去"）----------
// 用临时目录里的锁文件，绝不碰仓库的 data/。
const fs = require('fs');
const os = require('os');
const path2 = require('path');
const { acquire, release, readLock } = require('./tools/run-lock.cjs');
const tmpDir = fs.mkdtempSync(path2.join(os.tmpdir(), 't2a-lock-'));
const tmpLock = path2.join(tmpDir, 'run.lock');

t('acquire：没有锁时能拿到，锁里记下 pid/tool/cmd', () => {
  const r = acquire(tmpLock, { tool: 'unit-test', cmd: 'node test-run-lock.cjs' });
  assert.strictEqual(r.ok, true, r.reason);
  const lk = readLock(tmpLock);
  assert.strictEqual(lk.pid, process.pid);
  assert.strictEqual(lk.tool, 'unit-test');
  assert.strictEqual(lk.cmd, 'node test-run-lock.cjs');
});

t('acquire：自己持有（同 pid）时视为被占用，且**带回 hint**', () => {
  const r2 = acquire(tmpLock, { tool: 'another-tool' });
  assert.strictEqual(r2.ok, false, JSON.stringify(r2));
  assert.ok(/被 unit-test/.test(r2.reason), r2.reason);
  // 这条就是 P1 的判据：hint 必须从 judgeLock 一路传到 acquire 的返回值里
  assert.ok(/等 unit-test/.test(r2.hint || ''), 'hint 没传出来：' + JSON.stringify(r2));
  assert.ok(/已跑/.test(r2.hint || ''), r2.hint);
});

t('release：只有持锁 pid 能删（别人的锁不删）', () => {
  assert.strictEqual(release(tmpLock), true);
  assert.strictEqual(readLock(tmpLock), null);
});

console.log(`\n合计 ${n - fail}/${n} 通过`);
process.exit(fail ? 1 : 0);
