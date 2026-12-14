// 「未引用的顶层常量」扫描（纯函数，无 IO）—— 4.5.10
//
// 由来：4.5.9 里 `lib/call-parse.cjs` 的 `CALL_WORD` 是死常量（改它毫无效果），
// 是靠变异测试"存活"才发现的；随后审计脚本一次就抓出 `aha.cjs::TOOLCHAINS`、
// `workspace-check.cjs::WS_WORDS` 两处同类。既然能静态扫，就让它进全量单测。
//
// 判据：
//   · 只认顶格（^ 开头、无缩进）的 `const UPPER_CASE =` —— 它们通常是"可调参数/白名单/正则"；
//   · 同名标识符在该文件里出现次数 <= 1（只有定义）且**其他文件也没有引用** → 判为未使用；
//   · 被 `module.exports` 导出的不算（外部会用到）；
//   · 需要保留的写 `// dead-const-ok: 理由`（当前 0 处）。

const DECL = /^const ([A-Z][A-Z0-9_]{2,})\s*=/;
const MARK = /dead-const-ok:/;

/**
 * @param {{file:string, text:string}[]} sources
 * @returns {{file:string, name:string, line:number}[]}
 */
function findUnusedTopConsts(sources) {
  const files = Array.isArray(sources) ? sources : [];
  const all = files.map((f) => ({ file: f.file, text: String(f.text || '') }));
  const out = [];
  for (const f of all) {
    const lines = f.text.split(/\r?\n/);
    const own = new Map();     // name -> 出现次数
    const declared = new Map(); // name -> line
    lines.forEach((line, i) => {
      const m = DECL.exec(line);
      if (!m) return;
      if (MARK.test(line) || (i > 0 && MARK.test(lines[i - 1]))) return;   // 显式豁免
      declared.set(m[1], i + 1);
      own.set(m[1], (own.get(m[1]) || 0) + 1);
    });
    if (!declared.size) continue;
    // 统计引用次数（去掉定义行本身）
    for (const [name, lineNo] of declared) {
      const re = new RegExp('\\b' + name + '\\b', 'g');
      let uses = 0;
      lines.forEach((line, i) => {
        if (i + 1 === lineNo) return;
        if (/^\s*\/\//.test(line)) return;                                  // 注释里的提及不算使用
        uses += (line.match(re) || []).length;
      });
      // 被导出也算使用
      const exported = new RegExp('module\\.exports\\s*=\\s*\\{[^}]*\\b' + name + '\\b').test(f.text);
      const usedElsewhere = all.some((g) => g.file !== f.file && new RegExp('\\b' + name + '\\b').test(g.text));
      if (!uses && !exported && !usedElsewhere) out.push({ file: f.file, name, line: lineNo });
    }
  }
  return out;
}

module.exports = { findUnusedTopConsts };
