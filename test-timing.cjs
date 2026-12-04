// 测试耗时统计的回归测试（4.5.20）
// 这份统计只做提示、不改退出码，所以判据必须"不该报的绝不报"（否则没人看），
// "该报的一定报"（否则起不到审视作用）。
const assert = require('assert');
const { median, slowFiles, slowReport } = require('./tools/timing.cjs');

let n = 0, fail = 0;
const t = (name, fn) => {
  n++;
  try { fn(); console.log('  ✓ ' + name); }
  catch (e) { fail++; console.log('  ✗ ' + name + '  →  ' + e.message); }
};

// ---------- median ----------
t('中位数：奇数个取中间', () => {
  assert.strictEqual(median([3, 1, 2]), 2);
});

t('中位数：偶数个取中间两数均值', () => {
  assert.strictEqual(median([4, 1, 3, 2]), 2.5);
});

t('中位数：空数组 / 非数组 → 0', () => {
  assert.strictEqual(median([]), 0);
  assert.strictEqual(median(null), 0);
  assert.strictEqual(median(undefined), 0);
});

t('中位数：忽略非数字（NaN/字符串）', () => {
  assert.strictEqual(median([10, NaN, 'x', 20]), 15);
});

t('中位数：不受个别极慢值影响（这是选它而不是均值的原因）', () => {
  // 均值会被 100000 拉到 20000，中位数仍是 10
  assert.strictEqual(median([10, 10, 10, 100000]), 10);
});

// ---------- slowFiles ----------
const ROWS = [
  { file: 'a.cjs', ms: 10 },
  { file: 'b.cjs', ms: 12 },
  { file: 'c.cjs', ms: 11 },
  { file: 'slow.cjs', ms: 300 },
];

t('慢文件：> 3× 中位数才报（300ms vs 中位数 11.5ms）', () => {
  const v = slowFiles(ROWS);
  assert.strictEqual(v.median, 11.5);
  assert.deepStrictEqual(v.slow.map((x) => x.file), ['slow.cjs']);
  assert.strictEqual(v.slow[0].ratio, 26.1);
});

t('慢文件：刚好等于 3× 不报（边界不含）', () => {
  const rows = [{ file: 'a', ms: 10 }, { file: 'b', ms: 10 }, { file: 'c', ms: 30 }];
  // 中位数 10，c 是 30 = 3× → 不报
  assert.deepStrictEqual(slowFiles(rows).slow, []);
});

t('慢文件：中位数为 0 时不报（避免全是 1ms 的瞬时测试被报成无限倍）', () => {
  const v = slowFiles([{ file: 'a', ms: 0 }, { file: 'b', ms: 0 }, { file: 'c', ms: 5 }]);
  assert.deepStrictEqual(v.slow, []);
});

t('慢文件：多个慢文件按耗时降序', () => {
  const rows = [
    { file: 'x.cjs', ms: 1000 }, { file: 'y.cjs', ms: 500 },
    { file: 'a.cjs', ms: 10 }, { file: 'b.cjs', ms: 10 }, { file: 'c.cjs', ms: 10 },
  ];
  const v = slowFiles(rows);
  assert.deepStrictEqual(v.slow.map((x) => x.file), ['x.cjs', 'y.cjs']);
});

t('慢文件：factor 可调（300ms 是中位数 11.5ms 的 26 倍；factor=30 才不报）', () => {
  assert.deepStrictEqual(slowFiles(ROWS, 30).slow, []);
  assert.deepStrictEqual(slowFiles(ROWS, 20).slow.map((x) => x.file), ['slow.cjs']);
});

t('慢文件：factor 非法时回落到 3', () => {
  assert.deepStrictEqual(slowFiles(ROWS, 0).slow.map((x) => x.file), ['slow.cjs']);
  assert.deepStrictEqual(slowFiles(ROWS, -5).slow.map((x) => x.file), ['slow.cjs']);
});

t('慢文件：忽略 ms 非数字的行', () => {
  const v = slowFiles([...ROWS, { file: 'bad.cjs', ms: NaN }, { file: 'bad2.cjs' }, null]);
  assert.deepStrictEqual(v.slow.map((x) => x.file), ['slow.cjs']);
});

t('慢文件：空输入不炸', () => {
  assert.deepStrictEqual(slowFiles([]).slow, []);
  assert.deepStrictEqual(slowFiles(null).slow, []);
});

// ---------- slowReport ----------
t('报告文本：含文件名、耗时、倍数', () => {
  const s = slowReport(ROWS);
  assert.ok(/慢文件/.test(s), s);
  assert.ok(/slow\.cjs/.test(s) && /300ms/.test(s) && /×/.test(s), s);
  assert.ok(/3× 中位数/.test(s), s);
});

t('报告文本：没有慢文件时是空串（不打印噪音）', () => {
  assert.strictEqual(slowReport([{ file: 'a', ms: 5 }, { file: 'b', ms: 5 }]), '');
});

t('报告文本：多个慢文件用顿号分隔、单个不带分隔符', () => {
  const one = slowReport(ROWS);
  assert.ok(!one.includes('、'), one);
});

console.log(`\n合计 ${n - fail}/${n} 通过`);
process.exit(fail ? 1 : 0);
