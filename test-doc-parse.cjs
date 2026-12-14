// 文档表格解析（4.5.5）
const { parseTestCounts, parseTotalsLine, checkDeclaredCount, sliceSection } = require('./tools/doc-parse.cjs');

let pass = 0, fail = 0;
const check = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (extra === undefined ? '' : '  → ' + JSON.stringify(extra))); }
};

// ---------- parseTestCounts ----------
{
  const md = [
    '| 文件 | 用例 | 说明 |',
    '| --- | --- | --- |',
    '| `test-a.cjs` | 57 | 单分支 |',
    '| `test-b.cjs` | 57 / 63 | 双分支写法 |',
    '| `test-c.cjs` | 1 | 表格首格允许后缀（注） |',
    '|  `test-d.cjs`  |  12  | 前后空格 |',
  ].join('\n');
  const t = parseTestCounts(md);
  check('单分支读成 [57]', JSON.stringify(t.get('test-a.cjs')) === '[57]', t.get('test-a.cjs'));
  check('双分支读成 [57,63]', JSON.stringify(t.get('test-b.cjs')) === '[57,63]', t.get('test-b.cjs'));
  check('首格允许后缀', t.get('test-c.cjs') && t.get('test-c.cjs')[0] === 1);
  check('前后空格不影响', t.get('test-d.cjs') && t.get('test-d.cjs')[0] === 12, t.get('test-d.cjs'));
  check('没列的文件返回 undefined', t.get('test-zzz.cjs') === undefined);
  check('空输入返回空 Map', parseTestCounts('').size === 0);
  check('非表格文本不误抓', parseTestCounts('test-a.cjs 57\n随便写点').size === 0);
}

// ---------- parseTotalsLine ----------
{
  const md = '# 全部单测（main：51 个文件 1239 个用例；feat/linux：52 个文件 1247 个用例）\n其它内容';
  const t = parseTotalsLine(md);
  check('解析 main 文件数/用例数', t && t.main.files === 51 && t.main.cases === 1239, t);
  check('解析 linux 文件数/用例数', t && t.linux.files === 52 && t.linux.cases === 1247, t);
  check('没有该行 → null', parseTotalsLine('# 标题\n正文') === null);
  const half = parseTotalsLine('# 全部单测（main：3 个文件 30 个用例）');
  check('只有 main 也能解析', half && half.main.cases === 30 && half.linux === undefined, half);
  const colonVariant = parseTotalsLine('# 全部单测（main: 4 个文件 40 个用例；feat/linux: 5 个文件 50 个用例）');
  check('半角冒号也认', colonVariant && colonVariant.main.cases === 40 && colonVariant.linux.cases === 50, colonVariant);
}

// ---------- 章节限定（4.5.6）----------
{
  const md = [
    '# 标题',
    '',
    '| `test-outside.cjs` | 99 | 章节外的表格，不该被当成 §7 声明 |',
    '',
    '## 7. 测试',
    '',
    '| `test-inside.cjs` | 12 | 真正的声明 |',
    '',
    '## 8. 常见问题',
    '',
    '| `test-after.cjs` | 34 | 后面章节的表格也不算 |',
  ].join('\n');
  const t = parseTestCounts(md);
  check('只解析 §7 章节内的表格', t.has('test-inside.cjs') && !t.has('test-outside.cjs') && !t.has('test-after.cjs'), [...t.keys()]);
  const all = parseTestCounts(md, { heading: null });
  check('heading:null 时解析全文（保持旧行为可用）', all.size === 3, all.size);
  const noSec = parseTestCounts('| `test-x.cjs` | 5 | 没有章节标题的文档 |');
  check('找不到 §7 标题时退回全文解析', noSec.get('test-x.cjs') && noSec.get('test-x.cjs')[0] === 5, [...noSec.keys()]);
  check('sliceSection 能切出章节', /test-inside/.test(sliceSection(md)) && !/test-after/.test(sliceSection(md)));
  check('sliceSection 找不到标题返回 null', sliceSection('# 只有标题') === null);
}

// ---------- checkDeclaredCount ----------
{
  const t = parseTestCounts('| `test-x.cjs` | 57 / 63 | 说 |');
  check('命中多分支任一值 → ok', checkDeclaredCount(t, 'test-x.cjs', 63).ok === true);
  check('不在声明里 → 给出实际与声明', (() => {
    const r = checkDeclaredCount(t, 'test-x.cjs', 99);
    return r.ok === false && /57\/63/.test(r.reason) && /99/.test(r.reason);
  })());
  check('未列的文件 → 未列', checkDeclaredCount(t, 'test-y.cjs', 5).reason === 'README 第 7 节未列');
  const empty = new Map([['test-z.cjs', []]]);
  check('列了但没数字 → 明确报错', checkDeclaredCount(empty, 'test-z.cjs', 3).reason === 'README 该行没写数字');
}

console.log('\n合计 ' + (pass + fail) + ' 项：' + pass + ' 通过，' + fail + ' 失败');
process.exit(fail ? 1 : 0);
