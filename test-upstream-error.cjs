// 上游错误分类的回归测试（4.5.21）
// 这份分类决定两件事：① 给用户看什么建议；② 要不要自动重试一次。
// 所以每条规则的"命中"与"不误命中"都要有用例 —— 误命中会让建议把人带偏、或做无用的重试。
const assert = require('assert');
const { classifyUpstreamError, isRetryableDbBusy, RULES } = require('./lib/upstream-error.cjs');

let n = 0, fail = 0;
const t = (name, fn) => {
  n++;
  try { fn(); console.log('  ✓ ' + name); }
  catch (e) { fail++; console.log('  ✗ ' + name + '  →  ' + e.message); }
};

// ---------- 真实故障原文（2026-12-05 03:55 的 statusDetail）----------
const REAL = 'Database error: Execution Error: error returned from database: (code: 5) database is locked';

t('识别 2026-12-05 那次真实故障的原文', () => {
  const v = classifyUpstreamError(REAL);
  assert.strictEqual(v.kind, 'db-locked');
  assert.strictEqual(v.transient, true);
  assert.ok(/数据库/.test(v.advice) && /重启运行时/.test(v.advice), v.advice);
});

t('db-locked 的各种写法都认（大小写 / busy / SQLITE_BUSY / code: 5）', () => {
  for (const s of [
    'database is locked',
    'DATABASE IS LOCKED',
    'sqlite: database is busy',
    'SQLITE_BUSY: cannot start a transaction',
    'error returned from database: (code: 5)',
    'code:5 database is locked',
  ]) {
    assert.strictEqual(classifyUpstreamError(s).kind, 'db-locked', s);
  }
});

t('db-locked 建议里必须写明"不是你的请求内容有问题"（避免用户改提示词）', () => {
  assert.ok(/不是你的请求内容有问题/.test(classifyUpstreamError(REAL).advice));
});

t('db-locked 建议里必须给出"重启运行时"这个可操作项', () => {
  assert.ok(/重启运行时/.test(classifyUpstreamError(REAL).advice));
});

// ---------- runtime-not-ready ----------
t('运行时未就绪的常见形态都认', () => {
  for (const s of [
    'create_chat_session 未返回 chat_session_id',
    '没有存活的 ai-agent',
    'agent offline',
    'not registered',
    'AGENT_OFFLINE',
  ]) {
    assert.strictEqual(classifyUpstreamError(s).kind, 'runtime-not-ready', s);
  }
});

t('runtime-not-ready 也是可重试的', () => {
  assert.strictEqual(classifyUpstreamError('create_chat_session 未返回 chat_session_id').transient, true);
});

// ---------- 其它 ----------
t('限流类识别', () => {
  for (const s of ['rate limit exceeded', 'Too Many Requests', 'HTTP 429', 'quota exceeded']) {
    assert.strictEqual(classifyUpstreamError(s).kind, 'rate-limited', s);
  }
});

t('模型不存在识别，且标记为"不该重试"', () => {
  const v = classifyUpstreamError('unknown model: foo');
  assert.strictEqual(v.kind, 'model-unavailable');
  assert.strictEqual(v.transient, false);
});

t('认不出的一律 unknown，且不给建议（不瞎猜）', () => {
  const v = classifyUpstreamError('some random failure');
  assert.strictEqual(v.kind, 'unknown');
  assert.strictEqual(v.advice, '');
});

t('空输入/非字符串不炸', () => {
  for (const s of ['', null, undefined, 0, {}, []]) {
    const v = classifyUpstreamError(s);
    assert.strictEqual(v.kind, 'unknown', String(s));
  }
});

// ---------- 不误命中（这几条最容易误伤）----------
t('不把普通超时误判成 db-locked', () => {
  assert.strictEqual(classifyUpstreamError('RPC 超时（30000ms）').transient, false);
});

t('不把"文件被占用"这类无关文案误判成 db-locked', () => {
  // 只有 database + lock/busy 同时出现才算；单纯的 "file is locked" 不算
  assert.notStrictEqual(classifyUpstreamError('file is locked by another process').kind, 'db-locked');
});

t('不把 "code: 500" 误判成 db-locked（只认 code 5）', () => {
  assert.notStrictEqual(classifyUpstreamError('upstream returned (code: 500)').kind, 'db-locked');
});

t('不把 "model is locked" 误判成 db-locked', () => {
  assert.notStrictEqual(classifyUpstreamError('model is locked to tenant').kind, 'db-locked');
});

// ---------- 重试判据 ----------
t('isRetryableDbBusy：只对 db-locked 为真', () => {
  assert.strictEqual(isRetryableDbBusy(REAL), true);
  assert.strictEqual(isRetryableDbBusy('create_chat_session 未返回 chat_session_id'), false);
  assert.strictEqual(isRetryableDbBusy('随便什么错误'), false);
});

t('规则表本身：每条都有 kind/re/transient/advice，顺序上 db-locked 在最前', () => {
  for (const r of RULES) {
    assert.ok(r.kind && r.re instanceof RegExp && typeof r.transient === 'boolean' && typeof r.advice === 'string', JSON.stringify(r.kind));
  }
  assert.strictEqual(RULES[0].kind, 'db-locked');
});

console.log(`\n合计 ${n - fail}/${n} 通过`);
process.exit(fail ? 1 : 0);
