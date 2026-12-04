// 流式扣留逻辑单测：句中 CALL 不得作为正文流出
const { planFlush, looksLikeCall, stripCallsFromTail } = require('./lib/stream-call.cjs');
const { findCallCandidatesEx } = require('./lib/call-parse.cjs');

let pass = 0, fail = 0;
const check = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (extra === undefined ? '' : '  → ' + JSON.stringify(extra))); }
};

// ---------- looksLikeCall ----------
check('行首 CALL + JSON → 是调用', looksLikeCall('CALL a {"x":1}', 0).isCall === true);
check('句中 CALL + JSON → 也是调用（位置交给解析层判）', looksLikeCall('好的，CALL a {"x":1}', 3).isCall === true);
check('CALL + 名字但还没 JSON（未到行尾）→ 待定', looksLikeCall('CALL write_file ', 0).pending === true);
check('CALL + 中文（不是工具名）→ 不算调用也不算待定', looksLikeCall('用 CALL 语法', 2).isCall === false && !looksLikeCall('用 CALL 语法', 2).pending);
check('CALL 后到行尾都没有 JSON → 不是调用', looksLikeCall('用 CALL 语法说一下\n', 2).isCall === false && !looksLikeCall('用 CALL 语法说一下\n', 2).pending);
// 4.5.10：JSON 起点离名字太远（>4 字符）就不算真调用 —— 这条边界此前没测，
// 把阈值放宽到 40 时正文里的 CALL 会被长期扣住、流式像卡死。
check('CALL 与 JSON 之间隔太远（>4 字符）→ 不算调用、记为待定',
  looksLikeCall('CALL a 0123456789 {"x":1}', 0).isCall === false && looksLikeCall('CALL a 0123456789 {"x":1}', 0).pending === true,
  looksLikeCall('CALL a 0123456789 {"x":1}', 0));
check('CALL 与 JSON 紧邻（<=4 字符）→ 算调用', looksLikeCall('CALL a  {"x":1}', 0).isCall === true);

// ---------- planFlush：无 CALL 时按尾部保留 ----------
const p1 = planFlush('一二三四五六七八九十十一十二', { tail: 12 });
check('无 CALL：扣住 12 字符，其余立即发出', p1.hold.length === 12 && p1.emit === '一二', { emit: p1.emit, hold: p1.hold.length });
const p2 = planFlush('A'.repeat(50), { tail: 12 });
check('无 CALL 且较长：发出前 38 字符', p2.emit.length === 38 && p2.hold.length === 12, { e: p2.emit.length, h: p2.hold.length });

// ---------- planFlush：真调用整段扣住 ----------
const p3 = planFlush('好的，我马上写，CALL write_file {"path":"a"', { tail: 12 });
check('句中真调用：CALL 之前的部分可以发', p3.emit === '好的，我马上写，', p3.emit);
check('句中真调用：CALL 之后全部扣住', p3.hold.startsWith('CALL write_file'), p3.hold);

const p4 = planFlush('CALL write_file {"path":"a"}', { tail: 12 });
check('行首真调用：不发出任何正文', p4.emit === '' && p4.hold.startsWith('CALL'), { e: p4.emit, h: p4.hold });

// ---------- planFlush：只是正文提到 CALL → 正常放行 ----------
const prose = '如果你需要工具，用 CALL 语法即可，后面正常写说明文字'.repeat(2);
const p5 = planFlush(prose, { tail: 12 });
check('正文提到 CALL（无 JSON）：不当调用扣留', p5.emit.length > 0, { e: p5.emit.length });

// ---------- planFlush：待定超长兜底 ----------
const longPending = '用 CALL 语法' + 'x'.repeat(500);
const p6 = planFlush(longPending, { tail: 12, maxHold: 400 });
check('待定超过上限 → 放行（不卡流）', p6.emit.length > 0, { e: p6.emit.length });

// 4.5.10：上面那条显式传了 maxHold，于是**默认值**从未被覆盖 —— 变异把 400 改成 40 也不会红。
// 这里走默认值：一个「待定」输入（CALL + 名字 + 一堆非 JSON 字符，且本行没结束），
// 长度 76 远小于 400 → 必须继续扣住。
const p6b = planFlush('CALL write_file ' + 'x'.repeat(60));
check('待定但未到默认上限（400）→ 继续扣住不放行', p6b.emit === '' && p6b.hold.length > 70, { e: p6b.emit.length, h: p6b.hold.length });

// ---------- stripCallsFromTail ----------
const tail1 = '写好了。CALL write_file {"path":"D:/a.txt"}';
check('尾部完整 CALL 被剔除', stripCallsFromTail(tail1, findCallCandidatesEx) === '写好了。', JSON.stringify(stripCallsFromTail(tail1, findCallCandidatesEx)));
const tail2 = '普通正文，没有调用。';
check('无 CALL 时原样返回', stripCallsFromTail(tail2, findCallCandidatesEx) === tail2);
const tail3 = 'CALL a {"x":1}\nCALL b {"y":2}';
check('多个 CALL 一起剔除', stripCallsFromTail(tail3, findCallCandidatesEx) === '');
check('空输入安全', stripCallsFromTail('', findCallCandidatesEx) === '');

// ---------- 组合场景：模拟分片流 ----------
function simulate(full, chunk = 7) {
  let hold = '', streamed = '';
  for (let i = 0; i < full.length; i += chunk) {
    hold += full.slice(i, i + chunk);
    // 行首真调用由 server 的行首正则处理（这里假设未命中，只测 planFlush）
    const p = planFlush(hold, { tail: 12 });
    if (p.emit) { streamed += p.emit; hold = p.hold; } else hold = p.hold;
  }
  return { streamed, tail: stripCallsFromTail(hold, findCallCandidatesEx) };
}
const sim = simulate('好的，我马上写，CALL write_file {"path":"D:/tmp/x.txt","content":"hi"}');
check('分片流：流出的正文不含 CALL', !/CALL/.test(sim.streamed), sim.streamed);
check('分片流：尾部剔除后也不含 CALL', !/CALL/.test(sim.tail), sim.tail);
check('分片流：CALL 之前的正文保留', sim.streamed.includes('好的，我马上写'), sim.streamed);


// ---------- 围栏（call_format=fence）相关 ----------
const BT3 = '```';
const pf1 = planFlush('前面的正文\n' + BT3 + 'ca', { tail: 12 });
check('围栏没写完（' + BT3 + 'ca）→ 扣住，不外流', pf1.emit === '前面的正文\n' && pf1.hold === BT3 + 'ca', { e: pf1.emit, h: pf1.hold });
const pf2 = planFlush('前面的正文\n' + BT3 + 'json\n{"a":1}', { tail: 12 });
check('普通代码块（' + BT3 + 'json）→ 按尾部保留正常放行', pf2.emit.length > 0, { e: pf2.emit });
const pf3 = planFlush('普通一段话说完了，没有问题。', { tail: 12 });
check('无围栏无 CALL → 正常放行', pf3.emit.length > 0);
console.log('\n合计 ' + (pass + fail) + ' 项：' + pass + ' 通过，' + fail + ' 失败');
process.exit(fail ? 1 : 0);
