// 中止传播与传输层错误分类（4.1.0）
// 由来：客户端断开后 chat() 从不看 signal ⇒ handler 卡到看门狗（最长 240s）⇒ inflight 不释放
// ⇒ healer 的 canHeal() 一直 false ⇒ 自愈被永久挡住（2026-12-02 生产实测 6 次「有请求在跑，暂缓重启」）
const assert = require('assert');
const { raceAbort, makeAbortError, isTransportError } = require('./lib/trae.cjs');

let pass = 0, fail = 0;
const check = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (extra === undefined ? '' : '  → ' + JSON.stringify(extra))); }
};
const delay = (ms, v) => new Promise((r) => setTimeout(() => r(v), ms));

(async () => {
  // ---------- makeAbortError ----------
  {
    const e = makeAbortError();
    check('makeAbortError 是 Error', e instanceof Error);
    check('name = AbortError', e.name === 'AbortError');
    check('code = CLIENT_GONE', e.code === 'CLIENT_GONE');
  }

  // ---------- raceAbort ----------
  {
    check('无 signal 时原样返回', (await raceAbort(delay(5, 'v'), null)) === 'v');
    check('signal 未中止时正常返回', (await raceAbort(delay(5, 'v'), new AbortController().signal)) === 'v');

    const ac1 = new AbortController();
    const p1 = raceAbort(delay(200, 'late'), ac1.signal);
    setTimeout(() => ac1.abort(), 10);
    await p1.then(() => check('中止应当 reject', false), (e) => check('中止 → AbortError（及时，不用等 200ms）', e.name === 'AbortError'));

    const ac2 = new AbortController();
    ac2.abort();
    await raceAbort(delay(50, 'x'), ac2.signal).then(() => check('已中止的 signal 应立刻 reject', false), (e) => check('已中止的 signal 立刻 reject', e.name === 'AbortError'));

    await raceAbort(Promise.reject(new Error('boom')), new AbortController().signal)
      .then(() => check('原 promise 的错误要透传', false), (e) => check('原 promise 的错误透传', e.message === 'boom'));

    // 关键回归：中止后原 promise 迟到 resolve 不能把已 reject 的翻案
    const ac3 = new AbortController();
    let settled3 = null;      // 4.5.9：原来这里是 check(..., true) 恒真，改成记录真实结算结果
    const p3 = raceAbort(delay(60, 'late'), ac3.signal).then(
      (v) => { settled3 = 'resolved'; return v; },
      (e) => { settled3 = 'rejected'; throw e; },
    );
    ac3.abort();
    await p3.catch(() => {});
    await delay(80);
    check('中止后迟到 resolve 不改变结果（仍为 rejected）', settled3 === 'rejected', settled3);

    // 监听器不泄漏：多次调用后 listenerCount 归零
    const ac4 = new AbortController();
    for (let i = 0; i < 5; i++) await raceAbort(Promise.resolve(i), ac4.signal);
    const cnt = typeof ac4.signal.listenerCount === 'function' ? ac4.signal.listenerCount('abort') : 0;
    check('正常完成后不残留 abort 监听', cnt === 0, cnt);
  }

  // ---------- isTransportError ----------
  {
    const yes = [
      'Operation was not possible or timeout',
      'Socket is closed',
      'RPC 超时: model/model_list',
      '没有存活的 ai-agent（32 个 socket 全部对应的进程已退出）',
      'PING 发送失败: Socket is closed',
      '网关未连接上游',
      'read ECONNRESET',
      'connect ECONNREFUSED 127.0.0.1:18790',
      'write EPIPE',
    ];
    for (const m of yes) check('传输层错误: ' + m.slice(0, 40), isTransportError(m) === true, m);

    const no = ['aborted: client gone', '模型返回 400 invalid_request_error', 'prompt too long', '', null, undefined];
    for (const m of no) check('非传输层: ' + String(JSON.stringify(m)).slice(0, 30), isTransportError(m) === false, m);

    check('AbortError 不算传输层故障', isTransportError(makeAbortError()) === false);
  }

  console.log('\n合计 ' + (pass + fail) + ' 项：' + pass + ' 通过，' + fail + ' 失败');
  process.exit(fail ? 1 : 0);
})();
