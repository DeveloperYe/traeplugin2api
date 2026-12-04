// 网关进程收敛决策（4.5.1）
const { decideGatewayGuard, pickKeeper } = require('./lib/gateway-guard.cjs');

let pass = 0, fail = 0;
const check = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (extra === undefined ? '' : '  → ' + JSON.stringify(extra))); }
};
const T = 1_800_000_000_000;

// ---------- pickKeeper ----------
{
  check('没有实例 → null', pickKeeper([], 18790) === null);
  const a = pickKeeper([{ pid: 10, listening: false, startedAt: T + 1000 }, { pid: 11, listening: true, startedAt: T + 5000 }], 18790);
  check('监听端口的优先（哪怕启动更晚）', a.pid === 11, a);
  const b = pickKeeper([{ pid: 20, listening: false, startedAt: T + 3000 }, { pid: 21, listening: false, startedAt: T + 1000 }], 18790);
  check('都不监听时选最早启动的', b.pid === 21, b);
  const c = pickKeeper([{ pid: 31, listening: false, startedAt: T }, { pid: 30, listening: false, startedAt: T }], 18790);
  check('同时启动时取 pid 小的（确定性）', c.pid === 30, c);
}

// ---------- 单实例：不需要动 ----------
{
  const r = decideGatewayGuard({ instances: [{ pid: 100, listening: true, startedAt: T, parentPid: 900 }], wrappers: [{ pid: 900 }], port: 18790 });
  check('单实例单包装器 → ok 且无动作', r.ok === true && r.killInstances.length === 0 && r.killWrappers.length === 0, r);
  check('保留者就是那个实例', r.keepInstance === 100 && r.keepWrapper === 900, r);
}

// ---------- 双实例：杀非监听者 ----------
{
  const r = decideGatewayGuard({
    instances: [
      { pid: 100, listening: true, startedAt: T, parentPid: 900 },
      { pid: 101, listening: false, startedAt: T + 500, parentPid: 901 },
    ],
    wrappers: [{ pid: 900 }, { pid: 901 }],
    port: 18790,
  });
  check('双实例 → 结束非监听者', r.ok === false && r.killInstances.length === 1 && r.killInstances[0].pid === 101, r);
  check('理由写明「未监听 18790」', /未监听 18790/.test(r.killInstances[0].reason), r.killInstances[0]);
  check('包装器只保留保留实例的父进程', r.killWrappers.length === 1 && r.killWrappers[0].pid === 901, r.killWrappers);
  check('保留者=监听者', r.keepInstance === 100 && r.keepWrapper === 900);
}

// ---------- 双实例都不监听：留最早 ----------
{
  const r = decideGatewayGuard({
    instances: [
      { pid: 200, listening: false, startedAt: T + 2000, parentPid: 800 },
      { pid: 201, listening: false, startedAt: T + 1000, parentPid: 801 },
    ],
    wrappers: [{ pid: 800 }, { pid: 801 }],
  });
  check('都不监听 → 留最早启动的 201', r.keepInstance === 201 && r.killInstances[0].pid === 200, r);
  check('保留 201 的父包装器 801', r.keepWrapper === 801 && r.killWrappers[0].pid === 800, r);
  check('理由写明「比保留实例晚启动」', /晚启动/.test(r.killInstances[0].reason), r.killInstances[0]);
}

// ---------- 三实例 + 孤儿 ----------
{
  const r = decideGatewayGuard({
    instances: [
      { pid: 300, listening: true, startedAt: T + 9000, parentPid: 7000 },  // 父已不在 wrappers 里（孤儿）
      { pid: 301, listening: false, startedAt: T + 100, parentPid: 7001 },
      { pid: 302, listening: false, startedAt: T + 200, parentPid: 7002 },
    ],
    wrappers: [{ pid: 7001 }, { pid: 7002 }],
  });
  check('守护者选监听者 300', r.keepInstance === 300, r);
  check('另两个实例都要杀', r.killInstances.map((x) => x.pid).sort().join(',') === '301,302', r.killInstances);
  check('父包装器不存在时退回最早包装器 7001', r.keepWrapper === 7001 && r.killWrappers.length === 1 && r.killWrappers[0].pid === 7002, r);
}

// ---------- 包装器 > 实例 ----------
{
  const r = decideGatewayGuard({ instances: [{ pid: 400, listening: true, startedAt: T, parentPid: 9000 }], wrappers: [{ pid: 9000 }, { pid: 9001 }] });
  check('多出的包装器要杀（它会重复拉起 node）', r.killWrappers.length === 1 && r.killWrappers[0].pid === 9001, r);
  check('实例不动', r.killInstances.length === 0 && r.keepInstance === 400);
}

// ---------- 没有实例但有包装器 ----------
{
  const r = decideGatewayGuard({ instances: [], wrappers: [{ pid: 500 }, { pid: 501 }] });
  check('无实例 → 不杀实例', r.killInstances.length === 0);
  check('多包装器只留一个', r.keepWrapper === 500 && r.killWrappers.length === 1, r);
  check('note 说明交给计划任务拉起', /计划任务/.test(r.note), r.note);
}

// ---------- 空/脏输入 ----------
{
  check('空输入不炸', (() => { const r = decideGatewayGuard({}); return r.ok === true && r.keepInstance === null; })());
  check('pid 非法被忽略', (() => {
    const r = decideGatewayGuard({ instances: [{ pid: 0 }, { pid: 600, listening: true, startedAt: T }], wrappers: [{ pid: 0 }] });
    return r.keepInstance === 600 && r.killInstances.length === 0;
  })());
  check('unknown 字段不影响', decideGatewayGuard({ instances: [{ pid: 700, listening: true, startedAt: T, foo: 1 }], wrappers: [] }).ok === true);
}

console.log('\n合计 ' + (pass + fail) + ' 项：' + pass + ' 通过，' + fail + ' 失败');
process.exit(fail ? 1 : 0);
