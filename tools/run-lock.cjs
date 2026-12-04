// 运行锁（纯判据 + 极薄的读写）—— 4.5.19
//
// 由来：第十八轮我又踩了一次「审计与变异并发」——mutation-check 会**原地改文件再恢复**，
// 此时任何并发跑单测的进程都会读到改坏的 helper，于是"审计报 1 个测试从 C:\ 启动失败"这种假故障。
// 这不是产品缺陷，但会浪费一整轮排查。所以把"互斥"做成机器约束：
//   · mutation-check 开跑前拿锁，结束（含异常）释放；
//   · run-tests / 审计脚本开跑前看锁：被占用就**退 3**（与"失败 1"、"通过 0"刻意区分）。
//
// 4.5.20：锁里除了 pid 还记 tool / cmd / at，被挡住时用 describeLock 给出"该等哪条命令"。
//   判据仍是纯函数（只读传入的 lock 对象），描述文本也是纯函数 —— 两者都能单测。
//
// 判据（judgeLock）是纯函数，便于单测：
//   · 没锁 → 不忙；
//   · 锁里的 pid 已经不存活 → 视为陈旧（不忙，并标记 stale）；
//   · 锁超过 staleMs → 视为陈旧（防 pid 复用 / 进程被强杀后残留）；
//   · 其余 → 忙。

const fs = require('fs');
const path = require('path');

const DEFAULT_STALE_MS = 30 * 60e3;   // 变异全量跑约 3 分钟；30 分钟足够宽松

/**
 * 把锁内容翻成一句可操作的提示：谁在跑、什么命令、跑了多久。
 * @param {object|null} lock
 * @param {number} [now]
 * @returns {string}  没有锁时返回空串
 */
function describeLock(lock, now = Date.now()) {
  if (!lock || typeof lock !== 'object') return '';
  const pid = Number(lock.pid);
  const tool = String(lock.tool || '未知工具');
  const cmd = String(lock.cmd || '').trim();
  const age = Math.max(0, (Number(now) || Date.now()) - (Number(lock.at) || 0));
  const secs = Math.round(age / 1000);
  const cmdText = cmd ? '（' + cmd + '）' : '';
  return '等 ' + tool + cmdText + '（pid ' + (pid > 0 ? pid : '?') + '，已跑 ' + secs + 's）跑完再试';
}

/**
 * @param {object} o
 * @param {object|null} o.lock   锁内容（{pid, at, tool, cmd}）
 * @param {number} o.now
 * @param {(pid:number)=>boolean} [o.pidAlive]
 * @param {number} [o.staleMs]
 * @returns {{busy:boolean, stale:boolean, reason:string}}
 */
function judgeLock({ lock = null, now = Date.now(), pidAlive = () => true, staleMs = DEFAULT_STALE_MS } = {}) {
  if (!lock || typeof lock !== 'object') return { busy: false, stale: false, reason: '没有锁' };
  const pid = Number(lock.pid);
  const at = Number(lock.at) || 0;
  const tool = String(lock.tool || '未知工具');
  const age = (Number(now) || Date.now()) - at;

  if (!(pid > 0)) return { busy: false, stale: true, reason: '锁里没有有效 pid（视为陈旧）' };
  if (age > staleMs) {
    return { busy: false, stale: true, reason: '锁已过期 ' + Math.round(age / 1000) + 's（上限 ' + Math.round(staleMs / 1000) + 's）' };
  }
  let alive = false;
  try { alive = pidAlive(pid) === true; } catch { alive = false; }
  if (!alive) return { busy: false, stale: true, reason: '持锁进程 ' + pid + ' 已不在（视为陈旧）' };
  return { busy: true, stale: false, reason: '被 ' + tool + '（pid ' + pid + '，' + Math.round(age / 1000) + 's 前）占用', hint: describeLock(lock, now) };
}

function lockPath(root) {
  return path.join(root, 'data', '.run.lock');
}

function readLock(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
}

function pidAlive(pid) {
  try { process.kill(pid, 0); return true; } catch { return false; }
}

/** 拿锁：成功返回 {ok:true, file}；被占用返回 {ok:false, reason} */
function acquire(file, { tool = 'unknown', now = Date.now(), cmd = '' } = {}) {
  const prev = readLock(file);
  const v = judgeLock({ lock: prev, now, pidAlive });
  if (v.busy) return { ok: false, reason: v.reason, stale: false, hint: v.hint };
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ pid: process.pid, at: now, tool, cmd: String(cmd || '') }), 'utf8');
    return { ok: true, file };
  } catch (e) {
    return { ok: false, reason: '写锁失败: ' + (e && e.message), stale: false };
  }
}

function release(file) {
  try {
    const cur = readLock(file);
    if (cur && Number(cur.pid) === process.pid) fs.unlinkSync(file);
    return true;
  } catch { return false; }
}

module.exports = { judgeLock, describeLock, lockPath, readLock, acquire, release, pidAlive, DEFAULT_STALE_MS };
