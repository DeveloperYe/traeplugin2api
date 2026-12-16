// 配置写入原子性 + 损坏自动回退（4.0.89）
// 由来（第三轮审查）：saveConfig 原地覆盖 + loadConfig 解析失败直接抛错 ⇒ 写一半被杀会让网关起不来，
// 且没有任何自动回退 .bak 的逻辑。这里用临时目录把「写坏 → 回退」「彻底坏 → 报错留证」都钉住。
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');

let pass = 0, fail = 0;
const check = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (extra === undefined ? '' : '  → ' + JSON.stringify(extra))); }
};

// 沙箱：把 lib/ 下所有模块复制到 tmp/lib，并在 tmp/data 放配置。
// 注意：必须复制整个 lib/ —— trae.cjs 有本地依赖（如 stream-guard.cjs），
// 只复制单文件会报 Cannot find module（2026-12-16 踩过）。
function makeSandbox() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 't2a-cfg-'));
  fs.mkdirSync(path.join(tmp, 'lib'), { recursive: true });
  fs.mkdirSync(path.join(tmp, 'data'), { recursive: true });
  for (const f of fs.readdirSync(path.join(__dirname, 'lib'))) {
    if (f.endsWith('.cjs')) fs.copyFileSync(path.join(__dirname, 'lib', f), path.join(tmp, 'lib', f));
  }
  return tmp;
}
// 用子进程加载（因为 loadConfig 在 require 时就跑，且模块内 DATA 是常量）
function loadIn(sandbox) {
  const script = `
    const m = require(${JSON.stringify(path.join(sandbox, 'lib', 'trae.cjs'))});
    const svc = new m.TraeService({ aha: { addr: null }, creds: {}, log: () => {} });
    console.log('OK ' + JSON.stringify({ model: svc.cfg.default_model, marker: svc.cfg.__marker || null }));
  `;
  // 用 spawnSync 才能同时拿到 stdout 与 stderr（console.warn 走 stderr，execFileSync 不返回它）
  const r = spawnSync(process.execPath, ['-e', script], { encoding: 'utf8', cwd: sandbox });
  const out = String(r.stdout || '') + String(r.stderr || '');
  return { ok: r.status === 0, out, status: r.status };
}

const sb = makeSandbox();
const cfgFile = path.join(sb, 'data', 'config.json');
try {
  // ---------- 1) 正常路径 ----------
  fs.writeFileSync(cfgFile, JSON.stringify({ panel_password: 'x', default_model: 'ModelA', __marker: 'v1' }, null, 2));
  let r = loadIn(sb);
  check('正常配置能加载', r.ok && /"model":"ModelA"/.test(r.out), r.out.slice(0, 200));

  // ---------- 2) 写坏主文件 + 有 .bak → 自动回退 ----------
  fs.writeFileSync(cfgFile + '.bak', JSON.stringify({ panel_password: 'x', default_model: 'ModelB', __marker: 'bak' }, null, 2));
  fs.writeFileSync(cfgFile, '{"panel_password": "x", "default_model": "Trunc');   // 半截 JSON
  r = loadIn(sb);
  check('主文件损坏时从 .bak 恢复并继续启动', r.ok && /"model":"ModelB"/.test(r.out), r.out.slice(0, 240));
  check('恢复后主文件已是合法 JSON', (() => { try { return JSON.parse(fs.readFileSync(cfgFile, 'utf8')).default_model === 'ModelB'; } catch { return false; } })());
  check('恢复时留了 .corrupt-* 副本', fs.readdirSync(path.join(sb, 'data')).some((f) => f.startsWith('config.json.corrupt-')), fs.readdirSync(path.join(sb, 'data')));
  check('恢复告警写进了 stderr', /已从 \.bak 恢复/.test(r.out), r.out.slice(0, 240));

  // ---------- 3) 主文件坏 + .bak 也坏 → 抛错但留证 ----------
  fs.writeFileSync(cfgFile + '.bak', 'not json at all');
  fs.writeFileSync(cfgFile, '{"broken":');
  const before = fs.readdirSync(path.join(sb, 'data')).length;
  r = loadIn(sb);
  check('两者都坏时进程报错退出', !r.ok, r.status);
  check('报错信息提示坏文件位置', /\.corrupt-/.test(r.out), r.out.slice(0, 240));
  check('又留了一份 .corrupt 副本', fs.readdirSync(path.join(sb, 'data')).length > before);

  // ---------- 4) 原子写：不产生半截主文件，且不残留 .tmp ----------
  fs.writeFileSync(cfgFile + '.bak', JSON.stringify({ default_model: 'ModelC' }, null, 2));
  fs.writeFileSync(cfgFile, JSON.stringify({ default_model: 'ModelC' }, null, 2));
  const src = fs.readFileSync(path.join(__dirname, 'lib', 'trae.cjs'), 'utf8');
  check('saveConfig 用 tmp + rename（源码断言）', /const tmp = CONFIG_FILE \+ '\.tmp'/.test(src) && /fs\.renameSync\(tmp, CONFIG_FILE\)/.test(src));
  check('server.cjs 的 saveConfig 也是 tmp + rename', (() => {
    const s = fs.readFileSync(path.join(__dirname, 'server.cjs'), 'utf8');
    return /const tmp = file \+ '\.tmp'/.test(s) && /fs\.renameSync\(tmp, file\)/.test(s);
  })());
  // 真实写一次：改 device_id 会触发 saveConfig(merged)
  fs.unlinkSync(cfgFile);
  r = loadIn(sb);
  check('缺配置时自动生成并落盘', r.ok && fs.existsSync(cfgFile));
  check('落盘后没有 .tmp 残留', !fs.existsSync(cfgFile + '.tmp'));

  // ---------- 5) JSONC 容错仍然有效 ----------
  fs.writeFileSync(cfgFile, '{\n  // 注释\n  "default_model": "ModelD",\n}\n');
  r = loadIn(sb);
  check('JSONC（注释+尾逗号）仍能加载', r.ok && /"model":"ModelD"/.test(r.out), r.out.slice(0, 200));
  check('JSONC 分支不打 .bak 恢复告警', !/已从 \.bak 恢复/.test(r.out));
} finally {
  try { fs.rmSync(sb, { recursive: true, force: true }); } catch {}
}


// ---------- 6) 首启默认 = config.example.json 模板（4.0.90）----------
{
  const { stripJsonc } = require('./lib/trae.cjs');
  const serverSrc = fs.readFileSync(path.join(__dirname, 'server.cjs'), 'utf8');
  const boot = serverSrc.slice(serverSrc.indexOf('function ensureConfig()'), serverSrc.indexOf('// ---------------- 启动前置校验'));
  check('首启读 config.example.json 当模板', boot.includes("config.example.json") && /JSON\.parse\(stripJsonc\(/.test(boot));
  check('首启不再手写 agent_type 默认值', !/agent_type:\s*'builder'/.test(boot));
  check('首启删掉没人读的 port/host 死键', !/cfg\.port = PORT/.test(boot) && !/cfg\.host = HOST/.test(boot));
  const ex = JSON.parse(stripJsonc(fs.readFileSync(path.join(__dirname, 'config.example.json'), 'utf8')));
  check('示例配置的 agent 默认是 chat（与面板/文档一致）', ex.agent_type === 'chat' && ex.default_agent_type === 'chat', [ex.agent_type, ex.default_agent_type]);
  check('示例配置的 call_format 默认是 fence', ex.call_format === 'fence', ex.call_format);
  check('示例配置写明了 default_model', typeof ex.default_model === 'string' && ex.default_model.length > 0, ex.default_model);
  check('示例配置覆盖核心键（限流/超时/保活/思考上下文）', ['rate_limit_per_min', 'max_concurrent', 'idle_timeout_ms', 'stream_keepalive_ms', 'reasoning_context'].every((k) => k in ex));
  // 真跑一次首启：沙箱里放 server.cjs + lib + public + 示例配置，不建 data/
  const sb2 = fs.mkdtempSync(path.join(os.tmpdir(), "t2a-boot-"));
  try {
    for (const x of ['server.cjs', 'config.example.json']) fs.copyFileSync(path.join(__dirname, x), path.join(sb2, x));
    for (const d of ['lib', 'public']) {
      fs.mkdirSync(path.join(sb2, d), { recursive: true });
      for (const x of fs.readdirSync(path.join(__dirname, d))) {
        const src = path.join(__dirname, d, x);
        if (fs.statSync(src).isFile()) fs.copyFileSync(src, path.join(sb2, d, x));
      }
    }
    const { spawnSync: sp } = require('child_process');
    // 只让 ensureConfig 跑完就退出：用 TRAE2API_BOOT_CHECK_ONLY 会污染生产代码，改用短超时 + 事后读文件
    const child = require('child_process').spawn(process.execPath, ['server.cjs'], {
      cwd: sb2, env: { ...process.env, PORT: '0', TRAE2API_WARMUP: '0', APPDATA: path.join(sb2, 'appdata'), LOCALAPPDATA: path.join(sb2, 'ld') },
      stdio: 'ignore',
    });
    const cfgPath2 = path.join(sb2, 'data', 'config.json');
    const until = Date.now() + 20000;
    while (Date.now() < until && !fs.existsSync(cfgPath2)) { try { require('child_process').execFileSync(process.execPath, ['-e', 'setTimeout(()=>{},30)']); } catch {} }
    try { child.kill(); } catch {}
    check('首启真的生成了 data/config.json', fs.existsSync(cfgPath2));
    if (fs.existsSync(cfgPath2)) {
      const c = JSON.parse(fs.readFileSync(cfgPath2, 'utf8'));
      check('首启 agent_type = chat', c.agent_type === 'chat' && c.default_agent_type === 'chat', [c.agent_type, c.default_agent_type]);
      check('首启 call_format = fence', c.call_format === 'fence', c.call_format);
      check('首启写明 default_model', c.default_model === ex.default_model, c.default_model);
      check('首启随机口令 16 位且 api_key 同值', String(c.panel_password || '').length === 16 && c.api_key === c.panel_password);
      // ensureConfig 删掉 device_id，紧接着 loadConfig 会补一个（14 位数字串）——两者都算对
      check('device_id 由 loadConfig 生成（不是模板带进来的）', !('device_id' in c) || /^\d{13,14}$/.test(String(c.device_id)), c.device_id);
      check('首启不写 port/host 死键', !('port' in c) && !('host' in c));
      check('首启键数 ≥ 50（模板已带上保护项）', Object.keys(c).length >= 50, Object.keys(c).length);
    }
  } finally {
    try { fs.rmSync(sb2, { recursive: true, force: true }); } catch {}
  }
}
console.log('\n合计 ' + (pass + fail) + ' 项：' + pass + ' 通过，' + fail + ' 失败');
process.exit(fail ? 1 : 0);
