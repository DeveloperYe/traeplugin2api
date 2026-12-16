// trae.cjs —— 在 AhaClient 之上封装 "lite 通道 chat 模式" 的业务流程
// 流程：create_chat_session → send_message → subscribe_events(流) → (可选)commit
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { resolveIdleMs } = require('./stream-guard.cjs');

const DATA = path.join(__dirname, '..', 'data');
const CONFIG_FILE = path.join(DATA, 'config.json');

// 默认工作区：用户主目录下的固定目录（不写死任何机器相关路径）
const DEFAULT_WORKSPACE = path.join(os.homedir(), 'trae2api-workspace').replace(/\\/g, '/');

const DEFAULTS = {
  workspace_folder: DEFAULT_WORKSPACE,
  icube_language: 'en',
  version_code: 1007016,
  plugin_channel: 'vscode',
  local_project_id: '',
  device_id: '',
};

// 允许 config.json / config.example.json 里写 // 与 /* */ 注释和尾逗号（JSONC），
// 因为示例文件带注释、而 JSON.parse 不认识它们；以前解析失败会被静默吞掉、直接用默认值，
// 表现成「照着示例配了一份却完全不生效」。这里改成：先按严格 JSON 解析，失败再剥注释重试，
// 两次都失败就抛出明确报错（不再静默）。
function stripJsonc(text) {
  let out = '';
  let inStr = false, esc = false, inLine = false, inBlock = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i], n = text[i + 1];
    if (inLine) { if (c === '\n') { inLine = false; out += c; } continue; }
    if (inBlock) { if (c === '*' && n === '/') { inBlock = false; i++; } continue; }
    if (inStr) {
      out += c;
      if (esc) esc = false;
      else if (c === '\\') esc = true;
      else if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') { inStr = true; out += c; continue; }
    if (c === '/' && n === '/') { inLine = true; i++; continue; }
    if (c === '/' && n === '*') { inBlock = true; i++; continue; }
    // 4.5.10 修：尾逗号必须在**字符串外**才剔除。原来是对整段文本做 `/,(\s*[}\]])/g` 替换，
    // 于是字符串里的 ",}"、",]"（例如提示词、正则字面量 "{2,}"）会被静默改掉 ——
    // 配置加载时表现为"值悄悄少了个逗号"，最难查的一类问题。
    if (c === ',') {
      let j = i + 1;
      // 跳过空白与注释再看下一个有效字符（`{"a":1, // 注释\n}` 这种也得算尾逗号）
      for (;;) {
        while (j < text.length && (text[j] === ' ' || text[j] === '\t' || text[j] === '\n' || text[j] === '\r')) j++;
        if (text[j] === '/' && text[j + 1] === '/') { while (j < text.length && text[j] !== '\n') j++; continue; }
        if (text[j] === '/' && text[j + 1] === '*') {
          const end = text.indexOf('*/', j + 2);
          if (end < 0) break;          // 注释没闭合：保守起见不当作尾逗号
          j = end + 2;
          continue;
        }
        break;
      }
      if (text[j] === '}' || text[j] === ']') continue;   // 尾逗号：丢掉逗号本身，后续空白/注释照常输出
    }
    out += c;
  }
  return out;
}

function loadConfig() {
  fs.mkdirSync(DATA, { recursive: true });
  let cfg = {};
  let raw = null;
  try { raw = fs.readFileSync(CONFIG_FILE, 'utf8'); } catch { raw = null; }
  if (raw !== null) {
    const text = raw.replace(/^\uFEFF/, '');
    try {
      cfg = JSON.parse(text);
    } catch (e1) {
      try {
        cfg = JSON.parse(stripJsonc(text));
        console.warn('[config] data/config.json 含注释或尾逗号，已按 JSONC 容错解析（严格 JSON 会失败：' + e1.message.slice(0, 80) + '）');
      } catch (e2) {
        // 4.0.89：坏文件先试 .bak（saveConfig 每次都会备份）。恢复成功就继续启动，
        // 坏文件改名 .corrupt-<时间戳> 留证；两者都失败才抛错。
        const stamp = new Date().toISOString().replace(/[:.]/g, '-');
        const bad = CONFIG_FILE + '.corrupt-' + stamp;
        try { fs.copyFileSync(CONFIG_FILE, bad); } catch { /* 有意静默：备份坏文件失败不该阻止恢复 */ }
        let restored = null;
        try {
          const bakText = fs.readFileSync(CONFIG_FILE + '.bak', 'utf8').replace(/^\uFEFF/, '');
          const parsed = JSON.parse(bakText);
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) restored = parsed;
        } catch { restored = null; }
        if (restored) {
          try { fs.copyFileSync(CONFIG_FILE + '.bak', CONFIG_FILE); } catch { /* 有意静默：回退写失败由后续解析兜底 */ }
          cfg = restored;
          console.warn('[config] data/config.json 解析失败，已从 .bak 恢复（坏文件保留为 ' + require('path').basename(bad) + '）');
        } else {
          throw new Error('data/config.json 解析失败（严格 JSON 与 JSONC 都不通过）：' + e2.message.slice(0, 160)
            + '。坏文件已保留为 ' + require('path').basename(bad) + '；请修正后重启，或从 config.example.json 重建。');
        }
      }
    }
    if (!cfg || typeof cfg !== 'object' || Array.isArray(cfg)) throw new Error('data/config.json 顶层必须是对象（{...}）');
  }
  const merged = { ...DEFAULTS, ...cfg };
  let dirty = false;
  if (!merged.device_id) { merged.device_id = String(Date.now()).slice(-13) + String(Math.floor(Math.random() * 10)); dirty = true; }
  if (dirty) saveConfig(merged);
  return merged;
}
function saveConfig(cfg) {
  fs.mkdirSync(DATA, { recursive: true });
  // 4.0.89：原子写（写 .tmp 再 rename）。以前原地覆盖，进程被杀/断电会留半截 JSON，
  // 而 loadConfig 解析失败是直接抛错的 —— 网关会起不来，且没有任何自动回退。
  const tmp = CONFIG_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(cfg, null, 2), 'utf8');
  fs.renameSync(tmp, CONFIG_FILE);
}

// ---------- 中止 / 传输层错误分类（4.1.0）----------
// raceAbort：让 await 的 promise 在 signal 中止时立刻 reject，避免 handler 卡到看门狗超时
function raceAbort(promise, signal) {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(makeAbortError());
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(makeAbortError());
    try { signal.addEventListener('abort', onAbort, { once: true }); } catch { return resolve(promise); }
    promise.then(
      (v) => { try { signal.removeEventListener('abort', onAbort); } catch { /* 有意静默：移除失败不影响结果 */ } resolve(v); },
      (e) => { try { signal.removeEventListener('abort', onAbort); } catch { /* 有意静默：移除失败不影响错误透传 */ } reject(e); },
    );
  });
}

function makeAbortError() {
  const e = new Error('aborted: client gone');
  e.name = 'AbortError';
  e.code = 'CLIENT_GONE';
  return e;
}

// 传输层/RPC 故障（区别于模型自己报的 error）：这类失败意味着「上游通道断了」，不是「回答有问题」
function isTransportError(err) {
  const m = String((err && err.message) || err || '');
  if (!m) return false;
  if (m === 'aborted: client gone') return false;   // 客户端主动断开不算上游故障
  return /Operation was not possible|Socket is closed|Socket closed|ECONNRESET|ECONNREFUSED|EPIPE|not connected/i.test(m)
    || /没有存活的 ai-agent|未连接|RPC .*(?:超时|timeout)|PING 发送失败|握手失败/i.test(m);
}

class TraeService {
  constructor({ aha, creds, log, projectIdKey = 'local_project_id' }) {
    this.aha = aha;
    this.projectIdKey = projectIdKey;
    this.creds = creds;
    this.log = log || (() => {});
    this.cfg = loadConfig();
    this.modelsCache = { at: 0, list: [] };
    this.stats = { requests: 0, ok: 0, fail: 0, promptTokens: 0, completionTokens: 0, cachedTokens: 0, lastError: null, startedAt: Date.now() };
  }

  async baseParams() {
    const c = await this.creds.ensure();
    const ident = this.creds.identity || {};
    return {
      session_id: crypto.randomUUID(),
      user_info: {
        name: ident.name || 'user',
        token: c.jwt,
        region: 'cn',
        user_id: ident.uid || '',
        is_internal: false,
        scope: 'marscode',
        enterprise_info: { product_type: 0 },
      },
      common_params: {
        biz_user_id: ident.uid || '',
        user_unique_id: ident.uid || '',
        tenant_id: ident.tenant || 'unknown_tenant',
        tenant_name: ident.tenant || 'unknown_tenant',
        device_id: this.cfg.device_id,
        agent_type: 'chat',
      },
      client_info: {
        ppe_env_name: '',
        connect_session_id: '',
        workspace_folder: this.cfg.workspace_folder,
        icube_language: this.cfg.icube_language,
        device_id: this.cfg.device_id,
        version_code: this.cfg.version_code,
        plugin_channel: this.cfg.plugin_channel,
        git_repos: [],
        local_git_repos: [],
        is_evaluation: false,
        is_worktree: false,
        is_workspace_folder_changed: false,
        workspace_folders: [this.cfg.workspace_folder],
      },
    };
  }

  async ensureProjectId(base) {
    const key = this.projectIdKey || 'local_project_id';
    if (this.cfg[key]) return this.cfg[key];
    // 照 aiserver 的请求形状：{biz_project_id, user_id, absolute_path}
    const crypto = require('crypto');
    const biz = crypto.createHash('md5').update(this.cfg.workspace_folder.toLowerCase()).digest('hex');
    for (const payload of [
      { biz_project_id: biz, user_id: (this.creds.identity || {}).uid || '', absolute_path: this.cfg.workspace_folder },
      { absolute_path: this.cfg.workspace_folder },
    ]) {
      try {
        const res = await this.aha._rpc('project', 'create_project', payload, base, { timeout: 20000 });
        this.log('[trae] create_project 响应: ' + JSON.stringify(res).slice(0, 300));
        const d = res?.data?.data || res?.data || {};
        const id = d.local_project_id || d.project_id || d.id;
        if (id) { this.cfg[key] = String(id); saveConfig(this.cfg); this.log('[trae] ' + key + '=' + id); return this.cfg[key]; }
      } catch (e) { this.log('[trae] create_project 失败: ' + e.message); }
    }
    return '';
  }

  // 模型目录：内存 30 分钟 + 磁盘缓存（重启后立刻可用，不必等一次 30 秒的冷启动）
  _modelsCacheFile() { return require('path').join(__dirname, '..', 'data', 'models-cache.json'); }

  _loadModelsFromDisk() {
    try {
      const f = this._modelsCacheFile();
      if (!require('fs').existsSync(f)) return;
      const j = JSON.parse(require('fs').readFileSync(f, 'utf8'));
      if (Array.isArray(j.list) && j.list.length) {
        this.modelsCache = { at: Number(j.at) || Date.now(), list: j.list };
      }
    } catch {}
  }

  _saveModelsToDisk() {
    try {
      require('fs').writeFileSync(this._modelsCacheFile(), JSON.stringify(this.modelsCache));
    } catch {}
  }

  async listModels(force = false, timeoutMs = 60000) {
    if (!this.modelsCache.list.length) this._loadModelsFromDisk();
    if (!force && this.modelsCache.list.length && Date.now() - this.modelsCache.at < 1800000) return this.modelsCache.list;
    let list = [];
    try {
      // 2026-12-01：baseParams（取 token/通道地址）也可能抛（凭据缺失、socket 全挂）。
      // 只要本地有缓存就先给缓存，别让 /v1/models 在运行时重启/凭据刷新期间 500。
      const base = await this.baseParams();
      const res = await this.aha._rpc('model', 'model_list', {}, base, { timeout: timeoutMs });
      list = res?.data?.model_list || [];
    } catch (e) {
      if (this.modelsCache.list.length) { this._lastModelsError = e.message; return this.modelsCache.list; }
      throw e;
    }
    if (list.length) { this.modelsCache = { at: Date.now(), list }; this._saveModelsToDisk(); }
    else if (this.modelsCache.list.length) return this.modelsCache.list;   // 返回空列表时也退回旧缓存
    return list;
  }

  modelConfig(name) {
    return this.modelsCache.list.find(m => m.name === name) || {
      name, display_name: name, multimodal: false, is_default: false, is_beta: false,
      is_new: false, selectable: true, config_source: 1, prompt_max_tokens: 100000,
      model_type: 'chat_model',
    };
  }

  // 4.5.23：最后一条消息是工具结果时追加的过渡语。
  // 由来（2026-12-14，2x2 交叉实验 48 样本）：模型拿到「光秃秃的工具结果」作为末段输入时，
  // 要在思考里反复推断"我现在该干什么"，是空手停与思考膨胀的一个来源。
  // 实测（每格 12 次、交错执行）：带这句的 H1 组空手停 0/22，不带的 H0 组 3/23；
  // P0H1 组合出 CALL 11/11(100%)、思考中位 ↓48%、耗时中位 ↓39%（基准为不加任何改动的默认）。
  // 注意：只加在「最后一条是 tool」时，不改变历史段的任何内容。
  static TOOL_RESULT_HINT = '【系统提示】工具已执行完毕，请基于结果直接输出下一步的正文或 CALL。';

  // 把 OpenAI messages 压成一段文本（chat 模式只接受一条 query）
  // extraSystem：工具规格等需要放在最前面的内容
  // opts.includeReasoning: 'off' | 'last' | 'all'   —— 是否把历史里各轮 assistant 的思考回填进 prompt
  // opts.reasoningMaxChars: 单轮思考截断上限（0 = 不限）
  // opts.reasoningTotalMaxChars: 思考总量上限（0 = 不限），超出后从最早轮开始丢
  // 4.5.25：客户端（DSH）会在工具结果之后自动插一条 <system-reminder> 的 user 消息
  // （内容是 "Time sampled while preparing turn N, step M ..."）。
  // 它不算「用户真的说了什么」，判断「该不该补过渡语」时要跳过它。
  static isAutoInjectedUser(text) {
    const t = String(text || '').trim();
    if (!t) return false;
    // 以 <system-reminder> 开头，或整段就是一条时间采样提醒
    return /^<system-reminder>/i.test(t) || /^Time sampled while preparing turn\b/i.test(t);
  }

  static flattenMessages(messages, extraSystem = '', opts = {}) {
    const mode = String(opts.includeReasoning || 'off').toLowerCase();
    const perCap = Math.max(0, Number(opts.reasoningMaxChars) || 0);
    const totalCap = Math.max(0, Number(opts.reasoningTotalMaxChars) || 0);
    const sys = [];
    const convo = [];
    for (const m of messages || []) {
      const text = typeof m.content === 'string' ? m.content
        : Array.isArray(m.content) ? m.content.map(c => (typeof c === 'string' ? c : c?.text || '')).join('') : '';
      if (m.role === 'system' || m.role === 'developer') { sys.push(text); continue; }
      if (m.role === 'tool') {
        const name = m.name || m.tool_call_id || 'tool';
        convo.push({ role: 'tool', text: `工具(${name}) 返回：${text}` });
        continue;
      }
      let t = text;
      if (Array.isArray(m.tool_calls) && m.tool_calls.length) {
        const calls = m.tool_calls.map(c => `CALL ${c.function?.name} ${c.function?.arguments}`).join('\n');
        t = (calls + (text ? '\n' + text : '')).trim();
      }
      // 客户端回传的思考：pi-ai 会用 reasoning_content（也兼容 reasoning / reasoning_text）
      let reasoning = '';
      if (m.role === 'assistant') {
        const raw = typeof m.reasoning_content === 'string' ? m.reasoning_content
          : typeof m.reasoning === 'string' ? m.reasoning
          : typeof m.reasoning_text === 'string' ? m.reasoning_text : '';
        reasoning = String(raw || '').trim();
        if (perCap > 0 && reasoning.length > perCap) reasoning = reasoning.slice(0, perCap) + '…（已截断）';
      }
      convo.push({ role: m.role, text: t, reasoning });
    }
    const last = convo[convo.length - 1];
    const history = convo.slice(0, -1);
    // 选哪些历史轮带思考：all = 全部；last = 只带最近一轮
    let picked = history.filter(h => h.role === 'assistant' && h.reasoning);
    if (mode !== 'all') picked = mode === 'last' ? picked.slice(-1) : [];
    const chosen = new Set(picked);
    if (totalCap > 0) {
      // 从最近一轮往前累加：超出总量的**较早**轮次被丢弃（越近的越重要）
      let used = 0;
      for (let i = picked.length - 1; i >= 0; i--) {
        const h = picked[i];
        if (used + h.reasoning.length > totalCap) h._dropReasoning = true;
        else used += h.reasoning.length;
      }
    }
    let prompt = '';
    if (extraSystem) prompt += extraSystem + '\n\n';
    if (sys.length) prompt += '【系统要求】\n' + sys.join('\n') + '\n\n';
    if (history.length) {
      const hasRzn = [...chosen].some(h => h.reasoning && !h._dropReasoning);
      prompt += '【对话历史】' + (hasRzn ? '（〔思考〕块是各轮助手当时的内部推理，供你延续判断，不要在回答里引用或复述）' : '') + '\n'
        + history.map(h => {
          const who = h.role === 'assistant' ? '助手' : h.role === 'tool' ? '工具' : '用户';
          let line = `${who}：${h.text}`;
          if (chosen.has(h) && h.reasoning && !h._dropReasoning) line += `\n〔思考〕${h.reasoning}`;
          return line;
        }).join('\n') + '\n\n';
    }
    prompt += (last?.text || '');
    // 4.5.23/4.5.25：若「有效最后一条」是工具结果，补过渡语。
    // 4.5.25 修正：DSH 会在 tool 结果后再插一条自动 <system-reminder>，
    // 只看 last.role==='tool' 会让该提示在真实链路里**从不生效**（实测 confirmation）。
    // 这里从末尾往前跳过连续的自注入 reminder，找到真正最后一条实质消息。
    let effectiveLast = last;
    for (let i = convo.length - 1; i >= 0; i--) {
      const m = convo[i];
      if (m.role === 'user' && TraeService.isAutoInjectedUser(m.text)) continue;
      effectiveLast = m;
      break;
    }
    if (effectiveLast && effectiveLast.role === 'tool') {
      const hint = opts.toolResultHint === true ? TraeService.TOOL_RESULT_HINT
        : (typeof opts.toolResultHint === 'string' ? opts.toolResultHint : '');
      // 放在整个 prompt 最末尾（若末条是 reminder，过渡语就跟在它之后，离模型最近）
      if (hint) prompt += '\n\n' + hint;
    }
    return prompt;
  }

  // 发起一次聊天；回调收到增量
  async chat({ model, prompt, onThinking, onContent, onUsage, signal, agentType = 'chat', agentId = 'chat', extra = null, modelExtra = null, reuseSession = null }) {
    const T0 = Date.now();
    const lap = (l) => this.log('[timing] ' + l + ' ' + (Date.now() - T0) + 'ms');
    // 4.5.26：RPC 超时可配置（慢上游下原来的 45s/90s/60s 硬编码会直接失败）
    // 这里用字面量读取（不动态拼键名），便于文档闸门静态核对配置项是否真被读取。
    const pickMs = (v, dflt) => { const n = Number(v); return Number.isFinite(n) && n > 0 ? n : dflt; };
    const CREATE_SESSION_MS = pickMs(
      process.env.TRAE2API_CREATE_SESSION_TIMEOUT_MS !== undefined
        ? process.env.TRAE2API_CREATE_SESSION_TIMEOUT_MS
        : (this.cfg ? this.cfg.create_session_timeout_ms : undefined), 120000);
    const SEND_MESSAGE_MS = pickMs(
      process.env.TRAE2API_SEND_MESSAGE_TIMEOUT_MS !== undefined
        ? process.env.TRAE2API_SEND_MESSAGE_TIMEOUT_MS
        : (this.cfg ? this.cfg.send_message_timeout_ms : undefined), 180000);
    const SUBSCRIBE_MS = pickMs(
      process.env.TRAE2API_SUBSCRIBE_TIMEOUT_MS !== undefined
        ? process.env.TRAE2API_SUBSCRIBE_TIMEOUT_MS
        : (this.cfg ? this.cfg.subscribe_timeout_ms : undefined), 120000);
    const base = await raceAbort(this.baseParams(), signal);
    const pid = await raceAbort(this.ensureProjectId(base), signal);
    lap('project');

    let chatSessionId = reuseSession;
    if (!chatSessionId) {
      const cs = await raceAbort(this.aha._rpc('lite', 'create_chat_session',
        { mode: 'code', env: 'local', local_project_id: pid }, base, { timeout: CREATE_SESSION_MS }), signal);
      lap('create_chat_session');
      chatSessionId = cs?.data?.data?.chat_session_id || cs?.data?.chat_session_id;
      if (!chatSessionId) throw new Error('create_chat_session 未返回 chat_session_id: ' + JSON.stringify(cs).slice(0, 200));
    } else {
      lap('reuse_chat_session');
    }

    const mc = this.modelConfig(model);
    const customModel = {
      name: mc.name, display_name: mc.display_name, is_default: !!mc.is_default, multimodal: !!mc.multimodal,
      is_new: !!mc.is_new, is_beta: !!mc.is_beta, selectable: mc.selectable !== false,
      config_source: mc.config_source ?? 1, config_name: mc.name, provider: '', is_preset: true,
      client_connect: null, use_remote_service: true, ak: '', sk: null, base_url: '', auth_type: null,
      region: null, prompt_max_tokens: mc.prompt_max_tokens ?? 100000, model_type: mc.model_type || 'chat_model',
      builder: null, max_mode: true, is_max_default: null,
      ...(modelExtra && typeof modelExtra === 'object' ? modelExtra : {}),   // 调试用：override custom_model 字段（thinking_enable 等）
    };

    const sent = await raceAbort(this.aha._rpc('lite', 'send_message', {
      chat_session_id: chatSessionId,
      content: [],
      query: JSON.stringify([{ type: 'text', data: { content: prompt } }]),
      model_name: mc.name,
      agent_type: agentType,
      agent_id: agentId,
      model_selection_strategy: 'manual',
      custom_model: customModel,
      common_params: JSON.stringify({ message_source: 'manual' }),
      ...(extra && typeof extra === 'object' ? extra : {}),   // 调试用：透传额外字段（思考强度等）
    }, base, { timeout: SEND_MESSAGE_MS }), signal);
    const d = sent?.data?.data || sent?.data || {};
    lap('send_message');
    const replyTo = d.message_id || d.user_message_id;
    if (!replyTo) throw new Error('send_message 未返回 message_id: ' + JSON.stringify(sent).slice(0, 200));

    // 逐事件解析：思考/正文都是"累计字符串"，需要做增量
    const seen = { think: new Map(), answer: new Map() };
    // 4.5.29：记录上游内置工具调用（tool_call_info.name 非 finish/answer），供日志与排查
    const nativeCalls = new Map();
    let streamId = null;
    let finished = false;
    let resolveDone;
    const donePromise = new Promise(r => { resolveDone = r; });

    // 看门狗改为"空闲超时"：只要上游还在往外吐事件就永远不掐断；
    // 连续 idleMs 没有任何上游事件才判定卡死。maxMs>0 时额外保留一个绝对上限（默认 0 = 不限）。
    // 阈值优先级：环境变量 > config.idle_timeout_ms > 600000（2026-11-24 支持配置，便于把卡死从 10 分钟缩到数分钟）
    // 4.5.26 修：原来写 `Number(env || cfg || 600000)`，`0` 会被 `||` 吃掉变成 600000，
    // 于是「配置 0 = 不限时」根本无法生效（而下面 bumpIdle 里明确有 `if (!idleMs) return;`）。
    // 现在按「是否显式设置」取值，0 就是真正的不限时。
    const idleMs = resolveIdleMs({
      envVal: process.env.TRAE2API_IDLE_TIMEOUT_MS,
      cfgVal: this.cfg ? this.cfg.idle_timeout_ms : undefined,
      dflt: 600000,
    });
    const maxMs = Number(process.env.TRAE2API_REQUEST_TIMEOUT_MS || 0);
    let idleTimer = null, maxTimer = null, lastEventAt = Date.now();
    const bumpIdle = () => {
      lastEventAt = Date.now();
      if (!idleMs) return;
      clearTimeout(idleTimer);
      idleTimer = setTimeout(() => {
        if (finished) return;
        this.log('[watchdog] 连续 ' + idleMs + 'ms 无上游事件，判空闲超时（已收到过事件的时间跨度 ' + (Date.now() - T0) + 'ms）');
        resolveDone({ status: 'idle_timeout', chatSessionId, replyTo });
      }, idleMs);
    };
    if (maxMs > 0) maxTimer = setTimeout(() => {
      if (finished) return;
      this.log('[watchdog] 达到绝对上限 ' + maxMs + 'ms，强制结束');
      resolveDone({ status: 'timeout', chatSessionId, replyTo });
    }, maxMs);
    bumpIdle();
    // 4.1.0：客户端断开（signal 中止）时立刻清掉看门狗与事件订阅，
    // 否则 handler 已经返回、定时器却还挂着，inflight/资源都要等到 idleMs 才释放。
    const onAbortCleanup = () => {
      try { clearTimeout(idleTimer); } catch { /* 有意静默：清定时器失败不影响收尾 */ }
      try { if (maxTimer) clearTimeout(maxTimer); } catch { /* 有意静默：同上，绝对上限定时器 */ }
      try { if (streamId) this.aha.unregisterStream(streamId); } catch { /* 有意静默：订阅可能已释放 */ }
    };
    if (signal) { try { signal.addEventListener('abort', onAbortCleanup, { once: true }); } catch { /* 有意静默：老客户端 signal 可能不支持监听 */ } }

    const handle = ({ event, payload }) => {
      if (typeof bumpIdle === 'function') bumpIdle();
      if (event === 'plan_item') {
        const key = payload?.id || 'item';
        const rc = payload?.reasoning_content;
        if (typeof rc === 'string' && rc) {
          const prev = seen.think.get(key) || '';
          if (rc.length > prev.length) { onThinking && onThinking(rc.slice(prev.length)); seen.think.set(key, rc); }
        }
        // 正文：上游把答案增量放在 thought 里（实测 plan_item 每次带更长的累计文本），
        // 之前只认 tool_call_info.summary，导致整段答案在最后一次性吐出（TTFT=总耗时、TPS 爆表）。
        const k2 = 'ans:' + key;
        const th = payload?.thought;
        if (typeof th === 'string' && th) {
          const prev = seen.answer.get(k2) || '';
          if (th.length > prev.length) { onContent && onContent(th.slice(prev.length)); seen.answer.set(k2, th); }
        }
        const tc = payload?.tool_call_info;
        // 4.5.29：上游内置工具（Skill/SearchCodebase 等）走的是原生 tool_call，网关无法转发，
        // 以前被静默忽略；现在至少记录/暴露出来（实测「只思考不输出」正是这条路径）。
        if (tc && tc.name && tc.name !== 'finish' && tc.name !== 'answer') {
          nativeCalls.set(tc.name, (nativeCalls.get(tc.name) || 0) + 1);
        }
        let ans = null;
        if (tc && (tc.name === 'finish' || tc.name === 'answer') && typeof tc.params?.summary === 'string') ans = tc.params.summary;
        if (payload?.content && typeof payload.content === 'string') ans = payload.content;
        if (ans) {
          const prev = seen.answer.get(k2) || '';
          if (ans.length > prev.length) {
            // 与已流的 thought 做前缀去重，避免尾部重复整段
            if (!prev || ans.startsWith(prev)) { onContent && onContent(ans.slice(prev.length)); }
            seen.answer.set(k2, ans);
          }
        }
      } else if (event === 'token_usage') {
        // 原样保留上游全部字段（含 input/output 金额、max_tokens 上下文上限、
        // cache_creation_input_tokens、*_tokens_total 等），只去掉内部包序号
        const { __packet_seq__, ...rawUsage } = payload || {};
        onUsage && onUsage({
          ...rawUsage,
          prompt_tokens: rawUsage.prompt_tokens ?? 0,
          completion_tokens: rawUsage.completion_tokens ?? 0,
          total_tokens: rawUsage.total_tokens ?? ((rawUsage.prompt_tokens || 0) + (rawUsage.completion_tokens || 0)),
          reasoning_tokens: rawUsage.reasoning_tokens ?? 0,
          cache_read_input_tokens: rawUsage.cache_read_input_tokens ?? 0,
          cache_creation_input_tokens: rawUsage.cache_creation_input_tokens ?? 0,
        });
      } else if (event === 'done') {
        finished = true;
        resolveDone({ status: payload?.status || 'completed', chatSessionId, replyTo });
      } else if (event === 'error') {
        finished = true;
        // 4.5.29：error 事件必须带 status —— 否则 server 的 isFailedNoContent 要求 status 非空，判不出失败
        resolveDone({ error: payload, status: 'error' });
      } else if (event === '__stream_end__') {
        if (!finished) {
          // 4.1.0：连接层面断开（对端进程死掉/socket 关闭）→ 明确标成上游中断，让上层立刻报错
          const lost = payload && payload.reason === 'connection_lost';
          resolveDone({ status: lost ? 'upstream_interrupted' : 'stream_end', detail: (payload && payload.detail) || null, chatSessionId, replyTo });
        }
      }
    };

    const ack = await raceAbort(this.aha._rpc('lite', 'subscribe_events',
      { chat_session_id: chatSessionId, reply_to_message_id: replyTo }, base,
      { stream: true, onStream: handle, timeout: SUBSCRIBE_MS, signal }), signal);
    streamId = ack.streamId;

    const result = await raceAbort(donePromise, signal);
    clearTimeout(idleTimer); if (maxTimer) clearTimeout(maxTimer);
    if (streamId) this.aha.unregisterStream(streamId);
    return { ...result, chatSessionId, replyTo, nativeCalls: Array.from(nativeCalls.entries()) };
  }
}

module.exports = { TraeService, loadConfig, saveConfig, stripJsonc, raceAbort, makeAbortError, isTransportError };















