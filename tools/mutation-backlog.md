# 变异覆盖待办（backlog）

> 由 `test-mutation-backlog.cjs` 校验：本文件列出的模块必须**恰好等于**「可变异但还没有变异体」的集合。
> 加了变异体却没从本文件删行、或新增 lib 模块却没登记，测试都会红 —— 免得每轮靠嘴记"还剩几个"。

## 当前缺口（2 个）

这两个都属于**无法离线变异**（不是"忘了做"），理由写在表里：

| 模块 | 为什么无法做变异 | 优先级 |
| --- | --- | --- |
| `lib/aha.cjs` | ZeroMQ DEALER 客户端：判据全是 socket 生命周期与握手时序（连上/重连/心跳/超时），改一行就要真起一个 aiserver 才能观察差别；纯判据部分（`addonCandidates` / `findAddon`）已由 `test-platform-paths.cjs` 与 `test-addon-resolve.cjs` 覆盖 | 不做 |
| `lib/cdp.cjs` | Chrome DevTools 协议驱动：要真浏览器（`chrome-headless-shell`）才能跑，机器上没有就无法观察行为差异；纯判据部分（`pickBrowser` / `isHeadlessShell` / `launchArgs`）已由 `test-browser-pick.cjs` 覆盖 | 不做 |

## 规则

1. **只挑无本地依赖的模块**（`test-mutation-manifest` 会校验），因为变异方式是「原地改 → 跑 → 立刻恢复」。
2. 优先挑**判据类**函数（if/return 决定行为的），不挑 IO。
3. 每加一条变异体，就删掉本文件对应行；`test-mutation-backlog.cjs` 会核对。
4. 判定为**等价变异**的（改了没有可观测行为）不要硬塞，写进审查报告的"记录不修"里。
5. **纯判据部分可单独抽出来做**（4.5.17 的做法）：`creds` 原本整模块因"含网络/DPAPI"被归为不可变异，
   但把「按平台选目录」抽成 `resolveUserDirs()`、把 ACL 清单抽成 `aclPrincipals()` 之后，
   5 条变异都能在两端杀掉 —— **别用"有 IO"当整模块豁免的借口**，先看能不能抽出纯判据。

## 已完成（供回溯）

| 批次 | 模块 |
| --- | --- |
| 4.5.5 | `tools/e2e-parse.cjs`、`tools/doc-parse.cjs` |
| 4.5.7 | `stream-meta`、`model-health`、`runtime-gc`、`boot-warmup`、`heal-guard` |
| 4.5.8 | `tool-guard`、`request-validate` |
| 4.5.9 | `call-parse`、`settings-schema` |
| 4.5.10 | `trae.stripJsonc` |
| 4.5.11 | `error-respond`、`gateway-guard` |
| 4.5.12 | `guardian`、`health` |
| 4.5.13 | `runtime-age`、`models` |
| 4.5.14 | `metrics`、`runtime-fresh` |
| 4.5.15 | `healer`、`workspace-notice` |
| 4.5.16 | `cookie`、`attachments` |
| 4.5.17 | `creds`（`resolveUserDirs` / `aclPrincipals` / `aclPrincipalNames`） |
