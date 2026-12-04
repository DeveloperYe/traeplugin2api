// 网关进程收敛决策（纯函数）—— 4.5.1
//
// 由来（2026-12-02 多次实测）：重启时若「停任务 → 杀包装器 → 杀 node」的顺序或判据有一点偏差，
// 就会短暂出现两个网关实例抢 18790：一个在服务、另一个撞端口后反复重试（日志里 29 次 EADDRINUSE）。
// 事后靠人手工收敛不可接受，所以把「该保留谁、该杀谁」的判定抽成纯函数，用单测锁住，
// 工位脚本只负责采集进程/端口事实并执行 kill —— 决策本身可验证、可回归。
//
// 事实来源（脚本负责采集，绝不在这里猜）：
//   instances[i] = { pid, listening: boolean, startedAt: ms, parentPid }
//   wrappers[i]  = { pid }
//   port / graceMs / now

/** 选保留者：优先监听端口的那个；否则最早启动的（并列取 pid 小的） */
function pickKeeper(instances, port) {
  const list = Array.isArray(instances) ? instances.filter((i) => i && Number(i.pid) > 0) : [];
  if (!list.length) return null;
  const listening = list.filter((i) => i.listening === true);
  const pool = listening.length ? listening : list;
  return pool.slice().sort((a, b) => {
    const ta = Number(a.startedAt) || Number.MAX_SAFE_INTEGER;
    const tb = Number(b.startedAt) || Number.MAX_SAFE_INTEGER;
    if (ta !== tb) return ta - tb;
    return Number(a.pid) - Number(b.pid);
  })[0];
}

/**
 * @param {object} o
 * @param {Array<{pid:number,listening?:boolean,startedAt?:number,parentPid?:number}>} o.instances
 * @param {Array<{pid:number}>} [o.wrappers]
 * @param {number} [o.port=18790]
 * @returns {{ok:boolean, keepInstance:number|null, killInstances:Array<{pid:number,reason:string}>,
 *            keepWrapper:number|null, killWrappers:Array<{pid:number,reason:string}>, note:string}}
 */
function decideGatewayGuard(o = {}) {
  const port = Number(o.port) || 18790;
  const instances = Array.isArray(o.instances) ? o.instances : [];
  const wrappers = Array.isArray(o.wrappers) ? o.wrappers : [];
  const killInstances = [];
  const killWrappers = [];

  const keeper = pickKeeper(instances, port);
  if (!keeper) {
    // 没有网关实例：包装器只留一个（留 pid 最小的，确定性），其余结束——多留会重复拉起 node
    const sortedWraps = wrappers.filter((w) => Number(w.pid) > 0).slice().sort((a, b) => Number(a.pid) - Number(b.pid));
    return {
      ok: sortedWraps.length <= 1,
      keepInstance: null,
      killInstances: [],
      keepWrapper: sortedWraps.length ? Number(sortedWraps[0].pid) : null,
      killWrappers: sortedWraps.slice(1).map((w) => ({ pid: Number(w.pid), reason: '没有网关实例，多出的包装器一律结束' })),
      note: '没有网关实例（交给计划任务拉起）',
    };
  }

  const keepPid = Number(keeper.pid);
  for (const i of instances) {
    const pid = Number(i.pid);
    if (!(pid > 0) || pid === keepPid) continue;
    const reason = i.listening === true && keeper.listening !== true
      ? '监听端口的那个实例才是保留者'
      : (keeper.listening === true ? '未监听 ' + port + '（重复实例）' : '比保留实例晚启动（重复实例）');
    killInstances.push({ pid, reason });
  }

  // 包装器：只保留「被保留实例的父进程」；找不到父包装器时保留最早的那个
  const parentWrap = wrappers.find((w) => Number(w.pid) === Number(keeper.parentPid));
  const keepWrapperPid = parentWrap
    ? Number(parentWrap.pid)
    : (wrappers.length ? Number(wrappers.slice().sort((a, b) => Number(a.pid) - Number(b.pid))[0].pid) : null);
  for (const w of wrappers) {
    const pid = Number(w.pid);
    if (!(pid > 0) || pid === keepWrapperPid) continue;
    killWrappers.push({
      pid,
      reason: parentWrap ? '不是保留实例的父包装器' : '多余包装器（会重复拉起 node）',
    });
  }

  return {
    ok: killInstances.length === 0 && killWrappers.length === 0,
    keepInstance: keepPid,
    killInstances,
    keepWrapper: keepWrapperPid,
    killWrappers,
    note: killInstances.length || killWrappers.length
      ? '保留实例 ' + keepPid + '，结束 ' + killInstances.length + ' 个实例 / ' + killWrappers.length + ' 个包装器'
      : '只有一份实例与包装器，无需收敛',
  };
}

module.exports = { decideGatewayGuard, pickKeeper };

// 供工位脚本调用：node lib/gateway-guard.cjs <facts.json>  →  stdout 一行 JSON
if (require.main === module) {
  const fs = require('fs');
  const file = process.argv[2];
  if (!file) {
    console.error('用法: node lib/gateway-guard.cjs <facts.json>');
    process.exit(2);
  }
  let facts = {};
  try { facts = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) {
    console.error('facts.json 解析失败: ' + e.message);
    process.exit(2);
  }
  process.stdout.write(JSON.stringify(decideGatewayGuard(facts)));
}
