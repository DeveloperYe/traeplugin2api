// 面板新增设置键的校验（lib/settings-schema.cjs）+ 面板接线
// 4.5.7：把 cwd 固定到本测试所在目录 —— 这些测试用相对路径读 server.cjs / README.md 等仓库文件，
// 以前只在「从仓库根启动」时才对；现在从任何目录启动结果都一样。
process.chdir(__dirname);
const fs = require('fs');
const { applySettings, viewOf, parseAliases } = require('./lib/settings-schema.cjs');

let pass = 0, fail = 0;
const check = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (extra === undefined ? '' : '  → ' + JSON.stringify(extra))); }
};

// ---------- 合法值 ----------
{
  const cfg = {};
  const r = applySettings(cfg, {
    call_format: 'fence', call_position: 'anywhere', call_position_retry: 2,
    undeclared_tool_mode: 'strip', undeclared_tool_retries: 3,
    rate_limit_per_min: 120, max_concurrent: 16,
    tool_aliases: { '写文件': 'write_file' },
  });
  check('合法值全部被接受', r.errors.length === 0 && r.applied.length === 8, r);
  check('fence 写入 cfg', cfg.call_format === 'fence');
  check('anywhere 写入 cfg', cfg.call_position === 'anywhere');
  check('retry 数字写入 cfg', cfg.call_position_retry === 2);
  check('strip 写入 cfg', cfg.undeclared_tool_mode === 'strip');
  check('未声明 retry 写入 cfg', cfg.undeclared_tool_retries === 3);
  check('别名写入 cfg', cfg.tool_aliases['写文件'] === 'write_file');
  check('限流写入 cfg', cfg.rate_limit_per_min === 120 && cfg.max_concurrent === 16);
}

// ---------- 大小写归一 ----------
{
  const cfg = {};
  applySettings(cfg, { call_format: 'FENCE', call_position: 'LINE-START', undeclared_tool_mode: 'Feedback' });
  check('枚举值大小写不敏感', cfg.call_format === 'fence' && cfg.call_position === 'line-start' && cfg.undeclared_tool_mode === 'feedback');
}

// ---------- 白名单与边界：按字面量测（4.5.9）----------
// 之前只测了「非法值被拒」，白名单里删掉一个合法值 / 把上界放宽，测试都不会红。
{
  // call_format 两个合法值都要被接受（正文用 fence 还是裸 CALL 由它决定）
  {
    const cfg = {};
    const r1 = applySettings(cfg, { call_format: 'fence' });
    const r2 = applySettings(cfg, { call_format: 'raw' });
    check('call_format 两个合法值都被接受（fence / raw）',
      r1.errors.length === 0 && r2.errors.length === 0 && cfg.call_format === 'raw', { r1, r2, cfg });
  }
  // max_concurrent 上界：64 收、65 拒
  {
    const okCfg = {};
    const okR = applySettings(okCfg, { max_concurrent: 64 });
    const badCfg = {};
    const badR = applySettings(badCfg, { max_concurrent: 65 });
    check('max_concurrent 边界：64 接受', okR.errors.length === 0 && okCfg.max_concurrent === 64, okR);
    check('max_concurrent 边界：65 拒绝', badR.errors.length === 1 && badCfg.max_concurrent === undefined, badR);
  }
  // tool_aliases 条数上界：100 收、101 拒
  {
    const mk = (n) => Object.fromEntries(Array.from({ length: n }, (_, i) => ['k' + i, 'v' + i]));
    const okCfg = {};
    const okR = applySettings(okCfg, { tool_aliases: mk(100) });
    const badCfg = {};
    const badR = applySettings(badCfg, { tool_aliases: mk(101) });
    check('tool_aliases 边界：100 条接受', okR.errors.length === 0 && Object.keys(okCfg.tool_aliases).length === 100, okR);
    check('tool_aliases 边界：101 条拒绝', badR.errors.length === 1 && badR.errors[0].key === 'tool_aliases', badR);
  }
  // 其余三个枚举白名单也逐个字面量验一遍
  check('call_position 两个合法值都被接受', (() => {
    const c1 = {}, c2 = {};
    return applySettings(c1, { call_position: 'line-start' }).errors.length === 0 &&
      applySettings(c2, { call_position: 'anywhere' }).errors.length === 0 && c2.call_position === 'anywhere';
  })());
  check('undeclared_tool_mode 三个合法值都被接受', ['feedback', 'strip', 'passthrough'].every((v) => {
    const c = {};
    return applySettings(c, { undeclared_tool_mode: v }).errors.length === 0 && c.undeclared_tool_mode === v;
  }));
}

// ---------- 非法值：必须拒绝且不写入 ----------
const bad = [
  ['call_format', 'yaml', 'call_format 只能是 fence 或 raw'],
  ['call_position', 'middle', 'call_position 只能是 line-start 或 anywhere'],
  ['call_position_retry', 9, '0-3'],
  ['call_position_retry', -1, '0-3'],
  ['call_position_retry', 1.5, '0-3'],
  ['undeclared_tool_mode', 'ignore', 'feedback / strip / passthrough'],
  ['undeclared_tool_retries', 5, '0-3'],
  ['rate_limit_per_min', -5, '0-10000'],
  ['rate_limit_per_min', 999999, '0-10000'],
  ['max_concurrent', 999, '0-64'],
  ['tool_aliases', 'not json', 'JSON 对象'],
  ['tool_aliases', [1, 2], 'JSON 对象'],
  ['tool_aliases', { a: 123 }, '值必须是字符串'],
  ['tool_aliases', { '': 'x' }, '键不能为空'],
];
for (const [k, v, hint] of bad) {
  const cfg = {};
  const r = applySettings(cfg, { [k]: v });
  check('拒绝 ' + k + '=' + JSON.stringify(v), r.errors.length === 1 && r.errors[0].key === k && r.errors[0].message.includes(hint), r.errors);
  check('  且没写进 cfg（' + k + '）', cfg[k] === undefined);
}

// ---------- 未提交的键不动 ----------
{
  const cfg = { call_format: 'raw', rate_limit_per_min: 60 };
  applySettings(cfg, { max_concurrent: 4 });
  check('未提交的键保持原值（call_format/rate_limit_per_min）', cfg.call_format === 'raw' && cfg.rate_limit_per_min === 60);
  check('提交的键被更新（max_concurrent）', cfg.max_concurrent === 4);
}

// ---------- 别名字符串形态（面板 textarea） ----------
{
  const r1 = parseAliases('{"写文件":"write_file"}');
  check('别名接受 JSON 字符串', r1.value && r1.value['写文件'] === 'write_file');
  const r2 = parseAliases('   ');
  check('别名空串 = 空对象', r2.value && Object.keys(r2.value).length === 0);
  const r3 = parseAliases('{"a":"b","a2":"c"}');
  check('别名多键', Object.keys(r3.value).length === 2);
  const tooLong = {};
  for (let i = 0; i < 101; i++) tooLong['k' + i] = 'v';
  check('别名超过 100 条被拒', !!parseAliases(tooLong).error);
  check('别名超长键被拒', !!parseAliases({ ['x'.repeat(70)]: 'v' }).error);
}

// ---------- viewOf 默认值 ----------
{
  const v = viewOf({});
  check('viewOf 缺省 call_format=fence', v.call_format === 'fence');
  check('viewOf 缺省 call_position=line-start', v.call_position === 'line-start');
  check('viewOf 缺省 retry=1', v.call_position_retry === 1 && v.undeclared_tool_retries === 1);
  check('viewOf 缺省 undeclared=feedback', v.undeclared_tool_mode === 'feedback');
  check('viewOf 缺省限流 0（不限）', v.rate_limit_per_min === 0 && v.max_concurrent === 0);
  check('viewOf 别名默认空对象', typeof v.tool_aliases === 'object' && Object.keys(v.tool_aliases).length === 0);
  const v2 = viewOf({ call_format: 'raw', rate_limit_per_min: 30 });
  check('viewOf 读配置值', v2.call_format === 'raw' && v2.rate_limit_per_min === 30);
}

// ---------- 面板 HTML 接线 ----------
{
  const h = fs.readFileSync('public/index.html', 'utf8');
  const ids = ['set-callformat', 'set-callpos', 'set-callposretry', 'set-undmode', 'set-undretry', 'set-rpm', 'set-conc', 'set-aliases'];
  check('面板有全部 8 个字段', ids.every((i) => h.includes('id="' + i + '"')), ids.filter((i) => !h.includes('id="' + i + '"')));
  check('面板用三列网格（.grid3）', h.includes('class="grid3"'));
  check('别名 textarea 跨整行', h.includes('class="field span-all"'));
  const sec = h.slice(h.indexOf('id="tab-settings"'), h.indexOf('<!-- ============ 日志'));
  check('新卡片占满整行（.card.wide）', h.includes('class="card wide"'));
  check('设置页 div 配平', (sec.match(/<div\b/g) || []).length === (sec.match(/<\/div>/g) || []).length);
  check('保存时提交 call_format', h.includes("call_format: $('set-callformat')?.value"));
  check('载入时填充 call_format', h.includes("$('set-callformat').value = d.call_format"));
  check('别名以 JSON 字符串提交', h.includes("tool_aliases: ($('set-aliases')?.value || '').trim()"));
}

// ---------- server 侧接线 ----------
{
  const s2 = fs.readFileSync('server.cjs', 'utf8');
  check('server 引入 settings-schema', s2.includes("require('./lib/settings-schema.cjs')"));
  check('settingsView 使用 viewOf', s2.includes('...viewOf(trae.cfg)'));
  check('apiSettings 使用 applySettings', s2.includes('applySettings(cfg, body)'));
  check('非法值返回 400', /applySettings\(cfg, body\)[\s\S]{0,400}json\(res, 400/.test(s2));
}

// ---------- 闸门：面板可写键必须写进 CONFIG.md §3 ----------
{
  const serverSrc = fs.readFileSync('server.cjs', 'utf8');
  const m = serverSrc.match(/const WRITABLE_SETTINGS = new Set\(\[([\s\S]*?)\]\);/);
  const writable = m ? [...m[1].matchAll(/'([a-z_]+)'/g)].map((x) => x[1]) : [];
  check('server 里解析得到可写键白名单（≥15）', writable.length >= 15, writable.length);
  const cfgDoc = fs.readFileSync('docs/CONFIG.md', 'utf8');
  const start = cfgDoc.indexOf('## 3. 面板设置页能改什么');
  const end = cfgDoc.indexOf('## 4. 校对方式');
  const section = start >= 0 && end > start ? cfgDoc.slice(start, end) : '';
  check('CONFIG.md §3 存在', section.length > 200, section.length);
  const missing = writable.filter((k) => !section.includes('`' + k + '`'));
  check('面板可写键必须写进 CONFIG.md', missing.length === 0, missing);
}

// 4.5.20：补 3 处覆盖空洞（变异第十四批发现它们"未检测"）
// ① 空字符串不是合法整数（isInt 里 String(v).trim() !== '' 那一条）
for (const k of ['rate_limit_per_min', 'max_concurrent', 'call_position_retry']) {
  const r = applySettings({}, { [k]: '' });
  check('空字符串不当作 0 写入：' + k, r.errors.some((e) => e.key === k) && !r.applied.includes(k), { k, r });
}
// ② 工具别名的值不能是空字符串
const aliasEmpty = parseAliases({ foo: '' });
check('别名值空串被拒', !!aliasEmpty.error, aliasEmpty);
const aliasSpace = parseAliases({ foo: '   ' });
check('别名值全空格被拒', !!aliasSpace.error, aliasSpace);
// ③ 键/值长度上限 64（65 拒、64 过）
const k64 = 'a'.repeat(64), k65 = 'a'.repeat(65);
const at64 = parseAliases({ [k64]: k64 });
check('64 字符键值放行', !at64.error && at64.value && at64.value[k64] === k64, at64);
// 键与值要分别钉住：否则一侧的变异会被另一侧的判定挡住（变异第十四批最后 1 个存活就是这原因）
const keyOnly65 = parseAliases({ [k65]: 'x' });
check('只有键超长（值很短）也被拒', !!keyOnly65.error, keyOnly65);
const valOnly65 = parseAliases({ x: k65 });
check('只有值超长（键很短）也被拒', !!valOnly65.error, valOnly65);
const at65 = parseAliases({ [k65]: k65 });
check('65 字符键值被拒', !!at65.error, at65);

console.log('\n合计 ' + (pass + fail) + ' 项：' + pass + ' 通过，' + fail + ' 失败');
process.exit(fail ? 1 : 0);
