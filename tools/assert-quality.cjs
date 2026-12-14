// 「断言质量」扫描：找出**恒真**的断言（纯函数，无 IO）—— 4.5.9
//
// 由来：4.5.8 的变异测试发现 `test-request-validate.cjs` 里写着
//     check('agent_type=chat/builder/builder_with_mcp', AGENT_TYPES.every((t) => ok({ agent_type: t })));
// 断言对象与被测常量是同一个东西 —— 从白名单里删掉一个值，它照样是绿的。
// 这类断言语法正确、读起来也像在验证，但永远不会失败。用变异测试能抓到，代价是每条都要跑一遍测试；
// 这里把它做成静态扫描，进全量单测，CI 也会拦。
//
// 检出的模式（都会让断言恒真或几乎恒真）：
//   ① CONST.every(...) 且同一行没有字符串字面量      → 拿常量测自己
//   ② X === X / X !== X（两侧同一标识符）            → 自比
//   ③ .length >= 0 / .length > -1                    → 长度恒真
//   ④ check('…', true) / assert(true)                → 直接写死真
//   ⑤ CONST.includes(CONST[i]) / CONST.indexOf(CONST…)  → 用常量证明常量
//
// 只看非注释行；`// tautology-ok:` 标记的行跳过（允许极少数确实要写死的场合，必须在注释里说明理由）。

const MARK_OK = /tautology-ok:/;
const COMMENT = /^\s*(\/\/|\*|\/\*)/;
const STRING_LIT = /'[^']*'|"[^"]*"|`[^`]*`/;

/** 一行里是否含字符串字面量（用于判断 every 是不是拿常量测自己） */
function hasStringLiteral(line) {
  return STRING_LIT.test(line);
}

/** 该行像不像「在正则里匹配源码文本」（这类行里的 a === b 是在描述别的代码，不是真比较） */
function looksLikeSourceMatcher(line) {
  return /\\\(|\\\.|\\\$|\/\.test\(/.test(line);
}

/**
 * 扫一段代码的文本行。
 * @param {string} text
 * @returns {{line:number, kind:string, text:string, why:string}[]}
 */
function findTautologies(text) {
  const out = [];
  const lines = String(text || '').split(/\r?\n/);
  lines.forEach((line, i) => {
    if (!line.trim() || COMMENT.test(line) || MARK_OK.test(line)) return;
    const t = line.trim();

    // ① CONST.every(...) 且**参数里**没有字面量（check 的标签也算字面量，所以只看 every 之后的部分）
    const every = /\b([A-Z][A-Z0-9_]{2,})\.every\s*\(/.exec(line);
    if (every && !hasStringLiteral(line.slice(every.index + every[0].length))) {
      out.push({ line: i + 1, kind: 'const-every', text: t, why: every[1] + '.every(...) 在用它自己证明自己（参数里没有字面量）' });
      return;
    }

    // ② 自比 X === X / X !== X（支持点号路径；左侧不许紧跟在 . 之后，否则 r.rows.length 与 rows.length 会误判）
    const selfCmp = /(?<![\w$.])([A-Za-z_$][\w$]*(?:\.[\w$]+)*)\s*(===|!==)\s*\1\b/.exec(line);
    if (selfCmp && !looksLikeSourceMatcher(line)) {
      out.push({ line: i + 1, kind: 'self-compare', text: t, why: selfCmp[1] + ' 与自身比较（永远成立/永远不成立）' });
      return;
    }

    // ③ 长度恒真
    if (/\.length\s*>=\s*0\b/.test(line) || /\.length\s*>\s*-1\b/.test(line)) {
      out.push({ line: i + 1, kind: 'length-trivial', text: t, why: '长度 >= 0 恒真' });
      return;
    }

    // ④ 直接写死 true
    if (/\b(check|assert(?:\.ok)?)\s*\(\s*(?:'[^']*'\s*,\s*|"[^"]*"\s*,\s*)?true\s*\)/.test(line)) {
      out.push({ line: i + 1, kind: 'literal-true', text: t, why: '断言直接写死 true' });
      return;
    }

    // ⑤ 用常量证明常量
    const selfIncludes = /\b([A-Z][A-Z0-9_]{2,})\.(includes|indexOf|find)\s*\(\s*\1\b/.exec(line);
    if (selfIncludes) {
      out.push({ line: i + 1, kind: 'const-self-includes', text: t, why: selfIncludes[1] + ' 拿自己当参数' });
    }
  });
  return out;
}

module.exports = { findTautologies };
