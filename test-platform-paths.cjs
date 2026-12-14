// 跨平台路径与依赖的回归测试（feat/linux 分支的核心保障）
// 目标：Linux 侧逻辑可验证，同时确保 Windows 现有行为完全不回归。
//
// 4.5.15 重写要点：原来直接依赖**本机真实运行时**（TRAE2API_AHA_DIR 默认指向 ~/.marscode/…），
// 于是「Linux 候选里应有 prebuild/linux/x64」这类断言在没有 linux prebuild 的机器上必然红，
// 在 WSL 里整份测试也红。现在改成**自建临时运行时 fixture**（prebuild 布局 + 一个空 .node），
// 断言的是 addonCandidates 的**逻辑**，与机器上装没装运行时无关。
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const os = require('os');

// ---------- fixture：假的运行时根（<root>/server-main/aha 与 <root>/aiserver/prebuild/…）----------
const FIX = fs.mkdtempSync(path.join(os.tmpdir(), 't2a-rt-'));
const AHA_DIR = path.join(FIX, 'server-main', 'aha');
const SERVER_DIR = path.join(FIX, 'aiserver');
fs.mkdirSync(AHA_DIR, { recursive: true });
for (const rel of [
  ['linux', 'x64', 'gnu'],
  ['linux', 'arm64', 'gnu'],
  ['win32', 'x64', 'msvc'],
]) {
  const dir = path.join(SERVER_DIR, 'prebuild', rel[0], rel[1], 'node', rel[2]);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'addon.node'), '');      // findAddon 只查存在性，空文件足够
}

// aha.cjs 在加载时读这些环境变量，必须先设好（module 级别常量）
process.env.TRAE2API_AHA_DIR = AHA_DIR;
const aha = require('./lib/aha.cjs');

let n = 0, fail = 0;
const t = (name, fn) => {
  n++;
  try { fn(); console.log('  ✓ ' + name); }
  catch (e) { fail++; console.log('  ✗ ' + name + '  →  ' + e.message); }
};

// ---------- 1) zmq addon 候选路径（平台感知） ----------
t('显式路径与 TRAE2API_AHA_ADDON 排在最前', () => {
  const c1 = aha.addonCandidates('/explicit/addon.node', 'linux', 'x64');
  assert.strictEqual(c1[0], '/explicit/addon.node');
  process.env.TRAE2API_AHA_ADDON = '/env/addon.node';
  const c2 = aha.addonCandidates(null, 'linux', 'x64');
  assert.strictEqual(c2[0], '/env/addon.node');
  delete process.env.TRAE2API_AHA_ADDON;
});

t('Linux 候选里出现 linux/x64 的 prebuild 布局', () => {
  const c = aha.addonCandidates(null, 'linux', 'x64');
  assert.ok(c.some((p) => p.includes(path.join('prebuild', 'linux', 'x64', 'node'))), '缺少 prebuild/linux/x64/node');
});

t('Linux 与 Windows 候选不会互相污染', () => {
  const lin = aha.addonCandidates(null, 'linux', 'x64').join('\n');
  const win = aha.addonCandidates(null, 'win32', 'x64').join('\n');
  assert.ok(!lin.includes('win32'), 'Linux 候选里不该出现 win32');
  assert.ok(!win.includes(path.join('prebuild', 'linux')), 'Windows 候选里不该出现 linux prebuild');
});

t('arm64 架构单独成路径', () => {
  const c = aha.addonCandidates(null, 'linux', 'arm64');
  assert.ok(c.some((p) => p.includes(path.join('prebuild', 'linux', 'arm64', 'node'))));
});

t('本机（当前平台）能真的找到 addon', () => {
  const p = aha.findAddon();
  assert.ok(fs.existsSync(p), 'findAddon 返回的路径不存在: ' + p);
  assert.ok(p.startsWith(FIX), '应命中 fixture 里的 addon，实际: ' + p);
  console.log('      → ' + p.replace(FIX, '<fixture>'));
});

t('运行时根下直接放 <platform>-<arch>.node 也能被认（VSIX 布局）', () => {
  const direct = path.join(SERVER_DIR, 'zmq.' + process.platform + '-' + process.arch + '.node');
  fs.writeFileSync(direct, '');
  try {
    const c = aha.addonCandidates(null, process.platform, process.arch);
    assert.ok(c.includes(direct), '应包含 ' + direct);
  } finally {
    try { fs.unlinkSync(direct); } catch {}
  }
});

// 说明：'没有任何 addon 时报错要提 TRAE2API_AHA_ADDON' 这条**已由 test-addon-resolve.cjs ④ 覆盖**
//（它在子进程里隔离 HOME/AHA_DIR 后真调 findAddon，比在这里断言文案字符串更硬）。此处不重复。

// ---------- 2) 凭据模块：任何平台都能加载，不再因 %APPDATA% 缺失而崩 ----------
t('creds.cjs 在本机能加载并给出状态', () => {
  const { Creds } = require('./lib/creds.cjs');
  const c = new Creds({ log: () => {} });
  const st = c.status();
  assert.ok(typeof st === 'object' && 'hasCreds' in st);
});

t('非 Windows 平台没有 DPAPI 时给出可读错误', () => {
  const { Creds } = require('./lib/creds.cjs');
  const c = new Creds({ log: () => {} });
  if (process.platform === 'win32') {
    // Windows 上走真实 DPAPI，这里只验证方法存在且能调用不抛未定义错误
    assert.strictEqual(typeof c._safeKey, 'function');
  } else {
    assert.throws(() => c._safeKey(true), /DPAPI/);
  }
});

// ---------- 3) 浏览器探测：Windows 命中 msedge，Linux 走 chromium 清单 ----------
t('浏览器探测在当前平台返回可读路径', () => {
  const { pickBrowser } = require('./lib/cdp.cjs');
  const p = pickBrowser();
  assert.ok(typeof p === 'string' && p.length > 0, 'pickBrowser 返回空');
  if (process.platform === 'win32') assert.ok(/msedge|chrome/i.test(p), 'Windows 上应命中 Edge/Chrome: ' + p);
  console.log('      → ' + p + (fs.existsSync(p) ? ' (存在)' : ' (不存在，仅提示用)'));
});

// ---------- 收尾：清掉 fixture ----------
try { fs.rmSync(FIX, { recursive: true, force: true }); } catch {}

console.log(`\n合计 ${n - fail}/${n} 通过`);
process.exit(fail ? 1 : 0);
