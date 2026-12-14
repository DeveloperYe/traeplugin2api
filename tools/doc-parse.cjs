// 文档表格解析（纯函数）—— 4.5.5，4.5.6 加了「只解析指定章节」
//
// 由来：README 第 7 节的用例数表格被反复踩坑（表头带属性、单元格写「57 / 63」双分支、
// 用例数随文件数漂移）。这些判据原来内联在 tools/verify-docs.cjs 里，没法单测。
// 抽成纯函数后由 test-doc-parse.cjs 锁行为，verify-docs 只做 IO。
//
// 4.5.6：必须**限定在「## 7. 测试」章节内**解析。原来扫全文，而 4.5.6 的新章节里
// 也有一张以 `test-xxx.cjs` 开头的表格（讲这两起误伤），于是被当成 §7 的声明，凭空多出一个"缺失文件"。

/**
 * 取出 markdown 里某个二级标题到下一个二级标题之间的内容。
 * @param {string} md
 * @param {string} [heading='## 7. 测试'] 起始标题（按前缀匹配）
 * @returns {string|null} 找不到标题时返回 null
 */
function sliceSection(md, heading = '## 7. 测试') {
  const text = String(md || '');
  const start = text.indexOf(heading);
  if (start < 0) return null;
  const rest = text.slice(start + heading.length);
  const next = rest.search(/\n## /);
  return next < 0 ? rest : rest.slice(0, next);
}

/**
 * 从「测试章节」的表格里解析「测试文件 → 声明用例数」。
 * @param {string} md 整份文档
 * @param {object} [o]
 * @param {string} [o.heading] 章节标题；给了 null 表示解析全文
 * @returns {Map<string, number[]>}
 */
function parseTestCounts(md, o = {}) {
  const heading = o.heading === null ? null : (o.heading || '## 7. 测试');
  let text = String(md || '');
  if (heading) {
    const sec = sliceSection(text, heading);
    if (sec !== null) text = sec;      // 找到章节就只解析这一节
  }
  const out = new Map();
  const re = /^\|\s*`(test-[^`]+\.cjs)`[^|]*\|([^|]+)\|/gm;
  let m;
  while ((m = re.exec(text))) {
    const file = m[1];
    const nums = (m[2].match(/\d+/g) || []).map(Number);
    out.set(file, nums);
  }
  return out;
}

/**
 * 解析「# 全部单测（main：51 个文件 1239 个用例；feat/linux：52 个文件 1247 个用例）」
 * @param {string} md
 * @returns {null | {main?:{files:number,cases:number}, linux?:{files:number,cases:number}}}
 */
function parseTotalsLine(md) {
  const line = String(md || '').split(/\r?\n/).find((l) => l.includes('全部单测'));
  if (!line) return null;
  const out = {};
  for (const m of line.matchAll(/(main|feat\/linux)[：:]\s*(\d+)\s*个文件\s*(\d+)\s*(?:个)?用例/g)) {
    out[m[1] === 'main' ? 'main' : 'linux'] = { files: Number(m[2]), cases: Number(m[3]) };
  }
  return Object.keys(out).length ? out : null;
}

/**
 * 判断某个测试文件在文档里的声明是否包含实际用例数。
 * @param {Map<string, number[]>} table  parseTestCounts 的结果
 * @param {string} file
 * @param {number} actual
 * @returns {{ok:boolean, reason?:string}}
 */
function checkDeclaredCount(table, file, actual) {
  const nums = table.get(file);
  if (!nums) return { ok: false, reason: 'README 第 7 节未列' };
  if (!nums.length) return { ok: false, reason: 'README 该行没写数字' };
  if (!nums.includes(Number(actual))) return { ok: false, reason: 'README 写 ' + nums.join('/') + '，实际 ' + actual };
  return { ok: true };
}

module.exports = { parseTestCounts, parseTotalsLine, checkDeclaredCount, sliceSection };
