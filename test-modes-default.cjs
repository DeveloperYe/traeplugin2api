// 默认模型与 agent 模式说明（4.0.83）：面板文案、代码回落、/v1/models 标记
// 4.5.7：把 cwd 固定到本测试所在目录 —— 这些测试用相对路径读 server.cjs / README.md 等仓库文件，
// 以前只在「从仓库根启动」时才对；现在从任何目录启动结果都一样。
process.chdir(__dirname);
const fs = require('fs');
const server = fs.readFileSync('server.cjs', 'utf8');
const panel = fs.readFileSync('public/index.html', 'utf8');
const example = fs.readFileSync('config.example.json', 'utf8');

let pass = 0, fail = 0;
const check = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (extra === undefined ? '' : '  → ' + JSON.stringify(extra))); }
};

// ---------- 默认模型 ----------
check('config.example 默认模型是 DeepSeek-V4-Pro', /"default_model":\s*"DeepSeek-V4-Pro"/.test(example));
check('示例配置的 agent 默认值是 chat', /"agent_type":\s*"chat"/.test(example) && /"default_agent_type":\s*"chat"/.test(example));
check('请求路径回落链：body.model → 配置 → DeepSeek-V4-Pro', /let model = body\.model \|\| trae\.cfg\.default_model \|\| 'DeepSeek-V4-Pro';/.test(server));
check('工具自测回落链同样', /const model = String\(body\.model \|\| trae\.cfg\.default_model \|\| 'DeepSeek-V4-Pro'\);/.test(server));
check('代码里不再有硬编码 Doubao 默认', !/body\.model \|\| 'Doubao-Seed-Code'/.test(server));
check('/v1/models 根据配置标 is_default', /is_default: String\(trae\.cfg\.default_model \|\| ''\) === String\(m\.name\)/.test(server));

// ---------- 面板模式说明 ----------
const need = [
  ['chat 选项说明为对话型', 'chat（对话型：不自带工具）'],
  ['builder 选项说明自带工具', 'builder（自带写入/终端工具）'],
  ['builder_with_mcp 说明为兼容保留', 'builder_with_mcp（同 builder）'],
  ['hint 里写明 chat 的实测', '实测 7 次工具请求 0 次超时'],
  ['hint 里写明 builder 的超时实测', '实测 5 次里 2 次超时（180s / 240s 无任何帧）'],
  ['hint 里说明保存即生效', '换模式保存即生效，不需要重启'],
  ['hint 里说明单请求可覆盖', 'agent_type'],
  ['hint 里注明当前默认 chat', '当前默认：chat'],
];
for (const [label, text] of need) check(label, panel.includes(text), text);

check('旧的「只读，推荐」措辞已移除', !panel.includes('chat（只读，推荐）'));
check('旧的「执行命令会挂死」措辞已移除', !panel.includes('执行命令会挂死'));

// 选项数量与顺序
const selectBlock = panel.slice(panel.indexOf('id="set-agent"'), panel.indexOf('</select>', panel.indexOf('id="set-agent"')));
const values = [...selectBlock.matchAll(/value="([^"]+)"/g)].map((m) => m[1]);
check('三个模式选项齐全且顺序为 chat/builder/builder_with_mcp', values.join(',') === 'chat,builder,builder_with_mcp', values);

// 结构完整
{
  const o = (panel.match(/<div\b/g) || []).length, c = (panel.match(/<\/div>/g) || []).length;
  check('面板 div 配平', o === c, { o, c });
  const sec = panel.slice(panel.indexOf('id="tab-settings"'), panel.indexOf('<!-- ============ 错误汇总'));
  check('设置页 div 配平', (sec.match(/<div\b/g) || []).length === (sec.match(/<\/div>/g) || []).length);
  check('模式说明在 select 之后（属于同一 field）', panel.indexOf('id="set-agent"') < panel.indexOf('实测 7 次工具请求 0 次超时'));
}

console.log('\n合计 ' + (pass + fail) + ' 项：' + pass + ' 通过，' + fail + ' 失败');
process.exit(fail ? 1 : 0);
