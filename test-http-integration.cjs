// HTTP 层集成测试（2026-12-01 审计产物）：真的起一个网关子进程，打真实 HTTP
//   覆盖：/healthz、静态页、面板跳登录、/api/login、会话 Cookie、/v1 鉴权、/metrics 两种门、
//        /api/shutdown 回环限制、404、以及两条故障注入链路（chat 注入 500 / stream 注入 SSE 错误帧）
// 隔离：把 server.cjs + lib/ + public/ 复制到临时目录再起，绝不动仓库和生产 data/。
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const net = require('net');

// 动态取空闲端口：固定端口在 CI/重复运行时可能被占（占用会导致起不来、读不出用例数）
function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const p = srv.address().port;
      srv.close(() => resolve(p));
    });
  });
}

let pass = 0, fail = 0;
const check = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (extra === undefined ? '' : '  → ' + JSON.stringify(extra).slice(0, 300))); }
};

const ROOT = __dirname;
const KEY = 'test-key-123456';
const PWD = 'test-pwd-654321';

function lanIp() {
  for (const list of Object.values(os.networkInterfaces())) {
    for (const n of list || []) {
      if (n.family === 'IPv4' && !n.internal) return n.address;
    }
  }
  return null;
}

function makeSandbox() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 't2a-http-'));
  fs.copyFileSync(path.join(ROOT, 'server.cjs'), path.join(tmp, 'server.cjs'));
  for (const d of ['lib', 'public']) {
    fs.mkdirSync(path.join(tmp, d), { recursive: true });
    for (const f of fs.readdirSync(path.join(ROOT, d))) {
      const src = path.join(ROOT, d, f);
      if (fs.statSync(src).isFile()) fs.copyFileSync(src, path.join(tmp, d, f));
    }
  }
  fs.mkdirSync(path.join(tmp, 'data'), { recursive: true });
  fs.writeFileSync(path.join(tmp, 'data', 'config.json'), JSON.stringify({
    panel_password: PWD, api_key: KEY, default_model: 'DeepSeek-V4-Pro', agent_type: 'chat',
    warmup_chat: false, runtime_heal: false, idle_timeout_ms: 60000,
  }, null, 2));
  // 种一份模型目录缓存：沙箱里没有真实运行时，靠磁盘缓存让 /v1/models 与 chat 走完整链路
  fs.writeFileSync(path.join(tmp, 'data', 'models-cache.json'), JSON.stringify({
    at: Date.now(),
    list: [
      { name: 'DeepSeek-V4-Pro', display_name: 'DeepSeek V4 Pro', multimodal: false, is_default: true, is_beta: false, selectable: true, prompt_max_tokens: 1048576, model_type: 1 },
      { name: 'Doubao-Seed-Code', display_name: 'Doubao Seed Code', multimodal: false, is_default: false, is_beta: false, selectable: true, prompt_max_tokens: 262144, model_type: 1 },
    ],
  }));
  return tmp;
}

async function waitHealthy(base, ms = 40000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    try {
      const r = await fetch(base + '/healthz', { signal: AbortSignal.timeout(1500) });
      if (r.ok) return true;
    } catch {}
    await new Promise((r) => setTimeout(r, 200));
  }
  return false;
}

const stop = (child) => new Promise((resolve) => {
  if (!child || child.killed) return resolve();
  child.once('exit', () => resolve());
  try { child.kill('SIGKILL'); } catch {}
  setTimeout(resolve, 2000);
});
// 4.5.19：起不来就把子进程日志尾巴打出来（下次能直接看到 EADDRINUSE / 崩溃栈），并换端口重试一次。
// 原因：freePort() 是「绑定 0 → 关掉 → 交给子进程」的 TOCTOU 写法，端口可能在窗口内被别人拿走；
// 那会表现成「/healthz 永远不 ok」的偶发红，旧的实现连子进程日志都不留，排查只能靠猜。
async function startServer(sandbox, port, env, attempt = 1) {
  const usePort = attempt === 1 ? port : await freePort();
  const child = spawn(process.execPath, [path.join(sandbox, 'server.cjs')], {
    cwd: sandbox,
    env: {
      ...process.env, PORT: String(usePort), TRAE2API_WARMUP: '0',
      TRAE2API_AHA_DIR: path.join(sandbox, 'aha'),
      APPDATA: path.join(sandbox, 'appdata'), LOCALAPPDATA: path.join(sandbox, 'localappdata'),
      ...env,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let out = '';
  child.stdout.on('data', (d) => { out += String(d); });
  child.stderr.on('data', (d) => { out += String(d); });
  const ok = await waitHealthy('http://127.0.0.1:' + usePort);
  if (!ok) {
    const tail = out.trim().split(/\r?\n/).slice(-6).join(' | ').slice(0, 400);
    console.log('  · 子进程未就绪（端口 ' + usePort + '，第 ' + attempt + ' 次）' + (tail ? '：' + tail : '：无输出'));
    await stop(child);
    if (attempt < 2) return startServer(sandbox, port, env, attempt + 1);
  }
  return { child, ok, port: usePort, log: () => out };
}


async function sseCollect(url, opts) {
  const r = await fetch(url, opts);
  const text = await r.text();
  return { status: r.status, text, frames: text.split('\n\n').filter(Boolean) };
}

(async () => {
  const IP = lanIp();
  const sandbox = makeSandbox();
  let child = null;
  try {
    // ================= 阶段 A：正常实例 =================
    const PORT_A = await freePort();
    let s = await startServer(sandbox, PORT_A, {});
    child = s.child;
    check('子进程能起来并通过 /healthz', s.ok, s.log().slice(-400));
    if (!s.ok) throw new Error('boot failed');   // 由外层 catch 记一条失败并照常汇总

    const base = 'http://127.0.0.1:' + s.port;
    {
      const r = await fetch(base + '/healthz');
      const j = await r.json();
      check('/healthz 返回 200 且 ok=true', r.status === 200 && j.ok === true);
      check('/healthz 带 connected 与三项 checks', 'connected' in j && j.checks && typeof j.checks === 'object');
      check('/healthz 的 checks 有 runtime/workspace/creds 三项',
        ['runtime', 'workspace', 'creds'].every((k) => Object.prototype.hasOwnProperty.call(j.checks, k)), Object.keys(j.checks || {}));
      check('/healthz 的 checks 带总开关 ok 字段', 'ok' in j.checks, Object.keys(j.checks || {}));
    }
    {
      const r = await fetch(base + '/');
      const html = await r.text();
      check('回环访问首页直接 200（面板免登录）', r.status === 200);
      check('首页是 HTML 且含 trae2api 标识', /text\/html/.test(r.headers.get('content-type') || '') && /trae2api/i.test(html));
    }
    {
      const r = await fetch(base + '/nope-not-here');
      check('未知路径返回 404', r.status === 404);
    }
    // ---------- 4.0.88：settings 未知键 400 / builder_fallback_ms 可写 ----------
    {
      const post = (body) => fetch(base + '/api/settings', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const bad = await post({ nonexistent_key_xyz: 1 });
      const badJson = await bad.json().catch(() => ({}));
      check('settings 传未知键 → 400（不再静默成功）', bad.status === 400, bad.status);
      check('settings 400 回显不认识键与可写键', Array.isArray((badJson.error || {}).unknown) && (badJson.error.unknown || []).includes('nonexistent_key_xyz')
        && Array.isArray((badJson.error || {}).writable) && (badJson.error.writable || []).length >= 15, badJson.error);
      const okFb = await post({ builder_fallback_ms: 45000 });
      const okFbJson = await okFb.json().catch(() => ({}));
      check('settings 可写 builder_fallback_ms', okFb.status === 200 && (okFbJson.applied || []).includes('builder_fallback_ms'), okFbJson.applied);
      check('settings 视图暴露 builder_fallback_ms', (okFbJson.settings || {}).builder_fallback_ms === 45000, (okFbJson.settings || {}).builder_fallback_ms);
      const badFb = await post({ builder_fallback_ms: -1 });
      check('builder_fallback_ms 越界 → 400', badFb.status === 400, badFb.status);
      const back = await post({ builder_fallback_ms: 0 });
      check('可改回 0（关闭）', back.status === 200);
    }

    // ---------- 4.0.88：n>1 / 空 messages 直接 400 ----------
    {
      const chat = (body) => fetch(base + '/v1/chat/completions', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: 'DeepSeek-V4-Pro', ...body }),
      });
      const n2 = await chat({ n: 2, messages: [{ role: 'user', content: 'hi' }] });
      const n2Json = await n2.json().catch(() => ({}));
      check('n=2 → 400 unsupported_parameter', n2.status === 400 && ((n2Json.error || {}).code === 'unsupported_parameter'), { status: n2.status, body: n2Json });
      const empty = await chat({ messages: [] });
      const emptyJson = await empty.json().catch(() => ({}));
      check('messages=[] → 400 invalid_messages', empty.status === 400 && ((emptyJson.error || {}).code === 'invalid_messages'), { status: empty.status, body: emptyJson });
      const noMsg = await chat({});
      check('缺 messages → 400', noMsg.status === 400, noMsg.status);

      // 4.0.89：畸形输入不再打成 500（第三轮审查发现的内部异常泄漏）
      const badTools = await chat({ tools: [null], messages: [{ role: 'user', content: 'hi' }] });
      const badToolsJson = await badTools.json().catch(() => ({}));
      check('tools:[null] → 400 invalid_tools（原来 500）', badTools.status === 400 && (badToolsJson.error || {}).code === 'invalid_tools', { status: badTools.status, body: badToolsJson });
      const badMsgs = await chat({ messages: [{ role: 'user', content: 'hi' }, null] });
      const badMsgsJson = await badMsgs.json().catch(() => ({}));
      check('messages 含 null → 400 invalid_messages（原来 500）', badMsgs.status === 400 && (badMsgsJson.error || {}).code === 'invalid_messages', { status: badMsgs.status, body: badMsgsJson });
      const badAgent = await chat({ agent_type: 'bogus_mode', messages: [{ role: 'user', content: 'hi' }] });
      const badAgentJson = await badAgent.json().catch(() => ({}));
      check('agent_type 乱传 → 400 invalid_agent_type（原来 502）', badAgent.status === 400 && (badAgentJson.error || {}).code === 'invalid_agent_type', { status: badAgent.status, body: badAgentJson });
      const badMax = await chat({ max_tokens: 'abc', messages: [{ role: 'user', content: 'hi' }] });
      const badMaxJson = await badMax.json().catch(() => ({}));
      check('max_tokens 非数字 → 400 invalid_max_tokens', badMax.status === 400 && (badMaxJson.error || {}).code === 'invalid_max_tokens', { status: badMax.status, body: badMaxJson });
      const badRole = await chat({ messages: [{ role: 'wizard', content: 'hi' }] });
      check('role 非法 → 400 invalid_role', badRole.status === 400, badRole.status);
      const badContent = await chat({ messages: [{ role: 'user', content: 123 }] });
      check('content 是数字 → 400 invalid_content', badContent.status === 400, badContent.status);
      check('400 响应带 param 字段', typeof (badToolsJson.error || {}).param === 'string', badToolsJson.error);
      // 4.0.90：校验拒绝要能在审计里看到（面板「错误汇总」）
      const audit = await (await fetch(base + '/api/requests?limit=20')).json();
      const row = (audit.rows || []).find((r) => String(r.error || '').startsWith('validate:invalid_tools'));
      check('校验拒绝写了审计行（error=validate:*）', !!row, (audit.rows || []).slice(0, 5).map((r) => r.error));
    }

    {
      const r = await fetch(base + '/metrics');
      const t = await r.text();
      check('/metrics 回环免密 200', r.status === 200);
      check('/metrics 是 Prometheus 文本格式', /text\/plain/.test(r.headers.get('content-type') || '') && /# HELP/.test(t) && /# TYPE/.test(t));
      check('/metrics 带网关自身指标', /trae2api_uptime_seconds|trae2api_requests_total|trae2api_/.test(t));
    }
    {
      const r = await fetch(base + '/api/requests?limit=5');
      const j = await r.json();
      check('/api/requests 回环可用且返回分页结构', r.status === 200 && Array.isArray(j.rows) && typeof j.matched === 'number' && typeof j.total === 'number');
      const r2 = await fetch(base + '/api/status');
      const st = await r2.json();
      check('/api/status 回 config 与 stats', r2.status === 200 && st.config && st.stats);
      check('/api/status 暴露 builder_fallback_ms 与 agent_type', 'builder_fallback_ms' in st.config && 'agent_type' in st.config);
    }

    // 非回环（走本机 LAN IP）→ 鉴权门真的生效
    if (IP) {
      const remote = 'http://' + IP + ':' + s.port;
      const hz = await fetch(remote + '/healthz');
      check('非回环也能访问 /healthz（健康检查不设门）', hz.status === 200);

      const m1 = await fetch(remote + '/metrics');
      check('/metrics 非回环无 Bearer → 401', m1.status === 401);
      const m2 = await fetch(remote + '/metrics', { headers: { Authorization: 'Bearer ' + KEY } });
      check('/metrics 非回环带正确 Bearer → 200', m2.status === 200);

      const v1 = await fetch(remote + '/v1/models');
      check('/v1/models 非回环无 key → 401', v1.status === 401);
      const v1b = await fetch(remote + '/v1/models', { headers: { Authorization: 'Bearer wrong' } });
      check('/v1/models 非回环错误 key → 401', v1b.status === 401);
      const v1c = await fetch(remote + '/v1/models', { headers: { Authorization: 'Bearer ' + KEY } });
      const models = await v1c.json();
      check('/v1/models 非回环正确 key → 200 且是 OpenAI 列表', v1c.status === 200 && Array.isArray(models.data), { status: v1c.status, body: String(JSON.stringify(models)).slice(0, 160) });
      check('/v1/models 运行时不可达时回退磁盘缓存（不 500）', (models.data || []).some((m) => m.id === 'DeepSeek-V4-Pro'), (models.data || []).map((m) => m.id));
      check('/v1/models 标出网关默认模型 is_default', (models.data || []).filter((m) => m.is_default).map((m) => m.id).join(',') === 'DeepSeek-V4-Pro');

      const page = await fetch(remote + '/', { redirect: 'manual' });
      check('非回环页面请求 → 302 跳登录页', page.status === 302 && /\/login\?next=/.test(page.headers.get('location') || ''), page.headers.get('location'));

      const apiNoAuth = await fetch(remote + '/api/requests');
      check('/api/* 非回环无会话 → 401', apiNoAuth.status === 401);

      const badLogin = await fetch(remote + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: 'wrong' }) });
      check('口令错误 → 401', badLogin.status === 401);

      const goodLogin = await fetch(remote + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: PWD }) });
      const cookie = (goodLogin.headers.get('set-cookie') || '').split(';')[0];
      check('口令正确 → 200 且下发会话 Cookie', goodLogin.status === 200 && /^t2a=/.test(cookie), cookie);
      check('会话 Cookie 带 HttpOnly 与 SameSite=Lax', /HttpOnly/i.test(goodLogin.headers.get('set-cookie') || '') && /SameSite=Lax/i.test(goodLogin.headers.get('set-cookie') || ''));

      const apiAuthed = await fetch(remote + '/api/requests?limit=3', { headers: { cookie } });
      const jj = await apiAuthed.json();
      check('带会话 Cookie 可访问 /api/requests', apiAuthed.status === 200 && Array.isArray(jj.rows));

      const shut = await fetch(remote + '/api/shutdown', { method: 'POST', headers: { cookie } });
      check('/api/shutdown 非回环 → 403（只允许本机）', shut.status === 403, shut.status);
    } else {
      console.log('  ！ 没有非回环网卡，跳过鉴权门用例');
    }

    {
      // 运行时不可达时的真实行为：SSE 头已发（200），流里给 upstream_error 帧 + [DONE]，审计记 upstream_error
      const r = await sseCollect(base + '/v1/chat/completions', {
        method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + KEY },
        body: JSON.stringify({ model: 'DeepSeek-V4-Pro', stream: true, max_tokens: 16, messages: [{ role: 'user', content: 'hi' }] }),
      });
      check('运行时不可达：chat 仍是 200 + SSE（不是 500）', r.status === 200);
      check('运行时不可达：流里给出 upstream_error 帧', /"type":"upstream_error"/.test(r.text), r.text.slice(0, 160));
      check('运行时不可达：流以 [DONE] 收尾', r.text.trim().endsWith('[DONE]'));
      const jr = await (await fetch(base + '/api/requests?limit=5')).json();
      const row = (jr.rows || [])[0] || {};
      check('运行时不可达：审计记 upstream_error', row.status === 'upstream_error', row.status);
      check('运行时不可达：审计带 agentType=chat', row.agentType === 'chat', row.agentType);
    }

    // ---------- 4.0.88：请求体超限 → 413（chat 路由按图片上限放宽，其它路由仍 8MB）----------
    {
      await stop(child);
      const PORT_D = await freePort();
      const s2 = await startServer(sandbox, PORT_D, { TRAE2API_IMAGE_MAX_MB: '1' });
      child = s2.child;
      check('限额测试实例能起来', s2.ok, s2.log().slice(-300));
      const b2 = 'http://127.0.0.1:' + s2.port;
      const big = 'x'.repeat(9 * 1024 * 1024);   // 9MB > 8MB 上的限额
      const r = await fetch(b2 + '/v1/chat/completions', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: 'DeepSeek-V4-Pro', messages: [{ role: 'user', content: big }] }),
      }).catch((e) => ({ status: 0, text: async () => String(e.message) }));
      const body = await r.text();
      check('超过上限 → 413（而不是 400 invalid json）', r.status === 413, { status: r.status, body: body.slice(0, 120) });
      check('413 文案说明上限与图片变量', /上限/.test(body) && /TRAE2API_IMAGE_MAX_MB/.test(body), body.slice(0, 160));
      const huge = 'x'.repeat(1 * 1024 * 1024);
      const okReq = await fetch(b2 + '/v1/chat/completions', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: 'DeepSeek-V4-Pro', max_tokens: 16, messages: [{ role: 'user', content: huge }] }),
      }).catch((e) => ({ status: 0 }));
      // 沙箱没有运行时：非流式会 502（upstream_error），关键是不能被 400/413 挡在门口
      check('1MB 请求体不再被拒（< 8MB 上限）', okReq.status !== 400 && okReq.status !== 413, okReq.status);
    }

    // 故障注入：chat（请求一开始就抛）
    await stop(child);
    const PORT_B = await freePort();
    s = await startServer(sandbox, PORT_B, { TRAE2API_FAULT_INJECT: 'chat' });
    child = s.child;
    check('注入实例（chat）能起来', s.ok, s.log().slice(-300));
    {
      const b = 'http://127.0.0.1:' + s.port;
      const r = await fetch(b + '/v1/chat/completions', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: 'DeepSeek-V4-Pro', messages: [{ role: 'user', content: 'hi' }] }),
      });
      const j = await r.json().catch(() => ({}));
      check('注入 chat：非流式返回 500', r.status === 500, r.status);
      check('注入 chat：错误体 type=internal_error（兜底应答）', (j.error || {}).type === 'internal_error', j);
      check('注入 chat：错误体含 fault-injection 摘要', /fault-injection/.test(JSON.stringify(j)));

      const st = await fetch(b + '/v1/chat/completions', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: 'DeepSeek-V4-Pro', stream: true, messages: [{ role: 'user', content: 'hi' }] }),
      });
      const text = await st.text();
      check('注入 chat：流式也在发头前失败 → 500 JSON（不是半截 SSE）', st.status === 500 && /"type":"internal_error"/.test(text), { status: st.status, text: text.slice(0, 160) });

      const jr = await (await fetch(b + '/api/requests?limit=10')).json();
      const errs = (jr.rows || []).filter((x) => x.status === 'internal_error');
      check('注入 chat：审计里留下 status=internal_error 的行', errs.length >= 2, (jr.rows || []).map((x) => x.status));
      check('注入 chat：审计带 kind 与 error 摘要', errs.every((x) => x.kind && /fault-injection/.test(String(x.error))), errs.map((x) => x.error));
    }

    // 故障注入：db-busy-once（上游库忙一次 → 网关应自动重试一次并成功）
    await stop(child);
    const PORT_E = await freePort();
    s = await startServer(sandbox, PORT_E, { TRAE2API_FAULT_INJECT: 'db-busy-once' });
    child = s.child;
    check('注入实例（db-busy-once）能起来', s.ok, s.log().slice(-300));
    {
      const b = 'http://127.0.0.1:' + s.port;
      const r = await fetch(b + '/v1/chat/completions', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: 'DeepSeek-V4-Pro', messages: [{ role: 'user', content: 'hi' }] }),
      }).catch((e) => ({ status: 0, text: async () => String(e.message) }));
      const body = await r.text();
      // 关键判据：库忙一次后**自动重试**，客户端拿到的是 200（而不是 502）
      check('库忙一次 → 自动重试后返回 200', r.status === 200, { status: r.status, body: body.slice(0, 200) });
      check('重试后的正文就是第二次的结果', /重试成功/.test(body), body.slice(0, 200));
      check('日志留下自动重试的痕迹', /\[upstream-db\]/.test(s.log()), s.log().slice(-400));
      check('日志里只重试一次（不是无脑循环）', (s.log().match(/\[upstream-db\]/g) || []).length === 1, s.log().slice(-400));
    }

    // 故障注入：db-busy-once + **流式**请求（4.5.24 补的盲区）
    // 背景：4.5.21 的重试条件含 `!res.headersSent`，而 stream 请求一开始就 beginSse() 发了 SSE 头，
    // 导致该重试对真实 DSH 流量（全是 stream）**从未生效**。这里用流式请求钉住它。
    await stop(child);
    const PORT_H = await freePort();
    s = await startServer(sandbox, PORT_H, { TRAE2API_FAULT_INJECT: 'db-busy-once' });
    child = s.child;
    check('注入实例（db-busy-once·流式）能起来', s.ok, s.log().slice(-300));
    {
      const b = 'http://127.0.0.1:' + s.port;
      const r = await fetch(b + '/v1/chat/completions', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: 'DeepSeek-V4-Pro', stream: true, messages: [{ role: 'user', content: 'hi' }] }),
      }).catch((e) => ({ status: 0, text: async () => String(e.message) }));
      const body = await r.text();
      const hasDone = /\[DONE\]/.test(body);
      check('流式 + 库忙一次 → 整体仍成功（200，不是错误帧收尾）', r.status === 200, { status: r.status, body: body.slice(0, 260) });
      check('流式 + 库忙一次 → 重试后的正文出现在流里', /重试成功/.test(body), body.slice(0, 260));
      check('流式 + 库忙一次 → 流正常收尾（有 [DONE]）', hasDone, body.slice(-160));
      check('流式 + 库忙一次 → 日志留下 [upstream-db] 重试痕迹', /\[upstream-db\]/.test(s.log()), s.log().slice(-400));
      check('流式 + 库忙一次 → 只重试一次', (s.log().match(/\[upstream-db\].*次重试/g) || []).length === 1, s.log().slice(-400));
      // 关键：指标必须 +1（旧 bug 下这里恒为 0）
      const md = await (await fetch(b + '/metrics')).text().catch(() => '');
      check('流式 + 库忙一次 → db_busy_retries_total ≥ 1', /trae2api_db_busy_retries_total (\d+)/.test(md) && Number((md.match(/trae2api_db_busy_retries_total (\d+)/) || [])[1]) >= 1, (md.match(/trae2api_db_busy_retries_total \d+/) || [''])[0]);
    }

    // 故障注入：db-busy-twice（前两次库忙、第三次成功）—— 4.5.30 新策略：多次退避重试
    await stop(child);
    const PORT_T = await freePort();
    s = await startServer(sandbox, PORT_T, { TRAE2API_FAULT_INJECT: 'db-busy-twice' });
    child = s.child;
    check('注入实例（db-busy-twice）能起来', s.ok, s.log().slice(-300));
    {
      const b = 'http://127.0.0.1:' + s.port;
      const r = await fetch(b + '/v1/chat/completions', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: 'DeepSeek-V4-Pro', messages: [{ role: 'user', content: 'hi' }] }),
      }).catch((e) => ({ status: 0, text: async () => String(e.message) }));
      const body = await r.text();
      check('库忙两次 → 重试两次后返回 200', r.status === 200, { status: r.status, body: body.slice(0, 200) });
      check('库忙两次 → 第三次的正文出现', /重试成功/.test(body), body.slice(0, 200));
      check('库忙两次 → 日志里有第 1 次、第 2 次重试', /第 1 次重试/.test(s.log()) && /第 2 次重试/.test(s.log()), s.log().slice(-500));
      const mdT = await (await fetch(b + '/metrics')).text().catch(() => '');
      check('库忙两次 → db_busy_retries_total ≥ 2', Number((mdT.match(/trae2api_db_busy_retries_total (\d+)/) || [])[1]) >= 2, (mdT.match(/trae2api_db_busy_retries_total \d+/) || [''])[0]);
    }

    // 故障注入：db-busy-after-thinking（先吐思考帧、再报库忙）
    // 判据：已经发出过 delta（思考），**不允许**重试——否则客户端会收到重复思考。
    await stop(child);
    const PORT_I = await freePort();
    s = await startServer(sandbox, PORT_I, { TRAE2API_FAULT_INJECT: 'db-busy-after-thinking' });
    child = s.child;
    check('注入实例（db-busy-after-thinking）能起来', s.ok, s.log().slice(-300));
    {
      const b = 'http://127.0.0.1:' + s.port;
      const r = await fetch(b + '/v1/chat/completions', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: 'DeepSeek-V4-Pro', stream: true, messages: [{ role: 'user', content: 'hi' }] }),
      }).catch((e) => ({ status: 0, text: async () => String(e.message) }));
      const body = await r.text();
      check('发过思考帧后库忙 → 不重试（日志无 [upstream-db] 重试行）', !/\[upstream-db\].*次重试/.test(s.log()), s.log().slice(-400));
      check('发过思考帧后库忙 → 思考帧确实发出去了', /思考片段-用于验证不重试/.test(body), body.slice(0, 300));
      check('发过思考帧后库忙 → 报错帧说明是库忙（不是静默失败）', /database is locked|数据库正忙/.test(body), body.slice(-300));
      const md2 = await (await fetch(b + '/metrics')).text().catch(() => '');
      check('发过思考帧后库忙 → 重试计数仍为 0', /trae2api_db_busy_retries_total 0/.test(md2), (md2.match(/trae2api_db_busy_retries_total \d+/) || [''])[0]);
    }

    // 故障注入：db-busy-slow-once + 总预算 100ms（首轮拖 300ms，已超预算 ⇒ 不许重试）
    // 4.5.30：旧版是「首轮耗时上限 TRAE2API_DB_RETRY_MAX_MS」，现已改成「总预算 TraE2API_DB_RETRY_BUDGET_MS」。
    await stop(child);
    const PORT_F = await freePort();
    s = await startServer(sandbox, PORT_F, { TRAE2API_FAULT_INJECT: 'db-busy-slow-once', TRAE2API_DB_RETRY_BUDGET_MS: '100' });
    child = s.child;
    check('注入实例（db-busy-slow-once）能起来', s.ok, s.log().slice(-300));
    {
      const b = 'http://127.0.0.1:' + s.port;
      const r = await fetch(b + '/v1/chat/completions', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: 'DeepSeek-V4-Pro', messages: [{ role: 'user', content: 'hi' }] }),
      }).catch((e) => ({ status: 0, text: async () => String(e.message) }));
      const body = await r.text();
      // 预算用完就不该重试：客户端拿到的是 502（而不是等第二轮），且日志写明为什么没重试
      check('预算用完 → 不重试，直接 502', r.status === 502, { status: r.status, body: body.slice(0, 160) });
      check('502 文案给的是库忙建议（不是 IPC）', /数据库正忙/.test(body) && !/IPC/.test(body), body.slice(0, 240));
      check('日志写明「不再重试」及原因', /不再重试/.test(s.log()) && /总预算/.test(s.log()), s.log().slice(-400));
      check('预算用完分支没有真的重试', !/\[upstream-db\].*次重试/.test(s.log()), s.log().slice(-400));
    }

    // 故障注入：echo-ok（固定正文，不碰上游）——校验流式与非流式的正文必须一致
    // 4.5.22 的真实缺陷：流式 + 不声明工具时，正文被「逐帧流出」+「收尾整段补发」发了两次。
    await stop(child);
    const PORT_G = await freePort();
    s = await startServer(sandbox, PORT_G, { TRAE2API_FAULT_INJECT: 'echo-ok' });
    child = s.child;
    check('注入实例（echo-ok）能起来', s.ok, s.log().slice(-300));
    {
      const b = 'http://127.0.0.1:' + s.port;
      const payload = (stream) => JSON.stringify({
        model: 'DeepSeek-V4-Pro', stream, max_tokens: 32,
        messages: [{ role: 'user', content: 'hi' }],
      });
      // ① 非流式：正文原样
      const rJson = await fetch(b + '/v1/chat/completions', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: payload(false),
      });
      const jJson = await rJson.json().catch(() => ({}));
      const jsonText = ((jJson.choices || [])[0] || {}).message?.content || '';
      check('echo-ok 非流式：正文就是固定内容', jsonText === '测试正文', jsonText);

      // ② 流式：把 delta.content 拼起来，必须与非流式【完全一致】
      const rSse = await fetch(b + '/v1/chat/completions', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: payload(true),
      });
      const sseRaw = await rSse.text();
      let sseText = '';
      for (const frame of sseRaw.split('\n\n')) {
        if (!frame.startsWith('data: ')) continue;
        const p = frame.slice(6).trim();
        if (p === '[DONE]') continue;
        try {
          const j = JSON.parse(p);
          const ch = (j.choices || [])[0];
          if (ch && ch.delta && ch.delta.content) sseText += ch.delta.content;
        } catch { /* 非 JSON 帧忽略 */ }
      }
      check('echo-ok 流式：拼出的正文与非流式完全一致（不重复）', sseText === jsonText, { 流式: sseText, 非流式: jsonText });
      check(
        'echo-ok 流式：正文长度等于固定内容长度（不是两倍）',
        sseText.length === '测试正文'.length,
        sseText.length,
      );
    }

    // 故障注入：stream（头已发出后抛 → 只能在流里报错）
    await stop(child);
    const PORT_C = await freePort();
    s = await startServer(sandbox, PORT_C, { TRAE2API_FAULT_INJECT: 'stream' });
    child = s.child;
    check('注入实例（stream）能起来', s.ok, s.log().slice(-300));
    {
      const b = 'http://127.0.0.1:' + s.port;
      const r = await sseCollect(b + '/v1/chat/completions', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: 'DeepSeek-V4-Pro', stream: true, messages: [{ role: 'user', content: 'hi' }] }),
      });
      check('注入 stream：HTTP 200（头已发出，不能再改状态码）', r.status === 200, r.status);
      check('注入 stream：流里有 internal_error 帧', /"type":"internal_error"/.test(r.text), r.text.slice(0, 200));
      check('注入 stream：流以 [DONE] 收尾', r.text.trim().endsWith('[DONE]'), r.text.slice(-80));
      const jr = await (await fetch(b + '/api/requests?limit=5')).json();
      const internal = (jr.rows || []).filter((x) => x.status === 'internal_error');
      check('注入 stream：审计记为 internal_error', internal.length >= 1, (jr.rows || []).map((x) => x.status));
    }
  } catch (e) {
    fail++;
    console.log('  ✗ 用例执行中断 → ' + String((e && e.message) || e));
  } finally {
    await stop(child);
    try { fs.rmSync(sandbox, { recursive: true, force: true }); } catch {}
  }

  console.log('\n合计 ' + (pass + fail) + ' 项：' + pass + ' 通过，' + fail + ' 失败');
  process.exit(fail ? 1 : 0);
})();
