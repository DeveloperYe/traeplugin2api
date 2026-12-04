// 回归测试：运行时自愈判定（不看进程，只验判定逻辑）
// 4.5.13：原来这里是硬编码绝对路径（D:/Users/Administrator/...），换机器/换目录直接跑不起来
const { createHealer } = require("./lib/healer.cjs");

let pass = 0, fail = 0;
const ck = (name, cond, extra = "") => {
  if (cond) { pass++; console.log("  ✓ " + name); }
  else { fail++; console.log("  ✗ " + name + (extra ? "  → " + extra : "")); }
};

function mk(opts = {}) {
  let clock = 1_000_000;
  const logLines = [];
  let restarts = 0;
  const h = createHealer({
    log: (m) => logLines.push(m),
    restart: async () => { restarts++; },
    threshold: 3, windowMs: 60_000, cooldownMs: 120_000,
    now: () => clock,
    ...opts,
  });
  return { h, logs: logLines, restarts: () => restarts, tick: (ms) => { clock += ms; }, at: () => clock };
}

(async () => {
  console.log("=== 1) 未达阈值不动作；达阈值触发一次 ===");
  {
    const { h, restarts } = mk();
    h.noteFailure("model_list"); h.noteFailure("model_list");
    ck("2 次失败未触发", restarts() === 0);
    const fired = h.noteFailure("model_list");
    ck("第 3 次返回 true（本次触发）", fired === true);
    await new Promise((r) => setImmediate(r));
    ck("restart 被调用 1 次", restarts() === 1);
    const st = h.status();
    ck("heals 计数 = 1", st.heals === 1, JSON.stringify(st));
    ck("触发后失败列表已清空", st.recentFailures === 0);
  }

  console.log("\n=== 2) 成功一次即清零（偶发超时不误杀）===");
  {
    const { h, restarts } = mk();
    h.noteFailure("model_list"); h.noteFailure("model_list");
    h.noteSuccess();
    h.noteFailure("model_list"); h.noteFailure("model_list");
    ck("清零后仅 2 次，不触发", restarts() === 0);
  }

  console.log("\n=== 3) 窗口外的旧失败被剪掉 ===");
  {
    const { h, restarts, tick } = mk();
    h.noteFailure("model_list"); h.noteFailure("model_list");
    tick(61_000);                     // 超过 60s 窗口
    h.noteFailure("model_list");
    ck("窗口内只剩 1 次，不触发", restarts() === 0, JSON.stringify(h.status()));
  }

  console.log("\n=== 4) 冷却期内不重复杀 ===");
  {
    const { h, restarts, tick } = mk();
    h.noteFailure("a"); h.noteFailure("a"); h.noteFailure("a");
    await new Promise((r) => setImmediate(r));
    tick(1_000);                      // 冷却 120s 内
    h.noteFailure("a"); h.noteFailure("a"); h.noteFailure("a");
    await new Promise((r) => setImmediate(r));
    ck("冷却期内只重启了 1 次", restarts() === 1, String(restarts()));
  }

  console.log("\n=== 5) 有请求在跑时暂缓（canHeal=false）===");
  {
    let busy = true;
    const { h, restarts } = mk({ canHeal: () => !busy });
    h.noteFailure("x"); h.noteFailure("x");
    const fired = h.noteFailure("x");
    await new Promise((r) => setImmediate(r));
    ck("busy 时不触发", fired === false && restarts() === 0);
    busy = false;
    h.noteFailure("x");
    await new Promise((r) => setImmediate(r));
    ck("空闲后再次失败即触发", restarts() === 1, String(restarts()));
  }

  console.log("\n=== 6) 关闭开关后完全不动 ===");
  {
    const { h, restarts } = mk({ enabled: false });
    for (let i = 0; i < 10; i++) h.noteFailure("x");
    await new Promise((r) => setImmediate(r));
    ck("enabled=false 不触发", restarts() === 0);
    ck("但仍记录失败数", h.status().recentFailures === 10, String(h.status().recentFailures));
  }

  console.log("\n=== 7) forceHeal 手动触发 ===");
  {
    const { h, restarts, logs } = mk();
    const ok = await h.forceHeal("manual test");
    ck("forceHeal 返回 true", ok === true);
    ck("restart 被调用", restarts() === 1);
    ck("日志含触发说明", logs.some((l) => l.includes("触发运行时重启")), logs.join(" | "));
  }

  console.log("\n=== 8) 权重语义：用户已受影响的失败单次即触发 ===");
  {
    const { h, restarts } = mk({ threshold: 2 });
    const fired = h.noteFailure("chat", 2);      // weight=2，阈值 2 → 单次即达阈值
    await new Promise((r) => setImmediate(r));
    ck("单次 weight=2 触发", fired === true && restarts() === 1, "fired=" + fired + " restarts=" + restarts());
  }
  {
    const { h, restarts } = mk({ threshold: 2 });
    const fired = h.noteFailure("probe", 1);     // weight=1，阈值 2 → 不触发
    await new Promise((r) => setImmediate(r));
    ck("单次 weight=1 不触发", fired === false && restarts() === 0);
    const st = h.status();
    ck("status 暴露 recentWeight", st.recentWeight === 1, JSON.stringify(st));
    const again = h.noteFailure("probe", 1);
    await new Promise((r) => setImmediate(r));
    ck("两次 weight=1 触发", again === true && restarts() === 1, "again=" + again + " restarts=" + restarts());
  }

  // 4.5.15：自愈进行中不许再触发（原来 restart 立刻 resolve，healing 窗口只有一个微任务，
  // `if (healing) return false` 这条守卫从来没被验证过 —— 真并发时会重启两次运行时）
  {
    let release;
    const pending = new Promise((r) => { release = r; });
    let started = 0;
    const h = createHealer({
      log: () => {},
      threshold: 1,
      windowMs: 60_000,
      cooldownMs: 0,
      now: () => 5_000_000,
      restart: async () => { started++; await pending; },
    });
    const first = h.noteFailure("model_list");
    await new Promise((r) => setImmediate(r));
    ck("第一次触发自愈", first === true && started === 1, "first=" + first + " started=" + started);
    const during = h.noteFailure("model_list");
    ck("自愈进行中不再触发（不会重启两次）", during === false, "during=" + during);

    release();
    await new Promise((r) => setImmediate(r));
    const st = h.status();
    ck("本次自愈结束后只算 1 次，且已退出 healing", st.heals === 1 && st.healing === false, JSON.stringify(st));
  }

  // forceHeal 自身那道守卫也要单独验（noteFailure 的守卫挡在前面，普通路径碰不到它）
  {
    let release;
    const pending = new Promise((r) => { release = r; });
    let started = 0;
    const h = createHealer({
      log: () => {},
      threshold: 99,                       // 让 noteFailure 永不触发，只手动 forceHeal
      windowMs: 60_000,
      cooldownMs: 0,
      now: () => 6_000_000,
      restart: async () => { started++; await pending; },
    });
    const first = h.forceHeal("manual-1");
    await new Promise((r) => setImmediate(r));
    // 这里必须带超时兜底：如果守卫失效，第二次 forceHeal 会 await 同一个未决 promise，
    // 直接 await 会让事件循环空掉、进程以 0 退出 —— 变异测试只会看到"未检测"，看不到红点。
    const second = await Promise.race([
      h.forceHeal("manual-2").then((v) => v),
      new Promise((r) => setTimeout(() => r("__timeout__"), 200)),
    ]);
    ck("forceHeal 在自愈进行中直接返回 false", second === false, "second=" + second);
    ck("只启动过一次重启", started === 1, "started=" + started);
    release();
    ck("第一次 forceHeal 成功收尾", (await first) === true);
    ck("收尾后 heals 计 1", h.status().heals === 1, JSON.stringify(h.status()));
  }

  console.log("\n合计 " + (pass + fail) + " 项：" + pass + " 通过，" + fail + " 失败");
  process.exit(fail ? 1 : 0);
})();
