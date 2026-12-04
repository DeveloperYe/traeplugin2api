// 平台加载自检（4.5.15）
// 判据：每个 lib/*.cjs 在「没有 Windows 专有环境变量」的情况下 require 都不能抛错。
// 由来：lib/creds.cjs 曾在模块加载阶段 `path.join(process.env.APPDATA, …)`，Linux 上 APPDATA 不存在
// ⇒ TypeError ⇒ server.cjs 顶层 require 它 ⇒ feat/linux 的网关根本起不来。
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = __dirname;
let pass = 0, fail = 0;
const check = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (extra === undefined ? '' : '  → ' + JSON.stringify(extra))); }
};

// 剥掉 Windows 专有环境变量后，用子进程逐个 require（子进程才拿得到干净 env）
const WIN_VARS = ['APPDATA', 'LOCALAPPDATA', 'USERPROFILE', 'windir', 'SystemRoot', 'ProgramFiles', 'HOMEDRIVE', 'HOMEPATH'];
const cleanEnv = { ...process.env };
for (const k of WIN_VARS) delete cleanEnv[k];
cleanEnv.TRAE2API_PLATFORM_PROBE = '1';

const libs = fs.readdirSync(path.join(ROOT, 'lib')).filter((f) => f.endsWith('.cjs')).sort();
const probe = `
const path = require('path');
const target = process.argv[1];
try { const m = require(target); process.stdout.write('OK:' + Object.keys(m).length); }
catch (e) { process.stdout.write('THROW:' + e.name + ':' + String(e.message).slice(0, 160)); }
`;
const bad = [];
for (const f of libs) {
  let out = '';
  try {
    out = execFileSync(process.execPath, ['-e', probe, path.join(ROOT, 'lib', f)], {
      encoding: 'utf8', env: cleanEnv, cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (e) {
    out = 'THROW:' + ((e && e.stderr) || (e && e.message) || 'spawn-fail').toString().slice(0, 160);
  }
  if (!/^OK:/.test(out)) bad.push('lib/' + f + ' → ' + out.trim());
}
check('全部 ' + libs.length + ' 个 lib 模块在没有 Windows 环境变量时都能加载', bad.length === 0, bad);

// creds 特有的行为：非 Windows 上必须给出明确错误（而不是 ENOENT/path TypeError）
{
  const script = `
const path = require('path');
const { Creds } = require(process.argv[1]);
const c = new Creds({ log: () => {} });
try { c._safeKey(true); process.stdout.write('NO_THROW'); }
catch (e) { process.stdout.write('THROW:' + e.message.slice(0, 160)); }
`;
  let out = '';
  try {
    out = execFileSync(process.execPath, ['-e', script, path.join(ROOT, 'lib', 'creds.cjs')], {
      encoding: 'utf8', env: cleanEnv, cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (e) {
    out = 'THROW:' + ((e && e.stderr) || (e && e.message) || '').toString().slice(0, 160);
  }
  // 在 Windows 上（有 APPDATA 时被剥掉 ⇒ 走不出 DPAPI 分支）也应给出可读错误，不许是 path TypeError
  check('creds 取 DPAPI key 失败时给出可读错误（不是 path TypeError）',
    !/path.*argument must be of type string/.test(out), out.trim());
}

console.log('\n合计 ' + (pass + fail) + ' 项：' + pass + ' 通过，' + fail + ' 失败');
process.exit(fail ? 1 : 0);
