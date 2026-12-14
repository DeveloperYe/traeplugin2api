# 让 AI 帮你部署/维护（可直接粘贴的指令）

> 用途：把这份文件整段发给你的 AI（Claude / GPT / Cursor / 任何能执行命令的助手），
> 让它按固定顺序部署、自检、排障，**不要自己发明步骤**。
>
> 本版对应 2026-11-25 的代码（README 4.0.70）：含运行时自愈（healer）、5 秒看护（watch-runtime）、
> 独立预热（warm-runtime）、版本自检（check-version）、模型名校验、凭据 ACL 加固，
> 以及 **空闲看门狗可配（`idle_timeout_ms`）、空帧保活（`stream_keepalive_ms`）、
> 按模型标注上下文/输出容量（四张 override 表）、打满上限标 `finish_reason=length`**。
>
> **完整配置清单见 [CONFIG.md](CONFIG.md)**（50 个键 + 17 个环境变量，逐条对过代码）。

---

## 0. 给 AI 的一句总要求

> 用仓库自带的脚本部署与排障，**不要手写解包/启动/下载逻辑**；
> 每步执行完贴出完整输出；失败最多重试 2 次，然后把日志贴回来；不要改仓库外的东西，不要 `git push`。

---

## 1. 可直接粘贴的提示词（把 `<...>` 换成你的路径）

```
环境：Windows + PowerShell 7，Node.js ≥ 20。
网关目录：<网关目录，例如 D:\apps\trae2api>
运行时根：<运行时根，例如 D:\apps\trae2api-runtime>

请严格按顺序执行，不要自创步骤、不要 git push、不要替我登录：

1) cd <网关目录>
   git pull                       # 没有 git 就跳过，改用我提供的最新代码包

2) 版本自检（先看缺什么，再决定更新哪些文件）：
   node deploy\check-version.cjs --dir <网关目录>

3) 部署/更新运行时（幂等，已部署会秒退）：
   pwsh -NoProfile -ExecutionPolicy Bypass -File deploy\bootstrap-runtime.ps1 -Root <运行时根>

4) 装自带浏览器内核（约 120 MB，失败不阻塞）：
   node deploy\fetch-browser.cjs --dir <运行时根>\runtime\browser
   node deploy\fetch-browser.cjs --dir <运行时根>\runtime\browser --status

5) 确认「只有一个监护人」，再启动运行时：
   Get-CimInstance Win32_Process | ? { $_.CommandLine -match 'watch-runtime|supervise\.ps1' } | select ProcessId,CommandLine
   Get-CimInstance Win32_Process -Filter "Name='node.exe'" | ? { $_.CommandLine -match 'aiServerMainV2' } | select ProcessId
   pwsh -NoProfile -File start-runtime.ps1 -Root <运行时根>
   # 若上面发现旧 supervise 计划任务在跑，先停用它，避免双看护打架：
   # Disable-ScheduledTask -TaskName 'trae-runtime-super'

6) 验收（全部贴给我）：
   - Get-ChildItem <运行时根>\runtime\aha\aha -Filter *.sock     → 至少一个 vscode_ai_agent_*.sock
   - curl.exe -s http://127.0.0.1:18790/healthz                  → 含 "connected":true
   - curl.exe -s -H "Authorization: Bearer <api_key>" http://127.0.0.1:18790/api/status
                                                                 → models 数量、heal 字段、creds.hasCreds
   - Get-Content <网关目录>\data\trae2api.log -Tail 30           → 出现「握持成功」/「[probe] … 启动」/「[warm] … 完成」

7) 把 1–6 的全部输出贴给我。不要执行登录（我自己在面板点）。
```

---

## 2. 脚本速查（都在仓库里，AI 直接用）

| 命令 | 作用 | 关键参数 |
|---|---|---|
| `node deploy/check-version.cjs --dir <部署目录>` | **版本自检**：54 项逐项 ✓/✗ 是否含最新修复（含 4.0.60–4.0.72 的全部能力） | `--json` 便于解析；退出码 0=全具备 |
| `node deploy/watch-runtime.cjs --dest <运行时目录>` | **常驻看护**（默认 5s）：崩了立刻拉起+预热；进程活着但链路挂死时让网关自愈 | `--interval 3`、`--no-warm`、`--no-heal`、`--dry-run` |
| `node deploy/warm-runtime.cjs --dest <运行时目录>` | **独立预热**（不依赖网关）：连 AHA 拉目录 + 一次极小 chat | `--model`、`--timeout-ms`、`--dry-run` |
| `node deploy/fetch-browser.cjs --dir <目录>` | 下载/裁剪 chrome-headless-shell | `--status`（只复查）、`--force` |
| `pwsh start-runtime.ps1 -Root <运行时根>` | 一条命令起运行时并等到 `connected:true` | `-Restart`（先停再起）、`-Foreground`、`-WatchInterval 3`、`-LegacySupervise` |
| `POST /api/heal` | 手动触发运行时自愈（网关执行，含 inflight 保护） | 需 `Authorization: Bearer <api_key>` |
| `pwsh deploy/bootstrap-runtime.ps1 -Root <根>` | 解包 VSIX 部署运行时 | `-Force`、`-NoBrowser` |
| `pwsh deploy/setup.ps1` | 一键部署网关（含内核） | `-NoBrowser`、`-DryRun` |

---

## 3. 铁律：只能有一个「监护人」

| 监护方式 | 说明 |
|---|---|
| `deploy/watch-runtime.cjs`（推荐） | 5 s 轮询：发现崩溃立刻拉起并**自动预热**；同时看网关 `heal` 状态 |
| `supervise.ps1`（旧） | 15 s 轮询，只保进程、不预热 |
| 计划任务 `trae-runtime-super`（旧） | 跑的就是 `supervise.ps1` |

**两种同时跑 = 互相拉起 = 2 个 aiserver + 2 个 agent**，症状是 `connected` 在 true/false 之间反复跳。
升级时务必先停旧的：

```powershell
Get-ScheduledTask -TaskName 'trae-runtime-super' | Select-Object TaskName,State
Disable-ScheduledTask -TaskName 'trae-runtime-super' -ErrorAction SilentlyContinue
Get-CimInstance Win32_Process | ? { $_.CommandLine -match 'watch-runtime|supervise\.ps1' } | select ProcessId,CommandLine
Get-CimInstance Win32_Process -Filter "Name='node.exe'" | ? { $_.CommandLine -match 'aiServerMainV2' } | select ProcessId
```

---

## 4. 配置速查（`data/config.json`，改完需要**重启网关**才生效）

> 只有面板「设置」页保存的那 8 项是即时生效的（`native_ban`、`tool_schema_depth`、`tool_block_budget`、
> `default_model`、`agent_type`+`default_agent_type`、`image_passthrough`、`workspace_folder`、`panel_password`+`api_key`）。
> 完整键表见 [CONFIG.md](CONFIG.md)。

| 键 | 默认 | 作用 |
|---|---|---|
| `api_key` / `panel_password` | 首次随机 | 面板与 `/v1` 鉴权 |
| `model_aliases` | `{}` | 把自定义模型名映射到真实 slug，例 `{"seed-2.1-turbo":"Doubao-Seed-2.0-Code"}` |
| `model_strict` | `true` | 未知模型名**拒绝**（避免上游静默用默认模型顶替）；`false` 则放行 |
| `tool_block_budget` | `24000` | 工具定义注入的字符预算；超了降级为「签名/仅名字」 |
| `tool_schema_depth` | `3` | 参数 schema 展开深度 |
| `native_ban` | `true` | 客户端带 tools 时，禁止模型自己用上游原生工具（Read/Grep/**WebSearch**…） |
| `creds_auto_renew_hours` | `24` | 凭据自动续期间隔；`0` 关闭 |
| `runtime_heal` | `true` | 运行时挂死自动自愈总开关 |
| `runtime_heal_threshold` | `2` | 失败**权重和**达此值触发；真实对话超时权重 2（单次即可）、后台探测权重 1 |
| `runtime_probe_sec` | `15` | 空闲期存活探测间隔（`model_list` 心跳） |
| `runtime_probe_timeout_ms` | `10000` | 探测超时；超时即记一次失败 |
| `runtime_probe_grace_sec` | `120` | 启动/重启后的宽限时间，期间不计失败 |
| `runtime_heal_cooldown_sec` | `120` | 两次自愈的最小间隔 |
| `runtime_heal_window_sec` | `300` | 失败计数窗口 |
| `runtime_warmup_after_restart` | `true` | 重启后自动预热（目录 + 极小 chat） |
| `runtime_restart_wait_sec` | `90` | 重启后等待可重连的最长时间 |
| **`idle_timeout_ms`** | `600000`（生产 240000） | **空闲看门狗**：连续这么久无任何上游事件才断开，有事件在流的长请求不受影响 |
| **`stream_keepalive_ms`** | `20000`（生产 15000） | 流式静默时发 `delta:{}` 空帧；**只有真正的 chunk 才能重置客户端空闲看门狗，SSE 注释不算** |
| **`reasoning_abort_chars`** | `0`（关闭） | 思考超阈值且无正文 → 掐断 + 纠偏重试一次 |
| **`warmup_chat`** | `true` | 启动后跑一次极小 chat 预热（`TRAE2API_WARMUP=0` 关闭；启动后已有真实请求会自动跳过） |
| **`context_window_override`** | `{}` | 按模型覆盖上下文窗口（上游一律标 116000，实测 1,048,576） |
| **`prompt_max_tokens_override`** | `{}` | 按模型覆盖输入预算（上游一律 100000） |
| **`max_tokens_override`** | `{}` | 按模型覆盖输出上限（上游一律 16000）；**同时决定截断判定** |
| **`max_tokens_note`** | `{}` | 按模型附加备注，随 `/v1/models` 下发 |
| `model_max_tokens` | `16000` | 兜底输出上限（目录里查不到该模型时用它） |
| `workspace_folder` | 空（自动建） | 上游项目锚点；**必须是存在的目录**，否则 `create_chat_session` 报 992501 |
| `image_passthrough` | `true` | 图片透传（落盘 + 告知路径） |
| `workspace_check` | `"error"` | 客户端声明的工作目录不存在时直接 400（`warn` 只告警、`off` 关闭） |
| `workspace_check_writable` | `false` | 还要求该目录可写 |
| `workspace_notice` | `true` | 提示词里声明「上游锚点不是工作目录，以调用方声明为准」（见 README 4.0.47/4.0.54） |
| `workspace_notice_tail` | `true` | 末尾软性提醒「记得用正确的工作区目录」 |
| `workspace_declare_scope` | `"all"` | 声明识别范围（`all`=system+user；`system`=只认 system） |
| `agent_type` / `default_agent_type` | `chat`（示例配置填 `builder`） | 上游 agent 类型 |
| `instruction_style` | `"aligned"` | 工具说明措辞；`legacy` 不含【通道事实】段 |
| **`undeclared_tool_mode`** | `"feedback"` | 模型调了未声明的工具名：回灌给上游让它改（默认）/ `strip` 丢弃 / `passthrough` 旧行为 |
| **`undeclared_tool_retries`** | `1` | 回灌次数上限 |
| **`tool_aliases`** | `{}` | 模型自造名 → 已声明名 |
| **`call_position`** | `line-start` | 只认行首 CALL / `anywhere` 旧行为 |
| **`call_position_retry`** | `1` | 句中 CALL 回灌次数 |
| **`call_format`** | `fence` | CALL 形态：`fence` 代码块（默认）/ `raw` 裸行 |
| **`rate_limit_per_min`** | `0` | 每 key 每小时……每分钟上限（0=不限）；生产建议 240 |
| **`max_concurrent`** | `0` | 全局在飞上限（0=不限）；账号池实际并发约 3.3，生产建议 8 |
| `reasoning_context` | `"all"` | 历史思考回填：`off` / `last` / `all`（见 README 4.0.51） |
| `reasoning_context_max_chars` | `0` | 单轮思考截断上限（0=不限） |
| `reasoning_context_total_max_chars` | `0` | 思考总量上限（0=不限，超限时优先保留最近几轮） |

环境变量：`TRAE2API_AHA_DIR`（socket 目录）、`TRAE2API_AHA_ADDON`（zmq addon 路径，自包含部署可显式指定）、
`TRAE2API_AHA_PREFIX`（server-name 前缀）、`TRAE2API_AGENT_PREF`（优先 agent 通道）、`TRAE2API_BUNDLE`（运行时 bundle）、
`TRAE2API_BROWSER_DIR`（内核目录）、`TRAE2API_IDLE_TIMEOUT_MS`（覆盖 `idle_timeout_ms`，默认 600000）、
`TRAE2API_REQUEST_TIMEOUT_MS`（默认 0=不限）、`TRAE2API_WARMUP=0`（关启动预热）、`TRAE2API_AHA_DEBUG=1`、
`TRAE2API_DUMP_SSE=1`（打印每帧 SSE）、`TRAE2API_ALLOW_NO_AUTH=1`（无口令启动，仅本机调试）、
`TRAE2API_ANSWER_COMMANDS`（替 IDE 应答 aiserver 命令，默认关）、`TRAE2API_IMAGE_MAX_MB`（默认 20）。

---

## 5. 故障判定表（看到现象先查这里）

| 现象 | 首查 | 常见原因 / 处置 |
|---|---|---|
| 面板「IPC 断开 / 套接字 —」 | `GET /healthz` 的 `checks.runtime` | 运行时没起 → `start-runtime.ps1`；有旧 supervise 与 watcher 并存 → 停一个；死 socket → 重启运行时 |
| 一切看着正常但请求全空 | `GET /healthz` 的 `checks.workspace` / `checks.creds` | 这两项会直接给结论（目录不存在/不可写、凭据失效），比翻日志快 |
| `connected:false` 但进程都在 | `data/trae2api.log` 里 `[aha]`、`.sock.ready` 的 pid 是否存活 | 死 socket（agent 已退出但文件还在）→ 重启运行时；**双实例** → 只留一个 |
| 请求返回「上游返回空结果」 | 报错里的**输入 tokens 数**与日志 `[empty] … 上游状态=` | 输入远小于上下文上限 → 不是超限，看 IPC/白名单/重试 |
| `model not found: X` | `GET /v1/models` 的真实 slug | 用错名字（例如拿 display_name 当 id）；加 `model_aliases` |
| 面板「token-cache.json 缺失」+ `hasCreds:false` | 登录是否真的完成；`data/` 是否可写 | 登录没写缓存（旧版）→ 更新；ACL 只授了 Administrators → 新版会自愈 |
| 报「找不到 zmq addon」 | `node -e "console.log(require('./lib/aha.cjs').findAddon())"` | 自包含部署但没识别到 `<dest>/aiserver/prebuild/**/addon.node` → 更新；或设 `TRAE2API_AHA_ADDON` |
| `create_chat_session failed: Project folder does not exist (992501)` | `workspace_folder` 指向的目录 | 建目录；或改 `workspace_folder` |
| 重启后一直 `connected:false` | 日志 `[runtime] 网关已重连 …` / `⚠ 未能重连` | 看护没在跑 / 还在冷启；90 s 后仍失败看 aiserver 日志 |
| 模型答非所问、疑似换模型 | `[model]` 日志（别名/显示名映射）、`/v1/models` | 未知模型被上游用默认模型顶替（旧版）→ 更新（`model_strict`） |
| **客户端报 `pi-ai stream idle timeout after …ms`** | 该 provider 的 `streamIdleTimeoutMs`、`stream_keepalive_ms` | 客户端只认真 chunk，SSE 注释不算 → 靠 `stream_keepalive_ms`（默认 20 s）发空帧；或调大客户端阈值 |
| **界面长时间无字（像卡死）** | `[watchdog] 连续 …ms 无上游事件`；journal 的 `status` 与 `reasoningChars` | ① 零事件 = 上游流式失效，`idle_timeout_ms` 会兜底断开；② 一直有 reasoning 增量 = 正常长思考（实测 Pro 单轮 25.7 分钟、134,997 tokens） |
| **正文断在半句，`finish_reason:"length"`** | `completion_tokens` 是否恰好等于 `max_tokens` | 打满该模型在本通道的输出上限（Flash/qwen/glm/kimi/minimax 都是 16,000）；客户端按 `length` 续写 |
| **只出思考、正文 0 字（`status=empty_content`）** | journal `reasoningTokens` 是否 ≈ `completionTokens` | 思考与正文共享同一份输出预算被烧光 → 换模型 / 开 `reasoning_abort_chars` / 提示词要求先给结论 |
| **`/v1/models` 里上下文又是 116000** | 配置里四张 override 表是否存在 | 没配覆盖表，网关只能报上游声明值 → 按 [CONFIG.md](CONFIG.md) 第 1.4 节补齐 |

---

## 6. 验收标准（硬指标，别信「看起来成功」）

| 指标 | 期望 | 不满足说明 |
|---|---|---|
| `check-version.cjs` | 全部 ✓，退出码 0 | 部署落后，按缺失项更新文件 |
| `fetch-browser.cjs --status` | 打印 `自检: Google Chrome for Testing <版本>` | 内核没装好/缺系统库 |
| `<运行时根>\aha\aha\*.sock` | ≥1 个 `vscode_ai_agent_*.sock`（同名 `.ready` 里 pid 存活） | 运行时没起或 agent 已死 |
| `http://127.0.0.1:18790/healthz` | `"connected":true` **且 `checks.ok:true`** | 网关没接上运行时；`checks` 会指出是通道、工作区还是凭据的问题 |
| `/api/status` | `models` 非空、`creds.hasCreds:true`、`heal` 字段存在 | 目录/凭据/自愈未就绪 |
| 真实对话一次 | 有正文返回，耗时秒级 | 链路或模型配置问题 |
| `data/trae2api.log` | `[probe] 运行时存活探测已启动`、`[warm] … 预热完成`、`[aha] 握持成功` | 新代码没生效 |

---

## 7. 给 AI 的红线

1. **不要有两个监护人**：`watch-runtime.cjs` 与 `supervise.ps1` / 计划任务 `trae-runtime-super` 只能留一个；
2. **不要起第二个 aiserver**：`start-runtime.ps1` 会检测并告警，手工起前先查进程；
3. **不要用 `run-aiserver.cmd` 长期跑**：面板登录后网关会杀掉 aiserver 让它重启，没有看护就再也起不来；
4. **不要改 `deploy.json` 的 `root`**：它决定网关去哪个 `aha` 目录找 socket；
5. **不要删/覆盖 `data/`**：里面有 `config.json`、`token-cache.json`、`client-secret.txt`、请求日志；
6. **不要替用户登录**：面板「凭据」页要人扫码/收短信；
7. **不要为了「禁联网」去改 `native_ban`**：那是反方向（放开 CALL 协议）；想禁联网应给请求带 `tools`；
8. Linux 上以 root/容器运行时才需要 `--no-sandbox`（`TRAE_LOGIN_NO_SANDBOX=1`），普通用户不要开。

---

## 8. Linux 额外一步

自带内核仍需系统库，缺库时 `fetch-browser.cjs` 会把缺的 `.so` 与命令打出来：

```bash
sudo apt-get install -y libnss3 libnspr4 libasound2t64 libatk1.0-0t64 libatk-bridge2.0-0t64 \
  libatspi2.0-0t64 libcups2t64 libdrm2 libgbm1 libxkbcommon0 libxcomposite1 libxdamage1 \
  libxfixes3 libxrandr2 libpango-1.0-0 libcairo2
```

装完 `fetch-browser.cjs --status` 复查，`ldd` 无 `not found` 即可。Linux 的服务化脚本在 `feat/linux` 分支
（`deploy/linux/install-systemd.sh`，默认拉内核，`--no-browser` 跳过）。

---

## 9. 本版变更（给 AI 的上下文）

- 运行时自愈：`lib/healer.cjs`（失败带权重）+ 空闲探测 + `POST /api/heal`；
- 常驻 5 s 看护 `watch-runtime.cjs`（崩溃即拉起 + 自动预热）、独立预热 `warm-runtime.cjs`；
- 重启后**反复重连**（不要求 socket 名字变化）再预热；
- 模型名校验：别名 + display_name 匹配 + 未知模型 404（防上游静默替换）；
- 凭据 ACL：SYSTEM/Administrators/**当前用户**，收紧后回读自检，老坏文件读时自愈；
- `findAddon` 支持自包含运行时（`<dest>/aiserver/prebuild/**/addon.node`）与 `TRAE2API_AHA_ADDON`。

近期（4.0.60–4.0.70）与本文件相关的变化：

| 版本 | 变化 | 对你的影响 |
|---|---|---|
| 4.0.60 | 工具调用早公告（检测到 CALL 就先发 name-only `tool_calls`） | 工具调用的首帧延迟从 12.9 s 降到 0.2 s |
| 4.0.62 | 静默期发 `delta:{}` 空帧（`stream_keepalive_ms`） | 修客户端 `pi-ai stream idle timeout` |
| 4.0.63 | 空闲看门狗阈值可配（`idle_timeout_ms`），生产 240 s | 零事件的死等从 10 分钟缩到 4 分钟 |
| 4.0.64/4.0.66 | 打满模型上限标 `finish_reason=length`；判定改为**精确等于**上限 | 客户端能识别截断并续写，且不会把 Pro 的 16k~43k 误标 |
| 4.0.65 | `reasoning_abort_chars` 关闭（回 0） | 思考不再被网关主动掐断 |
| 4.0.67 | 上下文标注按官方输入上限（1M / 256K / 200K） | 客户端「获取可用模型」拿到真实窗口 |
| 4.0.68 | DeepSeek-V4-Pro 输出标注 128K + 备注（官方 384K） | 客户端按 128K 设 maxTokens |
| 4.0.69 | `/v1/models` 补兼容别名；面板显示容量 | Cline/Roo/LiteLLM 也能读到真实容量 |
| 4.0.70 | 面板模型表排版修复 | 表格不再溢出卡片 |
| 4.0.72 | `/healthz` 增加 `checks` 三项自检；断链时在飞 RPC 立即失败；`check-version` 补到 54 项 | 排障先看 `checks`，不用再猜；运行时崩了不会再有「卡住等超时」 |
| 4.0.73 | 未声明的工具调用回灌给上游让它自己改（`undeclared_tool_mode: feedback`） | 客户端不会再收到自己没声明的工具；模型偶尔写错名字能自愈 |
| 4.0.74 | 面板状态标签补全、错误汇总覆盖所有失败、客户端断开即中止上游、全局异常兜底、日志轮转、会话清理、`/v1` 限流 | 排障不再有盲区；客户端走了不再白烧 token；进程不会被漏 catch 带走 |
| 4.0.75 | 静默 catch 棘轮闸门；会话 Cookie 在 HTTPS 下加 `Secure`；自检补到 73 项；Linux 支持明确在 `feat/linux` | 新代码不再悄悄吞异常；反代 HTTPS 时 Cookie 更安全 |
| 4.0.76 | 清掉 5 处死代码（含整个 `lib/aiserver-client.cjs`）；流式异常路径补 `[DONE]`；`LOGIN_FAILS` 定期清理；新增死代码守卫测试 | 少一类「以为在跑其实没接线」的坑；流中断不再被客户端当成传输故障 |
| 4.0.77 | CALL 必须第一行（提示词硬化）；流式与解析共用行首判定；流式扣留 + 句中 CALL 回灌一次并剔除 | 不会再出现「正文里看到 CALL 行 + 同时收到 tool_calls」 |
| 4.0.78 | 新增 `call_format`：可选 ````call` 代码块形态（A/B 实测长参数快 2 倍、正确率相同） | 长参数任务首调用从 ~52s 降到 ~8s；代码块形态解析边界更稳 |
| 4.0.80 | 面板「设置 → 工具调用与限流」整行卡片（三列自适应），8 个键保存即热生效；校验抽到 `lib/settings-schema.cjs`（非法值 400 且不写入） | 换 CALL 形态/限流/别名不用再改文件重启 |
| 4.0.81 | 请求处理异常按「是否已发头」分别收尾（500 JSON / SSE error 帧 + [DONE]），不再让客户端挂住；面板补 6 个回灌计数；请求日志支持关键字与分页 | 网关自身崩溃时客户端能立刻拿到明确错误，不用等超时 |
| 4.0.82 | 新增 `/metrics`、`stream_options.include_usage`、并行多调用早公告、面板「工具自测」页；`X-Call-Format` 默认只对回环生效 | 可接 Prometheus；一次请求里第 2/3 个调用也能早出现；验形态不用 curl |
| 4.0.83 | 默认模型改 `DeepSeek-V4-Pro`（回落链 3 处 + `/v1/models` 加 `is_default`）；面板 chat/builder 说明按实测重写（chat 7 次 0 超时、builder 5 次 2 次超时） | 换默认模型不用改客户端；选错模式会挂 180~240s 的风险在面板上写明 |
| 4.0.84 | 查清 builder 卡死只发生在 DeepSeek-V4-Pro × builder（27/36，25%）；新增 `builder_fallback_ms` 空闲兜底（静默超阈值改 chat 重试一次）与审计字段 `agentType`/`builderFallback` | builder 偶发卡死从「无限等」变成「多一次 chat 的时间」；日常建议用 chat |
| 4.0.85 | 默认 agent 模式切 `chat`（热生效，config.json 双字段落盘），默认路径回归 8/8 通过（写/读/命令/并行/不该调用/长参数） | 去掉 builder 的 25% 卡死风险；需要上游代跑命令时单请求传 `agent_type: builder` 覆盖 |
| 4.0.86 | 请求日志加「模式/兜底」两列 + `?agent=` 筛选；限流（每分钟）与并发上限首次实测（3→2×429、并发 1→立即 429，均入审计）；chat 下 3 并行/长输出 6840 字/图片管线验证 | 排查时能直接按模式筛日志；限流行为不再是黑盒；图片是上游能力限制 |
| 4.0.87 | 状态判定抽到 `lib/status-map.cjs`（7 个纯函数）+ `test-status-map` 59 例；新增 `test-lib-coverage` 覆盖闸门与 `test-attachments` 28 例；新增 `test-http-integration` 46 例（真起子进程打 HTTP）；verify-docs 增加反向环境变量检查 | 失败状态与路由层从零覆盖变可回归；顺带修 `/v1/models` 抛错不回退缓存、8 类审计缺 agentType |
| 4.0.88 | 日志降噪（两条轮询命令占 87% 行 → 静默 + 每 500 次汇总）；`/api/settings` 未知键 400 且 `builder_fallback_ms` 可写；CONFIG.md §3 补全 16 个面板键；chat 请求体上限按图片上限放宽并返回 413（修 readBody 掐 socket 的 bug）；`n>1`/空 messages 400；`uncaughtException` 改优雅停机 | 排障时日志能看清；配置改动不再"以为改了"；贴大图不再莫名 400 |
| 4.0.89 | 新增 `lib/request-validate.cjs` 统一输入校验（畸形 tools/messages 不再 500、agent_type 白名单、n/content/role 收敛）；`saveConfig` 改 `.tmp`+`rename`、`loadConfig` 损坏时从 `.bak` 回退；工具名清洗防提示词注入；首启口令脱敏；图片抓取按 DNS 结果判私网 | 畸形请求变 400；断电写坏配置能自愈；提示词清单不可被伪造 |
| 4.0.90 | 首启默认改为「以 config.example.json 为模板」（原来手写 22 键且 agent_type=builder，与 4.0.85 的默认 chat 冲突、缺限流/超时保护）；删掉没人读的 port/host 死键；补 14 条首启回归断言 | 新部署开箱即 chat + fence + 全量保护项；输入校验拒绝也写审计（error=validate:<code>） |
| 4.0.91 | 启动时探测运行时看护器 `trae-runtime-super`：`runtime_heal` 开着但看护器不在 → 打 [SECURITY] 告警（2026-12-01 生产断流的直接原因：自愈杀了 aiserver，看护器处于 Disabled 没人拉起） | 自愈不再能单独把网关搞断流 |
| 4.0.92 | 扩展命令代答默认开启（`TRAE2API_ANSWER_COMMANDS=all`）+ 代答计数进 `/api/status`；兜底演练实测「杀 aiserver 后 31 秒自动恢复」；记录运维坑：改 `start-trae2api.ps1` 的环境变量必须重启**计划任务**（只重启 node 不生效） | 「运行时崩溃」从人工介入变 31 秒自愈；代答是否生效可量化 |
| 4.1.0 | 断流收尾：AHA socket 挂 error/close 且断链时通知在飞流 → 中途断开 5.8s 内回 `upstream_interrupted` 错误帧（原来一直挂到客户端超时）；`chat()` 的 await 全部走 `raceAbort`，客户端中止能真正打断上游等待（修 inflight 泄漏导致自愈被锁死）；未发正文时自动重试一次 | 断流不再挂死；自愈不再被在途请求挡死 |
| 4.1.1 | 第五轮复审修 3 处：已公告工具调用计入「已发送」（否则断流重试会给客户端重复工具调用）；`EADDRINUSE` 明确 `exit(3)` + 启动脚本退避 30s（原来每 5 秒撞一次，实测 29 次）；`_rpcOnce` 中止后不再注册流处理器（防泄漏） | 断流重试不再重复调工具；重启不再打风暴 |
| 4.2.0 | 哨兵化：看护器自检（计划任务 / watch.log 心跳两路，进 `/healthz` 的 `checks.guardian`）+ 运行时长寿回收（`runtime_max_age_hours`，默认关） | 看护器静默停掉能被发现（原来停了 7 天没人知道）；运行时跑多天可自动换新 |
| 4.2.1 | 归因纠正：`aha.lastTransportError` + `transportErrorSince()`，空结果守卫把「连接层超时」记为 `upstream_interrupted` 而不是 `upstream_empty` | 42 次「qwen 空回答」被证明是运行时的 RPC 超时，不再误导去换模型 |
| 4.2.2 | 面板筛选对齐（`builder` 族匹配 `builder_with_mcp`、补「仅警告」）+ journal 字段表（含 `statusDetail`） | 面板筛选项与后端判据不再漂移（有测试解析 HTML 断言） |
| 4.3.0 | 运行时残留回收：清死 `.sock/.ready`（pid 已死或被回收）+ 回收孤儿 aiserver，`runtime_gc_*` 配置、`/api/status.runtime_gc` | aha 目录 68 → 4 个文件；死 socket 不再被误当活通道 |
| 4.3.1 | aiserver 识别收紧到 4 个条件（`aiServerMainV2` + `aha-ipc-runtime-dir` + `--server-root` + `--aha-ipc-server-name`） | 不再把命令行里恰好含这些字样的诊断进程当 aiserver |
| 4.4.2 | 演练驱动：`/healthz` 增加 `fresh`（最近 45s 有无入站帧）+ `lastPongAgeMs`，`ok=连接&&fresh`；宽限期按「通道签名变化」重置且 `canHeal()` 在宽限期内不治愈；GC 兼清旧扩展目录 | 运行时死掉 20s 内告警（原来从不）；重启窗口内不再误杀刚拉起的运行时（原来反复断约 5 分钟） |
| 4.5.0 | `POST /api/heal` 加确认与健康门控（`lib/heal-guard.cjs`）：必须带 `confirm=heal`，运行时健康时返回 409 除非 `force:true`；拒绝时记 `[heal] 拒绝手动自愈：<code>` | 不会再有「运行时明明好的却被手动重启」的误触（演练里出现过一次） |
| 4.5.1 | 重启硬保证：新增 `lib/gateway-guard.cjs`（纯函数决策「保留谁/杀谁」+ CLI），`work\restart-gw.ps1` 改三档（`-Check`/`-DryRun`/执行）且**端口连续 3 次采样真空才启动**、启动后 60s 收敛；审查修 3 处（GC 相对路径致删不掉、清单缺失误删活 socket、重试前未清缓冲） | 重启不再出现「两个实例抢 18790」；GC 真正能删；不会误删当前 aiserver 的 socket |
| 4.5.2 | 三处体感改进：`lib/boot-warmup.cjs` 冷启动护栏（启动 90s 内、运行时未就绪才重试一次）；`/api/status` 增 `inflight`/`oldestInflightMs`/`inflightByModel`/`model_health`；journal 记 `firstByteMs` + 面板「首字」列；`/v1/models` 附 `x_health` | 重启后第一批请求不再速败；"卡住了吗"有数字可看；能区分"上游慢"与"后处理慢"；客户端可按健康挑模型 |
| 4.5.3 | 导出面收敛：摘掉 29 个全仓无人引用的导出（160 → 131）+ 新增 `test-unused-exports.cjs` 门禁（死导出必须 0，例外写 `tools/public-api-allow.json`）；17 处 5xx 全部补 `error.code`（含最外层兜底统一成 error 对象）；`tools/verify-e2e.cjs` 支持 `E2E_MODEL` | 死 API 面不再回长；客户端可按 code 分支而不是猜 HTTP 状态码；单个模型抖动不再让端到端整条红 |
| 4.5.4 | 34 处 4xx + 17 处 5xx 全部带 `error.code`（新增 `unknown_settings`/`invalid_settings`/`invalid_password`/`invalid_credentials`/`invalid_prompt`/`login_not_ready`/`forbidden` 等）；`test-p2-features` 断言升级为「4xx+5xx 全带 code」且**向前看 6 行**（多行对象也逃不掉）；`tools/verify-e2e.cjs` 增加 `E2E_PROMPT`/`E2E_STREAM`/`E2E_MIN_CHARS` 三个旋钮并支持非流式 | 客户端可以完全按 code 分支、不必猜 HTTP 状态码；端到端能验工具调用/长上下文/非流式等不同形态 |
| 4.5.5 | 端到端新增「工具调用形态」用例（带 tools 声明、断言 finish_reason=tool_calls 与参数合法 JSON）；解析判据抽成 `tools/e2e-parse.cjs`（26 例）+ `tools/doc-parse.cjs`（16 例），`verify-docs` 改用纯函数并自动核对 README 总数行；面板失败提示带 `code`（`errText()`） | 工具调用这条主路径有了端到端覆盖；用例数口径不再靠人手维护；面板排障能直接看到失败分类 |
| 4.5.6 | 测试口径从「文件名过滤」改成「内容标记 `@needs-runtime`」（`tools/test-files.cjs` + 13 例），修掉两起误伤：`test-keepalive`（含 live，21 例长期没跑）、`test-e2e-parse`（含 e2e，27 例从没跑）；新增仓库自带 runner `tools/run-tests.cjs`；变异测试进仓库（`tools/mutation-check.cjs` + `mutation-cases.json` + 清单自检 3 例）；端到端工具判据放宽到 `tool_calls`/`stop` 双接受 | 测试覆盖不再因命名而静默缺失；「测试是否有效」可用变异测试回答；兼容层不再误红 |
| 4.5.7 | 11 个测试加 `process.chdir(__dirname)`（此前只能从仓库根启动，从别处跑 10/11 直接崩）；变异清单 6→17 条并扩到 `lib/`（stream-meta / model-health / runtime-gc / boot-warmup / heal-guard / caps / status-map / ratelimit），17/17 被杀且全是断言型失败；变异工具改为「原地改 → 跑 → try/finally 恢复」（拷贝式会让 chdir 后的测试崩）；据变异结果删掉 `lib/runtime-gc.cjs` 里一段**不可达代码**（4.5.1 加固时加的），并把 `model-health` 的等价变异换成有意义的 p90 变异 | 测试可从任意目录/CI 单跑；变异测试覆盖生产判据函数，当场抓出一段死代码；工具自身的假阴性也修掉了 |
| 4.5.8 | 变异清单 17→22 条，补齐对外行为最相关的 `lib/tool-guard.cjs`（归一化、别名归一化键）与 `lib/request-validate.cjs`（agent_type / role / tool_choice 白名单）；`tools/mutation-check.cjs` 增加 `--only <子串>` 过滤；据变异结果修掉 3 个测试洞，其中一个根因是断言写成 `CONST.every(...)`（**拿常量测自己**，恒真） | 白名单类回归不再漏；变异清单可增量跑；揭示并消灭了一类"看起来在测、其实恒真"的断言 |
| 4.5.9 | 新增「断言质量」闸门（`tools/assert-quality.cjs` + 6 例）：扫常量自证/自比/长度恒真/写死真/常量当参数，全仓 56 个测试文件 0 命中，带 `tautology-ok:` 豁免；变异清单 22→28 条（`call-parse` 词边界/strict/位置违规，`settings-schema` 三处白名单与边界），28/28 被杀，顺带删掉 `call-parse` 里从未引用的 `CALL_WORD` 死常量，并补 5 个测试洞；端到端新增流式工具调用用例 `toolChatStream()`（`E2E_TOOL_STREAM=0` 可跳） | 恒真断言从"只能靠变异测试偶然发现"变成 CI 常驻检查；流式 tool_calls 这条主路径有了端到端覆盖 |
| 4.5.10 | **修 `stripJsonc` 静默改配置**：旧实现对整段文本跑 `/,(s*[}]])/g`，字符串里的 `,}`/`,]`/`{2,}` 会被吃掉一个逗号（提示词/正则风格值受影响，不报错）；改为扫描时就地判断并跳过注释。新增死常量闸门 `tools/dead-const.cjs` + `test-dead-const.cjs`（10 例，扫 49 个源文件）。变异清单 28→34 条（`stream-call` 两个阈值、`workspace-declare` 分隔符/关键词、`stripJsonc` 两条），34/34 被杀；识别并移除 1 条等价变异（`isAbsolute` 附加条件不可达）。端到端补「多工具」用例 `toolChatMulti()`（声明 3 个工具、校验选中项与参数形状），新增 `E2E_MULTI_TOOL` / `E2E_MULTI_TOOL_PROMPT` | 配置不再被静默改写（这类问题原本只能靠"感觉不对"发现）；死常量从"审计脚本偶然发现"变成 CI 常驻；工具选择路径有了端到端覆盖 |
| 4.5.11 | 变异清单 34→39 条，补 `lib/error-respond.cjs`（destroyed 判定 / SSE 头判定 / 文案带原始 message）与 `lib/gateway-guard.cjs`（优先保留监听者 / 并列取 pid 小者）；修清单自检误报判据（片段在文件里另有出现就误判"变异无意义"，改为比较替换后文本是否变化）；JSONC 加**不动点性质**测试（`stripJsonc(JSON.stringify(x)) === JSON.stringify(x)`，21→24 例）；端到端补「工具历史」用例 `toolHistoryTurn()`（assistant.tool_calls + role:"tool" 的第二轮请求），新增 `E2E_HISTORY` | 兜底应答与多实例收敛这两条"出事就整站不可用"的路径有了变异回归；配置解析有了不靠穷举的性质测试；客户端调完工具后的第二轮请求路径有端到端覆盖 |
| 4.5.12 | 变异清单 39→45 条，补 `lib/guardian.cjs`（任务状态大小写 / 心跳阈值 / unknown 判定）与 `lib/health.cjs`（**fresh 恒真** / 工作区可写 / 工作区存在性）；补 5 条 `fresh` 回归（此前 4.4.0 修的那件事**没有任何用例**）+ 1 条 guardian unknown 边界；端到端加可选重试 `E2E_RETRY`（默认 0 严格，只作用于 5 条上游依赖用例）；`tools/run-tests.cjs` 加 `--only <子串>` 并区分跳过原因 | 「运行时已死仍报健康」这类判错有了变异回归；端到端可压低上游抖动造成的偶发红；测试可按需跑 |
| 4.5.13 | 变异清单 45→51 条，补 `lib/runtime-age.cjs`（**1 个在途请求也不许回收** / `maxAgeHours=0` 语义 / 冷却期）与 `lib/models.cjs`（别名大小写 / 目录精确匹配 / 显示名匹配）；变异覆盖缺口改成可核对清单 `tools/mutation-backlog.md` + `test-mutation-backlog.cjs`（清单必须恰好等于真实缺口，当前 21/30 覆盖、缺口 9）；端到端用例可勾选 `E2E_ONLY=chat,tool`；修掉 `test-model-alias` / `test-runtime-healer` 的**硬编码绝对路径**（换机器就跑不起来） | "打断唯一在途请求"与"静默换模型"这两类有了变异回归；覆盖缺口不再靠嘴记；端到端可按需快跑；测试可移植性修复 |
| 4.5.14 | 变异清单 51→58 条，补 `lib/metrics.cjs`（空分位返 null / ceil 取分位 / 重复 HELP / 标签转义）与 `lib/runtime-fresh.cjs`（**connected 严格 true** / 无时间戳不误报 / 45s 静默窗口）；新增可移植性闸门 `tools/portability.cjs` + `test-portability.cjs`（15 例）：查 require/fs 绝对路径、Windows 专属命令、Windows 环境变量，且刻意不误报"作为被测数据的 Windows 路径"；变异 backlog 缺口 9→7 | 监控指标的口径与新鲜度判据有了变异回归；"靠环境巧合才绿"的测试从此会被静态扫出来 |
| 4.5.15 | **修 `lib/creds.cjs` 在 Linux 上模块加载即抛错**（`path.join(process.env.APPDATA,…)` ⇒ TypeError ⇒ server.cjs 顶层 require 崩 ⇒ feat/linux 起不来），改为按平台取目录 + DPAPI 前置平台判断 + 可读错误（WSL Ubuntu2604/node v22 新旧对照实测）。**在真 Linux 上跑全量单测**并修掉 3 个只在 Linux 红的文件：`test-creds-acl`（又一处硬编码绝对路径 + Windows 专属 icacls）、`test-attachments`（mtime 断言在 DrvFs 上倒退 -491ms）、`test-platform-paths`（依赖本机真实运行时 → 改自建 fixture）。`lib/healer.cjs` 的 `noteFailure` 在自愈进行中不再谎报 true。变异 58→66 条（healer 7 + workspace-notice 1）。新增 `test-platform-load.cjs`（剥掉 Windows 变量后 34 个 lib 模块必须可 require）、`test-e2e-keys.cjs`（E2E_ONLY 声明与接线一致）、`@windows-only` 内容标记（非 Windows 显式跳过）、间接绝对路径 require 检测；可移植性扫描扩到 `lib/ + server.cjs` |Linux 分支从「起不来 / 3 个测试红」变成「**Windows 63 文件 1443 例、Linux 62 文件 1425 例，双端 0 失败**」，变异在两端都 66/66；平台假设从"偶然发现"变成常驻闸门 |
| 4.5.16 | 变异 66→74 条，补 `lib/cookie.cjs`（多跳代理取第一段 / HTTP 不加 Secure / `Max-Age=0` 省略 / 取整）与 `lib/attachments.cjs`（TTL 判向 / 命中刷 mtime / **SSRF 漏 IPv6 ULA 与 169.254 云元数据**）；4 条存活全是真实覆盖空洞 → 导出 `isPrivateIp` 并加内网/公网矩阵、补 `cleanup()` 的 TTL 用例、把 cookie 的 Max-Age 子串断言改成精确匹配（`test-attachments` 32→51 例）；新增 `tools/verify-both.cjs`（本机 + WSL 各跑全量单测与变异并对比，退出码三分：0 过 / 1 失败 / 2 Linux 端不可用）；README 里写明 **Linux 不随包提供 .node**，必须装扩展或设 `TRAE2API_AHA_ADDON` | 面板登录态的四个属性组合与图片抓取的 SSRF 判据都有变异回归；跨平台验证从手工变成了脚本，且"跳过"与"失败"不再混淆 |
| 4.5.17 | **SSRF 的 DNS 判据做成可注入并补测**（`assertPublicAddrs(host, lookup)` / `saveRemoteUrl(url, ms, {lookup})`）：163.254… 云元数据、IPv6 ULA、混合列表、空结果/解析抛错共 7 条；`creds` 抽出 `resolveUserDirs` 与 `aclPrincipals` 两个纯判据（新增 `test-creds-pure.cjs` 12 例、两端都跑），把上轮"含 IO 不可变异"的自我豁免推翻，5 条变异全杀；新增**发布闸门** `tools/verify-release.cjs`（默认含 Linux，`--skip-linux` 退 3 并在屏上写明"不证明 feat/linux 能跑"），`run-tests` 单跑时打"只跑了本机"提醒；变异 74→81 | 图片抓取的 SSRF 第二道防线从死代码变成被 7 条用例钉住；凭据的平台判据两端可测可变异；"只在本机绿"有了硬入口拦截 |
| 4.5.18 | `test-attachments` 补 **真实 DNS 对照**（默认跳过，`TRAE2API_LIVE_DNS=1` 开启：公网放行 / localhost 拒绝 / 不存在域名当解析失败 / 真实与注入结论一致）；新增**发布凭据** `tools/release-gate.cjs`（15 例）+ `verify-release` 通过时把发布凭据写到 `data/` 下，**推送脚本前置检查**（HEAD/分支/本机/Linux/变异全杀/6 小时保鲜期，不过就退 1）；`release-gate.cjs` 因 lib 不许孤儿模块而移到 `tools/`（闸门拦住了闸门自己的位置错误）；变异 81→96 条（status-map 6 / request-validate 4 / release-gate 5） | "忘了跑发布闸门"从靠记性变成机器拦截；真实 DNS 与注入路径行为一致有了证据；状态判定与请求校验的剩余判据全被钉住 |
| 4.5.19 | **并发互斥做成机器约束**：`tools/run-lock.cjs`（12 例）——`mutation-check` 原地改文件期间拿锁，`run-tests` 查到占用就**退 3**（与通过 0 / 失败 1 区分），`verify-release` 把退 3 标成 🚫 并在汇总里说明"被占用，不是失败"；判据含"pid 已死视为陈旧"（强杀残留）与"30 分钟过期"（防 pid 复用）。`verify-release` 加 `--only <子串>` 透传，并把此前漏登记的 4 个闸门（test-files/test-creds-pure/test-release-gate/test-run-lock）纳入发布闸门清单。变异 96→105 条（boot-warmup 3 / heal-guard 3 / run-lock 3） | 十七、十八两轮各踩一次的"审计与变异并发造出假故障"从靠人记得变成机器拦截；改文档时不必全跑 13 道闸门 |
| 4.5.20 | **慢文件报告**（`tools/timing.cjs` 16 例）：`run-tests` 记录每个文件耗时，用中位数比 3 倍，超出单列一行（只提示不改退出码，中位数为 0 时不报）——第十九轮那个偶发红的集成测试一直是全量最慢的几个之一，却因看不见耗时只能靠猜。**锁会告诉你等什么**：锁里记 `cmd`，新增 `describeLock`（12→18 例）——被挡时输出「等 mutation-check（node tools/mutation-check.cjs）（pid 10612，已跑 42s）跑完再试」，边界含"无 cmd 不出空括号 / pid 非法用 ? / 时钟倒退不出负数"。变异 106→116 条（models 5 + settings-schema 5 + run-lock 1），**一开始 6 条存活全是真空洞**（建议列表过滤与上限、畸形目录项、空字符串提交、长度边界），补 11 条用例后全杀 | 偶发红这类问题不再只能靠猜；被锁挡住时知道等哪条命令；四处判据第一次被钉住 |
| 4.5.21 | **上游「数据库忙」可归因 + 安全重试**。2026-12-05 03:55 真实故障：DeepSeek-V4-Pro 等 132 秒后报 `database is locked`（SQLite `code: 5`），根因是 ai-agent 的本地库（实测 1216 MB / WAL 10 MB、进程独占打开）写不进去，与网关无关。新增 `lib/upstream-error.cjs`（16 例）把上游错误归成 db-locked / runtime-not-ready / rate-limited / model-unavailable / unknown 并各给一句可操作建议（含误命中反例）；`diagnoseEmpty` 增加 db-locked 分支，不再给「IPC 是否已连接」这种误导建议；`server.cjs` 在**一个字都没发给客户端**时自动重试一次（800ms 退避，只一次），已吐过内容则不重试但消息附建议。变异 117→121 | 40–640ms 的速败能自动救回；132 秒长尾这类无法缩短，但用户至少知道「不是我的请求有问题、重启运行时能解」 |
