// 4.5.17：给 lib/creds.cjs 的纯判据补测试。**两端都跑**（不是"仅 Windows"那类，别误标）。
//   · resolveUserDirs：按平台选 VS Code 用户目录（4.5.15 那次"Linux 起不来"的判据本身）
//   · aclPrincipals / aclPrincipalNames：ACL 主体清单的结构（必须含当前用户 + 两个内置 SID）
//
// 注意：resolveUserDirs 内部用 path.join（宿主语义），所以在 Windows 上注入 platform:'linux'
// 拿到的仍是反斜杠。断言按「路径分段」比，不按分隔符比 —— 这样测试在两端都能跑。
const assert = require('assert');
const path = require('path');
const { resolveUserDirs, aclPrincipals, aclPrincipalNames } = require('./lib/creds.cjs');

let n = 0, fail = 0;
const t = (name, fn) => {
  n++;
  try { fn(); console.log('  ✓ ' + name); }
  catch (e) { fail++; console.log('  ✗ ' + name + '  →  ' + e.message); }
};

// 归一化：把分隔符统一成 /，便于跨平台断言
const seg = (p) => String(p).replace(/\\/g, '/');

// ---------- resolveUserDirs ----------
t('Windows + APPDATA：直接用 APPDATA', () => {
  const r = resolveUserDirs({ env: { APPDATA: 'C:\\Users\\a\\AppData\\Roaming' }, platform: 'win32', home: 'C:\\Users\\a' });
  assert.strictEqual(r.appData, 'C:\\Users\\a\\AppData\\Roaming');
  assert.ok(seg(r.db).endsWith('Code/User/globalStorage/state.vscdb'), r.db);
  assert.ok(seg(r.localState).endsWith('Code/Local State'), r.localState);
});

t('Windows 无 APPDATA：兜底到 <home>/AppData/Roaming（不是 undefined）', () => {
  const r = resolveUserDirs({ env: {}, platform: 'win32', home: 'C:\\Users\\a' });
  assert.ok(seg(r.appData).endsWith('Users/a/AppData/Roaming'), r.appData);
});

t('Linux 无 APPDATA：兜底到 <home>/.config（这是 4.5.15 修的那条）', () => {
  const r = resolveUserDirs({ env: {}, platform: 'linux', home: '/home/a' });
  assert.ok(seg(r.appData).endsWith('/home/a/.config'), r.appData);
  assert.ok(!seg(r.appData).includes('AppData'), 'Linux 不该走 Windows 的 AppData：' + r.appData);
  assert.ok(seg(r.db).includes('.config'), r.db);
});

t('darwin 无 APPDATA：同样走 ~/.config（不当成 Windows）', () => {
  const r = resolveUserDirs({ env: {}, platform: 'darwin', home: '/Users/a' });
  assert.ok(seg(r.appData).endsWith('/Users/a/.config'), r.appData);
});

t('Linux 有 APPDATA（少见但要尊重）：仍然优先用 APPDATA', () => {
  const r = resolveUserDirs({ env: { APPDATA: '/custom/data' }, platform: 'linux', home: '/home/a' });
  assert.strictEqual(r.appData, '/custom/data');
});

t('任何平台都不会返回 undefined / 空路径（这正是当初崩的原因）', () => {
  for (const platform of ['win32', 'linux', 'darwin']) {
    const r = resolveUserDirs({ env: {}, platform, home: '/h' });
    assert.ok(typeof r.appData === 'string' && r.appData.length > 0, platform + ' appData → ' + r.appData);
    assert.ok(typeof r.db === 'string' && r.db.length > 0, platform + ' db → ' + r.db);
    assert.ok(typeof r.localState === 'string' && r.localState.length > 0, platform + ' localState → ' + r.localState);
  }
});

t('HOME 为空字符串时也只返回字符串或 null（不抛、不出现 "undefined" 字样）', () => {
  const r = resolveUserDirs({ env: {}, platform: 'linux', home: '' });
  assert.ok(r.appData === null || typeof r.appData === 'string', String(r.appData));
  assert.ok(!String(r.appData).includes('undefined'), String(r.appData));
});

t('db 与 localState 都在 appData 之下（同一个 VS Code 目录）', () => {
  const r = resolveUserDirs({ env: { APPDATA: '/x' }, platform: 'linux', home: '/h' });
  assert.ok(seg(r.db).startsWith('/x/'), r.db);
  assert.ok(seg(r.localState).startsWith('/x/'), r.localState);
});

// ---------- aclPrincipals / aclPrincipalNames ----------
t('含 SYSTEM 与 Administrators（SID 表达，避免非英文 Windows 名称差异）', () => {
  const p = aclPrincipals();
  assert.ok(p.includes('*S-1-5-18:F'), p.join(','));
  assert.ok(p.includes('*S-1-5-32-544:F'), p.join(','));
});

t('当前用户必须在内（否则进程把自己锁在外面）', () => {
  const p = aclPrincipals();
  assert.ok(p.length >= 3, '主体清单至少 3 项：' + p.join(','));
  const userEntry = p.find((x) => x !== '*S-1-5-18:F' && x !== '*S-1-5-32-544:F' && !x.includes('\\'));
  assert.ok(userEntry && userEntry.endsWith(':F'), '没找到当前用户项：' + p.join(','));
});

t('aclPrincipalNames 去掉 :F（它给 icacls /remove:d 用）', () => {
  const names = aclPrincipalNames();
  assert.ok(names.length >= 2, names.join(','));
  assert.ok(names.every((x) => !x.endsWith(':F')), names.join(','));
});

t('两项清单一一对应、顺序一致', () => {
  const p = aclPrincipals();
  const nms = aclPrincipalNames();
  assert.strictEqual(p.length, nms.length);
  p.forEach((x, i) => assert.strictEqual(x.replace(/:F$/, ''), nms[i]));
});

console.log(`\n合计 ${n - fail}/${n} 通过`);
process.exit(fail ? 1 : 0);
