// 活性/宽限判据（4.4.0）
const { runtimeSignature, isRuntimeFresh, graceLeftMs } = require('./lib/runtime-fresh.cjs');
const { computeChecks } = require('./lib/health.cjs');

let pass = 0, fail = 0;
const check = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (extra === undefined ? '' : '  → ' + JSON.stringify(extra))); }
};
const NOW = 1_800_000_000_000;

// ---------- runtimeSignature ----------
{
  const a = runtimeSignature({ socket: 'ipc://x/a.sock', readyMtime: 1, readyPid: 10 });
  const b = runtimeSignature({ socket: 'ipc://x/a.sock', readyMtime: 2, readyPid: 10 });
  const c = runtimeSignature({ socket: 'ipc://x/b.sock', readyMtime: 1, readyPid: 10 });
  const d = runtimeSignature({ socket: 'ipc://x/a.sock', readyMtime: 1, readyPid: 11 });
  check('相同输入签名相同', a === runtimeSignature({ socket: 'ipc://x/a.sock', readyMtime: 1, readyPid: 10 }));
  check('mtime 变化 → 签名变化', a !== b);
  check('socket 变化 → 签名变化', a !== c);
  check('pid 变化 → 签名变化', a !== d);
  check('空输入不抛错', typeof runtimeSignature({}) === 'string');
}

// ---------- isRuntimeFresh ----------
{
  check('未连接 → 不新鲜', isRuntimeFresh({ connected: false, lastPongAt: NOW - 1000, now: NOW }) === false);
  // 4.5.14：connected 必须是**严格 true**。以前只测了 false，把判断改成 `!connected`（真值判断）
  // 也照样绿 —— 那样传字符串/数字（如 "yes"、1）会被当成已连接。
  check('connected 缺失（undefined）→ 不新鲜', isRuntimeFresh({ lastPongAt: NOW - 1000, now: NOW }) === false);
  check('connected 是字符串 "yes" → 不新鲜（只认严格 true）', isRuntimeFresh({ connected: 'yes', lastPongAt: NOW - 1000, now: NOW }) === false);
  check('connected 是数字 1 → 不新鲜（只认严格 true）', isRuntimeFresh({ connected: 1, lastPongAt: NOW - 1000, now: NOW }) === false);
  check('15s 前有 PONG → 新鲜', isRuntimeFresh({ connected: true, lastPongAt: NOW - 15e3, now: NOW }) === true);
  check('90s 前才有 PONG（> 60s 阈值）→ 不新鲜', isRuntimeFresh({ connected: true, lastPongAt: NOW - 90e3, now: NOW }) === false);
  check('从未收到帧但刚连接（connectedAt 5s 前）→ 仍算新鲜', isRuntimeFresh({ connected: true, lastPongAt: 0, connectedAt: NOW - 5e3, now: NOW }) === true);
  check('从未收到帧且连接很久（5 分钟）→ 不新鲜', isRuntimeFresh({ connected: true, lastPongAt: 0, connectedAt: NOW - 300e3, now: NOW }) === false);
  check('完全没有时间戳时不自证不新鲜', isRuntimeFresh({ connected: true, lastPongAt: 0, now: NOW }) === true);
}

// ---------- graceLeftMs ----------
{
  check('刚重启 → 还剩宽限', graceLeftMs({ now: NOW, lastRestartAt: NOW - 10e3, graceSec: 120 }) === 110e3);
  check('宽限已过 → 0', graceLeftMs({ now: NOW, lastRestartAt: NOW - 200e3, graceSec: 120 }) === 0);
  check('没重启过 → 0', graceLeftMs({ now: NOW, lastRestartAt: 0, graceSec: 120 }) === 0);
  check('graceSec=0 → 0', graceLeftMs({ now: NOW, lastRestartAt: NOW - 1e3, graceSec: 0 }) === 0);
}

// ---------- health.cjs 的 fresh 接线 ----------
{
  const base = { socket: 'ipc://x', workspaceFolder: 'D:/ws', hasCreds: true, fsExists: () => true, fsWritable: () => true };
  const dead = computeChecks({ ...base, connected: true, fresh: false });
  check('连接在但不新鲜 → runtime.ok=false', dead.runtime.ok === false && dead.runtime.fresh === false);
  check('整体 ok 也跟着 false', dead.ok === false);
  check('detail 说明原因', /没有任何入站帧/.test(dead.runtime.detail), dead.runtime.detail);
  const alive = computeChecks({ ...base, connected: true, fresh: true, lastPongAgeMs: 12000 });
  check('新鲜 → runtime.ok=true', alive.runtime.ok === true && alive.ok === true);
  check('带出 lastPongAgeMs', alive.runtime.lastPongAgeMs === 12000);
  const legacy = computeChecks({ ...base, connected: true });   // 不传 fresh（老调用方）
  check('没传 fresh 时退回 connected 语义（兼容）', legacy.runtime.ok === true && legacy.runtime.fresh === true);
}

console.log('\n合计 ' + (pass + fail) + ' 项：' + pass + ' 通过，' + fail + ' 失败');
process.exit(fail ? 1 : 0);
