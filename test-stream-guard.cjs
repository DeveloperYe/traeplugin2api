// test-stream-guard.cjs —— 4.5.24 流式保守判据（纯函数）
// 由来：db-busy 重试因 `!res.headersSent` 恒为 false 而长期失效（metrics 恒 0）；
//       上游报错但吐过思考时静默成功，客户端收到空手停。
const { canRetryDbBusy, isFailedNoContent, COMPLETED_STATUS, resolveIdleMs } = require('./lib/stream-guard.cjs');

let pass = 0, fail = 0;
const check = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (extra === undefined ? '' : ' → ' + JSON.stringify(extra).slice(0, 200))); }
};

console.log('=== canRetryDbBusy（4.5.30：多次重试 + 总预算）===');
const ok = { retries: 0, maxRetries: 3, budgetExhausted: false, clientGone: false, anyDeltaSent: false };
check('全条件满足 → 可重试', canRetryDbBusy(ok) === true);
check('第 2 次（retries=2 < 3）→ 仍可重试', canRetryDbBusy({ ...ok, retries: 2 }) === true);
check('已到重试上限（retries=3）→ 不再重试', canRetryDbBusy({ ...ok, retries: 3 }) === false);
check('总预算用完 → 不重试', canRetryDbBusy({ ...ok, budgetExhausted: true }) === false);
check('客户端已断开 → 不重试', canRetryDbBusy({ ...ok, clientGone: true }) === false);
// 这条是 4.5.24 的核心修复：发过 delta（正文或思考）就不能重试
check('已发过 delta（正文或思考）→ 不重试', canRetryDbBusy({ ...ok, anyDeltaSent: true }) === false);
check('只发过 SSE 头（anyDeltaSent=false）→ 仍可重试', canRetryDbBusy({ ...ok, anyDeltaSent: false }) === true);
check('空入参 → 不重试（默认保守）', canRetryDbBusy() === false);
check('缺 maxRetries → 不重试（默认保守）', canRetryDbBusy({ retries: 0, budgetExhausted: false, clientGone: false, anyDeltaSent: false }) === false);
check('maxRetries=0 → 不重试', canRetryDbBusy({ ...ok, maxRetries: 0 }) === false);

console.log('\n=== isFailedNoContent ===');
const base = { content: '', calls: 0, errMsg: 'database is locked', status: 'error' };
check('上游报错 + 无正文无调用 → true', isFailedNoContent(base) === true);
check('有正文 → false（正常回答）', isFailedNoContent({ ...base, content: '答案' }) === false);
check('有工具调用 → false（工具路径正常）', isFailedNoContent({ ...base, calls: 2 }) === false);
check('无 errMsg → false（不是上游报错）', isFailedNoContent({ ...base, errMsg: '' }) === false);
check('无 errMsg(null) → false', isFailedNoContent({ ...base, errMsg: null }) === false);
check('status=completed → false（模型自己停，不动它）', isFailedNoContent({ ...base, status: 'completed' }) === false);
check('status=ok → false', isFailedNoContent({ ...base, status: 'ok' }) === false);
check('status=success → false', isFailedNoContent({ ...base, status: 'success' }) === false);
check('status=done → false', isFailedNoContent({ ...base, status: 'done' }) === false);
check('status 大写 COMPLETED → false（大小写不敏感）', isFailedNoContent({ ...base, status: 'COMPLETED' }) === false);
check('status=upstream_error → true', isFailedNoContent({ ...base, status: 'upstream_error' }) === true);
check('status=upstream_interrupted → true', isFailedNoContent({ ...base, status: 'upstream_interrupted' }) === true);
check('status 为空 → false（状态未知时不误报）', isFailedNoContent({ ...base, status: '' }) === false);
check('只有空白正文 → true', isFailedNoContent({ ...base, content: '   \n\t ' }) === true);
check('空入参 → false', isFailedNoContent() === false);

console.log('\n=== 常量 ===');
check('COMPLETED_STATUS 是正则', COMPLETED_STATUS instanceof RegExp);
check('COMPLETED_STATUS 匹配 completed/ok/done', ['completed', 'ok', 'done', 'success', 'complete'].every((x) => COMPLETED_STATUS.test(x)));
check('COMPLETED_STATUS 不匹配 error/timeout', !['error', 'upstream_error', 'idle_timeout'].some((x) => COMPLETED_STATUS.test(x)));

console.log('\n=== resolveIdleMs（4.5.26：0 = 不限时）===');
check('未设置 → 默认 600000', resolveIdleMs({ dflt: 600000 }) === 600000);
check('★ 配置 0 → 0（不限时，4.5.26 修复点）', resolveIdleMs({ cfgVal: 0, dflt: 600000 }) === 0, resolveIdleMs({ cfgVal: 0, dflt: 600000 }));
check('配置 240000 → 240000', resolveIdleMs({ cfgVal: 240000, dflt: 600000 }) === 240000);
check('★ 环境变量 0 覆盖配置 → 0', resolveIdleMs({ envVal: '0', cfgVal: 240000, dflt: 600000 }) === 0);
check('环境变量空串 → 回退配置', resolveIdleMs({ envVal: '', cfgVal: 90000, dflt: 600000 }) === 90000);
check('环境变量优先于配置', resolveIdleMs({ envVal: '120000', cfgVal: 240000, dflt: 600000 }) === 120000);
check('非法值 → 默认', resolveIdleMs({ cfgVal: 'abc', dflt: 600000 }) === 600000);
check('负值 → 默认', resolveIdleMs({ cfgVal: -5, dflt: 600000 }) === 600000);
check('cfgVal=null → 默认', resolveIdleMs({ cfgVal: null, dflt: 600000 }) === 600000);
check('自定义默认值生效', resolveIdleMs({ dflt: 300000 }) === 300000);

console.log('\n  合计 ' + (pass + fail) + ' 项：' + pass + ' 通过，' + fail + ' 失败');
process.exit(fail ? 1 : 0);
