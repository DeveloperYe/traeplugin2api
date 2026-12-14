// 手动自愈的准入判据（4.5.0）
const { checkHealRequest } = require('./lib/heal-guard.cjs');

let pass = 0, fail = 0;
const check = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (extra === undefined ? '' : '  → ' + JSON.stringify(extra))); }
};
const HEALTHY = { ok: true, detail: '已连上上游', pongAgeMs: 5000 };
const SICK = { ok: false, detail: '连接在，但最近没有任何入站帧', pongAgeMs: 90000 };

// ---------- ① 必须确认 ----------
{
  const a = checkHealRequest({ body: {}, health: HEALTHY });
  check('没有 confirm → 400 confirm_required', a.ok === false && a.code === 400 && a.error === 'confirm_required', a);
  check('提示里写明代价与写法', /30–50 秒/.test(a.message) && /confirm/.test(a.message), a.message);
  check('body 为 null 不炸', checkHealRequest({ body: null, health: HEALTHY }).error === 'confirm_required');
  check('错拼 confirm 也拒绝', checkHealRequest({ body: { confirm: 'yes' }, health: HEALTHY }).ok === false);
  const q = checkHealRequest({ body: {}, query: 'x=1&confirm=heal', health: SICK });
  check('?confirm=heal 视为已确认', q.ok === true, q);
}

// ---------- ② 健康时拒绝 ----------
{
  const a = checkHealRequest({ body: { confirm: 'heal' }, health: HEALTHY });
  check('健康时只带 confirm → 409 runtime_healthy', a.ok === false && a.code === 409 && a.error === 'runtime_healthy', a);
  check('说明健康证据（心跳秒数）', /5s 内有心跳/.test(a.message), a.message);
  check('给出 force 的写法', /force/.test(a.message));
  const b = checkHealRequest({ body: { confirm: 'heal', force: true }, health: HEALTHY });
  check('confirm + force → 放行且标记 forced', b.ok === true && b.forced === true, b);
  const c = checkHealRequest({ body: { confirm: 'heal', force: 'true' }, health: HEALTHY });
  check('force 必须是布尔 true（字符串不算）', c.ok === false && c.error === 'runtime_healthy', c);
}

// ---------- ③ 不健康时只需确认 ----------
{
  const a = checkHealRequest({ body: { confirm: 'heal' }, health: SICK });
  check('不健康 + confirm → 放行', a.ok === true && a.forced === false, a);
  const b = checkHealRequest({ body: { confirm: 'heal' }, health: { ok: false } });
  check('health 缺字段也不拦', b.ok === true);
  const c = checkHealRequest({ body: { confirm: 'heal' } });
  check('完全不给 health → 放行（只在确认这一层把关）', c.ok === true);
}

console.log('\n合计 ' + (pass + fail) + ' 项：' + pass + ' 通过，' + fail + ' 失败');
process.exit(fail ? 1 : 0);
