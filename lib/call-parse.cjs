// 多形态 CALL 解析（移植 polymas2api/toolbridge.py 的思路）+ 单测
// 目标：模型怎么吐都要能解析出来，且不把正文误当参数。
// 4.5.9：这里原来有个 `const CALL_WORD = /\bCALL\b/;`，但**全文从未引用**（真正的匹配正则在
// findCallCandidatesEx 里各写各的）。删掉以免让人以为"改它就改了 CALL 识别"——
// 变异测试第一次打它时才发现改它毫无效果，属于死代码。


/** 从 start（{ 或 [ 的位置）向后扫描，返回配平后的结束索引（不含），失败返回 -1 */
function scanBalanced(text, start) {
  const open = text[start];
  if (open !== '{' && open !== '[') return -1;
  const stack = [];
  let inStr = false, esc = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (inStr) {
      if (esc) { esc = false; continue; }
      if (ch === '\\') { esc = true; continue; }
      if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') { inStr = true; continue; }
    if (ch === '{' || ch === '[') stack.push(ch === '{' ? '}' : ']');
    else if (ch === '}' || ch === ']') {
      if (stack.pop() !== ch) return -1;
      if (!stack.length) return i + 1;
    }
  }
  return -1;
}

/** 修复非法转义序列（逐字符，不能用 lookahead 正则——会把已合法的 \\ 再补一层） */
function repairEscapes(s) {
  const VALID = '"\\/bfnrt';
  const HEX = /^[0-9a-fA-F]{4}$/;
  let out = '';
  let i = 0;
  while (i < s.length) {
    const ch = s[i];
    if (ch !== '\\') { out += ch; i++; continue; }
    const next = s[i + 1];
    if (next === undefined) { out += '\\\\'; i++; continue; }
    if (VALID.includes(next)) { out += ch + next; i += 2; continue; }
    // \u 必须后接 4 位十六进制，否则也算非法（C:\users 里的 \u 就是这种）
    if (next === 'u' && HEX.test(s.slice(i + 2, i + 6))) { out += s.slice(i, i + 6); i += 6; continue; }
    out += '\\\\';
    i++;
  }
  return out;
}

/** 修复模型常见的非法 JSON：非法转义、尾逗号、中文引号 */
function repairJson(text) {
  let s = String(text).trim();
  s = s.replace(/[\u201c\u201d]/g, '"').replace(/[\u2018\u2019]/g, "'");
  s = repairEscapes(s);
  // 尾逗号
  s = s.replace(/,\s*([}\]])/g, '$1');
  return s;
}

// ---------- 合法转义的静默错解（Windows 路径 \n \t \b \f \r） ----------
// JSON 里 \b \f \n \r \t 是合法转义，所以 "C:\new\test.txt" 会被解成换行+制表符，
// 不报错但值悄悄错掉。做法参考 polymas2api：先修非法转义，再对"看起来是路径"的值
// 把合法转义双写后重解一次。

const PATH_KEY_RE = /(^|_)(path|paths|file|files|filename|dir|dirs|folder|workdir|cwd|root|src|dest|dst|target|output|input)($|_)/i;
const COMMAND_KEY_RE = /(^|_)(command|cmd|script|code|shell|bash|powershell|pwsh)($|_)/i;
const DRIVE_RE = /[A-Za-z]:[\\/]|^\\\\/;
const CTRL_RE = /[\u0000-\u001f]/;

/** 把合法转义双写：\n -> \\n（\\ 本身保持不变） */
function doubleLegalEscapes(s) {
  const LEGAL = new Set(['b', 'f', 'n', 'r', 't']);
  let out = '';
  let i = 0;
  while (i < s.length) {
    const ch = s[i];
    if (ch !== '\\') { out += ch; i++; continue; }
    const next = s[i + 1];
    if (next === undefined) { out += '\\\\'; i++; continue; }
    if (next === '\\') { out += '\\\\'; i += 2; continue; }   // 已是转义反斜杠，原样保留
    if (LEGAL.has(next)) { out += '\\\\' + next; i += 2; continue; }  // \n -> \\n
    out += ch + next;
    i += 2;
  }
  return out;
}

function walkStrings(node, keyPath, fn) {
  if (typeof node === 'string') { fn(node, keyPath); return; }
  if (Array.isArray(node)) { node.forEach((v, i) => walkStrings(v, keyPath, fn)); return; }
  if (node && typeof node === 'object') {
    for (const [k, v] of Object.entries(node)) walkStrings(v, k, fn);
  }
}

/** 解析出的值里有没有"被合法转义吃掉"的路径迹象 */
function hasMangledPath(obj) {
  let mangled = false;
  let driveInCommand = false;
  walkStrings(obj, '', (val, key) => {
    if (!CTRL_RE.test(val)) return;
    if (PATH_KEY_RE.test(key || '')) { mangled = true; return; }
    if (DRIVE_RE.test(val)) { mangled = true; return; }
    if (COMMAND_KEY_RE.test(key || '')) driveInCommand = true;
  });
  return { mangled, driveInCommand };
}

/**
 * 把 JSON 字符串内部的裸控制字符（真实换行/制表/回车）转成合法转义。
 * 模型写大参数（整段 SVG/代码）时经常直接在字符串里换行，严格 JSON 会拒收；
 * 网关侧替它修好，模型就不用再"逐字符校验转义"——实测这种自我校验占用了大量思考预算。
 */
function escapeRawControlChars(text) {
  let out = '';
  let inStr = false;
  let esc = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (esc) { out += ch; esc = false; continue; }
    if (ch === '\\') { out += ch; esc = true; continue; }
    if (ch === '"') { inStr = !inStr; out += ch; continue; }
    if (inStr && (ch === '\n' || ch === '\r' || ch === '\t')) {
      out += ch === '\n' ? '\\n' : (ch === '\r' ? '\\r' : '\\t');
      continue;
    }
    out += ch;
  }
  return out;
}

/** 解析一段 CALL 的参数：严格 → 修非法转义 → 控制字符守卫 */
function parseArgs(jsonText) {
  const raw = String(jsonText || '').trim();
  if (!raw) return null;

  let parsed = null;
  let text = raw;
  let repaired = false;
  try { parsed = JSON.parse(raw); } catch {
    // 先试：字符串里写了真实换行（模型最自然的写法）
    const ctrlFixed = escapeRawControlChars(raw);
    if (ctrlFixed !== raw) {
      try { parsed = JSON.parse(ctrlFixed); text = ctrlFixed; repaired = true; } catch {}
    }
    if (parsed === null) {
      text = repairJson(raw);
      repaired = true;
      try { parsed = JSON.parse(text); } catch {
        // 最后兜底：控制字符 + 非法转义一起修
        const both = escapeRawControlChars(repairJson(raw));
        try { parsed = JSON.parse(both); text = both; } catch { return null; }
      }
    }
  }

  const { mangled, driveInCommand } = hasMangledPath(parsed);
  if (!mangled && !driveInCommand) return parsed;

  // 重解：把合法转义双写后再解析一次（顺序关键：非法转义必须已经修完，见 repaired）
  const base = repaired ? text : repairJson(raw);
  const doubled = doubleLegalEscapes(base);
  let alt = null;
  try { alt = JSON.parse(doubled); } catch { return parsed; }

  if (mangled) return alt;

  // command 类参数：只有"双写之后才显出盘符"才采用（避免把正文真换行改坏）
  const hasDrive = (o) => { let hit = false; walkStrings(o, '', (v) => { if (DRIVE_RE.test(v)) hit = true; }); return hit; };
  if (driveInCommand && hasDrive(alt) && !hasDrive(parsed)) return alt;
  return parsed;
}

// 流式与解析共用「行首 CALL」判定：这是两边唯一的真源，避免再次分叉
// （2026-11-26 复审发现：流式只认行首、解析认任意位置 → 句中 CALL 会同时泄漏正文与产出 tool_calls）
const LINE_START_CALL_RE = /(^|\n)[ \t]*CALL[\s{("']/i;

/** index 处的 CALL 是否位于行首（前面只允许空白/换行） */
function isLineStartCall(s, index) {
  let i = index - 1;
  while (i >= 0 && (s[i] === ' ' || s[i] === '\t' || s[i] === '\r')) i--;
  return i < 0 || s[i] === '\n';
}

// 代码块形态的调用（call_format=fence）：
//   ```call
//   write_file {"path":"a.txt"}
//   ```
// 与裸 CALL 行相比，代码块有明确的开始与结束边界，解析不用去猜 JSON 在哪儿结束。
const FENCE_CALL_INFO = new Set(['call', 'tool', 'call_tool']);

/** 找出所有 call 代码块候选：{ name, jsonText, index, end, form }（按行扫描配对，避免全局正则跳过换行） */
function findFencedCandidates(raw) {
  const s = String(raw || '');
  const lines = s.split('\n');
  // 先标出每一行的位置与「是否围栏行 / 围栏信息串」
  const marks = [];
  let pos = 0;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const m = /^[ \t]*`{3,}[ \t]*([A-Za-z0-9_+-]*)[ \t]*$/.exec(line);
    marks.push({ i, pos, fence: !!m, info: m ? String(m[1] || '').toLowerCase() : null });
    pos += line.length + 1;   // +1 为换行符
  }

  const out = [];
  for (let k = 0; k < marks.length; k++) {
    const open = marks[k];
    if (!open.fence || !open.info || !FENCE_CALL_INFO.has(open.info)) continue;
    const bodyStartLine = k + 1;
    if (bodyStartLine >= lines.length) continue;
    const bodyStartPos = marks[bodyStartLine] ? marks[bodyStartLine].pos : open.pos;
    // 名字只可能出现在块内第一行的开头
    const firstBodyLine = lines[bodyStartLine] || '';
    const nm = /^[ \t]*([A-Za-z_][\w.\-]*)[ \t]*/.exec(firstBodyLine);
    if (!nm) continue;
    const name = nm[1];
    // ```call 里面又写 CALL 关键字的，交给裸 CALL 解析器，避免把 "CALL" 当成工具名
    if (name.toUpperCase() === 'CALL') continue;
    const argFrom = bodyStartPos + nm[0].length;
    const braceAt = s.indexOf('{', argFrom);
    if (braceAt < 0) continue;
    // 关键：JSON 用括号配平来界定（参数里可能含 ``` 或嵌套代码块），不要用后面的围栏切
    const jsonEnd = scanBalanced(s, braceAt);
    if (jsonEnd < 0) continue;
    // 收尾围栏从 JSON 结束之后找
    const closeFence = s.indexOf('```', jsonEnd);
    out.push({
      name,
      jsonText: s.slice(braceAt, jsonEnd),
      index: open.pos,
      end: closeFence >= 0 ? closeFence + 3 : jsonEnd,
      form: 'fence',
    });
  }
  return out;
}

/**
 * 收集所有 CALL 候选。
 * @param {string} raw 文本
 * @param {{position?: 'line-start'|'anywhere'}} [opts] 位置约束：line-start（默认线上行为）只认行首；
 *        anywhere 兼容旧行为（任意位置都算）。
 * @returns {{cands: object[], violations: object[]}} violations 是「写了 CALL 但不在行首」的候选
 */
function findCallCandidatesEx(raw, opts) {
  const position = (opts && opts.position) || 'line-start';
  const out = [];
  const violations = [];
  // 代码块形态（```call）不依赖 CALL 关键字，且天然行首，先收进来
  const fenced = findFencedCandidates(raw);
  const s = raw;
  const re = /\bCALL\b/g;
  let m;
  while ((m = re.exec(s))) {
    if (position !== 'anywhere' && !isLineStartCall(s, m.index)) {
      // 记下名字（拿不到就空），供回灌文案与审计用；span 尽量算出来以便从正文里剔除
      const headBad = /^\s*[:：]?\s*[\[\(]?\s*([A-Za-z_][\w.\-]*)/.exec(s.slice(m.index + m[0].length)) || [];
      const braceAtBad = s.indexOf('{', m.index);
      const endBad = braceAtBad > 0 ? scanBalanced(s, braceAtBad) : -1;
      violations.push({
        name: headBad[1] || '',
        index: m.index,
        end: endBad > 0 ? endBad : m.index + m[0].length,
      });
      continue;
    }
    const after = s.slice(m.index + m[0].length);
    // 允许 CALL 后跟空白/冒号/中括号/圆括号
    const head = /^\s*[:：]?\s*[\[\(]?\s*([A-Za-z_][\w.\-]*)\s*[\]\)]?\s*/.exec(after);
    if (!head) continue;
    const name = head[1];
    const argStartInAfter = head[0].length;
    let rest = after.slice(argStartInAfter);

    // 形式 1：紧跟 JSON 对象
    const first = rest.search(/[{[]/);
    if (first >= 0 && first <= 4) {
      const abs = m.index + m[0].length + argStartInAfter + first;
      const end = scanBalanced(s, abs);
      if (end > 0) {
        out.push({ name, jsonText: s.slice(abs, end), index: m.index, end, form: 'inline' });
        continue;
      }
    }

    // 形式 2：CALL 后面没有 JSON —— 找同一行或紧随的代码块里的 JSON
    const lineEnd = rest.indexOf('\n');
    const sameLine = lineEnd < 0 ? rest : rest.slice(0, lineEnd);
    if (/\{/.test(sameLine)) {
      const braceAt = rest.indexOf('{');
      const abs = m.index + m[0].length + argStartInAfter + braceAt;
      const end = scanBalanced(s, abs);
      if (end > 0) { out.push({ name, jsonText: s.slice(abs, end), index: m.index, end, form: 'same-line' }); continue; }
    }
    // 形式 3：后续 3 行内的第一个 JSON 对象（含 ```json 代码块）
    const window = s.slice(m.index, m.index + 600);
    const braceAt = window.search(/\{/);
    if (braceAt > 0) {
      const abs = m.index + braceAt;
      const end = scanBalanced(s, abs);
      if (end > 0) out.push({ name, jsonText: s.slice(abs, end), index: m.index, end, form: 'following' });
    }
  }
  // 去掉重叠候选（同一位置只留第一个成功的）；代码块候选并入（fence 优先，避免同一段被算两次）
  const seen = new Set();
  const merged = fenced.concat(out).sort((a, b) => a.index - b.index);
  const cands = merged.filter(c => { const k = c.index + ':' + c.name; if (seen.has(k)) return false; seen.add(k); return true; });
  return { cands, violations };
}

/** 位置违规的回灌文案：只讲「必须第一行」，不复述工具清单 */
function callPositionHint(names) {
  const list = [...new Set((names || []).filter(Boolean))];
  const shown = list.length ? list.map((n) => '`' + n + '`').join('、') : 'CALL 行';
  return [
    '',
    '【系统指令（高优先级）】你刚才把 ' + shown + ' 写在了**句子中间**，网关只认**行首**的 CALL，所以这次调用被丢掉了。',
    '请重新输出，格式必须是这样：',
    'CALL <工具名> <参数JSON>          ← 必须是回答的第一行，顶格，前面不接任何文字',
    '（需要说明就在 CALL 之后空一行再写正文。）',
    '不要复述这条提示。',
  ].join('\n');
}

/**
 * 主解析入口。
 * @param {string} text 模型回答正文（不含思考）
 * @param {{position?: 'line-start'|'anywhere'}} [opts] 位置约束，默认 line-start（与流式判定一致）
 * @returns {{calls: object[], content: string, strict: boolean, rawCalls: string[], violations: object[]}}
 *   violations：写成「句中 CALL」的候选，已从 content 里剔除，交给调用方决定回灌还是只记审计
 */
function parseCalls(text, opts) {
  const raw = String(text || '');
  const position = (opts && opts.position) || 'line-start';
  if (!raw.trim()) return { calls: [], content: '', strict: false, rawCalls: [], violations: [] };

  const { cands, violations } = findCallCandidatesEx(raw, { position });
  const calls = [];
  const spans = [];
  for (const c of cands) {
    const parsed = parseArgs(c.jsonText);
    if (parsed === null) continue;
    calls.push({ name: c.name, argumentsText: JSON.stringify(parsed), parsed, form: c.form });
    spans.push([c.index, c.end]);
  }
  // 位置违规的片段也要从正文里剔掉（否则客户端会看到一行裸 CALL），并单独回报
  const badSpans = violations.filter((v) => v.end > v.index).map((v) => [v.index, v.end]);
  if (!calls.length && !badSpans.length) {
    return { calls: [], content: raw.trim(), strict: false, rawCalls: [], violations: [] };
  }

  // 正文 = 原文去掉所有 CALL 片段（合法调用 + 位置违规），再去掉代码块残留标记
  let content = raw;
  for (const [a, b] of spans.concat(badSpans).sort((x, y) => y[0] - x[0])) content = content.slice(0, a) + content.slice(b);
  content = content
    .replace(/```[A-Za-z0-9_+-]*[ \t]*\r?\n?/g, '')
    .replace(/`CALL[^`]*`/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  const firstLine = raw.split('\n').find(l => l.trim().length) || '';
  const strict = /^\s*CALL\b/.test(firstLine);
  return { calls, content, strict, rawCalls: cands.map(c => c.form), violations };
}

/** 流式/截断场景：```call 代码块开了但参数 JSON 没闭合（或被输出上限截断） */
function hasUnterminatedFenceCall(text) {
  const s = String(text || '');
  const lines = s.split("\n");
  let pos = 0;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const m = /^[ \t]*`{3,}[ \t]*([A-Za-z0-9_+-]*)[ \t]*$/.exec(line);
    if (m && FENCE_CALL_INFO.has(String(m[1] || "").toLowerCase())) {
      const braceAt = s.indexOf("{", pos + line.length);
      if (braceAt < 0) return true;              // 开了块但参数还没开始 → 视为未完成
      if (scanBalanced(s, braceAt) < 0) return true;   // 参数没闭合 → 被截断
    }
    pos += line.length + 1;
  }
  return false;
}

/** 流式场景：CALL 已出现但 JSON 还没闭合 */
function hasUnterminatedCall(text) {
  const s = String(text || '');
  const at = s.search(/\bCALL\b/);
  if (at < 0) return false;
  const braceAt = s.indexOf('{', at);
  if (braceAt < 0) return true;
  return scanBalanced(s, braceAt) < 0;
}

module.exports = {
  parseCalls,
  hasUnterminatedCall,
  repairJson,
  parseArgs,
  findCallCandidatesEx,
  hasUnterminatedFenceCall,
  findFencedCandidates,
  isLineStartCall,
  callPositionHint,
  LINE_START_CALL_RE,
};

