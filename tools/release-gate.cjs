// 发布凭据（纯函数）：verify-release 通过后写一份"闸门通过"的凭据，push 脚本据此放行。
//
// 由来：第十五轮的教训是「本机全绿但 Linux 起不来」，第十七轮做了 verify-release，
// 但**它只是个可选脚本** —— 忘了跑照样能推。这里把"推之前必须跑过闸门"变成机器判据：
//   · verify-release 退出码 0 时写 <repo>/data/release-gate.json（data/ 已在 .gitignore，不入库）；
//   · push 脚本读它，比对当前 HEAD 与分支；不符/过期/缺失就拒绝推送。
//
// 判据故意严格：
//   ① HEAD 必须一致（改了代码就得重跑，不能拿旧凭据蒙混）；
//   ② 分支必须一致（main 的凭据不能拿去推 feat/linux —— 两个分支的测试集合不同）；
//   ③ 必须双端（linux.ok=true），只跑本机不算通过；
//   ④ 必须有变异（mutation.ok=true 且 killed==total），除非显式 --fast。
//   ⑤ 有保鲜期（默认 6 小时）：昨天的凭据不代表今天的树。

const STAMP_VERSION = 1;

/**
 * 构造一份凭据。
 * @param {object} o
 * @param {string} o.head      git HEAD（完整或短都可，比较时按短哈希）
 * @param {string} o.branch    分支名
 * @param {number} o.now       时间戳（ms）
 * @param {{files:number,cases:number,ok:boolean}|null} o.windows
 * @param {{files:number,cases:number,ok:boolean}|null} o.linux
 * @param {{killed:number,total:number,ok:boolean}|null} o.mutation
 * @param {boolean} [o.fast]  是否 --fast（跳过变异）
 */
function buildStamp({ head, branch, now, windows = null, linux = null, mutation = null, fast = false, only = '' } = {}) {
  return {
    version: STAMP_VERSION,
    head: String(head || '').slice(0, 12),
    branch: String(branch || ''),
    at: Number(now) || Date.now(),
    fast: !!fast,
    only: String(only || ''),   // 4.5.19：--only 跑出来的凭据不许推
    windows, linux, mutation,
  };
}

/**
 * 判断凭据能不能放行。
 * @param {object} o
 * @param {object|null} o.stamp
 * @param {string} o.head    当前 HEAD
 * @param {string} o.branch  当前分支
 * @param {number} o.now
 * @param {number} [o.maxAgeMs=6*3600e3]
 * @returns {{ok:boolean, reason:string}}
 */
function judgeStamp({ stamp, head, branch, now, maxAgeMs = 6 * 3600e3 } = {}) {
  if (!stamp || typeof stamp !== 'object') return { ok: false, reason: '没有发布闸门凭据（先跑 node tools/verify-release.cjs）' };
  if (stamp.version !== STAMP_VERSION) return { ok: false, reason: '凭据版本不符（重新跑闸门）' };
  if (String(stamp.head) !== String(head || '').slice(0, 12)) {
    return { ok: false, reason: 'HEAD 变了（凭据 ' + stamp.head + '，现在 ' + String(head || '').slice(0, 12) + '）—— 改了代码就得重跑' };
  }
  if (String(stamp.branch) !== String(branch || '')) {
    return { ok: false, reason: '分支不符（凭据 ' + stamp.branch + '，现在 ' + branch + '）' };
  }
  const age = (Number(now) || Date.now()) - Number(stamp.at || 0);
  if (!(age >= 0) || age > maxAgeMs) {
    return { ok: false, reason: '凭据过期（' + Math.round(age / 60000) + ' 分钟前，上限 ' + Math.round(maxAgeMs / 60000) + ' 分钟）' };
  }
  // 4.5.19：部分闸门（--only）跑出来的凭据不能推 —— 那只是"跑了几道"，不是"全过"
  if (stamp.only) return { ok: false, reason: '凭据来自 --only ' + stamp.only + '（只跑了一部分闸门），不是全量' };
  if (!stamp.windows || stamp.windows.ok !== true) return { ok: false, reason: '本机单测没有通过记录' };
  // 4.5.18 收紧：不能只看 ok 标志 —— 用例数必须 > 0。
  // 原来 buildStamp 写的是 `ok: !SKIP_LINUX`，正确性挂在一个外部变量的取反上，太隐蔽。
  if (!stamp.linux || stamp.linux.ok !== true || !(Number(stamp.linux.cases) > 0)) {
    return { ok: false, reason: '**Linux 端没有通过记录**（只跑本机不算通过；用例数须 > 0）' };
  }
  if (!stamp.fast) {
    if (!stamp.mutation || stamp.mutation.ok !== true) return { ok: false, reason: '变异测试没有通过记录' };
    if (Number(stamp.mutation.killed) !== Number(stamp.mutation.total)) {
      return { ok: false, reason: '变异未全杀（' + stamp.mutation.killed + '/' + stamp.mutation.total + '）' };
    }
  }
  return { ok: true, reason: '闸门通过（' + new Date(stamp.at).toISOString() + '，' + (stamp.fast ? '--fast' : '全量') + '）' };
}

module.exports = { buildStamp, judgeStamp, STAMP_VERSION };
