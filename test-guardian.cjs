// 看护器自检 + 运行时长寿回收（4.2.0）
const assert = require('assert');
const { evaluateGuardian } = require('./lib/guardian.cjs');
const { shouldRecycleRuntime } = require('./lib/runtime-age.cjs');

let pass = 0, fail = 0;
const check = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (extra === undefined ? '' : '  → ' + JSON.stringify(extra))); }
};
const NOW = 1_700_000_000_000;

// ---------- evaluateGuardian ----------
{
  const running = evaluateGuardian({ taskState: 'Running', watchLogMtime: null, now: NOW, staleMs: 600e3 });
  check('计划任务 Running → ok（即便没有 watch.log）', running.ok === true && running.mode === 'task', running);

  const ready = evaluateGuardian({ taskState: 'Ready', watchLogMtime: NOW - 30e3, now: NOW, staleMs: 600e3 });
  check('任务 Ready 但 watch.log 30s 前有心跳 → ok（新看护器在线）', ready.ok === true && ready.mode === 'watchlog', ready);

  const dead = evaluateGuardian({ taskState: 'Disabled', watchLogMtime: NOW - 3600e3, now: NOW, staleMs: 600e3 });
  check('任务 Disabled + watch.log 1h 未更新 → 不 ok', dead.ok === false && dead.mode === 'none', dead);

  const none = evaluateGuardian({ taskState: null, watchLogMtime: null, now: NOW });
  check('任务探测失败且没有 watch.log → unknown（不 ok）', none.ok === false && none.mode === 'unknown', none);

  // 4.5.12：任务状态读到了（不是 null）但完全没有 watch.log → 应判 none，而不是 unknown
  const noLog = evaluateGuardian({ taskState: 'Ready', watchLogMtime: null, now: NOW, staleMs: 600e3 });
  check('任务非 Running 且没有 watch.log → none（不是 unknown）', noLog.ok === false && noLog.mode === 'none', noLog);

  const fresh = evaluateGuardian({ taskState: 'Ready', watchLogMtime: NOW - 59e3, now: NOW, staleMs: 600e3 });
  check('watch.log 59s 前 → 仍算在线（阈值 600s）', fresh.ok === true);

  const stale2 = evaluateGuardian({ taskState: 'Ready', watchLogMtime: NOW - 601e3, now: NOW, staleMs: 600e3 });
  check('watch.log 601s 前 → 判定已停', stale2.ok === false);

  const minStale = evaluateGuardian({ taskState: 'Ready', watchLogMtime: NOW - 30e3, now: NOW, staleMs: 1 });
  check('staleMs 有下限（不会因为配 1ms 就误判）', minStale.ok === true);

  const detailHasReason = dead.detail.includes('没有存活的运行时看护器');
  check('不 ok 的 detail 说明原因', detailHasReason, dead.detail);

  check('watchAgeMs 计算正确', running.watchAgeMs === null && ready.watchAgeMs === 30e3);
}

// ---------- shouldRecycleRuntime ----------
{
  const H = 3600e3;
  check('maxAgeHours=0（默认）→ 永不回收', shouldRecycleRuntime({ readyMtime: NOW - 100 * H, now: NOW, maxAgeHours: 0 }).recycle === false);

  const young = shouldRecycleRuntime({ readyMtime: NOW - 2 * H, now: NOW, maxAgeHours: 24 });
  check('只活了 2h（阈值 24h）→ 不回收', young.recycle === false && young.reason === 'young');

  const busy = shouldRecycleRuntime({ readyMtime: NOW - 100 * H, now: NOW, maxAgeHours: 24, inflight: 3 });
  check('有在途请求 → 不回收', busy.recycle === false && busy.reason === 'busy');

  // 4.5.13：**恰好 1 个**在途请求也不能回收（原来只测了 3 个，把判定放宽成 >1 也照样绿）
  const busyOne = shouldRecycleRuntime({ readyMtime: NOW - 100 * H, now: NOW, maxAgeHours: 24, inflight: 1 });
  check('只有 1 个在途请求 → 也不回收（别打断唯一那个请求）', busyOne.recycle === false && busyOne.reason === 'busy', busyOne);

  const old = shouldRecycleRuntime({ readyMtime: NOW - 100 * H, now: NOW, maxAgeHours: 24, inflight: 0 });
  check('活了 100h 且空闲 → 回收', old.recycle === true && Math.round(old.ageHours) === 100);

  const cooldown = shouldRecycleRuntime({ readyMtime: NOW - 100 * H, now: NOW, maxAgeHours: 24, cooldownMs: 3600e3, lastRecycleAt: NOW - 600e3 });
  check('冷却期内不重复回收', cooldown.recycle === false && cooldown.reason === 'cooldown');

  const noMtime = shouldRecycleRuntime({ readyMtime: null, now: NOW, maxAgeHours: 24 });
  check('.ready 读不到 → 不回收（不猜）', noMtime.recycle === false && noMtime.reason === 'no-mtime');
}

// ---------- health 里 checks.guardian ----------
{
  const { computeChecks } = require('./lib/health.cjs');
  const base = { connected: true, socket: 'ipc://x', workspaceFolder: 'D:/ws', hasCreds: true, fsExists: () => true, fsWritable: () => true };
  const withGuardian = computeChecks({ ...base, guardian: { ok: false, mode: 'none', detail: '没有存活的运行时看护器', checkedAt: NOW } });
  check('healthz 输出 checks.guardian', !!withGuardian.guardian && withGuardian.guardian.ok === false);
  check('guardian 缺失不把整体 ok 判死', withGuardian.ok === true, withGuardian.ok);
  const unchecked = computeChecks(base);
  check('没传 guardian 时是 unchecked（不误报故障）', unchecked.guardian.ok === null && unchecked.guardian.mode === 'unchecked');
}

console.log('\n合计 ' + (pass + fail) + ' 项：' + pass + ' 通过，' + fail + ' 失败');
process.exit(fail ? 1 : 0);
