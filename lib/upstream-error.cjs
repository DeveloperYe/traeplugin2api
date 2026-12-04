// 上游错误的"可归因分类"（纯函数）—— 4.5.21
//
// 由来（2026-12-05 03:55 的真实故障）：用户调 DeepSeek-V4-Pro，等了 2 分 13 秒后报错：
//   statusDetail = "Database error: Execution Error: error returned from database: (code: 5) database is locked"
// 这是 ai-agent（Rust，SQLx）本地 SQLite 的 SQLITE_BUSY —— 上游**自己**的库写不进去，跟请求内容无关。
// 但当时网关给出的排查建议是「看 IPC 是否已连接」，把人往错误方向带。
//
// 所以把"上游错误 → 是什么 + 该怎么办"抽成纯函数：
//   · kind：db-locked / runtime-not-ready / rate-limited / upstream-error / unknown
//   · transient：是否值得"什么都没发出去时重试一次"
//   · advice：给用户看的一句话（可操作，别让人猜）

const RULES = [
  {
    kind: 'db-locked',
    // SQLx/Rust 的写法、SQLite 的 errno 5、以及英文/中文的 busy 提示
    re: /database is locked|database is busy|database table is locked|SQLITE_BUSY|\(code:\s*5\)/i,
    transient: true,
    advice: '上游运行时的本地数据库写入被占用（ai-agent 的 SQLite 报 database is locked）。'
      + '这不是你的请求内容有问题：重试通常就能过。'
      + '若连续多次出现，说明库文件太大或写冲突持续 —— 重启运行时（面板「自愈」或 supervisor 会自动拉起）能清掉锁与 WAL；'
      + '长期解法是清理 ai-agent 的历史会话库。',
  },
  {
    kind: 'runtime-not-ready',
    re: /create_chat_session|chat_session_id|没有存活的\s*ai-agent|agent\s*offline|not registered|AGENT_OFFLINE/i,
    transient: true,
    advice: '运行时（aiserver / ai-agent）还没准备好或刚重启。等 2–5 秒重试即可；'
      + '若持续，看面板「运行时」是否在跑、日志里同时间的 [aha] 行。',
  },
  {
    kind: 'rate-limited',
    re: /rate.?limit|too many requests|429|quota|额度/i,
    transient: true,
    advice: '上游限流或额度受限。降低频率/稍后重试；若长期 429，换模型或检查账号额度。',
  },
  {
    kind: 'model-unavailable',
    re: /model.*not (?:found|available|supported)|unknown model|no such model/i,
    transient: false,
    advice: '上游不认这个模型名。用 GET /v1/models 里的名字（本网关会拦未知模型并给近似建议）。',
  },
];

/**
 * @param {string} msg 上游错误摘要（可为空）
 * @returns {{kind:string, transient:boolean, advice:string}}
 */
function classifyUpstreamError(msg) {
  const s = String(msg || '');
  for (const r of RULES) {
    if (r.re.test(s)) return { kind: r.kind, transient: r.transient, advice: r.advice };
  }
  return { kind: 'unknown', transient: false, advice: '' };
}

/** 只有"数据库忙"这一类值得在"什么都没发出去"时自动重试一次 */
function isRetryableDbBusy(msg) {
  return classifyUpstreamError(msg).kind === 'db-locked';
}

module.exports = { classifyUpstreamError, isRetryableDbBusy, RULES };
