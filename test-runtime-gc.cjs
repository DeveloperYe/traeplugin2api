// 运行时残留回收（4.3.0）
const { isRuntimeCmd, decideRuntimeGc } = require('./lib/runtime-gc.cjs');

let pass = 0, fail = 0;
const check = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (extra === undefined ? '' : '  → ' + JSON.stringify(extra))); }
};
const NOW = 1_800_000_000_000;
const H = 3600e3;
const M = 60e3;

// ---------- isRuntimeCmd ----------
{
  check('认真 aiserver（带全 4 个特征）', isRuntimeCmd('node aiServerMainV2.js --server-root C:\\ext\\aiserver --aha-ipc-runtime-dir C:\\trae-ide\\aha --aha-ipc-server-name trae-standalone-1'));
  check('不认只有脚本名 + aha 目录的诊断进程（4.3.1 防误杀）', isRuntimeCmd('node -e "const x=1 // aiServerMainV2 aha-ipc-runtime-dir"') === false);
  check('不认只有 aiServerMainV2、没有 aha-ipc 字样的临时进程（DSH 误伤防护）', isRuntimeCmd('node aiServerMainV2.js --help') === false);
  check('认 ai-agent', isRuntimeCmd('C:\\x\\ai-agent.exe --socket'));
  check('不认网关', isRuntimeCmd('node D:\\work\\trae2api\\server.cjs') === false);
  check('不认 DSH', isRuntimeCmd('node C:\\Users\\x\\AppData\\Roaming\\npm\\node_modules\\@deepseek-ai\\dsh\\lib\\bin.js') === false);
  check('空值安全', isRuntimeCmd('') === false && isRuntimeCmd(null) === false);
}

// ---------- 文件清理 ----------
{
  const files = [
    // 老的、pid 已死 → 该删
    { name: 'a.sock', path: 'a.sock', mtime: NOW - 5 * H, isReady: false },
    { name: 'a.sock.ready', path: 'a.sock.ready', mtime: NOW - 5 * H, isReady: true, readyPid: 111, pidAlive: false, pidIsRuntime: false },
    // 老的、pid 活着但不是运行时（pid 被回收）→ 该删
    { name: 'b.sock', path: 'b.sock', mtime: NOW - 5 * H, isReady: false },
    { name: 'b.sock.ready', path: 'b.sock.ready', mtime: NOW - 5 * H, isReady: true, readyPid: 222, pidAlive: true, pidIsRuntime: false },
    // 刚出现的（grace 内）→ 保留
    { name: 'c.sock', path: 'c.sock', mtime: NOW - 1 * M, isReady: false },
    { name: 'c.sock.ready', path: 'c.sock.ready', mtime: NOW - 1 * M, isReady: true, readyPid: 333, pidAlive: false, pidIsRuntime: false },
    // 当前通道用的 → 无论如何都保留
    { name: 'cur.sock', path: 'cur.sock', mtime: NOW - 9 * H, isReady: false },
    { name: 'cur.sock.ready', path: 'cur.sock.ready', mtime: NOW - 9 * H, isReady: true, readyPid: 444, pidAlive: false, pidIsRuntime: false },
  ];
  // 这一组要覆盖「pid 被回收」的判定，所以显式声明清单可信（inventoryOk）
  const d = decideRuntimeGc({ now: NOW, files, processes: [], currentSocket: 'cur.sock', graceMs: 600e3, inventoryOk: true });
  const removed = d.removeFiles.map((r) => r.path);
  check('删掉 a 这一对', removed.includes('a.sock') && removed.includes('a.sock.ready'));
  check('删掉 b 这一对（pid 被回收）', removed.includes('b.sock') && removed.includes('b.sock.ready'));
  check('grace 内的 c 保留', !removed.includes('c.sock'));
  check('当前通道 cur 保留', !removed.includes('cur.sock') && !removed.includes('cur.sock.ready'));
  check('只删了 4 个文件', removed.length === 4, removed);
  check('统计正确（2 个 stale）', d.stats.staleFiles === 2, d.stats);
}

// ---------- 进程回收 ----------
{
  const files = [
    { name: 'trae-standalone-1.sock', path: 'trae-standalone-1.sock', mtime: NOW - 2 * H, isReady: false },
    { name: 'trae-standalone-1.sock.ready', path: 'trae-standalone-1.sock.ready', mtime: NOW - 2 * H, isReady: true, readyPid: 1000, pidAlive: true, pidIsRuntime: true },
  ];
  const processes = [
    { pid: 1000, kind: 'aiserver', startedAt: NOW - 2 * H },   // 有活 socket → 留
    { pid: 2000, kind: 'aiserver', startedAt: NOW - 3 * H },   // 没有活 socket、老的 → 杀
    { pid: 3000, kind: 'aiserver', startedAt: NOW - 1 * M },   // 刚起来 → 留
    { pid: 4000, kind: 'ai-agent', startedAt: NOW - 5 * H },   // ai-agent 永不在此处回收
  ];
  const d = decideRuntimeGc({ now: NOW, files, processes, currentSocket: null, graceMs: 600e3 });
  const killed = d.killProcesses.map((k) => k.pid);
  check('有活 socket 的 aiserver 不杀', !killed.includes(1000));
  check('没有活 socket 的老 aiserver 被回收', killed.includes(2000));
  check('刚启动的 aiserver 不杀（可能还在初始化）', !killed.includes(3000));
  check('ai-agent 不在这里回收', !killed.includes(4000));
  check('只回收 1 个', killed.length === 1, killed);
  check('统计正确', d.stats.orphanAiserver === 1, d.stats);
}

// ---------- 当前通道的 pid 保护 ----------
{
  const files = [
    { name: 'k.sock', path: 'k.sock', mtime: NOW - 3 * H, isReady: false },
    { name: 'k.sock.ready', path: 'k.sock.ready', mtime: NOW - 3 * H, isReady: true, readyPid: 777, pidAlive: false, pidIsRuntime: false },
  ];
  const d = decideRuntimeGc({
    now: NOW, files,
    processes: [{ pid: 777, kind: 'aiserver', startedAt: NOW - 3 * H }],
    currentSocket: 'k.sock', graceMs: 600e3,
  });
  check('当前通道的 aiserver 即便 ready 读不出也不杀', d.killProcesses.length === 0, d.killProcesses);
}

// ---------- 空输入不炸 ----------
{
  const d = decideRuntimeGc({});
  check('空输入返回空动作', d.removeFiles.length === 0 && d.killProcesses.length === 0);
  check('graceMs 有下限（传 1ms 也按 60s）', decideRuntimeGc({ now: NOW, graceMs: 1, files: [{ name: 'z.sock.ready', path: 'z.sock.ready', mtime: NOW - 30e3, isReady: true, readyPid: 1, pidAlive: false, pidIsRuntime: false }] }).removeFiles.length === 0);
}

// ---------- 删除路径必须是绝对路径（4.5.1 回归）----------
{
  // 4.4.0 起 GC 会扫两个目录，server 直接用 r.path 去 unlink；
  // 如果这里返回基名，unlink 会被解析到进程 cwd ⇒ 永远 ENOENT 被静默吞掉。
  const dir = 'C:/trae-ide/aha/aha';
  const files = [
    { name: 'old.sock', path: dir + '/old.sock', mtime: NOW - 5 * H, isReady: false },
    { name: 'old.sock.ready', path: dir + '/old.sock.ready', mtime: NOW - 5 * H, isReady: true, readyPid: 12345, pidAlive: false, pidIsRuntime: false },
  ];
  const d = decideRuntimeGc({ now: NOW, files, processes: [], currentSocket: null, graceMs: 600e3 });
  const paths = d.removeFiles.map((r) => r.path).sort();
  check('返回 .sock 的绝对路径', paths.includes(dir + '/old.sock'), paths);
  check('返回 .ready 的绝对路径', paths.includes(dir + '/old.sock.ready'), paths);
  check('不再返回基名（防 cwd 解析）', !paths.includes('old.sock') && !paths.includes('old.sock.ready'), paths);
}

// ---------- 进程清单不可信时，活着的 pid 一律不动（4.5.1 加固）----------
{
  const dir = 'C:/trae-ide/aha/aha';
  const base = {
    name: 'trae-standalone-1.sock.ready',
    path: dir + '/trae-standalone-1.sock.ready',
    mtime: NOW - 5 * H,
    isReady: true,
    readyPid: 999,
    pidAlive: true,
    pidIsRuntime: false,   // 清单缺失时这里会是 false
  };
  const sock = { name: 'trae-standalone-1.sock', path: dir + '/trae-standalone-1.sock', mtime: NOW - 5 * H, isReady: false };
  const noInv = decideRuntimeGc({ now: NOW, files: [sock, base], processes: [], currentSocket: null, graceMs: 600e3, inventoryOk: false });
  check('清单不可信 + pid 活着 → 不删（防止误删当前 aiserver 的 socket）', noInv.removeFiles.length === 0, noInv.removeFiles);
  const withInv = decideRuntimeGc({ now: NOW, files: [sock, base], processes: [], currentSocket: null, graceMs: 600e3, inventoryOk: true });
  check('清单可信 + pid 不是运行时进程 → 判为 pid 被回收，删掉', withInv.removeFiles.length === 2, withInv.removeFiles);
  const deadPid = decideRuntimeGc({
    now: NOW,
    files: [sock, { ...base, readyPid: 888, pidAlive: false }],
    processes: [], currentSocket: null, graceMs: 600e3, inventoryOk: false,
  });
  check('pid 已死不需要清单也能判过期', deadPid.removeFiles.length === 2, deadPid.removeFiles);
}

console.log('\n合计 ' + (pass + fail) + ' 项：' + pass + ' 通过，' + fail + ' 失败');
process.exit(fail ? 1 : 0);
