// 「哪些测试该跑」的判据（4.5.6）
const { isRunnableTest, pickRunnable } = require('./tools/test-files.cjs');

let pass = 0, fail = 0;
const check = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (extra === undefined ? '' : '  → ' + JSON.stringify(extra))); }
};

// ---------- 名字不再参与判断（两次误伤的反面）----------
check('test-keepalive.cjs 必须进全量（名字含 live 不再误伤）', isRunnableTest('test-keepalive.cjs', '// 纯函数单测') === true);
check('test-e2e-parse.cjs 这类名字也照跑（只看内容标记）', isRunnableTest('test-e2e-parse.cjs', '// 纯函数') === true);
check('test-standalone-live-probe.cjs 也不因名字被排除', isRunnableTest('test-standalone-live-probe.cjs', '') === true);

// ---------- 内容标记才是判据 ----------
check('头部有 @needs-runtime → 跳过', isRunnableTest('test-live.cjs', '// @needs-runtime：需要网关在跑\n') === false);
check('标记多行注释里也认', isRunnableTest('test-x.cjs', '/*\n * 端到端\n * @needs-runtime\n */\n') === false);
check('正文深处的 @needs-runtime 不算（只看前 600 字符）', isRunnableTest('test-x.cjs', 'x'.repeat(700) + '@needs-runtime') === true);

// ---------- 非测试文件一律不算 ----------
check('lib/x.cjs 不是测试', isRunnableTest('lib/x.cjs', '') === false);
check('server.cjs 不是测试', isRunnableTest('server.cjs', '') === false);
check('空名字不炸', isRunnableTest('', '') === false && isRunnableTest(null, null) === false);

// ---------- 4.5.15：@windows-only（只在 Windows 有意义，非 Windows 显式跳过）----------
check('@windows-only 在 Windows 上进全量', isRunnableTest('test-acl.cjs', '// @windows-only：用 icacls', 'win32') === true);
check('@windows-only 在 Linux 上跳过', isRunnableTest('test-acl.cjs', '// @windows-only：用 icacls', 'linux') === false);
check('@windows-only 在 darwin 上也跳过', isRunnableTest('test-acl.cjs', '// @windows-only', 'darwin') === false);
check('没写 @windows-only 的照旧跑（宁可红，不许悄悄不跑）', isRunnableTest('test-a.cjs', '// 普通', 'linux') === true);
check('@needs-runtime 优先于 @windows-only（两者都写 → 谁都跳过）',
  isRunnableTest('test-x.cjs', '// @needs-runtime\n// @windows-only', 'win32') === false);

// ---------- pickRunnable ----------
{
  const files = [
    { name: 'test-a.cjs', head: '// 普通' },
    { name: 'test-b.cjs', head: '// @needs-runtime' },
    { name: 'test-c.cjs', head: '' },
    { name: 'lib/d.cjs', head: '' },
  ];
  const picked = pickRunnable(files);
  check('pickRunnable 只挑普通测试', JSON.stringify(picked) === JSON.stringify(['test-a.cjs', 'test-c.cjs']), picked);
  check('pickRunnable 对非数组安全', JSON.stringify(pickRunnable(null)) === '[]' && JSON.stringify(pickRunnable(undefined)) === '[]');
}

// ---------- 真实仓库现状：不该再有「纯函数单测被漏掉」----------
{
  const fs = require('fs');
  const path = require('path');
  const ROOT = __dirname;      // 不依赖 cwd：从别的目录启动这个测试也必须成立（4.5.6 修）
  const all = fs.readdirSync(ROOT).filter((f) => /^test-.*\.cjs$/.test(f));
  const heads = new Map(all.map((f) => [f, fs.readFileSync(path.join(ROOT, f), 'utf8').slice(0, 600)]));
  const skipped = all.filter((f) => !isRunnableTest(f, heads.get(f)));
  // 4.5.15：跳过原因要分类，不能混成一个数 —— @windows-only 在 Linux 上跳过是设计，@needs-runtime 是另一回事
  const winOnly = all.filter((f) => !isRunnableTest(f, heads.get(f), 'linux') && isRunnableTest(f, heads.get(f), 'win32'));
  const runtimeOnly = all.filter((f) => !isRunnableTest(f, heads.get(f), 'win32') && !isRunnableTest(f, heads.get(f), 'linux'));
  check('带 @needs-runtime 的测试 ≤ 2 个', runtimeOnly.length <= 2, runtimeOnly);
  check('@windows-only 的测试 ≤ 3 个（克制，且必须显式）', winOnly.length <= 3, winOnly);
  check('当前平台的跳过数 = @needs-runtime + （非 Windows 时的 @windows-only）',
    skipped.length === runtimeOnly.length + (process.platform === 'win32' ? 0 : winOnly.length),
    { skipped, runtimeOnly, winOnly, platform: process.platform });
  check('测试文件总数 > 50', all.length > 50, all.length);

  // 4.5.17：@windows-only 只能标在**真的用了 Windows 专属能力**的测试上。
  // 由来：test-creds-pure.cjs 的注释里写了字面量 `@windows-only`（本意是"我不是那类"），
  // 结果被内容标记误判成"仅 Windows"，Linux 上静默少跑 12 例。这里加一条防误标。
  const WIN_API = /icacls|powershell|pwsh\b|Win32_|schtasks|taskkill|USERPROFILE|APPDATA|USERDOMAIN/i;
  const mislabeled = winOnly.filter((f) => !WIN_API.test(fs.readFileSync(path.join(ROOT, f), 'utf8')));
  check('@windows-only 的测试必须真的用到 Windows 专属能力（防误标）', mislabeled.length === 0, mislabeled);
}

console.log('\n合计 ' + (pass + fail) + ' 项：' + pass + ' 通过，' + fail + ' 失败');
process.exit(fail ? 1 : 0);
