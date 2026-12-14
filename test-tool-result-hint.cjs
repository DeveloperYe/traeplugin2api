// test-tool-result-hint.cjs —— 4.5.23 末条工具结果后补过渡语
// 由来（2026-12-14，2x2 交叉实验 48 样本）：
//   模型拿到「光秃秃的工具结果」作为末段输入时，要在思考里反复推断下一步该干什么。
//   实测带过渡语的 H1 组空手停 0/22、不带 3/23；P0H1 出 CALL 11/11、思考↓48%、耗时↓39%。
const assert = require('assert');
const { TraeService } = require('./lib/trae.cjs');

const HINT = TraeService.TOOL_RESULT_HINT;
let pass = 0, fail = 0;
const check = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (extra === undefined ? '' : ' → ' + JSON.stringify(extra).slice(0, 240))); }
};

// ---- 常量本身 ----
check('TOOL_RESULT_HINT 是字符串且有内容', typeof HINT === 'string' && HINT.length > 10, HINT);
check('文案要求「输出下一步的正文或 CALL」', /正文/.test(HINT) && /CALL/.test(HINT), HINT);
check('文案点明工具已执行完毕', /执行完毕|已完成/.test(HINT), HINT);

// ---- 固定输入 ----
const toolLast = [
  { role: 'user', content: 'U1' },
  { role: 'assistant', content: '', tool_calls: [{ function: { name: 'pwsh', arguments: '{"command":"ls"}' } }] },
  { role: 'tool', name: 'pwsh', content: 'RESULT-A' },
];
const userLast = [
  { role: 'user', content: 'U1' },
  { role: 'assistant', content: 'A1' },
  { role: 'user', content: 'U2' },
];

// ---- ① 末条 tool + true：追加，且紧跟工具结果 ----
{
  const p = TraeService.flattenMessages(toolLast, 'TOOLS', { toolResultHint: true });
  check('末条 tool + hint=true → 含过渡语', p.includes(HINT), p.slice(-140));
  check('过渡语紧跟在工具结果之后（中间只隔空行）', /工具\(pwsh\) 返回：RESULT-A\n\n【系统提示】/.test(p), p.slice(-160));
  check('过渡语只出现一次（不重复污染）', p.split(HINT).length - 1 === 1);
  check('过渡语在 prompt 最末尾', p.endsWith(HINT), p.slice(-40));
}

// ---- ② 末条 user + true：不追加（只在工具结果后生效）----
{
  const p = TraeService.flattenMessages(userLast, 'TOOLS', { toolResultHint: true });
  check('末条 user + hint=true → 不含过渡语', !p.includes(HINT), p.slice(-80));
}

// ---- ③ false：不追加 ----
{
  const p = TraeService.flattenMessages(toolLast, 'TOOLS', { toolResultHint: false });
  check('末条 tool + hint=false → 不含过渡语', !p.includes(HINT));
  check('hint=false 时工具结果本身仍在', p.includes('工具(pwsh) 返回：RESULT-A'));
}

// ---- ④ 自定义字符串：用自定义文案 ----
{
  const p = TraeService.flattenMessages(toolLast, 'TOOLS', { toolResultHint: 'CUSTOM-XYZ' });
  check('自定义字符串替代内置文案', p.includes('CUSTOM-XYZ') && !p.includes(HINT));
}

// ---- ⑤ 不传 opts：保持旧行为（向后兼容）----
{
  const p = TraeService.flattenMessages(toolLast, 'TOOLS');
  check('不传 opts → 不加（向后兼容老调用方）', !p.includes(HINT));
  check('不传 opts 时 prompt 与旧版一致（只有工具结果结尾）', p.endsWith('工具(pwsh) 返回：RESULT-A'), p.slice(-50));
}

// ---- ⑥ 历史中间有 tool、末条是 user：不加 ----
{
  const mixed = [
    { role: 'user', content: 'U1' },
    { role: 'assistant', content: '', tool_calls: [{ function: { name: 'read', arguments: '{}' } }] },
    { role: 'tool', name: 'read', content: 'R1' },
    { role: 'user', content: 'U2' },
  ];
  const p = TraeService.flattenMessages(mixed, 'TOOLS', { toolResultHint: true });
  check('历史中有 tool 但末条是 user → 不加', !p.includes(HINT));
  check('历史中的工具结果仍保留在对话历史段', p.includes('工具(read) 返回：R1'));
}

// ---- ⑦ 末条是 system：不加 ----
{
  const p = TraeService.flattenMessages([{ role: 'user', content: 'U1' }, { role: 'system', content: 'S' }], 'TOOLS', { toolResultHint: true });
  check('末条是 system → 不加', !p.includes(HINT));
}

// ---- ⑧ 边界：空 messages / 只有 tool ----
{
  const p1 = TraeService.flattenMessages([], 'TOOLS', { toolResultHint: true });
  check('空 messages → 不崩且不加', typeof p1 === 'string' && !p1.includes(HINT));
  const p2 = TraeService.flattenMessages([{ role: 'tool', name: 'x', content: 'only' }], 'TOOLS', { toolResultHint: true });
  check('只有一条 tool → 仍追加（末条就是 tool）', p2.includes(HINT), p2.slice(-100));
}

// ---- ⑨ 不破坏既有推理回填逻辑 ----
{
  const withRzn = [
    { role: 'user', content: 'U1' },
    { role: 'assistant', content: 'A1', reasoning_content: 'THINK-1' },
    { role: 'tool', name: 'pwsh', content: 'R1' },
  ];
  const p = TraeService.flattenMessages(withRzn, 'TOOLS', { toolResultHint: true, includeReasoning: 'all' });
  check('思考回填仍然生效', p.includes('THINK-1'));
  check('回填与过渡语共存', p.includes(HINT) && p.includes('THINK-1'));
}

// ---- ⑩ 4.5.25：DSH 真实形态（tool 之后跟自动 system-reminder）----
// 这是 4.5.23 的覆盖盲区：只看 last.role==='tool' 会让过渡语在真实链路里从不生效。
{
  const REMINDER = '<system-reminder>\nTime sampled while preparing turn 2, step 18: 2026-12-14T18:49:08+08:00[Asia/Shanghai]\n</system-reminder>';
  const toolTail = [
    { role: 'user', content: '继续' },
    { role: 'assistant', content: '', tool_calls: [{ function: { name: 'pwsh', arguments: '{}' } }] },
    { role: 'tool', name: 'pwsh', content: 'eprj_out/ dump_meta.py' },
  ];
  check('isAutoInjectedUser 认 <system-reminder>', TraeService.isAutoInjectedUser(REMINDER) === true);
  check('isAutoInjectedUser 认 Time sampled 开头', TraeService.isAutoInjectedUser('Time sampled while preparing turn 2') === true);
  check('isAutoInjectedUser 不认普通用户消息', TraeService.isAutoInjectedUser('帮我看下这个文件') === false);
  check('isAutoInjectedUser 空串 false', TraeService.isAutoInjectedUser('') === false);

  const pRemind = TraeService.flattenMessages([...toolTail, { role: 'user', content: REMINDER }], 'TOOLS', { toolResultHint: true });
  check('★ tool + 自动 reminder → 仍加过渡语（4.5.25 核心）', pRemind.includes(HINT), pRemind.slice(-160));
  check('过渡语在 prompt 最末尾', pRemind.endsWith(HINT), pRemind.slice(-100));
  check('过渡语只出现一次', pRemind.split(HINT).length - 1 === 1);

  const pTwo = TraeService.flattenMessages([...toolTail, { role: 'user', content: REMINDER }, { role: 'user', content: REMINDER }], 'TOOLS', { toolResultHint: true });
  check('多条连续 reminder → 仍加且只一次', pTwo.includes(HINT) && pTwo.split(HINT).length - 1 === 1);

  const pReal = TraeService.flattenMessages([...toolTail, { role: 'user', content: '把这些整理成表格' }], 'TOOLS', { toolResultHint: true });
  check('tool + 用户真实新指令 → 不加（不干扰用户提问）', !pReal.includes(HINT));

  const pNoTool = TraeService.flattenMessages([{ role: 'user', content: '你好' }, { role: 'user', content: REMINDER }], 'TOOLS', { toolResultHint: true });
  check('末条 reminder 但前面不是 tool → 不加', !pNoTool.includes(HINT));

  const pOff = TraeService.flattenMessages([...toolTail, { role: 'user', content: REMINDER }], 'TOOLS', { toolResultHint: false });
  check('hint=false 时即使有 reminder 也不加', !pOff.includes(HINT));
}

console.log('\n  合计 ' + (pass + fail) + ' 项：' + pass + ' 通过，' + fail + ' 失败');
process.exit(fail ? 1 : 0);
