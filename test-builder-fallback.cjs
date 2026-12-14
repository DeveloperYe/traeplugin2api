// builder 卡死兜底（builder_fallback_ms）：接线 + 行为约束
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

// ---------- 配置 ----------
check('config.example 有 builder_fallback_ms 且默认 0（关闭）', /"builder_fallback_ms":\s*0/.test(example));
check('server 读取 builder_fallback_ms', /const BUILDER_FALLBACK_MS = Math\.max\(0, Number\(trae\.cfg\.builder_fallback_ms\) \|\| 0\);/.test(server));
check('/api/status 暴露 builder_fallback_ms', /builder_fallback_ms: Math\.max\(0, Number\(trae\.cfg\.builder_fallback_ms\) \|\| 0\)/.test(server));

// ---------- 兜底逻辑 ----------
check('只对 builder 生效', /if \(effectiveAgentType === 'builder' && BUILDER_FALLBACK_MS > 0 && !opts\.noBuilderFallback\)/.test(server));
check('用空闲时长判定（不是首字判定）', /Date\.now\(\) - lastDataAt < BUILDER_FALLBACK_MS/.test(server));
check('出字时刷新空闲计时', /lastDataAt = Date\.now\(\);/.test(server) && (server.match(/lastDataAt = Date\.now\(\);/g) || []).length >= 3);
check('中止用的是 AbortController', /ac\.abort\(new Error\('builder fallback: idle'\)\)/.test(server));
check('只兜一次（builderFellBack 守卫）', /out\.abortedForBuilderFallback && !clientGone && !builderFellBack/.test(server));
check('兜底后切到 chat', /effectiveAgentType = 'chat';/.test(server));
check('兜底重试不再触发兜底', /out = await runOnce\(prompt, \{ noAbort: true, noBuilderFallback: true \}\);/.test(server));
check('传给上游的是 effectiveAgentType', /agentType: effectiveAgentType,/.test(server));
check('定时器清理用 clearInterval', /if \(fbTimer\) clearInterval\(fbTimer\);/.test(server));
check('runOnce 返回兜底标志', /return \{ content, reason, usage, status, abortedForReasoning, abortedForBuilderFallback, errMsg \};/.test(server));

// ---------- 审计 ----------
check('审计带 agentType', (server.match(/agentType: effectiveAgentType/g) || []).length >= 2, (server.match(/agentType: effectiveAgentType/g) || []).length);
check('审计带 builderFallback 标记', server.includes('builderFallback: builderFellBack || undefined'));

// ---------- 面板说明 ----------
check('面板写到卡死是随机的（1/4~1/3）', panel.includes('约 1/4~1/3'));
check('面板写清与模型有关', panel.includes('DeepSeek-V4-Pro 最明显'));
check('面板提到兜底键与生产值', panel.includes('builder_fallback_ms') && panel.includes('生产 45000'));
{
  const o = (panel.match(/<div\b/g) || []).length, c = (panel.match(/<\/div>/g) || []).length;
  check('面板 div 配平', o === c, { o, c });
}

console.log('\n合计 ' + (pass + fail) + ' 项：' + pass + ' 通过，' + fail + ' 失败');
process.exit(fail ? 1 : 0);
