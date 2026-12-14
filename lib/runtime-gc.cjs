// 运行时残留回收（纯函数，便于单测）—— 4.3.0
//
// 背景（2026-12-02 实测）：
//   ① C:\trae-ide\aha\aha 里堆了 ~30 组 .sock/.ready（11-21 → 12-02），每组的 .ready 里写着一个【早已死掉】的 pid；
//      Windows 会回收 pid，一旦回收给别的进程，网关的 candidateSockets() 就会认为它是"活的"，
//      于是去连一个死 socket → 握手 5s 超时 → create_chat_session 45s 超时 → 用户看到「上游空回答」。
//   ② 手工/看护器重复拉起会留下多个 aiServerMainV2，谁都不用的那个白占内存，还可能抢同一个 .sock。
//
// 判据（保守优先，宁可少杀）：
//   · 文件类：.ready 里的 pid 已死 / 不是运行时进程，且文件比 graceMs 还老 → 删这一对
//   · 进程类：aiServerMainV2 既不是「当前通道对应进程」，也没有任何活 socket 指向它，且启动超过 graceMs → 杀
//   · 当前通道（gateway 正在连的那个 socket）对应的一切都不动

const AI_SERVER_RE = /aiServerMainV2|aiServerMain/i;
const AHA_DIR_RE = /aha-ipc-runtime-dir/i;
const AHA_SERVER_NAME_RE = /--aha-ipc-server-name/i;
const SERVER_ROOT_RE = /--server-root/i;
const AI_AGENT_RE = /ai-agent\.exe|aiAgentMain/i;

// 只认「真的运行时进程」：
//   · aiserver 必须同时带 aiServerMainV2 与 aha-ipc-runtime-dir（与 C:\trae-ide\supervise.ps1 的判据一致）；
//   · ai-agent 必须是 ai-agent.exe。
// 2026-12-02 实测：DSH 临时拉起的 node 子进程命令行里也可能出现 aiServerMainV2 字样，
// 松正则会让 GC 把它们当孤儿 aiserver 杀掉 —— 那是误伤，必须靠这条收紧。
function isRuntimeCmd(cmd) {
  const c = String(cmd || '');
  if (AI_AGENT_RE.test(c)) return true;
  // aiserver 必须同时满足：脚本名 + aha 目录 + 两个只有 aiserver 才有的 CLI 旗标
  // （4.3.1：只靠前两条会把命令行里恰好出现这些字样的诊断/工具进程也认成 aiserver）
  return AI_SERVER_RE.test(c) && AHA_DIR_RE.test(c) && AHA_SERVER_NAME_RE.test(c) && SERVER_ROOT_RE.test(c);
}

/**
 * @param {object} o
 * @param {number} o.now
 * @param {Array<{name:string, path:string, mtime:number, readyPid:number|null, pidAlive:boolean, pidIsRuntime:boolean, isReady:boolean}>} o.files
 * @param {Array<{pid:number, kind:'aiserver'|'ai-agent', startedAt:number|null}>} o.processes
 * @param {string|null} o.currentSocket  网关当前连的 socket 文件名（不带路径），如 'vscode_ai_agent_1.7.16_adbbe.sock'
 * @param {number} [o.graceMs=600000] 保护区（秒级以下的文件/进程一律不动）
 * @param {boolean} [o.inventoryOk=false] 进程清单是否可信（不可信时"活着的 pid"一律不动）
 * @returns {{removeFiles:Array<{path:string,reason:string}>, killProcesses:Array<{pid:number,kind:string,reason:string}>, stats:object}}
 */
function decideRuntimeGc(o = {}) {
  const now = Number(o.now) || Date.now();
  const graceMs = Math.max(60e3, Number(o.graceMs) || 600e3);
  const files = Array.isArray(o.files) ? o.files : [];
  const procs = Array.isArray(o.processes) ? o.processes : [];
  const currentSocket = o.currentSocket ? String(o.currentSocket) : null;

  const removeFiles = [];
  const stat = { staleFiles: 0, stalePids: 0, orphanAiserver: 0, keptFiles: 0 };

  // ---------- ① 找出「还活着、且确实属于运行时」的 .ready 记录 ----------
  const liveReadyPids = new Set();
  const readyByName = new Map();
  for (const f of files) {
    if (!f.isReady) continue;
    readyByName.set(f.name, f);
    if (f.pidAlive && f.pidIsRuntime && f.readyPid) liveReadyPids.add(Number(f.readyPid));
  }

  // 当前通道对应的 pid（网关正在用，绝不能动）
  let currentPid = null;
  if (currentSocket) {
    const cur = readyByName.get(currentSocket + '.ready') || readyByName.get(currentSocket.replace(/\.sock$/, '') + '.ready');
    if (cur && cur.readyPid) currentPid = Number(cur.readyPid);
  }

  // ---------- ② 文件：.ready 的 pid 已死或不是运行时进程 → 整对删（超过 graceMs）----------
  // 4.5.1 修：删除路径必须是**绝对路径**。原先这里返回的是"基名"（如 xxx.sock），
  // 而 4.4.0 改成多目录扫描后 server 侧直接用 r.path 去 unlink，相对路径会被解析到进程 cwd
  // ⇒ 每次都是 ENOENT 被静默吞掉，GC 实际上什么都没删、removedFiles 恒为 0。
  const staleBases = new Set();
  // 4.5.1 加固：只有「拿到可信的进程清单」时，才允许用「pid 活着但不是运行时进程」判定为过期（pid 被回收）。
  // 清单拿不到（pwsh 超时/报错）时，活着的 pid 一律不动 —— 否则会把当前 aiserver 的 trae-standalone-1
  // 这类「活着但不属于网关当前通道」的 socket 误删，直接把运行时注册关系打断。
  const inventoryOk = o.inventoryOk === true;
  for (const f of files) {
    if (!f.isReady) continue;
    const old = now - Number(f.mtime || 0) > graceMs;
    const pidDead = !f.pidAlive;
    const pidRecycled = inventoryOk && f.pidAlive === true && f.pidIsRuntime === false;
    const pidStale = pidDead || pidRecycled;
    if (!old) { stat.keptFiles += 1; continue; }
    if (!pidStale) { stat.keptFiles += 1; continue; }
    // 4.5.7：这里原来还有一行「if (!pidDead && !inventoryOk) 就保留」——它是**不可达代码**：
    // 走到这行必须 pidStale=true；而 pidStale 的两个来源里，pidRecycled 要求 inventoryOk=true，
    // 所以「!inventoryOk」时只能是 pidDead=true，与 !pidDead 矛盾。清单不可信时的保护
    // 实际由上面 pidRecycled 的定义提供（已由 test-runtime-gc「清单不可信 + pid 活着 → 不删」锁定）。
    if (f.readyPid === currentPid) { stat.keptFiles += 1; continue; }   // 当前通道的保护
    const absBase = String(f.path || f.name).replace(/\.ready$/, '');
    staleBases.add(absBase);
    if (pidDead) stat.stalePids += 1;
    stat.staleFiles += 1;
  }
  for (const absBase of staleBases) {
    removeFiles.push({ path: absBase, reason: 'ready 里的 pid 已死或不是运行时进程，且超过 grace' });
    removeFiles.push({ path: absBase + '.ready', reason: '与上面的 .sock 同组' });
  }

  // ---------- ③ 进程：没有任何活 socket 指向的 aiserver → 孤儿 ----------
  const killProcesses = [];
  for (const p of procs) {
    if (p.kind !== 'aiserver') continue;
    const pid = Number(p.pid);
    if (currentPid && pid === currentPid) continue;                 // 当前通道的 aiserver
    if (liveReadyPids.has(pid)) continue;                           // 有活 socket 指向它
    const age = p.startedAt ? now - Number(p.startedAt) : null;
    if (age != null && age < graceMs) continue;                     // 刚起来，可能还在初始化
    killProcesses.push({ pid, kind: p.kind, reason: '没有活 socket 指向它（孤儿实例）' });
    stat.orphanAiserver += 1;
  }

  return { removeFiles, killProcesses, stats: stat };
}

module.exports = { isRuntimeCmd, decideRuntimeGc };
