// 看护器存活自检（纯函数，便于单测）—— 4.2.0
// 由来（2026-12-01 事故）：新看护器 watch-runtime.cjs 在 11-24 之后静默停了 7 天没人发现，
// 旧看护器 trae-runtime-super 又被禁用 ⇒ 运行时死了没人拉 ⇒ 网关断流半小时。
// 只查「计划任务是否 Running」不够（新看护器不是任务），所以两路都要看：
//   ① 计划任务 trae-runtime-super 是 Running
//   ② 或者 <runtime>/logs/watch.log 在 staleMs 内还有心跳
// 两者都不满足才算「没有看护器」。

/**
 * @param {object} o
 * @param {string|null} o.taskState  计划任务状态（'Running' / 其它 / null=探测失败）
 * @param {number|null} o.watchLogMtime  watch.log 的最后写入时间（ms），文件不存在传 null
 * @param {number} o.now
 * @param {number} [o.staleMs=600000]  watch.log 多久没更新算「看护器已停」
 * @returns {{ok:boolean, mode:string, detail:string, watchAgeMs:number|null}}
 */
function evaluateGuardian(o = {}) {
  const now = Number(o.now) || Date.now();
  const staleMs = Math.max(60e3, Number(o.staleMs) || 600e3);
  const taskState = o.taskState == null ? null : String(o.taskState);
  const taskOk = taskState === 'Running';
  const mtime = Number(o.watchLogMtime) || 0;
  const watchAgeMs = mtime > 0 ? Math.max(0, now - mtime) : null;
  const watchOk = watchAgeMs != null && watchAgeMs <= staleMs;

  if (taskOk) {
    return { ok: true, mode: 'task', detail: '计划任务 trae-runtime-super = Running', watchAgeMs };
  }
  if (watchOk) {
    return { ok: true, mode: 'watchlog', detail: 'watch-runtime.cjs 心跳 ' + Math.round(watchAgeMs / 1000) + 's 前', watchAgeMs };
  }
  if (watchAgeMs == null && taskState == null) {
    return { ok: false, mode: 'unknown', detail: '看护器状态无法确认（任务探测失败且没有 watch.log）', watchAgeMs };
  }
  return {
    ok: false,
    mode: 'none',
    detail: '没有存活的运行时看护器（任务=' + (taskState || '未知') + '，watch.log ' +
      (watchAgeMs == null ? '不存在' : '已 ' + Math.round(watchAgeMs / 1000) + 's 未更新') + '）',
    watchAgeMs,
  };
}

module.exports = { evaluateGuardian };
