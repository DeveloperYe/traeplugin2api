// 运行时长寿回收（纯函数，便于单测）—— 4.2.0
// 由来（2026-12-02 实测）：事故前 ai-agent 连续运行 7 天（927MB、CPU 累计 10,950s），
// 表现为首字变慢、上游偶发静默。长寿进程亚健康没有硬指标可测，只能按「活了多久 + 是否空闲」定时回收。

/**
 * @param {object} o
 * @param {number|null} o.readyMtime  运行时 socket 的 .ready 文件 mtime（≈ ai-agent 启动时间）
 * @param {number} o.now
 * @param {number} [o.maxAgeHours=0]  0/负数 = 关闭
 * @param {number} [o.inflight=0]     在途请求数（>0 不回收）
 * @param {number} [o.cooldownMs]     距上次回收的间隔（可选）
 * @param {number} [o.lastRecycleAt=0]
 * @returns {{recycle:boolean, ageHours:number|null, reason:string}}
 */
function shouldRecycleRuntime(o = {}) {
  const now = Number(o.now) || Date.now();
  const maxAgeHours = Number(o.maxAgeHours) || 0;
  const mtime = Number(o.readyMtime) || 0;
  const inflight = Number(o.inflight) || 0;
  const ageHours = mtime > 0 ? (now - mtime) / 3600e3 : null;

  if (!(maxAgeHours > 0)) return { recycle: false, ageHours, reason: 'disabled' };
  if (ageHours == null) return { recycle: false, ageHours, reason: 'no-mtime' };
  if (inflight > 0) return { recycle: false, ageHours, reason: 'busy' };
  if (ageHours < maxAgeHours) return { recycle: false, ageHours, reason: 'young' };
  const cooldownMs = Number(o.cooldownMs) || 0;
  const lastAt = Number(o.lastRecycleAt) || 0;
  if (cooldownMs > 0 && lastAt && now - lastAt < cooldownMs) {
    return { recycle: false, ageHours, reason: 'cooldown' };
  }
  return { recycle: true, ageHours, reason: 'age ' + ageHours.toFixed(1) + 'h >= ' + maxAgeHours + 'h' };
}

module.exports = { shouldRecycleRuntime };
