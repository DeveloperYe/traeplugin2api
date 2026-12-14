// 冷启动护栏（4.5.2）
const { shouldRetryWarmup, DEFAULT_GRACE_MS } = require('./lib/boot-warmup.cjs');

let pass = 0, fail = 0;
const check = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (extra === undefined ? '' : '  → ' + JSON.stringify(extra))); }
};
const COLD = 'create_chat_session 未返回 chat_session_id: {"message":"create_chat_session failed: ..."}';

// ---------- 窗口判定 ----------
{
  check('默认窗口是 90s', DEFAULT_GRACE_MS === 90e3);
  check('启动 5s + 未就绪 → 重试', shouldRetryWarmup({ uptimeMs: 5000, status: 'upstream_error', errMsg: COLD }) === true);
  check('启动 89s + 未就绪 → 重试', shouldRetryWarmup({ uptimeMs: 89000, status: 'upstream_error', errMsg: COLD }) === true);
  check('启动 91s + 未就绪 → 不重试（已过热身窗口）', shouldRetryWarmup({ uptimeMs: 91000, status: 'upstream_error', errMsg: COLD }) === false);
  check('uptime 非法 → 不重试', shouldRetryWarmup({ uptimeMs: NaN, status: 'upstream_error', errMsg: COLD }) === false);
  check('自定义窗口生效', shouldRetryWarmup({ uptimeMs: 200000, graceMs: 300000, status: 'upstream_error', errMsg: COLD }) === true);
}

// ---------- 失败形态 ----------
{
  check('send_message 未就绪 → 重试', shouldRetryWarmup({ uptimeMs: 3000, status: 'upstream_error', errMsg: 'send_message 未返回 message_id' }) === true);
  check('没有存活的 ai-agent → 重试', shouldRetryWarmup({ uptimeMs: 3000, status: 'upstream_error', errMsg: '没有存活的 ai-agent（5 个 socket 全部对应的进程已退出）' }) === true);
  check('agent_offline 状态也认', shouldRetryWarmup({ uptimeMs: 3000, status: 'agent_offline', errMsg: 'agent offline' }) === true);
  check('模型真的空回答 → 不重试', shouldRetryWarmup({ uptimeMs: 3000, status: 'empty_content', errMsg: '' }) === false);
  check('数据库约束错 → 不重试（不是冷启动问题）', shouldRetryWarmup({ uptimeMs: 3000, status: 'upstream_error', errMsg: 'Database error: UNIQUE constraint failed: history_v2.history_v2_id' }) === false);
  check('429/限流 → 不重试', shouldRetryWarmup({ uptimeMs: 3000, status: 'error', errMsg: 'ratelimit:concurrency' }) === false);
}

// ---------- 状态白名单 ----------
{
  check('timeout 不在白名单（超时重试会翻倍等待）', shouldRetryWarmup({ uptimeMs: 3000, status: 'timeout', errMsg: COLD }) === false);
  check('idle_timeout 不在白名单', shouldRetryWarmup({ uptimeMs: 3000, status: 'idle_timeout', errMsg: COLD }) === false);
  check('没给 status 时按上游错误处理', shouldRetryWarmup({ uptimeMs: 3000, errMsg: COLD }) === true);
  check('空输入不炸', shouldRetryWarmup() === false);
}

console.log('\n合计 ' + (pass + fail) + ' 项：' + pass + ' 通过，' + fail + ' 失败');
process.exit(fail ? 1 : 0);
