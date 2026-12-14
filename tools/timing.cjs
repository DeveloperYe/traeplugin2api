// 测试耗时统计（纯函数）—— 4.5.20
//
// 由来（第十九轮审查的待办）：`test-http-integration.cjs` 偶发红了一次，我花了一轮时间去猜。
// 那次它的耗时其实很可能是全量里最长的（每例都真起网关子进程）——**如果有"慢文件"报告，早该被审视**。
// 所以 run-tests 现在记录每个文件的耗时，并把明显偏离中位数的单列出来：
//   · 判别用中位数（不受个别极慢值影响），倍数默认 3；
//   · 结果只做**提示**，不改变退出码 —— 慢不一定错，但慢得离谱就值得看一眼。

/** 中位数（空数组返回 0；偶数个取中间两数均值） */
function median(nums) {
  const a = (Array.isArray(nums) ? nums : []).map(Number).filter((x) => Number.isFinite(x)).sort((x, y) => x - y);
  if (!a.length) return 0;
  const mid = a.length >> 1;
  return a.length % 2 ? a[mid] : (a[mid - 1] + a[mid]) / 2;
}

/**
 * 挑出明显偏慢的文件。
 * @param {Array<{file:string, ms:number}>} rows
 * @param {number} [factor=3]
 * @returns {{ median:number, slow:Array<{file:string, ms:number, ratio:number}> }}
 */
function slowFiles(rows, factor = 3) {
  const list = (Array.isArray(rows) ? rows : []).filter((r) => r && Number.isFinite(Number(r.ms)));
  const med = median(list.map((r) => r.ms));
  const f = Number(factor) > 0 ? Number(factor) : 3;
  // 中位数为 0（全是瞬时测试）时不报，否则任何 1ms 都会变成"无限倍"
  if (!(med > 0)) return { median: med, slow: [] };
  const slow = list
    .filter((r) => Number(r.ms) > med * f)
    .map((r) => ({ file: String(r.file), ms: Number(r.ms), ratio: Math.round((Number(r.ms) / med) * 10) / 10 }))
    .sort((a, b) => b.ms - a.ms);
  return { median: med, slow };
}

/** 一行式的"慢文件"提示文本（没有慢文件时返回空串） */
function slowReport(rows, factor = 3) {
  const { median: med, slow } = slowFiles(rows, factor);
  if (!slow.length) return '';
  return '⏱ 慢文件（> ' + factor + '× 中位数 ' + Math.round(med) + 'ms）：' +
    slow.map((s) => s.file + ' ' + Math.round(s.ms) + 'ms（' + s.ratio + '×）').join('、');
}

module.exports = { median, slowFiles, slowReport };
