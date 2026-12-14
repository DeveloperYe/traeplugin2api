// 手动自愈的准入判据（纯函数）—— 4.5.0
//
// 由来（2026-12-02 演练）：`POST /api/heal` 会**真的杀掉 aiserver**，代价是 30–50 秒不可用。
// 演练期间出现过一次 `manual via /api/heal`（不是自动路径），当时运行时其实是好的 —— 这种误触要防。
// 规则：
//   ① 必须显式确认：body.confirm === 'heal'（或 query 里 confirm=heal）；
//   ② 运行时健康时拒绝：除非 body.force === true（健康时重启 = 纯亏，必须写明是有意为之）；
//   ③ 运行时确实不健康时，只需确认，不需要 force。

/**
 * @param {object} o
 * @param {object} [o.body]   解析后的请求体（可为空）
 * @param {string} [o.query]  原始 query（用来接受 ?confirm=heal）
 * @param {{ok:boolean, detail?:string, pongAgeMs?:number}} [o.health] 当前 /healthz 判定
 * @returns {{ok:boolean, code?:number, error?:string, message?:string, forced?:boolean}}
 */
function checkHealRequest(o = {}) {
  const body = o.body && typeof o.body === 'object' ? o.body : {};
  const query = String(o.query || '');
  const confirmed = body.confirm === 'heal' || /(?:^|&)confirm=heal(?:&|$)/.test(query);
  const forced = body.force === true;
  const health = o.health || {};

  if (!confirmed) {
    return {
      ok: false,
      code: 400,
      error: 'confirm_required',
      message: '手动自愈会杀掉 aiserver（约 30–50 秒不可用），必须显式确认：请求体带 {"confirm":"heal"}，或 ?confirm=heal。',
    };
  }

  if (health.ok === true && !forced) {
    const age = Number(health.pongAgeMs);
    const ageText = Number.isFinite(age) && age >= 0 ? '最近 ' + Math.round(age / 1000) + 's 内有心跳' : '健康判定为正常';
    return {
      ok: false,
      code: 409,
      error: 'runtime_healthy',
      message: '运行时当前是健康的（' + ageText + (health.detail ? '；' + health.detail : '') + '），拒绝重启。'
        + '确实要强制重启（例如登录后重读 jwt），请在请求体带 {"confirm":"heal","force":true}。',
    };
  }

  return { ok: true, forced };
}

module.exports = { checkHealRequest };
