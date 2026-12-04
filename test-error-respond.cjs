// 异常兜底应答（lib/error-respond.cjs）：三种收尾形态
// 4.5.7：把 cwd 固定到本测试所在目录 —— 这些测试用相对路径读 server.cjs / README.md 等仓库文件，
// 以前只在「从仓库根启动」时才对；现在从任何目录启动结果都一样。
process.chdir(__dirname);
const { respondInternalError, started, finished } = require('./lib/error-respond.cjs');

let pass = 0, fail = 0;
const check = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (extra === undefined ? '' : '  → ' + JSON.stringify(extra))); }
};

// 极简 res 替身
function mockRes(opts) {
  const o = opts || {};
  const state = { headersSent: !!o.headersSent, writableEnded: false, destroyed: false, written: [], ended: false, code: null, headers: {}, getHeaders: {} };
  const res = {
    state,
    get headersSent() { return state.headersSent; },
    get writableEnded() { return state.writableEnded; },
    get destroyed() { return state.destroyed; },
    setHeader(k, v) { state.getHeaders[k] = v; },
    getHeader(k) { return state.getHeaders[k]; },
    writeHead(code, h) { state.code = code; state.headers = h || {}; state.headersSent = true; },
    write(chunk) { if (state.writableEnded || state.destroyed) throw new Error('write after end'); state.written.push(String(chunk)); return true; },
    end(chunk) { if (chunk) state.written.push(String(chunk)); state.ended = true; state.writableEnded = true; },
  };
  return res;
}

// 1) 还没发头 → 500 JSON
{
  const res = mockRes({ headersSent: false });
  const mode = respondInternalError(res, new Error('boom'));
  const body = res.state.written.join('');
  check('未发头 → 收尾方式是 json', mode === 'json', mode);
  check('未发头 → 状态码 500', res.state.code === 500, res.state.code);
  check('未发头 → 返回 internal_error JSON', /"type":"internal_error"/.test(body) && /boom/.test(body), body);
  check('未发头 → 已 end', res.state.ended === true);
  check('未发头 → 带 no-store', /no-store/.test(res.state.headers['Cache-Control'] || ''));
}

// 2) 流式已开始 → SSE error 帧 + [DONE]
{
  const res = mockRes({ headersSent: true });
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  const mode = respondInternalError(res, new Error('mid-stream boom'));
  const body = res.state.written.join('');
  check('流式已开始 → 收尾方式是 stream', mode === 'stream', mode);
  check('流式已开始 → 发 error 帧', /^data: \{"error":\{/.test(body.trim()), body.slice(0, 60));
  check('流式已开始 → 发 [DONE]', body.includes('data: [DONE]'), body);
  check('流式已开始 → error 帧里带 internal_error 类型', /"type":"internal_error"/.test(body));
  check('流式已开始 → 已 end', res.state.ended === true);
  check('流式已开始 → 没有再发 HTTP 头（code 仍为 null）', res.state.code === null, res.state.code);
}

// 3) 已发头但不是 SSE → 只 end
{
  const res = mockRes({ headersSent: true });
  res.setHeader('Content-Type', 'application/json');
  const mode = respondInternalError(res, new Error('x'));
  check('已发头非 SSE → 只收尾不补事件', mode === 'stream' && res.state.written.length === 0 && res.state.ended === true, res.state.written);
}

// 4) 已结束 → 跳过
{
  const res = mockRes({ headersSent: true });
  res.state.writableEnded = true;
  const mode = respondInternalError(res, new Error('late'));
  check('已结束的响应 → 跳过', mode === 'skip', mode);
  const res2 = mockRes({ headersSent: false });
  res2.state.destroyed = true;
  check('连接已销毁 → 跳过', respondInternalError(res2, new Error('gone')) === 'skip');
}

// 5) res 为 null 不抛
{
  let threw = false;
  try { respondInternalError(null, new Error('no res')); } catch { threw = true; }
  check('res 为 null 时不抛异常', threw === false);
}

// 6) 自定义头被带上
{
  const res = mockRes({ headersSent: false });
  respondInternalError(res, new Error('h'), { headers: { 'X-Trae2api-Error': 'internal' } });
  check('自定义响应头生效', res.state.getHeaders['X-Trae2api-Error'] === 'internal', res.state.getHeaders);
}

// 7) started/finished 语义
{
  check('started 看 headersSent', started({ headersSent: true }) === true && started({ headersSent: false }) === false);
  check('finished 看 writableEnded/destroyed', finished({ writableEnded: true }) === true && finished({ destroyed: true }) === true && finished({}) === false && finished(null) === true);
}

// 8) server.cjs 接线断言（防止有人把 catch 删了）
{
  const fs = require('fs');
  const s = fs.readFileSync('server.cjs', 'utf8');
  check('server 引入 error-respond', s.includes("require('./lib/error-respond.cjs')"));
  check('handleChat 里有 catch 调用 respondInternalError', /catch \(e\) \{[\s\S]{0,300}respondInternalError\(res/.test(s));
  check('异常后记 internal_error 审计', s.includes("status: 'internal_error'"));
  check('finally 仍释放并发额度', /catch \(e\) \{[\s\S]{0,900}finally \{[\s\S]{0,120}limiter\.release\(\)/.test(s));
  check('故障注入开关存在且默认关闭', s.includes('TRAE2API_FAULT_INJECT') && /FAULT_INJECT === 'chat'/.test(s));
}

console.log('\n合计 ' + (pass + fail) + ' 项：' + pass + ' 通过，' + fail + ' 失败');
process.exit(fail ? 1 : 0);
