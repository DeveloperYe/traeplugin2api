// 运行时「活性 / 变更」判据（纯函数）—— 4.4.0
//
// 由来（2026-12-02 演练）：
//   ① 杀掉 aiserver 后 6.6s 看护器就把它拉起来了，但 /healthz 仍报 connected=true（socket 还是死的那个），
//      真正的可用性要等 45s PONG 超时才发现 —— 外部监控会被骗。
//   ② 运行时被「看护器」重启时，网关不知道 ⇒ probe 的宽限期（原设计只在网关自己 restartRuntime 后生效）不生效
//      ⇒ probe 连续失败 ⇒ runtime_heal 把刚拉起的实例又杀掉，服务反复断。

/** 通道签名：socket 路径 + ready 文件 mtime + ready 里的 pid。任一变化即视为「运行时换了」 */
function runtimeSignature(parts = {}) {
  const s = String(parts.socket || '');
  const mtime = Number(parts.readyMtime) || 0;
  const pid = Number(parts.readyPid) || 0;
  return s + '|' + mtime + '|' + pid;
}

/**
 * 通道是否「新鲜」：连着，且最近 maxSilenceMs 内有入站帧（PONG 或任何事件）。
 * lastPongAt=0 表示本次连接还没收到过任何帧 —— 对刚连接的前 maxSilenceMs 仍然算新鲜。
 */
function isRuntimeFresh({ connected, lastPongAt, now, maxSilenceMs = 45e3, connectedAt = 0 } = {}) {
  if (connected !== true) return false;
  const t = Number(now) || Date.now();
  const pong = Number(lastPongAt) || 0;
  const since = pong > 0 ? pong : (Number(connectedAt) || 0);
  if (!since) return true;   // 没有时间戳可比，不误判为不新鲜
  return t - since <= Math.max(5e3, Number(maxSilenceMs) || 45e3);
}

/** 重启宽限期还剩多少毫秒（>0 表示仍在宽限内，probe 失败不应计入自愈） */
function graceLeftMs({ now, lastRestartAt, graceSec = 120 } = {}) {
  const t = Number(now) || Date.now();
  const at = Number(lastRestartAt) || 0;
  const g = Math.max(0, Number(graceSec) || 0) * 1000;
  if (!at || !g) return 0;
  return Math.max(0, g - (t - at));
}

module.exports = { runtimeSignature, isRuntimeFresh, graceLeftMs };
