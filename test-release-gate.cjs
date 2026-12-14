// 发布凭据判据的回归测试（4.5.18）
// 这份凭据决定"能不能推"，所以判据本身必须被钉住：每一条拒绝理由都要有正/反用例。
const assert = require('assert');
const { buildStamp, judgeStamp, STAMP_VERSION } = require('./tools/release-gate.cjs');

let n = 0, fail = 0;
const t = (name, fn) => {
  n++;
  try { fn(); console.log('  ✓ ' + name); }
  catch (e) { fail++; console.log('  ✗ ' + name + '  →  ' + e.message); }
};

const NOW = 1_800_000_000_000;
const HEAD = 'abcdef1234567890';
const good = () => buildStamp({
  head: HEAD, branch: 'main', now: NOW,
  windows: { files: 64, cases: 1482, ok: true },
  linux: { files: 63, cases: 1464, ok: true },
  mutation: { killed: 91, total: 91, ok: true },
});

// ---------- 通过路径 ----------
t('全绿凭据放行', () => {
  const v = judgeStamp({ stamp: good(), head: HEAD, branch: 'main', now: NOW });
  assert.strictEqual(v.ok, true, v.reason);
});

t('短哈希也能比（存 12 位、给 40 位 full hash）', () => {
  const v = judgeStamp({ stamp: good(), head: HEAD + 'ffffffffffffffffffff', branch: 'main', now: NOW });
  assert.strictEqual(v.ok, true, v.reason);
});

t('--fast 凭据允许没有变异记录', () => {
  const s = buildStamp({ head: HEAD, branch: 'main', now: NOW, windows: { ok: true }, linux: { files: 60, cases: 1400, ok: true }, mutation: null, fast: true });
  assert.strictEqual(judgeStamp({ stamp: s, head: HEAD, branch: 'main', now: NOW }).ok, true);
});

// ---------- 拒绝路径（每条理由都要有）----------
t('没有凭据 → 拒绝', () => {
  const v = judgeStamp({ stamp: null, head: HEAD, branch: 'main', now: NOW });
  assert.strictEqual(v.ok, false);
  assert.ok(/没有发布闸门凭据/.test(v.reason), v.reason);
});

t('凭据版本不符 → 拒绝', () => {
  const s = { ...good(), version: 999 };
  assert.ok(/版本不符/.test(judgeStamp({ stamp: s, head: HEAD, branch: 'main', now: NOW }).reason));
});

t('HEAD 变了 → 拒绝（改代码必须重跑）', () => {
  const v = judgeStamp({ stamp: good(), head: 'ffffffffffff', branch: 'main', now: NOW });
  assert.strictEqual(v.ok, false);
  assert.ok(/HEAD 变了/.test(v.reason), v.reason);
});

t('分支不符 → 拒绝（main 的凭据不能推 linux）', () => {
  const v = judgeStamp({ stamp: good(), head: HEAD, branch: 'feat/linux', now: NOW });
  assert.strictEqual(v.ok, false);
  assert.ok(/分支不符/.test(v.reason), v.reason);
});

t('凭据过期 → 拒绝', () => {
  const v = judgeStamp({ stamp: good(), head: HEAD, branch: 'main', now: NOW + 7 * 3600e3 });
  assert.strictEqual(v.ok, false);
  assert.ok(/过期/.test(v.reason), v.reason);
});

t('Linux 端没通过 → 拒绝（这条是核心）', () => {
  const s = { ...good(), linux: { files: 63, cases: 1464, ok: false } };
  const v = judgeStamp({ stamp: s, head: HEAD, branch: 'main', now: NOW });
  assert.strictEqual(v.ok, false);
  assert.ok(/Linux 端没有通过/.test(v.reason), v.reason);
});

t('Linux 端缺失（只跑了本机）→ 拒绝', () => {
  const s = { ...good(), linux: null };
  const v = judgeStamp({ stamp: s, head: HEAD, branch: 'main', now: NOW });
  assert.strictEqual(v.ok, false);
  assert.ok(/Linux 端没有通过/.test(v.reason), v.reason);
});

t('Linux 记 ok 但用例数为 0 → 仍拒绝（等于没验）', () => {
  const s2 = { ...good(), linux: { files: 0, cases: 0, ok: true } };
  const v = judgeStamp({ stamp: s2, head: HEAD, branch: 'main', now: NOW });
  assert.strictEqual(v.ok, false);
  assert.ok(/Linux 端没有通过记录/.test(v.reason), v.reason);
});

t('Linux 有 ok 且 cases>0 → 放行', () => {
  const s3 = { ...good(), linux: { files: 60, cases: 1400, ok: true } };
  assert.strictEqual(judgeStamp({ stamp: s3, head: HEAD, branch: 'main', now: NOW }).ok, true);
});

t('--only 跑出来的凭据 → 拒绝（只跑了一部分闸门）', () => {
  const s2 = buildStamp({ head: HEAD, branch: 'main', now: NOW, windows: { ok: true },
    linux: { files: 60, cases: 1400, ok: true }, mutation: { killed: 105, total: 105, ok: true }, only: 'lock' });
  const v = judgeStamp({ stamp: s2, head: HEAD, branch: 'main', now: NOW });
  assert.strictEqual(v.ok, false);
  assert.ok(/--only lock/.test(v.reason), v.reason);
});

t('only 为空字符串 → 不误伤（全量跑出来的凭据照常放行）', () => {
  const s3 = buildStamp({ head: HEAD, branch: 'main', now: NOW, windows: { ok: true },
    linux: { files: 60, cases: 1400, ok: true }, mutation: { killed: 105, total: 105, ok: true }, only: '' });
  assert.strictEqual(judgeStamp({ stamp: s3, head: HEAD, branch: 'main', now: NOW }).ok, true);
});

t('本机没过 → 拒绝', () => {
  const s = { ...good(), windows: { ok: false } };
  assert.ok(/本机单测没有通过/.test(judgeStamp({ stamp: s, head: HEAD, branch: 'main', now: NOW }).reason));
});

t('变异没全杀 → 拒绝', () => {
  const s = { ...good(), mutation: { killed: 90, total: 91, ok: true } };
  const v = judgeStamp({ stamp: s, head: HEAD, branch: 'main', now: NOW });
  assert.strictEqual(v.ok, false);
  assert.ok(/变异未全杀/.test(v.reason), v.reason);
});

t('变异记录缺失（非 --fast）→ 拒绝', () => {
  const s = { ...good(), mutation: null };
  assert.ok(/变异测试没有通过/.test(judgeStamp({ stamp: s, head: HEAD, branch: 'main', now: NOW }).reason));
});

t('空输入不抛异常', () => {
  assert.strictEqual(judgeStamp().ok, false);
  assert.strictEqual(judgeStamp({}).ok, false);
});

// ---------- buildStamp 形状 ----------
t('buildStamp 记下版本/HEAD 前 12 位/分支/时间/fast', () => {
  const s = good();
  assert.strictEqual(s.version, STAMP_VERSION);
  assert.strictEqual(s.head, HEAD.slice(0, 12));
  assert.strictEqual(s.branch, 'main');
  assert.strictEqual(s.at, NOW);
  assert.strictEqual(s.fast, false);
});

console.log(`\n合计 ${n - fail}/${n} 通过`);
process.exit(fail ? 1 : 0);
