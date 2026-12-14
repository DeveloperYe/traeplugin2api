// 运行时健康自检：把「通道 / 工作区 / 凭据」三项状态算成结构化结果，供 /healthz 使用。
// 纯函数（不读全局、不碰网络），便于单测；server.cjs 只负责把实时值取出来传进来。
function computeChecks(input) {
  const i = input || {};
  const checks = {};

  // 1) 上游通道：socket 连上且地址已知
  const socket = typeof i.socket === 'string' ? i.socket : '';
  const connected = i.connected === true;
  // 4.4.0：connected 只表示「有连接对象」，不代表对端还活着（2026-12-02 演练：aiserver 死后仍报 true 最长 45s）。
  // fresh = 最近 maxSilenceMs 内收到过入站帧（PONG/事件），没有新鲜度证据时按 connected 处理。
  const fresh = i.fresh === undefined ? (connected && !!socket) : i.fresh === true;
  checks.runtime = {
    ok: connected && !!socket && fresh,
    connected,
    fresh,
    lastPongAgeMs: i.lastPongAgeMs === undefined ? null : i.lastPongAgeMs,
    socket: socket || null,
    detail: !socket
      ? '没有可用的 aha socket（运行时未启动？）'
      : (connected && fresh ? '已连上上游' : (connected ? '连接在，但最近没有任何入站帧（运行时可能已死）' : '有 socket 但未连上（死 socket / 运行时已退出）')),
  };

  // 2) 工作区锚点：目录必须存在（create_chat_session 要求）
  const ws = typeof i.workspaceFolder === 'string' ? i.workspaceFolder.trim() : '';
  let wsExists = null, wsWritable = null;
  if (ws && i.fsExists) wsExists = !!i.fsExists(ws);
  if (wsExists && i.fsWritable) wsWritable = !!i.fsWritable(ws);
  checks.workspace = {
    ok: !!ws && wsExists === true && (wsWritable === null || wsWritable === true),
    path: ws || null,
    exists: wsExists,
    writable: wsWritable,
    detail: !ws
      ? '未配置 workspace_folder'
      : (wsExists === false
        ? 'workspace_folder 指向的目录不存在（上游会报 992501）'
        : (wsWritable === false ? 'workspace_folder 不可写' : '工作区可用')),
  };

  // 3) 凭据：有 JWT 且没有未消解的凭据错误
  const hasCreds = i.hasCreds === true;
  checks.creds = {
    ok: hasCreds,
    hasCreds,
    lastError: i.credsError || null,
    detail: hasCreds
      ? (i.credsError ? '有凭据但最近有续期错误：' + String(i.credsError).slice(0, 120) : '凭据就绪')
      : '没有可用凭据（面板「凭据」→ 立即续期 / 面板内登录）',
  };

  // 4) 运行时看护器（4.2.0）：只看「有没有人看着运行时」，不影响 ok —— 它缺失时服务仍能跑，
  //    但下一次运行时崩溃就没人拉起来（2026-12-01 事故）。放在 checks 里让外部监控能单独告警。
  const g = i.guardian && typeof i.guardian === "object" ? i.guardian : null;
  if (g && g.ok !== null && g.ok !== undefined) {
    checks.guardian = {
      ok: g.ok === true,
      mode: g.mode || null,
      checkedAt: g.checkedAt || null,
      detail: g.detail || null,
    };
  } else {
    checks.guardian = { ok: null, mode: "unchecked", checkedAt: null, detail: "尚未检查（启动后每 guardian_check_sec 检查一次）" };
  }

  checks.ok = !!(checks.runtime.ok && checks.workspace.ok && checks.creds.ok);
  return checks;
}

module.exports = { computeChecks };
