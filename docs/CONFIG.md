# 配置参考（`data/config.json` / 环境变量 / 面板设置）

> 本文是**唯一权威**的配置清单：每一行都对应代码里真实读取的位置，写完用脚本逐条校对过（见文末「校对方式」）。
> 对应版本：README 4.0.70（2026-11-25）。
>
> **生效方式**
> - 改 `data/config.json` → **重启网关**才生效（启动时 `loadConfig()` 读一次）。
> - 面板「设置」页保存 → 下列键**即时生效、自动写回 config.json**：
>   `native_ban`、`tool_schema_depth`、`tool_block_budget`、`default_model`、`agent_type`（同时写 `default_agent_type`）、
>   `image_passthrough`、`workspace_folder`、`panel_password`（同时写 `api_key`）。
> - 环境变量 → 进程级，优先级高于同名配置（见第 2 节）。

---

## 1. 配置文件键

### 1.1 鉴权（必填，缺了网关拒绝启动）

| 键 | 默认 | 说明 |
|---|---|---|
| `panel_password` | 首次随机 16 位 | 面板登录口令，**同时是 `/v1/*` 的 Bearer key**。为空或仍是 `CHANGE_ME` 占位值时网关退出码 2 |
| `api_key` | 同 `panel_password` | 单独指定 `/v1/*` 的 key；留空则等于口令 |

### 1.2 工作区（上游项目锚点）

| 键 | 默认 | 说明 |
|---|---|---|
| `workspace_folder` | 空（首次自动建 `~/trae2api-workspace`） | 写进 Trae 请求的**锚点目录**。它只用于让上游 `create_chat_session` 有合法项目，**不是**模型读写文件的工作目录 |
| `workspace_check` | `error`（代码默认；示例配置与生产用 `warn`） | 客户端在提示里声明的工作目录不存在时的行为：`error`=400 拒绝；`warn`=放行 + 响应头 + 日志；`off`=不校验 |
| `workspace_check_writable` | `false` | `true` 时还要求该目录可写 |
| `workspace_declare_scope` | `all` | 从哪里识别「调用方声明的工作目录」：`all`=system+user 消息；`system`=只认 system |
| `workspace_notice` | `true` | 在提示词里加【工作区归属】段，声明「网关锚点无效、以调用方声明为准」 |
| `workspace_notice_tail` | `true` | 在提示词末尾加【工作区提醒】段 |

### 1.3 模型与工具桥（提示词层 CALL 协议）

| 键 | 默认 | 说明 |
|---|---|---|
| `default_model` | 空 | 请求没带 `model` 时用哪个；空则取上游目录第一个 |
| `model_aliases` | `{}` | 自定义名 → 真实 slug，例 `{"seed-2.1-turbo":"Doubao-Seed-2.0-Code"}` |
| `model_strict` | `true` | 未知模型名直接 404（防止上游静默用默认模型顶替）；`false` 放行 |
| `native_ban` | `true` | 禁用上游原生工具（Read/Grep/WebSearch…），只允许走提示词层 `CALL` 协议 |
| `tool_schema_depth` | `3` | 工具参数 schema 展开深度（full → signature → names-only 降级链） |
| `tool_block_budget` | `24000` | 工具说明注入的字符预算；超预算自动降级 |
| `instruction_style` | `aligned` | 工具说明措辞：`aligned`（默认）/ `legacy`（老措辞，**不含【通道事实】段**） |
| `undeclared_tool_mode` | `feedback` | 模型写了**未声明**的工具名时怎么办：`feedback`=回灌给上游让它自己改（默认）／`strip`=丢弃该 CALL 按正文返回／`passthrough`=旧行为（原样转发，客户端会收到没声明的工具） |
| `undeclared_tool_retries` | `1` | `feedback` 模式下最多回灌几次（`0` 等同 `strip`） |
| `tool_aliases` | `{}` | 模型自造名 → 已声明名，例 `{"写文件":"write_file"}`；匹配顺序：完全相等 → 忽略大小写/下划线 → 别名 |
| `call_position` | `line-start` | CALL 位置约束：`line-start` 只认行首（与流式判定同一真源，句中 CALL 视为违规）／`anywhere` 旧行为（任意位置都算调用） |
| `call_position_retry` | `1` | CALL 写到句中时回灌几次让模型重写成第一行；`0` = 不回灌（直接剔除该 CALL 按正文返回） |
> `call_format` / `call_position` / `call_position_retry` / `undeclared_tool_mode` / `undeclared_tool_retries` /
> `rate_limit_per_min` / `max_concurrent` / `tool_aliases` 这 8 个键可以在**面板「设置 → 工具调用与限流」**里直接改，保存即热生效（不用重启）。
> 其余键仍需编辑 `data/config.json` 后重启。
| `call_format` | `fence` | CALL 形态：`fence` 用 ` ```call ` 代码块包住调用（**默认**，实测长参数任务快 2 倍）／`raw` 裸 CALL 一行。请求头 `X-Call-Format: raw|fence` 可**按请求覆盖**（诊断与 A/B 用，优先级高于配置） |
| `allow_call_format_header` | `false` | 允许**非本机回环**客户端用 `X-Call-Format` 头按请求切换 CALL 形态（默认只对回环生效） |
| `builder_fallback_ms` | `0` | 仅 `agent_type=builder` 生效：同一轮静默超过该毫秒数就中止并**改用 chat 重试一次**（0 = 关闭；生产用 45000）。背景见 README 4.0.84 |
| `agent_type` / `default_agent_type` | `chat` | `chat` = 对话型、不自带工具（默认，实测 27 次 0 超时）；`builder` = 自带写入/终端工具，DeepSeek-V4-Pro 下约 25% 卡死（README 4.0.84）。单请求可用 body 的 `agent_type` 覆盖 |
| `default_agent_type` | 同 `agent_type` | 优先级更高：`default_agent_type` → `agent_type` → `chat` |

### 1.4 上下文 / 输出容量标注（`/v1/models` 与面板显示的值）

> 上游 `model_list` 对所有模型一律声明 `context_window=116000`、`prompt_max_tokens=100000`、`max_tokens=16000`，
> 三个数都不可信（实测上下文 1,048,576；DeepSeek-V4-Pro 单轮输出已到 134,997）。这四张表就是用来改成真实值的。

| 键 | 默认 | 说明 |
|---|---|---|
| `context_window_override` | `{}` | 按模型覆盖**上下文窗口**（同时作为 `context_length`、`max_input_tokens`、`limit.context` 下发） |
| `prompt_max_tokens_override` | `{}` | 按模型覆盖**输入预算**（`prompt_max_tokens`） |
| `max_tokens_override` | `{}` | 按模型覆盖**输出上限**（`max_tokens`、`max_output_tokens`、`limit.output`）；**同时是截断判定的上限值** |
| `max_tokens_note` | `{}` | 按模型附一句备注，随模型列表下发为 `max_tokens_note`（客户端可展示） |
| `model_max_tokens` | `16000` | 兜底值：某模型既不在 `max_tokens_override` 也不在上游目录里时用它判定截断 |

当前生产取值（依据官方文档 / 实测）：

| 模型 | 上下文 | 输出 | 依据 |
|---|---|---|---|
| DeepSeek-V4-Pro | 1,048,576 | 131,072 | 官方 CONTEXT LENGTH 1M / MAX OUTPUT 384K；实测单轮 134,997，故按已验证 128K 标注并加备注 |
| DeepSeek-V4-Flash | 1,048,576 | 16,000 | 官方 1M；本通道实测精确卡 16,000 |
| qwen-3.6-plus | 1,048,576 | 16,000 | 阿里云百炼 1M；本通道实测精确卡 16,000 |
| Doubao-Seed-Code / 2.0-Code | 262,144 | 16,000 | 火山方舟 256K（实测 258,861 tokens 通过） |
| glm-5 / glm-5.1 / glm-5v-turbo | 204,800 | 16,000 | 智谱 GLM-5 系列 200K |
| kimi-k2.6 | 256,144 | 16,000 | Moonshot Kimi K2.6 |
| minimax-m2.5 / m2.7 | 204,800 | 16,000 | MiniMax M2.x 204,800 |

### 1.5 流式 / 超时（长输出与「卡死」相关，重点看这里）

| 键 | 默认 | 说明 |
|---|---|---|
| `idle_timeout_ms` | number | `600000` | 连续多久没有上游事件就判空闲超时。**`0` = 不限时**（4.5.26 修：此前 0 会被 `\|\|` 吃掉变成 600000，设不上去） |
| `create_session_timeout_ms` | number | `120000` | `create_chat_session` 的单次 RPC 超时（原硬编码 45 s） |
| `send_message_timeout_ms` | number | `180000` | `send_message` 的单次 RPC 超时（原硬编码 90 s） |
| `subscribe_timeout_ms` | number | `120000` | `subscribe_events` 的订阅建立超时（原硬编码 60 s） |
| `stream_keepalive_ms` | `20000`（生产 `15000`） | **空帧保活**：流式静默超过该值就发一个 `delta: {}` 空 chunk（合法块，不污染内容）。用于重置客户端空闲看门狗——客户端只认真正的 chunk，**SSE 注释 `: ping` 不算** |
| `reasoning_abort_chars` | `0`（关闭） | 思考预算看门狗：思考字符超过该值且尚无正文 → 掐断并用纠偏提示重试一次。`0`=关闭；客户端 `max_tokens` 会把它压到 `min(配置值, max(4000, max_tokens×2))` |
| `reasoning_context` | `all` | 历史思考回填：`off` / `last` / `all` |
| `tool_result_hint` | `true` \| `false` \| string | `true` | 末条消息是工具结果时，在其后追加一句过渡语（内置文案见 `lib/trae.cjs` 的 `TOOL_RESULT_HINT`）。带这句的 2x2 实测：空手停 0/22、出 CALL 11/11、思考↓48%、耗时↓39%。`false`=关闭；字符串=自定义文案 |
| `empty_content_retry` | boolean | `true` | 只思考不输出（有思考、无正文、无 CALL）时，网关自动带强纠偏提示重试一次；重试的思考帧不重发。`false` 关闭。输出预算被思考打满（`capHit`）时不重试 |
| `reasoning_context_max_chars` | `0` | 单轮思考回填截断上限（0=不限） |
| `reasoning_context_total_max_chars` | `0` | 思考回填总量上限（0=不限） |
| `warmup_chat` | `true` | 启动后跑一次极小 chat 预热链路；`false` 或 `TRAE2API_WARMUP=0` 关闭。启动后已有真实请求时自动跳过 |

### 1.6 图片

| 键 | 默认 | 说明 |
|---|---|---|
| `image_passthrough` | `true` | 图片落盘并把路径告知模型（远程 URL 拒内网地址） |

### 1.7 凭据

| 键 | 默认 | 说明 |
|---|---|---|
| `creds_auto_renew_hours` | `24` | 自动续期间隔；`0` 关闭 |

### 1.8 运行时自愈（healer）

| 键 | 默认 | 说明 |
|---|---|---|
| `runtime_heal` | `true` | 运行时挂死自动自愈总开关 自愈只负责**杀** aiserver，必须配 `trae-runtime-super` 看护器（4.0.91 起启动时探测并告警） |
| `runtime_heal_threshold` | `2` | 失败**权重和**达此值触发；真实对话超时权重 2、后台探测权重 1 |
| `runtime_heal_window_sec` | `300` | 失败计数窗口 |
| `runtime_heal_cooldown_sec` | `120` | 两次自愈最小间隔（下限 30 s） |
| `runtime_probe_sec` | `15` | 空闲期存活探测间隔（下限 5 s） |
| `guardian_check_sec` | number | `300` | 看护器自检间隔（秒）。每轮同时探测「计划任务 trae-runtime-super」和「watch.log 心跳」，两者都不在时打 `[SECURITY] ⚠ 没有存活的运行时看护器` |
| `guardian_watchlog_stale_sec` | number | `600` | `watch.log` 多久没更新算「看护器已停」（秒）。watch-runtime.cjs 约每 1 分钟写一次心跳 |
| `runtime_max_age_hours` | number | `0` | 运行时连续运行超过这么多小时且当前空闲时主动回收一次（`0`=关闭）。ai-agent 跑多天会亚健康，按 168 起步比较稳妥 |
| `runtime_gc_enabled` | boolean | `true` | 是否定时清理运行时残留（见下面两条）。关掉后 aha 目录会持续堆积死 socket |
| `runtime_gc_sec` | number | `600` | 清理间隔（秒）。启动后 2 分钟先跑一次 |
| `runtime_gc_grace_sec` | number | `600` | 保护区（秒）：比这更新的文件/进程一律不动，避免误删刚启动的运行时 |
| `runtime_probe_timeout_ms` | `10000` | 探测超时（下限 3000 ms） |
| `runtime_probe_grace_sec` | `120` | 启动/重启后多少秒内不算失败（宽限） |
| `runtime_restart_wait_sec` | `90` | 重启后等待重连的最长时间 |
| `runtime_warmup_after_restart` | `true` | 重启后自动预热（目录 + 极小 chat） |

### 1.9 网关自动维护（别手改）

`local_project_id`、`local_project_id_tag`、`icube_language`、`version_code`、`plugin_channel`、`device_id` ——
这些由网关按上游握手结果写入；手改可能让 `create_chat_session` 失败。

### 1.10 兼容/遗留键

| 键 | 说明 |
|---|---|
| `pwd` | 仅 `deploy/watch-runtime.cjs` 读它（`api_key` 的旧别名），正常无需设置 |

> `deploy.json` 里的 `root` / `port` / `taskName` **不是** config.json 的键，是 `start-runtime.ps1` / `restart.ps1` / `start-trae2api.ps1` 的参数来源。

---

## 2. 环境变量

| 变量 | 默认 | 说明 |
|---|---|---|
| `TRAE2API_ROOT` | 网关目录 | `start-runtime.ps1` / `start-trae2api.ps1` 的根目录 |
| `TRAE2API_AHA_DIR` | 自动探测 | aha IPC 目录（含 `*.sock` 的目录） |
| `TRAE2API_AHA_DIR_RAW` | — | 不做归一化的原始 aha 目录（`lib/creds.cjs`） |
| `TRAE2API_AHA_ADDON` | 自动探测 | zmq addon 路径（自包含部署可显式指定） |
| `TRAE2API_AHA_PREFIX` | `trae-standalone-` | aha server-name 前缀 |
| `TRAE2API_AHA_DEBUG` | 关 | `1` 打印 AHA 收发细节 |
| `TRAE2API_ANSWER_COMMANDS` | 未设（=off） | 由网关替 IDE 应答 aiserver 的 `execute_command`：`off` / `poll`（只答两条轮询）/ `all`（连 `getAutoRunConfig`、`getRulesDetails`、`listFolder` 等一并代答）。**生产当前 `all`**（4.0.92）；生效情况看 `/api/status` 的 `aha_answered` / `aha_unanswered` / `aha_off` |
| `TRAE2API_IDLE_TIMEOUT_MS` | `600000` | 空闲看门狗阈值，优先于 `idle_timeout_ms` |
| `TRAE2API_REQUEST_TIMEOUT_MS` | `0` | 请求绝对时长上限（0=不限） |
| `TRAE2API_CREATE_SESSION_TIMEOUT_MS` | `120000` | `create_chat_session` 单次 RPC 超时，优先于 `create_session_timeout_ms` |
| `TRAE2API_SEND_MESSAGE_TIMEOUT_MS` | `180000` | `send_message` 单次 RPC 超时，优先于 `send_message_timeout_ms` |
| `TRAE2API_SUBSCRIBE_TIMEOUT_MS` | `120000` | `subscribe_events` 订阅建立超时，优先于 `subscribe_timeout_ms` |
| `TRAE2API_WARMUP` | — | `0` = 关启动预热 |
| `TRAE2API_ALLOW_NO_AUTH` | — | `1` = 无口令也启动（仅本机调试，持续告警） |
| `TRAE2API_DUMP_SSE` | — | `1` = 打印每帧 SSE（排障用，会很大） |
| `TRAE2API_AGENT_PREF` | — | 指定优先使用哪个 agent 通道（扩展通道/独立通道） |
| `TRAE2API_BUNDLE` | — | 指定 VSIX 解包出来的运行时 bundle 路径 |
| `TRAE2API_BROWSER_DIR` | 运行时内 | 登录浏览器内核目录 |
| `TRAE2API_BROWSER_VERSION` | 固定版本 | `deploy/fetch-browser.cjs` 下载的 chrome-headless-shell 版本 |
| `TRAE2API_IMAGE_MAX_MB` | `20` | 单张图片上限（MB） |
| `TRAE2API_IMAGE_MAX_MB`（同时影响请求体） | — | `POST /v1/chat/completions` 的请求体上限 = `max(8MB, 图片上限 + 4MB)`（默认 24MB）；超限返回 **413** `payload_too_large`。其它路由仍 8MB |
| `SEVEN_ZIP` | 自动探测 | `deploy/fetch-browser.cjs` 解压用的 7z 可执行文件路径 |
| `TRAE_LOGIN_HEADLESS` | 开 | 登录浏览器是否无头（`0` = 显示窗口，本机手工登录用） |
| `TRAE_MACHINE_ID` | 随机 | `deploy/install-from-vsix.cjs` 写入配置的机器标识（不设则每次随机生成） |

---

## 2b. `/v1/chat/completions` 的输入校验（4.0.89）

畸形输入统一返回 **400**，错误体 `{error:{message,type:"invalid_request_error",code,param}}`：

| code | 触发条件 | param 示例 |
|---|---|---|
| `invalid_request_error` | 请求体不是 JSON 对象（顶层不是 `{…}`） | `body` |
| `invalid_messages` | `messages` 缺失 / 非数组 / 空 / 元素不是对象 | `messages[0]` |
| `invalid_role` | `role` 不在 `system/developer/user/assistant/tool` | `messages[0].role` |
| `invalid_content` | `content` 不是字符串或数组；或为 null 但不是「assistant 带 tool_calls」 | `messages[0].content` |
| `invalid_tool_calls` | `tool_calls` 非数组 / 元素非对象 / 缺 `function.name` | `messages[1].tool_calls[0].function.name` |
| `invalid_tools` | `tools` 非数组 / 元素非对象 / 缺名字 | `tools[0]` |
| `invalid_tool_choice` | 字符串不在 `none/auto/required`，或对象缺 `function.name` | `tool_choice` |
| `invalid_agent_type` | 不在 `chat/builder/builder_with_mcp` | `agent_type` |
| `invalid_max_tokens` | `max_tokens` / `max_completion_tokens` 非有限数字或为负 | `max_tokens` |
| `invalid_n` / `unsupported_parameter` | `n` 非数字 / `n > 1` | `n` |
| `payload_too_large`（413） | 请求体超过 `max(8MB, 图片上限 + 4MB)` | — |

**继续宽容接受、不报错但也不生效**的字段（Trae 上游没有这些参数）：
`temperature`、`top_p`、`stop`、`response_format`、`seed`、`presence_penalty`、`frequency_penalty`、
`logprobs`、`top_logprobs`、`user`、`parallel_tool_calls`、`reasoning_effort`（后者见 `docs/REASONING-EFFORT.md`）。

---

## 3. 面板设置页能改什么

设置页共 **16 个可改键**（保存即时生效，不用重启），另有 1 个只能走 API：

**① 模型与通道**

| 键 | 面板控件 | 说明 |
|---|---|---|
| `agent_type` | `set-agent` | 上游 agent 模式（chat / builder / builder_with_mcp），同时写 `default_agent_type` |
| `default_model` | `set-model` | 默认模型（请求不带 model 时用） |
| `image_passthrough` | `set-image` | 图片是否落盘交给上游读图 |
| `workspace_folder` | `set-ws` | 工作区目录（会贴进提示词） |

**② 工具桥**

| 键 | 面板控件 | 说明 |
|---|---|---|
| `native_ban` | `set-ban` | 是否禁止上游用它自带的原生工具 |
| `tool_schema_depth` | `set-depth` | 工具定义注入深度 0-6（full / signature / 仅名字） |
| `tool_block_budget` | `set-budget` | 工具块字符预算 500-200000 |
| `call_format` | `set-callformat` | CALL 形态：`fence`（```call 代码块，默认）或 `raw` |
| `call_position` | `set-callpos` | CALL 是否必须在行首：`line-start`（默认）/ `anywhere` |
| `call_position_retry` | `set-callposretry` | 位置违规后重试次数 0-3 |
| `undeclared_tool_mode` | `set-undmode` | 未声明工具的处置：`feedback`（回灌重试，默认）/ `strip` / `passthrough` |
| `undeclared_tool_retries` | `set-undretry` | 未声明工具的回灌重试次数 0-3 |
| `tool_aliases` | `set-aliases` | 工具别名 JSON（最多 100 条，键值各 ≤64 字符） |

**③ 限流与口令**

| 键 | 面板控件 | 说明 |
|---|---|---|
| `rate_limit_per_min` | `set-rpm` | 每 key 每分钟请求上限（0 = 不限） |
| `max_concurrent` | `set-conc` | 同时在飞上限（0 = 不限；超限立即 429，不排队） |
| `panel_password` | `set-pwd` | 面板口令（API 提交字段名是 `new_password`；同时写 `panel_password` 与 `api_key`） |

**④ 只能在 API / 配置文件里改（面板没有控件）**

| 键 | 途径 | 说明 |
|---|---|---|
| `builder_fallback_ms` | `POST /api/settings` 或 `data/config.json` | builder 模式静默超过该毫秒数就改用 chat 重试一次（0 = 关闭，生产 45000） |

`POST /api/settings` 传了上面清单以外的键会直接 **400** 并回显可写键列表（4.0.88 起，之前是静默成功）。
其余键（容量覆盖、超时、自愈、工作区校验策略…）请直接编辑 `data/config.json` 后重启网关。

---

## 4. 校对方式（可复现）

```bash
# 1) 文档里提到的每个 config 键，代码里真的在读
node -e "const fs=require('fs');const s=fs.readFileSync('server.cjs','utf8')+fs.readdirSync('lib').map(f=>fs.readFileSync('lib/'+f,'utf8')).join('');const doc=fs.readFileSync('docs/CONFIG.md','utf8');const keys=[...doc.matchAll(/`([a-z_][a-z0-9_]{3,})`/g)].map(m=>m[1]);const miss=[...new Set(keys)].filter(k=>!/cfg/i.test(k)&&!s.includes(k)&&!doc.includes('doc'));console.log('代码里找不到的键:',miss)"

# 2) 面板显示值与接口一致
curl -s -H "Authorization: Bearer <api_key>" http://127.0.0.1:18790/v1/models | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{for(const m of JSON.parse(s).data)console.log(m.id, m.context_window, m.max_tokens, m.max_tokens_note||'')})"
curl -s -H "Authorization: Bearer <api_key>" http://127.0.0.1:18790/api/status | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{for(const m of JSON.parse(s).models)console.log(m.name, m.context_window, m.max_tokens)})"
```

两处输出必须逐行一致——它们共用 `modelCapacity()`（`server.cjs`）。

## 限流

| 键 | 默认 | 说明 |
|---|---|---|
| `rate_limit_per_min` | `0` | 每个 key（Bearer token，无 token 时用客户端 IP）每分钟最多多少次 `/v1/chat/completions`；`0` = 不限 |
| `max_concurrent` | `0` | 全局同时在飞上限；`0` = 不限。实测上游账号池并行约 **3.3**，设 6~10 比较合适 |

超限返回 `429` + `Retry-After`（秒），并记一条 `status=error / error=ratelimit:rate|concurrency` 的审计；
两档都默认关闭，行为与以前完全一致。

## 诊断开关（默认全关，仅排障时用）

| 环境变量 | 作用 |
|---|---|
| `TRAE2API_FAULT_INJECT=chat` | 每个聊天请求在最开头抛错，用来验证「异常兜底应答」（应立刻 500，不会挂住） |
| `TRAE2API_FAULT_INJECT=stream` | 在 SSE 头发出后抛错，验证流式异常会补 `error` 帧 + `[DONE]` |
| `TRAE2API_DUMP_SSE=1` | 把每帧 SSE 打到日志（排查客户端解析问题） |

`GET /api/requests` 支持 `status`（error/fail/warn/tool/精确状态名）、`q`（关键字）、`kind`、`model`、`call`、`agent`（chat/builder）、`offset`、`limit`，

journal 每行（`data/requests.jsonl` 与 `/api/requests` 的 `rows`）字段：

| 字段 | 含义 |
| --- | --- |
| `ts` | 请求结束时间（epoch ms） |
| `kind` | `stream` / `json` |
| `model` / `agentType` | 请求的模型与 agent 模式（`chat` / `builder` / `builder_with_mcp`） |
| `status` | 结果状态，取值见 `lib/stream-meta.cjs` 的 `STATUS`（`ok`、`tool_calls`、`upstream_error`、`upstream_interrupted`、`idle_timeout`…） |
| `statusDetail` | 状态的补充细节（4.1.0 起）：如 `upstream_interrupted` 会带原始通道错误（`RPC 超时 lite/create_chat_session`） |
| `error` | 网关侧错误摘要（校验失败 `validate:xxx`、限流 `ratelimit:rate` 等） |
| `ms` | 总耗时（毫秒，含排队/上游生成） |
| `firstByteMs` | 4.5.2 起：首个内容帧（含思考）到达耗时；流式看它才知道"是不是上游慢慢吐"，非流式为 null |
| `tools` / `blockMode` / `blockChars` | 本次声明的工具数、系统块模式与字符数 |
| `promptTokens` / `completionTokens` / `reasoningTokens` / `cachedTokens` | 上游 usage（取不到为 `null`） |
| `estPromptTokens` / `overBudget` | 网关本地估算的 prompt token 与是否超预算（不做精确分词，见 README 4.0.55） |
| `finishReason` | 上游结束原因或网关判定（`stop` / `length` / `upstream_interrupted` …） |
| `callNames` | 本次实际调用的工具名 |
| `builderFallback` | 是否发生过 builder→chat 回落 |
返回 `{rows, matched, total, offset, limit}`；面板「请求日志」用的就是这套。

## HTTP 端点补充（4.0.82）

| 端点 | 说明 |
|---|---|
| `GET /metrics` | Prometheus 文本（回环免密 / 跨机带 Bearer key） |
| `POST /api/tooltest` | 面板「工具自测」用：服务端回环调 /v1 跑一次真实链路，返回调用与泄漏摘要（需面板会话） |

请求体可选 `stream_options.include_usage: true`：流式会在 `[DONE]` 前多一帧纯 `usage`（`choices: []`）。
