// 「可移植性」扫描：找出会让测试在别的机器/别的平台跑不起来的东西（纯函数）—— 4.5.14
//
// 由来：4.5.13 修了两个硬编码绝对路径的 require（`D:/Users/Administrator/.../lib/x.cjs`），
// 它们在本机能跑**纯粹因为那个路径恰好存在**；`feat/linux` 分支必然失败。
// 第七轮还踩过「cwd 依赖」同类问题。所以把「测试的运行前提」做成可扫描的判据。
//
// 只查**真的依赖环境**的写法，不查"作为数据出现的 Windows 路径"：
//   · `parseCalls('CALL read {"path":"D:\\a\\b.py"}')` 里的 D:\ 是被测输入，属于正当用法；
//   · 而 `require("D:/...")`、`fs.readFileSync("C:\\Windows\\...")` 才是环境依赖。
//
// 检出四类：
//   ① require-abs      require("X:/…") 或 require("X:\\…")
//   ② fs-abs           直接读/写真实绝对路径（readFileSync / existsSync / readdirSync … 传入 X:\…）
//   ③ win-only-cmd     调用 powershell / pwsh / .cmd / Get-CimInstance / netstat 等（Linux 上没有）
//   ④ win-env-var      使用 USERPROFILE / APPDATA / windir 等 Windows 专有环境变量
//
// 允许例外：该行或上一行写 `// portability-ok: 理由`（当前 0 处）。

const MARK = /portability-ok:/;
const COMMENT = /^\s*(\/\/|\*|\/\*)/;

const PATTERNS = [
  { kind: 'require-abs', re: /require\(\s*["']([A-Za-z]:[\\/][^"']*)["']\s*\)/ },
  { kind: 'fs-abs', re: /(?:readFileSync|writeFileSync|existsSync|readdirSync|mkdirSync|statSync|createReadStream)\(\s*["']([A-Za-z]:\\[^"']*)["']/ },
  // 只有「真的去执行」才算：CALL 负载里出现 pwsh 字样是被测输入（`parseCalls('CALL pwsh {...}')`）
  { kind: 'win-only-cmd', re: /(?:exec|execFile|execSync|execFileSync|spawn|spawnSync)\s*\([^)]*(?:\b(?:powershell|pwsh)\b|\b(?:taskkill|schtasks|netstat|Get-CimInstance)\b|\.cmd\b)/ },
  { kind: 'win-env-var', re: /process\.env\.(USERPROFILE|APPDATA|LOCALAPPDATA|windir|SystemRoot|ProgramFiles)\b/ },
];

/**
 * @param {string} text
 * @param {string} [file]
 * @returns {{file:string, line:number, kind:string, text:string}[]}
 */
function findPortabilityIssues(text, file = '') {
  const out = [];
  const lines = String(text || '').split(/\r?\n/);
  lines.forEach((line, i) => {
    if (!line.trim() || COMMENT.test(line) || MARK.test(line)) return;
    if (i > 0 && MARK.test(lines[i - 1])) return;
    for (const p of PATTERNS) {
      const m = p.re.exec(line);
      if (m) {
        out.push({ file, line: i + 1, kind: p.kind, text: line.trim().slice(0, 120) });
        return;                      // 一行只报一次，避免同一处报多类
      }
    }
  });
  return out;
}

/**
 * 间接绝对路径 require：`const REPO = "D:/…"; require(REPO + "/lib/x.cjs")`
 * 单看 `require(...)` 的行是抓不到的（里面没有字面路径），但这类写法同样换机器就崩。
 * 做法：先收集"值是 Windows 绝对路径字面量"的常量，再看它是否被 require() 拼过。
 * @param {string} text
 * @param {string} [file]
 * @returns {{file:string, line:number, kind:string, text:string}[]}
 */
function findIndirectAbsoluteRequires(text, file = '') {
  const lines = String(text || '').split(/\r?\n/);
  const consts = new Map();      // name -> lineNo
  lines.forEach((line, i) => {
    const m = /^\s*(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*["']([A-Za-z]:[\\/][^"']*)["']/.exec(line);
    if (m && !MARK.test(line) && !(i > 0 && MARK.test(lines[i - 1]))) consts.set(m[1], i + 1);
  });
  const out = [];
  for (const [name, lineNo] of consts) {
    const used = lines.some((line, i) =>
      i + 1 !== lineNo &&
      new RegExp('require\\(\\s*' + name.replace(/[$]/g, '\\$') + '\\b').test(line));
    if (used) {
      out.push({
        file, line: lineNo, kind: 'require-abs-indirect',
        text: 'const ' + name + ' = <绝对路径> 被 require() 拼接使用',
      });
    }
  }
  return out;
}

module.exports = { findPortabilityIssues, findIndirectAbsoluteRequires, PATTERNS };

