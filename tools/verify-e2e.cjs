// 干净副本验收：①SSE 心跳不再吞帧 ②登录防爆破 ③生成配置生效
// 用法：node tools/verify-e2e.cjs <port> <password>
// 可调项（都用环境变量，默认值保持既有习惯）：
//   E2E_MODEL   模型（默认 qwen-3.6-plus）。该模型 2026-12-03 出现过 117s 后 upstream_error，
//               端到端会整条红——那不是网关缺陷。换个健康模型即可：
//                 E2E_MODEL=Doubao-Seed-Code node tools/verify-e2e.cjs 18790 <pwd>
//   E2E_PROMPT  提示词（默认「400 字 TCP 握手」）。想验别的形态就换，比如工具调用/长上下文/短问答。
//   E2E_STREAM  设 0 走非流式（验的是同一个 /v1 接口的另一条路径）
//   E2E_RETRY   上游抖动时的重试次数（默认 0 = 严格）。默认不重试是刻意的：门禁不该掩盖真回归；
//               只在网络/模型不稳的场合用 E2E_RETRY=2 —— 2026-12-03 实测 qwen 有一次 58s 空回答，
//               紧接着重跑就正常，那种情况重试比"整条红"更有意义。
const PORT = process.argv[2] || "18799";
const PWD = process.argv[3] || "";
const BASE = "http://127.0.0.1:" + PORT;
const MODEL = process.env.E2E_MODEL || "qwen-3.6-plus";
const RETRY = Math.max(0, Math.min(5, Number(process.env.E2E_RETRY || 0) || 0));
const PROMPT = process.env.E2E_PROMPT || "用大约 400 字讲清 TCP 三次握手与四次挥手，分点列出。";
const STREAM = process.env.E2E_STREAM !== "0";
// 4.5.5：解析判据抽成纯函数（lib/e2e-parse.cjs，26 例单测），脚本只负责发请求
const { parseSse, judgeStream, judgeJson, judgeToolCall } = require("./e2e-parse.cjs");
// 判据随提示词变化：默认那句要求 400 字，换短提示时不该再要求 100 字以上
const MIN_CHARS = Number(process.env.E2E_MIN_CHARS || (PROMPT === "用大约 400 字讲清 TCP 三次握手与四次挥手，分点列出。" ? 100 : 1));

async function jsonChat() {
  const t0 = Date.now();
  const r = await fetch(BASE + "/v1/chat/completions", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: "Bearer " + PWD },
    body: JSON.stringify({ model: MODEL, stream: false, messages: [{ role: "user", content: PROMPT }] }),
    signal: AbortSignal.timeout(180000),
  });
  const ms = Date.now() - t0;
  let j = {};
  try { j = await r.json(); } catch { /* 非 JSON 当失败 */ }
  const verdict = judgeJson(j, { minChars: MIN_CHARS });
  console.log(`  [非流式] HTTP ${r.status} ${ms}ms 正文${verdict.content.length}字 finish=${verdict.finish} → ${verdict.reason}`);
  console.log(`  正文开头: ${JSON.stringify(verdict.content.slice(0, 50))}`);
  if (j.error) console.log(`  错误: ${JSON.stringify(j.error).slice(0, 200)}`);
  return { ok: r.status === 200 && verdict.ok, ms, verdict };
}
async function streamChat() {
  if (!STREAM) return jsonChat();
  const t0 = Date.now();
  const r = await fetch(BASE + "/v1/chat/completions", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: "Bearer " + PWD },
    body: JSON.stringify({ model: MODEL, stream: true, messages: [{ role: "user", content: PROMPT }] }),
    signal: AbortSignal.timeout(180000),
  });
  const text = await r.text();
  const ms = Date.now() - t0;
  const parsed = parseSse(text);
  const verdict = judgeStream(parsed, { minChars: MIN_CHARS });
  console.log(`  [流式] HTTP ${r.status} ${ms}ms 帧${parsed.frames} 正文${parsed.content.length}字 finish=${parsed.finish} [DONE]=${parsed.done} 坏帧=${parsed.badFrames} → ${verdict.reason}`);
  console.log(`  正文开头: ${JSON.stringify(parsed.content.slice(0, 50))}`);
  return { ok: r.status === 200 && verdict.ok, ms, parsed, verdict };
}

// 工具调用形态：让模型把一条参数结构化地交出来。DSH/Cline 这类客户端的核心路径就是它。
async function toolChat() {
  const t0 = Date.now();
  const tools = [{
    type: "function",
    function: {
      name: "read_file",
      description: "读取一个文本文件的内容",
      parameters: { type: "object", properties: { file_path: { type: "string", description: "绝对路径" } }, required: ["file_path"] },
    },
  }];
  const r = await fetch(BASE + "/v1/chat/completions", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: "Bearer " + PWD },
    body: JSON.stringify({
      model: MODEL,
      stream: false,
      tools,
      tool_choice: "auto",
      messages: [{ role: "user", content: process.env.E2E_TOOL_PROMPT || "用 read_file 工具读取 C:\\Windows\\win.ini 的内容" }],
    }),
    signal: AbortSignal.timeout(180000),
  });
  const ms = Date.now() - t0;
  let j = {};
  try { j = await r.json(); } catch { /* 非 JSON 就当没调用 */ }
  // 4.5.6：判据交给纯函数（tools/e2e-parse.cjs 的 judgeToolCall，有单测），
  // 并放宽 finish_reason —— 部分兼容层会报 stop + tool_calls 字段，只认 tool_calls 会误红。
  const verdict = judgeToolCall(j, { expectName: "read_file" });
  const first = verdict.calls[0] || null;
  const ok = r.status === 200 && verdict.ok;
  console.log(`  [工具调用] HTTP ${r.status} ${ms}ms 调用${verdict.calls.length}个 finish=${verdict.finish} 名字=${first ? first.name : "-"} → ${verdict.reason}`);
  if (first) console.log(`  参数: ${String(first.args).slice(0, 120)}`);
  else if (j.error) console.log(`  错误: ${JSON.stringify(j.error).slice(0, 160)}`);
  return { ok, ms };
}

// 流式工具调用（4.5.9）：线上 53% 的 tool_calls 是流式的，而上面那条走的是非流式。
// 这条验的是「SSE 里 delta.tool_calls 分片能否拼回一次完整调用」——和正文流式是两条不同路径。
async function toolChatStream() {
  const t0 = Date.now();
  const tools = [{
    type: "function",
    function: {
      name: "read_file",
      description: "读取一个文本文件的内容",
      parameters: { type: "object", properties: { file_path: { type: "string", description: "绝对路径" } }, required: ["file_path"] },
    },
  }];
  const r = await fetch(BASE + "/v1/chat/completions", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: "Bearer " + PWD },
    body: JSON.stringify({
      model: MODEL,
      stream: true,
      tools,
      tool_choice: "auto",
      messages: [{ role: "user", content: process.env.E2E_TOOL_PROMPT || "用 read_file 工具读取 C:\\Windows\\win.ini 的内容" }],
    }),
    signal: AbortSignal.timeout(180000),
  });
  const text = await r.text();
  const ms = Date.now() - t0;
  const parsed = parseSse(text);
  const verdict = judgeStream(parsed, { expectTools: true });
  const first = parsed.toolCalls[0] || null;
  console.log(`  [流式工具调用] HTTP ${r.status} ${ms}ms 帧${parsed.frames} 调用${parsed.toolCalls.length}个 finish=${parsed.finish} [DONE]=${parsed.done} 坏帧=${parsed.badFrames} → ${verdict.reason}`);
  if (first) console.log(`  参数: ${String(first.args).slice(0, 120)}`);
  return { ok: r.status === 200 && verdict.ok && !!first && first.name === "read_file", ms };
}

// 多工具（4.5.10）：声明 3 个工具，要求模型挑对的那一个。
// 验的是「按声明裁剪 + 名字不被混淆」——单工具时这条路径永远不会暴露问题。
async function toolChatMulti() {
  const t0 = Date.now();
  const mk = (name, desc, props, required) => ({ type: "function", function: { name, description: desc, parameters: { type: "object", properties: props, required } } });
  const tools = [
    mk("list_dir", "列出一个目录下的文件", { dir_path: { type: "string", description: "绝对路径" } }, ["dir_path"]),
    mk("read_file", "读取一个文本文件的内容", { file_path: { type: "string", description: "绝对路径" } }, ["file_path"]),
    mk("delete_file", "删除一个文件", { file_path: { type: "string", description: "绝对路径" } }, ["file_path"]),
  ];
  const r = await fetch(BASE + "/v1/chat/completions", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: "Bearer " + PWD },
    body: JSON.stringify({
      model: MODEL,
      stream: false,
      tools,
      tool_choice: "auto",
      messages: [{ role: "user", content: process.env.E2E_MULTI_TOOL_PROMPT || "用 read_file 工具读取 C:\\Windows\\win.ini 的内容" }],
    }),
    signal: AbortSignal.timeout(180000),
  });
  const ms = Date.now() - t0;
  let j = {};
  try { j = await r.json(); } catch { /* 非 JSON 当失败 */ }
  const verdict = judgeToolCall(j, { expectName: "read_file" });
  const first = verdict.calls[0] || null;
  const declaredNames = tools.map((t) => t.function.name);
  const inDeclared = !!first && declaredNames.includes(first.name);
  const argsObj = (() => { try { return JSON.parse(first ? first.args : "{}"); } catch { return null; } })();
  const argsShape = !!argsObj && typeof argsObj.file_path === "string" && argsObj.file_path.length > 0;
  const ok = r.status === 200 && verdict.ok && inDeclared && argsShape;
  console.log(`  [多工具] HTTP ${r.status} ${ms}ms 声明${declaredNames.length}个 调用${verdict.calls.length}个 finish=${verdict.finish} 选中=${first ? first.name : "-"} 在声明内=${inDeclared} 参数形状对=${argsShape} → ${verdict.reason}`);
  if (first) console.log(`  参数: ${String(first.args).slice(0, 120)}`);
  return { ok, ms };
}

// 工具历史（4.5.11）：客户端真实的第二轮请求长这样 —— 带着 assistant.tool_calls 与 role:"tool" 的结果再问一次。
// 验的是「网关能接受工具历史」这条路径（以前只要 400 或空回答，客户端就会在第一次调用工具后彻底卡住）。
async function toolHistoryTurn() {
  const t0 = Date.now();
  const tools = [{
    type: "function",
    function: {
      name: "read_file",
      description: "读取一个文本文件的内容",
      parameters: { type: "object", properties: { file_path: { type: "string", description: "绝对路径" } }, required: ["file_path"] },
    },
  }];
  const messages = [
    { role: "user", content: "用 read_file 读取 C:\\Windows\\win.ini 的内容" },
    {
      role: "assistant",
      content: null,
      tool_calls: [{
        id: "call_e2e_1",
        type: "function",
        function: { name: "read_file", arguments: JSON.stringify({ file_path: "C:\\Windows\\win.ini" }) },
      }],
    },
    { role: "tool", tool_call_id: "call_e2e_1", content: "; for 16-bit app support\n[fonts]\n[extensions]\n" },
    { role: "user", content: "刚才那个文件里第一行是什么？只回答那一行。" },
  ];
  const r = await fetch(BASE + "/v1/chat/completions", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: "Bearer " + PWD },
    body: JSON.stringify({ model: MODEL, stream: false, tools, tool_choice: "auto", messages }),
    signal: AbortSignal.timeout(180000),
  });
  const ms = Date.now() - t0;
  let j = {};
  try { j = await r.json(); } catch { /* 非 JSON 当失败 */ }
  const ch = (j.choices && j.choices[0]) || {};
  const content = String((ch.message && ch.message.content) || "");
  const calls = (ch.message && ch.message.tool_calls) || [];
  const finish = ch.finish_reason || null;
  const errCode = j.error ? String(j.error.code || j.error.type || 'error') : null;
  // 通过条件：HTTP 200 + 没有 error 字段 + （给了正文 或 又发起了一次调用）+ finish 合法
  const ok = r.status === 200 && !errCode && (content.length > 0 || calls.length > 0) && (finish === "stop" || finish === "tool_calls");
  console.log(`  [工具历史] HTTP ${r.status} ${ms}ms 正文${content.length}字 再调用${calls.length}个 finish=${finish}` +
    (errCode ? ` 错误码=${errCode}` : ''));
  if (content) console.log(`  回答: ${JSON.stringify(content.slice(0, 60))}`);
  return { ok, ms };
}
async function loginBrute() {
  let last = 0, codes = [];
  for (let i = 0; i < 12; i++) {
    const r = await fetch(BASE + "/api/login", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ password: "wrong-" + i }),
    });
    codes.push(r.status);
    last = r.status;
  }
  console.log("  [防爆破] 12 次错误口令的状态码: " + codes.join(",") + "  → 出现 429: " + codes.includes(429));
  return { ok: codes.includes(429) };
}

async function loginOk() {
  const r = await fetch(BASE + "/api/login", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ password: PWD }),
  });
  const j = await r.json().catch(() => ({}));
  const setCookie = r.headers.get("set-cookie") || "";
  console.log("  [正确口令] HTTP " + r.status + " ok=" + j.ok + " 有 Cookie: " + /t2a=/.test(setCookie));
  return { ok: r.status === 200 && !!j.ok };
}

// 4.5.12：上游抖动重试（默认 0 次）。只作用于"依赖上游模型"的用例，登录类不重试（那是本地行为）。
async function withRetry(label, fn) {
  let last = { ok: false };
  for (let attempt = 0; attempt <= RETRY; attempt++) {
    if (attempt > 0) console.log(`  ↻ [${label}] 第 ${attempt} 次重试（E2E_RETRY=${RETRY}，上次未通过）`);
    last = await fn().catch((e) => ({ ok: false, err: e.message }));
    if (last.ok) return last;
  }
  return last;
}

// 4.5.13：用例可勾选。E2E_ONLY=chat,tool 只跑这两条（不写=全跑）。
// 合法 key：chat / tool / toolStream / toolMulti / toolHistory / login
const ONLY = new Set(String(process.env.E2E_ONLY || '').split(',').map((s) => s.trim()).filter(Boolean));
const knownKeys = ['chat', 'tool', 'toolStream', 'toolMulti', 'toolHistory', 'login'];
const badKeys = [...ONLY].filter((k) => !knownKeys.includes(k));
if (badKeys.length) {
  console.log('  ⚠ E2E_ONLY 里有未知用例名：' + badKeys.join(',') + '（合法值：' + knownKeys.join(',') + '）');
  process.exit(1);
}
const want = (key) => (ONLY.size === 0 || ONLY.has(key));

(async () => {
  console.log("== 干净副本验收（" + BASE + "，模型 " + MODEL + (STREAM ? "，流式" : "，非流式") +
    (RETRY ? "，重试 " + RETRY + " 次" : "") + (ONLY.size ? "，只跑 " + [...ONLY].join(",") : "") + "）==");
  const a = want('chat') ? await withRetry("对话", streamChat) : { ok: null };
  const tool = (!want('tool') || process.env.E2E_TOOL === "0") ? { ok: null } : await withRetry("工具调用", toolChat);
  const toolStream = (!want('toolStream') || process.env.E2E_TOOL === "0" || process.env.E2E_TOOL_STREAM === "0")
    ? { ok: null } : await withRetry("流式工具调用", toolChatStream);
  const toolMulti = (!want('toolMulti') || process.env.E2E_TOOL === "0" || process.env.E2E_MULTI_TOOL === "0")
    ? { ok: null } : await withRetry("多工具", toolChatMulti);
  const toolHistory = (!want('toolHistory') || process.env.E2E_TOOL === "0" || process.env.E2E_HISTORY === "0")
    ? { ok: null } : await withRetry("工具历史", toolHistoryTurn);
  const b = want('login') ? await loginBrute() : { ok: null };
  const c = want('login') ? await loginOk() : { ok: null };
  const toolOk = tool.ok === null ? true : tool.ok;
  const toolStreamOk = toolStream.ok === null ? true : toolStream.ok;
  const toolMultiOk = toolMulti.ok === null ? true : toolMulti.ok;
  const toolHistoryOk = toolHistory.ok === null ? true : toolHistory.ok;
  const bOk = b.ok === null ? true : b.ok;
  const cOk = c.ok === null ? true : c.ok;
  const chatOk = a.ok === null ? true : a.ok;
  console.log("\n  结论: 对话=" + (a.ok === null ? "（已跳过）" : (a.ok ? "✅" : "❌")) +
    "  工具调用=" + (tool.ok === null ? "（已跳过）" : (tool.ok ? "✅" : "❌")) +
    "  流式工具调用=" + (toolStream.ok === null ? "（已跳过）" : (toolStream.ok ? "✅" : "❌")) +
    "  多工具=" + (toolMulti.ok === null ? "（已跳过）" : (toolMulti.ok ? "✅" : "❌")) +
    "  工具历史=" + (toolHistory.ok === null ? "（已跳过）" : (toolHistory.ok ? "✅" : "❌")) +
    "  防爆破=" + (b.ok === null ? "（已跳过）" : (b.ok ? "✅" : "❌")) +
    "  正常登录=" + (c.ok === null ? "（已跳过）" : (c.ok ? "✅" : "❌")));
  process.exit(chatOk && toolOk && toolStreamOk && toolMultiOk && toolHistoryOk && bOk && cOk ? 0 : 1);
})();
