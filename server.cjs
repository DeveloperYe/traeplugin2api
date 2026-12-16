// server.cjs —— trae2api：把 Trae 的 lite 通道包成 OpenAI 兼容接口 + 自带面板
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

// 后端选择要在 require lib 之前决定：aha.cjs 在加载时读 AHA_DIR / 前缀
function readConfigFile() {
  try { return JSON.parse(fs.readFileSync(path.join(__dirname, 'data', 'config.json'), 'utf8')); } catch { return {}; }
}
const BOOTED_AT = Date.now();   // 网关进程启动时刻（/api/status 暴露，供看护器做宽限判断）
const BOOT_CFG = readConfigFile();

const { AhaClient, answerMode, answerStats } = require('./lib/aha.cjs');
const { Creds } = require('./lib/creds.cjs');
const { TraeService, stripJsonc } = require('./lib/trae.cjs');
const { buildToolInstruction, parseCalls, toOpenAIToolCalls } = require('./lib/tools-bridge.cjs');
const { computeChecks } = require('./lib/health.cjs');
const { resolveToolName, partitionCalls, feedbackHint, stripIllegalCalls } = require('./lib/tool-guard.cjs');
const { capacityOf, computeCapHit, modelAliasFields } = require('./lib/caps.cjs');
const {
  diagnoseEmpty, statusOfRunAbort, isTimeoutStatus, timeoutMessage,
  isCompactionPrompt, isTruncatedCall, successStatus, isAgentOffline,
  isUpstreamInterrupted, upstreamInterruptedMessage,
} = require('./lib/status-map.cjs');
const { shouldKeepalive, shouldPing, levelOf, isFailure } = require('./lib/stream-meta.cjs');
const { createLimiter } = require('./lib/ratelimit.cjs');
const { respondInternalError } = require('./lib/error-respond.cjs');
const { filterJournal } = require('./lib/journal-filter.cjs');
const { validateChatBody } = require('./lib/request-validate.cjs');
const { isTransportError } = require('./lib/trae.cjs');
const { evaluateGuardian } = require('./lib/guardian.cjs');
const { shouldRecycleRuntime } = require('./lib/runtime-age.cjs');
const { decideRuntimeGc, isRuntimeCmd } = require('./lib/runtime-gc.cjs');
const { runtimeSignature, isRuntimeFresh, graceLeftMs } = require('./lib/runtime-fresh.cjs');
const { checkHealRequest } = require('./lib/heal-guard.cjs');
const { shouldRetryWarmup } = require('./lib/boot-warmup.cjs');
const { isRetryableDbBusy, classifyUpstreamError } = require('./lib/upstream-error.cjs');   // 4.5.21：数据库忙可重试
const { canRetryDbBusy, isFailedNoContent } = require('./lib/stream-guard.cjs');   // 4.5.24：流式保守判据
const { summarizeModelHealth } = require('./lib/model-health.cjs');
const { renderMetrics } = require('./lib/metrics.cjs');
const { applySettings, viewOf } = require('./lib/settings-schema.cjs');
const { isSecureRequest, buildSessionCookie, clearSessionCookie } = require('./lib/cookie.cjs');
const WSC = require('./lib/workspace-check.cjs');
const WSN = require('./lib/workspace-notice.cjs');
const WD = require('./lib/workspace-declare.cjs');
const { hasUnterminatedCall, hasUnterminatedFenceCall, LINE_START_CALL_RE, callPositionHint } = require('./lib/call-parse.cjs');
const { planFlush, stripCallsFromTail } = require('./lib/stream-call.cjs');
const { findCallCandidatesEx } = require('./lib/call-parse.cjs');
const attachments = require('./lib/attachments.cjs');
const { TraeLogin } = require('./lib/trae-login.cjs');

const PORT = Number(process.env.PORT || 18790);
const HOST = process.env.HOST || '0.0.0.0';
const VERSION = '0.1.0';
const LOG_RING = [];

// ---------------- 首次运行自动生成配置 ----------------
// 没有 data/config.json 时，以前会「无口令裸奔」（authCfg().enabled=false → 面板与 /v1/* 全部放行）。
// 这里改为：文件不存在就生成一份，口令与 api_key 都用随机值，并打印出来。
function ensureConfig() {
  const f = path.join(__dirname, 'data', 'config.json');
  try {
    if (fs.existsSync(f)) return;
    fs.mkdirSync(path.dirname(f), { recursive: true });
    const pwd = crypto.randomBytes(16).toString('base64').replace(/[^a-zA-Z0-9]/g, '').slice(0, 16);
    // 4.0.90：模板化。以前手写一份 22 键的默认值，和 config.example.json 各改各的，
    // 结果首启默认 agent_type 还是 builder（与 4.0.85 的「默认 chat」冲突），也漏了限流/超时保护。
    // 现在以 config.example.json 为模板（它是 JSONC，注释与尾逗号由 stripJsonc 兜住），只覆盖部署相关值。
    let cfg = {};
    try {
      const exFile = path.join(__dirname, 'config.example.json');
      cfg = JSON.parse(stripJsonc(fs.readFileSync(exFile, 'utf8').replace(/^\uFEFF/, '')));
      if (!cfg || typeof cfg !== 'object' || Array.isArray(cfg)) cfg = {};
    } catch (e) {
      console.log('[boot] 读取 config.example.json 失败，退回最小默认值: ' + e.message);
    }
    // port/host 只由环境变量 PORT / HOST 控制，代码不读 cfg.port / cfg.host（4.0.90 删掉这两个死键）；
    cfg.panel_password = pwd;
    cfg.api_key = pwd;
    cfg.workspace_folder = cfg.workspace_folder || path.join(require('os').homedir(), 'trae2api-workspace').replace(/\\/g, '/');
    delete cfg.device_id;        // 首次启动由 loadConfig 生成
    delete cfg.local_project_id; // 首次握手后由 ensureProjectId 申请
    fs.writeFileSync(f, JSON.stringify(cfg, null, 2) + '\n', 'utf8');
    console.log('[boot] 首次运行：已按 config.example.json 模板生成 data/config.json（' + Object.keys(cfg).length + ' 个键）');
    // 4.0.89：口令不整串打到 stdout（启动器可能把 stdout 落盘）。只露头尾，完整值去文件里取。
    const masked = pwd.length > 8 ? pwd.slice(0, 4) + '…' + pwd.slice(-2) : pwd.slice(0, 2) + '…';
    console.log('[boot] 面板口令 / api_key = ' + masked + '（完整值见 data/config.json，建议改成你自己的）');
  } catch (e) {
    console.log('[boot] 生成配置失败: ' + e.message);
  }
}
ensureConfig();

// ---------------- 启动前置校验：没口令就不启动 ----------------
// 安全底线：panel_password 同时是面板登录口令和 /v1/* 的 Bearer key，
// 为空（或还是模板里的 CHANGE_ME）就等于把网关对任何来源开放。
// 首次运行已由 ensureConfig() 自动生成随机口令，所以正常安装不会走到这里。
(function requirePassword() {
  const cfg = readConfigFile();
  const pwd = typeof cfg.panel_password === 'string' ? cfg.panel_password.trim() : '';
  const bad = !pwd || /^(change[_-]?me|password|123456)?$/i.test(pwd);
  if (!bad) {
    if (pwd.length < 8) {
      console.log('[SECURITY] ⚠ 面板口令只有 ' + pwd.length + ' 位，建议至少 8 位（面板与 /v1/* 共用它）');
    }
    return;
  }
  if (process.env.TRAE2API_ALLOW_NO_AUTH === '1') {
    console.log('[SECURITY] ⚠ 未设置 panel_password，但 TRAE2API_ALLOW_NO_AUTH=1：以无鉴权模式启动（仅限本机临时调试）');
    return;
  }
  console.error('');
  console.error('============ 启动中止：没有设置面板口令 ============');
  console.error('  data/config.json 里的 panel_password 为空或仍是模板占位值。');
  console.error('  它同时用于面板登录和 /v1/* 的 Bearer key，为空时网关对任何来源开放。');
  console.error('');
  console.error('  修法任选其一：');
  console.error('   1) 删掉 data/config.json 后重启：会自动生成随机口令并打印在日志里；');
  console.error('   2) 手动填：{"panel_password":"你的口令","api_key":"同一个口令"}');
  console.error('   3) 仅本机临时调试：先 set TRAE2API_ALLOW_NO_AUTH=1 再启动（会持续告警）');
  console.error('====================================================');
  process.exit(2);
})();

// ---------------- 请求日志（journal） ----------------
// 内存环形 + JSONL 落盘，供面板「请求日志 / 错误汇总」两个页签使用
const JOURNAL_FILE = path.join(__dirname, 'data', 'requests.jsonl');
const JOURNAL = [];
const JOURNAL_MAX = 500;

function loadJournal() {
  try {
    if (!fs.existsSync(JOURNAL_FILE)) return;
    const lines = fs.readFileSync(JOURNAL_FILE, 'utf8').split('\n').filter(Boolean);
    for (const line of lines.slice(-JOURNAL_MAX)) {
      try { JOURNAL.push(JSON.parse(line)); } catch {}
    }
  } catch {}
}

// 启动时把落盘的历史读回内存（以前这个函数定义了却从没被调用 → 每次重启面板日志都是空的）
loadJournal();

// 模型名解析：别名 → 目录精确匹配 → 未知则拒绝（附近似名）。
// 目录拉取失败时不再静默放行，而是打日志并（默认）拒绝，避免又一次「名字是 A、跑的是 B」。
async function checkModel(requested) {
  let catalog = [];
  let catalogObjs = [];
  let catalogErr = null;
  try {
    const list = await trae.listModels();
    catalogObjs = (list || []).filter((m) => m && m.name);
    catalog = catalogObjs.map((m) => m.name);
  } catch (e) {
    catalogErr = e.message;
    if (/RPC 超时|超时/.test(String(e.message))) healer.noteFailure('model_list');
  }
  const aliases = (trae.cfg && trae.cfg.model_aliases) || {};
  const strict = trae.cfg && trae.cfg.model_strict === false ? false : true;
  const r = resolveModel({ requested, catalog, aliases, displayNames: catalogObjs, strict });

  if (r.reason === 'alias') {
    log('[model] 别名 ' + requested + ' → ' + r.name);
    return { ok: true, name: r.name };
  }
  if (r.reason === 'display') {
    log('[model] 显示名 "' + requested + '" → ' + r.name + '（上游 slug 与显示名不同，属正常）');
    return { ok: true, name: r.name };
  }
  if (r.ok) return { ok: true, name: r.name };

  if (r.reason === 'catalog-empty') {
    log('[model] ⚠ 模型目录为空（' + (catalogErr || '上游未返回') + '），无法校验 ' + requested + '；已按 model_strict 处理');
    return {
      ok: false,
      detail: 'catalog-empty: ' + (catalogErr || 'empty'),
      message: '读不到模型目录（' + (catalogErr || '上游未返回列表') + '），暂时无法确认模型 ' + requested + ' 是否存在；请稍后重试，或在 data/config.json 设 "model_strict": false 跳过校验',
    };
  }

  const sug = r.suggestions.length ? r.suggestions : catalog.slice(0, 6);
  log('[model] 未知模型 ' + requested + '（目录 ' + catalog.length + ' 个）→ 拒绝；近似: ' + sug.join(', '));
  return {
    ok: false,
    detail: 'unknown: ' + requested + (sug.length ? ' ~ ' + sug.join('|') : ''),
    message: 'model not found: ' + requested + '（上游目录里没有这个名字；上游不会报错、会用默认模型代替，所以网关直接拦下）。'
      + (sug.length ? ' 近似可用: ' + sug.join(', ') : '')
      + '。当前目录共 ' + catalog.length + ' 个模型，可 GET /v1/models 查看；也可以在 data/config.json 的 model_aliases 里把自定义名映射到真实模型。',
  };
}

function recordRequest(rec) {
  const row = { ts: Date.now(), ...rec };
  JOURNAL.push(row);
  if (JOURNAL.length > JOURNAL_MAX) JOURNAL.shift();
  try {
    fs.appendFileSync(JOURNAL_FILE, JSON.stringify(row) + '\n');
    // 超过 5MB 滚成 .1，避免请求记录无限增长
    try {
      const st = fs.statSync(JOURNAL_FILE);
      if (st.size > 5 * 1024 * 1024) {
        const bak = JOURNAL_FILE + '.1';
        try { fs.unlinkSync(bak); } catch {}
        fs.renameSync(JOURNAL_FILE, bak);
      }
    } catch {}
  } catch {}
}
const LOG_FILE = path.join(__dirname, 'data', 'trae2api.log');
const LOG_MAX_BYTES = Number(process.env.TRAE2API_LOG_MAX_MB || 10) * 1024 * 1024;
let logWrites = 0;
// 日志轮转：单文件超过 LOG_MAX_BYTES（默认 10MB）滚成 .1（只留一份历史），避免无限增长
function rotateLogIfNeeded() {
  try {
    const st = fs.statSync(LOG_FILE);
    if (st.size < LOG_MAX_BYTES) return;
    const bak = LOG_FILE + '.1';
    try { fs.unlinkSync(bak); } catch {}
    fs.renameSync(LOG_FILE, bak);
  } catch (e) {
    if (!rotateLogIfNeeded.warned) { rotateLogIfNeeded.warned = true; console.log('[log] 轮转失败（只提示一次）: ' + (e && e.message)); }
  }
}
function log(...args) {
  const line = `[${new Date().toISOString()}] ` + args.map(a => (typeof a === 'string' ? a : JSON.stringify(a))).join(' ');
  LOG_RING.push(line);
  if (LOG_RING.length > 500) LOG_RING.shift();
  console.log(line);
  if (++logWrites % 200 === 0) rotateLogIfNeeded();
}
// 全局兜底：漏 catch 的异常不能把进程带走（在途请求会全断）；记日志后继续跑。
process.on('unhandledRejection', (e) => { try { log('[fatal] 未处理的 Promise 拒绝: ' + ((e && e.stack) || e)); } catch {} });
let gracefulShutdownRef = null;   // 由后面的 gracefulShutdown 赋值，供未捕获异常路径使用
process.on('uncaughtException', (e) => {
  try { log('[fatal] 未捕获异常: ' + ((e && e.stack) || e)); } catch {}
  // 4.0.88：未捕获异常后 Node 的进程状态不可信，继续跑会把在飞请求和审计写坏。
  // 先尝试优雅停机（给客户端补 finish/[DONE]），3 秒后无论如何退出，交给看护器/计划任务拉起。
  try { log('[fatal] 触发优雅停机（uncaught）'); } catch { /* 有意静默：日志写失败也要继续停机 */ }
  try { if (typeof gracefulShutdownRef === 'function') gracefulShutdownRef('uncaught'); } catch { /* 有意静默：停机本身失败就交给 3 秒兜底退出 */ }
  setTimeout(() => { try { process.exit(1); } catch { /* 有意静默：exit 不会失败，仅防极端 */ } }, 3000);
});

const { resolveModel } = require('./lib/models.cjs');
const { createHealer } = require('./lib/healer.cjs');
const creds = new Creds({ log });
const aha = new AhaClient({ log });
const trae = new TraeService({ aha, creds, log, projectIdKey: 'local_project_id' });
// 工作区目录必须真实存在：指向不存在的目录时，上游项目元数据会让对话直接返回空结果
// （2026-11-21 实测：workspace 不存在 → 每轮 1 帧 0 字；mkdir 后同样请求 24 帧 1884 字）
(function ensureWorkspace() {
  try {
    const ws = String(trae.cfg.workspace_folder || '').trim();
    if (!ws) return;
    if (!fs.existsSync(ws)) {
      fs.mkdirSync(ws, { recursive: true });
      console.log('[boot] 已创建工作区目录 ' + ws);
    }
  } catch (e) {
    console.log('[boot] 创建工作区目录失败: ' + e.message);
  }
})();

startRuntimeProbe();

// 启动时预热模型目录：冷启动一次 model_list 要 ~30 s，热了就 4 s 级
log('[boot] AHA 目录 = ' + (process.env.TRAE2API_AHA_DIR || '自动探测'));
attachments.cleanup();
setInterval(() => attachments.cleanup(), 3600e3).unref?.();
setTimeout(() => {
  trae.listModels().then((l) => log(`[boot] 模型目录预热完成：${l.length} 个`)).catch((e) => log('[boot] 预热失败: ' + e.message));

// 聊天链路预热：冷启动后第一个真实请求要 ~49 秒（agent 侧首次初始化），
// 用一次性极小请求把它焐热，避免用户的第一句话撞上冷启动。模型名必须真实存在。
// warmup_chat=false 可关掉这次真实 chat 预热（占住 agent 数十秒，实测 55.7s）。
// 注：曾怀疑它导致 ai-agent 被杀，已复查推翻（README 4.0.58）；现在改成「有真实请求就不预热」。
if (process.env.TRAE2API_WARMUP !== '0' && trae.cfg.warmup_chat !== false) {
  setTimeout(async () => {
    const t0 = Date.now();
    try {
    if (Number(trae.stats.requests) > 0) { log('[boot] 聊天预热跳过：启动后已有真实请求，链路已被焐热'); return; }
      const l = await trae.listModels(true);
      const m = trae.cfg.default_model || l[0]?.name;
      if (!m) { log('[boot] 聊天预热跳过：没有可用模型'); return; }
      await trae.chat({ model: m, prompt: '只回答：好', onThinking: () => {}, onContent: () => {}, onUsage: () => {} });
      log('[boot] 聊天链路预热完成 ' + (Date.now() - t0) + 'ms（模型 ' + m + '）');
    } catch (e) { log('[boot] 聊天预热失败: ' + e.message); }
  }, 500);
}
}, 500);




// ---------------- usage 规范化 ----------------
// 上游用的是 cache_read_input_tokens / reasoning_tokens（Trae 命名），
// 而 OpenAI 兼容客户端（含 DSH 的 pi-ai）只认 prompt_tokens_details.cached_tokens
// 与 completion_tokens_details.reasoning_tokens。两套都发，客户端能读、排查也方便。
// builder 模式实测会把平台自己执行工具的结果以 <result>…</result> 塞进正文，
// 对「模型只给调用、客户端自己执行」的语义是污染，这里剔除。
function stripToolResult(text) {
  if (!text || typeof text !== 'string') return text || '';
  return text
    .replace(/<result>[\s\S]*?<\/result>/gi, '')
    .replace(/<\/?result>/gi, '')
    .trim();
}

function toClientUsage(u) {
  if (!u) return { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 };
  const cached = u.cache_read_input_tokens || u.prompt_tokens_details?.cached_tokens || 0;
  const reasoning = u.reasoning_tokens || u.completion_tokens_details?.reasoning_tokens || 0;
  return {
    ...u,                                    // 上游字段全量透传（含 input/output、max_tokens…）
    prompt_tokens: u.prompt_tokens || 0,
    completion_tokens: u.completion_tokens || 0,
    total_tokens: u.total_tokens || ((u.prompt_tokens || 0) + (u.completion_tokens || 0)),
    prompt_tokens_details: { cached_tokens: cached, cache_creation_tokens: u.cache_creation_input_tokens || 0 },
    completion_tokens_details: { reasoning_tokens: reasoning },
    reasoning_tokens: reasoning,
    cache_read_input_tokens: cached,
  };
}
// ---------------- 图片附件 ----------------
// 把 OpenAI 的 image_url 部件落盘，并把本地路径拼进文本：
// Trae agent 拿到路径后会自己上传到对象存储、过合规检查再喂给模型（含 OCR 级验证）。
async function attachImages(messages) {
  const out = [];
  for (const m of messages) {
    if (!m || typeof m !== 'object' || !Array.isArray(m.content)) { out.push(m); continue; }
    const paths = await attachments.extractImagePaths(m.content);
    if (!paths.length) { out.push(m); continue; }
    const texts = m.content
      .filter((c) => c && typeof c === 'object' && (c.type === 'text' || typeof c.text === 'string'))
      .map((c) => c.text || '');
    const lines = paths.map((p, i) => (p.startsWith('[') ? p : `[图片${i + 1}] 本地路径：${p} —— 请用你的读图能力查看这张图片`));
    out.push({ ...m, content: [...texts, '', ...lines].join('\n').trim(), __images: paths });
  }
  return out;
}
// ---------------- 工具 ----------------
function json(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(body);
}
// chat 请求体上限：图片走 data URL 时是 base64（体积 ≈ 原图 ×1.37），不能再用 8MB 卡死。
// 取「图片上限 + 4MB 余量」，与 lib/attachments.cjs 的 TRAE2API_IMAGE_MAX_MB 保持一致。
const CHAT_BODY_LIMIT = Math.max(8 * 1024 * 1024,
  (Math.max(1, Number(process.env.TRAE2API_IMAGE_MAX_MB || 20)) + 4) * 1048576);
function readBody(req, limit = 8 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let n = 0, settled = false; const chunks = [];
    const fail = (e) => { if (settled) return; settled = true; reject(e); };
    req.on('data', (c) => {
      if (settled) return;                       // 已判超限：只排空，不再累积
      n += c.length;
      if (n > limit) {
        // 4.0.88：以前这里 req.destroy() 会直接掐断 socket，客户端只看到连接被重置、
        // 收不到 413 与文案。改成「停止累积 + 排空剩余数据」，让 handler 正常写 413。
        chunks.length = 0;
        fail(new Error('body too large'));
        try { req.resume(); } catch { /* 有意静默：排空失败不影响已经写出的 413 */ }
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      if (settled) return;
      settled = true;
      try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); } catch (e) { reject(e); }
    });
    req.on('error', fail);
  });
}
const sseHead = (res) => {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  // 诊断：TRAE2API_FAULT_INJECT=stream 时在「流已开始」之后抛错，
  // 用来验证 mid-stream 异常会补 error 帧 + [DONE]（默认关闭）
  if (String(process.env.TRAE2API_FAULT_INJECT || '').toLowerCase() === 'stream') throw new Error('fault-injection: stream');
};
// 在途流式响应登记表：优雅停机时先把它们正常收尾（补 finish + [DONE]），
// 否则客户端会看到 "Stream ended without finish_reason" 这类传输层重试。
const activeStreams = new Set();
const DUMP_SSE = process.env.TRAE2API_DUMP_SSE === '1';
let lastChunkAt = Date.now();
const sendSse = (res, obj) => {
  lastChunkAt = Date.now();
  const body = typeof obj === 'string' ? obj : JSON.stringify(obj);
  if (DUMP_SSE) log('[sse-out] ' + body.slice(0, 300));
  res.write('data: ' + body + '\n\n');
};

// ---------------- OpenAI 兼容 ----------------
// 按模型算「上下文窗口 / 输入预算 / 输出上限」：配置里的三张覆盖表优先，其次上游 model_list 的声明值。
// 为什么要覆盖：上游对 11 个模型一律声明 116000，实测可容纳 1,048,576（README 4.0.67）；输出侧也一律声明 16000，
// 而 DeepSeek-V4-Pro 实测单轮已到 134,997（README 4.0.68）。集中在这里算，/v1/models 与 /api/status 共用同一份口径。
function modelCapacity(m) {
  return capacityOf(m, trae.cfg || {});   // 口径在 lib/caps.cjs（可单测）
}

async function handleModels(req, res) {
  try {
    const list = await trae.listModels(true);
    healer.noteSuccess();
    // 4.5.2：客户端选模型原来全靠猜（实测 p90 从 21s 到 246s 不等）。附一个非标准字段，
    // 兼容 OpenAI 的客户端会忽略未知字段，愿意用的客户端就能按成功率/延迟挑模型。
    const health = summarizeModelHealth({ rows: JOURNAL, now: Date.now() });
    json(res, 200, {
      object: 'list',
      data: list.map(m => {
        const cap = modelCapacity(m);
        return {
          id: m.name, object: 'model', created: Math.floor(Date.now() / 1000), owned_by: 'trae',
          display_name: m.display_name, multimodal: !!m.multimodal, is_beta: !!m.is_beta,
          // 上游 model_list 给的 116000 是它的预算口径；实测真实上限 1,048,576（见 README），
          // 这里按模型覆盖，避免客户端点「获取可用模型」时把窗口冲回 116k。
          context_window: cap.context_window,
          prompt_max_tokens: cap.prompt_max_tokens,
          // 网关自己的默认模型（客户端「获取可用模型」时可以据此预选；上游声明的默认不算数）
          is_default: String(trae.cfg.default_model || '') === String(m.name),
          max_turns: m.max_turns?.default ?? m.max_turns ?? null,
          max_tokens: cap.max_tokens,
          // 备注：标注值可能低于真实上限时说明一下（客户端可展示，缺省不输出）
          ...(cap.max_tokens_note ? { max_tokens_note: cap.max_tokens_note } : {}),
          // 兼容别名：不同客户端认不同字段名（DSH 读 context_window/context_length/max_tokens/max_output_tokens，
          // Cline/Roo 读 context_length，LiteLLM 风格读 max_input_tokens/limit.*）。多给几份，省得各自解析不到退回默认值。
          ...modelAliasFields(cap),
          ...(health[String(m.name)] ? { x_health: { window: '1h', ...health[String(m.name)] } } : {}),
        };
      }),
    });
  } catch (e) {
    if (/RPC 超时|超时/.test(String(e.message))) healer.noteFailure('model_list');
    json(res, 500, { error: { message: e.message, type: 'upstream_error', code: 'upstream_error' } });
  }
}

// /v1 限流：rate_limit_per_min 按 key（Bearer 或客户端 IP），max_concurrent 是全局在飞上限。
// 两者默认 0 = 不限制（保持旧行为）；生产在 data/config.json 里显式开启。
let v1Limiter = null;
function v1LimiterOf() {
  const perMin = Math.max(0, Number(trae.cfg.rate_limit_per_min) || 0);
  const maxConcurrent = Math.max(0, Number(trae.cfg.max_concurrent) || 0);
  if (!v1Limiter || v1Limiter.config.perMin !== perMin || v1Limiter.config.maxConcurrent !== maxConcurrent) {
    v1Limiter = createLimiter({ perMin, maxConcurrent });
  }
  return v1Limiter;
}
async function handleChat(req, res) {
  // 限流闸门：超限直接 429（带 Retry-After），并记一笔审计
  const limiter = v1LimiterOf();
  const authKey = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  const limKey = authKey || (req.socket.remoteAddress || '?');
  const lim = limiter.acquire(limKey);
  if (!lim.ok) {
    const sec = Math.max(1, Math.ceil((lim.retryAfterMs || 1000) / 1000));
    log('[ratelimit] ' + (lim.reason === 'concurrency' ? '并发已满' : '每分钟请求数超限') + '，key=' + String(limKey).slice(0, 8) + '***');
    res.setHeader('Retry-After', String(sec));
    recordRequest({ kind: 'json', model: '-', status: 'error', ms: 0, tools: 0, callNames: [], error: 'ratelimit:' + lim.reason });
    return json(res, 429, { error: { message: '请求过于频繁（' + lim.reason + '），请 ' + sec + ' 秒后重试', type: 'rate_limit', code: 'rate_limit' } });
  }
  inflightChats += 1;
  const inflightToken = Symbol('inflight');
  inflightSeen.set(inflightToken, Date.now());
  const t0 = Date.now();
  try {
    return await handleChatInner(req, res);
  } catch (e) {
    // 2026-11-30：以前这里只有 finally，异常上升成 unhandledRejection（只记日志），
    // HTTP 连接会一直挂着等客户端自己超时。现在无论异常发生在发头之前还是流式进行中，
    // 都保证给客户端一个明确的收尾（500 JSON 或 SSE error 帧 + [DONE]）。
    const mode = respondInternalError(res, e, { headers: { "X-Trae2api-Error": "internal" } });
    log('[internal] 请求处理异常（已按 ' + mode + ' 收尾）: ' + ((e && e.stack) || e));
    // recordRequest 内部自己吞掉了写盘异常，这里不需要再包一层（静默 catch 闸门也拦）
    // 审计里标清是「流式已开始」还是「还没发头」，便于和面板的失败率口径对齐
    const wasSse = /text\/event-stream/.test(String((res.getHeader && res.getHeader('Content-Type')) || ''));
    recordRequest({ kind: wasSse ? 'sse' : 'json', model: '-', status: 'internal_error', agentType: req.__agentType || undefined, ms: Date.now() - t0, tools: 0, callNames: [], error: 'internal: ' + ((e && e.message) || e) });
    return undefined;
  } finally {
    inflightChats -= 1;
    inflightSeen.delete(inflightToken);
    limiter.release();
  }
}

// 诊断用故障注入：TRAE2API_FAULT_INJECT=chat 时每次请求都在最开头抛错，
// 用来验证「异常兜底应答」真的生效（默认关闭，生产不留开关风险）。
const FAULT_INJECT = String(process.env.TRAE2API_FAULT_INJECT || '').trim().toLowerCase();
// 4.5.21：db-busy-once —— 第一次 runOnce 伪装成上游库忙，之后正常（用来端到端验证自动重试接线）
let dbBusyInjectCount = 0;
// 4.5.28：empty-once —— 第一次 runOnce 只吐思考不吐正文，第二次给正文（验证纠偏重试接线）
let emptyInjectCount = 0;
// 库忙重试的"首轮耗时上限"：超过它就不重试（速败才值得救；2 分钟的长尾再等一轮只是加倍折磨）
const DB_BUSY_RETRY_MAX_MS = Math.max(0, Number(process.env.TRAE2API_DB_RETRY_MAX_MS ?? 20000) || 0);

async function handleChatInner(req, res) {
  if (FAULT_INJECT === 'chat') throw new Error('fault-injection: chat');
  // 4.5.2：声明必须在最前面 —— 校验拒绝 / 模型 404 这些早退路径的审计行也要带这个字段，
  // 声明放在中段会触发 TDZ（"Cannot access before initialization"），2026-12-03 被 test-http-integration 抓到过。
  let firstByteMs = 0;       // 首个「有内容给客户端」的时刻（区分上游慢 vs 后处理慢）
  let body;
try { body = await readBody(req, CHAT_BODY_LIMIT); } catch (e) {
    if (/body too large/i.test(String(e && e.message))) {
      return json(res, 413, { error: { message: '请求体超过上限 ' + Math.round(CHAT_BODY_LIMIT / 1048576) + ' MB（图片请用远程 URL，或调大 TRAE2API_IMAGE_MAX_MB）', type: 'invalid_request_error', code: 'payload_too_large' } });
    }
    return json(res, 400, { error: { message: 'invalid json: ' + e.message, type: 'invalid_request_error', code: 'invalid_json' } });
  }

  // 上游 agent 模式：放在最前面算，保证后续所有审计行都能带上 agentType
  const agentType = body.agent_type || trae.cfg.default_agent_type || 'chat';
  // builder 首字兜底：0 = 关闭（默认）；设成 45000 表示 builder 模式 45 秒没有任何输出就改用 chat 重试一次
  const BUILDER_FALLBACK_MS = Math.max(0, Number(trae.cfg.builder_fallback_ms) || 0);
  let effectiveAgentType = agentType;
  req.__agentType = effectiveAgentType;   // 供 handleChat 的兜底 catch 写审计
  let builderFellBack = false;
  let interruptRetried = false;   // 上游中途断开的重试只用一次
let dbBusyRetried = false;        // 4.5.21：上游"数据库忙"的自动重试只用一次
  let onlyThinkingRetried = false;   // 4.5.28：只思考不输出的自动纠偏重试只用一次
  let model = body.model || trae.cfg.default_model || 'DeepSeek-V4-Pro';
  // 4.5.2：按模型统计在飞（res 的 close 事件一定会触发，异常路径也能回收）
  bumpInflightModel(model, +1);
  res.once('close', () => bumpInflightModel(model, -1));
  // 模型名校验：上游对未知模型名不报错，而是用账号默认模型回答（静默替换），
  // 所以必须在这里拦住：先查别名表，再对目录做精确匹配，未知则 404 并给出近似名。
  if (body.model) {
    const r = await checkModel(model);
    if (!r.ok) {
      trae.stats.fail++;
      recordRequest({ firstByteMs: firstByteMs || null, agentType: effectiveAgentType, kind: 'json', model, status: 'error', ms: 0, tools: 0, callNames: [], error: r.message, statusDetail: r.detail });
      return json(res, 404, { error: { message: r.message, type: 'invalid_request_error', code: 'model_not_found' } });
    }
    model = r.name;
  }
  // 4.0.89：输入校验统一走 lib/request-validate.cjs（畸形 tools/messages 不再打成 500，agent_type 走白名单）
  {
    const v = validateChatBody(body);
    if (!v.ok) {
      log('[validate] 400 ' + v.code + ' @ ' + v.param + ': ' + v.message);
      // 4.0.90：校验拒绝也进审计（否则客户端发错完全没痕迹，面板「错误汇总」看不到）
      recordRequest({
        firstByteMs: firstByteMs || null,
        kind: 'json', model: String(body.model || trae.cfg.default_model || '-'), status: 'error', ms: 0,
        tools: 0, callNames: [], agentType: effectiveAgentType,
        error: 'validate:' + v.code + (v.param ? ' @' + v.param : ''),
      });
      return json(res, 400, { error: { message: v.message, type: 'invalid_request_error', code: v.code, param: v.param } });
    }
  }
  const stream = !!body.stream;
  // P2 #5：OpenAI 的 stream_options.include_usage —— 打开后在 [DONE] 前多发一帧纯 usage（choices 为空数组）
  const includeUsage = !!(body.stream_options && body.stream_options.include_usage);
  const tools = Array.isArray(body.tools) ? body.tools.filter(t => (t.function || t).name) : [];
  const toolChoice = body.tool_choice;
  const useTools = tools.length > 0 && toolChoice !== 'none';
  // 工具块渲染参数：native_ban / tool_schema_depth / tool_block_budget（都在 data/config.json）
  let nativeBan = true, schemaDepth, blockBudget;
  try {
    const c = JSON.parse(fs.readFileSync(path.join(__dirname, 'data', 'config.json'), 'utf8'));
    if (c.native_ban === false) nativeBan = false;
    if (Number.isFinite(Number(c.tool_schema_depth))) schemaDepth = Number(c.tool_schema_depth);
    if (Number.isFinite(Number(c.tool_block_budget))) blockBudget = Number(c.tool_block_budget);
  } catch (e) {
    // 读配置失败不该阻断请求（用默认值继续），但要留痕：以前这里彻底静默，配置坏了完全看不出来
    log('[config] 读取工具块参数失败，按默认值继续: ' + (e && e.message));
  }
  const blockReport = {};
  // 工作区校验（只校验、不改行为）：客户端若声明了一个不存在的工作目录，直接告诉它，
  // 而不是把假路径发给上游换回一个空结果/莫名的项目错误（实测 create_chat_session 会报 992501）。
  // workspace_check: "error"（默认，HTTP 400 明确报错）| "warn"（放行 + 响应头 + 日志）| "off"
  const wsCheckMode = String(trae.cfg.workspace_check || 'error').toLowerCase();
  if (wsCheckMode !== 'off') {
    try {
      const declared = WD.extractDeclared(body.messages, { scope: trae.cfg.workspace_declare_scope === 'system' ? 'system' : 'all' });
      if (declared) {
        const chk = WSC.checkWorkspace(declared, { requireWritable: trae.cfg.workspace_check_writable === true });
        res.setHeader('x-trae-workspace-check', chk.kind);
        if (!chk.ok) {
          const msg = WSC.describe(chk);
          log('[ws-check] ' + chk.kind + ': ' + declared + '（action=' + wsCheckMode + '）');
          if (wsCheckMode === 'error') {
            trae.stats.fail++;
            return json(res, 400, { error: { message: msg, type: 'invalid_workspace', code: 'workspace_' + chk.kind.replace(/-/g, '_'), workspace: declared } });
          }
        }
      }
    } catch (e) { log('[ws-check] 校验异常: ' + e.message); }
  }
  // 工作区归属（只写提示词，不改请求参数）：仿照 CALL 禁令的写法，把"锚点不是工作目录"讲死。
  // 开关 workspace_notice（默认开）。实测：路径名里写指令无效，提示词段落有效。
  let wsNotice = '';
  if (trae.cfg.workspace_notice !== false) {
    const anchor = String(trae.cfg.workspace_folder || '').trim();
    // 2026-11-24：不再按「是否识别到声明」分支（用户要求去掉兜底，怕误识别）。
    // 提示词只说明「网关目录无效、以调用方声明为准」，不再决定用哪个目录、也不反问。
    wsNotice = WSN.buildNotice({ anchor });
  }
  // CALL 形态：raw（裸 CALL 行，默认）| fence（```call 代码块）；请求头 X-Call-Format 可临时覆盖（诊断/A-B 用）
  // P2 #8：X-Call-Format 是诊断开关，默认只对本机回环生效（LAN 客户端拿到 key 也不能按请求改形态），
  // 需要给远端调试时在 data/config.json 里显式写 "allow_call_format_header": true。
  const fmtHeader = String((req.headers && req.headers['x-call-format']) || '').toLowerCase();
  const fmtHeaderAllowed = !fmtHeader || isLoopback(req) || trae.cfg.allow_call_format_header === true;
  const callFormat = ((fmtHeaderAllowed && fmtHeader ? fmtHeader : String((trae.cfg && trae.cfg.call_format) || 'fence')).toLowerCase() === 'fence') ? 'fence' : 'raw';
  const toolInstr = useTools
    ? buildToolInstruction(tools, toolChoice, { nativeBan, depth: schemaDepth, budget: blockBudget, report: blockReport, style: trae.cfg.instruction_style || 'aligned', callFormat })
    : '';
  const extraSystem = [wsNotice, toolInstr].filter(Boolean).join('\n\n');
  // 工具名守卫：把「模型写的名字」对齐到「本次请求声明的名字」（完全相等 / 忽略大小写与下划线 / tool_aliases）
  const declaredToolNames = (tools || []).map((t) => (t && t.function && t.function.name) || (t && t.name) || "").filter(Boolean);
  const toolAliases = (trae.cfg && trae.cfg.tool_aliases) || {};
  const undeclaredMode = String((trae.cfg && trae.cfg.undeclared_tool_mode) || "feedback").toLowerCase();
  const undeclaredRetriesMax = Math.max(0, Number((trae.cfg && trae.cfg.undeclared_tool_retries) ?? 1) || 0);
  // CALL 位置策略：line-start（默认，与流式判定同一真源）| anywhere（旧行为：句中 CALL 也算调用）
  const callPositionMode = String((trae.cfg && trae.cfg.call_position) || 'line-start').toLowerCase() === 'anywhere' ? 'anywhere' : 'line-start';
  const callPositionRetryMax = Math.max(0, Number((trae.cfg && trae.cfg.call_position_retry) ?? 1) || 0);
  if (useTools) {
    trae.stats.lastToolBlock = blockReport;   // 供 /api/status 观察：full/signature + 字符数
    log(`[tools] ${blockReport.toolCount} 个工具 → ${blockReport.mode} ${blockReport.chars} 字符（depth=${blockReport.depth}）`);
  }
  // 图片：OpenAI 的 image_url 部件先落盘，再把本地路径写进提示词（agent 自带读图/上传能力）
  let messagesForPrompt = body.messages;
  if (trae.cfg.image_passthrough !== false) {
    try {
      const before = JSON.stringify(body.messages || []).length;
      messagesForPrompt = await attachImages(body.messages || []);
      const paths = [];
      for (const m of messagesForPrompt) for (const p of m.__images || []) paths.push(p);
      if (paths.length) log(`[image] ${paths.length} 张图已落盘: ${paths.map(p => p.split('/').pop()).join(', ')}（输入 ${before} 字节）`);
    } catch (e) {
      if (isAgentOffline(e)) {
        const msg = '上游 AI agent 未运行（本地 Trae 扩展/独立 agent 都没有响应握手）：' + e.message;
        log('[agent-offline] ' + msg);
        recordRequest({ firstByteMs: firstByteMs || null, agentType: effectiveAgentType, kind: stream ? 'stream' : 'json', model, status: 'agent_offline', ms: Date.now() - t0, tools: tools.length, callNames: [], error: msg });
        if (stream) { stopHeartbeat(); sendSse(res, { error: { message: msg, type: 'agent_offline' } }); sendSse(res, '[DONE]'); res.end(); }
        else json(res, 503, { error: { message: msg, type: 'agent_offline', code: 'agent_offline' } });
        return;
      }
      log('[image] 处理失败，按纯文本继续: ' + e.message);
      messagesForPrompt = body.messages;
    }
  }
  // 没声明工作区时，把一句提醒贴到末条用户消息前（贴着问题的指令更有效）
  // （末尾提醒已移除：实测只要开头那段说明就够，避免往用户消息里塞内容）
  // 思考回填（用户要求按正常 agent 行为：把历史各轮的思考一并带给上游）
  //   reasoning_context: 'off' | 'last' | 'all'（默认 all）
  //   reasoning_context_max_chars: 单轮截断（默认 0 = 不限）
  //   reasoning_context_total_max_chars: 思考总量上限（默认 0 = 不限）
  const rznMode = String(trae.cfg.reasoning_context || 'all').toLowerCase();
  // 4.5.23：末条是工具结果时补过渡语。tool_result_hint 默认开（true=内置文案；字符串=自定义；false=关）
  const toolHintCfg = trae.cfg.tool_result_hint;
  const toolResultHint = toolHintCfg === false ? '' : (typeof toolHintCfg === 'string' ? toolHintCfg : true);
  let prompt = TraeService.flattenMessages(messagesForPrompt, extraSystem, {
    includeReasoning: ['off', 'last', 'all'].includes(rznMode) ? rznMode : 'all',
    reasoningMaxChars: Number(trae.cfg.reasoning_context_max_chars || 0),
    reasoningTotalMaxChars: Number(trae.cfg.reasoning_context_total_max_chars || 0),
    toolResultHint,
  });
  if (rznMode !== 'off') {
    const inChars = (Array.isArray(messagesForPrompt) ? messagesForPrompt : [])
      .filter(m => m && m.role === 'assistant')
      .reduce((a, m) => a + String(m.reasoning_content || m.reasoning || '').length, 0);
    log('[rzn] 模式=' + rznMode + ' 历史思考字符=' + inChars + ' prompt字符=' + prompt.length);
  }
  // 末尾再贴一句工作区提醒（workspace_notice_tail，默认开）：拼在 prompt 最后，不动客户端消息，
  // 并明确「只用于自我约束，不要写进回答正文」，避免它被复述到用户可见的答案里。
  if (trae.cfg.workspace_notice !== false && trae.cfg.workspace_notice_tail !== false) {
    try {
      const wsTail = WSN.buildTailNotice();
      if (wsTail) prompt = prompt + '\n\n' + wsTail;
    } catch (e) { log('[ws-notice] 末尾提醒失败: ' + e.message); }
  }
  if (!prompt.trim()) return json(res, 400, { error: { message: 'messages 为空', type: 'invalid_request_error', code: 'invalid_messages' } });

  const id = 'chatcmpl-' + crypto.randomUUID().replace(/-/g, '').slice(0, 24);
  const created = Math.floor(Date.now() / 1000);
  trae.stats.requests++;
  const t0 = Date.now();

  /** 跑一次模型，收集 thinking/content/usage */
  // 实测（2026-11-20）：builder 模式的平台提示词没有 "Chat Mode - Read-Only" 那条与 CALL 协议冲突的约束，
  // 同一重任务下思考量从 ~51,000 字符降到 ~15,000（3.4×）、耗时 274s → 68s，且 CALL 协议行为完全一致。
  // project_id 与具体 agent 通道（扩展 / 独立）绑定：换通道后旧 id 会 "Project not found"，
  // 因此记录它是哪个通道申请的，不一致就清空让 ensureProjectId 重新申请。
  {
    const chanTag = 'extension';   // 只有 extension 一条通道（自包含运行时由 aiserver 拉起 ai-agent）
    if (trae.cfg.local_project_id && trae.cfg.local_project_id_tag !== chanTag) {
      log('[project] 通道切换为 ' + chanTag + '，清空旧 project_id ' + trae.cfg.local_project_id);
      trae.cfg.local_project_id = '';
      trae.cfg.local_project_id_tag = chanTag;
      require('./lib/trae.cjs').saveConfig(trae.cfg);
    } else if (!trae.cfg.local_project_id_tag) {
      trae.cfg.local_project_id_tag = chanTag;
    }
  }
  const agentId = body.agent_id || (agentType === 'builder' ? 'builder' : 'chat');

  // 真流式：思考与正文都边到边发。
  // 正文要先缓冲几个字符判断是不是 CALL 工具调用行（是则不流，留给 tool_calls 通道）。
  let headSent = false, pending = '', streaming = false, toolMode = false;
// 早公告：一次请求可能有多个并行调用，按出现顺序逐个公告（name 先到，arguments 流尾补齐）
const earlyCalls = [];   // [{ id, name, index, used }]
let scanBuf = '';        // toolMode 之后继续扫描后续调用的滚动缓冲（上限 8KB）

/** 公告一个工具名（同名只公告一次；未声明且非 passthrough 时不公告） */
const announceCall = (rawName, tag) => {
  const nm = String(rawName || "").trim();
  if (!nm || earlyCalls.length >= 4) return null;
  const resolved = resolveToolName(nm, declaredToolNames, toolAliases);
  const name = resolved || nm;
  if (!resolved && undeclaredMode !== "passthrough") {
    log("[toolcall] 早公告跳过：未在本次请求声明里 → " + nm + "（稍后回灌给上游）");
    return null;
  }
  if (earlyCalls.some((e) => e.name === name)) return null;
  const idx = earlyCalls.length;
  const rec = { id: 'call_' + Math.random().toString(36).slice(2, 10), name, index: idx, used: false };
  earlyCalls.push(rec);
  sentPayload = true;   // 早公告也算已发给客户端：中途断开时不能再重试，否则客户端收到重复工具调用
  ensureHead();
  sendSse(res, { id, object: 'chat.completion.chunk', created, model, choices: [{ index: 0, delta: { tool_calls: [{ index: idx, id: rec.id, type: 'function', function: { name, arguments: '' } }] }, finish_reason: null }], usage: null });
  log('[toolcall] 早公告' + (tag ? '(' + tag + ')' : '') + ' ' + name + '（' + (Date.now() - t0) + 'ms' + (idx ? ', 第 ' + (idx + 1) + ' 个' : '') + '）');
  return rec;
};

/** toolMode 期间继续从增量里找后续调用（并行调用时第 2、3 个也能早公告） */
const scanMoreCalls = (d) => {
  if (!useTools || earlyCalls.length >= 4) return;
  scanBuf = (scanBuf + d).slice(-8192);
  const FENCE = /```+[ \t]*(?:call|tool|call_tool)[ \t]*\r?\n[ \t]*([A-Za-z_][\w.\-]*)/gi;
  const BARE = /(^|\n)[ \t]*CALL[ \t]+([A-Za-z_][\w.\-]*)/gi;
  let mm;
  FENCE.lastIndex = 0;
  while ((mm = FENCE.exec(scanBuf))) announceCall(mm[1], 'more');
  BARE.lastIndex = 0;
  while ((mm = BARE.exec(scanBuf))) announceCall(mm[2], 'more');
};
  const HOLD = 12;
  let holdBuf = '';
  let sseStarted = false;
  let sentPayload = false;   // 已把正文/工具调用发给客户端（决定能不能安全重试）
  let heartbeat = null;
  const startHeartbeat = () => {
  if (heartbeat) return;
  // 每 1s 检查一次：超过 stream_keepalive_ms（默认 20s）没有任何数据帧，就发一个空 delta 帧。
  // 为什么不是只发 ': ping'：pi-ai 的 idle watchdog 只在解析到 chunk 时重置，SSE 注释不计入，
  // 于是 CALL 参数生成期（会把正文丢弃）或长思考期一超过客户端阈值（默认 300000ms）就报
  // 'pi-ai stream idle timeout'。空 delta 是合法 chunk，客户端会忽略内容但会重置 watchdog。
  let pingTick = 0;
  heartbeat = setInterval(() => {
    try {
      pingTick += 1;
      const ka = Number(trae.cfg.stream_keepalive_ms ?? 20000);
      if (shouldKeepalive(lastChunkAt, Date.now(), ka)) {
        sendSse(res, { id, object: 'chat.completion.chunk', created, model, choices: [{ index: 0, delta: {}, finish_reason: null }] });
      } else if (shouldPing(pingTick, 15) && Date.now() - lastChunkAt >= 14000) {
        res.write(': ping\n\n');
      }
    } catch {}
  }, 1000);
};
  const stopHeartbeat = () => { if (heartbeat) { clearInterval(heartbeat); heartbeat = null; } };
  const beginSse = () => {
    if (sseStarted) return;
    sseStarted = true;
    res._traeModel = model;
    activeStreams.add(res);
    res.on('close', () => activeStreams.delete(res));
    sseHead(res);
    startHeartbeat();
  };
  const ensureHead = () => {
    if (headSent) return;
    beginSse();
    sendSse(res, { id, object: 'chat.completion.chunk', created, model, choices: [{ index: 0, delta: { role: 'assistant' }, finish_reason: null }] });
    headSent = true;
  };
  // 4.5.24：是否已向客户端发过任何 delta（正文或思考）。
  // 这是「能否安全重试」的唯一判据：SSE 头与 role 帧可以重复发送（ensureHead 有 headSent 保护），
  // 但一旦吐过正文/思考，重试就会让客户端收到重复内容。
  // 历史教训：4.5.21 曾用 `!res.headersSent` 判定，而 stream 请求一开始就 beginSse() 发了头，
  // 导致 db-busy 自动重试**从未生效**（metrics 里 db_busy_retries_total 恒为 0）。
  let anyDeltaSent = false;
  const resetEmitter = () => { pending = ''; holdBuf = ''; streaming = false; toolMode = false; earlyCalls.length = 0; scanBuf = ''; };
  const emit = stream ? {
    thinking: (d) => {
      if (!firstByteMs) firstByteMs = Date.now() - t0;
      anyDeltaSent = true;   // 思考帧也算「已发给客户端」，之后不能再重试
      ensureHead();
      sendSse(res, { id, object: 'chat.completion.chunk', created, model, choices: [{ index: 0, delta: { reasoning_content: d }, finish_reason: null }] });
    },
    content: (d) => {
      if (!firstByteMs) firstByteMs = Date.now() - t0;
      sentPayload = true;   // 保守：模型一旦产出正文，就认为客户端可能已看到，后续失败不再重试
      anyDeltaSent = true;
      if (toolMode) { scanMoreCalls(d); return; }
      // 没有声明工具时不需要判断 CALL 行，直接流（零缓冲）
      if (!useTools) {
        // 4.5.22 修：这里必须置 streaming = true。此前漏了，导致收尾那句
        // `if (contentText && !streaming)` 判定为「还没流过」，把整段正文又发了一遍
        // —— 表现就是「流式 + 不声明工具」的请求正文精确重复两次（非流式正常）。
        streaming = true;
        ensureHead();
        sendSse(res, { id, object: 'chat.completion.chunk', created, model, choices: [{ index: 0, delta: { content: d }, finish_reason: null }] });
        return;
      }
      // 关键：CALL 行可能出现在正文中间（模型先写一段前言再调工具）。
      // 因此始终保留尾部 HOLD 个字符，一边扫 "行首 CALL" 标记，一边把安全部分吐出去。
      holdBuf += d;
      // 代码块形态：```call 开头就是调用（与裸 CALL 行并列判断）
      const FENCE_CALL_START_RE = /(^|\n)[ \t]*```+[ \t]*(?:call|tool|call_tool)[ \t]*\r?\n/i;
      const fm = holdBuf.search(FENCE_CALL_START_RE);
      if (fm >= 0) {
        const headF = holdBuf.slice(0, fm);
        if (headF.trim()) { streaming = true; ensureHead(); sendSse(res, { id, object: 'chat.completion.chunk', created, model, choices: [{ index: 0, delta: { content: headF }, finish_reason: null }] }); }
        // 早公告：块内第一行的工具名（拿不到就不公告，交给流尾）
        const nmF = (holdBuf.slice(fm).match(/```+[ \t]*(?:call|tool|call_tool)[ \t]*\r?\n[ \t]*([A-Za-z_][\w.\-]*)/i) || [])[1];
        if (nmF) {
          const announced = announceCall(nmF, "fence");
          if (announced) {
            void announced;
          }
        }
        toolMode = true;
        holdBuf = '';
        return;
      }

      const m = holdBuf.search(LINE_START_CALL_RE);
      if (m >= 0) {
        const upto = m === 0 ? 0 : m + (holdBuf[m] === '\n' ? 1 : 0);
        const head = holdBuf.slice(0, m);
        if (head.trim()) { streaming = true; ensureHead(); sendSse(res, { id, object: 'chat.completion.chunk', created, model, choices: [{ index: 0, delta: { content: head }, finish_reason: null }] }); }
        // 2026-11-24：检测到 CALL 行就立刻公告工具名。此前要等整段 JSON 参数生成完（实测静默 12.9s）
        // 才发 tool_calls，客户端这段时间零输出，表现为「流卡住」。先发 name（arguments 空），流尾再补参数。
        announceCall((holdBuf.slice(m).match(/CALL[ \t]*([A-Za-z0-9_.\-]+)/i) || [])[1], "");
        toolMode = true;
        holdBuf = '';
        return;
      }
      {
        // 疑似 CALL 扣留：缓冲区里只要出现 CALL，就先不往外流（详见 lib/stream-call.cjs）
        const plan = planFlush(holdBuf, { tail: HOLD });
        if (plan.emit) {
          holdBuf = plan.hold;
          streaming = true;
          ensureHead();
          sendSse(res, { id, object: 'chat.completion.chunk', created, model, choices: [{ index: 0, delta: { content: plan.emit }, finish_reason: null }] });
        } else {
          holdBuf = plan.hold;
        }
      }
    },
    flush: () => {
      // 收尾时把还在缓冲里的安全尾巴吐出去（工具模式则丢弃）
      if (toolMode || !useTools || !holdBuf) return;
      const raw = holdBuf; holdBuf = '';
      // 尾部若含完整 CALL 片段（例如句中写法被判定为违规），宁可去掉也不发裸 CALL
      const out = stripCallsFromTail(raw, findCallCandidatesEx);
      if (!out) return;
      streaming = true; ensureHead();
      sendSse(res, { id, object: 'chat.completion.chunk', created, model, choices: [{ index: 0, delta: { content: out }, finish_reason: null }] });
    },
  } : null;

  // 客户端断开就中止上游：否则它会把这一轮生成完（长思考/长输出能烧几分钟并占账号池）
  let clientGone = false;
  let currentAbort = null;
  res.on('close', () => {
    if (res.writableEnded) return;
    clientGone = true;
    try { currentAbort?.abort(new Error('client gone')); } catch {}
    log('[client-gone] 客户端提前断开，已中止上游生成');
  });
  if (stream) beginSse();   // 立刻开 SSE + 心跳，长生成期间也保持连接活着

  // 思考预算看门狗：实测上游单轮输出硬上限是 16,000 tokens，而模型在"工具结果很多"的续跑里
  // 会把整份预算烧在思考上（reasoning 15,900+ 后直接结束，一个字正文都没有）。
  // 一旦思考字符数超过阈值且还没产出任何正文/调用，就主动掐断并用纠偏提示重试一次。
  // 客户端可以用 max_tokens 声明本轮的输出预算（上游没有这个参数，但我们可以拿它当"思考预算的上界"）：
  // 阈值 = min(配置值, max_tokens × 2)，避免客户端只要 2k 输出时仍允许思考 1 万 tokens。
  const clientMaxTokens = Number(body?.max_tokens ?? body?.max_completion_tokens ?? 0);
  // 0 或未配置 = 关闭（当前默认关闭，按用户要求"先不改掐断重试"）
  const REASONING_ABORT_CONFIG = Number(trae.cfg.reasoning_abort_chars ?? 0);
  const REASONING_ABORT_CHARS = !(REASONING_ABORT_CONFIG > 0)
    ? 0
    : (clientMaxTokens > 0
        ? Math.min(REASONING_ABORT_CONFIG, Math.max(4000, clientMaxTokens * 2))
        : REASONING_ABORT_CONFIG);
  const runOnce = async (p, opts = {}) => {
    let content = '', reason = '', usage = null, status = null, abortedForReasoning = false;
    const ac = new AbortController();
    currentAbort = ac;   // 供 res.close 中止
    // builder 首字看门狗：到点仍无任何输出就中止这一轮（外层据此改用 chat 重试）
    let abortedForBuilderFallback = false;
    let fbTimer = null;
    let lastDataAt = Date.now();
    // 4.5.22 测试注入：模拟上游分片，**真正驱动 emit.content**。
    // 关键：必须走「逐帧流出」这条路径，才能覆盖「正文被发两遍」的缺陷
    // （早前版本在函数末尾直接 return 固定正文，根本不会调用 emit，属于空测）。
    // 4.5.24 测试注入：先吐思考帧、再报库忙。用于验证「已发过 delta 就不能重试」这条保守判据
    if (FAULT_INJECT === 'db-busy-after-thinking') {
      const think = '思考片段-用于验证不重试';
      if (emit) emit.thinking(think);
      reason += think;
      return { content: '', reason, usage: null, status: 'error',
        abortedForReasoning: false, abortedForBuilderFallback: false,
        errMsg: 'Database error: Execution Error: error returned from database: (code: 5) database is locked' };
    }
    if (FAULT_INJECT === 'echo-ok') {
      for (const frag of ['测试', '正文']) { content += frag; lastDataAt = Date.now(); if (emit) emit.content(frag); }
      usage = { prompt_tokens: 12, completion_tokens: 4, total_tokens: 16 };
      return { content, reason: '', usage, status: 'completed',
        abortedForReasoning: false, abortedForBuilderFallback: false, errMsg: null };
    }
    // 4.5.28 测试注入：第一次只吐思考、不吐正文（模拟"只思考不输出"），第二次给正文
    if (FAULT_INJECT === 'empty-once') {
      emptyInjectCount++;
      if (emptyInjectCount === 1) {
        const think = '思考片段-只思考不输出';
        if (emit) emit.thinking(think);
        reason += think;
        return { content: '', reason, usage: { prompt_tokens: 12, completion_tokens: 4, total_tokens: 16 }, status: 'completed',
          abortedForReasoning: false, abortedForBuilderFallback: false, errMsg: null };
      }
      const ans = '纠偏重试后的正文';
      content += ans; lastDataAt = Date.now(); if (emit) emit.content(ans);
      return { content, reason: '', usage: { prompt_tokens: 14, completion_tokens: 4, total_tokens: 18 }, status: 'completed',
        abortedForReasoning: false, abortedForBuilderFallback: false, errMsg: null };
    }
    if (effectiveAgentType === 'builder' && BUILDER_FALLBACK_MS > 0 && !opts.noBuilderFallback) {
      // 卡死的特征是「先出几帧、随后长时间静默」，所以按空闲时长判定（每 1/3 阈值查一次）
      const tick = Math.max(1000, Math.min(5000, Math.floor(BUILDER_FALLBACK_MS / 3)));
      fbTimer = setInterval(() => {
        if (abortedForBuilderFallback) return;
        if (Date.now() - lastDataAt < BUILDER_FALLBACK_MS) return;
        abortedForBuilderFallback = true;
        log('[builder-fallback] builder 模式静默 ' + (Date.now() - lastDataAt) + 'ms（阈值 ' + BUILDER_FALLBACK_MS + 'ms，已出 ' + (content.length + reason.length) + ' 字符），中止这一轮');
        try { ac.abort(new Error('builder fallback: idle')); } catch {}
      }, tick);
    }
    const rr = await trae.chat({
      model, prompt: p,
      agentType: effectiveAgentType,
      agentId,
      signal: ac.signal,
      onThinking: (d) => {
        reason += d;
        lastDataAt = Date.now();
        if (emit && !opts.silentThinking) emit.thinking(d);   // 4.5.28：纠偏重试时不重发思考帧
        if (!opts.noAbort && REASONING_ABORT_CHARS > 0 && !content && reason.length > REASONING_ABORT_CHARS && !abortedForReasoning) {
          abortedForReasoning = true;
          log('[reasoning-abort] 思考已达 ' + reason.length + ' 字符仍未产出正文，掐断并重试');
          try { ac.abort(new Error('reasoning budget exceeded')); } catch {}
        }
      },
      onContent: (d) => { content += d; lastDataAt = Date.now(); if (emit) emit.content(d); },
      onUsage: (u) => { usage = u; },
    }).catch((e) => ({
      // 传输层故障（套接字/运行时断了）与「模型自己报错」要分开：前者意味着已发出的内容作废
      status: !clientGone && isTransportError(e) ? 'upstream_interrupted' : statusOfRunAbort({ clientGone, abortedForReasoning }),
      error: e,
    }));
    status = rr?.status || null;
    // 保留上游 error 的摘要，空结果守卫要靠它区分「连接/会话错误」与「真·空回答」
    const errMsg = rr?.error
      ? String(rr.error.message || (rr.error.data && JSON.stringify(rr.error.data)) || JSON.stringify(rr.error)).slice(0, 240)
      : null;
    if (fbTimer) clearInterval(fbTimer);

  // 4.5.21 测试注入：第一次调用伪装成 database is locked，触发上层重试；第二次走正常路径
  if (FAULT_INJECT === 'db-busy-slow-once') {
    dbBusyInjectCount++;
    if (dbBusyInjectCount === 1) {
      const t = Date.now(); while (Date.now() - t < 300) { /* 模拟长尾：拖 300ms 再报错 */ }
      return { content: '', reason: '', usage: null, status: 'error',
        abortedForReasoning: false, abortedForBuilderFallback: false,
        errMsg: 'Database error: Execution Error: error returned from database: (code: 5) database is locked' };
    }
    return { content: '不该走到这里', reason: '', usage: null, status: 'completed',
      abortedForReasoning: false, abortedForBuilderFallback: false, errMsg: null };
  }
  if (FAULT_INJECT === 'db-busy-once') {
    dbBusyInjectCount++;
    if (dbBusyInjectCount === 1) {
      return { content: '', reason: '', usage: null, status: 'error',
        abortedForReasoning: false, abortedForBuilderFallback: false,
        errMsg: 'Database error: Execution Error: error returned from database: (code: 5) database is locked' };
    }
    // 第二次直接给固定成功结果：不依赖真实运行时，便于在沙箱里端到端验证重试链路
    return { content: '重试成功', reason: '', usage: null, status: 'completed',
      abortedForReasoning: false, abortedForBuilderFallback: false, errMsg: null };
  }
  return { content, reason, usage, status, abortedForReasoning, abortedForBuilderFallback, errMsg };
  };

  try {
    const firstAttemptT0 = Date.now();
    let out = await runOnce(prompt);
    // 4.5.2：重启后运行时要热身，第一批请求会以 create_chat_session 未就绪速败（实测重启后 90s 内 14 个请求坏 3 个）。
    // 只在「刚启动 + 未就绪形态」时重试一次；超时/模型真错/数据库错一律不重试，避免掩盖真故障。
    const bootUptimeMs = Date.now() - BOOTED_AT;
    if (shouldRetryWarmup({ uptimeMs: bootUptimeMs, status: out.status, errMsg: out.errMsg })) {
      log('[boot-warmup] 重启后运行时尚未就绪（' + String(out.errMsg || out.status).slice(0, 90) + '），2s 后重试一次');
      trae.stats.bootWarmupRetries = (trae.stats.bootWarmupRetries || 0) + 1;
      await new Promise((r) => setTimeout(r, 2000));
      resetEmitter();
      out = await runOnce(prompt, { noAbort: true });
    }
  // 4.5.21：上游"数据库忙"（SQLITE_BUSY，code 5）是**暂态** —— 2026-12-05 03:55 那次
  //   用户等 2 分 13 秒才拿到报错，而同一形态的错误在别的时刻是 40–640ms 速败。
  //   只在「一个字都没发给客户端」时自动重试一次：这种情况下重试是幂等的。
  //   （若已经吐过正文/思考帧，重试会让客户端收到重复内容，所以宁可不重试。）
  const firstAttemptMs = Date.now() - firstAttemptT0;
  const dbBusyFastEnough = firstAttemptMs <= DB_BUSY_RETRY_MAX_MS;
  // 「能否安全重试」交给纯函数判定（lib/stream-guard.cjs），便于单测与变异
  const dbBusyRetryable = canRetryDbBusy({
    retried: dbBusyRetried, fastEnough: dbBusyFastEnough, clientGone, anyDeltaSent,
  });
  if (dbBusyRetryable && isRetryableDbBusy(out.errMsg)) {
    dbBusyRetried = true;
    log('[upstream-db] 上游数据库忙（database is locked），800ms 后重试一次（尚未发出任何正文/思考帧，重试是幂等的）');
    trae.stats.dbBusyRetries = (trae.stats.dbBusyRetries || 0) + 1;
    await new Promise((r) => setTimeout(r, 800));
    resetEmitter();
    out = await runOnce(prompt, { noAbort: true });
  } else if (!dbBusyRetried && isRetryableDbBusy(out.errMsg) && !dbBusyFastEnough) {
    log('[upstream-db] 上游库忙但首轮耗时 ' + firstAttemptMs + 'ms 已超过重试上限 ' + DB_BUSY_RETRY_MAX_MS + 'ms，不再重试（重试只会让你多等一轮）');
    trae.stats.dbBusySlowSkips = (trae.stats.dbBusySlowSkips || 0) + 1;
  }

  // builder 卡死兜底：本轮一个字都没出就被看门狗中止 → 用 chat 再跑一次（只兜一次）
  if (out.abortedForBuilderFallback && !clientGone && !builderFellBack) {
    log('[builder-fallback] 改用 chat 重试（模型 ' + model + '）');
    effectiveAgentType = 'chat';
    req.__agentType = effectiveAgentType;
    builderFellBack = true;
    resetEmitter();   // 4.5.1：重试前清空上一次尝试残留的缓冲
    out = await runOnce(prompt, { noAbort: true, noBuilderFallback: true });
  }
    if (clientGone) {
      trae.stats.clientGone = (trae.stats.clientGone || 0) + 1;
      log('[client-gone] 首轮期间客户端已断开，放弃本次请求（上游已中止）');
      recordRequest({ firstByteMs: firstByteMs || null, agentType: effectiveAgentType, kind: stream ? 'stream' : 'json', model, status: 'client_gone', ms: Date.now() - t0, tools: tools.length, blockMode: blockReport.mode || null, blockChars: blockReport.chars || null, promptTokens: out.usage?.prompt_tokens ?? null, completionTokens: out.usage?.completion_tokens ?? null, reasoningTokens: out.usage?.reasoning_tokens ?? null, cachedTokens: out.usage?.cache_read_input_tokens ?? null, finishReason: 'client_gone', callNames: [] });
      return;
    }

    // 思考预算超限被掐断 → 用强纠偏提示重试一次（禁止长篇思考，直接产出）
    if (out.abortedForReasoning && !clientGone) {
      trae.stats.reasoningAborts = (trae.stats.reasoningAborts || 0) + 1;
      resetEmitter();
      const forced = prompt + '\n\n【系统指令（高优先级）】上一次尝试把输出预算全部耗在内部思考上，用户什么都没收到。' +
        '这一次必须立刻产出结果：要么一行 CALL <工具名> <参数JSON>，要么一段可见正文。' +
        '严禁长篇推理，禁止复述本提示，思考不超过 200 字。';
      const retryOut = await runOnce(forced, { noAbort: true });
      if ((retryOut.content || '').trim()) { out = retryOut; }
      else if (out.content && !(retryOut.content || '').trim()) { /* 保留首次结果 */ }
      else { out = retryOut; }
    }

    // 4.1.0：上游在生成过程中断开（运行时崩溃 / 套接字断开）
    //   · 还没发给客户端任何正文/工具调用 → 换新会话重试一次（幂等安全）
    //   · 已经发过 → 不能重试（会重复内容），立刻发 error 帧 + [DONE] 收尾，别让客户端挂着
    if (isUpstreamInterrupted(out.status) || (!isTimeoutStatus(out.status) && out.errMsg && isTransportError(out.errMsg))) {
      const partial = (out.content || "").trim().length;
      if (!sentPayload && !clientGone && !interruptRetried) {
        interruptRetried = true;
        log('[upstream-interrupted] 上游中途断开（已收内容 ' + partial + ' 字符，尚未发给客户端），换新会话重试一次');
        trae.stats.upstreamInterruptRetries = (trae.stats.upstreamInterruptRetries || 0) + 1;
        resetEmitter();   // 4.5.1：重试前清空上一次尝试残留的缓冲
        out = await runOnce(prompt, { noAbort: true });
        if (isUpstreamInterrupted(out.status) || (out.errMsg && isTransportError(out.errMsg))) {
          // 仍失败 → 走下面的统一收尾
        }
      }
      if (isUpstreamInterrupted(out.status) || (!isTimeoutStatus(out.status) && out.errMsg && isTransportError(out.errMsg))) {
        const msg = upstreamInterruptedMessage();
        const partial2 = (out.content || '').trim().length;   // 重试后要重算，别用旧值
        log('[upstream-interrupted] 上游中途断开，已收内容 ' + partial2 + ' 字符（sentPayload=' + sentPayload + '）：按中断收尾');
        trae.stats.fail++;
        recordRequest({
          firstByteMs: firstByteMs || null,
          agentType: effectiveAgentType,
          kind: stream ? 'stream' : 'json', model, status: 'upstream_interrupted',
          ms: Date.now() - t0, tools: tools.length, blockMode: blockReport.mode || null,
          blockChars: blockReport.chars || null, promptTokens: out.usage?.prompt_tokens ?? null,
          completionTokens: out.usage?.completion_tokens ?? null, reasoningTokens: out.usage?.reasoning_tokens ?? null,
          cachedTokens: out.usage?.cache_read_input_tokens ?? null,
          finishReason: 'upstream_interrupted', callNames: [], statusDetail: (out.errMsg || '').slice(0, 160),
        });
        if (stream) {
          stopHeartbeat();
          sendSse(res, { error: { message: msg, type: 'upstream_interrupted' } });
          sendSse(res, '[DONE]');
          res.end();
        } else {
          json(res, 502, { error: { message: msg, type: 'upstream_interrupted', code: 'upstream_interrupted' } });
        }
        return;
      }
    }

    // 解析工具调用；tool_choice=required 且解析失败时纠偏重试一次
    let parsed = { calls: [], content: (out.content || '').trim(), strict: false };
    if (useTools) {
      parsed = parseCalls(out.content, { position: callPositionMode });
      const needCall = toolChoice === 'required' || toolChoice === 'any' || (typeof toolChoice === 'object' && toolChoice?.function?.name);
      if (!parsed.calls.length && needCall && !clientGone) {
        const corrective = prompt + '\n\n【纠偏】上一次回答没有按格式输出 CALL。请只输出一行：CALL <工具名> <参数JSON>，不要输出其他内容。';
        resetEmitter();
        out = await runOnce(corrective);
        parsed = parseCalls(out.content, { position: callPositionMode });
        trae.stats.toolRetries = (trae.stats.toolRetries || 0) + 1;
      }
      // ---- 位置守卫：CALL 写在句子中间（不在行首）→ 回灌一次让它重写成第一行 ----
      let positionViolation = [];
      if (parsed.violations && parsed.violations.length) {
        positionViolation = parsed.violations.map((v) => v.name).filter(Boolean);
        trae.stats.callPositionViolations = (trae.stats.callPositionViolations || 0) + 1;
        log("[toolcall] CALL 不在行首（" + (positionViolation.join(",") || "?") + "），位置模式=" + callPositionMode);
        if (callPositionMode === "line-start" && callPositionRetryMax > 0 && !clientGone && !earlyCalls.length && !parsed.calls.length) {
          resetEmitter();
          const cpOut = await runOnce(prompt + "\n" + callPositionHint(positionViolation));
          trae.stats.callPositionRetries = (trae.stats.callPositionRetries || 0) + 1;
          const cpParsed = parseCalls(cpOut.content, { position: callPositionMode });
          if (cpParsed.calls.length) {
            out = cpOut;
            parsed = cpParsed;
            trae.stats.callPositionFixed = (trae.stats.callPositionFixed || 0) + 1;
            log("[toolcall] 位置纠偏后改正: " + parsed.calls.map((c) => c.name).join(","));
          } else {
            out = cpOut;
            parsed = cpParsed;
            log("[toolcall] 位置纠偏后仍没有行首 CALL，按正文返回");
          }
        }
      }

      // ---- 工具名守卫：挑出非法名字，按 undeclared_tool_mode 处置（默认回灌给上游让它自己改） ----
      let undeclared = [];
      if (parsed.calls.length) {
        const part0 = partitionCalls(parsed.calls, declaredToolNames, toolAliases);
        parsed.calls = part0.ok;
        undeclared = part0.illegal.map((x) => x.name).filter(Boolean);
        if (undeclared.length) {
          trae.stats.undeclaredCalls = (trae.stats.undeclaredCalls || 0) + 1;
          log("[toolcall] 未声明工具名: " + undeclared.join(",") + "（声明: " + declaredToolNames.join(",") + "，模式 " + undeclaredMode + "）");
          if (undeclaredMode === "feedback" && undeclaredRetriesMax > 0 && !earlyCalls.length && !clientGone) {
            // 回灌：告诉上游「这个名字不在已声明列表里」（工具说明本来就在 prompt 里，不再复述清单）
            resetEmitter();
            const fbOut = await runOnce(prompt + "\n" + feedbackHint(undeclared));
            trae.stats.undeclaredRetries = (trae.stats.undeclaredRetries || 0) + 1;
            const fbParsed = parseCalls(fbOut.content, { position: callPositionMode });
            const part1 = partitionCalls(fbParsed.calls, declaredToolNames, toolAliases);
            if (part1.ok.length) {
              out = fbOut;
              parsed = { calls: part1.ok, content: fbParsed.content, strict: fbParsed.strict };
              undeclared = part1.illegal.map((x) => x.name).filter(Boolean);
              trae.stats.undeclaredFixed = (trae.stats.undeclaredFixed || 0) + 1;
              log("[toolcall] 回灌后改正: " + parsed.calls.map((c) => c.name).join(","));
            } else {
              out = fbOut;
              const allBad = undeclared.concat(part1.illegal.map((x) => x.name)).filter(Boolean);
              parsed = { calls: [], content: stripIllegalCalls(fbOut.content || "", allBad), strict: false };
              undeclared = allBad;
              log("[toolcall] 回灌后仍无合法调用，已剔除非法 CALL 按正文返回");
            }
          }
          if (!parsed.calls.length && undeclaredMode !== "passthrough") {
            parsed.content = stripIllegalCalls(parsed.content || out.content || "", undeclared);
          }
        }
      }
      parsed.undeclared = undeclared;
      if (parsed.calls.length) trae.stats.toolCalls = (trae.stats.toolCalls || 0) + 1;
      else if (needCall) trae.stats.toolMisses = (trae.stats.toolMisses || 0) + 1;
    }

    // 超时守卫：空闲看门狗（默认 10 分钟无任何上游事件）或绝对上限触发时，
    // 已收到的那点内容是残缺的，必须报错而不是当成正常回答。
    if (isTimeoutStatus(out.status)) {
      const msg = timeoutMessage(out.status);
      log('[timeout] ' + msg + '，已收内容 ' + (out.content || '').length + ' 字符');
      trae.stats.fail++;
      recordRequest({
        firstByteMs: firstByteMs || null,
        agentType: effectiveAgentType,
        kind: stream ? 'stream' : 'json', model, status: out.status,
        ms: Date.now() - t0, tools: tools.length, blockMode: blockReport.mode || null,
        blockChars: blockReport.chars || null, promptTokens: out.usage?.prompt_tokens ?? null,
        completionTokens: out.usage?.completion_tokens ?? null, reasoningTokens: out.usage?.reasoning_tokens ?? null,
        cachedTokens: out.usage?.cache_read_input_tokens ?? null, 
        finishReason: out.status, callNames: [],
      });
      if (stream) { stopHeartbeat(); sendSse(res, { error: { message: msg, type: 'upstream_timeout' } }); sendSse(res, '[DONE]'); res.end(); }
      else json(res, 504, { error: { message: msg, type: 'upstream_timeout', code: 'upstream_timeout' } });
      return;
    }

    // 空结果守卫：必须显式报错，否则客户端会把"什么都没有"当成正常空回答。
    // 但**不能一律归因于输入超限** —— 实测上游在「连接/会话出错」「模型无权限」「瞬时故障」时
    // 同样是空内容 + usage 全 0。这里按证据分级给出原因与排查顺序。
    const emptyAll = !(out.content || "").trim() && !(out.reason || "").trim() && !(out.usage?.prompt_tokens > 0);
    // 4.5.24：上游明确报错、且这一轮没有任何正文/工具调用时，即使已经吐过思考也必须报错。
    // 否则会走到 onlyThinking 分支返回「200 + 只有思考 + finish=stop」，客户端表现为静默空手停。
    // 实测来源：库忙（database is locked）在吐过思考后失败的那条路径。
    // 判据刻意收紧：必须有 errMsg，且 status 不是完成态；正常「模型只思考完就停」不带 errMsg，不受影响。
    // 上游明确失败 + 无正文无调用 ⇒ 必须报错（判据在 lib/stream-guard.cjs）
    const failedNoContent = !emptyAll && isFailedNoContent({
      content: out.content, calls: (parsed.calls || []).length, errMsg: out.errMsg, status: out.status,
    });
    if (emptyAll || failedNoContent) {
      const diag = diagnoseEmpty({ status: out.status, errMsg: out.errMsg, transportError: (aha.transportErrorSince ? aha.transportErrorSince(t0) : null) });
      log('[empty] ' + diag.message + ' 上游状态=' + (out.status || 'null'));
      trae.stats.fail++;
      recordRequest({
        firstByteMs: firstByteMs || null,
        agentType: effectiveAgentType,
        kind: stream ? 'stream' : 'json', model, status: diag.status,
        ms: Date.now() - t0, tools: tools.length, blockMode: blockReport.mode || null,
        blockChars: blockReport.chars || null, promptTokens: null, completionTokens: null,
        reasoningTokens: null, cachedTokens: null, 
        finishReason: diag.status, callNames: [], statusDetail: diag.detail,
      });
      if (stream) { stopHeartbeat(); sendSse(res, { error: { message: diag.message, type: diag.status } }); sendSse(res, '[DONE]'); res.end(); }
      else json(res, 502, { error: { message: diag.message, type: diag.status, code: diag.status } });
      return;
    }

    // DSH 的上下文压缩请求：prompt 里带 compaction engine 指令（compaction-basic 的 COMPACTION_INSTRUCTION）。
  // 这类请求带 tools，模型可能把摘要写成 CALL，或被截断守卫误判 → 单独放行，按文本返回。
  const isCompactionReq = isCompactionPrompt(prompt);
  if (isCompactionReq) log('[compaction] 识别为摘要请求（跳过截断守卫，按文本返回）');
  // 截断守卫：模型输出在 CALL 的参数 JSON 里被切断（常见于长文件生成撞上超时上限），
    // 这时既解析不出工具调用、正文又是一段半截 JSON，绝不能当普通文本回给客户端。
    if (isTruncatedCall({ useTools, hasCalls: parsed.calls.length, isCompactionReq,
      unterminatedCall: hasUnterminatedCall(out.content || ''), unterminatedFence: hasUnterminatedFenceCall(out.content || '') })) {
      const msg = '上游回答在 CALL 参数内被截断（生成过长触发超时或上游中断），请重试或减少单次输出量';
      log('[truncated] ' + msg + ' (content ' + (out.content || '').length + ' 字符)');
      trae.stats.fail++;
      recordRequest({
      firstByteMs: firstByteMs || null,
      agentType: effectiveAgentType, builderFallback: builderFellBack || undefined,
        agentType: effectiveAgentType,
        kind: stream ? 'stream' : 'json', model, status: 'truncated_call',
        ms: Date.now() - t0, tools: tools.length, blockMode: blockReport.mode || null,
        blockChars: blockReport.chars || null, promptTokens: out.usage?.prompt_tokens ?? null,
        completionTokens: out.usage?.completion_tokens ?? null, reasoningTokens: out.usage?.reasoning_tokens ?? null,
        cachedTokens: out.usage?.cache_read_input_tokens ?? null,
        finishReason: 'truncated_call', callNames: [],
      });
      if (stream) {
        stopHeartbeat();
        sendSse(res, { error: { message: msg, type: 'upstream_truncated' } });
        sendSse(res, '[DONE]');
        res.end();
      } else {
        json(res, 502, { error: { message: msg, type: 'upstream_truncated', code: 'truncated_output' } });
      }
      return;
    }

    // 只出思考、无正文无调用：**不再返回 502**。
    // 返回 5xx 会触发客户端"原样重试同一条请求"，模型很可能再做一次同样的长思考再失败（实测 5 连败）；
    // 而返回 200 + 空内容会让客户端走"续跑"路径，附上"上一轮只输出了内部推理，请给出可见回复或工具调用"这类
    // 针对性提示，实测能把它救回来。这里只做记录，便于统计发生率。
    let onlyThinking = !parsed.calls.length && !(parsed.content || '').trim() && !(out.content || '').trim();
    // 4.5.28：只思考不输出 → 网关自动纠偏重试一次。
    //   DSH 收到「200 + 空正文 + finish=stop」只会当任务已完成（用户看到"突然停了"）。
    //   实测上游偶发"想完不写"（思考 3 万字、末尾 "Let me finalize."，正文 0、无 CALL，finish=stop）。
    //   这里带强纠偏提示重试一次；重试的思考帧不再发给客户端（silentThinking），只把它的正文/CALL 发出去。
    if (onlyThinking && !onlyThinkingRetried && !clientGone && trae.cfg.empty_content_retry !== false) {
      const usage0 = out.usage || { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 };
      const cap0 = Number((trae.cfg.max_tokens_override || {})[model] ?? ((trae.modelsCache && trae.modelsCache.list) || []).find((m) => m && m.name === model)?.max_tokens ?? trae.cfg.model_max_tokens ?? 16000);
      if (!computeCapHit(usage0, cap0)) {
        onlyThinkingRetried = true;
        trae.stats.emptyRetries = (trae.stats.emptyRetries || 0) + 1;
        log('[empty-retry] 只出思考无正文/无调用（reasoning ' + (out.reason || '').length + ' 字符），自动纠偏重试一次（不重发思考帧）');
        resetEmitter();
        const emptyRetryPrompt = prompt + '\n\n【系统指令（最高优先级）】你上一轮把内容全写在了内部思考里，实际没有向用户输出任何正文，也没有输出工具调用——用户什么都没收到。本轮必须立刻给出可见结果：要么直接写一段面向用户的正文，要么输出工具调用。禁止只输出思考，禁止把答案留在思考里。';
        const retryOut = await runOnce(emptyRetryPrompt, { noAbort: true, silentThinking: true });
        let retryParsed = { calls: [], content: (retryOut.content || '').trim(), strict: false };
        if (useTools) {
          retryParsed = parseCalls(retryOut.content, { position: callPositionMode });
          if (retryParsed.calls.length) {
            const partR = partitionCalls(retryParsed.calls, declaredToolNames, toolAliases);
            retryParsed.calls = partR.ok;
            retryParsed.undeclared = partR.illegal.map((x) => x.name).filter(Boolean);
          } else { retryParsed.undeclared = []; }
        }
        const retryOk = !!((retryOut.content || '').trim() || (retryParsed.calls || []).length);
        if (retryOk) {
          out = retryOut;
          parsed = retryParsed;
          log('[empty-retry] 重试有产出：正文 ' + (retryOut.content || '').length + ' 字符 / CALL ' + (retryParsed.calls || []).length + ' 个');
        } else {
          log('[empty-retry] 重试仍只有思考（reasoning ' + (retryOut.reason || '').length + ' 字符），按原样返回空内容');
        }
        onlyThinking = !parsed.calls.length && !(parsed.content || '').trim() && !(out.content || '').trim();
      } else {
        log('[empty-content] 只出思考且输出预算已打满（completion=' + (usage0.completion_tokens || 0) + ' cap=' + cap0 + '），不重试');
      }
    }
    if (onlyThinking) {
      log('[empty-content] 只出思考无正文/无调用（reasoning ' + (out.reason || '').length + ' 字符），返回空内容交给客户端续跑');
      trae.stats.emptyContent = (trae.stats.emptyContent || 0) + 1;
    }

    const hasCalls = parsed.calls.length > 0;
    const toolCalls = hasCalls ? toOpenAIToolCalls(parsed, id) : null;
    const contentText = stripToolResult(hasCalls ? (parsed.content || '') : (out.content || ''));
    const usage = out.usage || { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 };
  // 输出上限判定：上游 model_list 里每个模型声明 max_tokens（实测多为 16000，Pro 能到 43k），
  // 打满这个数就是被截断，必须把 finish_reason 标成 length，否则客户端会当成正常结束。
  const modelCap = Number((trae.cfg.max_tokens_override || {})[model] ?? ((trae.modelsCache && trae.modelsCache.list) || []).find((m) => m && m.name === model)?.max_tokens ?? trae.cfg.model_max_tokens ?? 16000);
  // 只有「恰好打到声明值」才算截断：DeepSeek-V4-Pro 实测能到 43,049，用 >= 会把它误标成 length。
  const capHit = computeCapHit(usage, modelCap);
  if (capHit) log('[cap] ' + model + ' completion=' + usage.completion_tokens + ' 达到声明上限 ' + modelCap + '，标记 length');
  // 成功路径的 status 由 lib/status-map.cjs 统一判定（纯函数，便于单测）
  const streamStatus = (o = {}) => successStatus({
    hasCalls, undeclared: parsed.undeclared, violations: parsed.violations,
    onlyThinking, capHit, stream: o.stream !== false,
  });

    if (usage) { trae.stats.promptTokens += usage.prompt_tokens || 0; trae.stats.completionTokens += usage.completion_tokens || 0; trae.stats.cachedTokens += usage.cache_read_input_tokens || 0; }

    if (stream) {
      ensureHead();
      if (emit && emit.flush) emit.flush();
      // 思考与正文已在生成过程中流式发出；这里只补未流出去的部分（工具调用模式 / 缓冲未定）
      if (!streaming && !toolMode && out.reason && !headSent) {
        sendSse(res, { id, object: 'chat.completion.chunk', created, model, choices: [{ index: 0, delta: { reasoning_content: out.reason }, finish_reason: null }] });
      }
      if (hasCalls) {
        // 顺序按 OpenAI 惯例：先正文，再 tool_calls；并且 arguments 分片发出（每片 800 字符）——
        // 一次性塞整段 arguments 是之前 DSH 侧收不到调用的可疑原因（20:32:31 的抓包证实我们发过、DSH 没记）。
        if (contentText && !streaming) {
          sendSse(res, { id, object: 'chat.completion.chunk', created, model, choices: [{ index: 0, delta: { content: contentText }, finish_reason: null }] });
        }
        // 工具调用一律「一帧发完」（含 id/name/完整 arguments）。
        // 教训：曾按 800 字符分片发送，结果客户端丢一个分片就拼出半截 JSON，
        // 报 "Unexpected token ..." 并可能把会话写坏；整帧丢失只会表现为"没有工具调用"，可安全重试。
        for (let i = 0; i < toolCalls.length; i++) {
          const c = toolCalls[i];
          // 早公告过的同名调用：沿用它的 id（客户端按 id 归并，避免出现「幽灵调用」）
          const reuse = (earlyCalls[i] && String(c.function.name) === earlyCalls[i].name)
            ? earlyCalls[i]
            : (earlyCalls.find((e) => !e.used && String(c.function.name) === e.name) || null);
          if (reuse) { c.id = reuse.id; reuse.used = true; }
          let argsStr = String(c.function.arguments ?? '');
          try { JSON.parse(argsStr); } catch (e) {
            log('[toolcall] arguments 不是合法 JSON（' + String(e.message).slice(0, 60) + '），改用重序列化结果');
            argsStr = JSON.stringify(c.parsed ?? {});
          }
  sentPayload = true;   // 最终工具调用帧
          sendSse(res, { id, object: 'chat.completion.chunk', created, model, choices: [{ index: 0, delta: { tool_calls: [{ index: i, id: c.id, type: 'function', function: (reuse ? { arguments: argsStr } : { name: c.function.name, arguments: argsStr }) }] }, finish_reason: null }] });
        }
        await new Promise((r) => setTimeout(r, 10));   // 给客户端一点消化时间，再发 finish
        sendSse(res, { id, object: 'chat.completion.chunk', created, model, choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }], usage: toClientUsage(usage) });
      } else {
        if (contentText && !streaming) {
          sendSse(res, { id, object: 'chat.completion.chunk', created, model, choices: [{ index: 0, delta: { content: contentText }, finish_reason: null }] });
        }
        sendSse(res, { id, object: 'chat.completion.chunk', created, model, choices: [{ index: 0, delta: {}, finish_reason: (capHit ? 'length' : 'stop') }], usage: toClientUsage(usage) });
      }
      stopHeartbeat();
      // include_usage：最后一帧带 usage（OpenAI 语义：choices 为空数组，usage 在这里）
      if (includeUsage) sendSse(res, { id, object: 'chat.completion.chunk', created, model, choices: [], usage: toClientUsage(usage) });
      sendSse(res, '[DONE]');
      res.end();
      trae.stats.ok++;
      recordRequest({
      firstByteMs: firstByteMs || null,
      agentType: effectiveAgentType, builderFallback: builderFellBack || undefined,
        kind: 'stream', model, status: streamStatus(),
        ms: Date.now() - t0, tools: tools.length, blockMode: blockReport.mode || null,
        blockChars: blockReport.chars || null, promptTokens: usage?.prompt_tokens ?? null,
        completionTokens: usage?.completion_tokens ?? null, reasoningTokens: usage?.reasoning_tokens ?? null, reasoningChars: (out.reason || '').length, cachedTokens: usage?.cache_read_input_tokens ?? null,
        finishReason: hasCalls ? 'tool_calls' : (capHit ? 'length' : 'stop'), callNames: hasCalls ? parsed.calls.map(c => c.name) : [],
    undeclared: (parsed.undeclared && parsed.undeclared.length) ? parsed.undeclared : undefined,
    callPositionViolation: (parsed.violations && parsed.violations.length) ? parsed.violations.map((x) => x.name).filter(Boolean) : undefined,
      
        
      });
      log(`[chat] ${model} ${hasCalls ? 'tool_calls' : 'stream'} ok ${Date.now() - t0}ms${hasCalls ? ' -> ' + parsed.calls[0].name : ''}`);
      return;
    }

    const msg = { role: 'assistant', content: hasCalls ? (contentText || null) : contentText };
    if (out.reason) msg.reasoning_content = out.reason;
    if (hasCalls) msg.tool_calls = toolCalls;
    json(res, 200, {
      id, object: 'chat.completion', created, model,
      choices: [{ index: 0, message: msg, finish_reason: hasCalls ? 'tool_calls' : (capHit ? 'length' : 'stop') }],
      usage: toClientUsage(usage),
    });
    trae.stats.ok++;
    recordRequest({
      firstByteMs: firstByteMs || null,
      agentType: effectiveAgentType,
      kind: 'json', model, status: streamStatus({ stream: false }),
      ms: Date.now() - t0, tools: tools.length, blockMode: blockReport.mode || null,
      blockChars: blockReport.chars || null, promptTokens: usage?.prompt_tokens ?? null,
      completionTokens: usage?.completion_tokens ?? null, reasoningTokens: usage?.reasoning_tokens ?? null, reasoningChars: (out.reason || '').length, cachedTokens: usage?.cache_read_input_tokens ?? null,
      finishReason: hasCalls ? 'tool_calls' : (capHit ? 'length' : 'stop'), callNames: hasCalls ? parsed.calls.map(c => c.name) : [],
      undeclared: (parsed.undeclared && parsed.undeclared.length) ? parsed.undeclared : undefined,
      callPositionViolation: (parsed.violations && parsed.violations.length) ? parsed.violations.map((v) => v.name).filter(Boolean) : undefined,
      
    });
    log(`[chat] ${model} ${hasCalls ? 'tool_calls -> ' + parsed.calls[0].name : 'ok'} ${Date.now() - t0}ms chars=${(out.content || '').length} usage=${out.usage ? 'yes' : 'no'}`);
  } catch (e) {
    if (/RPC 超时|超时/.test(String(e.message))) healer.noteFailure('chat', 2);   // 用户已受影响：单次即触发自愈
    trae.stats.fail++;
    trae.stats.lastError = e.message;
    recordRequest({
      firstByteMs: firstByteMs || null,
      agentType: effectiveAgentType,
      kind: stream ? 'stream' : 'json', model, status: 'error', ms: Date.now() - t0,
      tools: tools.length, blockMode: blockReport.mode || null, blockChars: blockReport.chars || null,
      callNames: [], error: e.message,
    });
    log('[chat] 失败: ' + e.message);
    // 4.5.21：给客户端的话里带上"该怎么办"（只对能归因的类型；认不出就原样给，不瞎猜）
    const cls = classifyUpstreamError(e.message);
    const clientMsg = cls.advice ? (String(e.message) + '\n\n' + cls.advice) : e.message;
    if (stream) { sendSse(res, { error: { message: clientMsg, type: 'upstream_error', code: cls.kind } }); sendSse(res, '[DONE]'); res.end(); }
    else json(res, 502, { error: { message: clientMsg, type: 'upstream_error', code: cls.kind === 'unknown' ? 'upstream_error' : cls.kind } });
  }
}

// ---------------- 面板 API ----------------

// 面板「工具自测」：在服务端用真实链路跑一次 /v1（回环调用，复用完整解析/回灌逻辑），
// 只回传结果摘要，避免前端自己拼提示词、也不会把内部 key 暴露给浏览器。
async function apiToolTest(req, res) {
  let body;
  try { body = await readBody(req); } catch { return json(res, 400, { error: { message: 'invalid json', type: 'invalid_request_error', code: 'invalid_json' } }); }
  const prompt = String(body.prompt || '').trim();
  if (!prompt) return json(res, 400, { error: { message: '提示词不能为空', type: 'invalid_request_error', code: 'invalid_prompt' } });
  const tools = Array.isArray(body.tools) ? body.tools : [];
  const model = String(body.model || trae.cfg.default_model || 'DeepSeek-V4-Pro');
  const fmt = ['fence', 'raw'].includes(String(body.call_format || '')) ? String(body.call_format) : '';
  const maxTokens = Math.max(16, Math.min(Number(body.max_tokens) || 700, 8000));
  const { key } = authCfg();
  const t0 = Date.now();
  const headers = { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key };
  if (fmt) headers['X-Call-Format'] = fmt;   // 本机回环，诊断头生效
  let r, j;
  try {
    r = await fetch('http://127.0.0.1:' + PORT + '/v1/chat/completions', {
      method: 'POST', headers, signal: AbortSignal.timeout(180000),
      body: JSON.stringify({ model, max_tokens: maxTokens, stream: false, tools, messages: [{ role: 'user', content: prompt }] }),
    });
    j = await r.json();
  } catch (e) {
    return json(res, 200, { ok: false, ms: Date.now() - t0, model, error: '请求失败: ' + ((e && e.message) || e) });
  }
  const msg = (j.choices && j.choices[0] && j.choices[0].message) || {};
  const calls = (msg.tool_calls || []).map((c) => {
    const args = String((c.function && c.function.arguments) || '');
    let argsValid = true;
    try { JSON.parse(args || '{}'); } catch { argsValid = false; }
    return { name: (c.function && c.function.name) || '', arguments: args.slice(0, 4000), argsValid };
  });
  const content = String(msg.content || '');
  const leak = /(^|\n)\s*CALL\s+[A-Za-z_]/.test(content) || /```call/.test(content);
  return json(res, 200, {
    ok: r.ok, ms: Date.now() - t0, model,
    callFormat: fmt || String(trae.cfg.call_format || 'fence'),
    finish: (j.choices && j.choices[0] && j.choices[0].finish_reason) || null,
    calls, content: content.slice(0, 4000), leak,
    usage: j.usage || null,
    error: j.error || null,
  });
}
async function apiStatus(req, res) {
  let models = [], modelsError = null;
  try { models = await trae.listModels(false); } catch (e) { modelsError = e.message; }
  json(res, 200, {
    version: VERSION,
    port: PORT,
    bootedAt: BOOTED_AT,
    uptimeMs: Date.now() - BOOTED_AT,
    socket: aha.addr || null,
    connected: aha.connected,
    creds: creds.status(),
    answer_mode: answerMode(),
    guardian: guardianStatus,   // 4.2.0：看护器自检结果（mode=task/watchlog/none/unknown）
    runtime_gc: runtimeGc,   // 4.3.0：运行时残留回收（清理了多少死 socket、回收了多少孤儿进程）
    aha_answered: answerStats().answered,
    aha_unanswered: answerStats().unanswered,
    aha_off: answerStats().off,
    heal: healer.status(),
    // 面板直接展示容量口径（与 /v1/models 同源），避免面板显示上游那个不可信的 116000
    models: models.map(m => ({ name: m.name, display_name: m.display_name, model_type: m.model_type || '', multimodal: !!m.multimodal, is_beta: !!m.is_beta, is_default: !!m.is_default, ...modelCapacity(m) })),
    modelsError,
    inflight: inflightChats,                     // 4.5.2：在飞请求数
    oldestInflightMs: oldestInflightMs(),        // 4.5.2：最久的那个已经跑了多久（回答"是不是卡住了"）
    inflightByModel: inflightModelSnapshot(),    // 4.5.2：按模型分
    model_health: summarizeModelHealth({ rows: JOURNAL, now: Date.now() }),   // 4.5.2：近 1h 每模型成功率/延迟分位
    stats: { ...trae.stats, cacheHitRate: trae.stats.promptTokens > 0 ? Number((trae.stats.cachedTokens / trae.stats.promptTokens).toFixed(4)) : 0 },
    config: {
      workspace_folder: trae.cfg.workspace_folder,
      local_project_id: trae.cfg.local_project_id,
      version_code: trae.cfg.version_code,
      native_ban: trae.cfg.native_ban !== false,
      tool_schema_depth: Number.isFinite(Number(trae.cfg.tool_schema_depth)) ? Number(trae.cfg.tool_schema_depth) : 3,
      tool_block_budget: Number.isFinite(Number(trae.cfg.tool_block_budget)) ? Number(trae.cfg.tool_block_budget) : 24000,
    model_aliases: trae.cfg.model_aliases || {},
    model_strict: trae.cfg.model_strict !== false,
      agent_type: trae.cfg.default_agent_type || trae.cfg.agent_type || 'chat',
    effective_agent_type: trae.cfg.default_agent_type || trae.cfg.agent_type || 'chat',
      default_model: trae.cfg.default_model || '',
        undeclared_tool_mode: String(trae.cfg.undeclared_tool_mode || "feedback"),
    undeclared_tool_retries: Math.max(0, Number(trae.cfg.undeclared_tool_retries ?? 1) || 0),
    call_position: String(trae.cfg.call_position || 'line-start'),
    call_position_retry: Math.max(0, Number(trae.cfg.call_position_retry ?? 1) || 0),
    call_format: String(trae.cfg.call_format || 'raw'),
    builder_fallback_ms: Math.max(0, Number(trae.cfg.builder_fallback_ms) || 0),
    rate_limit_per_min: Math.max(0, Number(trae.cfg.rate_limit_per_min) || 0),
    max_concurrent: Math.max(0, Number(trae.cfg.max_concurrent) || 0),
    stream_keepalive_ms: Number(trae.cfg.stream_keepalive_ms ?? 20000),
    idle_timeout_ms: Number(trae.cfg.idle_timeout_ms ?? 600000),
    reasoning_abort_chars: Number(trae.cfg.reasoning_abort_chars ?? 0),
  runtime_heal: trae.cfg.runtime_heal !== false,
      runtime_heal_threshold: Number(trae.cfg.runtime_heal_threshold) || 2,
      runtime_heal_window_sec: Number(trae.cfg.runtime_heal_window_sec) || 300,
      runtime_probe_sec: Number(trae.cfg.runtime_probe_sec) || 15,
      runtime_probe_timeout_ms: Number(trae.cfg.runtime_probe_timeout_ms) || 10000,
      runtime_heal_cooldown_sec: Number(trae.cfg.runtime_heal_cooldown_sec) || 120,
      has_password: !!authCfg().pwd,
      aha_dir: process.env.TRAE2API_AHA_DIR || '',
      socket: aha.address || '',
    },
  });
}

function apiRequests(req, res, url) {
  // 2026-11-30：先在整份 journal 上筛，再分页（原来先截最后 N 条再过滤，会静默漏掉更早的命中）
  const query = {
    status: url.searchParams.get('status') || '',
    q: url.searchParams.get('q') || '',
    kind: url.searchParams.get('kind') || '',
    model: url.searchParams.get('model') || '',
    call: url.searchParams.get('call') || '',
    agent: url.searchParams.get('agent') || '',
    offset: Number(url.searchParams.get('offset') || 0) || 0,
    limit: Number(url.searchParams.get('limit') || 100) || 100,
  };
  const out = filterJournal(JOURNAL, query);
  json(res, 200, { rows: out.rows, total: out.total, matched: out.matched, offset: out.offset, limit: out.limit });
}

function apiErrors(req, res) {
  const byType = new Map();
  for (const r of JOURNAL) {
    if (!isFailure(r.status)) continue;
    const key = String(r.error || r.statusDetail || r.status || '').replace(/\d+/g, 'N').slice(0, 80) || 'unknown';
    const cur = byType.get(key) || { type: key, level: levelOf(r.status) || 'err', status: r.status, count: 0, lastTs: 0, lastModel: '', sample: '' };
    cur.count++;
    if (r.ts >= cur.lastTs) { cur.lastTs = r.ts; cur.lastModel = r.model || ''; cur.sample = String(r.error || '').slice(0, 200); }
    byType.set(key, cur);
  }
  const rows = [...byType.values()].sort((a, b) => b.count - a.count);
  // 工具桥的"漏调/重试"也算异常信号，单独统计
  const toolSignals = {
    misses: trae.stats.toolMisses || 0,
    retries: trae.stats.toolRetries || 0,
    calls: trae.stats.toolCalls || 0,
    totalRequests: trae.stats.requests || 0,
    failed: trae.stats.fail || 0,
  };
  json(res, 200, { rows, toolSignals });
}

function settingsView() {
  const { pwd, key } = authCfg();
  return {
    native_ban: trae.cfg.native_ban !== false,
    tool_schema_depth: Number(trae.cfg.tool_schema_depth ?? 3),
    tool_block_budget: Number(trae.cfg.tool_block_budget ?? 24000),
    default_model: trae.cfg.default_model || '',
    // 请求路径实际读的是 default_agent_type，这里显示真实生效值
    agent_type: trae.cfg.default_agent_type || trae.cfg.agent_type || 'chat',
    effective_agent_type: trae.cfg.default_agent_type || trae.cfg.agent_type || 'chat',
    has_password: !!pwd,
    same_key: pwd === key,
    image_passthrough: trae.cfg.image_passthrough !== false,
      builder_fallback_ms: Math.max(0, Number(trae.cfg.builder_fallback_ms) || 0),
    workspace_folder: trae.cfg.workspace_folder || '',
    version_code: trae.cfg.version_code || 0,
    // 4.0.80：工具调用形态与限流（面板可改，保存即热生效）
    ...viewOf(trae.cfg),
  };
}

function saveConfig(next) {
  const file = path.join(__dirname, 'data', 'config.json');
  try { fs.copyFileSync(file, file + '.bak'); } catch {}
  // 4.0.89：原子写（.tmp → rename），避免写一半被杀把 config 留成半截 JSON
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(next, null, 2) + '\n');
  fs.renameSync(tmp, file);
  trae.cfg = next;
}

async function apiSettings(req, res) {
  if (req.method === 'GET') return json(res, 200, settingsView());
  let body;
  try { body = await readBody(req); } catch { return json(res, 400, { error: { message: 'invalid json', type: 'invalid_request_error', code: 'invalid_json' } }); }
  const file = path.join(__dirname, 'data', 'config.json');
  let cfg;
  try { cfg = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { cfg = {}; }
  const applied = [];
  // 4.0.88：先拦未知键。以前传错键会静默返回 200 + applied 空，用户以为改了其实没改。
  const WRITABLE_SETTINGS = new Set([
    'call_format', 'call_position', 'call_position_retry', 'undeclared_tool_mode',
    'undeclared_tool_retries', 'tool_aliases', 'rate_limit_per_min', 'max_concurrent',
    'native_ban', 'tool_schema_depth', 'tool_block_budget', 'default_model', 'agent_type',
    'image_passthrough', 'workspace_folder', 'new_password', 'builder_fallback_ms',
  ]);
  const unknownKeys = Object.keys(body || {}).filter((k) => !WRITABLE_SETTINGS.has(k));
  if (unknownKeys.length) {
    return json(res, 400, {
      error: {
        code: 'unknown_settings',
        message: '不认识这些设置键：' + unknownKeys.join('、') + '（可写键：' + [...WRITABLE_SETTINGS].join('、') + '）',
        unknown: unknownKeys,
        writable: [...WRITABLE_SETTINGS],
      },
    });
  }
  // 4.0.80：工具形态 / 位置 / 未声明处置 / 别名 / 限流（校验在 lib/settings-schema.cjs，可单测）
  {
    const r = applySettings(cfg, body);
    applied.push(...r.applied);
    if (r.errors.length) return json(res, 400, { error: { message: r.errors.map((x) => x.message).join("；"), fields: r.errors, code: 'invalid_settings' } });
  }

  if (typeof body.native_ban === 'boolean') { cfg.native_ban = body.native_ban; applied.push('native_ban'); }
  if (body.tool_schema_depth !== undefined) {
    const v = Number(body.tool_schema_depth);
    if (!Number.isInteger(v) || v < 0 || v > 6) return json(res, 400, { error: { message: 'tool_schema_depth 必须是 0-6 的整数', type: 'invalid_request_error', code: 'invalid_settings' } });
    cfg.tool_schema_depth = v; applied.push('tool_schema_depth');
  }
  if (body.tool_block_budget !== undefined) {
    const v = Number(body.tool_block_budget);
    if (!Number.isFinite(v) || v < 500 || v > 200000) return json(res, 400, { error: { message: 'tool_block_budget 必须在 500-200000 之间', type: 'invalid_request_error', code: 'invalid_settings' } });
    cfg.tool_block_budget = Math.round(v); applied.push('tool_block_budget');
  }
  if (typeof body.default_model === 'string') { cfg.default_model = body.default_model; applied.push('default_model'); }
  if (typeof body.agent_type === 'string' && body.agent_type) {
    // 请求路径读的是 default_agent_type，两个字段一起改，避免面板改了却不生效
    cfg.agent_type = body.agent_type;
    cfg.default_agent_type = body.agent_type;
    applied.push('agent_type');
  }
  if (typeof body.image_passthrough === 'boolean') { cfg.image_passthrough = body.image_passthrough; applied.push('image_passthrough'); }
  if (body.builder_fallback_ms !== undefined) {
    const v = Number(body.builder_fallback_ms);
    if (!Number.isFinite(v) || v < 0 || v > 600000) return json(res, 400, { error: { message: 'builder_fallback_ms 必须是 0-600000 的整数（0 = 关闭）', type: 'invalid_request_error', code: 'invalid_settings' } });
    cfg.builder_fallback_ms = Math.round(v); applied.push('builder_fallback_ms');
  }
  // 只有一种后端：忽略外部传入的 agent_backend 字段（旧版遗留）
  if (typeof body.workspace_folder === 'string' && body.workspace_folder.trim()) {
    cfg.workspace_folder = body.workspace_folder.trim().replace(/\\/g, '/');
    applied.push('workspace_folder');
  }
  if (typeof body.new_password === 'string' && body.new_password) {
    if (body.new_password.length < 4) return json(res, 400, { error: { message: '口令至少 4 位', type: 'invalid_request_error', code: 'invalid_password' } });
    cfg.panel_password = body.new_password;
    cfg.api_key = body.new_password;
    applied.push('panel_password');
  }

  saveConfig(cfg);
  log('[settings] 已应用: ' + applied.join(', '));
  json(res, 200, { ok: true, applied, settings: settingsView() });
}

// ---------- Trae 网页登录（无 VS Code） ----------
let _loginMgr = null;
function detectRuntimeProfile() {
  if (BOOT_CFG.runtime_profile) return BOOT_CFG.runtime_profile;
  const ahaDir = process.env.TRAE2API_AHA_DIR || '';
  const m = /^(.*)[\\/]aha[\\/]aha$/i.exec(ahaDir);
  if (m) {
    const cand = path.join(m[1], 'profile', '.trae-runtime');
    if (fs.existsSync(cand)) return cand;
  }
  return path.join(require('os').homedir(), '.marscode');
}

let lastRestartAt = 0;   // 上次重启时刻（探测宽限期用）
let lastRuntimeSig = '';   // 4.4.0：通道签名（socket|ready mtime|ready pid），变化=运行时被重启过
async function restartRuntimeForLogin() { return restartRuntime('login'); }

// 4.0.91：运行时看护器探测（异步）。runtime_heal 的语义是「杀掉 aiserver，由看护器拉起」，
// 看护器缺失时自愈只会让网关断流（2026-12-01 生产事故：任务 trae-runtime-super 被禁用）。
// 注意：PowerShell 冷启动 + ScheduledTasks 模块导入在负载高时能到 5~15s，
// 所以这里用异步 + 20s 超时，且不阻塞启动；超时/报错与「确实不存在」分开报，避免误判。
function supervisorCheckAsync(cb) {
  const { execFile } = require('child_process');
  const shell = process.platform === 'win32' ? 'pwsh.exe' : 'pwsh';
  const cmd = 'try { (Get-ScheduledTask -TaskName trae-runtime-super -ErrorAction Stop).State } catch { \'MISSING\' }';
  execFile(shell, ['-NoProfile', '-NonInteractive', '-Command', cmd],
    { timeout: 20000, windowsHide: true, encoding: 'utf8' },
    (err, stdout) => {
      if (err) return cb({ ok: false, state: null, error: String(err.message || err).slice(0, 120) });
      const st = String(stdout || '').trim();
      if (!st || st === 'MISSING') return cb({ ok: false, state: null, missing: true });
      return cb({ ok: st === 'Running', state: st });
    });
}

// 重启运行时（杀 aiserver，看护器 ~15s 内拉起新的 aiserver + agent）。
// 用途：① 登录后让运行时重读 jwt；② AHA 链路挂死时的自愈；③ 手动 /api/heal。
// 重连 AHA：反复 close+connect 直到 connected 或超时。
// 注意：**不能要求 socket 名字变化** —— 实测（2026-11-23 04:14）只重启 aiserver 时
// agent 和它的 .sock 都不变，按「等新地址」会一直等到超时，之后 connected 永远 false。
async function reconnectAha(timeoutMs) {
  const t0 = Date.now();
  let lastErr = null;
  while (Date.now() - t0 < timeoutMs) {
    try {
      try { aha.close(); } catch (e) { /* 重连循环里关旧 socket 失败属预期，下一轮还会重试 */ }
      await aha.connect();
      if (aha.connected) return { ok: true, addr: aha.addr || null, ms: Date.now() - t0 };
    } catch (e) { lastErr = e.message; }
    await new Promise((r) => setTimeout(r, 1000));
  }
  return { ok: false, ms: Date.now() - t0, error: lastErr };
}

// 重启后的预热：先拉模型目录，再发一次极小 chat（agent 侧首次初始化很贵）
async function warmupRuntime(tag) {
  const t0 = Date.now();
  try {
    const list = await trae.listModels(true);
    const msModels = Date.now() - t0;
    const m = trae.cfg.default_model || list[0]?.name;
    if (!m) { log('[warm] ' + tag + ' 模型目录 ' + list.length + ' 个（' + msModels + 'ms），无可用模型，跳过聊天预热'); return; }
    const t1 = Date.now();
    await trae.chat({ model: m, prompt: '只回答：好', agentType: trae.cfg.default_agent_type || 'chat', agentId: trae.cfg.default_agent_type || 'chat',
      onThinking: () => {}, onContent: () => {}, onUsage: () => {} });
    log('[warm] ' + tag + ' 预热完成：模型目录 ' + list.length + ' 个 ' + msModels + 'ms，聊天 ' + (Date.now() - t1) + 'ms（模型 ' + m + '）');
  } catch (e) {
    log('[warm] ' + tag + ' 预热失败（不影响后续请求）: ' + e.message);
  }
}

async function restartRuntime(reason = 'manual') {
  lastRestartAt = Date.now();
  // 杀 aiserver，让看护器把它重新拉起（重新读 jwt.txt，并重建 aiserver→agent 的 AHA 链路）
  let prevAddr = null;
  try { prevAddr = aha.addr || null; } catch {}
  let killed = 0;
  try {
    const { execFileSync } = require('child_process');
    // portability-ok: Windows 专属的运行时进程清理（非 Windows 平台没有这些 node 进程可清）
    const out = execFileSync('powershell.exe', ['-NoProfile', '-Command',
      "Get-CimInstance Win32_Process -Filter \"Name='node.exe'\" | Where-Object { \$_.CommandLine -match 'aiServerMainV2' } | Select-Object -ExpandProperty ProcessId"
    ], { encoding: 'utf8', timeout: 20000 });
    const pids = String(out).split(/\s+/).filter(Boolean).map(Number).filter(Boolean);
    for (const pid of pids) { try { process.kill(pid); log('[runtime] 已停止 aiserver pid=' + pid + '（' + reason + '），等待看护重启'); killed++; } catch (e) { log('[runtime] 停止 pid=' + pid + ' 失败: ' + e.message); } }
    if (!pids.length) log('[runtime] 未找到运行中的 aiserver（可能已停，reason=' + reason + '）');
  } catch (e) {
    log('[runtime] 重启运行时失败: ' + e.message);
    return { killed: 0, error: e.message };
  }

  // 反复重连直到连通（不要求 socket 名字变化；agent 可能没重启、socket 还是原来那个）
  const waitMs = Math.max(10, Number(trae.cfg.runtime_restart_wait_sec) || 90) * 1000;
  const rec = await reconnectAha(waitMs);
  if (rec.ok) log('[runtime] 网关已重连 ' + (rec.addr || '?') + '（' + rec.ms + 'ms）');
  else log('[runtime] ⚠ ' + Math.round(waitMs / 1000) + 's 内未能重连（' + (rec.error || 'unknown') + '），看护器可能在拉起中');

  if (!rec.ok) return { killed, reconnected: false, error: rec.error || null };
  if (trae.cfg.runtime_warmup_after_restart !== false) await warmupRuntime('after-restart(' + reason + ')');
  return { killed, reconnected: true, addr: rec.addr || null, readyMs: rec.ms };
}

// 有请求在跑就先不杀 aiserver（避免把正在生成的回答掐断）
let inflightChats = 0;
// 4.5.2：除了「有几个在飞」，还要能回答「最久的那个跑了多久」「分别是什么模型」——
// 用户问"我这条怎么还没回"、运维判断"要不要重启"都靠这两个数，而它们原来根本没暴露。
const inflightSeen = new Map();   // token -> 开始时间
const inflightModels = new Map(); // model -> 在飞条数
function bumpInflightModel(model, delta) {
  const key = String(model || "-");
  const next = (inflightModels.get(key) || 0) + delta;
  if (next > 0) inflightModels.set(key, next); else inflightModels.delete(key);
}
function oldestInflightMs() {
  if (!inflightSeen.size) return 0;
  let min = Infinity;
  for (const at of inflightSeen.values()) if (at < min) min = at;
  return min === Infinity ? 0 : Date.now() - min;
}
function inflightModelSnapshot() {
  const out = {};
  for (const [k, v] of inflightModels) out[k] = v;
  return out;
}
const healer = createHealer({
  log,
  restart: (why) => restartRuntime(why),
  enabled: trae.cfg.runtime_heal !== false,
  threshold: Math.max(1, Number(trae.cfg.runtime_heal_threshold) || 2),
  windowMs: Math.max(30e3, (Number(trae.cfg.runtime_heal_window_sec) || 600) * 1000),
  cooldownMs: Math.max(30e3, (Number(trae.cfg.runtime_heal_cooldown_sec) || 120) * 1000),
  // 4.4.2：宽限期内一律不治愈。运行时被看护器重启的那几十秒里，chat/probe 必然失败，
  // 此时若 heal 动手，就是把看护器刚拉起来的实例又杀掉 ⇒ 服务反复断（2026-12-02 演练实测 2 次误杀）。
  canHeal: () => inflightChats === 0 && graceLeftMs({
    now: Date.now(),
    lastRestartAt,
    graceSec: Math.max(0, Number(trae.cfg.runtime_probe_grace_sec ?? 120)),
  }) === 0,
});

// ---------------- 4.2.0：运行时看护器自检 + 运行时长寿回收 ----------------
// 看护器（计划任务 trae-runtime-super / watch-runtime.cjs）任一方在，都算“有人看着运行时”；
// 两者都没有时，运行时一崩就没人拉起来（2026-12-01 事故：watch.log 静默停了 7 天没人发现）。
let guardianStatus = { ok: null, mode: 'init', detail: '尚未检查', checkedAt: 0, watchAgeMs: null };
let runtimeRecycledAt = 0;

// watch-runtime.cjs 把心跳写进 <运行时目录>/logs/watch.log；几个常见位置都探一下
function watchLogMtime() {
  const dirs = [
    path.join(__dirname, '..', 'trae2api', 'runtime', 'logs'),
    path.join(__dirname, 'runtime', 'logs'),
    'C:\\trae-ide\\logs',
  ];
  for (const d of dirs) {
    try { return fs.statSync(path.join(d, 'watch.log')).mtimeMs; } catch { /* 有意静默：该位置没有 watch.log 就试下一个 */ }
  }
  return null;
}

// 定期自检：状态变化时告警一次，恢复时也报一次（避免刷屏）
async function checkGuardian(reasonTag) {
  try {
  const staleSec = Math.max(60, Number(trae.cfg.guardian_watchlog_stale_sec) || 600);
  const prev = guardianStatus;
  const st = await new Promise((resolve) => {
    supervisorCheckAsync((sup) => {
      resolve(evaluateGuardian({
        taskState: sup.missing ? null : (sup.ok ? 'Running' : (sup.state || null)),
        watchLogMtime: watchLogMtime(),
        now: Date.now(),
        staleMs: staleSec * 1000,
      }));
    });
  });
  guardianStatus = { ...st, checkedAt: Date.now() };
  if (!st.ok) {
    if (prev.ok !== false) {
      log('[SECURITY] ⚠ 没有存活的运行时看护器（' + (reasonTag || 'periodic') + '）：' + st.detail);
      log('[SECURITY] ⚠ 运行时一旦崩溃就没人拉起来。请启用计划任务 trae-runtime-super，或让 watch-runtime.cjs 常驻。');
      if (trae.cfg.runtime_heal !== false) log('[SECURITY] ⚠ 当前 runtime_heal 是开着的：自愈会杀 aiserver 却没人拉起 → 会断流。');
    }
  } else if (prev.ok === false) log('[boot] 运行时看护器已恢复：' + st.detail);
  else if (prev.checkedAt === 0) log('[boot] 运行时看护器在线（' + st.detail + '）');
  return st;
  } catch (e) {
    // 自检本身出错不能把周期任务打死：记一条并保留上一次结论（checkedAt 不动，面板能看出「很久没更新」）
    log('[guardian] 自检异常（保留上次结论）: ' + ((e && e.message) || e));
    return guardianStatus;
  }
}

// 长寿回收：ai-agent 连续跑多天后会亚健康（2026-12-02 实测跑了 7 天、927MB、累计 CPU 10950s）
async function maybeRecycleRuntime() {
  const maxAgeHours = Number(trae.cfg.runtime_max_age_hours) || 0;
  if (!(maxAgeHours > 0)) return;
  let mtime = 0;
  try { mtime = fs.statSync(String(aha.addr || '') + '.ready').mtimeMs; } catch { mtime = 0; }
  const r = shouldRecycleRuntime({ readyMtime: mtime, now: Date.now(), maxAgeHours, inflight: inflightChats, cooldownMs: 3600e3, lastRecycleAt: runtimeRecycledAt });
  if (!r.recycle) return;
  runtimeRecycledAt = Date.now();
  log('[runtime-age] 运行时已连续运行 ' + (r.ageHours || 0).toFixed(1) + 'h（阈值 ' + maxAgeHours + 'h），空闲中，主动回收一次');
  try { await restartRuntime('runtime-age'); log('[runtime-age] 回收完成'); } catch (e) { log('[runtime-age] 回收失败: ' + ((e && e.message) || e)); }
}

// 启动即自检一次，之后每 guardian_check_sec 再查（默认 5 分钟）；长寿回收每 10 分钟看一次
checkGuardian('boot');
const guardianCheckSec = Math.max(60, Number(trae.cfg.guardian_check_sec) || 300);
setInterval(() => { void checkGuardian('periodic'); }, guardianCheckSec * 1000).unref?.();

// ---------------- 4.3.0：运行时残留回收 ----------------
// 清掉 aha 目录里「pid 已死」的 .sock/.ready（pid 被回收后会让网关去连死 socket），
// 并回收没有任何活 socket 指向的孤儿 aiserver。只在不忙、且已连上运行时的时候动手。
let runtimeGc = { enabled: true, lastRunAt: 0, removedFiles: 0, killedProcs: 0, lastNote: null };

// 4.4.0：候选目录不止 AHA_DIR —— 旧扩展目录（~/.marscode/server-main/aha）里的死 socket
// 同样会被 candidateSockets() 扫描，堆多了会让「没有存活的 ai-agent」这种错误更难判断。
function gcDirs() {
  const dirs = [];
  const push = (d) => { if (d && !dirs.includes(d)) dirs.push(d); };
  push(ahaDir());
  try { push(path.join(require('os').homedir(), '.marscode', 'server-main', 'aha')); } catch { /* 有意静默：homedir 取不到就跳过 */ }
  return dirs;
}

function ahaDir() {
  const addr = String(aha.addr || '');
  if (addr.startsWith('ipc://')) return path.dirname(addr.slice('ipc://'.length));
  return process.env.TRAE2API_AHA_DIR || 'C:\\trae-ide\\aha\\aha';
}

// 用 pwsh 的 CIM 查一次进程清单（pid / 启动时间 / 命令行），只查一次、10 分钟一次，代价可接受
function listRuntimeProcs(cb) {
  const ps = 'Get-CimInstance Win32_Process | Where-Object { $_.Name -eq \'node.exe\' -or $_.Name -eq \'ai-agent.exe\' } | Select-Object ProcessId,CommandLine,CreationDate | ConvertTo-Json -Compress'
  ;
  const { execFile } = require('child_process');
  // portability-ok: Windows 专属进程清单查询（出错即 cb(null)，非 Windows 只是拿不到清单）
  execFile('pwsh', ['-NoProfile', '-Command', ps], { timeout: 25000, windowsHide: true }, (err, stdout) => {
    if (err || !stdout) return cb(null);
    let arr = [];
    try { const j = JSON.parse(stdout); arr = Array.isArray(j) ? j : [j]; } catch { return cb(null); }
    cb(arr);
  });
}

async function runtimeGcOnce(why) {
  const cfgEnabled = trae.cfg.runtime_gc_enabled !== false;
  runtimeGc.enabled = cfgEnabled;
  if (!cfgEnabled) return;
  const graceSec = Math.max(60, Number(trae.cfg.runtime_gc_grace_sec) || 600);
  const dirs = gcDirs();
  const scanned = [];
  for (const dir of dirs) {
    let names = [];
    try { names = fs.readdirSync(dir).filter((n) => /\.(sock|ready)$/.test(n)); } catch { /* 有意静默：目录不存在就跳过 */ }
    for (const n of names) scanned.push({ dir, name: n });
  }
  if (!scanned.length) { runtimeGc.lastNote = '两个目录都没有 socket 文件'; return; }

  // 先拿进程清单，才能判断 .ready 里的 pid 是不是「运行时的 pid」（Windows 会回收 pid）
  const procs = await new Promise((resolve) => listRuntimeProcs(resolve));
  const procMap = new Map();
  const procList = [];
  if (procs) {
    for (const p of procs) {
      const pid = Number(p.ProcessId);
      const cmd = String(p.CommandLine || '');
      const runtime = isRuntimeCmd(cmd);
      procMap.set(pid, { pid, runtime, cmd });
      if (runtime) {
        const kind = /ai-agent|aiAgentMain/i.test(cmd) ? 'ai-agent' : 'aiserver';
        const startedAt = p.CreationDate ? new Date(p.CreationDate).getTime() : null;
        procList.push({ pid, kind, startedAt });
      }
    }
  }

  const files = scanned.map(({ dir, name: n }) => {
    const full = path.join(dir, n);
    let mtime = 0;
    try { mtime = fs.statSync(full).mtimeMs; } catch { /* 有意静默：读不到就当 0，后面会被 grace 挡住 */ }
    const isReady = /\.ready$/.test(n);
    let readyPid = null;
    if (isReady) {
      try { const t = fs.readFileSync(full, 'utf8').trim(); if (/^\d{1,10}$/.test(t)) readyPid = Number(t); } catch { /* 有意静默：读失败按无 pid 处理 */ }
    }
    let pidAlive = false, pidIsRuntime = false;
    if (readyPid) {
      try { process.kill(readyPid, 0); pidAlive = true; } catch { pidAlive = false; }
      const rec = procMap.get(readyPid);
      pidIsRuntime = !!(rec && rec.runtime);
    }
    return { name: n, path: full, mtime, isReady, readyPid, pidAlive, pidIsRuntime };
  });

  const decision = decideRuntimeGc({
    now: Date.now(),
    inventoryOk: !!procs,   // 4.5.1：清单拿不到时只删「pid 已死」的，活 pid 一律不动
    files,
    processes: procList,
    currentSocket: aha.addr ? path.basename(String(aha.addr)) : null,
    graceMs: graceSec * 1000,
  });

  let removed = 0;
  for (const r of decision.removeFiles) {
    try { fs.unlinkSync(r.path); removed++; } catch { /* 有意静默：可能已被别的实例删掉，不影响后续 */ }
  }

  let killed = 0;
  const canKill = aha.connected === true && inflightChats === 0;
  if (!canKill && decision.killProcesses.length) {
    log('[runtime-gc] 有 ' + decision.killProcesses.length + ' 个孤儿 aiserver 待回收，但当前忙/未连接，跳过（下次再试）');
  } else {
    for (const k of decision.killProcesses) {
      try { process.kill(k.pid); killed++; } catch (e) { log('[runtime-gc] 结束 ' + k.pid + ' 失败: ' + ((e && e.message) || e)); }
    }
  }

  runtimeGc.lastRunAt = Date.now();
  runtimeGc.removedFiles += removed;
  runtimeGc.killedProcs += killed;
  runtimeGc.lastNote = '清理 ' + removed + ' 个文件 / 回收 ' + killed + ' 个孤儿进程（候选文件 ' + files.length + '）';
  if (removed || killed) log('[runtime-gc] ' + runtimeGc.lastNote + '（' + (why || 'periodic') + '）');
}

const gcSec = Math.max(60, Number(trae.cfg.runtime_gc_sec) || 600);
setTimeout(() => { void runtimeGcOnce('boot'); }, 120e3).unref?.();
setInterval(() => { void runtimeGcOnce('periodic'); }, gcSec * 1000).unref?.();

setInterval(() => { void maybeRecycleRuntime(); }, 600e3).unref?.();
if (trae.cfg.runtime_heal === false) log('[boot] runtime_heal 已关闭：不再自动杀 aiserver（需自行保证看护器或手动重启运行时）');
log('[boot] 扩展命令代答模式 = ' + answerMode() + '（off=不代答；poll=只答轮询；all=连 getAutoRunConfig 等一并代答，来自 TRAE2API_ANSWER_COMMANDS）');
// 主动存活探测：
// 目录缓存（30 分钟内）命中时 listModels 不会发 RPC，healer 就拿不到失败样本 → 永远不会自愈。
// 所以空闲时定期用「短超时」强制拉一次 model_list，作为链路存活心跳。
let lastProbeOkAt = Date.now();
function startRuntimeProbe() {
  const intervalSec = Math.max(5, Number(trae.cfg.runtime_probe_sec) || 15);
  const timeoutMs = Math.max(3000, Number(trae.cfg.runtime_probe_timeout_ms) || 10000);
  setInterval(async () => {
    try {
      // 重启后的宽限期（默认 120s）里不要计失败：新 aiserver 要 20-40s 才会拉起 ai-agent，
      // 这期间「未连接」是正常的，计失败会把刚拉起的进程再杀掉（2026-11-24 实测的抖动死循环）
      const graceSec = Math.max(0, Number(trae.cfg.runtime_probe_grace_sec ?? 120));
      // 4.4.0：运行时被看护器重启时网关并不知道 —— 用通道签名（socket 路径 + .ready 的 mtime/pid）
      // 判断「运行时刚换过」，据此重置宽限期，避免 probe 在就绪前计失败、把刚拉起的实例再杀掉。
      let sig = "";
      try {
        const sockPath = String(aha.addr || '');
        // 目录里最新的 .sock.ready —— 看护器一拉起新实例，这里立刻变化（不等网关重连）
        let newest = { name: "", mtime: 0, pid: 0 };
        try {
          const dir = ahaDir();
          for (const n of fs.readdirSync(dir)) {
            if (!n.endsWith('.sock.ready')) continue;
            try {
              const st = fs.statSync(path.join(dir, n));
              if (st.mtimeMs > newest.mtime) newest = { name: n, mtime: st.mtimeMs, pid: Number(fs.readFileSync(path.join(dir, n), 'utf8').trim()) || 0 };
            } catch { /* 有意静默：单个文件读失败就跳过 */ }
          }
        } catch { /* 有意静默：目录读失败就只用 addr 做签名 */ }
        sig = runtimeSignature({ socket: sockPath + '#' + newest.name, readyMtime: newest.mtime, readyPid: newest.pid });
      } catch { /* 有意静默：签名失败不影响探测本身 */ }
      if (sig && sig !== lastRuntimeSig) {
        if (lastRuntimeSig) log('[probe] 运行时通道已变化（被看护器重启？），宽限 ' + graceSec + 's 内不计失败');
        lastRuntimeSig = sig;
        lastRestartAt = Date.now();
      }
      const graceLeft = graceLeftMs({ now: Date.now(), lastRestartAt, graceSec });
      if (graceLeft > 0) return;
      // 断连不能直接 return —— 否则「链路挂死」永远不会被记为失败，healer 也就永不触发（2026-11-24 修）
      if (!aha.connected) {
        try {
          await aha.connect();
          if (aha.connected) { log('[probe] 断连后已自动重连 ' + (aha.addr || '')); return; }
        } catch (e) { /* 落到下面计失败 */ }
        log('[probe] 处于未连接状态，记一次失败并尝试自愈');
        healer.noteFailure('probe');
        return;
      }
      if (inflightChats > 0) return;                    // 有请求在跑，它本身就是探针
      await trae.listModels(true, timeoutMs);           // 强制 + 短超时
      lastProbeOkAt = Date.now();
      healer.noteSuccess();
    } catch (e) {
      if (/RPC 超时|超时|not connected|socket 未连接/.test(String(e.message))) {
        log('[probe] 存活探测失败：' + e.message);
        healer.noteFailure('probe');
      }
    }
  }, intervalSec * 1000).unref?.();
  log('[probe] 运行时存活探测已启动：每 ' + intervalSec + 's 一次，超时 ' + timeoutMs + 'ms');
}

function getLoginMgr() {
  if (_loginMgr) return _loginMgr;
  _loginMgr = new TraeLogin({
    profileDir: detectRuntimeProfile(),
    log: (m) => log(m),
    onNeedRestart: restartRuntimeForLogin,
    // 登录成功写盘后立刻让网关切到新凭据（面板刷新即见 hasCreds=true，不必重启网关）
    onCredsSaved: () => {
      creds.cache = null;
      Promise.resolve(creds.ensure().catch((e) => log('[login] 加载新凭据失败: ' + e.message)))
        .then(() => log('[login] 网关已加载新凭据: hasCreds=' + !!creds.status().hasCreds));
    },
  });
  log('[login] 凭据写入目录: ' + _loginMgr.profileDir);
  return _loginMgr;
}


async function apiTraeLoginScreen(req, res) {
  try {
    const mgr = getLoginMgr();
    const png = await mgr.screenshot();
    if (!png) return json(res, 404, { ok: false, code: 'login_not_started', error: '登录页未打开' });
    res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'no-store' });
    return res.end(png);
  } catch (e) {
    return json(res, 500, { ok: false, code: 'internal_error', error: e.message });
  }
}

async function apiTraeLoginPage(req, res) {
  try {
    const mgr = getLoginMgr();
    return json(res, 200, { ok: true, state: mgr.status(), page: await mgr.probePage() });
  } catch (e) {
    return json(res, 500, { ok: false, code: 'internal_error', error: e.message });
  }
}

async function apiTraeLoginPhone(req, res) {
  try {
    const body = await readJsonBody(req);
    const phone = String(body.phone || '').trim();
    if (!/^\d{6,15}$/.test(phone)) return json(res, 400, { ok: false, code: 'invalid_phone', error: '手机号格式不对' });
    const r = await getLoginMgr().fillPhone(phone);
    return json(res, 200, { ok: true, result: r, state: getLoginMgr().status() });
  } catch (e) {
    return json(res, 500, { ok: false, code: 'internal_error', error: e.message });
  }
}

async function apiTraeLoginCode(req, res) {
  try {
    const body = await readJsonBody(req);
    const code = String(body.code || '').trim();
    if (!/^\d{4,8}$/.test(code)) return json(res, 400, { ok: false, code: 'invalid_code', error: '验证码格式不对' });
    const r = await getLoginMgr().fillCode(code);
    return json(res, 200, { ok: true, result: r, state: getLoginMgr().status() });
  } catch (e) {
    return json(res, 500, { ok: false, code: 'internal_error', error: e.message });
  }
}

function apiTraeLoginOpen(req, res) {
  const { LOGIN_URL } = require('./lib/trae-login.cjs');
  res.writeHead(302, { Location: LOGIN_URL, 'Cache-Control': 'no-store' });
  return res.end();
}

async function apiTraeLoginStart(req, res) {
  try {
    const mgr = getLoginMgr();
    await mgr.start();
    return json(res, 200, { ok: true, state: mgr.status(), qr: mgr.qrDataUrl });
  } catch (e) {
    return json(res, 500, { ok: false, code: 'internal_error', error: e.message, state: getLoginMgr().status() });
  }
}

async function apiTraeLoginState(req, res) {
  const mgr = getLoginMgr();
  await mgr.poll().catch(() => {});
  return json(res, 200, { ok: true, state: mgr.status(), qr: mgr.state === 'waiting_scan' ? mgr.qrDataUrl : null });
}

async function apiTraeLoginFinish(req, res) {
  const mgr = getLoginMgr();
  await mgr.poll().catch(() => {});
  if (mgr.state !== 'done') return json(res, 409, { ok: false, code: 'login_not_ready', error: '尚未登录完成（state=' + mgr.state + '）', state: mgr.status() });
  return json(res, 200, { ok: true, state: mgr.status() });
}

async function apiTraeLoginCancel(req, res) {
  const mgr = getLoginMgr();
  await mgr.cancel();
  return json(res, 200, { ok: true, state: mgr.status() });
}

async function apiTraeLoginFromRefreshToken(req, res) {
  try {
    const body = await readJsonBody(req);
    const rt = String(body.refreshToken || '').trim();
    if (!rt) return json(res, 400, { ok: false, code: 'invalid_refresh_token', error: '缺少 refreshToken' });
    const mgr = getLoginMgr();
    const out = await mgr.exchangeRefreshToken(rt);
    return json(res, 200, { ok: true, jwtLen: out.jwt.length, exp: out.exp, profile: mgr.profileDir });
  } catch (e) {
    return json(res, 500, { ok: false, code: 'internal_error', error: e.message });
  }
}

async function readJsonBody(req) {
  return await new Promise((resolve) => {
    let buf = '';
    req.on('data', (c) => { buf += c; if (buf.length > 1e6) req.destroy(); });
    req.on('end', () => { try { resolve(JSON.parse(buf || '{}')); } catch { resolve({}); } });
    req.on('error', () => resolve({}));
  });
}

async function apiRefreshModels(req, res) {
  try {
    const list = await trae.listModels(true);
    log('[models] 手动刷新模型目录：' + list.length + ' 个');
    json(res, 200, { ok: true, count: list.length });
  } catch (e) {
    json(res, 502, { error: { message: e.message, type: 'upstream_error', code: 'upstream_error' } });
  }
}

// 手动自愈：杀 aiserver 让看护器重建 agent 链路（AHA 挂死时唯一的有效动作）
// 4.5.0：它会真杀进程（30–50 秒不可用），所以必须显式确认，且「运行时健康」时默认拒绝（详见 lib/heal-guard.cjs）。
async function apiHeal(req, res) {
  try {
    let body = {};
    try { body = await readBody(req, 8 * 1024); } catch { /* 有意静默：没 body 就按空对象处理，由门控去要求确认 */ }
    const checks = healthSnapshot();
    const gate = checkHealRequest({
      body,
      query: String((req.url || '').split('?')[1] || ''),
      health: {
        ok: !!(checks && checks.ok),
        detail: checks && checks.runtime ? checks.runtime.detail : null,
        pongAgeMs: checks && checks.runtime ? checks.runtime.lastPongAgeMs : null,
      },
    });
    if (!gate.ok) {
      log('[heal] 拒绝手动自愈：' + gate.error + '（' + (gate.message || '') + '）');
      return json(res, gate.code || 400, { error: { code: gate.error, message: gate.message } });
    }
    const before = healer.status();
    await healer.forceHeal('manual via /api/heal' + (gate.forced ? '（force）' : ''));
    json(res, 200, { ok: true, forced: !!gate.forced, before, after: healer.status() });
  } catch (e) {
    json(res, 500, { error: { message: e.message, type: 'internal_error', code: 'internal_error' } });
  }
}

async function apiRefreshCreds(req, res) {
  const t0 = Date.now();
  log('[creds] 收到续期请求');
  try {
    await creds.ensure({ force: true });
    const ms = Date.now() - t0;
    const exp = Number((creds.cache && creds.cache.jwtExp) || 0);
    log('[creds] 续期请求完成：' + ms + 'ms，lastRefreshAt=' + creds.lastRefreshAt +
        '，jwtExp=' + (exp ? new Date(exp).toLocaleString('zh-CN') : '—'));
    json(res, 200, { ok: true, elapsedMs: ms, refreshed: ms > 500 || creds.lastRefreshAt > 0, creds: creds.status() });
  } catch (e) {
    log('[creds] 续期失败: ' + e.message);
    json(res, 500, { ok: false, code: 'internal_error', error: e.message });
  }
}

// 面板试聊：SSE，事件里区分 thinking / content / usage / done
async function apiPlayground(req, res) {
  let body;
  try { body = await readBody(req); } catch (e) { return json(res, 400, { error: { message: e.message, type: 'invalid_request_error', code: 'invalid_json' } }); }
  let model = body.model || trae.cfg.default_model || 'DeepSeek-V4-Pro';
  // 试聊也走同一套校验（用 JSON 报错，浏览器端会显示）
  if (body.model) {
    const r = await checkModel(model);
    if (!r.ok) return json(res, 404, { error: { message: r.message, code: 'model_not_found' } });
    model = r.name;
  }
  const prompt = String(body.prompt || '').trim();
  if (!prompt) return json(res, 400, { error: { message: 'prompt 为空', type: 'invalid_request_error', code: 'invalid_prompt' } });
  sseHead(res);
  const t0 = Date.now(); let first = 0; let n = 0;
  try {
    const r = await trae.chat({
      model, prompt,
      onThinking: (d) => { if (!first) first = Date.now() - t0; sendSse(res, { type: 'thinking', text: d }); },
      onContent: (d) => { if (!first) first = Date.now() - t0; n += d.length; sendSse(res, { type: 'content', text: d }); },
      onUsage: (u) => sendSse(res, { type: 'usage', usage: u }),
    });
    sendSse(res, { type: 'done', status: r.status, ms: Date.now() - t0, firstMs: first, chars: n, chatSessionId: r.chatSessionId });
    res.end();
  } catch (e) {
    sendSse(res, { type: 'error', message: e.message });
    res.end();
  }
}

// ---------------- 静态面板 ----------------
const PUBLIC = path.join(__dirname, 'public');
function serveStatic(req, res, urlPath) {
  const rel = urlPath === '/' ? '/index.html' : urlPath;
  const file = path.join(PUBLIC, rel.replace(/\.\./g, ''));
  if (!(file === PUBLIC || file.startsWith(PUBLIC + path.sep)) || !fs.existsSync(file)) { res.writeHead(404); return res.end('not found'); }
  const ext = path.extname(file);
  const mime = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml' }[ext] || 'text/plain; charset=utf-8';
  res.writeHead(200, { 'Content-Type': mime, 'Cache-Control': 'no-store' });
  fs.createReadStream(file).pipe(res);
}

// ---------------- 鉴权（口令门禁） ----------------
// 规则：本机回环免密；/v1/* 需 Bearer <api_key>；面板与 /api/* 需登录会话
const SESSIONS = new Map();          // token -> expireAt
const LOGIN_FAILS = new Map();         // ip -> { firstAt, count }（面板登录防爆破）
const SESSION_TTL = 7 * 24 * 3600e3;

// /healthz 的三项自检快照：通道 / 工作区 / 凭据（具体判定在 lib/health.cjs，可单测）
function healthSnapshot() {
  let credsStatus = {};
  try { credsStatus = creds.status() || {}; } catch (e) { log('[health] creds.status() 失败: ' + (e && e.message)); }
  const fsOk = require("fs");
  return computeChecks({
    connected: aha.connected,
    socket: aha.addr || null,
    workspaceFolder: trae.cfg.workspace_folder,
    hasCreds: !!credsStatus.hasCreds,
    credsError: credsStatus.lastError || null,
    fsExists: (p) => { try { return fsOk.existsSync(p); } catch { return false; } },
    fsWritable: (p) => { try { fsOk.accessSync(p, fsOk.constants.W_OK); return true; } catch { return false; } },
    // 4.4.0：活性证据（连接对象存在 ≠ 对端活着）
    fresh: isRuntimeFresh({ connected: aha.connected, lastPongAt: aha.lastPong || 0, now: Date.now(), connectedAt: aha.connectedAt || 0 }),
    lastPongAgeMs: aha.lastPong ? Date.now() - aha.lastPong : null,
    guardian: guardianStatus,
  });
}
// 过期面板会话每 10 分钟清一次（以前只在被访问/登出时删，长期不登录会缓慢堆积）
function sweepSessions() {
  const now = Date.now();
  let n = 0;
  for (const [tok, exp] of SESSIONS) {
    if (!exp || exp < now) { SESSIONS.delete(tok); n++; }
  }
  // 登录失败表同样清理：只按「新失败覆盖旧记录」，长期会把唯一 IP 都留在 Map 里
  let nf = 0;
  for (const [ip, rec] of LOGIN_FAILS) {
    if (!rec || now - rec.firstAt >= 600e3) { LOGIN_FAILS.delete(ip); nf++; }
  }
  if (n) log('[auth] 清理过期面板会话 ' + n + ' 个（剩余 ' + SESSIONS.size + '）');
  if (nf) log('[auth] 清理过期登录失败记录 ' + nf + ' 条（剩余 ' + LOGIN_FAILS.size + '）');
}
setInterval(sweepSessions, 600e3).unref?.();
function authCfg() {
  try {
    const c = JSON.parse(fs.readFileSync(path.join(__dirname, 'data', 'config.json'), 'utf8'));
    const pwd = typeof c.panel_password === 'string' ? c.panel_password : '';
    const key = typeof c.api_key === 'string' && c.api_key ? c.api_key : pwd;
    return { pwd, key, enabled: !!pwd };
  } catch { return { pwd: '', key: '', enabled: false }; }
}

function isLoopback(req) {
  const a = (req.socket.remoteAddress || '').replace('::ffff:', '');
  return a === '127.0.0.1' || a === '::1' || a === 'localhost';
}

function parseCookies(req) {
  const out = {};
  for (const part of String(req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

function panelAuthed(req) {
  const { enabled } = authCfg();
  if (!enabled || isLoopback(req)) return true;
  const tok = parseCookies(req).t2a;
  if (!tok) return false;
  const exp = SESSIONS.get(tok);
  if (!exp || exp < Date.now()) { SESSIONS.delete(tok); return false; }
  return true;
}

function apiAuthed(req) {
  const { enabled, key } = authCfg();
  if (!enabled || isLoopback(req)) return true;
  const h = String(req.headers.authorization || '');
  const m = /^Bearer\s+(.+)$/i.exec(h.trim());
  if (!m) return false;
  // 常数时间比较，避免按字节试探
  const a = Buffer.from(m[1]);
  const b = Buffer.from(key);
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function serveLogin(res) {
  const file = path.join(PUBLIC, 'login.html');
  if (!fs.existsSync(file)) { res.writeHead(404); return res.end('login page missing'); }
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
  fs.createReadStream(file).pipe(res);
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const p = url.pathname;
  try {
    if (req.method === 'OPTIONS') { res.writeHead(204, { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*', 'Access-Control-Allow-Methods': '*' }); return res.end(); }
    res.setHeader('Access-Control-Allow-Origin', '*');
    if (p === '/metrics') {
    // Prometheus 文本端点：回环免密，或带正确 Bearer key（便于跨机抓取）
    const { key } = authCfg();
    const bearer = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
    const okAuth = isLoopback(req) || (key && bearer === key);
    if (!okAuth) return json(res, 401, { error: { message: 'metrics 需要 Bearer key（或从本机访问）', code: 'unauthorized' } });
    const body = renderMetrics({
      stats: trae.stats, journal: JOURNAL, inflight: inflightChats,
      uptimeMs: Date.now() - BOOTED_AT, connected: aha.connected, version: VERSION,
    });
    res.writeHead(200, { 'Content-Type': 'text/plain; version=0.0.4; charset=utf-8', 'Cache-Control': 'no-store' });
    return res.end(body);
  }
if (p === '/healthz') {
      // ok 仍只表示「网关进程在跑」；三项自检放在 checks 里，方便外部监控区分是运行时没起、工作区没了还是凭据失效
      let checks = null;
      try { checks = healthSnapshot(); } catch (e) { checks = { ok: false, error: String(e && e.message || e) }; }
      return json(res, 200, { ok: true, connected: aha.connected, version: VERSION, checks });
    }

    // 登录页与登录接口（免登录）
    if (p === '/login' || p === '/login.html') return serveLogin(res);
    if (p === '/api/login' && req.method === 'POST') {
      let body;
      try { body = await readBody(req); } catch { return json(res, 400, { error: { message: 'invalid json', code: 'invalid_json' } }); }
      // 简单防爆破：同 IP 10 分钟内最多 10 次失败；口令正确时永远放行（先校验，后限流）
      const ip = (req.socket.remoteAddress || '?').replace('::ffff:', '');
      const now = Date.now();
      const { pwd } = authCfg();
      const given = String(body?.password ?? '');
      if (!pwd) return json(res, 200, { ok: true, note: '未设置口令，直接放行' });
      const ok = given.length === pwd.length && crypto.timingSafeEqual(Buffer.from(given), Buffer.from(pwd));
      const rec = LOGIN_FAILS.get(ip);
      if (!ok && rec && now - rec.firstAt < 600e3 && rec.count >= 10) {
        return json(res, 429, { error: { message: '尝试次数过多，请 10 分钟后再试', code: 'rate_limit' } });
      }
      if (!ok) {
        if (!rec || now - rec.firstAt >= 600e3) LOGIN_FAILS.set(ip, { firstAt: now, count: 1 });
        else rec.count++;
        log('[auth] 面板登录失败 from ' + ip);
        return json(res, 401, { error: { message: '口令错误', code: 'invalid_credentials' } });
      }
      LOGIN_FAILS.delete(ip);
      const wantNext = typeof body?.next === 'string' && body.next.startsWith('/') && !body.next.startsWith('//') ? body.next : null;
      const tok = crypto.randomBytes(24).toString('hex');
      SESSIONS.set(tok, Date.now() + SESSION_TTL);
      log('[auth] 面板登录成功 from ' + (req.socket.remoteAddress || '?'));
      res.setHeader('Set-Cookie', buildSessionCookie(tok, { secure: isSecureRequest(req), maxAgeSec: SESSION_TTL / 1000 }));
      return json(res, 200, Object.assign({ ok: true }, wantNext ? { next: wantNext } : {}));
    }
    if (p === '/api/logout' && req.method === 'POST') {
      const tok = parseCookies(req).t2a;
      if (tok) SESSIONS.delete(tok);
      res.setHeader('Set-Cookie', clearSessionCookie({ secure: isSecureRequest(req) }));
      return json(res, 200, { ok: true });
    }

    // /v1/* 走 Bearer
    if (p.startsWith('/v1/')) {
      if (!apiAuthed(req)) return json(res, 401, { error: { message: 'invalid api key', type: 'invalid_request_error', code: 'invalid_api_key' } });
      if (p === '/v1/models' && req.method === 'GET') return handleModels(req, res);
      if (p === '/v1/chat/completions' && req.method === 'POST') return handleChat(req, res);
      return json(res, 404, { error: { message: 'not found', code: 'not_found' } });
    }

    // 面板与 /api/* 走会话
    if (!panelAuthed(req)) {
      if (p.startsWith('/api/')) return json(res, 401, { error: { message: 'unauthorized', code: 'unauthorized' } });
      // 页面请求：302 跳到登录页并记住原地址，登录后跳回（远程访问同样生效）
      const nextPath = p + (url.search || '');
      res.writeHead(302, { Location: '/login?next=' + encodeURIComponent(nextPath), 'Cache-Control': 'no-store' });
      return res.end();
    }
    if (p === '/api/trae-login/start' && req.method === 'POST') return apiTraeLoginStart(req, res);
      if (p === '/api/trae-login/state' && req.method === 'GET') return apiTraeLoginState(req, res);
      if (p === '/api/trae-login/finish' && req.method === 'POST') return apiTraeLoginFinish(req, res);
      if (p === '/api/trae-login/screen' && req.method === 'GET') return apiTraeLoginScreen(req, res);
      if (p === '/api/trae-login/page' && req.method === 'GET') return apiTraeLoginPage(req, res);
      if (p === '/api/trae-login/phone' && req.method === 'POST') return apiTraeLoginPhone(req, res);
      if (p === '/api/trae-login/code' && req.method === 'POST') return apiTraeLoginCode(req, res);
      if (p === '/api/trae-login/open' && req.method === 'GET') return apiTraeLoginOpen(req, res);
      if (p === '/api/trae-login/cancel' && req.method === 'POST') return apiTraeLoginCancel(req, res);
      if (p === '/api/trae-login/refresh-token' && req.method === 'POST') return apiTraeLoginFromRefreshToken(req, res);
      if (p === '/api/status' && req.method === 'GET') return apiStatus(req, res);
    if (p === '/api/shutdown' && req.method === 'POST') {
      const ip = req.socket.remoteAddress || '';
      if (!/^(127\.|::1|::ffff:127\.)/.test(ip)) return json(res, 403, { error: { message: 'only loopback', code: 'forbidden' } });
      json(res, 202, { ok: true, draining: activeStreams.size });
      setTimeout(() => gracefulShutdown('api'), 150);
      return;
    }
    if (p === '/api/creds/refresh' && req.method === 'POST') return apiRefreshCreds(req, res);
    if (p === '/api/playground' && req.method === 'POST') return apiPlayground(req, res);
    if (p === '/api/logs' && req.method === 'GET') return json(res, 200, { lines: LOG_RING.slice(-200) });
    if (p === '/api/requests' && req.method === 'GET') return apiRequests(req, res, url);
  if (p === '/api/tooltest' && req.method === 'POST') return apiToolTest(req, res);
    if (p === '/api/errors' && req.method === 'GET') return apiErrors(req, res);
    if (p === '/api/settings') return apiSettings(req, res);
    if (p === '/api/models/refresh' && req.method === 'POST') return apiRefreshModels(req, res);
    if (p === '/api/heal' && req.method === 'POST') { if (!apiAuthed(req)) return json(res, 401, { error: { message: 'unauthorized', code: 'unauthorized' } }); return await apiHeal(req, res); }
    // 4.5.4：未知的 /api/* 必须回 JSON（原来会掉进 serveStatic，返回纯文本 "not found"，
    // 客户端按 JSON 解析失败会报成"网关坏了"，而实际只是路径写错）。
    if (p.startsWith('/api/')) return json(res, 404, { error: { message: '接口不存在：' + p, type: 'invalid_request_error', code: 'not_found' } });
    if (req.method === 'GET') return serveStatic(req, res, p);
    json(res, 404, { error: { message: 'not found', code: 'not_found' } });
  } catch (e) {
    log('[http] ' + p + ' 异常: ' + e.message);
    try { json(res, 500, { error: { message: String(e && e.message || e), type: 'internal_error', code: 'internal_error' } }); } catch {}
  }
});

const gracefulShutdown = (reason) => {
  gracefulShutdownRef = gracefulShutdown;
  log('[shutdown] ' + reason + '：结束 ' + activeStreams.size + ' 个在途流式响应');
  for (const r of activeStreams) {
    try {
      sendSse(r, { id: 'shutdown-' + Date.now(), object: 'chat.completion.chunk', created: Math.floor(Date.now() / 1000), model: r._traeModel || 'unknown', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] });
      sendSse(r, '[DONE]');
      r.end();
    } catch {}
  }
  activeStreams.clear();
  try { server.close(); } catch {}
  setTimeout(() => process.exit(0), 300);
};
process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
process.on('SIGINT', () => gracefulShutdown('SIGINT'));

// 通道看门狗：每 20s 检查当前通道 socket 对应的 .ready pid 是否还活着；
// 死了就主动断开，下次请求会重新扫候选（扩展 ←→ 独立 agent 自动故障转移）。
{
  const fsx = require('fs');
  setInterval(() => {
    try {
      const addr = trae.aha && trae.aha.addr;
      if (!addr) return;
      const file = addr.replace(/^ipc:\/\//, '');
      const pid = Number(fsx.readFileSync(file + '.ready', 'utf8').trim());
      let alive = false;
      try { process.kill(pid, 0); alive = true; } catch {}
      if (!alive) {
        log('[channel-watchdog] 当前通道 agent(pid=' + pid + ') 已退出，断开重扫：' + require('path').basename(file));
        trae.aha._dropConnection('agent 进程已退出');
      }
    } catch {}
  }, 20000).unref();
}

// Node 18+ 默认 requestTimeout=300s 会掐掉长请求；这里改为不限制总时长，
// 只保留 socket 空闲语义（由网关自身的空闲看门狗 + 15s SSE 心跳负责）。
server.requestTimeout = 0;
server.headersTimeout = 120000;
server.keepAliveTimeout = 7200000;
server.timeout = 0;

// 4.1.1：端口被别的实例占着时，明确退出码 3（启动脚本据此退避 30s），
// 而不是走 uncaughtException → exit(1) → 每 5 秒重启一次打风暴（2026-12-02 实测 29 次 EADDRINUSE）。
server.on('error', (e) => {
  if (e && e.code === 'EADDRINUSE') {
    try { log('[fatal] 端口 ' + PORT + ' 已被占用（已有实例在跑？），以退出码 3 退出，不再竞争'); } catch { /* 有意静默：日志写失败也要退出 */ }
    process.exit(3);
  }
  try { log('[fatal] HTTP 服务错误: ' + ((e && e.stack) || e)); } catch { /* 有意静默：同上 */ }
  process.exit(1);
});
server.listen(PORT, HOST, async () => {
  if (!authCfg().enabled) {
    log('[SECURITY] ⚠ 未设置 panel_password：面板与 /v1/* 现在对任何来源开放！请立刻在 data/config.json 里设置口令');
  }
  log(`trae2api v${VERSION} 监听 http://${HOST}:${PORT}`);
  try {
    await creds.ensure();
    const st = creds.status();
    log('[creds] 凭据就绪 jwtExp=' + (st.jwtExp ? new Date(st.jwtExp).toLocaleString('zh-CN') : '—') +
        ' freshExp=' + (st.freshExp ? new Date(st.freshExp).toLocaleString('zh-CN') : '—'));
  }
  catch (e) { log('[creds] 初始化失败: ' + e.message); }
  try { await aha.connect(); log('[aha] 已连接'); }
  catch (e) { log('[aha] 连接失败: ' + e.message); }
  startAutoRenew();
});

// ---------- 自动续期：默认每 24 小时强制续一次（config: creds_auto_renew_hours） ----------
function startAutoRenew() {
  const hours = Number(trae.cfg.creds_auto_renew_hours ?? 24);
  if (!Number.isFinite(hours) || hours <= 0) {
    log('[creds] 自动续期已关闭（creds_auto_renew_hours=' + trae.cfg.creds_auto_renew_hours + '）');
    return;
  }
  const intervalMs = hours * 3600e3;
  creds.autoRenewHours = hours;
  const tick = async (why) => {
    // 有在途流式请求时推迟续期：虽然续期不影响已发出的请求（token 在请求开始时已快照），
    // 但推迟能避免"正好卡在请求起始瞬间"的等待，也少一次无谓干扰。
    if (activeStreams.size > 0) {
      log('[creds] 自动续期推迟：当前有 ' + activeStreams.size + ' 个在途流式请求，5 分钟后重试');
      creds.nextRenewAt = Date.now() + 300e3;
      setTimeout(() => tick(why + '（推迟后）'), 300e3).unref?.();
      return;
    }
    const prevExp = Number((creds.cache && creds.cache.jwtExp) || 0);
    try {
      await creds.ensure({ force: true });
      const exp = Number((creds.cache && creds.cache.jwtExp) || 0);
      const freshExp = Number((creds.cache && creds.cache.freshExp) || 0);
      creds.renewCount = (creds.renewCount || 0) + 1;
      creds.nextRenewAt = Date.now() + intervalMs;
      log('[creds] 自动续期成功（' + why + '，第 ' + creds.renewCount + ' 次）：jwt ' +
          (prevExp ? new Date(prevExp).toLocaleString('zh-CN') : '—') + ' → ' + new Date(exp).toLocaleString('zh-CN') +
          '，refresh 到期 ' + (freshExp ? new Date(freshExp).toLocaleString('zh-CN') : '—'));
    } catch (e) {
      // 续期失败：保留旧 token，不中断服务；只记录并缩短重试间隔（1 小时后重试）
      creds.lastError = e.message;
      creds.nextRenewAt = Date.now() + 3600e3;
      log('[creds] 自动续期失败（' + why + '）：' + e.message + '（保留旧凭据，1 小时后重试）');
    }
  };
  // 启动后 2 分钟跑一次首次检查，之后按间隔
  setTimeout(() => tick('启动后首次'), 120e3).unref?.();
  setInterval(() => tick('定时'), intervalMs).unref?.();
  log('[creds] 自动续期已开启：每 ' + hours + ' 小时一次');
}


process.on('SIGINT', () => { aha.close(); process.exit(0); });
process.on('SIGTERM', () => { aha.close(); process.exit(0); });




















