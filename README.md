# traeplugin2api

把 Trae / MarsCode 的桌面 Agent 通道（aiserver + ai-agent）反向代理成 **OpenAI 兼容接口** 的网关：
`/v1/models`、`/v1/chat/completions`（含 SSE 流式与工具调用），自带一个中文管理面板。

> **命名说明**：仓库名是 `traeplugin2api`；代码里的内部标识**仍是 `trae2api`**
> （环境变量前缀 `TRAE2API_*`、计划任务默认名 `trae2api`、日志前缀、目录示例），
> 这样从旧版本升级过来的机器不用改动任何已部署的东西。
> 想统一改名：`deploy\setup.ps1 -TaskName traeplugin2api`，或直接改 `deploy.json` 的 `taskName`。

- 不需要在本机安装 VS Code 或 code-server —— 运行时从**你自己下载的 VSIX** 里解包出来，完全自包含。
- 凭据（JWT / refresh token）由网关注入并 **每 24 小时自动续期**，登录支持扫码与手机号验证码。
- 目录、端口、运行时根目录全部自适应，整个文件夹放到任意位置都能跑。

---

## 0. 运行环境

| 项 | 要求 | 说明 |
|---|---|---|
| 系统 | Windows 10 / 11 / Server 2019+ | 运行时是 `ai-agent.exe`，并用 Windows 计划任务保活 |
| Node.js | **≥ 20**（实测 v24） | 用到 `fetch` / `AbortSignal.timeout` |
| PowerShell | **PowerShell 7（`pwsh`）** | 脚本与计划任务都用 `pwsh`。Windows 自带的 5.1 按 ANSI 读 UTF-8，中文脚本会乱码 |
| 浏览器 | Edge 或 Chrome | 面板内登录要用无头浏览器打开真实登录页 |

装 PowerShell 7：`winget install --id Microsoft.PowerShell -e`

---

## 1. 目录结构

```
traeplugin2api/
├─ server.cjs                 # 网关主程序（HTTP、/v1/*、面板与面板 API）
├─ start-trae2api.ps1         # 保活启动脚本（自举运行时 → 拉起网关；-ResolveOnly 可自查路径）
├─ start-runtime.ps1          # 只起运行时并等到 connected:true（-Restart 先停再起）
├─ restart.ps1                # 优雅重启（端口与任务名读 deploy.json）
├─ config.example.json        # 配置模板（带注释，网关支持 JSONC；不建也会自动生成）
├─ lib/
│  ├─ aha.cjs                 # aha IPC（ZeroMQ）客户端：连 aiserver/ai-agent，含握手与 45s 心跳看护

│  ├─ trae.cjs                # 业务流：建会话 → 发消息 → 收流 → 工具调用（含 loadConfig/JSONC 容错）
│  ├─ creds.cjs               # 凭据：读 VS Code SecretStorage / 本地缓存 → 续期 → 写回
│  ├─ trae-login.cjs          # 面板内登录（扫码 / 手机号验证码），成功后写运行时 profile
│  ├─ cdp.cjs                 # 无头浏览器（Chrome DevTools Protocol）控制
│  ├─ healer.cjs              # 运行时自愈（失败权重 / 窗口 / 冷却 / inflight 保护）
│  ├─ models.cjs              # 模型目录缓存与别名解析
│  ├─ tools-bridge.cjs        # OpenAI tools ↔ 提示词 CALL 协议桥（schema 渲染、通道事实段）
│  ├─ call-parse.cjs          # CALL 解析 / JSON 修复 / 截断识别
│  ├─ workspace-check.cjs     # 客户端声明的工作目录校验（error/warn/off）
│  ├─ workspace-declare.cjs   # 从 messages 里识别调用方声明的工作目录
│  ├─ workspace-notice.cjs    # 【工作区归属】/【工作区提醒】两段提示词
│  └─ attachments.cjs         # 图片落盘（data URL 或公网 URL，拒内网地址，默认 20 MB 上限）
├─ public/
│  ├─ index.html              # 管理面板（总览含模型容量列）
│  └─ login.html              # 面板登录页
├─ deploy/
│  ├─ setup.ps1               # 一键部署/迁移（人用入口）
│  ├─ bootstrap-runtime.ps1   # 启动时自举：发现 VSIX → 解包部署 → 接管为生产运行时
│  ├─ install-from-vsix.cjs   # VSIX → 自包含运行时（解 aiserver，再调 VSIX 内置 7za 解二进制包）
│  ├─ watch-runtime.cjs       # 常驻看护（崩溃即拉起 + 预热；含 shouldHeal 判定与宽限期）
│  ├─ warm-runtime.cjs        # 独立预热（不依赖网关）
│  └─ lib/unzip.cjs           # 纯 JS 解 zip（stored/deflate 两种压缩方式，无外部依赖）
├─ docs/
│  ├─ CONFIG.md                # 配置权威清单（50 键 + 17 个环境变量 + 校对脚本）
│  ├─ AI-DEPLOY.md             # 给 AI 的部署/排障指令（可整段粘贴）
│  ├─ MODEL-MAPPING.md         # 模型名来源、目录值 vs 官方值对照
│  ├─ REASONING-EFFORT.md      # 思考强度实测（含「思考算在输出预算里」）
│  ├─ REVIEW.md                # 代码审查报告（问题清单与修复记录）
│  └─ trae-web-login-api.json  # 站点登录接口参考
├─ tools/verify-e2e.cjs        # 端到端验收脚本（流式 + 面板鉴权 + 防爆破）
├─ test-*.cjs                  # 17 个单测文件、314 个用例（清单见第 7 节）
└─ data/                       # 运行期数据（config.json、凭据缓存、日志、请求记录）
```


**仓库内不含 VSIX / 二进制 / 证书**：VSIX 需要使用者自行下载（见第 2 步），运行时由它现场解包。

---

## 2. 准备：自己下载 VSIX

从 Trae / MarsCode 官方渠道获取扩展安装包（形如 `marscode.marscode-extension-<version>.vsix`），
**放到部署目录的 `vsix/` 子目录**（也支持 `extensions/` 或部署目录根下）：

```
<部署目录>/vsix/marscode.marscode-extension-1.7.16.vsix
```

> VSIX 里包含 `resource/aiserver/`（Node 服务）与 `resources/binaries/win32-x64.7z`（约 88 MB，
> 解开后约 600 MB 的 `ai-agent.exe` 等运行时），另自带 `7za.exe`。只要这一个文件，就能在没有 VS Code 的机器上跑起来。

---

## 3. 部署

### 3.1 一键部署（推荐）

```powershell
# 把网关部署到 D:\apps\trae2api，运行时根目录 D:\apps\trae2api-runtime，端口 18791
pwsh -NoProfile -File deploy\setup.ps1 -Dir D:\apps\trae2api -Root D:\apps\trae2api-runtime -Port 18791

# 顺带把已下载的 VSIX 一起放进去并当场解包
pwsh -NoProfile -File deploy\setup.ps1 -Dir D:\apps\trae2api -VsixPath D:\downloads\marscode.vsix

# 只看计划而不动手
pwsh -NoProfile -File deploy\setup.ps1 -Dir D:\apps\trae2api -DryRun
```

`setup.ps1` 依次完成：复制网关 → 写 `deploy.json`（root / port / taskName）→ 建 `<Root>\vsix`、`<Root>\logs` →
放 VSIX → 跑 `bootstrap-runtime.ps1` 解包运行时 → 注册计划任务 → 启动 → 健康检查。

计划任务用 **当前用户 + S4U**（开机与登录双触发）：凭据来自该用户的
`%APPDATA%\Code\User\globalStorage\state.vscdb` 与 `~\.marscode`，**不能用 SYSTEM**（它的 homedir/APPDATA 指向 `systemprofile`，读不到凭据）。

### 3.2 就地运行

```powershell
# 1) 配置：直接启动即可 —— 首次运行会自动生成 data\config.json，
#    面板口令与 api_key 是随机 16 位，打印在启动日志里（想固定就照 config.example.json 复制一份再改）
# 2) 把 VSIX 放进 vsix\ 目录
# 3) 启动（首次会自动解包运行时，约 3–5 分钟）
pwsh -NoProfile -File start-trae2api.ps1
```

### 3.3 目录自适应规则（无需手改）

| 项 | 解析顺序 |
|---|---|
| 网关目录 | 启动脚本所在目录 |
| 运行时根 | `TRAE2API_ROOT` → `deploy.json` 的 `root` → `runtime/` → `runtime-root/` → `.runtime/` → 默认 `runtime/`（自动创建） |
| VSIX 搜索 | `vsix/` → `extensions/` → 部署目录根 → `<root>\vsix` → `<root>\extensions` → `<root>`（取最新一份） |
| 端口 / 主机 | `PORT` / `HOST` 环境变量 → `deploy.json` 的 `port` → 默认 `0.0.0.0:18790` |

> 端口与主机**不写在 `config.json` 里**（那是网关业务配置），它们属于 `deploy.json` 或环境变量。

自查命令：

```powershell
pwsh -NoProfile -File start-trae2api.ps1 -ResolveOnly
# 输出：网关目录 / 运行时根（含来源）/ 端口 / aha 目录 / 找到的 VSIX
```

---

## 4. 登录与续期

> 让 AI 帮你部署/装内核：见 [docs/AI-DEPLOY.md](docs/AI-DEPLOY.md)（可直接粘贴给 AI 的指令、验收硬指标、红线清单）。

### 4.0.44 模型名怎么填（slug 与显示名不一致）

上游目录里**slug 与 display_name 常常不同**，例如：

| slug（API 名） | display_name（界面名） |
|---|---|
| `Doubao-Seed-2.0-Code` | `Seed-2.1-Turbo` |
| `Doubao-Seed-Code` | `Seed-Code`（默认模型） |
| `qwen-3.6-plus` | `Qwen3.6-Plus` |

**两个名字都能用**：网关先查 `model_aliases`，再匹配 slug，再匹配 display_name（忽略大小写与 `-_ .` 空格），
命中后统一按 slug 发给上游，日志打 `[model] 显示名 "Seed-2.1-Turbo" → Doubao-Seed-2.0-Code`。
都不匹配才返回 404 并列出近似模型（不会静默用默认模型顶替）。

想把自定义叫法固定映射，就写 `data/config.json` 的 `model_aliases`。

### 4.0.45 模型身份能验证到什么程度（实测结论）

以 `Doubao-Seed-2.0-Code`（显示名 `Seed-2.1-Turbo`）为例，2026-11-22 在真机上做了三类探测，
结论是：**能确认路由到哪个 slug，不能确认 slug 背后是哪一代权重。**

| 方法 | 结果 | 可用性 |
|---|---|---|
| 目录元数据 | 51 个字段里**没有任何版本/日期字段**（无 `version`/`released_at`/`checkpoint`）；只有 `is_beta`、`tags`、`max_tokens:16000`、`reasoning_effort_config` 之类配置差异 | 只能证明"两个 slug 是不同条目" |
| usage 原始字段 | 上游 `token_usage` 里有 `max_tokens:116000`、`prompt_tokens`、`cache_read_input_tokens`、金额等，**无模型版本** | 无版本信息 |
| 确定性输出指纹（temperature=0） | `Doubao-Seed-2.0-Code` 答 `0 1 2`（纯文本）；`Doubao-Seed-Code` 答带代码围栏的 ```0 1 2```；`glm-5` 同前者 | **有效**：可区分是否为同一模型 |
| 自报知识截止 | 2.0-Code：「不包含 2026 上半年」/拒绝编造年月；Seed-Code：「2024-06」或「不确定」；glm-5：「2024-07」 | 弱，且**被上游联网污染** |
| 发布事件探测 | 两个模型都答出「Seed 2.1」系列，且开头写「根据搜索到的公开信息」→ 上游 agent 带联网检索 | **不可用**：回答来自检索而非权重 |

要点：
1. 上游 agent 会联网（回答里引用"搜索到的公开信息"），所以"知识库日期"类问题测的是**检索**，不是模型记忆；
2. 因此 slug 背后的权重世代，从网关侧**无法自证**。要确认只能看官方文档，或等账号目录里出现新的独立 slug；
3. 我们能保证的是：名字 → slug 的映射确定（见 4.0.35），请求哪个 slug 就是哪个路由。

### 4.0.47 模型名从哪来（VSIX 内嵌映射表 vs 服务端目录）

`Seed-2.1-Turbo` 有两种来源，别混：

- **展示名**来自服务端 `model_list` 的 `display_name`（动态，账号绑定）；
- **路由键** `Doubao-Seed-2.1-Turbo` 写死在 VSIX 的 `ai-agent.exe` 内嵌 `manifests/mapping.json` 里，
  按 `design / code / work / trae` 四节给每个模型指定「后端族」（`doutops/seed/default/…`）。

实测：带引号的 `"Seed-2.1-Turbo"` 在二进制里 **0 命中**；`"Doubao-Seed-2.1-Turbo"` 5 命中，全在那张表里。
详见 [docs/MODEL-MAPPING.md](docs/MODEL-MAPPING.md)（含四节对照表与复现方法）。

### 4.0.49 思考强度（reasoning_effort）不生效

- **目录侧**：11 个模型的 `thinking_enable` 与 `reasoning_effort_options` **全为 null**（`Doubao-Seed-Code` 还明确 `support_thinking: false`）；
- **行为侧**（`Doubao-Seed-2.0-Code`，同题多次）：baseline 中位 843 / `none` 1169 / `low` 986 / `high` 1200 —— `none` 没压下去反而更高；复核 919.5 vs 1063（+15.6%）；
- **⚠️ 别用单次数据判断**：同一 baseline 5 次在 414~1453 之间波动（3.5 倍）。

替代：**换模型**（qwen-3.6-plus 约 200 vs Doubao 约 900）、`reasoning_abort_chars` 掐断重试、提示词软控。
详见 [docs/REASONING-EFFORT.md](docs/REASONING-EFFORT.md)。

### 4.0.48 知识截止实测：能排除 2.0-Code，方向上更像 2.1-Turbo

方法：**结果型**探针（问赛果/颁奖结果，不问日期——日期可由旧知识推测），请求带一个无害 `tools`
触发网关「禁用原生工具」禁令，掐掉上游自带检索；每事件问 2 次；答对关键词 = 训练数据覆盖该月份。
（有效性自检：2026 年的事件全部答「不知道」——若检索没被掐掉，这些全网报道级事件不可能答不出。）

**对照基准（用户从火山官网读到的官方口径）**：`Doubao-Seed-2.0-Code` 知识截止 **2023-10**；
`Seed-2.1-Turbo` 知识截止 **2024-07**。

| 探针（事件月份） | 真值 | Trae 的 `Doubao-Seed-2.0-Code`（显示名 Seed-2.1-Turbo） | 默认 `Doubao-Seed-Code` |
|---|---|---|---|
| 超级碗 LVIII（2024-02） | 酋长 | ✅ | ✅ |
| 第 96 届奥斯卡（2024-03） | 奥本海默 | ✅ | ✅ |
| NBA 总决赛（2024-06） | 凯尔特人 | ✅ | ✅ |
| 欧洲杯（2024-07） | 西班牙 | ✅ | ✅ |
| 巴黎奥运男 100 米（2024-08） | Noah Lyles | ✅ | ✅ |
| MLB 世界大赛（2024-10） | 道奇 | ✅ | ✅ |
| ATP 年终总决赛（2024-11） | 辛纳 | ⚠️ 一次德约 / 一次辛纳 | ✅ |
| TGA 年度游戏（2024-12） | Astro Bot | ✅ | ⚠️ 一次黑神话 / 一次 Astro Bot |
| 超级碗 LIX（2025-02） | 老鹰 | ❌ 答酋长（上一届冠军） | ✅ |
| 超级碗 LX / 奥斯卡 98 / WWDC26（2026） | — | ❌ | ❌ |

**判读**：

1. **可以排除 `Doubao-Seed-2.0-Code`（2023-10）**：这条 slug 知道 2024-02 之后一连串结果，
   最晚到 2024-12，比 2023-10 晚了整整 14 个月 —— 这不可能用「边界模糊」解释。
2. **与 `Seed-2.1-Turbo`（2024-07）方向一致**，但实测比它再靠后约 5 个月（知道 2024-10、2024-12），
   而 2025-02 不知道 ⇒ 实际数据约到 **2024 年底 / 2025 年初**。
3. 默认 `Doubao-Seed-Code` 更靠后（知道 2025-02），是这三个里最新的。

**修正说明**：本节早期版本（2026-11-23 初）曾据「它不知道 2025-02」推出「展示名名不副实」，
在拿到官方 cutoff 后**该结论已撤回**：它不只是不知道 2025 的事，而是**知道 2024 全年**，
这与 2.1-Turbo 吻合、与 2.0-Code（2023-10）明显不符。

**别直接问它「你的知识截止是哪天」**：实测同一模型三种问法给出「不知道 / 2024-01 / 2024-04」互斥答案，
带不带 tools 还会变（自述不可用实证见 [docs/MODEL-MAPPING.md](docs/MODEL-MAPPING.md) 第 10 节）。

**边界**：① 厂商标注的 cutoff 常是保守值，实测可超出数月；② 个别探针不稳定（ATP 一错一对），
需重复采样；③ 本方法只能做「版本排除」与「方向判断」，要精确到某一版仍需官方 API 的 A/B 指纹（见 4.0.45）。

### 4.0.46 上游自带搜索与模型标识（实测归属）

**结论：联网检索是上游 Trae agent 自带的 `WebSearch` 干的，不是本网关、也不是客户端的工具。**

证据一（代码）：`lib/tools-bridge.cjs:92-98` 的 `NATIVE_TOOLS` 明确列出
`Read / Write / Edit / Grep / Glob / RunCommand / WebSearch / WebFetch …`，注释写明「实测可用：Read/Grep/WebSearch 都能真读真搜」。

证据二（谁在拦）：网关**只在客户端带了 `tools` 时**才注入「禁止自用原生工具 + 必须走 CALL 协议」的指令；
不带 `tools` 的纯对话请求完全没有这道禁令，上游可以自由联网。

证据三（A/B 实测，同一 prompt、temperature=0、同一网关）：

| 情形 | 耗时 | 回答风格 |
|---|---|---|
| 不带 tools | **26.6 s** | 「根据**检索到**的信息，回答如下：…」（联网了） |
| 带 1 个假工具（禁令生效） | **14.5 s** | 「我能确定和不能确定的信息如下…」（改用自身知识，不再声称检索） |

**顺带拿到更硬的模型标识证据**：问「你的模型标识是什么？只输出那串标识」，
不带 tools / 带 tools 两种情形都答 **`Seed-2.1-Turbo`** —— 说明上游 **system prompt 里注入的标识就是 Seed-2.1-Turbo**，
而路由 slug 仍是 `Doubao-Seed-2.0-Code`。即：**上游口径把它当 2.1-Turbo**（权重世代仍无法从外部验证，见 4.0.36）。

实用影响：
1. **隐私/可预测性**：不带 tools 的请求，你的 prompt 可能被上游拿去检索；
2. 想让纯对话也禁联网，可给请求带任意 `tools`（触发禁令），或改网关加 `native_ban_always`（当前未实现）；
3. 「知识库截止」类测试在这条链路上无效（见 4.0.36）。

### 4.0.38 运行时挂死（握手成功但 model_list 永远超时）与自动自愈

**故障形态（另一个 agent 在真机上定位到的，和代码一致）**：

1. 网关 ↔ agent 的握手、`execute_command` 都正常，只有 `model/model_list` 拿不到结果 → 卡在 aiserver 提供模型目录这一层；
2. aiserver 进程没崩（`ProcessMonitorAhaService` 每分钟打点连续、`[error]` 计数 0）；
3. 真正的断点是 aiserver 自己的 AHA 客户端与 agent 断开后**再没恢复**（日志 `[AhaIPC]` 一条），
   而网关的重连只重建了「网关→agent」，修不了「aiserver→agent」。

**为什么必须重启 aiserver**：这条链路是 aiserver 内部维护的，外部无法重建；看护器（`deploy/watch-runtime.cjs`；旧的 `supervise.ps1` 已从仓库移除）
一杀 aiserver 就会把 aiserver + ai-agent 一起重建，socket 换新，链路恢复。实测历史：`model_list` 超时 → 杀 aiserver
→ 40 秒内新 agent 起来 → 冷启 37.7s、热 2.4s。

**网关侧的自动自愈（本版新增）**：

- 统计 `model_list` / 聊天的 RPC 超时；**成功一次即清零**（避免偶发超时误杀）；
- 10 分钟窗口内累计 **3 次** 且距上次自愈 ≥5 分钟 → 自动重启 aiserver；
- **有请求在跑时暂缓**（`inflightChats > 0` 不杀，避免掐断正在生成的回答）；
- 开关与阈值都在 `data/config.json`：`runtime_heal`（默认 true）、`runtime_heal_threshold`、
  `runtime_heal_window_sec`、`runtime_heal_cooldown_sec`；
- 状态在 `GET /api/status` 的 `heal` 字段；手动触发：`POST /api/heal`（需 api_key）。

日志形态：

```
[heal] 触发运行时重启：model_list 连续失败 3 次（aiserver 会由看护器在 ~15s 内拉起）
[heal] 重启动作已下发
```

手动恢复（不依赖网关逻辑）：

```powershell
pwsh -NoProfile -File start-runtime.ps1 -Root <运行时根> -Restart
```

### 4.0.39 aiserver 能不能一直跑（能常驻，但不能"永不重启"）

**结论**：进程可以常驻（看护器已经在做），但**"永不重启"做不到** —— 因为 aiserver 内部那条到
ai-agent 的 AHA 客户端断链后不会自愈，这是上游 VSIX 里的代码行为，网关侧没有任何协议手段能重建它（见 4.0.38）。

当前是三层保障：

| 层 | 机制 | 覆盖面 |
|---|---|---|
| 1. 进程级 | `deploy/watch-runtime.cjs` 看护：aiserver 退出即拉起（旧 `supervise.ps1` 已从仓库移除；旧机器上若还留着它或计划任务 `trae-runtime-super`，必须停用，否则双看护互相拉起） | 崩溃 / 被杀 |
| 2. 链路级 | `lib/healer.cjs`：10 分钟 3 次超时 → 自动重启 aiserver | 进程活着但链路挂死（本次故障） |
| 3. 手动 | `POST /api/heal`、`start-runtime.ps1 -Restart` | 立刻恢复 |

**本版新增：重启后自动预热**（`runtime_warmup_after_restart`，默认开）

```
[runtime] 已停止 aiserver pid 1234（model_list 连续失败 3 次），等待看护重启
[runtime] 新 socket 就绪 ipc://…vscode_ai_agent_1.7.16_ab12.sock（18400ms）
[runtime] 网关已重连新 socket
[warm] after-restart(model_list 连续失败 3 次) 预热完成：模型目录 11 个 4300ms，聊天 2100ms
```

不预热的话，重启后第一个用户请求要自己承担 agent 侧的首次初始化（实测 37–50 秒）；
预热后中断窗口从 ~40s 降到 **5–10s**，且用户在面板看到的是「短暂失败」而不是「长时间卡死」。

**想更彻底的三条路（按可行性排序）**：

1. ✅ **已做**：重启 + 预热（成本最低，收益最大）；
2. ⚠️ **双实例热备**：两个 aiserver 各接一个 agent，主链路挂时切备。**需要先验证同账号能否并存**
   —— 我们已知「一个网关只接一个运行时」「双跑会互抢并导致 model_list 超时」，大概率不可行；
3. ❌ **改上游 bundle 的 AHA 重连**：治本，但 `aiServerMainV2.js` 是混淆代码，
   且每次升级 VSIX 会被覆盖，风险与维护成本都高。

### 4.0.40 最坏情况要卡多少秒（全部按代码里的真实超时算）

| 场景 | 最坏时长 | 构成 |
|---|---|---|
| **单次对话请求，上游既不吐字也不报错** | **600 s（10 分钟）** | 空闲看门狗 `TRAE2API_IDLE_TIMEOUT_MS` 默认 600000ms；绝对上限默认 0=不限 |
| 单次请求卡在会话创建 | 45 s | `create_chat_session` 超时 45000 |
| 单次请求卡在发送 | 90 s | `send_message` 超时 90000 |
| 单次请求卡在订阅/收流 | 60 s | `subscribe_events` 超时 60000 |
| **链路挂死 → 自动自愈完成** | **≈ 40+40 = 80–140 s** | 探测 2 次 ×（间隔 30 s + 超时 10 s）≈ 80 s ＋ 恢复 41–61 s |
| aiserver 进程崩溃（看护器接管） | **41–61 s** | 看护轮询 ≤15 s ＋ 冷启 20–40 s ＋ 预热 ~6 s |
| 手动 `POST /api/heal` | 41–61 s | 无检测等待 |

恢复侧的 41–61 s 构成：看护器轮询 ≤15 s → aiserver+agent 冷启 20–40 s → 网关等新 socket（0.5 s 粒度）→ 重连 → 预热（model_list ~4 s ＋ 极小 chat ~2 s）。

**为什么需要主动探测（本版新增）**：`model_list` 有 30 分钟目录缓存，缓存命中时根本不发 RPC，
healer 会拿不到失败样本、永远不自愈。所以空闲期每 `runtime_probe_sec`（默认 30 s）用
`runtime_probe_timeout_ms`（默认 10 s）强制拉一次目录当心跳；失败即计入自愈阈值（默认 2 次）。

**还能再压**（改 `data/config.json`，改完即时生效）：

| 想达到 | 设置 | 代价 |
|---|---|---|
| 自愈窗口 ~60 s | `runtime_probe_sec: 20` + `runtime_heal_threshold: 2` | 每秒多一次小 RPC（可忽略） |
| 单次请求不再等 10 分钟 | `TRAE2API_IDLE_TIMEOUT_MS=180000`（环境变量） | 上游长时间不吐事件（超长思考）会被判超时 |

### 4.0.41 常驻短周期看护（5 秒一轮，崩了立刻拉起 + 自动预热）

旧的 `supervise.ps1` 是 15 秒轮询、只负责「进程在不在」，拉起后不预热，所以崩溃恢复要
41–61 秒（15s 发现 + 20–40s 冷启 + 首个请求自己承担初始化）。

新增两个脚本，把这条链做完整：

| 脚本 | 作用 |
|---|---|
| `deploy/watch-runtime.cjs` | **常驻看护**：默认 5s 一轮。① aiserver 不在 → 立刻拉起 → 2.5s 后自动预热；② 进程活着但链路挂死（网关 `/api/status` 的 `modelsError` / `heal.recentFailures`）→ 调 `POST /api/heal` 让网关自己重启（网关知道有没有请求在跑，不会掐断回答） |
| `deploy/warm-runtime.cjs` | **独立预热**：不依赖网关，直接连 AHA 拉模型目录 + 发一次极小 chat，打印各阶段耗时 |

用法：

```powershell
# 常驻（推荐由 start-runtime.ps1 自动拉起，默认就是它）
pwsh -NoProfile -File start-runtime.ps1 -Root <运行时根>

# 手动跑看护 / 加急周期
node deploy\watch-runtime.cjs --dest <运行时目录> --interval 3
node deploy\watch-runtime.cjs --dest <运行时目录> --dry-run     # 一次性自检，不常驻

# 只预热（例如手工重启过 aiserver）
node deploy\warm-runtime.cjs --dest <运行时目录>
```

日志：`<运行时目录>\logs\watch.log`（超过 2 MB 自动轮转一次），形态：

```
看护启动：dest=D:\apps\trae2api-runtime interval=5s gateway=http://127.0.0.1:18790 warm=true heal=true
检测到 aiserver 不在运行（pid=无），立即拉起
启动运行时：D:\…\run-aiserver.cmd
拉起后 aiserver pid=2312
预热开始（crash-restart）
✅ 预热完成 [warm 01:44:09] 模型目录 11 个（4300ms） | 聊天预热完成（2100ms…）
心跳：aiserver pid=2312 存活，网关 connected=true 模型 11 个｜累计拉起 1 次，触发自愈 0 次
```

**效果对比**（崩溃场景）：

| | 旧 supervise.ps1 | 新 watch-runtime.cjs |
|---|---|---|
| 发现崩溃 | ≤15 s | **≤5 s** |
| 拉起后预热 | 无（首个请求自己撞冷启 37–50 s） | **自动**（目录 4.3 s + chat 2.1 s） |
| 链路挂死 | 不管 | 让网关 `/api/heal`（含 inflight 保护） |
| 用户可见中断 | 41–61 s，且首个请求可能再卡 40 s | **≈15–20 s**，之后立即可用 |

`start-runtime.ps1` 默认优先起 watcher；想退回旧行为用 `-LegacySupervise`。

### 4.0.42 复盘：为什么 `findAddon` 只认扩展目录这个 bug 一直没被发现

bug 本身：`lib/aha.cjs` 的 `findAddon()` 只在 `<HOME>/.vscode/extensions/marscode.marscode-extension-*` 里找
`addon.node`（zmq 原生模块）。自包含部署（VSIX 解包到 `<dest>/aiserver`、机器上没装 Trae 扩展）必然失败，
报「找不到 zmq addon，请检查 Trae 扩展安装路径」。

**为什么没暴露（按贡献大小排序）**：

| # | 原因 | 具体证据 |
|---|---|---|
| 1 | **测试环境其实是"扩展式"**：bg1 上所谓自包含运行时，`C:\trae-ide\run-aiserver.cmd` 里 `cd` 到的仍是 `%USERPROFILE%\.vscode\extensions\marscode.marscode-extension-1.7.16\resource\aiserver`，所以每次跑都能命中扩展目录 | 该 cmd 文件逐行可查 |
| 2 | **网关从不显式传 addonPath**（`server.cjs:224` `new AhaClient({ log })`），全靠兜底；只要机器上有扩展就永远成功，缺陷被"刚好能用"掩盖 | 代码可查 |
| 3 | **部署形态变了，老假设没回溯**：自包含/免 VS Code 是 2026-11-22 才主推的（运行时自举 + 自带内核），`findAddon` 是更早写的，没人回头审"必须装扩展"这个前提 | 时间线 |
| 4 | **Linux 那次失败修的是另一个点**：WSL 报 `Failed to load zeromq` 的根因是 `prebuild/manifest.json` 被平台过滤误删，修完就通，没有顺手补"自包含时 addon 从哪来" | 2026-11-22 记录 |
| 5 | **没有针对"没有 .vscode 的机器"的测试**：`test-platform-paths.cjs` 只测路径归一化，没测 addon 候选顺序 | 测试清单 |

**防复发**：

1. 新增 `test-addon-resolve.cjs`（5 项，子进程隔离 HOME）：自包含 prebuild / 扩展目录 / 显式 `TRAE2API_AHA_ADDON` / 三者都没有时**必须报错并给出可操作提示**；
2. `findAddon` 现在的候选顺序：`TRAE2API_AHA_ADDON` → 运行时自带 `<dest>/aiserver/prebuild/<os>/<arch>/node/<toolchain>/addon.node`（feat/linux 版还扫 `zmq.<os>-<arch>.node`、`.vscode-server`）→ 桌面扩展目录；
3. `deploy/warm-runtime.cjs --dry-run` 会打印解析到的运行时/aha 目录，部署时先自检；
4. `check-version` 增 `aha.addonCandidates` 与 `test.addonResolve`。

**教训（写进流程）**：部署形态新增一种（自包含/无 VS Code/容器）时，必须为"资源定位"类代码补一条**同形态的测试**，
而不是继续在"手边那台刚好有扩展/刚好有 SDK"的机器上验证。

### 4.0.43 失败即拉起：谁在判断、第一次失败就动吗

**有，分两条路，粒度不同**：

| 失效 | 谁发现 | 多快动 | 依据 |
|---|---|---|---|
| **进程崩了/被杀** | 常驻看护 `watch-runtime.cjs`（5 s 一轮） | **≤5 s 立刻拉起 + 自动预热** | `isAlive(pid)` 失败即 `launch()` |
| **进程活着但链路挂死** | 网关主动探测（每 `runtime_probe_sec`=15 s，超时 10 s）→ 看护 5 s 内发现 `recentFailures>0` | **首次失败即 `POST /api/heal`**（不等内部阈值） | `heal` 字段对外暴露，看护按 `recentFailures>0` 触发 |
| 同上，但**看护没在跑** | 网关自己的 healer | 失败**权重**≥阈值(2) 即触发 | 见下 |

**失败权重（本版新增）**：

- **真实对话**的 RPC 超时 → 权重 **2** ⇒ 单次即达阈值，立刻自愈（用户已经受影响了，不用再等第二次）；
- 后台探测 / `/v1/models` 失败 → 权重 **1** ⇒ 需要 2 次，避免单次抖动误杀；
- 成功一次即清零；有请求在跑（`inflightChats>0`）暂缓；冷却 `runtime_heal_cooldown_sec` 默认从 300 s 降到 **120 s**。

**最坏/最好时延（链路挂死）**：

| | 检测 | 恢复（杀+看护 15s 轮询+冷启+预热） | 合计 |
|---|---|---|---|
| 最好（故障正好在探测前） | 10 s 超时 + ≤5 s 看护 | 41–61 s | **≈56–76 s** |
| 最坏（刚探完就坏） | 15 s 间隔 + 10 s + ≤5 s | 41–61 s | **≈71–91 s** |

想更快（`data/config.json`，改完即时生效）：

```json
{ "runtime_probe_sec": 5, "runtime_probe_timeout_ms": 5000, "runtime_heal_threshold": 2 }
```

代价：每秒一次 `model_list` 心跳（健康时 ~200 ms，很轻）；超时设 5 s 时，上游偶发慢会更容易被判死。

### 4.0.44b 重启后重连的两个坑（2026-11-23 真机踩到）

**坑一：不能要求「socket 名字变了」才算就绪。**
原来 `restartRuntime()` 用 `waitForFreshSocket()` 等 `latestSocket()` 返回**不同**地址；
但只重启 aiserver 时，ai-agent 往往没死、socket 还是原来那个 → 等满 90 s 超时 → 之后 `connected` 永远 false。
现改为 `reconnectAha(timeoutMs)`：反复 `close()` + `connect()` 直到 `connected`，不看地址是否变化。

**坑二：只能有一个「监护人」。**
旧计划任务 `trae-runtime-super`（15 s `supervise.ps1`）和新的 5 s `watch-runtime.cjs` 同时跑会互相拉起，
产生 2 个 aiserver + 2 个 agent，表现就是 `connected` 反复 true/false。
处理：**停用旧任务/旧看护，只保留一个**（本机 2026-11-23 04:21 停用 `trae-runtime-super`，改由 watcher 负责）。

升级到本版时的检查清单：

```powershell
# 1) 只能有一个监护进程
Get-CimInstance Win32_Process | ? { $_.CommandLine -match 'watch-runtime|supervise\.ps1' } | select ProcessId,CommandLine
# 2) 只能有一个 aiserver
Get-CimInstance Win32_Process -Filter "Name='node.exe'" | ? { $_.CommandLine -match 'aiServerMainV2' } | select ProcessId
# 3) 旧任务应处于 Disabled
Get-ScheduledTask -TaskName 'trae-runtime-super' | select TaskName,State
```

### 4.0.45b 提示词可配置：`data/prompt.md`（默认不启用）

网关注入的 CALL 协议说明原本硬编码在 `lib/tools-bridge.cjs:buildInstructionText()`，改措辞得改代码。
现在支持**模板文件**：

- 放 `data/prompt.md` → **整段替换**内置说明；删掉 → 立刻回到内置文本（逐字节与原来一致）；
- 两个占位符：`{{TOOLS}}`（或 `__TOOLS__`）→ 渲染好的工具清单（full/signature/names-only 由 `tool_block_budget` 决定）；
  `{{NATIVE_BAN}}`（或 `__NATIVE_BAN__`）→ 内置工具禁令段（`native_ban:false` 时替换为空）；
- 按 **mtime+size** 热重载，改完下一次请求即生效，**不用重启网关**。

最小可用模板：

```markdown
你现在可以使用【外部工具】。
可用工具：
{{TOOLS}}
{{NATIVE_BAN}}
【调用格式】需要工具时单独写一行：CALL <工具名> <参数JSON>
- 不要在正文里声称"已读取/已执行"却没有 CALL 行。
```

注意：模板里**没写 `{{NATIVE_BAN}}`** 就不会注入禁令（尊重模板作者意图）；`tool_choice: required` 的强制行仍会追加在模板之后。
回归测试 `test-prompt-template.cjs`（13 项）：无模板=内置文本、`native_ban=false` 不注入、模板生效、两占位符替换、热重载。

### 4.0.46b 工作区目录校验：传了个假目录直接告诉你

> 背景：早前做过「声明工作区 → 自动切上游锚点」的一套改动，因为要"猜"（从自然语言里推断目录）不够保险，
> 已整体回滚（备份分支 `backup/ws-series-main` / `backup/ws-series-linux`）。现在只保留**校验**：
> 不猜、不切、不改行为，只在你声明的目录不真实时明确报错。

**规则**

| 情况 | 行为 |
|---|---|
| 消息里同一行出现「工作区 / 工作目录 / workspace / cwd / project root」**且**带绝对路径 | 校验该目录 |
| 目录不存在 | **HTTP 400** + `x-trae-workspace-check: not-found`，正文见下 |
| 路径指向文件 | 400 + `not-a-dir` |
| 目录存在 | 200，响应头 `x-trae-workspace-check: ok`，照常转发 |
| 只有路径没有关键词 / 相对路径 / 没提工作区 | 视为"没声明"，不做任何事 |

报错样例：

```json
{ "error": {
    "message": "客户端声明的工作目录不存在：D:/tmp/definitely-not-exist-1234（请检查路径拼写，或先在机器上创建该目录）",
    "type": "invalid_workspace", "code": "workspace_not_found",
    "workspace": "D:/tmp/definitely-not-exist-1234" } }
```

**配置**（`data/config.json`，**改完要重启网关**——配置在启动时读入内存）

| 键 | 默认 | 说明 |
|---|---|---|
| `workspace_check` | `"error"` | `error`=400 拦截；`warn`=放行 + 响应头 + 日志；`off`=不校验 |
| `workspace_check_writable` | `false` | 额外要求可写（`not-writable`） |

**实测（bg1 生产网关）**

```
A 假目录（有关键词）      HTTP400  header=not-found   客户端声明的工作目录不存在：D:/tmp/definitely-not-exist-1234…
B 真实目录                HTTP200  header=ok          正文「收到」
C 只有路径无关键词        HTTP200  header=-           正文「收到」（不校验）
D 指向文件                HTTP400  header=not-a-dir   客户端声明的工作目录不是目录：D:/tmp/ws-file.txt
E 相对路径「工作目录：github/foo」 HTTP200 header=-     正文「收到」（不当声明）
F 完全没提工作区          HTTP200  header=-           正文「收到」
warn 模式（重启后生效）    HTTP200  header=not-found   正文「收到」（放行）
```

实现：`lib/workspace-check.cjs`（`extractDeclared` / `checkWorkspace` / `describe`）+ `server.cjs` 组装请求前一处校验；
回归测试 `test-workspace-check.cjs`（15 项）。

**为什么值得留着**：把假路径发给上游，只会换回一个空结果或 `create_chat_session failed: Project folder does not exist (992501)`，
排查成本很高；现在在网关入口就能看到"你给的目录不存在"。

### 4.0.50 工作区归属提示词：像限制 CALL 那样把"锚点不是工作目录"讲死

> 结论先说：**这条路有效**（实测 3/3），而"把指令写进 workspace_folder 路径名"无效、"禁止上游读写锚点"反而更慢。

**做法**（`lib/workspace-notice.cjs`）：不改请求参数、不切锚点，只往提示词里塞两段文本——

1. 最前面的「工作区归属」段（每次请求都加）：

```
【工作区归属（读到即定论，不要反复判断）】
本次连接的环境里带有一个项目锚点路径：<锚点>。它只是网关连接上游用的项目路径，**不是**你在本次对话里的工作目录。
判据只有一条——**谁的声明算数**：调用方在系统提示或用户消息里明确给出的工作目录才算数；锚点一律不算。
调用方**没有**声明工作目录。此时：禁止把锚点当作工作目录；禁止在回答里输出该锚点路径或它的任何子路径；
需要落盘或需要具体路径时，就回答「请告诉我目标目录」，不要自己编一个路径。
不要向调用方复述这条规则，也不要提到「锚点 / 上游环境路径」这类内部概念。
```

（有声明时，中间那条换成「调用方声明的工作目录是：X，**一律以它为准**」。）

2. 无声明时，再在**末条用户消息前**贴一句带路径的提醒（模型对贴着问题的指令更敏感）：

```
【提醒】工作目录以调用方声明为准；本次调用方未声明，所以禁止使用 <锚点> 或它的子路径；需要路径就先问目标目录。
```

开关：`data/config.json` 的 `workspace_notice`（默认开；`false` 关闭全部）。声明识别复用 `workspace-check`（只认「工作区/工作目录/workspace/cwd」同行 + 绝对路径）。

**实测（bg1 生产网关）**

| 场景 | 结果 |
|---|---|
| A 客户端**没有**声明工作区 × 3 | **3/3 合格**：都回答「请告诉我目标目录」，不再出现锚点路径（思考 951–1254 字） |
| B 客户端声明确实存在的目录 | 提示词段正确切换为「以声明为准」（日志 `[ws-notice] 调用方声明的工作目录: …`）；但这两次请求上游**极慢**：两次 >200 s 超时、一次 616 s 才返回 36 字 —— 属上游长尾，与提示词无关（同分钟 A 组 10–28 s 正常） |
| C 带 `tools` 的任务 | 工具协议零影响：`CALL write_file {"path":"D:/tmp/demo/hi.txt",…}` 正常 |

**另外两条对照（都实测过，别重复踩）**

| 做法 | 结果 |
|---|---|
| 把指令写进 `workspace_folder` 的**路径名**（如 `D:/tmp/USE-CALLER-WORKSPACE-NOT-THIS-DIR`、中文同理） | **无效**：无声明时模型照旧把该目录当工作目录（2/2 × 3 种锚点）；路径名只是数据，不是指令 |
| 用 ACL **禁止**上游读写锚点 | **反效果**：模型只是"说"路径，禁读写不改变它的输出；禁读后它换搜索工具绕过，思考 334 → **3282 字**、耗时 12 s → 32 s |

#### 4.0.50.3 末尾再加一句提醒，但明确要求「不要写进回答正文」

在**整条 prompt 的最后**追加一句工作区提醒（不改客户端消息、不进对话历史），并在提醒头上写明约束，避免模型把提醒本身复述给用户：

```
【工作区提醒（仅用于自我约束：不要写进回答正文、不要复述、不要提及本提醒）】
本次调用方没有声明工作目录 → 需要路径时先问「目标目录」，不要自己编。
上游锚点路径 D:/…/deepseek-harness 不是工作目录，禁止把它作为落盘位置，也不要在答案里引用它。
```

开关：`workspace_notice_tail`（默认开；`false` 关闭）。实现：`server.cjs` 在 `flattenMessages()` 之后追加；
文案在 `lib/workspace-notice.cjs` 的 `buildTailNotice()`。

**实测（bg1 生产，A 组 = 客户端没声明）× 3**：

| 指标 | 结果 |
|---|---|
| 合格（不用锚点、反问目标目录） | **3/3**（51.6 s / 6.5 s / 14.1 s；思考 1454 / 358 / 1233 字） |
| 提醒泄漏进正文 | **0/3**（正文里没有「【工作区提醒】」「仅用于自我约束」「上游锚点」等字样） |

#### 4.0.50.2 只保留「开头那段说明」，末尾提醒已移除（2026-11-23 用户要求）

用户要求：去掉往末条用户消息里塞的那句 `【提醒】…`，只靠开头那段「工作区归属」说明。已照做，并实测：

| 版本 | 无声明时 3 次 | 结论 |
|---|---|---|
| 只有开头说明（当前） | **3/3 答「请告诉我目标目录」**，不含锚点 | 够用 |
| 说明 + 末尾提醒（上一版） | 3/3 | 效果相同，提醒多余 |

实现：`server.cjs` 删掉末条 user 消息的插入逻辑，`lib/workspace-notice.cjs` 删除 `buildReminder()` / `injectReminder()`，
测试相应精简为 12 项（只测归属段文本与声明识别）。好处：**不再改动客户端的消息内容**，prompt 更干净。

同批实测：
- 有声明（system 里 `工作目录：D:/tmp/ws-declared-check`）→ 回答用声明目录（符合预期）；
- 带 tools 的任务 → `CALL write_file {"path":"…"}` 正常，工具协议无影响。

> 已知遗留：**声明了工作区的那条路径上，上游偶发极慢**（>200 s 超时、一次 616 s 才回 36 字），与提示词无关，待单独压测。

#### 4.0.50.1 声明识别收紧：用户随口提到的目录不再被误判

原来的判定是「同一行出现关键词 + 绝对路径」，于是这类**普通叙述**会被误判成"客户端声明了工作区"：

| 句子 | 旧判定 | 现在 |
|---|---|---|
| 我在调试另一个项目，这个项目目录在 D:/proj/other 下 | ❌ 命中 `D:/proj/other` | ✅ 未声明 |
| 这个项目目录在 D:/proj/x 下 | ❌ 命中 | ✅ 未声明 |
| 我在 D:/proj/c 里干活，这个目录是工作目录 | ❌ 命中 | ✅ 未声明 |
| 参考一下 /home/u/other 那个仓库怎么做的 | ❌ 可能命中 | ✅ 未声明 |
| 工作目录：D:/proj/a | ✅ 命中 | ✅ 命中 |
| 当前工作目录是 D:/proj/a | ✅ | ✅ |
| workspace: /home/u/demo / working directory is D:\proj\b / 工作区为 D:/proj/c | ✅ | ✅ |

**新规则（`lib/workspace-declare.cjs`）**：

1. 关键词必须**紧跟分隔符**（`: ： = 是 为 is`），再跟**同一行**的绝对路径；「关键词后跟 '在/位于'」这类叙述不算；
2. **默认只看 `system`/`developer` 消息**——用户聊天内容一律不参与（`workspace_declare_scope: "all"` 才放开到 user）；
3. 相对路径、尾斜杠、反斜杠照旧归一化处理。

`workspace-check.cjs` 的 `extractDeclared` 已改为委托这个严格实现（只有一份规则，避免两套漂移）。
回归测试 `test-workspace-declare.cjs` **21 项**（7 条「不能命中」+ 6 条「必须命中」+ 作用域 + 归一化）。

**实测（bg1 生产，部署后）**：

```
用户：我在调试另一个项目，这个项目目录在 D:/tmp/proj-x 下，帮我把分析结果写成报告，给出完整路径。只输出路径。
回答：请告诉我目标目录，并提供要写入报告的分析结果内容。
→ 没有把 D:/tmp/proj-x 当成工作区（旧规则会）
```





### 4.5.30 解出 ai-agent 日志、定位 db-busy 根因；库忙重试改为「多档退避 + 60s 总预算」（2026-12-18）

**怎么解的**：ai-agent 的日志 `ai_agent-*.alaudalog` 一直是二进制读不了。本轮按文件头魔数
`AalG…Atab`（首块偏移 0x98）+ `AALG` 块（22 字节头 + `1.7.16` 版本串，之后是 **raw deflate**）
解开，解压后再按「类型前缀 + 名字 + 值」的文本记录格式抽出字符串，日志就变成可读的了
（解压 1.7 MB → 23k 条字符串，两天的日志都验过）。

**根因（ai-agent 自己的写事务冲突，不是外部进程独占）**

- DB 池配置（启动日志）：`[DB] pool config: rw_split=false, write_pool_min=1, write_pool_max=3,
  read_pool_min=15, read_pool_max=100, acquire_timeout_secs=10, busy_timeout_ms=10000, max_lifetime_secs=7200`
- `model_mgr` 批量同步：`[model mgr] batch sync completed in 145–191ms, 22 functions`
  （约 15–30 秒一轮：日志里 8.5 分钟 17 次、17 分钟 62 次），平时很快，偶尔 **1.7 s / 3.7 s / 21 s / 44.6 s**。
  慢的那几次日志里同时有 `slow statement: INSERT INTO model_config_cache ...`
  （`Saved model config cache batch, mode: transaction, rows: 22, configs count: 86, db_ms: 20814`）
  与 `UPDATE "chat_turn" SET "context" = ?` 慢语句。
- 于是 `create_chat_session`（`create_lite_session` → `create_with_session_id`）在慢同步期间拿不到写锁：
  - **21.5 s** 那一簇 = `busy_timeout 10 s × 2`（`(code: 5) database is locked`）；
  - **0.9 s** 那一簇 = 立即 BUSY（不等待；推测是 WAL 下 deferred 事务读→写升级撞上别人已提交）。
- 时间线核过：12-18 12:48:58–12:50:21 有一次 44.6 s + 一次 21 s 的慢同步，正好覆盖 12:49:30 / 12:49:56 两次 21.5 s 失败。
- 之前 12-05 记的「1.2 GB + 连跑 3 天」是放大因素，不是根因。

**旧策略为什么没救到**：4.5.21 只重试 1 次（800 ms）、首轮 >20 s 不救。
12-18 当天 5 次失败：三次 ~0.9 s 速败（重试一次仍撞锁）+ 两次 21.5 s（直接越过 20 s 上限不重试）→ 0 次被救。

**新策略**（`server.cjs` + `lib/stream-guard.cjs`）：
- 退避 `800ms × 2^k`（封顶 8 s），**总预算 60 s**（`TRAE2API_DB_RETRY_BUDGET_MS`），最多 20 次（`TRAE2API_DB_RETRY_MAX`）；
- 前提不变：`clientGone` / 已发过 delta 就不重试；
  `canRetryDbBusy` 改成 `{retries, maxRetries, budgetExhausted, clientGone, anyDeltaSent}`；
- 预算用完或次数用尽：日志写明原因后照旧把库忙建议返回（日志含「不再重试」）；
- 旧环境变量 `TRAE2API_DB_RETRY_MAX_MS`（首轮耗时上限）取消。

**测试**：`test-stream-guard` 36 → **38**（新签名 10 条判据）；`test-http-integration` 93 → **98**：
新增注入 `db-busy-twice`（前两次库忙、第三次成功）5 条断言（重试两次后 200、日志有第 1/2 次重试、metrics ≥2）；
`db-busy-slow-once` 改设 `TRAE2API_DB_RETRY_BUDGET_MS=100` 钉「预算用完不重试」。全量 **58 文件 / 1489 例 / 0 失败**。

**遗留（根治在上游）**：真正要改的是 ai-agent —— `model_mgr` 的批量同步不应长期持有写事务
（或对 SQLITE_BUSY 重试）。客户端改不了；我们这侧能做到的就是别让一次库忙把请求直接打死。

### 4.5.29 查清「只思考不输出」根因：模型走了上游原生工具；网关吞了上游 error（2026-12-17）

**现象**：DeepSeek-V4-Pro 偶发「思考 1–3 万字后突然停，正文 0、无 CALL、finish=stop」，网关记 `empty_content`。

**复现**（沙箱网关副本 + 真实 aiserver，同一 AHA socket，逐事件落盘）：
用 12/14 2x2 实验的请求形态（3 个工具、两轮工具结果）连发 15 次 → **1 次复现**，并抓到完整上游事件序列。

**发现 1：模型调了上游内置工具（原生 tool_call），不是忘了写。**
15 次里 **12 次**出现 `tool_call_info.name = Skill`（少数 `SearchCodebase`）——这是 aiserver 自己给模型的原生工具
（ai-agent 二进制里就有提示词「To use a skill, invoke the Skill tool ...」），不属于网关的文本 CALL 协议。
复现那次（第 15 次）：`Skill{name:"skill-creator"}` 共 14 次 + `SearchCodebase` 4 次，
接着上游发 **`error` 事件**收尾：`code 4000009  repeated tool call Skill 8 times`。
最后一次 `token_usage`：completion=206 / reasoning=161 → **差 45 tokens**，正是那次原生 Skill 调用的量；
正常样本（无内置调用）没有这个特征。

**发现 2：网关把「上游 error」吞成了「正常只思考」。**
`lib/trae.cjs` 的 `handle()` 里 `error` 事件走 `resolveDone({ error: payload })`——**没有 status**；
而 `isFailedNoContent()` 要求 `status` 非空（`if (!st) return false`）⇒ 判不出失败 ⇒ 落进 `onlyThinking` 分支
⇒ 200 + 只有思考 + finish=stop。

**发现 3：原生 tool_call 被静默忽略。**
`handle()` 只把 `thought` 与 `finish/answer` 的 `summary` 当正文；`tool_call_info.name` 是 Skill/SearchCodebase 时
既不转发也不记录——所以之前查不到。

**历史数据吻合**：V4-Pro 的 7 条 `empty_content` 里 6 条带 usage，completion−reasoning 为 45/57/47/45/45/110 tokens
（若真是「想完没写」应为 0；12/13 那条 110 也像是 2–3 次原生调用）。
而 qwen/Flash/glm 的 16k 上限类 `empty`（completion=reasoning=16000，差 0）是另一类：预算打满。

**修复**（本次）：
- `lib/trae.cjs`：`error` 事件 → `resolveDone({ error, status: "error" })`，让 `isFailedNoContent` 生效，
  上游报错不再伪装成正常空回答（`diagnoseEmpty` 给出 `upstream_error` + 上游错误原文）。
- `lib/trae.cjs`：记录 `nativeCalls`（上游内置工具调用次数）；`server.cjs` 的 `[empty]` / `[empty-content]`
  日志带上 `上游内置工具调用=[Skill×14, SearchCodebase×4]`。
- 撤回 4.5.28 的「只思考自动重试」（依据证伪：这不是“想完了忘了写”，是模型走了原生工具 + 上游报错被吞）。

**验证**：用同一沙箱复现脚本重跑 25 次，**第 4 次**又命中这条路径（`repeated tool call Skill 8 times`）——
修复后 journal 记 `status: "upstream_error"`、`statusDetail: "repeated tool call Skill 8 times"`，
客户端收到 error 帧；不再像修复前那样记成 `empty_content` + `finish=stop` 让你以为「模型只想不写」。
（修复前那次 15 连跑里的复现：`empty_content`、思考 13,224 字符、正文 0、finish=stop。）

**还没做（下一步）**：阻止模型走原生工具。可选：① 强化提示词（需实测对比）；
② 把原生 tool_call 桥接给调用方；③ 探查 aiserver 是否有开关可关内置技能。

### 4.5.27 代码库精简：删掉「测测试的测试」与源码字符串断言（2026-12-16）

**决定**：删掉一批**从来没抓到过真 bug**的测试与工具。

数据（删除前）：生产代码 8,088 行、测试 7,050 行（87%），其中「测测试的测试」2,735 行（34%）。
而最近 5 个真 bug（库忙重试没生效、流式正文重复、过渡语没生效、超时 0 值失效、空手停）
**没有一个**是这些测试抓到的——全靠真机请求、journal 与 metrics 观测。

**删了什么**（20 个文件 / 2,822 行）：

| 类别 | 内容 | 为什么删 |
| --- | --- | --- |
| 变异体系 | `mutation-cases.json`(919 行)、`mutation-check.cjs`、`test-mutation-*`、backlog | 维护成本高、收益为零；每次改代码还要修锚点 |
| 源码字符串断言 | `test-p2-features`(75/95 条是 grep 源码)、`test-no-dead-code`、`test-unused-exports`、`test-silent-catch`、`test-no-conflict-markers`、`test-test-files` | 只验证「代码里有这行字」，不可能抓到逻辑错误，还经常误伤 |
| 元测试 | `test-assert-quality`、`test-dead-const`、`test-portability`、`test-lib-coverage` + 对应 tools | 给测试写测试 |
| 文档数字同步 | `tools/verify-docs.cjs`、`deploy/check-version.cjs` | 每次改代码都逼着同步「1667 例/276 项」这类数字 |

**测试规模**：70 文件 / 1,667 例 → **58 文件 / 1,484 例**（全部通过）。
**保留的判据**：纯函数测试（改 lib 时能立刻发现判据被破坏）+ `test-http-integration`（真起进程打 HTTP）。
**发布闸门**：`verify-release` 简化为「静态闸门 8 项 + 双端单测」，不再跑变异/文档校对/版本清单。

> **流程纠正**：以后新功能先真机验证（真实请求 + journal + metrics），确认能用再补**最小必要**的判据测试。
> 不再写源码字符串断言、变异测试、文档数字同步这类东西；改动后的证据要是真机输出，而不是「N 例全绿」。

### 4.5.26 修网关超时：`idle_timeout_ms = 0` 终于真的等于「不限时」（2026-12-16）

**问题**：长任务跑到一半被切断 / 报错，用户希望「不限时」。而配置里写 `idle_timeout_ms: 0` 无效。

**根因**（一行代码）：

```js
const idleMs = Number(process.env.TRAE2API_IDLE_TIMEOUT_MS || (cfg && cfg.idle_timeout_ms) || 600000);
```

`0` 被 `||` 当假值吃掉，最终变成 **600000**（10 分钟）。
而消费侧明明写着 `if (!idleMs) return;`（不挂定时器 = 不限时）——设计上支持 0，取值却传不进来。

**修法**：新增 `resolveIdleMs({envVal, cfgVal, dflt})`（`lib/stream-guard.cjs`），
按「是否显式设置」取值：显式 `0` 就是 0（不限时）；空串/null/非法/负数才回退默认。

**同时放宽三处硬编码 RPC 超时**（慢上游下会直接失败），全部改为可配置：

| 配置项 | 默认 | 原硬编码 |
| --- | --- | --- |
| `create_session_timeout_ms` | 120000 | 45 s |
| `send_message_timeout_ms` | 180000 | 90 s |
| `subscribe_timeout_ms` | 120000 | 60 s |

**测试**：`test-stream-guard` 26 → **36**（+10 条 `resolveIdleMs`，含「配置 0 → 0」「环境变量 0 覆盖配置」）。
**变异**：+2 条（退回 `||` 写法 / 忽略显式设置），全被杀。

> 教训：`Number(x || y || dflt)` 这种写法会**静默吞掉合法值 0**。
> 凡「0 是有效取值」的配置，必须用「是否显式设置」判断，不能用 `||` 兜默认。

### 4.5.25 修 4.5.23 的覆盖盲区：过渡语在 DSH 真实链路上从未生效（2026-12-14）

**故障**：18:49 又一次空手停 —— journal 记 `empty_content`、耗时 57.8 s、思考 12,163 字符、
正文 0、无 CALL。而 4.5.23 的过渡语本该治它。

**根因**：4.5.23 的判据是「**末条消息**是 tool 才补过渡语」，但 DSH 的 agent loop 在工具结果之后
还会再插一条**自动生成的 user 消息**（`<system-reminder>` 时间采样）。于是网关看到的末条是 user，
判据不成立 ⇒ **过渡语在所有真实请求里都没加上过**。

本地三种形态实测（改前）：

| 形态 | 过渡语 | 是否正确 |
| --- | --- | --- |
| 末条是 tool | 加上了 | ✓ |
| **tool + 自动 reminder（DSH 真实形态）** | **没加** | ✗ 这就是 bug |
| tool + 用户真实新指令 | 没加 | ✓（不该加） |

**修法**：算「有效最后一条」—— 从末尾往前跳过连续的自注入 reminder，再看真正最后一条实质消息是不是 tool。
新增 `TraeService.isAutoInjectedUser(text)`（认 `<system-reminder>` 前缀或 `Time sampled while preparing turn` 开头），
过渡语追加在**整个 prompt 最末尾**（若末条是 reminder，就排在它后面，离模型最近）。

**测试**：`test-tool-result-hint` 20 → **31**（+11 条形态用例，含「tool+reminder 仍加」「多条连续 reminder」
「用户真实新指令不加」「reminder 前不是 tool 不加」「hint=false 仍不加」）。
**变异**：+2 条（不认 reminder / 跳过循环失效），全部被杀；全量 129/129。

> 教训：**「最后一条消息」不等于「最后一条实质消息」**。
> 客户端会在任意位置自动插入 reminder，判据必须按语义找，不能只看数组末元素。

### 4.5.24 修「库忙自动重试从未生效」+「报错却静默成功」（2026-12-14 真实故障）

**故障**：17:54 一次对话直接失败，journal 记 `upstream_error`，detail 是
`create_chat_session failed: ... (code: 5) database is locked`（SQLite `SQLITE_BUSY`）。

**缺陷 ①：4.5.21 的库忙自动重试从未生效。**
重试条件里含 `(!stream || !res.headersSent)`，本意是「还没给客户端发任何东西」。
但 stream 请求一开始就 `beginSse()` 发了 SSE 头，于是该条件对**所有真实 DSH 流量恒为 false**。
铁证：`trae2api_db_busy_retries_total` 一直是 **0**；那次 `create_chat_session` 只花了 12,352 ms
（远低于 20 s 长尾上限），按设计本该重试，日志里却连一条 `[upstream-db]` 都没有。
**原用例只测非流式**，所以一直绿——这是测试盲区。

**缺陷 ②：上游报错但吐过思考时会静默成功。**
空结果守卫的判据是 `无正文 && 无思考 && 无 usage`，只要吐过思考就不触发；
于是走到 `onlyThinking` 分支返回 `200 + 只有思考 + finish=stop` —— 客户端表现为**空手停**。
实测（注入 `db-busy-after-thinking`）客户端确实收到 `finish=stop`、usage 全 0、无错误帧。

**修法**：判据抽成 `lib/stream-guard.cjs` 两个纯函数，server 只做接线。

- `canRetryDbBusy({retried, fastEnough, clientGone, anyDeltaSent})`：
  用「是否已发过正文/思考」（`anyDeltaSent`）代替「是否发过头」。
  SSE 头与 role 帧重复无害（`ensureHead` 有 `headSent` 保护），但吐过思考后重试会让客户端收到重复内容。
- `isFailedNoContent({content, calls, errMsg, status})`：
  上游明确失败（有 `errMsg` 且 status 非完成态）且无正文无调用 ⇒ 必须报错。
  正常「模型只思考完就停」（无 `errMsg`、`status=completed`）不受影响。

**测试**：`test-stream-guard.cjs` 26 例；`test-http-integration` 88 → 93（+6 条流式库忙重试、
+4 条「发过思考不重试」）；新增注入 `db-busy-after-thinking`。
**反向验证**：把重试条件还原成旧判据，流式用例立刻 4 条红（含 `db_busy_retries_total 0`）。
**变异**：4 条钉住 `stream-guard` 两个判据，全部被杀。

> 教训：`!res.headersSent` 在「会主动发心跳」的流式网关里几乎恒为 false，
> 用它判断「客户端还什么都没看到」是错的；要看的是**有没有发过内容 delta**。

### 4.5.23 末条工具结果后补过渡语（2x2 交叉实验 48 样本，2026-12-14）

**要治什么**：长任务里偶发「只出思考、正文和 CALL 都是 0、`finish=stop`」的空手停。
DSH session 日志显示那一轮模型思考 30,736 字符，末尾停在 `Let me finalize.` 就结束了——
不是预算耗尽（completion 8,601 / 上限 131,072），也不是网关掐断。

**为什么盯上提示词结构**：网关把最后一条消息原样接在 prompt 末尾（`lib/trae.cjs`），
而工具结果会被渲染成 `工具(xxx) 返回：…`。于是模型每轮拿到的"最后一句"是**光秃秃的工具结果**，
得自己反推"我现在该干什么"——那轮 3 万字思考里 `Let me` 出现 104 次、`Actually` 43 次。

**2x2 交叉实验**（因素 P=「CALL 必须第一行」约束的有无、H=工具结果后过渡语的有无；
每格 12 次、交错执行抵消上游漂移、Tukey IQR 判异常并单独核对是否上游抖动）：

| 格 | 思考中位 | 耗时中位 | 出 CALL | 空手停 |
| --- | --- | --- | --- | --- |
| P0H0（原默认） | 15,338 | 57.5 s | 9/11 (82%) | 1/11 |
| **P0H1（本版采用）** | **8,024** | **35.0 s** | **11/11 (100%)** | **0/11** |
| P1H0 | 5,618 | 42.0 s | 10/12 (83%) | 2/12 |
| P1H1 | 5,991 | 33.0 s | 8/11 (73%) | 0/11 |

空手停按过渡语分组：**H1 = 0/22，H0 = 3/23**（Fisher 单尾 p≈0.125，方向一致但未达显著）。

**结论**：采用 P0H1 —— 保留「CALL 必须第一行」（去掉它会让 CALL 率降到 73–83%，
与 2026-11-19 实测「放第一行 12/12、放末尾 7/8」一致），只补过渡语。

**实现**：`lib/trae.cjs` 新增 `TOOL_RESULT_HINT` 与 `flattenMessages` 的 `opts.toolResultHint`；
`server.cjs` 读 `tool_result_hint` 配置（默认 `true`，`false` 关，字符串自定义）；
`test-tool-result-hint.cjs` 20 例覆盖末条 tool/user/system、true/false/自定义/不传、
空 messages、思考回填共存；2 条变异钉住判据。

> 注意：空手停样本总共只有 3 次，统计力弱。这一版是按「多维度一致 + 机制说得通」落地的，
> 真实长任务里仍需继续观察它是否真的消失。

### 4.5.22 修「流式 + 不声明工具」正文重复两遍（2026-12-09 多轮长对话实测发现）

**现象**：同一提示，非流式返回 `好`，流式却拼出 `好好`；长文本同样精确翻倍
（`今天天气很好` → `今天天气很好今天天气很好`，前半 === 后半，3/3 稳定复现）。

**根因**（`server.cjs` 的 `emit.content` 里 no-tools 快分支）：

```js
if (!useTools) {
  ensureHead();
  sendSse(res, {... delta: { content: d } ...});   // 逐帧流出了
  return;                                          // ← 却漏了 streaming = true
}
```

收尾处 `if (contentText && !streaming)` 因此仍判定「还没流过」，把整段正文又补发一次。
带工具时不会重复——工具路径在扫描 CALL 行时已把 `streaming` 置真。

**影响面**（journal 1,487 条实测）：流式+无工具 **271 条（18%）** 会中招；
流式+有工具 536 条、非流式 680 条正常。DSH 自己总带 37 个工具，所以日常对话没暴露；
用 OpenAI SDK / curl 直接流式调用会看到双份正文。

**修法**：`streaming = true;`（一行）+ 端到端回归用例。

**回归用例怎么保证不是空测**：新增故障注入 `TRAE2API_FAULT_INJECT=echo-ok`，
它在 `runOnce` 开头**模拟上游分片**（`for (const frag of ['测试','正文']) emit.content(frag)`），
真正走「逐帧流出」那条路径。断言流式拼出的正文必须**等于**非流式正文。
把修复临时去掉后这两条立刻红：

```
✗ 流式拼出的正文与非流式完全一致 → {"流式":"测试正文测试正文","非流式":"测试正文"}
✗ 正文长度等于固定内容长度（不是两倍） → 8
```

> 第一版注入是在函数末尾直接 return 固定正文——反向验证时**全绿**，说明它根本没走 `emit.content`，
> 属于空测。改成"模拟分片"后才有意义。

### 4.5.21 上游「数据库忙」可归因 + 自动重试一次（2026-12-05 真实故障）

**故障**：用户调 `DeepSeek-V4-Pro`（`chat`、携带 37 个工具定义、流式），等了 **2 分 13 秒**后报错。
journal 原文（`data/requests.jsonl` 最后一条，2026-12-05 03:55:17）：

```json
{"model":"DeepSeek-V4-Pro","status":"upstream_error","ms":132856,"tools":37,
 "blockChars":6297,"finishReason":"upstream_error",
 "statusDetail":"Database error: Execution Error: error returned from database: (code: 5) database is locked"}
```

**根因在上游，不在网关**：`(code: 5)` 是 SQLite 的 `SQLITE_BUSY`，报错来自 ai-agent（Rust / SQLx）自己的本地库
`C:\Users\Administrator\.marscode\ai-chat\AppData\vscode\ai-agent\database.db` —— 实测 **1216 MB**、WAL 10 MB，
该进程（`ai-agent.exe`，已连续运行 3 天）**独占打开**这个文件（只读打开都会失败）。
同一形态的错误在库里共 **14 次**：多数是 40–640 ms 速败，少数拖到 58–132 秒 —— 这次正好撞上长尾。

**网关原先的两个问题**（本版修掉）：

1. **建议把人带偏**：这条错误走 `diagnoseEmpty()` 的通用分支，给出的排查顺序是「① 面板 IPC 是否已连接；
   ② 日志里 [aha] RPC 失败/重连」—— 而真正原因是上游库写不进去，跟 IPC 无关。
2. **能安全重试的时候没重试**：那些 40–640 ms 的速败，其实一个字都还没发给客户端，重试一次大概率就过。

**修法三件**：

- 新增 `lib/upstream-error.cjs`（16 例）：把上游错误归成 `db-locked` / `runtime-not-ready` / `rate-limited` /
  `model-unavailable` / `unknown`，每类给一句**可操作**建议；`isRetryableDbBusy()` 只对 `db-locked` 为真。
  误命中也有用例钉着（`code: 500`、`file is locked`、`model is locked` 都不许算库忙）。
- `diagnoseEmpty()` 增加 `db-locked` 专门分支：
  提示改成「上游运行时的本地数据库写入被占用……**这不是你的请求内容有问题**，重试通常能过；
  连续多次则重启运行时能清掉锁与 WAL，长期解法是清理 ai-agent 的历史会话库」，**不再提 IPC**。
- `server.cjs`：**在「一个字都没发给客户端」时**（`!sentPayload && (!stream || !res.headersSent)`）自动重试一次
  （800 ms 退避，只重试一次）；已经吐过思考帧/正文则不重试（会让客户端收到重复内容），但错误消息里附上建议。

**验证**：`test-upstream-error` 16/16；`test-status-map` 69 → **76**（新增 7 条：库忙仍归因 `upstream_error`、
保留上游原文、建议可操作、不再提 IPC、其它错误不被吞掉）；变异 117 → **121**（含「库忙不再算暂态」被杀）。

**只救速败，不救长尾（这条很关键）**：同一形态错误的历史实测分两簇 —— 40/59/62/171/339/637 ms 速败，
与 58 s / 99 s / 132 s 长尾。速败是"那一刻写冲突"，重试大概率过；长尾说明运行时真的卡住了，
再等一轮只是把 2 分钟变 4 分钟。所以重试还带一个**首轮耗时上限**（默认 20 s，
`TRAE2API_DB_RETRY_MAX_MS` 可调）：超了就**不重试**，改为在日志里写明原因并直接把可操作建议返回。
（**4.5.30 已改**：根因查明为 ai-agent 的 model_mgr 慢同步（21–45 s），21.5 s 长尾也能被重试救回来；
改成「退避 + 60 s 总预算」，`TRAE2API_DB_RETRY_MAX_MS` 取消，见 4.5.30。）

**端到端验证（不是只测纯函数）**：给 `server.cjs` 加第三个故障注入模式 `TRAE2API_FAULT_INJECT=db-busy-once`
（第一次伪装成 `database is locked`，第二次直接返回固定成功），`test-http-integration` 因此多 9 条断言（67 → **77**）：

```
✓ 库忙一次 → 自动重试后返回 200            （不是 502）
✓ 重试后的正文就是第二次的结果
✓ 日志留下自动重试的痕迹 [upstream-db]
✓ 日志里只重试一次（不是无脑循环）
--- 长尾分支（db-busy-slow-once + 上限 200ms）---
✓ 首轮超上限 → 不重试，直接 502
✓ 502 文案给的是库忙建议（不是 IPC）
✓ 日志写明「不再重试」及原因
✓ 长尾分支没有真的重试
```

并**反向验证过它抓得住接线断裂**：把重试条件临时改成恒假后跑，这 4 条立刻红（`502` + 提示里带着库忙建议），
证明这套断言不是空测。另外 `/metrics` 新增 `trae2api_db_busy_retries_total`，
「到底触发过没有」不必再只靠翻日志。

> 注：本次故障的长尾（132 s）**不可能靠网关缩短** —— 上游自己卡了 2 分钟才回错。
> 网关能做的是：短的那一类自动救回来、长的这一类把原因和建议说清楚。
### 4.5.20 慢文件可见 + 锁会告诉你等什么 + 变异第十四批（2026-12-05）

**① 慢文件报告：让"偶发红"这类东西自己浮出来**

第十九轮那个偶发红的 `test-http-integration`，其实一直是全量里最慢的几个之一（每例都真起网关子进程），
但在 `run-tests` 的输出里**看不见耗时** —— 所以它红的时候只能猜。现在每个文件的耗时都记下来，
汇总时用**中位数**（不受极慢值影响）比一遍，超 3 倍的单列：

```
67 文件 / 1550 例 / 失败文件 0
⏱ 慢文件（> 3× 中位数 113ms）：test-platform-load.cjs 4939ms（43.7×）、
   test-login-profile.cjs 2624ms（23.2×）、test-http-integration.cjs 1961ms（17.4×）、…
```

- 判据在 `tools/timing.cjs`（16 例）：`median` / `slowFiles` / `slowReport`；
- **只提示、不改退出码**：慢不一定错，但慢得离谱就值得看一眼；
- 中位数为 0 时不报（否则全是 1ms 的瞬时测试会被报成"无限倍"）。

**② 锁里记下"谁在跑、跑什么"，被挡时直接告诉你等哪条命令**

第十九轮的锁只说"被 mutation-check（pid 10612）占用"，还得自己回忆那是什么。现在多了 `cmd` 与 `describeLock`：

```
⚠ 变异任务正在跑（被 mutation-check（pid 10612，0s 前）占用），此时单测结果不可信
  等 mutation-check（node tools/mutation-check.cjs）（pid 10612，已跑 42s）跑完再试
```

边界都钉住了：没有 `cmd` 时不出现空括号、pid 非法时用 `?` 占位、时钟倒退时不出现负数秒（`test-run-lock` 12 → **21 例**）。

**②b 审查当场抓到：新功能其实没生效（本轮 P1，已修）**

`describeLock` 写好了、`judgeLock` 也把它塞进 `hint`，但 **`acquire` 在 busy 分支返回时没把 `hint` 传出去**：

```js
if (v.busy) return { ok: false, reason: v.reason, stale: false };   // hint 丢了
```

于是 `mutation-check` 里那句 `lock.hint || 默认文案` **永远走默认分支** —— 新功能等于没上。
我的 18 条用例也没抓到：它们只测 `judgeLock` / `describeLock` 这两个纯函数，**没测 `acquire` 这条路**。

- 修：`acquire` 透传 `hint`；
- 补 3 条 `acquire` 集成用例（真在临时目录里写锁文件，断言 hint 一路传出来）；
- 补 1 条变异：把 `hint: v.hint` 去掉必须被杀（它就是这次的 bug 形状）。

> 教训：**纯函数测得再全，也证明不了"字段有没有传出去"**。凡是"组装 A → 传给 B"的链，
> 至少要有 1 条真的走完 A→B 的用例。

**③ 变异 106 → 117 条（第十四批：models 5 + settings-schema 5 + run-lock 1），117/117 全杀**

这批**一开始有 6 条存活**，全是真的覆盖空洞 —— 变异的价值就在这里：

| 存活变异 | 说明什么 |
| --- | --- |
| `models`：建议不过滤零分 | `suggest` 没测过"完全不相干的查询应该不给建议"（原来会返回一堆无关模型名） |
| `models`：建议条数 4 → 5 | 上限没测过 |
| `models`：显示名条目缺 `name` 也命中 | 没测过畸形目录项（会把 `undefined` 当模型名返回） |
| `settings-schema`：`isInt` 放过空字符串 | 没测过 `rate_limit_per_min: ""` 这类提交（会被当成 0 写入） |
| `settings-schema`：别名值为空串 | 没测过 `{"foo": ""}` |
| `settings-schema`：键/值上限 64 → 65 | 没测过边界；补的时候还发现**两个判定会互相掩盖**，必须"键超长+值很短"与"值超长+键很短"各来一条 |

补完 11 条用例后全杀；再加 1 条（见 ②b）共 117 条。`test-model-alias` 18 → **21**、`test-settings-schema` 73 → **82**。

**本版测试口径**：

```
node tools/run-tests.cjs        → 67 文件 / 1550 例（+ 慢文件报告）
node tools/mutation-check.cjs   → 117/117 变异被杀
node test-timing.cjs            → 16/16
node test-run-lock.cjs          → 21/21（含 describeLock 6 条 + acquire 集成 3 条）
```
### 4.5.19 并发互斥（运行锁）+ verify-release --only + 变异第十三批（2026-12-05）

**① 真问题（P1，工程约束只写在嘴边）：审计与变异并发会造出假故障**

`mutation-check` 的工作方式是**原地改文件 → 跑测试 → 立刻恢复**。只要此时有另一个进程在跑单测，
它读到的就是改坏的 helper —— 第十七、十八轮我各踩了一次，表现为"某个测试从 `C:\` 启动会失败"这种
**看起来像产品缺陷、其实是并发干扰**的结果，每次都要额外花时间逐文件复核。
第十八轮把它记成 P2「操作约束」，但那等于"靠人记得"。

这轮做成机器约束 `tools/run-lock.cjs`（12 例单测）：

| 判据 | 行为 |
| --- | --- |
| 没有锁 | 不忙 |
| 锁里 pid 已不存活 | 视为陈旧（进程被强杀后的残留） |
| 锁超过 30 分钟 | 视为陈旧（防 pid 复用） |
| pid 为 0/负数/缺失 | 视为陈旧 |
| `pidAlive` 抛异常 | 当不在（保守但不崩） |
| 其余 | 忙 |

接线：`mutation-check` 开跑前拿锁（`process.on('exit')` 与 `SIGINT` 都释放），
`run-tests` 开跑前查锁——被占用就**退 3**（与"通过 0 / 失败 1"刻意区分），
`verify-release` 把退 3 的步骤标成 🚫 并在汇总里写「其中 N 项是「被占用」，不是失败」。

实测（手工造一份"当前进程持锁"的锁文件）：

```
node tools/run-tests.cjs        → ⚠ 变异任务正在跑（被 mutation-check（pid 10612，0s 前）占用），此时单测结果不可信 → 退出码 3
node tools/mutation-check.cjs   → ⚠ 另一个变异任务正在跑 → 退出码 3
```

**② `verify-release --only <子串>`**

改文档/局部改动时不必全跑 13 道闸门：

```
node tools/verify-release.cjs --only lock --fast
  ✅ 静态闸门 run-lock   0.1s   合计 12/12 通过
```

顺带把 4 个此前漏登记的闸门纳入发布闸门清单（`test-test-files` / `test-creds-pure` /
`test-release-gate` / `test-run-lock`）—— 以前它们只在单测里跑，不在发布闸门里跑。

**②b 审查当场抓到的一个后门（本轮 P1，已修）**

`--only` 是这轮新加的功能，但收尾写凭据那段**没记录 only** ——
于是 `node tools/verify-release.cjs --only lock --fast` 跑 86 秒就能拿到一份 `judgeStamp` 认可、
足以推代码的凭据。**等于给"跳过闸门"开了后门，而这正是发布凭据要防的事。**

- 凭据里记录 `only`；`judgeStamp` 见到非空 `only` 直接拒：「凭据来自 --only lock（只跑了一部分闸门），不是全量」；
- 屏上也写明「凭据会标记为部分闸门 ⇒ 不能用来推送」；
- 补 2 条用例（`--only` 凭据拒绝 / 空 `only` 不误伤）。

> 教训：**新加一个"省时间"的开关时，必须同时问一句"它会不会削弱已有的保证"**。

**③ 变异 96 → 106 条（第十三批：boot-warmup 3 + heal-guard 3 + run-lock 3 + release-gate 1），106/106 全杀**

`boot-warmup` / `heal-guard` 上一轮各只有 1 条变异，覆盖的都是主干；这轮补的是边界判据：

| 变异 | 若真的发生 |
| --- | --- |
| `boot-warmup`：错误形态不再校验 | 任何错误都在冷启动窗口内重试一次 → **掩盖真故障** |
| `boot-warmup`：空 status 不再按上游错误处理 | 没给 status 的正常冷启动失败被漏掉 |
| `boot-warmup`：超时类也重试 | 用户等待时间翻倍 |
| `heal-guard`：不认 query 的 `confirm` | `?confirm=heal` 失效（只认 body） |
| `heal-guard`：`force` 只要真值就认 | 字符串 `false` 也会被当成强制重启 |
| `heal-guard`：健康时返回 400 而非 409 | 客户端无法区分"没确认"与"被拒绝" |
| `run-lock`：锁永不过期 | 强杀后残留锁永久挡住测试 |
| `run-lock`：持锁进程已死仍算占用 | 正常流程被永久拦住 |
| `run-lock`：非法 pid 当有效 | 0/负数被当成真进程 |

**④ 顺手修掉一个"偶发红"的测试（本轮审查发现）**

2026-12-05 01:30 那次全量里 `test-http-integration.cjs` 红了一次（之后连跑 3 次 + 发布闸门复跑都绿）。
可疑点很明确：`freePort()` 是「绑定 0 取端口 → 关掉 → 交给子进程」的 TOCTOU 写法，
端口可能在窗口内被别的进程拿走 ⇒ 子进程 `listen` 失败 ⇒ `/healthz` 永远不 ok ⇒ 测试报红。
而旧实现**连子进程日志都不留**，排查只能靠猜。

- 起不来时把子进程 stdout/stderr 尾巴打出来（下次直接看到 `EADDRINUSE`）；
- **换一个端口重试一次**（TOCTOU 的实际解法）；
- `startServer` 返回实际使用的端口，4 处 URL 改用 `s.port`（不再假定 `PORT_X` 生效）。

实测：连跑 5 次全绿（67/67）；另用一个**自己占住端口**的探针强制走重试分支 —— 
`exit=0、67/67 通过、触发过重试=true、红点=0`（证明重试链路真的有效，不是写了没跑）。

**本版测试口径**：

```
node tools/run-tests.cjs        → 66 文件 / 1513 例
node tools/mutation-check.cjs   → 106/106 变异被杀
node test-run-lock.cjs          → 12/12
node -e 造假锁实测（持锁者 = 本 shell 的 pid）→ run-tests / mutation-check 均退 3；
陈旧锁（pid 已死）→ busy=false stale=true 放行；删锁后恢复 0
```
### 4.5.18 真实 DNS 对照 + 发布凭据（推之前必须过闸门）+ 变异第十二批（2026-12-04）

**① 真实 DNS 对照用例（默认跳过，`TRAE2API_LIVE_DNS=1` 开启）**

上一轮把 `assertPublicAddrs` 的 lookup 做成可注入，补的 7 条全是注入式 ——
那只证明「判据逻辑对」，证明不了「真实链路也走同一条判据」。现在补了联网对照：

| 用例（联网才跑） | 断言 |
| --- | --- |
| `assertPublicAddrs('example.com', 真 lookup)` | 放行且有结果 |
| 真实 vs 注入对同一域名 | **结论一致**（两条路径共用判据） |
| `assertPublicAddrs('localhost', 真 lookup)` | 拒绝（解析出 127.0.0.1/::1） |
| 不存在的域名 | 当解析失败拒绝 |

默认不跑（会真查 DNS），线上实测 4/4 通过；`test-attachments` 58 → 62 例（联网模式）。

**② 发布凭据：忘了跑闸门就推不上去**

上一轮做了 `verify-release.cjs`，但它只是"可选脚本"—— 忘了跑照样能推。这轮把它变成机器判据：

- `tools/release-gate.cjs`（纯函数，17 例单测）：`buildStamp()` / `judgeStamp()`；
- `verify-release` 通过时写一份凭据到 `data/` 下（该目录已在 gitignore，不入库），
  数字全部**从实际输出解析**（Windows/Linux 文件数与用例数、变异 killed/total）；
- 推送脚本前置检查这份凭据，不过就退出 1（推送脚本在工作目录、不在本仓库内）。

判据故意严格（每条都有正/反用例）：

| 判据 | 拒绝理由 |
| --- | --- |
| HEAD 一致 | 「改了代码就得重跑」 |
| 分支一致 | main 的凭据不能推 feat/linux（两分支测试集合不同） |
| 本机通过 | 「本机单测没有通过记录」 |
| **Linux 通过** | 「**Linux 端没有通过记录**（只跑本机不算通过）」 |
| 变异全杀 | killed === total |
| 保鲜期 6 小时 | 「凭据过期」 |

实测：无凭据时推送被拒（退出码 1），提示里给两条出路（跑闸门 / `--skip-gate` 留痕绕过）。

> 顺带一处设计修正：`release-gate.cjs` 起初放在 `lib/`，被 `test-lib-coverage` 与 `test-no-dead-code`
> 正确拦下（lib 里不许有谁都不 require 的孤儿模块）。它是**发布流程工具**，不是网关产品模块，
> 已移到 `tools/`。**闸门拦住了闸门自己的错误放置** —— 这是它该有的样子。

**③ 变异 81 → 96 条（第十二批：status-map 6 条 + request-validate 4 条 + release-gate 5 条）**

| 模块 | 变异 | 若真的发生 |
| --- | --- | --- |
| `status-map` | 客户端断开不单独归因 | 客户端主动断与真错误混在一起，统计失真 |
| `status-map` | 思考超预算不单独归因 | 同上 |
| `status-map` | 摘要请求不豁免截断守卫 | DSH 上下文压缩被误判"调用截断" |
| `status-map` | 已有调用仍可能被判截断 | 正常工具调用被误杀 |
| `status-map` | 只出思考不判 `empty_content` | 空回答混进成功 |
| `status-map` | 只看 `timeout` 不看 `idle_timeout` | 看门狗超时不被识别 |
| `request-validate` | assistant+tool_calls 空正文被拒 | **多轮工具对话直接不可用** |
| `request-validate` | `n=2` 被放过 | Trae 单候选通道静默只返回一条 |
| `request-validate` | 负数 `max_tokens` 被放过 | 上游行为未定义 |
| `request-validate` | `tool_calls.function.name` 不校验 | 空名字调用打到上游才炸 |
| `release-gate` | Linux 没过也放行 / HEAD 变了也放行 / 分支不符也放行 / 凭据永不过期 / 变异没全杀也放行 | 回到"只在本机绿"、或拿旧凭据推新代码 |

**96/96 全杀**。这批没有存活项 —— 说明前十七轮补的用例已经把这几处的判据扎得比较密。

**本版测试口径**：

```
node tools/run-tests.cjs        → 65 文件 / 1499 例
node tools/mutation-check.cjs   → 96/96 变异被杀
node test-release-gate.cjs      → 15/15
TRAE2API_LIVE_DNS=1 node test-attachments.cjs → 62/62（含 4 条真实 DNS 对照）
```
### 4.5.17 修 SSRF 判据的可测性 + creds 纯判据入变异 + 发布闸门（2026-12-04）

**① 真问题（P1，安全判据完全不可测）：DNS 层的 SSRF 防护没法验证**

`lib/attachments.cjs` 的 SSRF 有两道：① 字符串判据（`isPrivateIp`）② **DNS 解析后**再判一次
（防「公有域名解析到内网」）。第二道以前是死代码：

```js
addrs = await dns.promises.lookup(host, { all: true, verbatim: true });   // 直接调全局 DNS
```

要测它就得劫持 DNS。更糟的是**它真的漏了洞**：上一轮变异证明「只判第一条地址」「空结果不报错」都不会红 ——
因为它们压根没被测过。

修法：把 lookup 变成可注入参数（默认仍是真 DNS），调用链一并透传：

```js
async function assertPublicAddrs(host, lookup = dns.promises.lookup) { … }
async function saveRemoteUrl(url, timeoutMs = 15000, opts = {}) { … await assertPublicAddrs(host, opts.lookup); }
```

补的用例（`test-attachments` 51 → 58 例）：

| 场景 | 断言 |
| --- | --- |
| 域名解析到 **169.254.169.254**（云元数据） | 拒绝，且错误里带出该地址 |
| 域名解析到 `fd00::1`（IPv6 ULA） | 拒绝 |
| 注入式：公网结果 | 放行 |
| 注入式：**混合列表**（公网 + ULA） | 拒绝（不能被"第一条是公网"骗过去） |
| 注入式：空结果 / lookup 抛错 | 一律当解析失败拒绝 |

**② `creds` 从"整模块不可变异"变成 5 条变异**（上轮 backlog 里自我豁免的那条被推翻）

原来把 `lib/creds.cjs` 整块归为"含网络/DPAPI，不可离线变异"。实际上**纯判据可以抽出来**：

```js
function resolveUserDirs({ env, platform, home })   // 4.5.15 那次「Linux 起不来」的判据本身
function aclPrincipals() / aclPrincipalNames()      // ACL 主体清单（必须含当前用户）
```

抽出后新增 `test-creds-pure.cjs`（12 例，**两端都跑**，不是 `@windows-only`），
5 条变异全部被杀：

| 变异 | 若真的发生 |
| --- | --- |
| 平台判断恒真 | Linux 也去 Windows 的 AppData 找凭据 |
| Windows 兜底目录写成 `.config` | Windows 上找不到 VS Code 凭据 |
| `state.vscdb` 路径少一层 `User` | 永远找不到桌面凭据 |
| ACL 清单漏掉当前用户 | **进程把自己锁在外面**（`hasCreds=false`、`/v1/models` 500） |
| `aclPrincipalNames` 不去 `:F` | `icacls /remove:d` 参数非法 |

**这条要记进方法论**：别用"这个模块有 IO"当整块豁免的借口 —— 先看能不能把纯判据抽出来。
`resolveUserDirs` 的注入式设计还顺带解决了「在 Windows 上测不了 Linux 分支」的老问题（平台参数可注入）。

**③ 发布闸门 `tools/verify-release.cjs`：让"只在本机绿"不再能蒙混**

第十五轮的教训是「本机全绿，但 Linux 起不来」。现在一条命令跑完所有必过项：

```
== 发布闸门 ==
  ✅ check-version（226+ 项清单）      ✅ verify-docs（8 项文档校对）
  ✅ 静态闸门 mutation-manifest / mutation-backlog / assert-quality / dead-const
     / portability / platform-load / e2e-keys
    ✅ 双端单测 + 变异   →  Windows 64 文件 1482 例 / Linux 63 文件 1464 例，变异两端 81/81
  结论: 全过（含 Linux 端）
```

- **默认包含 Linux**；想跳过必须显式 `--skip-linux`，且**退出码 3**（刻意与"通过 0"、"失败 1"区分），
  屏幕上还会打一行「这只证明本机能跑，不证明 feat/linux 能跑」。
- `--fast` 跳过变异（改文档时用，仍跑双端单测）。
- `run-tests.cjs` 在仓库模式下单独跑（Windows）会打一行提醒：
  `⚠ 只跑了本机（Windows）。发版前请跑: node tools/verify-release.cjs（含 Linux 端）`
  ——由双端脚本调起时（`TRAE2API_VERIFYING_BOTH=1`）不打印，避免噪音。

**③b 顺手修掉一处自己踩的坑（值得记）**

`test-creds-pure.cjs` 的头注释里我写了「两端都跑，不是 `@windows-only`」——
字面量标记被 `tools/test-files.cjs` 的内容判据当成"仅 Windows"，于是 **Linux 上静默少跑 12 例**。
这正是 4.5.6 那次「名字误伤」的镜像问题：**判据一旦基于内容，内容里提到它就等于声明它**。

- 修法：注释里不再写字面标记；
- 加固：`test-test-files.cjs` 新增一条闸门 —— **标了 `@windows-only` 的测试必须真的用到 Windows 专属能力**
  （`icacls`/`powershell`/`Win32_`/`APPDATA` 等），否则判为误标直接红。

**④ 变异 74 → 81 条**（creds 5 + attachments 2），**81/81 全杀**；backlog 缺口 3 → **2**
（`aha`/`cdp` 明确记为"无法离线变异"，理由写进清单，不再是含糊的"待做"）。

**本版测试口径**：

```
node tools/verify-release.cjs      → 全过（含 Linux）：Windows 64 文件 1482 例、Linux 63 文件 1464 例
node tools/mutation-check.cjs      → 81/81 变异被杀
node test-mutation-backlog.cjs     → 覆盖 28/30，缺口 2（aha / cdp，均不可离线变异）
node test-creds-pure.cjs           → 12/12（两端都跑）
node test-attachments.cjs          → 58/58
```
### 4.5.16 第十批变异（Cookie / 图片附件）+ 双端验证一条命令 + Linux 的 zmq 依赖说清（2026-12-04）

**① 变异清单 66 → 74 条：打「面板登录态」与「图片抓取安全」**

| 模块 | 变异 | 若真的发生 |
| --- | --- | --- |
| `cookie` | 多跳代理不再取第一段 | `X-Forwarded-Proto: https, http` 被判成非 https ⇒ 该加 Secure 时没加 |
| `cookie` | HTTP 部署也加 `Secure` | 局域网 HTTP 下浏览器**直接不存**这个 cookie ⇒ 登录永远失败 |
| `cookie` | `Max-Age=0` 也写进登录响应 | 清理语义与登录语义混淆，刚登录就被清 |
| `cookie` | `Max-Age` 不取整 | `Set-Cookie: Max-Age=604799.9` 属非法值 |
| `attachments` | TTL 判反 | 留下过期文件、删掉刚写的 |
| `attachments` | 命中时重写而非刷 mtime | 去重语义丢失（每轮都重写同一文件） |
| `attachments` | SSRF 防护漏掉 IPv6 ULA | `fd00::/8` 内网可被抓取 |
| `attachments` | SSRF 防护漏掉链路本地 `169.254.` | **云元数据地址可被抓取**（`169.254.169.254`） |

**74/74 全杀**。这 8 条里有 **4 条一开始存活**，全部是真实覆盖空洞：

| 存活变异 | 为什么没红 | 补的用例 |
| --- | --- | --- |
| `cookie` Max-Age 不取整 | 原断言 `\/Max-Age=604799\/` 是**子串匹配**，`604799.9` 也能过 | 改成按 `; ` 切分后精确 `includes('Max-Age=604799')` |
| `attachments` TTL 判反 | `cleanup()` 只验了「可重复调用不崩」 | 造一个 25 小时前的旧文件 + 一个新文件，断言旧的删、新的留 |
| `attachments` 漏 IPv6 ULA | `isPrivateIp` **没导出**、也没测过 | 导出并加 11 条内网 / 5 条公网矩阵（含 `fd00::1`、`169.254.169.254`） |
| `attachments` 漏 `169.254.` | 同上 | 同上（云元数据那条是关键） |

`test-attachments` 从 32 例涨到 **51 例**。

**② 双端验证做成一条命令**（`tools/verify-both.cjs`）

第十五轮才发现「`feat/linux` 在 Linux 上起不来」——前十四轮全在 Windows 上验，跨平台可运行性一直是推理。
现在：

```bash
node tools/verify-both.cjs                 # 本机(Windows) + WSL(Linux) 各跑全量单测与变异，并对比
node tools/verify-both.cjs --skip-mutation # 只跑单测（快）
node tools/verify-both.cjs --distro Ubuntu2604
```

输出形如：

```
== 双端验证（trae2api-release）==
平台      单测                                  变异
Windows  63 文件 / 1462 例 / 失败 0            74/74 ✅
Linux    62 文件 / 1444 例 / 失败 0            74/74 ✅   (node v22.22.1, Ubuntu2604)

案例数差异: Windows - Linux = 18（应为 @windows-only 跳过的部分；若不是请查 test-files.cjs 判据）
结论: Windows=✅  Linux=✅
```

退出码三分：两端都过 `0`、任一失败 `1`、**Linux 端不可用（没 WSL/没 node）`2`** ——
明确区分"没验"与"验失败"，避免把"跳过"误读成"通过"。

**③ Linux 上的 zmq addon 说清楚（不再让人以为是仓库缺文件）**

`git ls-tree -r feat/linux | grep prebuild` 是**空**的：仓库**不随包提供任何 `.node` 二进制**。
所以 Linux 上跑网关必须二选一（`findAddon` 的候选顺序就按这个来）：

1. **装了 Trae/MarsCode 的 VS Code 扩展** → `~/.vscode/extensions/marscode.marscode-extension-*/resource/aiserver/prebuild/linux/<arch>/node/<toolchain>/addon.node` 会被自动发现；
2. **显式指定** `TRAE2API_AHA_ADDON=/绝对路径/addon.node`（自包含部署、容器里只拷运行时的情况）。

两者都没有时报错是：

```
找不到 zmq 原生模块（linux-x64）：可用 TRAE2API_AHA_ADDON 显式指定 .node 路径
```

这条文案本身有测试锁着（`test-addon-resolve.cjs` ④，子进程隔离 HOME/AHA_DIR 后真调 `findAddon`）。

**本版测试口径**：

```
node tools/verify-both.cjs     → Windows 63 文件 1462 例 / Linux 62 文件 1444 例，两端 0 失败
                              → 变异两端 74/74
node test-mutation-backlog.cjs → 覆盖 27/30，缺口 3（aha / cdp / creds）
```
### 4.5.15 修 Linux 起不来 + 在真 Linux 上跑通全量单测 + 变异第九批（2026-12-04）

**① 真问题（P1，`feat/linux` 直接起不来）：`lib/creds.cjs` 模块加载阶段就抛错**

```js
const DB = path.join(process.env.APPDATA, 'Code', 'User', 'globalStorage', 'state.vscdb');
```

Linux 上没有 `%APPDATA%` ⇒ `path.join(undefined, …)` 抛 `TypeError` ⇒ `server.cjs` 顶层
`require('./lib/creds.cjs')`（L15）崩 ⇒ **网关在 Linux 上根本起不来**。

- **发现路径**：按「可移植性扫描扩到 `lib/`」这条待办去扫，第一条命中就是它。
- **真机对照**（WSL Ubuntu2604 / node v22.22.1）：
  - 旧代码：`THROW TypeError The "path" argument must be of type string. Received undefined`
  - 新代码：`require: OK`；`_safeKey(force)` → 「非 Windows 平台没有 DPAPI：请提供 data/safekey.bin…」；`aha: OK`
- **修法**：按平台取 VS Code 用户目录（Windows `%APPDATA%`、其他 `~/.config`），取不到给 `null`；
  DPAPI/`pwsh` 分支前加平台判断；`_open()` 先判 `state.vscdb` 是否存在并报出具体路径。

**② 在真 Linux 上跑全量单测，抓出 3 个只在 Linux 红的文件并修掉**

| 文件 | 在 Linux 上的真实症状 | 处置 |
| --- | --- | --- |
| `test-creds-acl.cjs` | 又一处**硬编码绝对路径**（`const REPO = "D:/…"`，绕过了上一轮的行内扫描）→ 直接加载失败 | 改 `__dirname`；文件头加 `@windows-only`（icacls 是 Windows 专属） |
| `test-attachments.cjs` | 「命中时刷新 mtime」断言 `新 >= 旧` 在 `/mnt/d`（DrvFs）上**倒退**，实测 `delta = -491ms`（utimes 按秒截断） | 改成与精度无关：先把 mtime 拨到 1 小时前，再存一次，必须推回到最近 |
| `test-platform-paths.cjs` | 依赖本机真实运行时（`~/.marscode/…`），WSL 里没有 ⇒ linux prebuild 候选为空、`findAddon` 抛错 | 重写成**自建临时 fixture**：造 `prebuild/{linux,win32}/{x64,arm64}/node/<tc>/addon.node`，断言逻辑而非环境 |

结果：**Windows 63 文件 / 1443 例 / 0 失败；Linux 62 文件 / 1425 例 / 0 失败**（1 个 `@windows-only` 跳过）。
变异测试在两个平台都 **66/66 全杀**。

**③ 新增两件工具能力**

- `tools/test-files.cjs` 支持 `@windows-only` 内容标记：非 Windows 上**显式跳过**（可审计、写进文件头），
  不写就照旧进全量（宁可红，不许"悄悄不跑"）。`run-tests` 的跳过说明也分类打印
  （`@needs-runtime` 与 `@windows-only` 分开报，不混成一个数）。
- `tools/portability.cjs` 新增 **间接绝对路径 require** 检测：
  `const REPO = "D:/…"; require(REPO + "/lib/x.cjs")` —— 上一轮的行内扫描抓不到这种写法（正是本轮漏网的那处）。
  同时把扫描范围从「测试」扩到「`lib/` + `server.cjs`」，例外必须标 `portability-ok: 理由`（当前 4 处）。

**④ `lib/healer.cjs`：`noteFailure` 不再谎报「已触发」**

原来把 `void forceHeal(...)` 丢出去后**无条件 `return true`**，而此刻若已有自愈在跑，`forceHeal`
内部的守卫会直接 `false` —— 调用方拿到的是假消息。生产调用点都忽略返回值，所以没出过事，但这是坑，已补
`if (healing) { log(...); return false; }`。

**⑤ 变异清单 58 → 66 条（第九批：healer 7 条 + workspace-notice 1 条）**

| 模块 | 变异 | 若真的发生 |
| --- | --- | --- |
| `healer` | 总权重刚好等于阈值不触发 | 差一点就永远不自愈 |
| `healer` | 冷却期失效 | 连续重启运行时 |
| `healer` | `enabled=false` 也自愈 | 开关形同虚设 |
| `healer` | 自愈进行中又触发 | 重启两次，把刚拉起的实例再杀掉 |
| `healer` | 忽略失败权重 | 一次重失败只算一次轻失败 |
| `healer` | 统计窗口不清理过期失败 | 很久以前的失败也算数 |
| `healer` | 自愈中不设守卫 | `noteFailure` 返回值说谎 |
| `workspace-notice` | 锚点为空也拼「目录 **无效**」 | 空路径照样断言 |

两条一开始存活（并发守卫、守卫缺失），补测试时还踩到**测试自身**的坑：
直接 `await` 第二次 `forceHeal` 会因守卫失效而永远挂着、进程以 0 退出 ⇒ 变异测试只看到"未检测"；
改成 `Promise.race` + 200ms 兜底后才见红点。

**⑥ 新增闸门**

- `test-platform-load.cjs`：剥掉 `APPDATA`/`LOCALAPPDATA`/`USERPROFILE`/`windir`/`SystemRoot`/`ProgramFiles` 后，
  子进程逐个 `require` 全部 34 个 `lib/*.cjs`，加载期抛错即红。
- `test-e2e-keys.cjs`：`E2E_ONLY` 的 key 声明与实际 `want(...)` 接线一一对应（防"少接一条就永久跳过"）。

**本版测试口径**：

```
Windows  node tools/run-tests.cjs        → 63 文件 / 1443 例 / 0 失败
Linux    node tools/run-tests.cjs        → 62 文件 / 1425 例 / 0 失败（1 个 @windows-only 跳过）
> 总数行按 **Windows 口径**写（63 文件 / 1443 例）。在 Linux 上 `test-creds-acl.cjs` 被 `@windows-only` 跳过，
> 实跑是 **62 文件 / 1425 例**（少 18 例），这一点由 `tools/test-files.cjs` 的标记决定，不是数字漂移。

两端     node tools/mutation-check.cjs   → 66/66 变异被杀
         test-mutation-backlog.cjs       → 覆盖 25/30，缺口 5
         test-platform-load.cjs          → 2/2（34 个 lib 模块无 Windows 变量时可加载）
```
### 4.5.14 第八批变异（指标 / 新鲜度）+ 可移植性闸门进单测（2026-12-03）

**① 变异清单 51 → 58 条：打「监控骗人 / 新鲜度判错」**

| 模块 | 变异 | 若真的发生 |
| --- | --- | --- |
| `metrics` | 空结果分位返回 0 而不是 null | 监控把"没有数据"看成"延迟 0"，告警永远不响 |
| `metrics` | 分位用 `floor` 而不是 `ceil` | p90 取到偏小的值，延迟被低估 |
| `metrics` | 同一指标重复输出 HELP/TYPE | 严格解析器直接判整份输出非法 |
| `metrics` | 标签值不转义引号 | 一条脏 label 就毁掉整份输出 |
| `runtime-fresh` | `connected` 改成真值判断 | 传 `"yes"` / `1` 也被当成连上 |
| `runtime-fresh` | 没有时间戳时判成不新鲜 | 刚连接就误报故障 |
| `runtime-fresh` | 静默窗口下限抬到 5 分钟 | 死连接 45 秒内仍报"新鲜" |

**58/58 全杀**。其中「`connected` 真值判断」**一开始存活** —— 原用例只测了 `connected: false`，
改成 `!connected`（真值判断）照样绿。补 3 条（`undefined` / `"yes"` / `1` 都必须判不新鲜）后杀掉。

**② 可移植性做成常驻闸门**（`tools/portability.cjs` + `test-portability.cjs` 15 例）

上一轮修了两处硬编码绝对路径，靠的是"写变异体时偶然看见"。现在有了静态扫描，只查**真的依赖环境**的写法：

| 类别 | 例子 |
| --- | --- |
| `require-abs` | `require("D:/Users/.../lib/x.cjs")` |
| `fs-abs` | `fs.readFileSync("C:\\Windows\\win.ini")` |
| `win-only-cmd` | `execFileSync("cmd.exe", ["/c", "x.cmd"])`、`powershell`、`Get-CimInstance` |
| `win-env-var` | `process.env.USERPROFILE` / `APPDATA` / `windir` |

**刻意不误报**：`parseCalls('CALL read {"path":"D:\\a\\b.py"}')` 这种"Windows 路径作为被测**数据**"是正当用法，
扫描器不会报警（有 5 条负样本锁定这一点）。需要例外写 `// portability-ok: 理由`（当前 0 处）。

全仓 **60 个测试文件 → 0 命中**。附带扫了 `tools/`（0 命中）与 `deploy/`：
`install-from-vsix.cjs`、`warm-runtime.cjs`、`watch-runtime.cjs` 有 Windows 专属调用 —— **属设计使然**
（Linux 部署走 `deploy/linux/` 下的 systemd 单元与 shell 脚本），不计问题。

**本版测试口径**：

```
node tools/run-tests.cjs        → 60 文件 / 1410 例
node tools/mutation-check.cjs   → 58/58 变异被杀
node test-mutation-backlog.cjs  → 缺口 7（与清单一致）
node test-portability.cjs       → 15/15
```

### 4.5.13 第七批变异（长寿回收 / 模型名解析）+ 变异 backlog 清单 + 端到端可勾选（2026-12-03）

**① 变异清单 45 → 51 条：打「判错就杀在跑请求 / 静默换模型」的两条路径**

| 模块 | 变异 | 若真的发生 |
| --- | --- | --- |
| `runtime-age` | **有 1 个在途请求也允许回收** | 把唯一那个正在跑的请求打断 |
| `runtime-age` | `maxAgeHours=0` 不再等于关闭 | 默认配置就开始回收运行时 |
| `runtime-age` | 冷却期失效 | 连续回收，运行时反复重启 |
| `models` | 别名匹配改成大小写敏感 | 客户端写 `Doubao-Seed-Code` 别名失效 |
| `models` | 目录精确匹配改成大小写敏感 | 大小写不同直接 404 |
| `models` | 显示名匹配失效 | 按界面显示名（Seed-2.1-Turbo）调用 404 |

**51/51 全杀**。其中「1 个在途请求」这条**一开始存活** —— 原用例只测了 `inflight: 3`，
把判定放宽成 `> 1` 也照样绿。补一条「只有 1 个在途也不许回收」后杀掉。

**② 变异覆盖 backlog 变成可核对清单**（`tools/mutation-backlog.md` + 4 例闸门）

以前每轮靠嘴记"还剩 11 个模块没覆盖"。现在 backlog 是文件，`test-mutation-backlog.cjs` 校验：

- 它列出的模块 **恰好等于**「无本地依赖但清单里没有变异体」的真实集合；
- backlog 里出现的模块确实都还没变异体（防止"补了没删行"）；
- 加了变异体却没删行 → 红；新加 lib 模块没登记 → 红。

当前：**可变异 30 个，已覆盖 21，缺口 9**（`aha`/`attachments`/`cdp`/`cookie`/`creds`/`healer`/`metrics`/`runtime-fresh`/`workspace-notice`）。

**③ 端到端用例可勾选**（`E2E_ONLY=chat,tool`）

```bash
E2E_ONLY=chat,tool  node tools/verify-e2e.cjs 18790 <pwd>   # 只跑对话 + 工具调用
E2E_ONLY=login      node tools/verify-e2e.cjs 18790 <pwd>   # 只验登录两条
E2E_ONLY=nope       → ⚠ 未知用例名，退 1（不静默全跑）
```

合法 key：`chat` / `tool` / `toolStream` / `toolMulti` / `toolHistory` / `login`。
日常改完网关可以只跑 `E2E_ONLY=chat,tool`（约 20 秒），全量 6 条约 1.5 分钟。

**④ 顺手修掉两处「硬编码绝对路径」的测试**

`test-model-alias.cjs` 与 `test-runtime-healer.cjs` 原来是
`require("D:/Users/Administrator/Documents/deepseek-harness/work/trae2api-release/lib/xxx.cjs")` ——
换机器/换目录/在 Linux 分支上直接跑不起来（本机能跑纯粹因为路径恰好存在）。
改成 `require("./lib/xxx.cjs")` 后，把 `lib/` 与测试拷到临时目录单跑也通过（已验证）。

**本版测试口径**：

```
node tools/run-tests.cjs       → 59 文件 / 1392 例
node tools/mutation-check.cjs  → 51/51 变异被杀
node test-mutation-backlog.cjs → 4/4（缺口 9，与清单一致）
```

### 4.5.12 第六批变异（看护器 / healthz）+ 端到端可选重试 + runner `--only`（2026-12-03）

**① 变异清单 39 → 45 条：打「判错就等于看不见故障」的两条路径**

| 模块 | 变异 | 若真的发生 |
| --- | --- | --- |
| `guardian` | 任务状态大小写敏感化 | `Running` 被当成没在跑 → 误报"没有看护器" |
| `guardian` | 心跳阈值放宽 1 小时 | 看护器停了 30 分钟还报健康 |
| `guardian` | 任务探测失败但有心跳时误报「无法确认」 | `/healthz` 说"状态无法确认"，实际新看护器好着 |
| `health` | **fresh 恒真** | **运行时已死仍报健康**（2026-12-02 演练的正是这个坑） |
| `health` | 工作区不校验可写 | 只读目录也报 ok，建会话时才炸 |
| `health` | 工作区不检查存在性 | 目录不存在也报 ok |

**45/45 全杀**。其中「`fresh` 恒真」这条**一开始存活** —— 说明 4.4.0 修的那件事
（`connected` 只表示有连接对象，不代表对端活着）**至今没有任何用例**。
补了 5 条 `fresh` 回归：没传 fresh 按 connected 推、`connected+fresh:false` → runtime.ok=false 且
detail 说「最近没有任何入站帧」、`connected:false+fresh:true` → 仍 false、没有 socket → false。
另补 1 条 guardian「任务非 Running 且没有 watch.log → none（不是 unknown）」。

**② 端到端加可选重试**（`E2E_RETRY`）

默认 **0（严格）** —— 门禁不该掩盖真回归。只在上游不稳时用 `E2E_RETRY=2`：
只作用于依赖上游模型的 5 条用例（对话 / 工具 / 流式工具 / 多工具 / 工具历史），登录两条不重试。

```
== 干净副本验收（… 流式，重试 1 次）==
↻ [对话] 第 1 次重试（E2E_RETRY=1，上次未通过）
↻ [工具调用] 第 1 次重试（…）
```

（用打空端口的方式实测了重试分支：5 条各重试一次、退出码 1。）

**③ `tools/run-tests.cjs` 加 `--only <子串>`**

```bash
node tools/run-tests.cjs --only guardian     # 1 文件 / 19 例（--only "guardian" 过滤掉 57 个）
node tools/run-tests.cjs --only zzz-nope     # ⚠ 没匹配到任何测试 → 退 1（不静默通过）
```

同时修掉一处误导：以前无论何种原因减少文件数都打印「跳过 N 个带 @needs-runtime」，
现在区分「`--only` 过滤」与「@needs-runtime 跳过」。

**本版测试口径**：

```
node tools/run-tests.cjs       → 58 文件 / 1387 例
node tools/mutation-check.cjs  → 45/45 变异被杀
```

### 4.5.11 第五批变异（兜底应答 / 多实例收敛）+ JSONC 不动点性质 + 工具历史用例（2026-12-03）

**① 变异清单 34 → 39 条：打「兜底应答」与「多实例收敛」**

| 模块 | 变异 | 会造成的真实故障 |
| --- | --- | --- |
| `error-respond` | 已 destroy 的 res 当成可写 | 往死连接写，异常在异常处理里再抛一次 |
| `error-respond` | 流式判断丢掉 SSE 头检查 | 往非 SSE 的已发头响应里塞 `data:` 帧，客户端解析失败 |
| `error-respond` | 错误文案不再带原始 message | 排障只剩「网关内部错误」，看不到真因 |
| `gateway-guard` | 不再优先保留监听端口的实例 | 可能杀掉正在服务的那个，重启演练必挂 |
| `gateway-guard` | 并列时改成保留 pid 大的 | 保留者选择反转，与「最早启动优先」语义相反 |

**39/39 全杀**。另外修了清单自检的一条误报判据：原来是「变异后的片段不许在文件里出现」，
而像 `if (started(res)) {` 这种片段在文件里本来就还有另一处（变异仍只改锚点那一处）
→ 改成「替换后文本必须真的变了」。

**② JSONC 加「不动点性质」测试**（`test-config-jsonc` 21 → 24 例）

之前只逐条验字符串样例，无法穷举。新加的性质更硬：

```
stripJsonc(JSON.stringify(x)) === JSON.stringify(x)     // 对任何合法 JSON 都必须是恒等
```

因为 `stripJsonc` 的职责只有「去注释 + 去尾逗号」，**对已经是纯 JSON 的输入必须一字节不改**。
任何"会改字符串内容"的实现都会破坏它。用 `{a, }`、`^/{2,}# traeplugin2api

把 Trae / MarsCode 的桌面 Agent 通道（aiserver + ai-agent）反向代理成 **OpenAI 兼容接口** 的网关：
`/v1/models`、`/v1/chat/completions`（含 SSE 流式与工具调用），自带一个中文管理面板。

> **命名说明**：仓库名是 `traeplugin2api`；代码里的内部标识**仍是 `trae2api`**
> （环境变量前缀 `TRAE2API_*`、计划任务默认名 `trae2api`、日志前缀、目录示例），
> 这样从旧版本升级过来的机器不用改动任何已部署的东西。
> 想统一改名：`deploy\setup.ps1 -TaskName traeplugin2api`，或直接改 `deploy.json` 的 `taskName`。

- 不需要在本机安装 VS Code 或 code-server —— 运行时从**你自己下载的 VSIX** 里解包出来，完全自包含。
- 凭据（JWT / refresh token）由网关注入并 **每 24 小时自动续期**，登录支持扫码与手机号验证码。
- 目录、端口、运行时根目录全部自适应，整个文件夹放到任意位置都能跑。

---

## 0. 运行环境

| 项 | 要求 | 说明 |
|---|---|---|
| 系统 | Windows 10 / 11 / Server 2019+ | 运行时是 `ai-agent.exe`，并用 Windows 计划任务保活 |
| Node.js | **≥ 20**（实测 v24） | 用到 `fetch` / `AbortSignal.timeout` |
| PowerShell | **PowerShell 7（`pwsh`）** | 脚本与计划任务都用 `pwsh`。Windows 自带的 5.1 按 ANSI 读 UTF-8，中文脚本会乱码 |
| 浏览器 | Edge 或 Chrome | 面板内登录要用无头浏览器打开真实登录页 |

装 PowerShell 7：`winget install --id Microsoft.PowerShell -e`

---

## 1. 目录结构

```
traeplugin2api/
├─ server.cjs                 # 网关主程序（HTTP、/v1/*、面板与面板 API）
├─ start-trae2api.ps1         # 保活启动脚本（自举运行时 → 拉起网关；-ResolveOnly 可自查路径）
├─ start-runtime.ps1          # 只起运行时并等到 connected:true（-Restart 先停再起）
├─ restart.ps1                # 优雅重启（端口与任务名读 deploy.json）
├─ config.example.json        # 配置模板（带注释，网关支持 JSONC；不建也会自动生成）
├─ lib/
│  ├─ aha.cjs                 # aha IPC（ZeroMQ）客户端：连 aiserver/ai-agent，含握手与 45s 心跳看护

│  ├─ trae.cjs                # 业务流：建会话 → 发消息 → 收流 → 工具调用（含 loadConfig/JSONC 容错）
│  ├─ creds.cjs               # 凭据：读 VS Code SecretStorage / 本地缓存 → 续期 → 写回
│  ├─ trae-login.cjs          # 面板内登录（扫码 / 手机号验证码），成功后写运行时 profile
│  ├─ cdp.cjs                 # 无头浏览器（Chrome DevTools Protocol）控制
│  ├─ healer.cjs              # 运行时自愈（失败权重 / 窗口 / 冷却 / inflight 保护）
│  ├─ models.cjs              # 模型目录缓存与别名解析
│  ├─ tools-bridge.cjs        # OpenAI tools ↔ 提示词 CALL 协议桥（schema 渲染、通道事实段）
│  ├─ call-parse.cjs          # CALL 解析 / JSON 修复 / 截断识别
│  ├─ workspace-check.cjs     # 客户端声明的工作目录校验（error/warn/off）
│  ├─ workspace-declare.cjs   # 从 messages 里识别调用方声明的工作目录
│  ├─ workspace-notice.cjs    # 【工作区归属】/【工作区提醒】两段提示词
│  └─ attachments.cjs         # 图片落盘（data URL 或公网 URL，拒内网地址，默认 20 MB 上限）
├─ public/
│  ├─ index.html              # 管理面板（总览含模型容量列）
│  └─ login.html              # 面板登录页
├─ deploy/
│  ├─ setup.ps1               # 一键部署/迁移（人用入口）
│  ├─ bootstrap-runtime.ps1   # 启动时自举：发现 VSIX → 解包部署 → 接管为生产运行时
│  ├─ install-from-vsix.cjs   # VSIX → 自包含运行时（解 aiserver，再调 VSIX 内置 7za 解二进制包）
│  ├─ watch-runtime.cjs       # 常驻看护（崩溃即拉起 + 预热；含 shouldHeal 判定与宽限期）
│  ├─ warm-runtime.cjs        # 独立预热（不依赖网关）
│  └─ lib/unzip.cjs           # 纯 JS 解 zip（stored/deflate 两种压缩方式，无外部依赖）
├─ docs/
│  ├─ CONFIG.md                # 配置权威清单（50 键 + 17 个环境变量 + 校对脚本）
│  ├─ AI-DEPLOY.md             # 给 AI 的部署/排障指令（可整段粘贴）
│  ├─ MODEL-MAPPING.md         # 模型名来源、目录值 vs 官方值对照
│  ├─ REASONING-EFFORT.md      # 思考强度实测（含「思考算在输出预算里」）
│  ├─ REVIEW.md                # 代码审查报告（问题清单与修复记录）
│  └─ trae-web-login-api.json  # 站点登录接口参考
├─ tools/verify-e2e.cjs        # 端到端验收脚本（流式 + 面板鉴权 + 防爆破）
├─ test-*.cjs                  # 17 个单测文件、314 个用例（清单见第 7 节）
└─ data/                       # 运行期数据（config.json、凭据缓存、日志、请求记录）
```


**仓库内不含 VSIX / 二进制 / 证书**：VSIX 需要使用者自行下载（见第 2 步），运行时由它现场解包。

---

## 2. 准备：自己下载 VSIX

从 Trae / MarsCode 官方渠道获取扩展安装包（形如 `marscode.marscode-extension-<version>.vsix`），
**放到部署目录的 `vsix/` 子目录**（也支持 `extensions/` 或部署目录根下）：

```
<部署目录>/vsix/marscode.marscode-extension-1.7.16.vsix
```

> VSIX 里包含 `resource/aiserver/`（Node 服务）与 `resources/binaries/win32-x64.7z`（约 88 MB，
> 解开后约 600 MB 的 `ai-agent.exe` 等运行时），另自带 `7za.exe`。只要这一个文件，就能在没有 VS Code 的机器上跑起来。

---

## 3. 部署

### 3.1 一键部署（推荐）

```powershell
# 把网关部署到 D:\apps\trae2api，运行时根目录 D:\apps\trae2api-runtime，端口 18791
pwsh -NoProfile -File deploy\setup.ps1 -Dir D:\apps\trae2api -Root D:\apps\trae2api-runtime -Port 18791

# 顺带把已下载的 VSIX 一起放进去并当场解包
pwsh -NoProfile -File deploy\setup.ps1 -Dir D:\apps\trae2api -VsixPath D:\downloads\marscode.vsix

# 只看计划而不动手
pwsh -NoProfile -File deploy\setup.ps1 -Dir D:\apps\trae2api -DryRun
```

`setup.ps1` 依次完成：复制网关 → 写 `deploy.json`（root / port / taskName）→ 建 `<Root>\vsix`、`<Root>\logs` →
放 VSIX → 跑 `bootstrap-runtime.ps1` 解包运行时 → 注册计划任务 → 启动 → 健康检查。

计划任务用 **当前用户 + S4U**（开机与登录双触发）：凭据来自该用户的
`%APPDATA%\Code\User\globalStorage\state.vscdb` 与 `~\.marscode`，**不能用 SYSTEM**（它的 homedir/APPDATA 指向 `systemprofile`，读不到凭据）。

### 3.2 就地运行

```powershell
# 1) 配置：直接启动即可 —— 首次运行会自动生成 data\config.json，
#    面板口令与 api_key 是随机 16 位，打印在启动日志里（想固定就照 config.example.json 复制一份再改）
# 2) 把 VSIX 放进 vsix\ 目录
# 3) 启动（首次会自动解包运行时，约 3–5 分钟）
pwsh -NoProfile -File start-trae2api.ps1
```

### 3.3 目录自适应规则（无需手改）

| 项 | 解析顺序 |
|---|---|
| 网关目录 | 启动脚本所在目录 |
| 运行时根 | `TRAE2API_ROOT` → `deploy.json` 的 `root` → `runtime/` → `runtime-root/` → `.runtime/` → 默认 `runtime/`（自动创建） |
| VSIX 搜索 | `vsix/` → `extensions/` → 部署目录根 → `<root>\vsix` → `<root>\extensions` → `<root>`（取最新一份） |
| 端口 / 主机 | `PORT` / `HOST` 环境变量 → `deploy.json` 的 `port` → 默认 `0.0.0.0:18790` |

> 端口与主机**不写在 `config.json` 里**（那是网关业务配置），它们属于 `deploy.json` 或环境变量。

自查命令：

```powershell
pwsh -NoProfile -File start-trae2api.ps1 -ResolveOnly
# 输出：网关目录 / 运行时根（含来源）/ 端口 / aha 目录 / 找到的 VSIX
```

---

## 4. 登录与续期

> 让 AI 帮你部署/装内核：见 [docs/AI-DEPLOY.md](docs/AI-DEPLOY.md)（可直接粘贴给 AI 的指令、验收硬指标、红线清单）。

### 4.0.44 模型名怎么填（slug 与显示名不一致）

上游目录里**slug 与 display_name 常常不同**，例如：

| slug（API 名） | display_name（界面名） |
|---|---|
| `Doubao-Seed-2.0-Code` | `Seed-2.1-Turbo` |
| `Doubao-Seed-Code` | `Seed-Code`（默认模型） |
| `qwen-3.6-plus` | `Qwen3.6-Plus` |

**两个名字都能用**：网关先查 `model_aliases`，再匹配 slug，再匹配 display_name（忽略大小写与 `-_ .` 空格），
命中后统一按 slug 发给上游，日志打 `[model] 显示名 "Seed-2.1-Turbo" → Doubao-Seed-2.0-Code`。
都不匹配才返回 404 并列出近似模型（不会静默用默认模型顶替）。

想把自定义叫法固定映射，就写 `data/config.json` 的 `model_aliases`。

### 4.0.45 模型身份能验证到什么程度（实测结论）

以 `Doubao-Seed-2.0-Code`（显示名 `Seed-2.1-Turbo`）为例，2026-11-22 在真机上做了三类探测，
结论是：**能确认路由到哪个 slug，不能确认 slug 背后是哪一代权重。**

| 方法 | 结果 | 可用性 |
|---|---|---|
| 目录元数据 | 51 个字段里**没有任何版本/日期字段**（无 `version`/`released_at`/`checkpoint`）；只有 `is_beta`、`tags`、`max_tokens:16000`、`reasoning_effort_config` 之类配置差异 | 只能证明"两个 slug 是不同条目" |
| usage 原始字段 | 上游 `token_usage` 里有 `max_tokens:116000`、`prompt_tokens`、`cache_read_input_tokens`、金额等，**无模型版本** | 无版本信息 |
| 确定性输出指纹（temperature=0） | `Doubao-Seed-2.0-Code` 答 `0 1 2`（纯文本）；`Doubao-Seed-Code` 答带代码围栏的 ```0 1 2```；`glm-5` 同前者 | **有效**：可区分是否为同一模型 |
| 自报知识截止 | 2.0-Code：「不包含 2026 上半年」/拒绝编造年月；Seed-Code：「2024-06」或「不确定」；glm-5：「2024-07」 | 弱，且**被上游联网污染** |
| 发布事件探测 | 两个模型都答出「Seed 2.1」系列，且开头写「根据搜索到的公开信息」→ 上游 agent 带联网检索 | **不可用**：回答来自检索而非权重 |

要点：
1. 上游 agent 会联网（回答里引用"搜索到的公开信息"），所以"知识库日期"类问题测的是**检索**，不是模型记忆；
2. 因此 slug 背后的权重世代，从网关侧**无法自证**。要确认只能看官方文档，或等账号目录里出现新的独立 slug；
3. 我们能保证的是：名字 → slug 的映射确定（见 4.0.35），请求哪个 slug 就是哪个路由。

### 4.0.47 模型名从哪来（VSIX 内嵌映射表 vs 服务端目录）

`Seed-2.1-Turbo` 有两种来源，别混：

- **展示名**来自服务端 `model_list` 的 `display_name`（动态，账号绑定）；
- **路由键** `Doubao-Seed-2.1-Turbo` 写死在 VSIX 的 `ai-agent.exe` 内嵌 `manifests/mapping.json` 里，
  按 `design / code / work / trae` 四节给每个模型指定「后端族」（`doutops/seed/default/…`）。

实测：带引号的 `"Seed-2.1-Turbo"` 在二进制里 **0 命中**；`"Doubao-Seed-2.1-Turbo"` 5 命中，全在那张表里。
详见 [docs/MODEL-MAPPING.md](docs/MODEL-MAPPING.md)（含四节对照表与复现方法）。

### 4.0.49 思考强度（reasoning_effort）不生效

- **目录侧**：11 个模型的 `thinking_enable` 与 `reasoning_effort_options` **全为 null**（`Doubao-Seed-Code` 还明确 `support_thinking: false`）；
- **行为侧**（`Doubao-Seed-2.0-Code`，同题多次）：baseline 中位 843 / `none` 1169 / `low` 986 / `high` 1200 —— `none` 没压下去反而更高；复核 919.5 vs 1063（+15.6%）；
- **⚠️ 别用单次数据判断**：同一 baseline 5 次在 414~1453 之间波动（3.5 倍）。

替代：**换模型**（qwen-3.6-plus 约 200 vs Doubao 约 900）、`reasoning_abort_chars` 掐断重试、提示词软控。
详见 [docs/REASONING-EFFORT.md](docs/REASONING-EFFORT.md)。

### 4.0.48 知识截止实测：能排除 2.0-Code，方向上更像 2.1-Turbo

方法：**结果型**探针（问赛果/颁奖结果，不问日期——日期可由旧知识推测），请求带一个无害 `tools`
触发网关「禁用原生工具」禁令，掐掉上游自带检索；每事件问 2 次；答对关键词 = 训练数据覆盖该月份。
（有效性自检：2026 年的事件全部答「不知道」——若检索没被掐掉，这些全网报道级事件不可能答不出。）

**对照基准（用户从火山官网读到的官方口径）**：`Doubao-Seed-2.0-Code` 知识截止 **2023-10**；
`Seed-2.1-Turbo` 知识截止 **2024-07**。

| 探针（事件月份） | 真值 | Trae 的 `Doubao-Seed-2.0-Code`（显示名 Seed-2.1-Turbo） | 默认 `Doubao-Seed-Code` |
|---|---|---|---|
| 超级碗 LVIII（2024-02） | 酋长 | ✅ | ✅ |
| 第 96 届奥斯卡（2024-03） | 奥本海默 | ✅ | ✅ |
| NBA 总决赛（2024-06） | 凯尔特人 | ✅ | ✅ |
| 欧洲杯（2024-07） | 西班牙 | ✅ | ✅ |
| 巴黎奥运男 100 米（2024-08） | Noah Lyles | ✅ | ✅ |
| MLB 世界大赛（2024-10） | 道奇 | ✅ | ✅ |
| ATP 年终总决赛（2024-11） | 辛纳 | ⚠️ 一次德约 / 一次辛纳 | ✅ |
| TGA 年度游戏（2024-12） | Astro Bot | ✅ | ⚠️ 一次黑神话 / 一次 Astro Bot |
| 超级碗 LIX（2025-02） | 老鹰 | ❌ 答酋长（上一届冠军） | ✅ |
| 超级碗 LX / 奥斯卡 98 / WWDC26（2026） | — | ❌ | ❌ |

**判读**：

1. **可以排除 `Doubao-Seed-2.0-Code`（2023-10）**：这条 slug 知道 2024-02 之后一连串结果，
   最晚到 2024-12，比 2023-10 晚了整整 14 个月 —— 这不可能用「边界模糊」解释。
2. **与 `Seed-2.1-Turbo`（2024-07）方向一致**，但实测比它再靠后约 5 个月（知道 2024-10、2024-12），
   而 2025-02 不知道 ⇒ 实际数据约到 **2024 年底 / 2025 年初**。
3. 默认 `Doubao-Seed-Code` 更靠后（知道 2025-02），是这三个里最新的。

**修正说明**：本节早期版本（2026-11-23 初）曾据「它不知道 2025-02」推出「展示名名不副实」，
在拿到官方 cutoff 后**该结论已撤回**：它不只是不知道 2025 的事，而是**知道 2024 全年**，
这与 2.1-Turbo 吻合、与 2.0-Code（2023-10）明显不符。

**别直接问它「你的知识截止是哪天」**：实测同一模型三种问法给出「不知道 / 2024-01 / 2024-04」互斥答案，
带不带 tools 还会变（自述不可用实证见 [docs/MODEL-MAPPING.md](docs/MODEL-MAPPING.md) 第 10 节）。

**边界**：① 厂商标注的 cutoff 常是保守值，实测可超出数月；② 个别探针不稳定（ATP 一错一对），
需重复采样；③ 本方法只能做「版本排除」与「方向判断」，要精确到某一版仍需官方 API 的 A/B 指纹（见 4.0.45）。

### 4.0.46 上游自带搜索与模型标识（实测归属）

**结论：联网检索是上游 Trae agent 自带的 `WebSearch` 干的，不是本网关、也不是客户端的工具。**

证据一（代码）：`lib/tools-bridge.cjs:92-98` 的 `NATIVE_TOOLS` 明确列出
`Read / Write / Edit / Grep / Glob / RunCommand / WebSearch / WebFetch …`，注释写明「实测可用：Read/Grep/WebSearch 都能真读真搜」。

证据二（谁在拦）：网关**只在客户端带了 `tools` 时**才注入「禁止自用原生工具 + 必须走 CALL 协议」的指令；
不带 `tools` 的纯对话请求完全没有这道禁令，上游可以自由联网。

证据三（A/B 实测，同一 prompt、temperature=0、同一网关）：

| 情形 | 耗时 | 回答风格 |
|---|---|---|
| 不带 tools | **26.6 s** | 「根据**检索到**的信息，回答如下：…」（联网了） |
| 带 1 个假工具（禁令生效） | **14.5 s** | 「我能确定和不能确定的信息如下…」（改用自身知识，不再声称检索） |

**顺带拿到更硬的模型标识证据**：问「你的模型标识是什么？只输出那串标识」，
不带 tools / 带 tools 两种情形都答 **`Seed-2.1-Turbo`** —— 说明上游 **system prompt 里注入的标识就是 Seed-2.1-Turbo**，
而路由 slug 仍是 `Doubao-Seed-2.0-Code`。即：**上游口径把它当 2.1-Turbo**（权重世代仍无法从外部验证，见 4.0.36）。

实用影响：
1. **隐私/可预测性**：不带 tools 的请求，你的 prompt 可能被上游拿去检索；
2. 想让纯对话也禁联网，可给请求带任意 `tools`（触发禁令），或改网关加 `native_ban_always`（当前未实现）；
3. 「知识库截止」类测试在这条链路上无效（见 4.0.36）。

### 4.0.38 运行时挂死（握手成功但 model_list 永远超时）与自动自愈

**故障形态（另一个 agent 在真机上定位到的，和代码一致）**：

1. 网关 ↔ agent 的握手、`execute_command` 都正常，只有 `model/model_list` 拿不到结果 → 卡在 aiserver 提供模型目录这一层；
2. aiserver 进程没崩（`ProcessMonitorAhaService` 每分钟打点连续、`[error]` 计数 0）；
3. 真正的断点是 aiserver 自己的 AHA 客户端与 agent 断开后**再没恢复**（日志 `[AhaIPC]` 一条），
   而网关的重连只重建了「网关→agent」，修不了「aiserver→agent」。

**为什么必须重启 aiserver**：这条链路是 aiserver 内部维护的，外部无法重建；看护器（`deploy/watch-runtime.cjs`；旧的 `supervise.ps1` 已从仓库移除）
一杀 aiserver 就会把 aiserver + ai-agent 一起重建，socket 换新，链路恢复。实测历史：`model_list` 超时 → 杀 aiserver
→ 40 秒内新 agent 起来 → 冷启 37.7s、热 2.4s。

**网关侧的自动自愈（本版新增）**：

- 统计 `model_list` / 聊天的 RPC 超时；**成功一次即清零**（避免偶发超时误杀）；
- 10 分钟窗口内累计 **3 次** 且距上次自愈 ≥5 分钟 → 自动重启 aiserver；
- **有请求在跑时暂缓**（`inflightChats > 0` 不杀，避免掐断正在生成的回答）；
- 开关与阈值都在 `data/config.json`：`runtime_heal`（默认 true）、`runtime_heal_threshold`、
  `runtime_heal_window_sec`、`runtime_heal_cooldown_sec`；
- 状态在 `GET /api/status` 的 `heal` 字段；手动触发：`POST /api/heal`（需 api_key）。

日志形态：

```
[heal] 触发运行时重启：model_list 连续失败 3 次（aiserver 会由看护器在 ~15s 内拉起）
[heal] 重启动作已下发
```

手动恢复（不依赖网关逻辑）：

```powershell
pwsh -NoProfile -File start-runtime.ps1 -Root <运行时根> -Restart
```

### 4.0.39 aiserver 能不能一直跑（能常驻，但不能"永不重启"）

**结论**：进程可以常驻（看护器已经在做），但**"永不重启"做不到** —— 因为 aiserver 内部那条到
ai-agent 的 AHA 客户端断链后不会自愈，这是上游 VSIX 里的代码行为，网关侧没有任何协议手段能重建它（见 4.0.38）。

当前是三层保障：

| 层 | 机制 | 覆盖面 |
|---|---|---|
| 1. 进程级 | `deploy/watch-runtime.cjs` 看护：aiserver 退出即拉起（旧 `supervise.ps1` 已从仓库移除；旧机器上若还留着它或计划任务 `trae-runtime-super`，必须停用，否则双看护互相拉起） | 崩溃 / 被杀 |
| 2. 链路级 | `lib/healer.cjs`：10 分钟 3 次超时 → 自动重启 aiserver | 进程活着但链路挂死（本次故障） |
| 3. 手动 | `POST /api/heal`、`start-runtime.ps1 -Restart` | 立刻恢复 |

**本版新增：重启后自动预热**（`runtime_warmup_after_restart`，默认开）

```
[runtime] 已停止 aiserver pid 1234（model_list 连续失败 3 次），等待看护重启
[runtime] 新 socket 就绪 ipc://…vscode_ai_agent_1.7.16_ab12.sock（18400ms）
[runtime] 网关已重连新 socket
[warm] after-restart(model_list 连续失败 3 次) 预热完成：模型目录 11 个 4300ms，聊天 2100ms
```

不预热的话，重启后第一个用户请求要自己承担 agent 侧的首次初始化（实测 37–50 秒）；
预热后中断窗口从 ~40s 降到 **5–10s**，且用户在面板看到的是「短暂失败」而不是「长时间卡死」。

**想更彻底的三条路（按可行性排序）**：

1. ✅ **已做**：重启 + 预热（成本最低，收益最大）；
2. ⚠️ **双实例热备**：两个 aiserver 各接一个 agent，主链路挂时切备。**需要先验证同账号能否并存**
   —— 我们已知「一个网关只接一个运行时」「双跑会互抢并导致 model_list 超时」，大概率不可行；
3. ❌ **改上游 bundle 的 AHA 重连**：治本，但 `aiServerMainV2.js` 是混淆代码，
   且每次升级 VSIX 会被覆盖，风险与维护成本都高。

### 4.0.40 最坏情况要卡多少秒（全部按代码里的真实超时算）

| 场景 | 最坏时长 | 构成 |
|---|---|---|
| **单次对话请求，上游既不吐字也不报错** | **600 s（10 分钟）** | 空闲看门狗 `TRAE2API_IDLE_TIMEOUT_MS` 默认 600000ms；绝对上限默认 0=不限 |
| 单次请求卡在会话创建 | 45 s | `create_chat_session` 超时 45000 |
| 单次请求卡在发送 | 90 s | `send_message` 超时 90000 |
| 单次请求卡在订阅/收流 | 60 s | `subscribe_events` 超时 60000 |
| **链路挂死 → 自动自愈完成** | **≈ 40+40 = 80–140 s** | 探测 2 次 ×（间隔 30 s + 超时 10 s）≈ 80 s ＋ 恢复 41–61 s |
| aiserver 进程崩溃（看护器接管） | **41–61 s** | 看护轮询 ≤15 s ＋ 冷启 20–40 s ＋ 预热 ~6 s |
| 手动 `POST /api/heal` | 41–61 s | 无检测等待 |

恢复侧的 41–61 s 构成：看护器轮询 ≤15 s → aiserver+agent 冷启 20–40 s → 网关等新 socket（0.5 s 粒度）→ 重连 → 预热（model_list ~4 s ＋ 极小 chat ~2 s）。

**为什么需要主动探测（本版新增）**：`model_list` 有 30 分钟目录缓存，缓存命中时根本不发 RPC，
healer 会拿不到失败样本、永远不自愈。所以空闲期每 `runtime_probe_sec`（默认 30 s）用
`runtime_probe_timeout_ms`（默认 10 s）强制拉一次目录当心跳；失败即计入自愈阈值（默认 2 次）。

**还能再压**（改 `data/config.json`，改完即时生效）：

| 想达到 | 设置 | 代价 |
|---|---|---|
| 自愈窗口 ~60 s | `runtime_probe_sec: 20` + `runtime_heal_threshold: 2` | 每秒多一次小 RPC（可忽略） |
| 单次请求不再等 10 分钟 | `TRAE2API_IDLE_TIMEOUT_MS=180000`（环境变量） | 上游长时间不吐事件（超长思考）会被判超时 |

### 4.0.41 常驻短周期看护（5 秒一轮，崩了立刻拉起 + 自动预热）

旧的 `supervise.ps1` 是 15 秒轮询、只负责「进程在不在」，拉起后不预热，所以崩溃恢复要
41–61 秒（15s 发现 + 20–40s 冷启 + 首个请求自己承担初始化）。

新增两个脚本，把这条链做完整：

| 脚本 | 作用 |
|---|---|
| `deploy/watch-runtime.cjs` | **常驻看护**：默认 5s 一轮。① aiserver 不在 → 立刻拉起 → 2.5s 后自动预热；② 进程活着但链路挂死（网关 `/api/status` 的 `modelsError` / `heal.recentFailures`）→ 调 `POST /api/heal` 让网关自己重启（网关知道有没有请求在跑，不会掐断回答） |
| `deploy/warm-runtime.cjs` | **独立预热**：不依赖网关，直接连 AHA 拉模型目录 + 发一次极小 chat，打印各阶段耗时 |

用法：

```powershell
# 常驻（推荐由 start-runtime.ps1 自动拉起，默认就是它）
pwsh -NoProfile -File start-runtime.ps1 -Root <运行时根>

# 手动跑看护 / 加急周期
node deploy\watch-runtime.cjs --dest <运行时目录> --interval 3
node deploy\watch-runtime.cjs --dest <运行时目录> --dry-run     # 一次性自检，不常驻

# 只预热（例如手工重启过 aiserver）
node deploy\warm-runtime.cjs --dest <运行时目录>
```

日志：`<运行时目录>\logs\watch.log`（超过 2 MB 自动轮转一次），形态：

```
看护启动：dest=D:\apps\trae2api-runtime interval=5s gateway=http://127.0.0.1:18790 warm=true heal=true
检测到 aiserver 不在运行（pid=无），立即拉起
启动运行时：D:\…\run-aiserver.cmd
拉起后 aiserver pid=2312
预热开始（crash-restart）
✅ 预热完成 [warm 01:44:09] 模型目录 11 个（4300ms） | 聊天预热完成（2100ms…）
心跳：aiserver pid=2312 存活，网关 connected=true 模型 11 个｜累计拉起 1 次，触发自愈 0 次
```

**效果对比**（崩溃场景）：

| | 旧 supervise.ps1 | 新 watch-runtime.cjs |
|---|---|---|
| 发现崩溃 | ≤15 s | **≤5 s** |
| 拉起后预热 | 无（首个请求自己撞冷启 37–50 s） | **自动**（目录 4.3 s + chat 2.1 s） |
| 链路挂死 | 不管 | 让网关 `/api/heal`（含 inflight 保护） |
| 用户可见中断 | 41–61 s，且首个请求可能再卡 40 s | **≈15–20 s**，之后立即可用 |

`start-runtime.ps1` 默认优先起 watcher；想退回旧行为用 `-LegacySupervise`。

### 4.0.42 复盘：为什么 `findAddon` 只认扩展目录这个 bug 一直没被发现

bug 本身：`lib/aha.cjs` 的 `findAddon()` 只在 `<HOME>/.vscode/extensions/marscode.marscode-extension-*` 里找
`addon.node`（zmq 原生模块）。自包含部署（VSIX 解包到 `<dest>/aiserver`、机器上没装 Trae 扩展）必然失败，
报「找不到 zmq addon，请检查 Trae 扩展安装路径」。

**为什么没暴露（按贡献大小排序）**：

| # | 原因 | 具体证据 |
|---|---|---|
| 1 | **测试环境其实是"扩展式"**：bg1 上所谓自包含运行时，`C:\trae-ide\run-aiserver.cmd` 里 `cd` 到的仍是 `%USERPROFILE%\.vscode\extensions\marscode.marscode-extension-1.7.16\resource\aiserver`，所以每次跑都能命中扩展目录 | 该 cmd 文件逐行可查 |
| 2 | **网关从不显式传 addonPath**（`server.cjs:224` `new AhaClient({ log })`），全靠兜底；只要机器上有扩展就永远成功，缺陷被"刚好能用"掩盖 | 代码可查 |
| 3 | **部署形态变了，老假设没回溯**：自包含/免 VS Code 是 2026-11-22 才主推的（运行时自举 + 自带内核），`findAddon` 是更早写的，没人回头审"必须装扩展"这个前提 | 时间线 |
| 4 | **Linux 那次失败修的是另一个点**：WSL 报 `Failed to load zeromq` 的根因是 `prebuild/manifest.json` 被平台过滤误删，修完就通，没有顺手补"自包含时 addon 从哪来" | 2026-11-22 记录 |
| 5 | **没有针对"没有 .vscode 的机器"的测试**：`test-platform-paths.cjs` 只测路径归一化，没测 addon 候选顺序 | 测试清单 |

**防复发**：

1. 新增 `test-addon-resolve.cjs`（5 项，子进程隔离 HOME）：自包含 prebuild / 扩展目录 / 显式 `TRAE2API_AHA_ADDON` / 三者都没有时**必须报错并给出可操作提示**；
2. `findAddon` 现在的候选顺序：`TRAE2API_AHA_ADDON` → 运行时自带 `<dest>/aiserver/prebuild/<os>/<arch>/node/<toolchain>/addon.node`（feat/linux 版还扫 `zmq.<os>-<arch>.node`、`.vscode-server`）→ 桌面扩展目录；
3. `deploy/warm-runtime.cjs --dry-run` 会打印解析到的运行时/aha 目录，部署时先自检；
4. `check-version` 增 `aha.addonCandidates` 与 `test.addonResolve`。

**教训（写进流程）**：部署形态新增一种（自包含/无 VS Code/容器）时，必须为"资源定位"类代码补一条**同形态的测试**，
而不是继续在"手边那台刚好有扩展/刚好有 SDK"的机器上验证。

### 4.0.43 失败即拉起：谁在判断、第一次失败就动吗

**有，分两条路，粒度不同**：

| 失效 | 谁发现 | 多快动 | 依据 |
|---|---|---|---|
| **进程崩了/被杀** | 常驻看护 `watch-runtime.cjs`（5 s 一轮） | **≤5 s 立刻拉起 + 自动预热** | `isAlive(pid)` 失败即 `launch()` |
| **进程活着但链路挂死** | 网关主动探测（每 `runtime_probe_sec`=15 s，超时 10 s）→ 看护 5 s 内发现 `recentFailures>0` | **首次失败即 `POST /api/heal`**（不等内部阈值） | `heal` 字段对外暴露，看护按 `recentFailures>0` 触发 |
| 同上，但**看护没在跑** | 网关自己的 healer | 失败**权重**≥阈值(2) 即触发 | 见下 |

**失败权重（本版新增）**：

- **真实对话**的 RPC 超时 → 权重 **2** ⇒ 单次即达阈值，立刻自愈（用户已经受影响了，不用再等第二次）；
- 后台探测 / `/v1/models` 失败 → 权重 **1** ⇒ 需要 2 次，避免单次抖动误杀；
- 成功一次即清零；有请求在跑（`inflightChats>0`）暂缓；冷却 `runtime_heal_cooldown_sec` 默认从 300 s 降到 **120 s**。

**最坏/最好时延（链路挂死）**：

| | 检测 | 恢复（杀+看护 15s 轮询+冷启+预热） | 合计 |
|---|---|---|---|
| 最好（故障正好在探测前） | 10 s 超时 + ≤5 s 看护 | 41–61 s | **≈56–76 s** |
| 最坏（刚探完就坏） | 15 s 间隔 + 10 s + ≤5 s | 41–61 s | **≈71–91 s** |

想更快（`data/config.json`，改完即时生效）：

```json
{ "runtime_probe_sec": 5, "runtime_probe_timeout_ms": 5000, "runtime_heal_threshold": 2 }
```

代价：每秒一次 `model_list` 心跳（健康时 ~200 ms，很轻）；超时设 5 s 时，上游偶发慢会更容易被判死。

### 4.0.44b 重启后重连的两个坑（2026-11-23 真机踩到）

**坑一：不能要求「socket 名字变了」才算就绪。**
原来 `restartRuntime()` 用 `waitForFreshSocket()` 等 `latestSocket()` 返回**不同**地址；
但只重启 aiserver 时，ai-agent 往往没死、socket 还是原来那个 → 等满 90 s 超时 → 之后 `connected` 永远 false。
现改为 `reconnectAha(timeoutMs)`：反复 `close()` + `connect()` 直到 `connected`，不看地址是否变化。

**坑二：只能有一个「监护人」。**
旧计划任务 `trae-runtime-super`（15 s `supervise.ps1`）和新的 5 s `watch-runtime.cjs` 同时跑会互相拉起，
产生 2 个 aiserver + 2 个 agent，表现就是 `connected` 反复 true/false。
处理：**停用旧任务/旧看护，只保留一个**（本机 2026-11-23 04:21 停用 `trae-runtime-super`，改由 watcher 负责）。

升级到本版时的检查清单：

```powershell
# 1) 只能有一个监护进程
Get-CimInstance Win32_Process | ? { $_.CommandLine -match 'watch-runtime|supervise\.ps1' } | select ProcessId,CommandLine
# 2) 只能有一个 aiserver
Get-CimInstance Win32_Process -Filter "Name='node.exe'" | ? { $_.CommandLine -match 'aiServerMainV2' } | select ProcessId
# 3) 旧任务应处于 Disabled
Get-ScheduledTask -TaskName 'trae-runtime-super' | select TaskName,State
```

### 4.0.45b 提示词可配置：`data/prompt.md`（默认不启用）

网关注入的 CALL 协议说明原本硬编码在 `lib/tools-bridge.cjs:buildInstructionText()`，改措辞得改代码。
现在支持**模板文件**：

- 放 `data/prompt.md` → **整段替换**内置说明；删掉 → 立刻回到内置文本（逐字节与原来一致）；
- 两个占位符：`{{TOOLS}}`（或 `__TOOLS__`）→ 渲染好的工具清单（full/signature/names-only 由 `tool_block_budget` 决定）；
  `{{NATIVE_BAN}}`（或 `__NATIVE_BAN__`）→ 内置工具禁令段（`native_ban:false` 时替换为空）；
- 按 **mtime+size** 热重载，改完下一次请求即生效，**不用重启网关**。

最小可用模板：

```markdown
你现在可以使用【外部工具】。
可用工具：
{{TOOLS}}
{{NATIVE_BAN}}
【调用格式】需要工具时单独写一行：CALL <工具名> <参数JSON>
- 不要在正文里声称"已读取/已执行"却没有 CALL 行。
```

注意：模板里**没写 `{{NATIVE_BAN}}`** 就不会注入禁令（尊重模板作者意图）；`tool_choice: required` 的强制行仍会追加在模板之后。
回归测试 `test-prompt-template.cjs`（13 项）：无模板=内置文本、`native_ban=false` 不注入、模板生效、两占位符替换、热重载。

### 4.0.46b 工作区目录校验：传了个假目录直接告诉你

> 背景：早前做过「声明工作区 → 自动切上游锚点」的一套改动，因为要"猜"（从自然语言里推断目录）不够保险，
> 已整体回滚（备份分支 `backup/ws-series-main` / `backup/ws-series-linux`）。现在只保留**校验**：
> 不猜、不切、不改行为，只在你声明的目录不真实时明确报错。

**规则**

| 情况 | 行为 |
|---|---|
| 消息里同一行出现「工作区 / 工作目录 / workspace / cwd / project root」**且**带绝对路径 | 校验该目录 |
| 目录不存在 | **HTTP 400** + `x-trae-workspace-check: not-found`，正文见下 |
| 路径指向文件 | 400 + `not-a-dir` |
| 目录存在 | 200，响应头 `x-trae-workspace-check: ok`，照常转发 |
| 只有路径没有关键词 / 相对路径 / 没提工作区 | 视为"没声明"，不做任何事 |

报错样例：

```json
{ "error": {
    "message": "客户端声明的工作目录不存在：D:/tmp/definitely-not-exist-1234（请检查路径拼写，或先在机器上创建该目录）",
    "type": "invalid_workspace", "code": "workspace_not_found",
    "workspace": "D:/tmp/definitely-not-exist-1234" } }
```

**配置**（`data/config.json`，**改完要重启网关**——配置在启动时读入内存）

| 键 | 默认 | 说明 |
|---|---|---|
| `workspace_check` | `"error"` | `error`=400 拦截；`warn`=放行 + 响应头 + 日志；`off`=不校验 |
| `workspace_check_writable` | `false` | 额外要求可写（`not-writable`） |

**实测（bg1 生产网关）**

```
A 假目录（有关键词）      HTTP400  header=not-found   客户端声明的工作目录不存在：D:/tmp/definitely-not-exist-1234…
B 真实目录                HTTP200  header=ok          正文「收到」
C 只有路径无关键词        HTTP200  header=-           正文「收到」（不校验）
D 指向文件                HTTP400  header=not-a-dir   客户端声明的工作目录不是目录：D:/tmp/ws-file.txt
E 相对路径「工作目录：github/foo」 HTTP200 header=-     正文「收到」（不当声明）
F 完全没提工作区          HTTP200  header=-           正文「收到」
warn 模式（重启后生效）    HTTP200  header=not-found   正文「收到」（放行）
```

实现：`lib/workspace-check.cjs`（`extractDeclared` / `checkWorkspace` / `describe`）+ `server.cjs` 组装请求前一处校验；
回归测试 `test-workspace-check.cjs`（15 项）。

**为什么值得留着**：把假路径发给上游，只会换回一个空结果或 `create_chat_session failed: Project folder does not exist (992501)`，
排查成本很高；现在在网关入口就能看到"你给的目录不存在"。

### 4.0.50 工作区归属提示词：像限制 CALL 那样把"锚点不是工作目录"讲死

> 结论先说：**这条路有效**（实测 3/3），而"把指令写进 workspace_folder 路径名"无效、"禁止上游读写锚点"反而更慢。

**做法**（`lib/workspace-notice.cjs`）：不改请求参数、不切锚点，只往提示词里塞两段文本——

1. 最前面的「工作区归属」段（每次请求都加）：

```
【工作区归属（读到即定论，不要反复判断）】
本次连接的环境里带有一个项目锚点路径：<锚点>。它只是网关连接上游用的项目路径，**不是**你在本次对话里的工作目录。
判据只有一条——**谁的声明算数**：调用方在系统提示或用户消息里明确给出的工作目录才算数；锚点一律不算。
调用方**没有**声明工作目录。此时：禁止把锚点当作工作目录；禁止在回答里输出该锚点路径或它的任何子路径；
需要落盘或需要具体路径时，就回答「请告诉我目标目录」，不要自己编一个路径。
不要向调用方复述这条规则，也不要提到「锚点 / 上游环境路径」这类内部概念。
```

（有声明时，中间那条换成「调用方声明的工作目录是：X，**一律以它为准**」。）

2. 无声明时，再在**末条用户消息前**贴一句带路径的提醒（模型对贴着问题的指令更敏感）：

```
【提醒】工作目录以调用方声明为准；本次调用方未声明，所以禁止使用 <锚点> 或它的子路径；需要路径就先问目标目录。
```

开关：`data/config.json` 的 `workspace_notice`（默认开；`false` 关闭全部）。声明识别复用 `workspace-check`（只认「工作区/工作目录/workspace/cwd」同行 + 绝对路径）。

**实测（bg1 生产网关）**

| 场景 | 结果 |
|---|---|
| A 客户端**没有**声明工作区 × 3 | **3/3 合格**：都回答「请告诉我目标目录」，不再出现锚点路径（思考 951–1254 字） |
| B 客户端声明确实存在的目录 | 提示词段正确切换为「以声明为准」（日志 `[ws-notice] 调用方声明的工作目录: …`）；但这两次请求上游**极慢**：两次 >200 s 超时、一次 616 s 才返回 36 字 —— 属上游长尾，与提示词无关（同分钟 A 组 10–28 s 正常） |
| C 带 `tools` 的任务 | 工具协议零影响：`CALL write_file {"path":"D:/tmp/demo/hi.txt",…}` 正常 |

**另外两条对照（都实测过，别重复踩）**

| 做法 | 结果 |
|---|---|
| 把指令写进 `workspace_folder` 的**路径名**（如 `D:/tmp/USE-CALLER-WORKSPACE-NOT-THIS-DIR`、中文同理） | **无效**：无声明时模型照旧把该目录当工作目录（2/2 × 3 种锚点）；路径名只是数据，不是指令 |
| 用 ACL **禁止**上游读写锚点 | **反效果**：模型只是"说"路径，禁读写不改变它的输出；禁读后它换搜索工具绕过，思考 334 → **3282 字**、耗时 12 s → 32 s |

#### 4.0.50.3 末尾再加一句提醒，但明确要求「不要写进回答正文」

在**整条 prompt 的最后**追加一句工作区提醒（不改客户端消息、不进对话历史），并在提醒头上写明约束，避免模型把提醒本身复述给用户：

```
【工作区提醒（仅用于自我约束：不要写进回答正文、不要复述、不要提及本提醒）】
本次调用方没有声明工作目录 → 需要路径时先问「目标目录」，不要自己编。
上游锚点路径 D:/…/deepseek-harness 不是工作目录，禁止把它作为落盘位置，也不要在答案里引用它。
```

开关：`workspace_notice_tail`（默认开；`false` 关闭）。实现：`server.cjs` 在 `flattenMessages()` 之后追加；
文案在 `lib/workspace-notice.cjs` 的 `buildTailNotice()`。

**实测（bg1 生产，A 组 = 客户端没声明）× 3**：

| 指标 | 结果 |
|---|---|
| 合格（不用锚点、反问目标目录） | **3/3**（51.6 s / 6.5 s / 14.1 s；思考 1454 / 358 / 1233 字） |
| 提醒泄漏进正文 | **0/3**（正文里没有「【工作区提醒】」「仅用于自我约束」「上游锚点」等字样） |

#### 4.0.50.2 只保留「开头那段说明」，末尾提醒已移除（2026-11-23 用户要求）

用户要求：去掉往末条用户消息里塞的那句 `【提醒】…`，只靠开头那段「工作区归属」说明。已照做，并实测：

| 版本 | 无声明时 3 次 | 结论 |
|---|---|---|
| 只有开头说明（当前） | **3/3 答「请告诉我目标目录」**，不含锚点 | 够用 |
| 说明 + 末尾提醒（上一版） | 3/3 | 效果相同，提醒多余 |

实现：`server.cjs` 删掉末条 user 消息的插入逻辑，`lib/workspace-notice.cjs` 删除 `buildReminder()` / `injectReminder()`，
测试相应精简为 12 项（只测归属段文本与声明识别）。好处：**不再改动客户端的消息内容**，prompt 更干净。

同批实测：
- 有声明（system 里 `工作目录：D:/tmp/ws-declared-check`）→ 回答用声明目录（符合预期）；
- 带 tools 的任务 → `CALL write_file {"path":"…"}` 正常，工具协议无影响。

> 已知遗留：**声明了工作区的那条路径上，上游偶发极慢**（>200 s 超时、一次 616 s 才回 36 字），与提示词无关，待单独压测。

#### 4.0.50.1 声明识别收紧：用户随口提到的目录不再被误判

原来的判定是「同一行出现关键词 + 绝对路径」，于是这类**普通叙述**会被误判成"客户端声明了工作区"：

| 句子 | 旧判定 | 现在 |
|---|---|---|
| 我在调试另一个项目，这个项目目录在 D:/proj/other 下 | ❌ 命中 `D:/proj/other` | ✅ 未声明 |
| 这个项目目录在 D:/proj/x 下 | ❌ 命中 | ✅ 未声明 |
| 我在 D:/proj/c 里干活，这个目录是工作目录 | ❌ 命中 | ✅ 未声明 |
| 参考一下 /home/u/other 那个仓库怎么做的 | ❌ 可能命中 | ✅ 未声明 |
| 工作目录：D:/proj/a | ✅ 命中 | ✅ 命中 |
| 当前工作目录是 D:/proj/a | ✅ | ✅ |
| workspace: /home/u/demo / working directory is D:\proj\b / 工作区为 D:/proj/c | ✅ | ✅ |

**新规则（`lib/workspace-declare.cjs`）**：

1. 关键词必须**紧跟分隔符**（`: ： = 是 为 is`），再跟**同一行**的绝对路径；「关键词后跟 '在/位于'」这类叙述不算；
2. **默认只看 `system`/`developer` 消息**——用户聊天内容一律不参与（`workspace_declare_scope: "all"` 才放开到 user）；
3. 相对路径、尾斜杠、反斜杠照旧归一化处理。

`workspace-check.cjs` 的 `extractDeclared` 已改为委托这个严格实现（只有一份规则，避免两套漂移）。
回归测试 `test-workspace-declare.cjs` **21 项**（7 条「不能命中」+ 6 条「必须命中」+ 作用域 + 归一化）。

**实测（bg1 生产，部署后）**：

```
用户：我在调试另一个项目，这个项目目录在 D:/tmp/proj-x 下，帮我把分析结果写成报告，给出完整路径。只输出路径。
回答：请告诉我目标目录，并提供要写入报告的分析结果内容。
→ 没有把 D:/tmp/proj-x 当成工作区（旧规则会）
```





、`a,b,}c`、`{"not":"json", }` 等刁钻值
+ 真实 `config.example.json` 各验一遍（parse → stringify → stripJsonc 必须原样）。

**③ 端到端补「工具历史」用例**（`toolHistoryTurn()`）

客户端真实的第二轮请求是带 `assistant.tool_calls` + `role:"tool"` 结果再问一次。
这条路径以前端到端完全没覆盖 —— 它要是 400 或空回答，客户端在第一次调用工具后就彻底卡住。

```
[工具历史] HTTP 200 8938ms 正文24字 再调用0个 finish=stop
回答: "; for 16-bit app support"
```

新增 `E2E_HISTORY=0` 跳过本用例。

**④ 端到端跑出来的一次上游抖动（记录，不是缺陷）**

同一轮里 `[流式] HTTP 200 58285ms 帧5 正文0字 finish=null`（qwen-3.6-plus 偶发空回答），
紧接着重跑就正常（`14962ms / 2100 字 / finish=stop`）。网关侧把这种情况记成 `upstream_empty` 是对的；
但**端到端会因此偶发红**，排查时先看是不是模型侧空回答，再怀疑网关。

**本版测试口径**：

```
node tools/run-tests.cjs       → 58 文件 / 1380 例
node tools/mutation-check.cjs  → 39/39 变异被杀
```

### 4.5.10 修掉 stripJsonc 静默改配置 + 死常量闸门 + 多工具用例（2026-12-03）

**① 真问题：`stripJsonc` 会把字符串里的 `,}` / `,]` / `{2,}` 静默改掉**

旧实现是**对整段文本**做 `/,(\s*[}\]])/g` 替换（`lib/trae.cjs`），于是：

```json
{ "prompt": "输出 {a, }", "re": "^/{2,}$" }
```

剥注释后变成 `{"prompt": "输出 {a }", "re": "^/{2}$"}` —— **值悄悄少了个逗号**。
`loadConfig()` 走的就是它，所以配置里的提示词、别名、正则风格字符串都可能被改，
而且不报错、不告警，只在行为上"感觉不对"。

- **怎么发现的**：给变异清单写「`isAbsolute` 判定放宽」那条时，锚点明明写在文件里却报"锚点缺失"，
  查下去是 `stripJsonc` 把清单里 `{2,}` 的逗号吃掉了 —— **它连自己的工具配置都改**。
- **修法**：把"去尾逗号"从"事后正则替换"改成**扫描时就地判断**（只在字符串外、并且跳过注释后再看下一个有效字符）。
  另外补了行注释/块注释后尾逗号的处理（前一版把这条漏了会回归）。
- **验证**：`test-config-jsonc` 从 14 例扩到 21 例，新增「字符串里的 `,}`/`,]`/`{2,}`/`, }`/`,\n}` 不许被改写」
  与「注释后的尾逗号仍要删」。变异清单加 2 条（不再剔除尾逗号 / 把所有逗号都删掉）→ 都被杀。

**② 新增「死常量闸门」**（`tools/dead-const.cjs` + `test-dead-const.cjs` 10 例）

顶格大写常量必须真的被用到（本文件内、其他文件引用、或 `module.exports` 导出，三者有一即可）。
需要留的写 `// dead-const-ok: 理由`（当前 0 处）。扫 `lib/` + `tools/` + `deploy/` + `server.cjs` 共 49 个源文件 → **0 命中**。

**③ 变异清单 28 → 34 条（第四批 + stripJsonc）**

| 模块 | 变异 | 结果 |
| --- | --- | --- |
| `stream-call` | 疑似扣留上限 400→40 | 杀掉（补"走默认值"用例后；原来测试都显式传 maxHold，默认值从未被覆盖） |
| `stream-call` | 真调用判定阈值 4→40 | 杀掉（补"JSON 起点离名字 >4 字符不算调用"用例后） |
| `workspace-declare` | 分隔符丢「是」/ 关键词丢「工作区」 | 杀掉 |
| `trae.stripJsonc` | 不再剔除尾逗号 / 所有逗号都当尾逗号 | 杀掉 |

**34/34 被杀**。其中 `workspace-declare` 的「绝对路径判定放宽」一条被判定为**等价变异**并移除：
`isAbsolute` 的附加条件（`p.length > 1`、`!/^\/{2,}$/`）在路径正则已经筛过之后不可达，改它没有可观测行为。

**④ 端到端补「多工具」用例**（`toolChatMulti()`）

声明 3 个工具（`list_dir` / `read_file` / `delete_file`），要求模型挑对的那一个，并校验
「选中的名字在声明内」「参数形状符合该工具的 schema」：

```
[多工具] HTTP 200 7836ms 声明3个 调用1个 finish=tool_calls 选中=read_file 在声明内=true 参数形状对=true → ok
结论: 对话=✅  工具调用=✅  流式工具调用=✅  多工具=✅  防爆破=✅  正常登录=✅
```

新增环境变量：`E2E_MULTI_TOOL=0` 跳过本用例、`E2E_MULTI_TOOL_PROMPT` 覆盖提示词。

**本版测试口径**：

```
node tools/run-tests.cjs       → 58 文件 / 1377 例
node tools/mutation-check.cjs  → 34/34 变异被杀
```

### 4.5.9 恒真断言闸门 + 变异第三批 + 流式工具调用用例（2026-12-03）

**① 新增「断言质量」闸门**（`tools/assert-quality.cjs` + `test-assert-quality.cjs` 6 例）

上一轮靠变异测试发现 `test-request-validate.cjs` 里有 `AGENT_TYPES.every((t) => ok({ agent_type: t }))`
这种**拿常量测自己**的断言。变异测试能抓，但每条都要跑一遍测试；现在做成静态扫描进全量单测：

| 模式 | 例子 |
| --- | --- |
| 常量自证 | `CONST.every(...)` 且参数里没有字面量 |
| 自比 | `cfg.value === cfg.value` |
| 长度恒真 | `list.length >= 0` |
| 写死真 | `check('x', true)` |
| 常量当参数证明常量 | `TOOL_CHOICES.includes(TOOL_CHOICES[0])` |

扫描全仓 56 个测试文件 → **0 命中**；扫描器自身有正/负样本单测（好样本一条都不误报）。
确实需要写死真的场合用 `// tautology-ok: 理由` 标记（当前 0 处）。

**② 变异清单 22 → 28 条：第三批打正文解析与面板写入**

| 模块 | 变异 | 会造成的真实故障 |
| --- | --- | --- |
| `call-parse` | CALL 识别丢掉词边界 | `RECALL` / `XXCALL` 被当成调用并真的执行 |
| `call-parse` | strict 判定恒假 | 首行 CALL 不再被识别为严格模式 |
| `call-parse` | 位置违规不影响正文 | 裸 `CALL` 漏给客户端 |
| `settings-schema` | `call_format` 丢掉 `raw` | 合法值被拒 |
| `settings-schema` | 别名上限差一 | 第 100 条别名被误拒 |
| `settings-schema` | `max_concurrent` 上限放宽 | 越界值被写入配置 |

**28/28 被杀**。扩清单又抓出 **5 个测试洞**（全部补上）：`call-parse` 的词边界与位置违规剔除、
`settings-schema` 的三个白名单/边界值。其中还发现 `lib/call-parse.cjs` 里有一个**从未被引用的
`CALL_WORD` 常量**（改它毫无效果，属死代码），已删除。

**③ 端到端补「流式工具调用」用例**（`toolChatStream()`）

线上 53% 的 `tool_calls` 是流式的，而原来的 `toolChat()` 走非流式。新用例验的是
「SSE 里 `delta.tool_calls` 分片能否拼回一次完整调用」：

```
[流式工具调用] HTTP 200 6458ms 帧8 调用1个 finish=tool_calls [DONE]=true 坏帧=0 → ok
参数: {"file_path":"C:\\Windows\\win.ini"}
结论: 对话=✅  工具调用=✅  流式工具调用=✅  防爆破=✅  正常登录=✅
```

可用 `E2E_TOOL_STREAM=0` 单独跳过（`E2E_TOOL=0` 会同时跳过两个工具用例）。

**本版测试口径**：

```
node tools/run-tests.cjs       → 57 文件 / 1355 例
node tools/mutation-check.cjs  → 28/28 变异被杀
```

### 4.5.8 变异清单补到对外行为最相关的两个模块 + `--only` 过滤（2026-12-03）

**① 新增 5 条变异，覆盖 `tool-guard` 与 `request-validate`**

| 变异体 | 会造成的真实故障 |
| --- | --- |
| `tool-guard`：归一化不再抹掉下划线 | 模型写 `read-file` / `ReadFile` 不再被认成已声明的 `read_file` |
| `tool-guard`：别名只认原样键 | 别名表 `{"getweather": …}` 对 `get_weather` 失效 |
| `request-validate`：`agent_type` 丢掉 `builder_with_mcp` | 合法请求被判 400 |
| `request-validate`：角色丢掉 `developer` | OpenAI 新的 `developer` 角色被判 400 |
| `request-validate`：`tool_choice` 丢掉 `required` | 强制调用形态被判 400 |

**② 加 `--only <子串>` 过滤**：清单变长后可以先只跑关心的部分。

```bash
node tools/mutation-check.cjs                    # 22 条全跑（约 15 秒）
node tools/mutation-check.cjs --only tool-guard  # 只跑 tool-guard 那 2 条
```

**③ 扩清单当场抓出 3 个测试洞（都补上了）**

| 洞 | 症状 | 根因 |
| --- | --- | --- |
| `tool-guard` 别名归一化键 | 「别名只认原样键」变异**存活** | 只测了 `map[raw]`，没测 `map[normalizeName(raw)]` 这条回退 |
| `request-validate` 的 `agent_type` 白名单 | 删掉 `builder_with_mcp` 变异**存活** | 断言写成 `AGENT_TYPES.every((t) => ok({agent_type: t}))` —— **拿常量测自己**，白名单里删值它当然还是绿 |
| `request-validate` 的 `tool_choice` 白名单 | 同上（`TOOL_CHOICES.every(...)`） | 同一类白盒缺陷；顺手一起改成对**字面量**断言 + 锁死白名单内容 |

第三类是这次最有价值的发现：**「拿导出常量测自己」的断言永远为真**，
它看起来覆盖了「所有合法值都放行」，实际只证明了「常量里的值等于常量里的值」。

**本版测试口径**：

```
node tools/run-tests.cjs       → 56 文件 / 1339 例
node tools/mutation-check.cjs  → 22/22 变异被杀（全部断言型失败）
```

### 4.5.7 测试不再依赖 cwd + 变异清单扩到 lib/（2026-12-03）

**① 11 个测试不再依赖「从仓库根启动」**

仓库里有 12 个测试用相对路径直接读 `server.cjs` / `public/index.html` / `README.md`，
以前只有从仓库根启动才对。实测（从 `C:\` 启动）：**11 个里有 10 个直接崩**（退出码 1）：

```
test-builder-fallback / test-error-respond / test-journal-filter / test-lib-coverage /
test-metrics / test-modes-default / test-no-dead-code / test-p2-features /
test-settings-schema / test-status-map      → 改前全部 退出码 1
```

改法是每个文件加一行 `process.chdir(__dirname)`（与 `test-mutation-manifest` 早就在用的写法一致），
**改后 11/11 从任意目录启动都通过**。这对 CI、IDE 单跑、以及「拷到别处排查」都有意义。

**② 变异清单从 6 条扩到 17 条，覆盖 lib/ 的判据函数**

新增 11 条打在 `lib/` 上（比 tools 更接近真实故障）：

| 变异体 | 说明 |
| --- | --- |
| `stream-meta`：`>=` → `>` | 保活边界（刚好到阈值不再算超时） |
| `stream-meta`：`isFailure` 恒真 | 任何状态都算失败 |
| `model-health`：`p90Ms` 改用 `quantile(_, 0.5)` | 高分位失去意义 |
| `model-health`：样本数下限失效 | 少量样本也给结论 |
| `runtime-gc`：不再保护「当前通道」的 socket | 会删掉网关正在用的那对文件 |
| `boot-warmup`：冷启动窗口失效 | 任何时刻都允许重试 |
| `heal-guard`：健康时不再拒绝自愈 | 会对健康运行时动手 |
| `caps`：`used === cap` 放宽成 `>=` | 会把 43,049 那种未打满误标成截断 |
| `status-map`：去掉 `errMsg` 优先级 | 空结果归因跑偏（上游错误被当成通道问题） |
| `ratelimit`：每分钟窗口 `>=` → `>` | 第 perMin 次请求被提前拒 |
| `ratelimit`：并发上限 `>=` → `>` | 少挡一个并发 |

**实测（4.5.8 起 22/22）全部被杀，而且全部是「红点」（断言失败），没有一个靠崩溃侥幸算过**。
清单校验也加了两条硬约束：被变异的模块**不许有本地依赖**，只许在 `tools/` 或 `lib/` 下，绝不许碰 `server.cjs`。
变异工具本身也改了做法：早期是把 helper+test 拷到临时目录改，但测试从 4.5.7 起会
`process.chdir(__dirname)` 并读 `public/index.html` 这类仓库文件 ⇒ 拷贝即崩（这也是「status-map 变异存活」
那次误报的真因）。现在改为**原地改 → 跑 → try/finally 立刻恢复**，跑完校验文件内容与原来逐字节一致。

**③ 扩清单立刻抓出两个真问题**

1. **`lib/runtime-gc.cjs` 有一段不可达代码**（4.5.1 加固时加的）：
   ```js
   if (!pidDead && !inventoryOk) { stat.keptFiles += 1; continue; }   // 永不成立
   ```
   证明：走到这行必须 `pidStale === true`；而 `pidStale = pidDead || (inventoryOk && …)`，
   当 `!inventoryOk` 时只能是 `pidDead === true`，与 `!pidDead` 矛盾。**已删除**，
   并在原处留下证明与「真正提供保护的是 `pidRecycled` 的定义」的说明。
   行为不变（`test-runtime-gc` 28 例全绿），但这段代码曾让变异测试「看起来什么都没测到」。
2. **`model-health` 的分位数夹取是等价变异**：`quantile` 只用 `p ∈ {0.5, 0.9}`，
   `Math.min(len-1, …)` 与 `Math.max(0, …)` 在 len≥1 时都不改变结果 ⇒ 那条变异体存活**不是测试的锅**。
   已把该条换成真正有意义的「p90 退化成 p50」。

**测试口径**：

```
node tools/run-tests.cjs      → 56 文件 / 1335 例
node tools/mutation-check.cjs → 22/22 变异被杀
```

### 4.5.6 测试口径改成「内容标记」+ 变异测试进仓库（2026-12-03）

**① 测试该不该跑，不再看文件名**（`tools/test-files.cjs` + 13 例）

原来 `suite` 与 `verify-docs` 都用 `/standalone|e2e|live|probe/i` 按**文件名**过滤，这点被咬了两口：

| 被误伤的测试 | 原因 | 代价 |
| --- | --- | --- |
| `test-keepalive.cjs` | 名字里含 `keep**alive**` | **21 个用例长期没进全量**（一直在仓库里躺着） |
| test-e2e-parse.cjs（已改名 test-parse-sse.cjs） | 我新写的纯函数单测，名字含 e2e | 27 个用例从创建起一次没跑过 |

现在改成**内容标记**：真需要活运行时（网关/浏览器/当真发请求）的脚本，在文件头注释写 `@needs-runtime`，
其余一律进全量。判据是纯函数（`isRunnableTest`），有单测，且 `verify-docs` 用同一套。
当前仓库里**没有任何测试带这个标记** —— 也就是说全部 56 个测试文件都会被跑。

顺带把「跑哪些测试」这件事实体化：新增 `tools/run-tests.cjs`，
以前它只存在于我临时的会话脚本里（不进仓库），换轮次口径就会漂。

**② 变异测试进仓库**（`tools/mutation-check.cjs` + `tools/mutation-cases.json` + 3 例清单自检）

「改坏纯函数，看单测会不会红」是这个项目里唯一能回答"这些测试真的有效吗"的手段。现在：

```
node tools/mutation-check.cjs        # 6 个变异体，0 存活才算有效
```

清单是 JSONC（带维护说明），另有 `test-mutation-manifest.cjs` 在**全量单测**里校验清单没腐烂：
每条锚点在目标文件里必须恰好出现一次、变异不得改 `server.cjs`、name 不重复。

**③ 端到端工具调用判据放宽**（`judgeToolCall()`）

原来要求 `finish_reason === "tool_calls"`；部分兼容层会把 `tool_calls` 放在 message 里、finish 报 `stop`，
那种形态会误红。现在两种 finish 都接受（只要真给了 tool_calls、名字非空、参数是合法 JSON），
判据抽成纯函数并有 10 例覆盖。

**本版测试口径**：

```
node tools/run-tests.cjs     → 56 文件 / 1329 例
node tools/mutation-check.cjs → 6/6 变异被杀
```

### 4.5.5 端到端补工具调用用例 + 解析判据抽成可测纯函数（2026-12-03）

**① 端到端新增「工具调用形态」用例**（`tools/verify-e2e.cjs` 的 `toolChat()`）
之前只验「正文流式」一条路径，而实际流量里 **53% 是 tool_calls**（近 7 天 241/452）。现在多验一条：
带 `tools` 声明发一条非流式请求，断言 `finish_reason=tool_calls`、工具名正确、`arguments` 是合法 JSON。

```
[工具调用] HTTP 200 6731ms 调用1个 finish=tool_calls 名字=read_file 参数合法=true
参数: {"file_path":"C:\\Windows\\win.ini"}
结论: 对话=✅  工具调用=✅  防爆破=✅  正常登录=✅
```

**② 解析判据抽成纯函数，从此可单测**（`tools/e2e-parse.cjs` + 26 例）
原来「拆 SSE 帧 / 累积正文 / 认工具调用 / 判成功」全写在脚本里，`tools/` 下 6 个脚本一个测试都没有。
现在 `parseSse()` / `judgeStream()` / `judgeJson()` 是纯函数，覆盖：注释心跳帧、坏帧、`[DONE]` 缺失、
`finish_reason` 不符、工具调用**分片累积**（`read_` + `file` → `read_file`，参数跨帧拼 JSON）、半包不吞帧。

**③ 文档判据也抽出来了**（`tools/doc-parse.cjs` + 16 例，`verify-docs` 改用它）
顺带补上一个一直靠人手维护的坑：**README 总数行现在会被自动核对**。
之前这三行改漏过好几次（1232 / 1234 / 1342 都写错过），现在 `verify-docs` 会直接报
「写 51 个文件 1239 个用例，实际 52 个文件 1254 个用例」并以退出码 1 收尾。

**④ 面板失败提示带上 code**：新增 `errText()`，把 `{error:{message,code}}` / `{error:"…"}` / `{code}` 统一拼成
「人话（code）」，用在保存设置、凭据续期、模型刷新、trae 登录、通用失败 6 处。
4.5.4 把 4xx/5xx 的 code 补齐了，现在面板终于能把它显示出来。

**端到端可调项**（全部环境变量，默认保持既有行为）：

| 变量 | 作用 | 默认 |
| --- | --- | --- |
| `E2E_MODEL` | 模型 | `qwen-3.6-plus` |
| `E2E_PROMPT` | 对话提示词 | 400 字 TCP 握手 |
| `E2E_STREAM` | `0` 走非流式 | 流式 |
| `E2E_MIN_CHARS` | 正文最少字数 | 默认提示词 100，换提示词 1 |
| `E2E_TOOL` | `0` 跳过工具调用用例 | 跑 |
| `E2E_TOOL_PROMPT` | 工具调用用例的提示词 | 让它用 read_file 读 win.ini |

### 4.5.4 错误码收口 + 端到端三个旋钮（2026-12-03）

**① 错误码收口：34 处 4xx + 17 处 5xx，全部带 `error.code`**
4.5.3 只把 5xx 与 `/v1` 聊天链路的 4xx 补齐，剩下 26 处（面板/设置/登录/metrics/兜底 404）只有 message。
本轮全部补齐，语义按场景命名：

| 场景 | code |
| --- | --- |
| 设置写错键 / 范围错 | `unknown_settings` / `invalid_settings` |
| 口令太短 / 口令错 | `invalid_password` / `invalid_credentials` |
| 请求体不是 JSON | `invalid_json` |
| 提示词为空 | `invalid_prompt` |
| trae 登录：未开始 / 手机号 / 验证码 / 未完成 / 缺 refreshToken | `login_not_started` / `invalid_phone` / `invalid_code` / `login_not_ready` / `invalid_refresh_token` |
| 鉴权 / 越权 / 仅本机 | `unauthorized` / `invalid_api_key` / `forbidden` |
| 限流 | `rate_limit` |
| 兜底 404 | `not_found` |

门禁同步升级：`test-p2-features` 现在断言「**4xx 与 5xx 全部带 code**」，而且是**向前看 6 行**判断，
所以多行写法的响应对象也逃不掉（这条判据第一次跑就把我漏掉的 3 处抓了出来）。

**② 端到端三个旋钮**（`tools/verify-e2e.cjs`）：

| 变量 | 作用 | 默认 |
| --- | --- | --- |
| `E2E_MODEL` | 换模型（qwen 抖动时换健康的） | `qwen-3.6-plus` |
| `E2E_PROMPT` | 换提示词（验工具调用/长上下文/短问答） | 400 字 TCP 握手 |
| `E2E_STREAM` | `0` 走非流式 | 流式 |
| `E2E_MIN_CHARS` | 正文最少字数（换短提示词时用得上） | 默认提示词下 100，换提示词后 1 |

三种模式都实测过：流式 20.8s/1834 字、非流式 13.7s/859 字、短提示词+换模型 5.2s/2 字。

### 4.5.3 三件收尾：导出面收敛 / 5xx 统一错误码 / 端到端可换模型（2026-12-03）

**① 导出面收敛（160 → 131）**：第二轮审查列出 29 个「全仓无人引用」的导出，本轮摘掉，并加了一个**门禁**防复发：
`test-unused-exports.cjs` 会逐个 lib 导出做引用统计，**任何「谁都不用」的导出直接失败**；
确需保留的（比如工位脚本会 require 的）写进 `tools/public-api-allow.json` 并注明理由。
「只有测试用」的 29 个不算问题（测试直接验内部函数是合法的），只报告不失败。

摘除前先扫了仓库之外的所有工位脚本（`work/`、`github/` 下的 .cjs/.mjs）确认没人依赖这 29 个：
实际被外部依赖的是 `cdp.cjs` 的 `pickBrowser/isHeadlessShell/launchArgs`（一个浏览器验证用的工位脚本会 require 它们）、
`creds.cjs::Creds`、`trae.cjs::TraeService`、`models.cjs::resolveModel` 等 —— 它们不在摘除名单里。

**② 5xx 统一带 `error.code`**：原来 4xx 大多有 code（`model_not_found` / `invalid_*` / `confirm_required` / `runtime_healthy`），
5xx 却只有 `type` 或只有 `message` ⇒ 客户端只能靠 HTTP 状态码分支。本轮 17 处 5xx 全部补齐，语义与 journal 状态词表对齐：

| 场景 | 之前 | 现在 |
| --- | --- | --- |
| 上游中断 | 502 + `type: upstream_interrupted` | 502 + `code: upstream_interrupted` |
| 上游超时 | 504 + `type: upstream_timeout` | 504 + `code: upstream_timeout` |
| 空结果 | 502 + `type: <status>` | 502 + `code: <status>`（如 `upstream_empty`） |
| 输出被截断 | 502 + `type: upstream_truncated` | 502 + `code: truncated_output` |
| 面板/运维 API 500 | `{ok:false, error:"…"}` | `{ok:false, code:"internal_error", error:"…"}`（6 处） |
| 最外层兜底 500 | `{error:"…"}`（字符串） | `{error:{message, type, code}}`（统一成对象） |

面板读的是 `j?.error?.message`，两种形态都兼容，没有连带改动。

**顺带补齐 `/v1` 聊天链路的 4xx**：限流 429 补 `code: rate_limit`、请求体坏 JSON 补 `code: invalid_json`、
`messages` 为空补 `code: invalid_messages`（这三个是客户端最会撞到的）。
面板/登录/metrics 这类非 `/v1` 接口还有 26 处 4xx 只有 message —— 它们的唯一消费者是自家面板，
读的是 `error.message`，加 code 没有收益，记在案不动。

**③ 端到端可换模型**：`tools/verify-e2e.cjs` 原来写死 `qwen-3.6-plus`，该模型 2026-12-03 出现过 **117s 后 `upstream_error`**，
端到端就整条红 —— 那不是网关缺陷，但会挡住验收。现在支持 `E2E_MODEL`：

```bash
E2E_MODEL=Doubao-Seed-Code node tools/verify-e2e.cjs 18790 <password>
```

默认仍是 qwen（保持既有习惯），只是不再被单个模型的抖动卡住。

### 4.5.2 三处体感改进：冷启动护栏 / 在飞可见 / 首字可见（2026-12-03）

数据依据：1391 条真实请求 + 90 个启动点对齐 journal。三件事都小，但每一件都是"用户能直接感觉到"的。

**① 冷启动护栏**（`lib/boot-warmup.cjs`）：重启后运行时要热身，第一批请求会以 `create_chat_session 未返回 chat_session_id` 速败。
实测重启后 90 秒内的 14 个请求里坏了 3 个（部署后第一次 e2e 就是 171ms 速败，隔 30 秒重跑即成功）。
现在：**启动 90 秒内**且失败形态属于「运行时未就绪」时，自动重试一次（间隔 2s），计数进 `stats.bootWarmupRetries`。
超时类、模型真错、数据库约束错**一律不重试** —— 重试超时会翻倍用户等待，重试真错误只会掩盖故障。

**② 在飞可见**（`/api/status`）：原来只有 `inflight` 计数（还是藏在 stats 外的一个裸字段，实际查出来是空的）。
现在给三个：`inflight`（在飞条数）、`oldestInflightMs`（最久的那个跑了多久）、`inflightByModel`（按模型分）。
回答的是"我这条怎么还没回"和"要不要动手重启"这两个问题。

**③ 首字可见**：journal 原来只有总时长 `ms`，分不清"上游慢慢吐"和"上游很快、后处理慢"。
现在记 `firstByteMs`（首个内容帧，含思考），面板请求日志多了「首字」列，鼠标悬停看"首字 X s / 共 Y s"。

**④ 顺手：`/v1/models` 带健康信号**。实测各模型 p90 相差 10 倍以上（Doubao 21s vs DeepSeek-V4-Pro 246s），
而模型列表里没有任何"最近好不好用"。现在每个模型附非标准字段 `x_health: { window:"1h", samples, successRate, p50Ms, p90Ms }`，
兼容 OpenAI 的客户端会忽略它，愿意用的客户端就能按成功率/延迟挑模型。`/api/status.model_health` 是同一份数据。

> 分位用 nearest-rank（不插值），窗口 1 小时，样本少于 3 条不给结论（避免 1 次就把规律当结论）。

### 4.5.1 重启硬保证 + 审查修 3 处（2026-12-03）

**① 重启「只留一个实例」从运气变成判据**：新增 `lib/gateway-guard.cjs`（纯函数 + 24 例单测，含 CLI 入口）。
给定「实例（pid/是否监听 18790/启动时间/父进程）」与「包装器列表」，它决定保留谁、杀谁：
**优先保留监听 18790 的那个**；都不监听时保留最早启动的；包装器只保留被保留实例的父进程，其余结束。
工位脚本 `work\restart-gw.ps1` 重写为三档，决策全部交给这个模块，脚本只做采集与 kill：

| 档位 | 行为 |
| --- | --- |
| `-Check` | 只读体检：列实例/包装器/端口监听者/healthz，并打印「若要收敛会杀谁」 |
| `-DryRun` | 同 `-Check`，再把执行序列逐条打印 |
| 默认 | 停任务 → 杀包装器 → 杀 node（严格路径 + 孤儿父进程）→ **等端口连续 3 次采样真空** → 只启动一次 → 启动后 60s 每 2s 收敛 → 校验 `connected` 与 `fresh` 且单实例 |

端口 30s 内不真空会重杀一轮；仍不真空则**不启动**并退出码 2（宁可不起，不半吊子起）。

**② 审查发现并修掉的 3 处**（详细审查记录了 file:line 证据，随本轮验收包一起给你）：

1. **P1 · `runtime-gc` 删除路径是相对路径**（4.4.0 引入）：多目录扫描后 server 直接用 `r.path` 去 `unlink`，
   而决策返回的是「基名」（`xxx.sock`）⇒ 被解析到进程 cwd ⇒ **每次都 ENOENT 被静默吞掉，GC 实际什么都没删、`removedFiles` 恒 0**。
   修：决策改成返回**绝对路径**（取自 `f.path`），并加回归测试断言路径以盘符开头。
2. **P1 · 进程清单拿不到时会误删活 socket**：原判据「pid 活着但不是运行时进程 → 判过期」依赖 `pwsh` 采集的进程清单，
   清单超时/失败时所有 pid 都会被看成「非运行时」⇒ 会把**当前 aiserver 的 `trae-standalone-1.sock`** 一起删掉（运行时注册关系被打断）。
   修：新增 `inventoryOk`，清单不可信时**只删「pid 已死」的**，活 pid 一律不动。
3. **P2 · 两次重试前没清缓冲**：builder 回落与中断重试前没调 `resetEmitter()`，上一次尝试残留在 `holdBuf/pending` 的片段
   可能混进新输出（当前触发条件恰好都在「零内容」场景，风险低但属隐患）。修：两处补上；同时给 `aha` 补 `connectedAt`，
   让 `isRuntimeFresh` 的「刚连接、还没收到帧」宽限真正生效。

**未修（记录在案）**：29 个导出全仓无人引用（P2 收敛导出面）、10 处 5xx 响应缺 `error.code`（P2 客户端可读性）。

### 4.5.0 手动自愈加确认与健康门控（2026-12-02）

**问题**：`POST /api/heal` 会真的杀掉 aiserver（30–50 秒不可用），但它没有任何确认、也不看运行时是否健康。
2026-12-02 演练期间日志里出现了一次 `manual via /api/heal`——当时运行时其实是好的，等于平白断一次服务。

**改法**（`lib/heal-guard.cjs`，纯函数，13 例单测）：

| 情况 | 结果 |
| --- | --- |
| 没带 `confirm=heal`（body 或 query） | **400** `confirm_required`，提示写明代价与写法 |
| 带了 confirm，但运行时**健康** | **409** `runtime_healthy`，附心跳证据（「最近 Ns 内有心跳」），并提示用 `force:true` |
| 带了 confirm，运行时**不健康** | 执行（不需要 force） |
| `confirm + force:true` | 强制执行（登录后重读 jwt 这类场景） |

正确用法：

```bash
# 运行时确实挂了：确认即可
curl -X POST -H "Authorization: Bearer <key>" -d '{"confirm":"heal"}' http://127.0.0.1:18790/api/heal
# 运行时健康但你有意重启（例如刚登录换 jwt）
curl -X POST -H "Authorization: Bearer <key>" -d '{"confirm":"heal","force":true}' http://127.0.0.1:18790/api/heal
```

拒绝时会打一行 `[heal] 拒绝手动自愈：<错误码>（<说明>）`，不会静默失败。

### 4.4.2 演练复验：宽限管住所有自愈路径（2026-12-02）

**4.4.0/4.4.1 之后又演练了两轮**，逐轮修正，最终实测（第 3 轮，`runtime_heal` 开着）：

| 指标 | 第 1 轮（4.3.x） | 第 3 轮（4.4.2） |
| --- | --- | --- |
| 看护器拉回 aiserver | 6.6s | **4.7s** |
| `/healthz` 变红耗时 | **从不**（`connected` 陈旧，只能等 45s PONG） | **20.1s** |
| 恢复可用 | ~5 分钟（heal 反复杀） | **35.6s** |
| 自动自愈是否误杀 | 是（chat 失败 → 权重 2 → 单次触发 heal） | **否**（宽限挡住，日志：`[probe] 运行时通道已变化…宽限 120s 内不计失败`） |
| 端到端 | 502 | 纯文本 6.5s / 工具 8.4s，100% |

**第 2 轮发现的漏网**：`heal` 的触发路径里，`chat` 失败是 `noteFailure('chat', 2)`——**单次即触发**。
运行时被看护器重启的几十秒里客户端请求必然失败 ⇒ 每次都当成「链路挂了」⇒ 把刚拉起的实例又杀掉。
修法：`canHeal()` 除「无在途请求」外再加「不在重启宽限期内」：

```js
canHeal: () => inflightChats === 0 && graceLeftMs({ now, lastRestartAt, graceSec }) === 0
```

**第 2 轮还暴露签名取错**：最初签名只取 `aha.addr`（网关当前连的 socket），而 aiserver 死后网关**仍连旧 socket**，
签名不变 ⇒ 宽限不重置。改成「当前 addr + 目录里最新的 `.sock.ready`（名字/mtime/pid）」——看护器一拉起新实例，
新 ready 就出现，签名立刻变化。

**遗留（不是本版范围）**：`/api/heal` 是手动端点，面板点一下就会真杀 aiserver。演练里出现过一次 `manual via /api/heal`，
不是自动路径。若不想让人误点，可以给它加二次确认，或仅在「healthz 红」时才允许。

### 4.4.0 演练暴露的两个洞：健康判据与自愈宽限（2026-12-02）

**演练**（用户批准手动执行）：杀掉 aiserver，观察看护器能否把它拉回来。结果：**能**——6.6 秒就起来了；
但演练同时暴露两个真问题，导致服务实际中断约 5 分钟（13:37–13:42）。

**洞 ①：`/healthz` 的 `connected` 是陈旧的。** aiserver 死后网关仍报 `connected=true`（socket 对象还在、对端已死），
要等 PONG 45 秒超时才翻。外部监控完全会被骗。
修法：新增 `lib/runtime-fresh.cjs` 的 `isRuntimeFresh()`——`fresh` 要求**最近 60 秒内收到过入站帧**（PONG 或任何事件）；
`/healthz` 的 `checks.runtime` 增加 `fresh` 与 `lastPongAgeMs`，`ok` 改为 `连接 && fresh`，`detail` 直说「连接在，但最近没有任何入站帧」。

**洞 ②：`runtime_heal` 与看护器互相拆台。** probe 的宽限期原来只在「网关自己重启运行时」之后生效；
运行时被**看护器**重启时网关不知道 ⇒ probe 连续失败（权重 2）⇒ heal 杀掉刚拉起的实例 ⇒ 看护器再拉 ⇒ 反复。
修法：probe 每轮计算**通道签名**（socket 路径 + `.ready` 的 mtime + pid），签名变化即视为「运行时刚换过」，
重置 `lastRestartAt`，宽限期内（`runtime_probe_grace_sec`，默认 120s）一律不计失败。

**附带**：`runtime-gc` 从只清 `AHA_DIR` 扩展到**同时清旧扩展目录**（`~/.marscode/server-main/aha`）——
那里堆着的死 socket 同样会被 `candidateSockets()` 扫描，正是「15 个 socket 全部对应的进程已退出」这类错误判断的来源之一。

**验证**：`test-runtime-fresh.cjs` 21 例（签名 5、活性 6、宽限 4、healthz 接线 6）；
部署后用同一套演练复验：`/healthz` 在 aiserver 死后 **数十秒内** 变红（不再等 45s+），且宽限期内 heal 不再介入。

### 4.3.0 运行时残留自动回收（死 socket + 孤儿 aiserver）（2026-12-02）

**问题（实测）**：`C:\trae-ide\aha\aha` 里堆了 **32 组** `.sock`/`.ready`（11-21 → 12-02），每组的 `.ready` 写着一个**早已死掉**的 pid。
网关的 `candidateSockets()` 只判断「pid 是否存在」——**Windows 会回收 pid**，一旦回收给别的进程，网关就会认为这个死 socket 是活的，
于是去连它：握手 5s 超时 → `create_chat_session` 45s 超时 → 用户看到「上游空回答」（4.2.1 已顺手把这类归因纠正为通道故障）。
另外手工/看护器重复拉起会留下多个 `aiServerMainV2`，谁都不用的那个白占内存。

**改法**：新增 `lib/runtime-gc.cjs`（纯函数）+ server 定时任务（`runtime_gc_sec`=600s，启动 2 分钟后先跑一次）：

| 动作 | 判据（保守优先） |
| --- | --- |
| 删 `.sock`/`.sock.ready` 一对 | `.ready` 里的 pid 已死 **或** 该 pid 不是运行时进程（pid 被回收），**且** 文件超过 `runtime_gc_grace_sec` |
| 回收孤儿 `aiServerMainV2` | 既不是当前通道对应的进程，也没有任何活 socket 指向它，**且** 启动超过 grace |
| 永不动 | 网关当前连的那个 socket 及其进程、`ai-agent`、以及 grace 内的新东西 |

只在「已连上运行时 **且** 没有在途请求」时才杀进程（文件清理不受限）。结果进 `/api/status` 的 `runtime_gc`
（`removedFiles` / `killedProcs` / `lastNote`），日志打 `[runtime-gc]`。

**为什么不用 `runtime_heal` 那套**：heal 是「杀 aiserver 让看护器重拉」，等于每个动作都伴随一次 30–50 秒不可用；
这里是**清理死文件 + 回收没人用的多余进程**，对在跑的运行时零影响。

**测试**：`test-runtime-gc.cjs` 22 例（清理判据 6、进程判据 6、当前通道保护 1、边界 7）。

### 4.2.2 面板筛选对齐 + journal 字段文档（2026-12-02）

**① 「仅 builder」看不到 `builder_with_mcp`**：面板只给一个 builder 入口，后端却是 `at === agent` 精确相等 ⇒ 生产上把 `agent_type`
设成 `builder_with_mcp` 时，这一类请求在任何模式下都筛不出来。改为**族匹配**（`builder` 覆盖 `builder` 与 `builder_with_mcp`），
`builder_with_mcp` 仍可精确指定；选项文案改成「仅 builder（含 with_mcp）」。

**② 面板没有「仅警告」**：后端 `status=warn` 早就支持（`truncated_output` / `undeclared_tool` / `call_position_violation`），
但界面上选不到。补上「仅警告」与「失败+警告」两个选项。

**③ journal 字段没写全**：`docs/CONFIG.md` 的 `/api/requests` 段补字段表，重点补 `statusDetail`（4.1.0 起携带通道错误原文）、
`estPromptTokens` / `overBudget`（本地估算）、`builderFallback`。

**防回归**：`test-journal-filter.cjs` 新增 6 条，其中一条直接**解析面板 HTML 里的 `<option>`**，断言每个状态值后端都认——
以后再往面板加筛选项但忘了后端，测试会红。

### 4.2.1 归因纠正：连接层超时不再被记成「上游空回答」（2026-12-02）

**现象**：审计里 `upstream_empty`（上游空回答）有 44 次，其中 42 次落在 `qwen-3.6-plus` 上，一直看起来像「这个模型有问题」。

**取证**（`data/trae2api.log.1`，2026-11-21T08:11:41Z 那条 45.07s 请求的完整序列）：

```
[aha] RPC 失败，重连后重试: RPC 超时 lite/create_chat_session
[aha] 连接失效: Operation was not possible or timed out
[empty] …… usage 全 0 ……
```

**结论**：这 42 次不是模型空回答，是**AHA 连接层 RPC 超时**（`create_chat_session` 45s 到点），当时运行时 socket 半死、重连也失败；
网关把它们一律记成 `upstream_empty`，错误文案还建议「换模型试试」，把排障引偏了。

**改法**：`lib/aha.cjs` 记录最近一次传输层错误（`lastTransportError` + `transportErrorSince(ts)`）；
空结果守卫把它传给 `diagnoseEmpty()`：本次请求期间出过连接层错误 → 状态 `upstream_interrupted`、detail 带原始错误、
文案明确「这不是模型空回答」并给出排查顺序（IPC 是否连接 → 运行时是否崩溃 → create_chat_session 超时多为 ai-agent 半死，重启运行时）。
显式上游错误（`errMsg`）仍然优先，不受影响。

**附带证据**：11-20 那批「5.0 秒空回答」同源——`RPC 超时 …（未拿到 serverId）`，也是连接层；11-22 之后的 0.5 秒级空回答是运行时刚重启、握手未就绪。

**现场复核**：qwen-3.6-plus 现在工作正常（json 4/10 字符正文 + 143/958 思考，stream 6/20 字符 + ✅ DONE），说明当时确实是通道问题不是模型问题。

### 4.2.0 哨兵化：看护器自检 + 运行时长寿回收（2026-12-02）

**背景**：11-24 之后新看护器 `watch-runtime.cjs` 静默停了 7 天没人发现，旧看护器又被禁用 ⇒ 12-01 运行时死了没人拉，网关断流半小时。
之前只在启动时探测一次「计划任务是否存在」，既不看心跳、也不复查，等于没有监控。

**① 看护器自检（每 `guardian_check_sec`=300s 一次）**

- 两路判据：计划任务 `trae-runtime-super` = Running **或** `<运行时>/logs/watch.log` 在 `guardian_watchlog_stale_sec`=600s 内还有心跳；
- 两者都不满足 → 日志 `[SECURITY] ⚠ 没有存活的运行时看护器`（状态变化才打，恢复也打一行，不刷屏）；
- 结果进 `/healthz` 的 `checks.guardian`（**不参与 `checks.ok`**：看护器缺失时服务仍能跑，但下一次崩溃没人拉）与 `/api/status` 的 `guardian`，外部监控可单独告警。

**② 运行时长寿回收（每 10 分钟判一次）**

`runtime_max_age_hours` > 0 时：读 `<socket>.ready` 的 mtime 当作运行时启动时间，超过阈值且 `inflight==0` 才主动 `restartRuntime`（冷却 1 小时）。
默认 **0=关闭**——它会真的重启运行时（约 30–50 秒不可用），要不要开由你决定；建议从 168 小时（7 天）起步。

**阈值依据（2026-12-02 实测）**：事故前 ai-agent 已连续运行 7 天，内存 927MB、累计 CPU 10950s，运行时响应明显变慢。

**测试**：`test-guardian.cjs` 18 例（判据 9 例 + 回收 6 例 + healthz 接线 3 例）。

### 4.1.1 第五轮审查（修复后复审）：3 处新问题（1 个是我 4.1.0 引入的）（2026-12-02）

复审角度：**专门盯我自己刚写的代码**（前几轮踩过：`stripJsonc` 返回值当成对象、`raceAbort` 误包进 `listModels`）。

**① 已公告的工具调用没有计入「已发送」→ 可能重复调用工具（我 4.1.0 引入，严重）**

`announceCall()` 在正文之前就把 `tool_calls` 帧流给了客户端（`server.cjs:689`），
但 4.1.0 的 `sentPayload` 只在 `emit.content` 里置位。于是「模型先公告一个工具调用、随后上游死掉」这条路径上，
`!sentPayload` 仍为真 → 网关会**换新会话重试一次** → 客户端收到**两个同名工具调用**（工具可能有副作用，如 `write_file`）。

修法：`announceCall` 与最终 `tool_calls` 帧都置位 `sentPayload`；顺手修掉重试后仍打印旧 `partial` 的问题（改用 `partial2` 重算）。

**② 端口被占用会打重启风暴**

`server.listen` 没有 `error` 监听 ⇒ `EADDRINUSE` 走 `uncaughtException` → `exit(1)` → 启动脚本固定 5 秒重试
（2026-12-02 实测日志里 **29 次 EADDRINUSE**，两个实例抢 18790 时来回撞）。
修法：监听 `error`，`EADDRINUSE` 时打一行并 `exit(3)`；启动脚本对 `exit 3` 退避 **30 秒**（其它错误仍 5 秒）。

**③ 客户端在 `subscribe_events` 在飞时中止 → 流处理器泄漏**

`_rpcOnce` 的 `resolve` 里注册流（`this.streams.set`），但中止发生在「请求已发出、回包未到」时：
调用方已被 `raceAbort` reject，底层回调仍会把 `onStream` 塞进注册表 ⇒ 每个这样的请求留下一个永不释放的流处理器。
修法：`_rpcOnce` 接收 `signal`，注册前检查 `signal.aborted`，中止则跳过注册并留一行日志。

**本轮核对通过、未发现问题的部分**：`raceAbort` 的 6 个落点全部在 `chat()` 作用域内（有静态自检）；
`_dropConnection` 通知流后清空注册表（不会重复触发）；`isTransportError` 的 9 正 6 反分类正确；
面板状态标签、审计状态、`check-version`、`verify-docs` 全部对齐。

### 4.1.0 断流收尾：中途断开立刻报错（不再挂死）+ 中止能真正打断上游（自愈不再被锁死）（2026-12-02）

**问题（2026-12-02 实测）**：正文已经流出时杀掉 aiserver，客户端**收不到任何错误帧、也没有 `[DONE]`**，连接一直挂着，直到客户端自己的 120s 超时；
同时 `inflightChats` 不减，`healer` 的 `canHeal()` 永久为 false，日志里连续 6 条「已达到阈值（probe），但有请求在跑，暂缓重启」——**自愈被在途请求锁死**。

**根因两条**：

1. `TraeService.chat()` 收了 `signal` 但**从来没用过**：客户端断开后 handler 仍卡在 `donePromise`（最长 idleMs=240s）⇒ inflight 不释放 ⇒ 自愈被挡住。
2. AHA 客户端断链时只 reject「在飞 RPC」，**不通知已注册的流**（`subscribe_events`）；而 socket 也没挂 `error`/`close` 监听 ⇒ 对端进程死掉只能靠 45s PONG 超时或 240s 空闲看门狗才发现。

**改法**：

| 位置 | 改动 |
|---|---|
| `lib/trae.cjs` | 新增 `raceAbort(promise, signal)`：`chat()` 里 6 处 `await`（baseParams / ensureProjectId / create_chat_session / send_message 前后半 / subscribe_events / donePromise）全部走它，客户端一中止就立刻 reject；`onAbortCleanup` 清掉看门狗定时器与事件订阅 |
| `lib/aha.cjs` | socket 建好后挂 `error` / `close` → `_dropConnection()`；`_dropConnection` 除 reject 在飞 RPC 外，**再给所有已注册的流发 `__stream_end__(reason=connection_lost)`** 并清空注册表 |
| `lib/trae.cjs` | `__stream_end__` 带 `connection_lost` → 状态 `upstream_interrupted`（区别于正常的 `stream_end`） |
| `lib/trae.cjs` | 新增 `isTransportError()`：区分「上游通道断了」与「模型自己报错」；`makeAbortError()` 带 `code=CLIENT_GONE` |
| `server.cjs` | 新增 `sentPayload` 标志 + 中途断开守卫：**还没发过正文/工具调用** → 换新会话重试一次；**已经发过** → 立刻发 `{error:{type:'upstream_interrupted'}}` + `[DONE]` 收尾，审计记 `upstream_interrupted` |
| `lib/stream-meta.cjs` / `lib/status-map.cjs` / 面板 | 新增状态 `upstream_interrupted`（err 级、面板标签「输出中断」）+ `isUpstreamInterrupted()` / 中断文案 |

**复验（同一演练：正文流出中杀 aiserver）**：

| 指标 | 修复前 | 修复后 |
|---|---|---|
| 杀掉上游后流结束 | **一直挂着**（客户端 120s/180s 超时才断） | **5.8 秒** |
| 客户端收到 | 部分正文，无错误帧、无 `[DONE]` | 部分正文 + `{error:{type:"upstream_interrupted"}}` + `[DONE]` |
| 审计 | **没有记录**（handler 卡住） | `status=upstream_interrupted`、`ms=13170` |
| 运行时恢复 | 需人工重启 | **52 秒自动恢复**，恢复后请求 4.6s 正常 |

**仍然不重试的情况（设计如此）**：已经发出正文后不重试——重试会把内容重复一遍。此时明确告知客户端「输出不完整、建议重试」，由客户端决定。

### 4.0.92 稳定性收口：扩展命令代答默认开启、代答计数可见、看护器兜底演练通过（2026-12-01）

**背景**：4.0.91 修好「运行时死了没人拉」之后，还剩一个更老的病——单次请求偶发卡 4~5 分钟。
本轮做了三件事，把「到底稳不稳」从推测变成可验证的结论。

**① 扩展命令代答默认开启（`TRAE2API_ANSWER_COMMANDS=poll` → 实测后定为 `all`）**

`lib/aha.cjs` 里本来就有 `getAutoRunConfig → {autoRun:false}`、`getConfigurationValue → 已知键`、`listFolder → []` 等一套代答实现，
但 `answerMode()` 默认 `off`，且这个环境变量在三处作用域都没设置 ⇒ **这套答案是生产上的死代码**，日志里这些命令一律「未代答，交上游」。
上游在等扩展回话，等不到就静默——这正是今天 14:42 那条 `getAutoRunConfig 240000ms` 的形状。

顺带纠正一条历史结论：4.0.84 里「把 getAutoRunConfig 的应答写得更完整并没有用」那次实验，
如果当时模式是 `off`，改过的答案**根本没发出去**，所以那个结论不能算数（本轮未重做该实验，只能标注存疑）。

**② 代答计数进 `/api/status`（`aha_answered` / `aha_unanswered` / `aha_off`）**

以前只能靠日志里的「已答复 / 未代答」中文行判断，而这两条轮询命令在 4.0.88 被静默了，等于**没有观测手段**。
现在 `/api/status` 直接给三个计数，一眼能看出代答是否生效。实测（all 模式，20 次加压）：`answered=294  unanswered=1  off=0`。

**③ 看护器兜底演练通过（本轮新增事实）**

以前只知道「看护器会把 aiserver 拉起来」，**没验证过网关能不能自己接上**。演练（杀 `aiServerMainV2`，网关与看护器保持不动）：

| 时刻 | 事件 |
|---|---|
| 0s | 网关 `connected=true`，socket `…_71e90`，aiserver pid=6840 |
| +17.7s | 强杀 aiserver（ai-agent 随之退出） |
| +30.4s | 网关发现 `connected=false` |
| +36.2s | 网关重选 socket（`…_a9e21`） |
| +42.0s | 看护器拉起新 aiserver pid=11144 + 新 ai-agent pid=9232 |
| **+48.5s** | **`connected=true`，socket `…_32678`——全自动恢复，无人干预** |

恢复后立刻验证：纯文本 200（18.3 s，冷启动）、工具调用 200 6.4 s（`read_file` 命中）。
**「杀 aiserver 后约 31 秒自愈」**是本轮第一次实测到的数字。

**④ 加压复测：三档各 20 次，成功率都是 100%**

| 配置 | 纯文本 | 工具调用 | 平均耗时 |
|---|---|---|---|
| 代答 off（改动前） | 10/10 | 10/10 | 7577 ms |
| 代答 poll（实际仍是 off，见下） | 10/10 | 10/10 | 7803 ms |
| 代答 all | 10/10 | 10/10 | 6522 ms |
| 代答 all（演练后复测） | 10/10 | 10/10 | 7773 ms |

结论：**成功率都是 100%，耗时差异在噪声内**（±15%）。也就是说「代答能消除挂起」这个假设，本轮**既没被证实也没被证伪**——
现象无法按需复现（只在跑了 7 天的老运行时上出现过），所以按「无害且必要」保留，不宣称疗效。

**⑤ 踩到并修掉的运维坑：改 `start-trae2api.ps1` 的环境变量不会生效**

计划任务 `trae2api` 的动作是 `pwsh -File start-trae2api.ps1`，脚本里 `while ($true) { & node server.cjs }`。
本地的重启脚本（工作区里的辅助脚本，**不在仓库内**）只杀 node 子进程 → **包装脚本进程没重启 → 它不会重新读脚本 → 新加的环境变量永远不生效**
（我第一轮验证时 `/api/status.answer_mode` 一直是 `off`，就是这么来的）。
正解：改脚本后必须 `Stop-ScheduledTask trae2api` + `Start-ScheduledTask trae2api`（连带把残留 node 结束）。

### 4.0.91 运行时自愈的看门条件：没有看护器就别自愈（2026-12-01 生产事故复盘）

**事故**：给生产重启网关后，聊天请求全部超时；日志里 `[aha] RPC 失败，重连后重试: 没有存活的 ai-agent（32 个 socket 全部对应的进程已退出）`。

**链条**（全部有日志证据）：

1. 计划任务 **`trae-runtime-super`（运行时看护器）处于 Disabled** —— 它是 `runtime_heal` 的前提：自愈只负责**杀** `aiserver`，日志里那句「aiserver 会由看护器在 ~15s 内拉起」就是对这个任务的假设。
2. 网关 15s 存活探针失败 → 累计权重到阈值 2 → `[heal] 触发运行时重启` → 杀掉 aiserver。
3. 没有看护器 ⇒ 没人拉起 ⇒ `[runtime] ⚠ 90s 内未能重启（没有存活的 ai-agent）` ⇒ 网关断流。
4. 恢复过程：手工 `run-aiserver.cmd` 拉起 aiserver（它带起 `ai-agent` 与新 socket）→ 重启网关让它重新选 socket → `connected=true`，纯文本 7.7s / 工具调用 8.4s 恢复正常。
5. 收尾：**启用 `trae-runtime-super`**（状态 Running，日志写入 `C:\trae-ide\logs\supervise.log`）。

**代码侧改动**：启动时探测 `trae-runtime-super` 任务状态——
`runtime_heal` 开着但看护器不在（不存在/未运行）时，打两条 `[SECURITY]` 告警说明「自愈会断流，二选一：启用看护器或关掉 runtime_heal」，并在看护器在线时打一行 `[boot] 运行时看护器在线`。
探测失败不影响启动。

**运维结论（重要）**：`runtime_heal=true` 与「看护器在线」是**成对**的前提。启用自愈前先确认：

```
Get-ScheduledTask -TaskName trae-runtime-super | Select State   # 必须是 Running
```

### 4.0.90 第四轮复审（修复后）：首启默认改为模板化（2026-12-01）

修完 4.0.89 后立刻做了一轮回归式复审，发现 **1 个真 bug + 1 个长期漂移**：

**① 首启默认与文档/面板不一致（长期漂移）**

`ensureConfig()` 手写了一份 22 键的首启默认，其中 `agent_type` / `default_agent_type` 还是 **`builder`** ——
与 4.0.85 定下的「默认 chat」、面板下拉、`config.example.json`、`docs/CONFIG.md` 全都冲突。
**新部署会直接跑在会卡死的 builder 模式**（实测 builder 在 `DeepSeek-V4-Pro` 上 27 次里有 9 次整轮无任何 tool_calls）。
同时还漏了 `rate_limit_per_min` / `max_concurrent` / `idle_timeout_ms` / `call_format` / `default_model` 等保护项。

现在改为**以 `config.example.json` 为模板**（JSONC，注释与尾逗号由 `stripJsonc` 兜住），只覆盖部署相关值
（随机口令、api_key、workspace_folder），`device_id` / `local_project_id` 交给 `loadConfig` 与首次握手生成。
首启生成 55 个键（原 22 个），`agent_type=chat`、`call_format=fence`、`default_model=DeepSeek-V4-Pro`。

顺带删掉 `port` / `host` 两个**死键**：它们只由环境变量 `PORT` / `HOST` 控制，代码里没有任何地方读 `cfg.port` / `cfg.host`。

**② 模板化过程中自己踩到的 bug（当轮修掉）**

`stripJsonc()` 返回的是**字符串**（只剥注释），写成 `cfg = stripJsonc(...)` 会拿到 3017 个字符当对象用，
`cfg.port = PORT` 静默失败、最后把整份配置存成一个 JSON 字符串 —— 首启直接不可用。正确写法是
`cfg = JSON.parse(stripJsonc(...))`。沙箱实跑（放 `server.cjs` + `lib` + `public` + 示例配置、不建 `data/`）
验证通过后才落地，并加了 14 条回归断言钉住首启产物。

**③ 校验拒绝也进审计（面板「错误汇总」能看到客户端发错什么）**

4.0.89 加的输入校验只写日志（`[validate] 400 …`），`requests.jsonl` 里没有痕迹，客户端来问「为什么 400」时无从查起。
现在每条校验拒绝都写一行审计：`status=error`、`error=validate:<code> @<param>`（例如 `validate:invalid_tools @tools[0]`），
`model` 记录客户端声明的模型名，面板「错误汇总」与「请求日志」都能直接筛出来。

### 4.0.89 第三轮审查的六项收尾：输入校验、配置原子写、工具名清洗、口令脱敏、SSRF 深一层、data 清理（2026-12-01）

第三轮全量审查（并发 / 输入健壮性 / 提示词注入面 / 数据安全）结论：**没有坏掉的功能，但有 6 处该收尾**。

**① 畸形输入不再打成 500（新增 `lib/request-validate.cjs`）**

16 项畸形矩阵实测：2 项打成 500 并把内部 JS 异常回显，1 项返回与真因脱节的 502。现在统一在一处校验：

| 输入 | 以前 | 现在 |
|---|---|---|
| `tools:[null]` | **500** `Cannot read properties of null (reading 'function')` | **400** `invalid_tools` |
| `messages:[…,null]` | **500** `… (reading 'content')` | **400** `invalid_messages` |
| `agent_type:"bogus_mode"` | **502** `send_message 未返回 message_id` | **400** `invalid_agent_type`（列出允许值） |
| `role:"wizard"` | 200（原样透传） | **400** `invalid_role` |
| `content:123` / `content:{…}` | 200（正文被静默丢弃） | **400** `invalid_content` |
| `max_tokens:"abc"` | 200（当 0） | **400** `invalid_max_tokens` |
| `tool_choice:"nonsense"` | 200（静默忽略） | **400** `invalid_tool_choice` |
| `n:2` / `messages:[]` | 400（4.0.88 已修） | 400（逻辑迁进同一模块） |

错误体统一为 `{error:{message,type:"invalid_request_error",code,param}}`，`param` 指到具体字段路径（如 `messages[0].content`）。
`temperature/top_p/stop/response_format/seed/…` 继续宽容接受（上游无对应参数，详见 `docs/CONFIG.md` §2b）。

**② 配置写入原子化 + 损坏自动回退**

`saveConfig`（`server.cjs` 与 `lib/trae.cjs` 两处）改为**写 `.tmp` 再 `rename`**；`loadConfig` 解析失败时**先试 `.bak`**
（恢复成功则继续启动并告警），两者都坏才把坏文件改名 `.corrupt-<时间戳>` 后抛错。
以前是「先备份、再原地覆盖」+「解析失败直接抛」，写一半被杀/断电就会让网关起不来且无法自愈。

**③ 工具名清洗（防提示词注入 / 防清单被伪造）**

工具名原样拼进系统提示词的工具清单：实测 `name:"evil\ncall"` 会让清单多出一行（可伪造工具条目）。
新增 `sanitizeToolName`：去控制字符/反引号、压平空白、截到 64 字符、空名回落 `tool`；三处渲染（full / signature / names-only）统一使用。
**只改「提示词里怎么写」**，`parseCalls` 与 `tool-guard` 的匹配仍按调用方原始名，`read_file` 这类正常名逐字节不变。

**④ 首次启动口令脱敏**

首启自动生成的口令原来整串 `console.log` 到 stdout（启动器若重定向就落盘）。现在只打前 4 位 + 后 2 位，并提示完整值在 `data/config.json`。

**⑤ SSRF 深一层：按 DNS 结果判私网**

`lib/attachments.cjs` 原来只判**主机名字符串**（`127.`/`10.`/`192.168.` 等），`images.example.com` 解析到内网 IP 即可绕过。
现在 `fetch` 之前先 `dns.lookup(host,{all:true})`，任一结果落在私网/环回/链路本地/ULA 就拒；解析失败直接拒（不放任 fetch 自己解析）。

**⑥ 生产 `data/` 调试残留清理**

清掉 11-19~11-21 的 35 个调试文件（login-*.png ×15、photo-*.jpg、tiny-text.png、probe-*.txt 等，约 3 MB）；
保护名单里的运行期文件（config / token-cache / client-secret / requests.jsonl / models-cache / 日志 / attachments）一律不动。

### 4.0.88 第二轮审查的六项收尾：日志降噪、settings 严格化、面板键清单、请求体上限、契约收敛、异常停机（2026-12-01）

第二轮全量审查（客户端兼容面 / 静默失败 / 日志 / 资源 / 运维）结论：没有坏掉的功能，但有 6 处该收尾的地方。

**① 日志降噪：`[aha]` 行数降 ~85%**

实测一条请求平均产生 5~10 行 `[aha]`，其中**两条上游轮询**占了全部 `[aha]` 行的 **87%**：

| 命令 | 实测行数 | 处置 |
|---|---|---|
| `icube.common.getDynamicConfig` | 806 | 进静默表，不再逐条打（每 500 次打一行汇总） |
| `icube.event.getABTestConfigByKey` | 463 | 同上 |
| `...tooling.getConfigurationValue` 等工具类 | ~180 | 保留命令名，`args=` 与答案细节只在 `TRAE2API_AHA_DEBUG=1` 时打 |

保留可观测性：`quietHits % 500 === 0` 时打「轮询命令已静默 N 次」；未知配置键（`→ null（未知键）`）仍然始终记录，
这样新增的平台配置键不会因为降噪而看不见。需要完整细节时 `TRAE2API_AHA_DEBUG=1` 还原旧行为。

**② `/api/settings` 不再静默成功**

以前传错键（例如 `builder_fallback_ms`）返回 `200 {applied: []}`，用户以为改了其实没改。现在：

- 传入白名单以外的键 → **400**，回显 `unknown`（不认识的键）与 `writable`（可写键全表）
- `builder_fallback_ms` 纳入可写（0-600000），并进 `settingsView()`；面板没有对应控件，属「API / 配置文件」档

**③ 面板可改键清单补齐（CONFIG.md §3）**

文档原来只写 8 个键，实际面板能改 **16 个**（`lib/settings-schema.cjs` 那 8 个：`call_format`、`call_position`、
`call_position_retry`、`undeclared_tool_mode`、`undeclared_tool_retries`、`tool_aliases`、`rate_limit_per_min`、`max_concurrent` 全漏了）。
已按「模型与通道 / 工具桥 / 限流与口令 / 仅 API」四组重写，并在 `test-settings-schema.cjs` 加闸门：
**`server.cjs` 的可写键白名单必须全部出现在 CONFIG.md §3**，漏一个就红。

**④ 请求体上限与图片上限对齐，超限改 413**

`readBody` 固定 8MB，而图片上限是 20MB（`TRAE2API_IMAGE_MAX_MB`）：data URL 贴图 >8MB 会在入口被 400 挡掉，
远程 URL 的图却能到 20MB。现在 chat 路由用 `CHAT_BODY_LIMIT = max(8MB, 图片上限 + 4MB)`（默认 24MB），
超限返回 **413**（`payload_too_large`）并说明上限与变量名。

顺带修掉一个真 bug：`readBody` 超限时原来 `req.destroy()` **直接掐断 socket**，客户端只看到「连接被重置」、
根本收不到 413（集成测试里表现为 `fetch failed`）。改成「停止累积 + `req.resume()` 排空」，响应能正常返回。

**⑤ OpenAI 契约收敛：`n>1` 与空 `messages` 直接 400**

| 输入 | 以前 | 现在 |
|---|---|---|
| `n: 2`（Trae 通道只有单候选） | 静默只回 1 个 choice | **400** `unsupported_parameter` |
| `messages: []` / 缺 `messages` | 200 + 一段「请提供具体任务」 | **400** `invalid_messages` |

其它被接受但**不生效**的字段（`temperature`、`top_p`、`stop`、`response_format`、`seed`、`presence_penalty`、
`frequency_penalty`、`logprobs`、`user`、`parallel_tool_calls`）保持宽容接受、不报错——Trae 上游没有这些参数，
其中 `reasoning_effort` 的实测结论见 `docs/REASONING-EFFORT.md`。

**⑥ 未捕获异常改为「记录 + 优雅停机」**

`uncaughtException` 原来只写日志继续跑，Node 的进程状态已不可信。现在记录后触发优雅停机（给在途流补 finish + `[DONE]`），
3 秒兜底 `process.exit(1)`，由看护器/计划任务拉起。
### 4.0.87 覆盖审计后的四项补齐：状态判定抽模块、覆盖闸门、HTTP 集成测试、环境变量反查（2026-12-01）

起因：全量覆盖审计发现「功能面齐了但覆盖不全」——最高频的失败状态零测试、路由层零自动化、
门禁不强制新模块有测试、环境变量只查了一个方向。四项逐条补上，并顺带修掉审计暴露的两个真缺陷。

**P1 状态判定抽成纯函数 `lib/status-map.cjs`（行为不变）**

原来这些判定内联在 `server.cjs` 里，且 `server.cjs` 无法 require（require 会起服务）⇒ 无法单测。现在抽出来：

| 函数 | 作用 | 原位置 |
|---|---|---|
| `diagnoseEmpty({status,errMsg})` | 空结果归因 → `upstream_error` / `upstream_empty` | `server.cjs:185` |
| `statusOfRunAbort({clientGone,abortedForReasoning})` | 中止 → `client_gone` / `reasoning_aborted` / `error` | `server.cjs:856` |
| `isTimeoutStatus` / `timeoutMessage` | 看门狗 → `idle_timeout` / `timeout` + 文案 | `server.cjs:973` |
| `isCompactionPrompt` | 摘要请求识别（跳过截断守卫） | `server.cjs:1014` |
| `isTruncatedCall` | 截断守卫 → `truncated_call` | `server.cjs:1018` |
| `successStatus` | 成功链 → `tool_calls` / `undeclared_tool` / `call_position_violation` / `empty_content` / `truncated_output` / `ok` | 两处三元链 |
| `isAgentOffline` | 上游 agent 未运行 → `agent_offline` | `server.cjs:577` |

新增 `test-status-map.cjs` **59 例**：把生产 journal 1132 条里真实出现过的 12 种 status 全部钉住，
并做三方一致性校验（status-map 产出 ↔ `stream-meta` 词表 ↔ 面板标签），任何一边漏了都会失败。

**P2 覆盖闸门 `test-lib-coverage.cjs`（10 例）**

审计发现 `check-version` 的能力清单是**硬编码**的，新模块可以静默无测试（`lib/attachments.cjs` 就这么漏了）。现在：

- 闸门断言：`lib/` 下每个模块①被至少一个测试引用 ②登记在 `deploy/check-version.cjs` ③被 server 或其它 lib 真正 require ④有 `module.exports`
- 反向断言：测试里 require 的 lib 模块必须真实存在；每个测试文件必须在 README 第 7 节用例表里
- 补上 `test-attachments.cjs` **28 例**：data URL 落盘/去重/mtime 刷新、SSRF 内网拒绝（12 种私网写法）、
  远程抓取（打桩 fetch，不出网）的体积/空响应/非 2xx 分支、`extractImagePaths` 三种写法与失败占位

**P3 首条 HTTP 集成测试 `test-http-integration.cjs`（46 例）**

真的起一个网关子进程（把 `server.cjs` + `lib/` + `public/` 复制到临时目录 + 种模型目录缓存），从两个方向打真实 HTTP：

| 覆盖点 | 断言 |
|---|---|
| `/healthz` | 200 + `ok` + `checks.runtime/workspace/creds` 三项 |
| 静态页 / 404 / `/metrics` | 200 HTML、404、Prometheus 文本 + 回环免密 |
| 非回环鉴权（走本机 LAN IP） | `/metrics` 401（带对 Bearer → 200）、`/v1/models` 401（错 key → 401，对 key → 200）、`/api/*` 401、页面 302 → `/login?next=` |
| 面板登录 | 错口令 401；对口令 200 + `Set-Cookie: t2a=…; HttpOnly; SameSite=Lax`；带 Cookie 可访问 `/api/requests` |
| `/api/shutdown` | 非回环 403（只允许本机） |
| 运行时不可达时的 chat | **200 + SSE**，流里 `upstream_error` 帧 + `[DONE]`，审计 `status=upstream_error`、`agentType=chat` |
| `TRAE2API_FAULT_INJECT=chat` | 500 JSON `internal_error`（流式也一样，因为异常在发头前） |
| `TRAE2API_FAULT_INJECT=stream` | 200 + `internal_error` 帧 + `[DONE]`，审计 `status=internal_error` |

**P3 顺带修掉的两个真缺陷**

1. `lib/trae.cjs` 的 `listModels(force)` 在 RPC **抛错**时没有退回磁盘缓存（代码注释里声明了「失败时退回旧缓存」，但原来只处理「返回空列表」）
   ⇒ 运行时重启的十几秒里 `/v1/models` 直接 500，客户端会以为网关挂了。已修为抛错也回退缓存，集成测试钉住。
2. 审计行不全：`internal_error` / `model_not_found` / `agent_offline` / `client_gone` / `idle_timeout` / `upstream_empty` / `truncated_call` / 非流式成功
   这 8 类记录都缺 `agentType`。已把 `agentType` 的计算前移到 body 解析之后，并在所有这些记录点补齐（只剩「限流 429」不带，因为那时还没解析请求体）。

**P4 文档反查 + 补齐 3 个环境变量**

`tools/verify-docs.cjs` 新增第 7 项：**代码里 `process.env.X` 读的变量必须在文档里出现**（OS 标准变量如 APPDATA/USERPROFILE 走白名单）。
原来只查「文档提到 → 代码里有」，反方向是空的，于是 `TRAE_LOGIN_HEADLESS`（登录是否无头）、`SEVEN_ZIP`（解压用 7z 路径）、
`TRAE_MACHINE_ID`（安装器写入的机器标识）三个可调变量长期没文档。已在 `docs/CONFIG.md` 第 2 节补上。
### 4.0.86 面板请求日志加「模式/兜底」两列与筛选；限流与并发实测；chat 下三项补测（2026-12-01）

**① 面板请求日志：新增两列 + 一个筛选**

之前审计里已经记了 `agentType` / `builderFallback`，但面板看不到、也不能筛。现在：

| 改动 | 位置 |
|---|---|
| 表头加「模式」「兜底」两列（共 12 列，与行单元格数一致） | `public/index.html` |
| 模式列：chat 绿色 / builder 黄色；兜底列：走过 builder→chat 兜底显示「已兜底」 | 同上 |
| 工具栏加「全部模式 / 仅 chat / 仅 builder」下拉 | 同上 |
| `GET /api/requests?agent=chat|builder`（`lib/journal-filter.cjs` 新增 `agent` 过滤，关键字也能命中 agentType） | 服务端 |

**② 限流与并发实测（以前从未真实触发过）**

把阈值临时调低（通过 `POST /api/settings`，测完已恢复 240/min + 8 并发）：

| 场景 | 结果 |
|---|---|
| `rate_limit_per_min=3`，连发 5 个 | **3 个 200 + 2 个 429**，`Retry-After: 43`（窗口剩余），正文「请求过于频繁（rate），请 43 秒后重试」 |
| `max_concurrent=1`，同时发 2 个 | **1 个 200 + 1 个 429**，`Retry-After: 1`，`concurrency` 是**立即拒绝、不排队** |
| 恢复 240/8 后 | 200 正常，4.6s |

两个 429 都落进 journal：`status=error`、`error=ratelimit:rate` / `ratelimit:concurrency`，可用 `?status=error` 直接筛出来。

**③ chat 默认下补测三项**

| 场景 | 结果 |
|---|---|
| 一次回答里 **3 个并行调用**（写文件 + 列目录 + grep） | ✓ 三个都产出：`["write_file","list_files","grep"]`，7.4s，参数合法、正文无泄漏 |
| **长输出**（要求 3000 字） | ✓ 正文 **6840 字**、`completion_tokens=2122`、`finish=stop`、42.9s，未误判成截断 |
| **图片输入**（`image_url` data URI） | 管线 ✓：附件落盘 `data/attachments/7c0cca….png`、提示词注入正常、HTTP 200；但**模型侧读不了图** —— 上游返回 `Current model cannot read image`，模型如实回答「我无法查看这张图片…建议换多模态模型」。属上游能力限制，不是网关问题 |
### 4.0.85 默认 agent 模式切到 `chat`，并跑完默认路径回归（2026-11-30）

**切换**：面板「设置 → agent 模式」改成 chat（`POST /api/settings`，**热生效不重启**），
`data/config.json` 的 `agent_type` 与 `default_agent_type` 都落盘为 `chat`。
需要上游代跑命令时单请求传 `agent_type: "builder"` 覆盖，客户端不用动。

**默认路径回归（DeepSeek-V4-Pro，全部不带 agent_type）8/8 通过**：

| 场景 | 结果 | 耗时 |
|---|---|---|
| 写文件 ×2 | `write_file` ×2，参数合法、正文无泄漏 | 7.5s / 8.5s |
| 读文件 | `read_file` | 6.8s |
| 跑命令 ×2 | `run_command` ×2 | 16.5s / 12.4s |
| 并行两调用 | `write_file` + `list_files`（两个都在） | 16.6s |
| 不该调用（1+1） | 0 个调用，正文「2」 | 6.9s |
| 长参数写入（1500 字） | `write_file` | 26.8s |

审计确认：这 8 条请求在 journal 里全部 `agentType=chat`。

**为什么不担心「只读人格」**：chat 模式的平台提示里确实有 Chat Mode - Read-Only 条款（模型自述原文：「我在只读模式下运行，没有直接修改磁盘文件的权限，
只能通过协议（call 代码块）请求调用方代为执行」），但网关提示词的【指令优先关系】把它引导成「用 CALL 请调用方执行」。
实测写类调用 8/8（含本轮 2 次 + 切换前 6 次）全部正常产出，未出现拒绝。

**已知副作用**：chat 下偶发「自我纠正」正文（实测 1/8 出现一句「抱歉，之前反复触发了无关的技能加载，现已停止…」），
只影响 `content`、不影响 `tool_calls`；`builder_fallback_ms` 在 chat 下自然不触发（配置留着，切回 builder 时仍有效）。
### 4.0.84 查清「builder 为什么会卡死」：只发生在 DeepSeek-V4-Pro + builder，25% 概率；加了空闲兜底（2026-11-30）

**方法**：73 次流式请求（5 个模型 × chat/builder × 读文件/写文件/跑命令），逐请求记录首帧时间、帧数、
思考/正文字符、是否解析出 tool_calls；卡死样本再回到网关日志与 journal 对时间线。

**结论一：chat 稳，builder 的失败是「特定模型 × 特定模式」**

| 模型 | chat | builder |
|---|---|---|
| DeepSeek-V4-Pro | **9/9** 成功，中位 10.1s | **27/36** 成功（**9 次超时**），中位 14.9s |
| Doubao-Seed-Code | 4/4 | 9/9 |
| qwen-3.6-plus | 2/2 | 5/5 |
| glm-5 | 2/2 | 2/2 |
| DeepSeek-V4-Flash | 2/2 | 2/2 |
| 合计 | **19/19，0 超时，中位 9.2s / p90 14.3s** | 45/54，**9 次超时** |

也就是说：builder 不是「普遍会挂」，而是 **DeepSeek-V4-Pro + builder ≈ 25% 卡死**，其他四个模型在 builder 下一次都没挂。

**结论二：卡死的形态是「先出几帧、然后静默」，不是通道断**

| 卡死样本 | 首帧 | 收到帧数 | 思考字符 | 正文 | tool_calls |
|---|---|---|---|---|---|
| 例 1 | 4.9s | 65 | 6659 | 33 | **无** |
| 例 2 | 4.8s | 30 | 3488 | 0 | **无** |
| 例 3 | 4.7s | 4 | 177 | 0 | **无** |
| 例 4 | 4.6s | 10 | 193 | 0 | **无** |

网关侧证据（journal）：这些请求在被客户端断开后仍然跑完，`ms` 达 246–251s、`completion` 只有 185–218；
日志里能看到 builder 会话反复调 `getAutoRunConfig` / `filePathSensitiveOrNot`（上游 agent 在问「能不能自动执行命令」），
随后 70 多秒零事件 —— 它在等一个这条桥上永远不会到来的工具回执。chat 模式不走这条自动执行路径，所以稳定。

**结论三：把 getAutoRunConfig 的应答写得更完整并没有用**

试过回 `{autoRun:false, enableAutoRun:false, autoRunMode:"never", askUserBeforeRun:true, needConfirm:true, allowedCommands:[], deniedCommands:[], maxAutoRunCount:0}`：
改后 Pro+builder+跑命令 仍是 3/6 卡死，与改前（1/4、3/3）没有差别 → **已回滚**，不发布猜测性改动。

**处置：加 `builder_fallback_ms` 空闲兜底（默认 0=关闭，生产开 45000）**

- 只对 `agent_type=builder` 生效：同一轮里静默超过阈值（一个字都不出）就中止该轮，**自动改用 chat 重跑一次**（只兜一次）
- 判定用「空闲时长」而不是「首帧时间」——卡死样本首帧都是 4~6 秒就到了，按首帧判会漏掉
- 实测（Pro+builder+跑命令 6 次）：5 次成功（其中 1 次触发兜底、总共 120s 内完成），1 次仍超时；
  日志可见 `[builder-fallback] builder 模式静默 49755ms（阈值 45000ms，已出 193 字符），中止这一轮`
- 审计新增 `agentType` / `builderFallback` 两个字段，之后在面板「请求日志」里能直接看到哪些请求走了兜底

**建议**：日常用 `chat`（19/19、0 超时）。`builder` 只在确实需要上游代跑命令、并且能接受偶发卡死时用；
开着兜底可以把它从「无限等」压缩成「最多多花一次 chat 的时间」。
### 4.0.83 面板默认模型改 `DeepSeek-V4-Pro`；chat / builder 模式说明按实测重写（2026-11-30）

**默认模型**

| 位置 | 改动 |
|---|---|
| `data/config.json` | `default_model` → `DeepSeek-V4-Pro`（生产已改） |
| `config.example.json` | 同上 |
| 请求回落链 | 以前硬编码 `Doubao-Seed-Code`，现在 `body.model` → `cfg.default_model` → `DeepSeek-V4-Pro`（3 处） |
| `GET /v1/models` | 新增 `is_default`，按**网关配置**标出默认模型（上游自己声明的默认不算数） |

**chat / builder 模式说明（面板文案重写，依据下面的实测）**

同一个模型（DeepSeek-V4-Pro）、同一批工具、同样的提示词，只切 `agent_type`：

| 任务 | `chat` | `builder` |
|---|---|---|
| 读文件（首轮） | read_file CALL 33.0s | read_file CALL 8.9s |
| 读文件（重复 3 轮） | 7.0 / 12.8 / 10.8s，0 次超时 | **180s 超时** / 10.9s / 88.7s |
| 写文件 | write_file CALL 12.7s | write_file CALL 6.9s |
| 执行命令 | run_command CALL 12.8 / 23.0s | **240s 超时** / 13.1s |

结论（也是面板说明的依据）：

- `chat`：上游按对话型 agent 跑，**不自带**写入/终端工具，所有工具都经 CALL 协议交给调用方执行。7 次工具请求 **0 次超时**，7.0–12.8s 出调用。
- `builder`：上游自带写入/终端内置工具，**可能自己执行而不发 CALL，也可能卡住不返回**。实测 5 次里 **2 次超时**（180s / 240s 完全没有帧）；完成时 6.9–88.7s。
  只在确实需要上游代跑命令时用。
- `builder_with_mcp`：与 `builder` 行为相同，仅为兼容保留。

> 更正一条旧说法：README 4.0.x 的配置表曾写「builder 思考更短、重任务更快」，那是早期模型的单次观测；
> 2026-11-30 用 DeepSeek-V4-Pro 重复测下来，builder 的**中位耗时反而更差**（87.9s vs 10.8s），且出现超时，
> 因此不再把 builder 当推荐项。
### 4.0.82 P2 五项：/metrics、include_usage、并行多调用早公告、工具自测页、诊断头收口（2026-11-30）

**④ `GET /metrics`（Prometheus text version=0.0.4）**

覆盖 `up` / `upstream_connected` / `uptime_seconds` / `version_info{version}` / `inflight_requests` /
`requests_total{status}` / `journal_status{status}` / `latency_ms{quantile=0.5,0.9,0.95}`（最近秩法）/
`tool_calls_total` / `tool_retries_total` / `tool_misses_total` / `call_position_{violations,retries,fixed}_total` /
`undeclared_tool_{calls,retries,fixed}_total` / `reasoning_aborts_total` / `empty_content_total` / `client_gone_total` /
`{prompt,completion,cached}_tokens_total`。渲染在 `lib/metrics.cjs`（纯函数），HELP/TYPE 同名只输出一次。
鉴权：回环免密或 Bearer key，否则 401。实测回环 200 / 5458 字节，`172.16.0.59` 无 key 401、带 key 200。

**⑤ `stream_options.include_usage`**：流式在 `[DONE]` 前多发一帧 `choices: []` + `usage`。
实测 `include_usage=true` 出 2 帧带 usage（finish 帧 + 专用帧），`false` 保持原样（不破坏老客户端）。

**⑥ 并行多调用的早公告**：原来只有一个 `earlyCall`，一次请求里第 2、3 个调用要等流尾。现在 `earlyCalls` 数组 +
`announceCall()`（index 递增、同名去重、最多 4 个、未声明不公告）；进入工具模式后仍用 8KB 滚动缓冲继续扫后续调用；
流尾按位置/名字复用早公告 id。实测一次两调用：公告 `index=0 write_file @6088ms`、`index=1 list_files @6316ms`，最终参数 42/17 字节。

**⑦ 面板「工具自测」页**：新标签页填模型 / 形态 / max_tokens / 工具 JSON / 提示词，点一次看结果（调用列表、参数是否合法、
正文是否泄漏 CALL、耗时、finish、tokens）。服务端 `POST /api/tooltest` 用配置里的 key **回环调自己的 /v1**，走真实链路，
浏览器拿不到内部 key。实测 fence 9.1s / raw 6.6s 均 `calls=["write_file"]`、参数合法、无泄漏；面板点击实测 17.9s 表格正常。

**⑧ `X-Call-Format` 收口**：该诊断头默认**只对本机回环生效**，LAN 客户端即使拿到 api_key 也不能按请求切换提示词形态；
需要远端调试时在 `data/config.json` 写 `"allow_call_format_header": true`。实测（让模型自述收到的格式要求）：

| 请求 | 模型回答 | 判定 |
|---|---|---|
| 回环 + `X-Call-Format: raw` | raw | 头生效 ✓ |
| 回环 + `X-Call-Format: fence` | fence | 头生效 ✓ |
| LAN 172.16.0.59 + `X-Call-Format: raw` | fence | 头被忽略 ✓ |
| LAN 不带头 | fence | 用配置默认 ✓ |

### 4.0.81 P1 三项：异常不再让客户端挂住、面板可见回灌计数、请求日志可筛可分页（2026-11-30）

**① 请求处理异常会让客户端无限挂住（真 bug，已修）**

`handleChat` 原来只有 `try/finally` 没有 `catch`，异常上升成 `unhandledRejection` 只写一行日志，HTTP 连接一直挂着 ——
2026-11-29 那次 `callFormat` TDZ 崩溃，客户端只能等自己 120 秒超时。现在按「有没有开始发响应」分两种收尾（`lib/error-respond.cjs`）：

| 阶段 | 收尾方式 |
|---|---|
| 还没发头 | `500` + `{"error":{"type":"internal_error"}}`，带 `X-Trae2api-Error: internal` |
| 流式已开始 | SSE 补一帧 `data: {"error":…}` + `data: [DONE]` |
| 已结束 / 已断开 | 跳过 |

同时记 `status=internal_error` 审计（`kind` 按实际 sse/json）。实测（`TRAE2API_FAULT_INJECT=chat|stream`，独立实例 18791）：
非流式 **HTTP 500 / 14ms**（修复前挂到客户端超时）；流式 **HTTP 200 + error 帧 + [DONE] / 11ms**。

**② 面板总览补 6 个计数**：CALL 位置违规、位置违规已纠正、未声明工具调用、未声明已纠正、思考掐断、客户端断开
（数据早就在 `stats` 里，面板之前只显示 `toolRetries`）。

**③ 请求日志可筛可分页**：原来只有「最近 N 条 + 状态筛选」，且服务端先截最后 N 条再过滤（更早的命中会静默丢失）。现在
`GET /api/requests` 支持 `status / q / kind / model / call / offset / limit`，**先整份筛选再分页**，返回 `{rows, matched, total, offset, limit}`；
面板加关键字框、上一页/下一页、命中数提示。状态档位语义：`error` = 仅 err 级、`fail` = err + warn、`warn` = 仅警告、`tool` = 仅工具调用。
实测（生产 500 条）：`q=write_file` → 48；`status=error` → 48；`fail` → 64；`warn` → 16；分页正常。

### 4.0.80 面板可直接改「工具调用与限流」；32 工具签名档 A/B 复核（2026-11-30）

**面板（设置页新增整行卡片，三列自适应）**

这 8 个键原先只能手改 `data/config.json` 再重启，现在面板里改、**保存即热生效**：

| 键 | 控件 | 说明 |
|---|---|---|
| `call_format` | 下拉 fence / raw | 调用形态，默认 fence |
| `call_position` | 下拉 line-start / anywhere | 位置约束，默认只认行首 |
| `call_position_retry` | 数字 0-3 | 位置违规回灌次数 |
| `undeclared_tool_mode` | 下拉 feedback / strip / passthrough | 未声明工具处置 |
| `undeclared_tool_retries` | 数字 0-3 | 未声明回灌次数 |
| `rate_limit_per_min` | 数字 0-10000 | 每分钟请求上限，0 = 不限 |
| `max_concurrent` | 数字 0-64 | 全局并发上限，0 = 不限 |
| `tool_aliases` | 文本域（JSON） | 模型写的名字 → 真实工具名 |

排版：新卡片 `.card wide` 占满整行 + 卡内 `.grid3` 三列（≤980px 两列、≤620px 一列），别名文本域跨整行；
1280px 视口实测卡片 1236px、三列各 387px、无横向溢出。顺带修掉「模型与通道」卡片里多出的一个 `</div>`
（原来「工作区目录」被挤到卡片外面）。校验在 `lib/settings-schema.cjs`（纯函数）：枚举归一、数字范围、
别名 JSON ≤100 条且键值 ≤64 字符；非法值返回 400 并指明字段，且不写进配置。

**32 工具（签名档）下的复核**：把 `tool_block_budget` 临时降到 6000 逼出签名档
（实测 `lastToolBlock={"mode":"signature","chars":2273,"toolCount":32}`），6 个任务 × 2 形态：
两形态都是 **6/6 命中、参数合法 JSON、正文零泄漏**；延迟差异属单样本噪声。测完已恢复 24000。

### 4.0.79 默认 `call_format` 切到 `fence`，提示词随形态切换（2026-11-30）

A/B 结论是 `fence` 在长参数任务上快一倍（首调用中位 7.8s vs 52.4s，端到端 36.8s vs 70.9s），
根因是**模型思考量**差一个数量级（reasoning 47~487 vs 2955~4041 tokens），于是把默认改成 `fence`：

| 位置 | 改动 |
|---|---|
| `server.cjs` | 默认值 `fence`；`data/config.json` 里写 `"call_format": "raw"` 可随时回退 |
| `config.example.json` / `CONFIG.md` / `README §6` / `AI-DEPLOY` | 默认值同步改 `fence` |

提示词里与形态相关的 5 处不再自相矛盾（原先 fence 模式下还写着「写一行 CALL」）：
【通道事实】改成「写一个 ```call 代码块」；「也就是说…不写出这行文本」→「…不写出这个块」；
「参数也可以包在 ```json 代码块里」→ fence 下「不要再套一层」；「不需要调用工具时不要输出任何 CALL」→「不要输出任何调用代码块」；
【一条底线】fence 下改成「先写 ```call 块」。
### 4.0.78 `call_format`：代码块包住调用 vs 裸 CALL 行（A/B 实测，2026-11-29）

同一套工具、同一个模型（Doubao-Seed-Code）、同一批任务，只切换 CALL 形态，各跑一遍：

| 任务 | `raw`（裸 CALL 行，现状） | `fence`（````call` 代码块） |
|---|---|---|
| 写一个文件（短参数） | ✅ 6.7s | ✅ 7.5s |
| 依赖场景（先列目录再读） | ✅ 6.8s | ✅ 6.8s |
| 并行写两个文件 | ✅ 10.9s（2 个调用） | ✅ 8.9s（2 个调用） |
| 不该调用（1+1 等于几） | ✅ 不调用 5.4s | ✅ 不调用 10.8s |
| **长参数（约 1500 字写入）** | ✅ **73.0s** | ✅ **40.8s** |
| 三个工具里选对 | ✅ 8.7s | ✅ 4.9s |

正确率两边相同：**6/6 期望命中、参数全部是合法 JSON、正文零泄漏**（表格里的秒数是端到端耗时）。

**长参数任务是唯一明显分化的场景**，单独重复测了 4 轮：

| | 首调用出现 | 端到端 |
|---|---|---|
| `raw` | 47.8 / 52.4 / 53.6 / 57.3 s（中位 **52.4s**） | 70.9 / 72.8 / 73.0 / 78.9 s（中位 **70.9s**） |
| `fence` | 4.9 / 5.9 / 7.8 / 11.9 s（中位 **7.8s**） | 32.8 / 34.8 / 36.8 / 40.1 s（中位 **36.8s**） |

原因：`fence` 里工具名在代码块**第一行**就出现，网关能立刻早公告；`raw` 下模型要先想清楚再吐那行 `CALL 名 {巨长参数}`，
名字出现得晚（首调用 52s），客户端这段时间只能看到保活空帧。

**跨模型复核**：换 DeepSeek-V4-Flash 用 `fence` 跑单调用（4.8s）与并行双调用（18.8s），参数同样合法、无泄漏，说明不是 Doubao 专属行为。

**提示词成本**：两种形态的注入文本都是 **1926 字符**（`fence` 多 5 行），对预算没有实质影响。

**结论：默认已切到 `fence`**（4.0.79）。两套都保留，一行配置即可切回：

```json
"call_format": "fence"    // 默认：```call 代码块包住 <工具名> <参数JSON>
"call_format": "raw"      // 回退：裸 CALL 一行
```

诊断/A-B 可用请求头 `X-Call-Format: raw|fence` 按请求覆盖（优先级高于配置）。

**解析侧的差异**（这也是 `fence` 更稳的原因）：

- `fence` 用括号配平界定参数结束，参数里出现 ``` 或嵌套代码块也不会切错；`raw` 靠「行首 + 括号配平」猜，
  长参数被截断时要靠截断守卫兜底。
- 本次在 A/B 中真的踩到过一次：某轮 `fence` 参数里含 ```，旧实现按「下一个围栏」切分导致调用丢失，
  已改成「先配平 JSON，再找收尾围栏」；同时补了 `hasUnterminatedFenceCall()`，代码块里的参数没闭合会判 `truncated_call`（502）而不是静默返回空调用。
### 4.0.77 CALL 位置硬化：必须第一行，流式与解析共用同一判定（2026-11-29）

**起因**：复审发现「流式只认行首、解析认任意位置」两边宽严不一致 —— 模型把 CALL 写在句子里时，
正文会把 `CALL get_weather {...}` 原样流给客户端，同时又产出 `tool_calls`（复刻两段逻辑实测复现）。

**A. 提示词硬化**（`lib/tools-bridge.cjs`）

```diff
- CALL 要单独成行，可以写在正文之后，但不要夹在句子里、不要加编号或列表符号。
+ CALL 必须是回答的第一行（顶格，前面不接任何文字、标题、编号或列表符号）。需要说明时，先写 CALL，再空一行写正文。
+ 千万不要把 CALL 夹在句子里：网关只认行首的 CALL，写在句中的调用会被直接丢掉，工具不会执行。
```

原先那句「可以写在正文之后」其实在鼓励较差的写法——实测第一行 **12/12**、正文末尾只有 **7/8**（长回答被截断时末尾 CALL 直接丢）。

**B. 解析与流式共用同一判定**

- `lib/call-parse.cjs` 新增 `LINE_START_CALL_RE` 与 `isLineStartCall()`，**流式扫描改用这一个正则**（不再各自维护）
- `parseCalls(text, { position })`：默认 `line-start`，句中 CALL 进 `violations` 并从正文里剔除；`anywhere` 保留旧行为
- 新增 `call_position`（默认 `line-start`）与 `call_position_retry`（默认 1）：句中 CALL 会**回灌一次**让模型重写成第一行
- 仍不改正 → 按正文返回，审计记 `status=call_position_violation` 与 `callPositionViolation:[名字]`；面板标签「CALL 不在行首」（warn）
- 统计：`stats.callPositionViolations / callPositionRetries / callPositionFixed`

**C. 流式扣留：句中 CALL 不再作为正文流出**（`lib/stream-call.cjs`，新增）

光改解析还不够——正文是边生成边发出的，句中 CALL 在解析之前就已经流到客户端了（生产实测：
客户端同时看到 `好的，我马上写，CALL write_file {...}` 和随后的 `tool_calls`）。所以流式侧也要扣：

| 情形 | 行为 |
|---|---|
| 缓冲区无 CALL | 老规矩：扣住尾部 12 字符，其余立即发出 |
| CALL 后紧跟工具名 + `{`/`[` | 判定为调用：CALL 之前正常发出，**CALL 之后整段扣住**（交解析层） |
| CALL 后还没出现 JSON 且本行未结束 | 待定：继续扣，最多 400 字符就放行（防长段落卡流） |
| CALL 后到行尾都没有 JSON | 判定为正文提到「CALL」这个词 → 正常放行 |
| 流结束 flush | 尾部若含完整 CALL 片段，直接剔除，绝不发裸 CALL |

**生产实测**（强制模型把 CALL 写在同一行）：

```
正文长度=8  正文含 CALL=false  正文="好的，我马上写，"   tool_calls=["write_file"]
journal：status=tool_calls；另一条 status=call_position_violation, callPositionViolation=[write_file]
stats：callPositionViolations=2  callPositionRetries=1  callPositionFixed=1
```

**顺带补的审计缺口**：非流式（`json`）请求的 `recordRequest` 以前只写 `status=ok`，漏了 `undeclared` 与位置违规字段——现在两条路径一致。

**验证**：`test-call-position.cjs` 36 例（行首/缩进/Tab/CRLF/句中/代码块/多个 CALL/混合场景/anywhere 兼容/回灌文案）；
全量单测 27 文件 500 例全过。

**关于「思考里的 CALL」**：不会匹配。上游把思考与正文分成两个回调（`lib/trae.cjs` 的 `onThinking` / `onContent`），
网关只把 `onContent` 送进 `holdBuf` 扫描与 `parseCalls()`，思考只作为 `delta.reasoning_content` 发给客户端；
`parseCalls(out.reason)` 这类调用在全仓库不存在。
### 4.0.76 第二遍代码复审：死代码清理、流式异常补 `[DONE]`、鉴权复核（2026-11-26）

**复审方法**：先静态查「定义了没人用」的符号（上一轮 `loadJournal()` 就是这么漏的），再实测鉴权矩阵与流式收尾。

**清掉的死代码（5 处）**

| 位置 | 情况 |
|---|---|
| `lib/aiserver-client.cjs` | **整个模块没人 require**（README 说「用于诊断/登录辅助」，实际登录走 `trae-login.cjs` + `cdp.cjs`）→ 删除，文件树同步 |
| `lib/workspace-check.cjs` 的 `_legacyExtractDeclared_unused` | 名字就写着 unused，全仓库只有定义处 → 删除 |
| `server.cjs` 导入 `STATUS` | 导入了没用 → 换成真正要用的 `shouldPing` |
| `handleModels` 的四个别名字段 | 与 `lib/caps.cjs` 的 `modelAliasFields()` 重复实现 → 改用 `...modelAliasFields(cap)` |
| 心跳里的 `pingTick % 15` | 与 `lib/stream-meta.cjs` 的 `shouldPing()` 重复 → 改用它 |

**补一处流式收尾漏洞**：`handleChatInner` 的 `catch` 分支（流已开始后抛异常）只发了 error 帧就 `res.end()`，
**没发 `[DONE]`**，客户端会报「stream ended without finish」并可能原样重试。现在所有流式错误路径都先补 `[DONE]`。

**登录失败表纳入定期清理**：`LOGIN_FAILS` 原来只在新失败时覆盖旧记录，唯一 IP 会一直留在 Map 里；
现在跟 `SESSIONS` 一起每 10 分钟清理过期条目。

**鉴权矩阵实测**（本机回环 vs 局域网 IP，生产 172.16.0.59:18790）

| 请求 | 回环 127.0.0.1 | LAN IP |
|---|---|---|
| `GET /v1/models` 无 key | 200（回环免密，设计如此） | **401** |
| `GET /v1/models` 错误 key | 200（同上） | **401** |
| `GET /v1/models` 正确 key | 200 | 200 |
| `POST /v1/chat/completions` 无 key | 200（回环） | **401** |
| `GET /api/status`、`/api/requests` 无会话 | 200（回环） | **401** |
| `GET /healthz` | 200 | 200（监控用，故意开放） |

结论：远程访问的鉴权是成立的；「本机免密」是既定设计（README 已写明），不是漏洞——但也意味着**同机的任何进程都能免密调用**。

**新增守卫 `test-no-dead-code.cjs`（4 例）**：①`server.cjs` 导入的名字必须被用到；②顶层函数必须被引用；
③`lib` 导出必须被非测试代码用到（常量豁免，只被测试用的需登记理由）；④`lib/*.cjs` 模块本身必须被 require。
### 4.0.75 P4 收尾：静默 catch 闸门、Cookie Secure、自检补项、Linux 分支说明（2026-11-26）

**P4-13 静默 catch 加闸门**

全仓库曾有 **101 处空 `catch {}`**（`server.cjs` 19、`lib/aha.cjs` 18、`lib/creds.cjs` 13……）。逐个改造既费时又容易在容错路径上引入新崩溃，
所以改成**棘轮（ratchet）**：`test-silent-catch.cjs` 把每个文件的「空 catch 数 / 未注解数」钉在 `tools/silent-catch-baseline.json` 里，
**新增一处就失败**；确实要静默的必须写 `catch (e) { /* 有意静默：原因 */ }` 并在同一次提交里调高基线。

同时把 3 处「吞掉真故障」的静默改成留痕：

| 位置 | 以前 | 现在 |
|---|---|---|
| 工具块参数读取（`data/config.json`） | 读失败静默用默认值 | 记 `[config] 读取工具块参数失败，按默认值继续: …` |
| `healthSnapshot()` 的 `creds.status()` | 静默返回 `{}`（`/healthz` 少一项检查） | 记 `[health] creds.status() 失败: …` |
| 日志轮转 | 磁盘满/权限问题完全无声 | 首次失败提示一次 `[log] 轮转失败（只提示一次）: …` |

**P4-14 会话 Cookie 按协议加 `Secure`**

新增 `lib/cookie.cjs`：`isSecureRequest()`（认 `req.socket.encrypted` 与 `X-Forwarded-Proto`）决定是否加 `Secure`。
局域网 HTTP 部署行为不变，反向代理到 HTTPS 时自动加 `Secure`（此前一律没有，等于在 HTTPS 下少了一层保护）。

**P4-15 `check-version` 补 6 项**

`cookie.secure`（`lib/cookie.cjs`）、`config.limitKeys`、`config.toolAliasKeys`、`panel.newStatus`（面板标签含 `undeclared_tool`）、
`test.silentCatch`、`test.cookie`。自检从 67 → **73 项**。

**P4-16 Linux 支持在 `feat/linux` 分支**

systemd 单元、平台路径归一化、zmq addon 候选顺序只在 `feat/linux`；`main` 保持 Windows 形态，不混入 Linux 文件。
需要 Linux 部署时用该分支（README §7 的 `test-platform-paths.cjs` 也在那条分支上）。

**新增测试 24 例**：`test-cookie.cjs` 21 例（协议判定、属性拼装、登录/登出一致性）、`test-silent-catch.cjs` 3 例（棘轮闸门）。
### 4.0.74 P1 全修 + 限流/会话清理 + 可观测性测试（2026-11-26）

按代码审查清单修完 **P1 全部 5 项**、**P2 的 #9/#10**，并补齐 **P3 测试**。

**P1-1 面板状态标签补全**（`public/index.html`）

`STATUS_LABEL` 增加 `undeclared_tool`（未声明工具，warn）、`truncated_output`（打满输出上限，warn）、`agent_offline`（运行时离线，err）、
`truncated_call`（CALL 被截断，err）、`client_gone`（客户端已断开，warn）；删掉代码里早已不存在的 `truncated`。
此前这些状态会显示成英文原名并统一套红色。

**P1-2 错误汇总覆盖所有失败**（`server.cjs`）

`/api/errors` 以前只统计 `status==="error"`，于是 `idle_timeout / undeclared_tool / empty_content / truncated_output / upstream_timeout / truncated_call` 全看不见。
现在按 `lib/stream-meta.cjs` 的 `levelOf()` 聚合**所有非正常状态**，并给每条带 `level`（err/warn）与 `status`；面板错误表新增「等级」列。
`/api/requests?status=` 也扩展了：`error`（任何 err 级）/ `fail`（任何失败含 warn）/ `warn` / `tool` / 精确状态名。

**P1-3 客户端断开立刻中止上游**（`server.cjs`）

以前 `res.on("close")` 只把连接从 `activeStreams` 里删掉，上游继续生成（长思考/长输出能白烧几分钟并占账号池）。
现在断开即 `abort` 当前上游请求，`status=client_gone` 记入审计，并跳过后续的回灌/纠偏重试。

**P1-4 全局异常兜底**（`server.cjs`）

补 `process.on("unhandledRejection" / "uncaughtException")`：记 `[fatal]` 日志后继续运行。
以前一个漏 catch 的异步异常会直接把进程带走，在途请求全断（只能靠看护器拉起）。

**P1-5 日志与请求记录轮转**

`trae2api.log` 超过 `TRAE2API_LOG_MAX_MB`（默认 10MB）滚成 `.1`；`requests.jsonl` 超过 5MB 滚成 `.1`。
以前两者都只追加，实测已分别长到 6.12 MB / 0.28 MB。

**P2-9 面板会话过期清理**：每 10 分钟扫一次 `SESSIONS`，删掉过期 token（以前只在被访问/登出时删）。

**P2-10 `/v1` 限流**：新增 `rate_limit_per_min`（按 Bearer/IP 每分钟上限）与 `max_concurrent`（全局在飞上限），
超限返回 `429` + `Retry-After` 并记审计。两档默认 `0`（不限），生产设为 **240/min、并发 8**。

**顺手抓到的第 6 个 P1 级缺陷：`loadJournal()` 定义了却从没被调用**

`data/requests.jsonl` 一直在写，但**启动时从不回读**，所以每次重启面板「请求日志 / 错误汇总」都是空的
（实测重启后 `/api/requests` 返回 `total:0`，而磁盘上有 938 行有效记录）。补上 `loadJournal()` 调用后
重启即恢复：`total=500`（内存环上限），`?status=error` 16 条、`fail` 29 条、`warn` 13 条。

**顺带让参数在网关上可见**：`/api/status` 的 `config` 段新增 `undeclared_tool_mode`、`undeclared_tool_retries`、
`rate_limit_per_min`、`max_concurrent`、`stream_keepalive_ms`、`idle_timeout_ms`、`reasoning_abort_chars` 七项，
不用再翻 `data/config.json` 才知道当前生效值。

**P3 新增测试（45 例）**

| 文件 | 用例 | 覆盖 |
|---|---|---|
| `test-panel-tables.cjs` | 10 | 面板表头列数 == 行内单元格数；**代码里写出的每个 status 都要有面板标签**且级别一致 |
| `test-caps.cjs` | 16 | 容量覆盖优先级、三个别名一致性、`capHit` 只在「恰好等于」时成立 |
| `test-keepalive.cjs` | 21 | 空帧保活阈值判定（含 12.9s 静默的真实场景）、SSE 注释兜底、状态词表与失败级别 |
| `test-ratelimit.cjs` | 18 | 每分钟窗口、并发上限、release、配置热切换、非法配置降级 |

**顺带的重构**（为可测性，行为不变）：容量口径移到 `lib/caps.cjs`，保活判定与状态词表移到 `lib/stream-meta.cjs`，
限流器在 `lib/ratelimit.cjs`，`server.cjs` 只做接线。
### 4.0.73 未声明的工具调用回灌给上游（A4 落地，2026-11-26）

**问题**：模型在正文里手写 `CALL <名字> {json}`，网关以前**不和请求的 `tools` 比对**就直接转成 `tool_calls`。
实测过请求只声明 `write_file`、模型却写 `CALL get_weather`，客户端收到一个自己没声明的工具（轻则报错，重则误执行）。

**做法**（用户选定）：不要静默丢弃，而是**把「这个名字不合法」当成一次失败的调用回灌给上游**，让模型在同一轮里自己改。
网关是无状态代理，所以「回灌」在本链路上等于**内部再发一次上游请求**（客户端看不到这次失败）。

```
第 1 轮  上游 → 网关：CALL get_weather {"city":"北京"}
         网关判定：get_weather ∉ {write_file}
第 2 轮  网关 → 上游：原 prompt ＋「你调的名字不在已声明列表里，二选一：换个已声明的工具，或用正文回答」
         上游 → 网关：CALL write_file {...}        ← 自愈
最终     网关 → 客户端：只发这一个合法 tool_call
```

| 键 | 默认 | 说明 |
|---|---|---|
| `undeclared_tool_mode` | `feedback` | `feedback` 回灌自愈 / `strip` 丢弃 / `passthrough` 旧行为 |
| `undeclared_tool_retries` | `1` | 回灌次数上限 |
| `tool_aliases` | `{}` | 模型自造名 → 已声明名（先别名再判未声明） |

**匹配顺序**：完全相等 → 忽略大小写与下划线（`WRITE_FILE` / `writefile` / `read-file` 都算命中）→ `tool_aliases` → 才判未声明。

**几个关键细节**

- **不再复述工具清单**：工具说明本来就在本轮 prompt 里，回灌文案只点名「你写的这个名字不合法」，省 token 也避免两份清单打架。
- **早公告只发已声明名字**：否则客户端先收到非法工具名，回灌后又拿不到对应 id，会把两轮拼在一起。
- **回灌不叠加**：只在「没有早公告过」时回灌，避免与 `tool_choice=required` 的纠偏重试叠加成 2×2 次上游调用。
- **失败兜底**：回灌后仍无合法调用 → 把非法 CALL 行（含多行 JSON 参数）从正文里剔掉，按正文返回，审计记 `status=undeclared_tool`、`undeclared:["get_weather"]`。
- **统计**：`/api/status` 的 `stats` 增 `undeclaredCalls` / `undeclaredRetries` / `undeclaredFixed`，能直接看出这机制救回多少。

**验证**：`test-tool-whitelist.cjs` 28/28（归一化、别名、分流、回灌文案、正文剔除、多行参数）；
声明 `write_file` 却要求查天气时，客户端收到的**不是** `get_weather`；正常写文件流程仍然 `tool_calls`。
### 4.0.72 自检补强：check-version 覆盖新功能、/healthz 三项自检、断链立即失败（2026-11-25）

代码审查（「还剩下什么没做」）确认的三个缺口，本轮全部修掉；A4（未声明工具名拦截）只出方案未动代码。

**1. `check-version` 补 12 项**（原 43 项）

此前它完全不知道 4.0.60–4.0.71 加过什么，部署目录里跑一遍会报「全具备」——属于**假信心**。新增：

| 新项 | 检查内容 |
|---|---|
| `toolcall.early` | 工具调用早公告（`earlyCall`） |
| `stream.keepalive` | 空帧保活（`stream_keepalive_ms`） |
| `idle.timeoutCfg` | 空闲看门狗可配（`idle_timeout_ms`） |
| `cap.lengthMark` | 打满上限标 `length`（`capHit`） |
| `models.capacity` | 容量覆盖（`modelCapacity`） |
| `models.aliasFields` | 兼容别名（`max_input_tokens` 等） |
| `config.jsonc` | 配置 JSONC 容错（`stripJsonc`） |
| `health.checks` | `/healthz` 三项自检（`computeChecks`） |
| `test.configJsonc` / `docs.config` / `tools.verifyDocs` | 配置测试 / 配置文档 / 文档校对工具 |

现在自检共 **54 项**，仓库根跑 `node deploy/check-version.cjs --dir .` → `合计 54 项：具备 54，缺 0`。
（同一份脚本此前在生产目录只认 35 项，说明那份部署连自检脚本本身都是旧的——已随本轮一起更新。）

**2. `/healthz` 增加 `checks`（`lib/health.cjs`）**

`ok` 仍只表示「网关进程在跑」，新增三项结构化自检，让外部监控能直接区分**运行时没起 / 工作区没了 / 凭据失效**。
判定抽成纯函数 `computeChecks()`，由 `test-health-drop.cjs` 覆盖 18 例（14 种自检组合 + 4 项断链行为）（全绿、无 socket、死 socket、未配工作区、目录不存在、不可写、无凭据、有凭据但续期报错、空输入等）。

**3. 断链时立刻让在飞 RPC 失败（`lib/aha.cjs`）**

`_dropConnection()` 原来只关 socket、清 `connected`，`pending` 表里的请求要各自等满 RPC 超时才报错（表现为「卡住」）。
现在会遍历 `pending` 逐个 `clearTimeout` + `reject`，并记一行 `[aha] 已让 N 个在飞 RPC 立即失败`。

**验证**：`test-health-drop.cjs` 18/18；全量单测 19 文件 349 例全过；`check-version` 54 项全具备；
`tools/verify-docs.cjs` 6/6；生产部署后 `/healthz` 返回 `checks.runtime/workspace/creds` 三项且全绿。
### 4.0.71 文档全面对齐代码 + 修配置模板的隐形坑（2026-11-25）

用户要求「README 和别的部署帮助文档全部更新一遍」。本轮以代码为准逐条校对，改了三类东西。

**1. 新增配置权威文档**

| 文件 | 内容 |
|---|---|
| `docs/CONFIG.md`（新） | 50 个配置键 + 17 个环境变量 + 生效方式 + 面板可改子集 + 校对脚本 |

**2. 修掉一个「照着示例配却不生效」的隐形坑**

`config.example.json` 带 `//` 注释与尾逗号（JSONC 风格），而 `loadConfig()` 只做 `JSON.parse`，
**解析失败会被静默吞掉**、直接用默认值——表现成「我明明配了口令/容量，网关却当没配」。

- `lib/trae.cjs` 新增 `stripJsonc()`：严格 JSON 失败后剥注释/尾逗号重试，**两次都失败就抛出明确报错**（不再静默）；
- `config.example.json` 补全到 45 个键（含 4 张容量覆盖表、`idle_timeout_ms`、`stream_keepalive_ms`、自愈参数等）；
- 新增 `test-config-jsonc.cjs`（14 例）：行/块注释、尾逗号、字符串内 `//` 不误删、坏 JSON 仍抛错、示例文件完整性。

**3. 文档口径全面校正**

| 文档 | 改动 |
|---|---|
| `README.md` | 第 1 节目录树补齐 8 个 lib 模块与 4 个 deploy 脚本、新增 `docs/CONFIG.md`；第 5 节补 `/v1/models` 字段表（含三种别名）与 4 个漏写路由（`/api/heal`、`/login.html` 等）；第 6 节改指向 CONFIG.md 并补容量四键/流式三键；第 7 节改成 18 个测试文件、328 用例的实测表；第 8 节新增 4 条排障（客户端 idle timeout、静默看着像卡死、`finish_reason=length`、只思考无正文）；修正键名写错（`tool_instruction_style` → `instruction_style`）；`supervise.ps1` 三处改注「已从仓库移除」 |
| `docs/AI-DEPLOY.md` | 头部版本日期；第 4 节配置表补 12 个新键并标注「改完需重启」；环境变量补 8 个；第 5 节故障表新增 5 行（idle timeout / 静默 / length / empty_content / 116000 回潮）；第 9 节新增 4.0.60–4.0.70 变更表 |
| `docs/MODEL-MAPPING.md` | 新增第 11 节「目录值 vs 官方值」：说明上游 116000/100000/16000 三值不可信、网关按官方值下发哪些字段 |
| `docs/REASONING-EFFORT.md` | 新增第 5 节「思考算在输出预算里」（含 Pro 134,997 / 其它精确 16,000 的实测）；`reasoning_abort_chars` 标注当前为 0（关闭） |
| `docs/REVIEW.md` | 新增第 6 节「2026-11-25 复核补充」：S5（我引入的 TDZ 崩溃）、S6（capHit 误标）、M8（注释心跳无效）、M9（600 s 硬编码）、M10（面板排版）、L7（README 重复段落）、L8（版本号重复） |
| 版本号 | README 里三处历史重号（`4.0.44/45/46` 各出现两次、内容不同）第二处改为 `4.0.44b/45b/46b` |

**4. 新增可复跑的校对工具**

`node tools/verify-docs.cjs` —— 六项硬检查（全部通过才退出码 0）：

```
✓ CONFIG.md 声明的 41 个配置键，代码里全部读取
✓ 文档提到的 17 个环境变量，代码里全部出现
✓ 文档提到的 19 个路由，代码里全部注册
✓ 文档引用的仓库文件都存在（运行期/已删除/其他分支的单独归类）
✓ README 第 7 节：18 个测试文件、328 个用例，逐行与实际一致
✓ 文档正文没有过期键（版本历史里的历史键允许保留）
```

**验证**：`test-config-jsonc.cjs` 14/14；`tools/verify-docs.cjs` 6/6；全量单测 18 文件 328 例全过；
生产已部署 `lib/trae.cjs`（JSONC 容错）并重启，`healthz` `connected:true`。

### 4.0.70 修面板排版：模型表撑出卡片并压到相邻卡片（2026-11-25）

4.0.69 给「模型（实时目录）」加了容量列后，表格比所在栅格单元还宽（`th, td { white-space:nowrap }`，不换行），表格直接溢出卡片、压到右边的「接入信息」上。

**修法**

| 改动 | 说明 |
|---|---|
| 模型卡片改为整行 | `<div class="card" style="grid-column:1/-1">`，独占一整行，不再和「接入信息」并排 |
| 表格外套横向滚动 | `<div style="overflow-x:auto">`，窄屏时只出滚动条，不溢出卡片 |
| 列减为 8 列 | 去掉与「上下文（输入）」同值的「输入预算」列（`prompt_max_tokens` 移到表下说明里） |
| 备注列允许换行 | `class="wrap"` + `max-width:320px`，长备注在单元格内折行 |
| 容量改成简写 | `1M / 128K / 256K / 200K / 16K / 250.1K`，完整 token 数放到 `title`（悬停可见），不再把表格撑爆 |

**格式化规则**（`capText`）

```
1048576 → 1M      131072 → 128K     262144 → 256K
204800  → 200K    16000  → 16K      256144 → 250.1K      0/null → —
```

**验证**：`test-panel-escape.cjs` 10/10 通过；浏览器实测（`http://36.138.189.24:18790/`）模型表独占一行、无溢出，11 个模型的上下文/输出/备注均正常显示。

修复后截图：`D:/Users/Administrator/Documents/deepseek-harness/work/trae2api-panel-after-fix.png`

### 4.0.69 面板显示容量参数 + /v1/models 补兼容别名（客户端「获取可用模型」自动填入）（2026-11-25）

用户要求：网关面板上也要显示这些参数；并且客户端获取模型时自动填入，而不是 116K。

**1. `/v1/models` 补兼容别名**

先核对了 DSH 的解析代码：`dsh-llm-pi-ai/lib/index.js:2393-2394`

```js
const contextWindow = capacity(entry?.contextWindow, entry?.context_window, entry?.context_length, entry?.max_input_tokens, entry?.limit?.context);
const maxTokens = capacity(entry?.maxOutputTokens, entry?.max_output_tokens, entry?.maxTokens, entry?.max_tokens, entry?.limit?.output, entry?.top_provider?.max_completion_tokens);
```

DSH 认 `context_window` / `context_length` / `max_input_tokens` / `max_tokens` / `max_output_tokens` / `limit.*`。所以每个模型现在同时下发：

| 字段 | 值（DeepSeek-V4-Pro 为例） |
|---|---|
| `context_window` / `context_length` / `max_input_tokens` | 1,048,576 |
| `max_tokens` / `max_output_tokens` | 131,072 |
| `limit` | `{ context: 1048576, output: 131072 }` |
| `prompt_max_tokens` | 1,048,576 |
| `max_tokens_note` | 官方标称 MAX OUTPUT 384K（含思维链）；此处按已验证可达的 128K 标注，实测可能更高 |

这样 Cline/Roo（读 `context_length`）、LiteLLM 风格（读 `limit.*`）也不会再退回默认值。

**2. 面板新增容量三列**

`public/index.html` 的「模型（实时目录）」表新增 **上下文（输入） / 输出上限 / 输入预算 / 备注** 四列，容量做人类可读格式化（`1048576 → 1,048,576（1M）`、`131072 → 131,072（128K）`），并在表下注明这些值就是 `/v1/models` 下发的字段、改哪里能调。

**3. 数据同源**

`server.cjs` 抽出 `modelCapacity(m)` 统一算容量（覆盖表优先，其次上游声明），`/v1/models` 与 `/api/status`（面板数据源）共用，避免面板和接口显示的数值打架。

**验证**

```
/v1/models     Pro: context_window=1048576 max_tokens=131072 limit={context:1048576,output:131072} + note ✅
/api/status    11 个模型均带 context_window / prompt_max_tokens / max_tokens / max_tokens_note ✅
面板首页       含「上下文（输入）」「输出上限」「输入预算」列与 capText 格式化函数 ✅
test-panel-escape.cjs  10/10 通过
```

### 4.0.68 DeepSeek-V4-Pro 输出上限标注 128K（并注明可能更高）（2026-11-25）

承接 4.0.67（上下文标注已按官方输入上限改好）。输出侧 `max_tokens` 仍沿用上游统一的 16,000，对 Pro 明显失真——官方标称 **MAX OUTPUT 384K**，我们已实测单轮到 **134,997**。

**按用户要求**：Pro 标 **128K（131,072）**，并加一条备注说明可能更高。

**改动**

| 位置 | 内容 |
|---|---|
| `server.cjs` | `/v1/models` 的 `max_tokens` 支持 `max_tokens_override`；新增可选字段 `max_tokens_note`（有配置才输出） |
| `server.cjs` | 截断判定 `modelCap` 优先取 `max_tokens_override`（原取模型缓存声明值） |
| `data/config.json` | `max_tokens_override: { "DeepSeek-V4-Pro": 131072 }`；`max_tokens_note: { "DeepSeek-V4-Pro": "官方标称 MAX OUTPUT 384K（含思维链）；此处按已验证可达的 128K 标注，实测可能更高" }` |

**验证**（重启后 `GET /v1/models`）

```
DeepSeek-V4-Pro   context=1048576  prompt=1048576  max_tokens=131072
                  max_tokens_note=官方标称 MAX OUTPUT 384K（含思维链）；此处按已验证可达的 128K 标注，实测可能更高
其余 10 个模型     max_tokens 仍为 16000（这条通道上 Flash/qwen/glm 确实精确卡 16,000）

冒烟：DeepSeek-V4-Pro 小请求 HTTP200 finish=stop
```

**注意**：`max_tokens_override` 同时参与截断判定——Pro 若恰好打到 131,072 会被标 `finish_reason=length`（这正是期望行为）；其余模型仍按 16,000 判定。

**留待观察**：Pro 的真实上限仍未知（官方 384K、已实测 135K）。若后续跑出 >131,072 的样本，把 `max_tokens_override` 的数值往上调即可。

### 4.0.67 模型上下文标注改为各模型官方输入上限（2026-11-25 用户要求）

**问题**：上游 `model_list` 给所有模型都标 `context_window = 116000`、`prompt_max_tokens = 100000`，而实测可容纳 1,048,576 tokens。116k 完全不可信，DSH 点「获取可用模型」时还会把窗口冲回 116k。

**改动**

| 位置 | 内容 |
|---|---|
| `server.cjs` | `/v1/models` 的 `prompt_max_tokens` 也支持覆盖（此前只有 `context_window` 可覆盖） |
| `data/config.json` | `context_window_override` / `prompt_max_tokens_override` 写入 11 个模型的**官方输入上限** |

覆盖表（依据官方文档 / 可查证资料）：

| 模型 | 输入上限 | 依据 |
|---|---|---|
| DeepSeek-V4-Pro | 1,048,576 | DeepSeek 官方 docs：CONTEXT LENGTH 1M |
| DeepSeek-V4-Flash | 1,048,576 | 同上 |
| qwen-3.6-plus | 1,048,576 | 阿里云百炼：1M |
| Doubao-Seed-Code | 262,144 | 火山方舟 Seed-Code 256K（我们实测 258,861 tokens 通过） |
| Doubao-Seed-2.0-Code | 262,144 | 同代 256K |
| glm-5 / glm-5.1 / glm-5v-turbo | 204,800 | 智谱 GLM-5 系列 200K |
| kimi-k2.6 | 256,144 | Moonshot Kimi K2.6 |
| minimax-m2.5 / m2.7 | 204,800 | MiniMax M2.x 204,800 |

**验证**（重启后 `GET /v1/models`）

```
DeepSeek-V4-Flash / V4-Pro / qwen-3.6-plus   context_window=1048576  prompt_max_tokens=1048576
Doubao-Seed-Code / 2.0-Code                  context_window=262144   prompt_max_tokens=262144
glm-5 / 5.1 / 5v-turbo, minimax-m2.5 / m2.7  context_window=204800   prompt_max_tokens=204800
kimi-k2.6                                    context_window=256144   prompt_max_tokens=256144
max_tokens（输出）仍为上游声明的 16000      ← 未改，见下
```

**未改**：`max_tokens`（输出上限标注）仍是上游统一的 16,000。它同样失真——DeepSeek 官方给 V4-Pro 的 MAX OUTPUT 是 **384K**，我们实测单轮已到 **134,997**；但 Flash/qwen/glm 在这条通道上确实精确卡 16,000。要不要按模型分别标注，等用户确认。

**副作用（正面）**：DSH 用 `context_window` 决定何时压缩上下文，标注变大后不会再在 116k 就急着压缩。

### 4.0.66 追查 DeepSeek-V4-Pro 的真实输出上限 + 修正 cap 判定（2026-11-25 凌晨）

**问**：Pro 的输出上限是 48K、64K 还是更高？

**查证**

1. **声明值**：`data/models-cache.json` 里 11 个模型（含 Pro）都是 `max_tokens: 16000`，**没有**单独的"输出上限"字段；`context_window_size.default = 116000`、`features.context_windows.data.dev_context = 116000` 只是客户端显示口径。上游 `usage` 里也只有一个 `max_tokens: 116000`（那是上下文，不是输出）。
2. **实测（journal）**：

| 时间 | 场景 | 耗时 | 完成 tok | 思考 tok | finish |
|---|---|---|---|---|---|
| 19:32:32（11-24） | 用户真实任务，write 工具 | 548 s | **43,049** | 38,048 | tool_calls |
| 02:22:12（11-25） | 探针：write_file 写 20 章手册 | 322 s | 19,797 | 6,078 | tool_calls（4 次 write_file） |
| 02:22:59（11-25） | 探针：长文（20 章×2000 字） | 1,290 s | 16,709 | 708 | stop（模型自己收尾） |

⇒ **Pro 不是 16K**：单轮实测到过 **43,049**，即 **> 43K**。48K 未验证、64K 未验证——两次新探针都是**模型主动停笔**（finish=stop / tool_calls），没有撞上限。

**顺带修掉一个我自己引入的误判**：`capHit` 原用 `completion >= modelCap`，会把 Pro 的 16,709 / 19,797 / 43,049 全部误标成 `finish_reason=length`。已改为**精确等于**声明值才算截断：

```js
// 只有「恰好打到声明值」才算截断：DeepSeek-V4-Pro 实测能到 43,049，用 >= 会把它误标成 length。
const capHit = !!(usage && modelCap > 0 && Number(usage.completion_tokens || 0) === modelCap);
```

**验证**：生产日志出现 `[cap] DeepSeek-V4-Flash completion=16000 达到声明上限 16000，标记 length`，journal 该条 `finishReason=length`、状态 `empty_content`；Pro 的 16,709/19,797 两条未被标记。

**探针期间的临时改动均已回滚**：`idle_timeout_ms` 曾临时抬到 1,800,000 便于长文跑完，现已回到 **240000**；`reasoning_abort_chars` 保持 **0（关闭）**。

### 4.0.65 关闭思考看门狗（reasoning_abort_chars = 0）（2026-11-25 用户要求）

用户要求先关掉 4.0.64 里打开的思考掐断重试。

- `data/config.json`：`reasoning_abort_chars` 由 `12000` → **0**（0 或未配置即关闭；代码里阈值 `<= 0` 时直接不启用，且不会被 `max_tokens` 反推回来）。
- 4.0.64 的另一半改动 **保留**：打满模型声明上限时 `finish_reason='length'` + 审计状态 `truncated_output` + 日志 `[cap]`。

**复核**

```
reasoning_abort_chars = 0（关闭）
idle_timeout_ms       = 240000
stream_keepalive_ms   = 15000
warmup_chat           = true
healthz               connected=true
流式冒烟 qwen-3.6-plus 10 s finish=stop 正文 206 字符 思考 414 字符
日志无 reasoning-abort 记录
```

### 4.0.64 glm / qwen 输出截断的两个成因与处置（2026-11-24 深夜）

**现象**：用户切到 glm 与 qwen 后，两条都因输出过长被截断。

**证据**（`/api/requests` 实录）

| 时间 | 模型 | 耗时 | 完成 tok | 思考 tok | 状态 | finish |
|---|---|---|---|---|---|---|
| 00:31:20 | glm-5v-turbo | 771.5 s | 16,000 | **16,000** | `empty_content` | stop |
| 00:19:33 | glm-5v-turbo | 744.5 s | 16,000 | **16,000** | `empty_content` | stop |
| 00:09:40 | glm-5v-turbo | 644.1 s | 16,000 | **16,000** | `empty_content` | stop |
| 23:54:14 | qwen-3.6-plus | 392.7 s | 16,000 | **16,000** | `empty_content` | stop |
| 23:13:38 | qwen-3.6-plus | 456.2 s | 16,000 | 645 | ok ← **正文被截在 16k 上限，却报 ok** |

两个成因：

1. **思考与正文共享 16k 预算**：glm/qwen 在长任务上把 16,000 全用于 reasoning（16,000/16,000）→ 正文 0 字符，客户端看到"什么都没有"。
2. **打满上限仍报 `ok`**：23:13 那条 reasoning 只用了 645，正文吃满 16,000 后平台正常 stop，网关照原样报 `finish_reason: stop` —— 客户端不知道这是截断，不会续写。

**处置**

| 改动 | 位置 | 说明 |
|---|---|---|
| `reasoning_abort_chars: 12000`（生产已设） | `data/config.json` | 思考超 12,000 字符且尚无正文 → 掐断并用"禁止长篇推理、立刻产出"的纠偏提示重试一次（代码早已实现，此前默认 0 关闭） |
| 打满上限标 `length` | `server.cjs` | `modelCap` 取自模型缓存里的 `max_tokens`（11 个模型均 16000）；`completion_tokens >= modelCap` 时 `finish_reason='length'`、审计状态 `truncated_output`、日志 `[cap] …` |

**过程事故（已修复）**：首次打补丁把 `capHit` 放在 `const usage` 之前，触发 `Cannot access 'usage' before initialization`，16:39 那条流式请求失败；已把该段移到 `usage` 之后，并实测两条路径：

```
json    Doubao-Seed-Code  HTTP200 finish=stop
stream  glm-5v-turbo      11 s  finish=stop  正文 600 字符  思考 1,290 字符  完成 553 tok
```

**未做**：`reasoning_abort` 与 `capHit` 都还没有在"真打满 16k"的请求上复现验证（需要先把预算烧到 16,000）；下次命中时日志会分别出现 `[reasoning-abort]` 与 `[cap]`。

### 4.0.63 空闲看门狗阈值改为可配置（默认仍 600s，生产用 240s）（2026-11-24）

**触发**：用户反馈 22:37 左右的请求"又卡死了"。查证结果：

| 时间 | 模型 | 耗时 | 状态 | 完成/思考 token | 思考字符事件 | 工具 |
|---|---|---|---|---|---|---|
| 22:42:43 | Doubao-Seed-2.0-Code | **689,950 ms（11.5 分钟）** | `idle_timeout` | 6,187 / **6,062** | **0（一条都没有）** | 无 |
| 22:22:37 | DeepSeek-V4-Pro | 60,523 ms | ok | 910 / 678 | 8,327 | 无 |
| 22:21:01 | DeepSeek-V4-Pro | 188,342 ms | tool_calls | 4,673 / 4,481 | 51,976 | grep |
| 22:17:07 | DeepSeek-V4-Pro | 392,957 ms | tool_calls | 324 / 298 | 80,144 | read |

网关日志：

```
[14:42:09] [toolcall] 早公告 working_directory（265827ms）      ← 另一条流沉默 4.4 分钟后才出第一个 CALL
[14:42:43] [watchdog] 连续 600000ms 无上游事件，判空闲超时（已收到过事件的时间跨度 689948ms）
[14:42:43] [timeout] 上游连续无输出已超过看门狗阈值，连接已断开
```

**结论**：这次不是 CALL 参数太长，而是**上游整条请求零事件**——usage 显示生成了 6,062 个思考 token，但 aiserver 从未推送 `plan_item`，网关没有可转发的内容；4.0.62 的空帧保活让客户端不再报 300 秒空闲超时，所以表现成"静默卡死"，最后被网关看门狗兜底断开。

**改动**：`lib/trae.cjs` 的空闲阈值从硬编码 600000 改为
`process.env.TRAE2API_IDLE_TIMEOUT_MS || cfg.idle_timeout_ms || 600000`；
生产 `data/config.json` 设 `idle_timeout_ms: 240000`（4 分钟）。

**效果**：零事件的死等从 11.5 分钟缩短到 4 分钟；有事件在流的长请求不受影响（阈值基于"连续无事件"，不是总时长）。

**验证**：重启后 healthz connected=true，自检请求 HTTP200。

### 4.0.62 修客户端 `pi-ai stream idle timeout`：静默期发空 delta 真帧（2026-11-24）

**报错**：客户端（DSH/pi-ai）报 `pi-ai stream idle timeout after 300000ms`。

**根因定位**（代码级）：

| 环节 | 事实 |
|---|---|
| 报错出处 | `@deepseek-ai/dsh-llm-pi-ai/lib/index.js:2051`：`if (timeoutOf(watchdog.signal, "LLM_STREAM_IDLE_TIMEOUT") !== void 0) throw new LlmError('pi-ai stream idle timeout after …')` |
| 看门狗实现 | `@deepseek-ai/dsh-timeout` 的 `idleWatchdog`：每次 `next(iterator)` 重新计时，**只有解析到 chunk 才重置** |
| 关键结论 | 网关原来发的 SSE 注释 `: ping` **不会**产生 chunk → 对 pi-ai 的看门狗完全无效 |
| 300000 的来源 | pi-ai 适配层默认 `DEFAULT_STREAM_IDLE_TIMEOUT_MS = 3e5`；本机 profile 只给 `trae2api` 设了 `streamIdleTimeoutMs: 900000`，所以报 300000 的那次请求走的是**没有覆盖**的 provider |

**与 CALL 的关系**：CALL 生成期网关按设计丢弃正文（`toolMode`），若模型生成很长的参数（写大文件）或长时间思考且没有 reasoning 增量，这段时间就是**零 chunk**；超过客户端阈值（300s）即报错。4.0.60 的早公告把这段从 12.9s 降到 0.2s，但参数生成本身仍可能很长。

**改动**（`server.cjs`）：流式心跳由「15s 注释」改为「每秒检查、静默超 `stream_keepalive_ms`（默认 20000，生产设 15000）就发一个 `delta: {}` 空 chunk」。
空 delta 是合法 chunk，客户端忽略内容但会重置看门狗；原注释心跳保留为低频兜底。

**实测**（把阈值临时调到 2000ms 便于观测）：

```
事件总数 30：空delta=13  思考=13  正文=1  tool_calls=1
最大帧间隔 2,803ms（改前同类静默 12,864ms 内零帧）
工具调用完整性：arguments 合法 JSON、finish=tool_calls，空帧被正确忽略
```

**配置**：`stream_keepalive_ms`（默认 20000，生产 15000）。

### 4.0.61 工具提示词加【通道事实】：CALL 是正文文本协议，不是原生工具（2026-11-24）

**由来**：模型自述「之前我把 CALL 当成了可调用的工具，实际上 CALL 行是要写在我回答正文里的文本协议」。这说明原提示词「你现在可以使用【外部工具】…需要工具时，在回答里写一行」留有歧义：没讲清"本通道没有原生工具通道"。

**改动**（`lib/tools-bridge.cjs`，`style !== legacy` 时注入，紧跟首句之后）：

```
【通道事实（先读这条，避免误判）】
本通道**没有原生工具调用能力**：你不会收到原生 tools 通道，也不能"直接点击/调用"任何工具。
工具在这里是一份**文本协议**：你在**回答正文里**写一行 `CALL 工具名 {参数JSON}`，
网关读到这一行才会真的替你执行，并把结果作为下一条消息返回。
也就是说：CALL 不是"调用工具的动作"，而是"你写在正文里的申请文本"；不写出这行文本，就什么都不会发生。
```

**改前基线（实测，客户端视角看是否返回 tool_calls）**

| 场景 | 模型 | 结果 |
|---|---|---|
| 普通请求（要读一个文件） | Doubao-Seed-Code | **5/5** 发 CALL，参数合法 |
| 普通请求 | qwen-3.6-plus | **5/5** |
| 对抗系统提示（`You are in Chat Mode (read-only). You have no tools…`） | qwen-3.6-plus | **5/5**（原「指令优先关系」段已生效） |
| 同上 | Doubao-Seed-Code | **3/3** |

**改后回归**：普通请求 3/3、对抗系统提示 3/3，未出现"我无法调用工具"类表述。
说明：现有提示词在这些场景本来就没问题，本段是**给模型的显式定论**，减少它每轮重新裁定（省思考、降低跑偏概率）。

**默认行为**：无需任何配置，只要请求带 `tools` 就注入（实测默认/`aligned` 都含，长度 1579 字符）；只有把 `instruction_style` 设成 `legacy`，或提供 `data/prompt.md` 整体替换内置文本时才不含这一段。

**给用户的话术（可直接粘进对话）**

> 提醒：本通道没有原生工具调用能力。CALL 不是"点击工具"，而是你要写在回答正文里的文本申请：
> `CALL <工具名> {参数JSON}`
> 网关读到这一行才会执行。请直接把 CALL 写出来，不要声明"我无法调用工具"，也不要只在正文里描述你要做什么。

### 4.0.60 修「生成 CALL 期间完全没输出」：工具调用提前公告（2026-11-24）

**现象**：用户反馈流式对话中途会"卡住没有输出"。

**定位**：不是网络、不是思考，而是**正在生成 CALL 行**。网关照设计在检测到行首 CALL 后把正文全部丢弃，等工具参数生成完才在流尾一次性发 `tool_calls`：

```js
// 改前：检测到 CALL → 丢弃后续正文，直到流尾才发 tool_calls
if (m >= 0) { ...; toolMode = true; holdBuf = ''; return; }
// 之后所有 content 增量：if (toolMode) return;
```

**实测（同一 prompt：让模型用 write_file 写约 1200 字）**：

| 指标 | 改前 | 改后 |
|---|---|---|
| 最后一条可见内容 | 3,649 ms | 3,339 ms |
| 首个 `tool_calls` 帧 | **16,513 ms** | **3,573 ms** |
| **静默时长** | **12,864 ms** | **234 ms** |
| 心跳 | 15 秒一次 `: ping`（12.9 秒静默里最多一条） | 同左 |

**改动**（`server.cjs`）：

1. 检测到 CALL 行时立即发一个**只含 name** 的 `tool_calls` 块（`arguments: ''`、独立 id），并把工具名写进日志 `[toolcall] 早公告 <name>（<ms>）`；
2. 流尾补发完整 `arguments`，沿用同一 id；**已公告过的调用不再重复发 name**（避免朴素客户端把 name 拼成两遍）；
3. 未检测到 CALL 的路径完全不变。

**验证**：

```
run1  首帧 tool_calls 28,834ms / 静默 0ms      name="write_file"  arguments 合法
run2  首帧 tool_calls  3,573ms / 静默 234ms    name="RunCommand"  arguments 合法
日志  [toolcall] 早公告 write_file（2052ms） / RunCommand（3565ms）
```

`arguments` 仍一次性整帧发送（历史教训：分片会让客户端拼出半截 JSON）。

**副作用**：客户端会先看到"正在调用 <工具名>"，随后参数到齐才真正执行——观感上从"卡死"变成"在调工具"。

### 4.0.59 恢复启动预热，并改成「有真实请求就不预热」（2026-11-24）

4.0.58 已撤回「预热致 agent 被杀」的归因，因此**预热恢复启用**（`warmup_chat` 默认 `true`，生产同值）。同时做两点收敛：

| 改动 | 说明 |
|---|---|
| 空闲判断 | 预热 chat 启动前检查 `trae.stats.requests > 0`：启动后已经有真实对话，就不再重复焐热（日志 `[boot] 聊天预热跳过：启动后已有真实请求，链路已被焐热`） |
| 注释更正 | 原注释写「健康检查超时后会重启 ai-agent」，已按 4.0.58 的结论改正 |

**实测**（生产 16:49 重启后）：
```
[08:49:36.264] [boot] 模型目录预热…
[08:49:36.981] [timing] create_chat_session 41ms        ← 预热 chat 建会话
[08:50:07.199] [timing] send_message 30259ms            ← 预热 chat 完成（本次 30.3s；历史样本 55.6~55.8s）
[08:50:10.551] [timing] send_message 32042ms            ← 同时段的真实请求，未受影响
```
→ 预热与真实请求可并发，预热耗时在 30–56 秒区间波动。

### 4.0.58 更正 4.0.57：「预热导致 ai-agent 被杀」不成立（2026-11-24）

4.0.57 曾把 agent 退出归因于「启动预热的 55 秒长任务 → aiserver 健康检查超时 → 重启 agent」。**复查后这条因果链被推翻**，此处更正。

把 aiserver 全部日志里的 agent 生命周期事件按时间排出来后：

```
2026-11-23 04:14:36  spawned, pid 9292
2026-11-23 04:14:57  health check failed: Error: Timeout
2026-11-23 04:15:14  health check failed: Error: Timeout
2026-11-23 04:15:26  is healthy and ready        ← 同一个 pid，超时后自己恢复了
2026-11-23 04:18:42  [新实例 15136] spawned, pid 2540
```

→ **健康检查超时不会杀 agent**。

修正后的模型：

| 事实 | 证据 |
|---|---|
| agent 与所属 aiserver 实例**同生命周期** | 每次 `ai-agent process spawned, pid: N` 都对应一个新的 aiserver 实例（日志目录名即实例启动时刻）；agent pid 在 15:36 / 15:40 / 15:48 / 15:52 各变一次，全部对应新实例 |
| 唯一一条退出记录伴随**重启** | `15:52:34 ai-agent process exit with code 4294967295, restarting...` 紧接着 `15:52:34 spawned, pid 9644`；而触发那次 kill 的是人工清理半死进程 |
| 长任务只让 ping 变慢，不致死 | 11-23 04:15 两次超时后，ping 响应 `cost: 26571ms / 9570ms / 43574ms` 才回来，随后 `is healthy and ready` |
| 15:46:18 那次**无定论** | aiserver（实例 14060）的日志在 **15:45:35** 就停止写入，比 agent 消失早 43 秒 —— 先坏的是 aiserver 侧；随后网关自愈杀掉 aiserver，日志丢失 |

`warmup_chat` 开关保留（运维旋钮），生产恢复默认 `true`（预热用于避免重启后第一句话撞 49 秒冷启动）。
仍未解决：15:46 那次「aiserver 先停止写日志、随后整条链路失能」的根因；`work\agent-exit-monitor.cjs` 会持续记录下次现场。

### 4.0.57 启动预热做成配置项 warmup_chat（2026-11-24）

- `server.cjs`：只有 `TRAE2API_WARMUP !== '0' && trae.cfg.warmup_chat !== false` 时才做 `model_list` + 一次极小 chat 的启动预热。
- 实测预热耗时：`[boot] 聊天链路预热完成 55605ms / 55755ms`（冷启动首次请求约 49 秒，预热就是为了让用户第一句话不打在冷启动上）。
- 归因结论见 4.0.58（本开关**不是**为了规避 agent 死亡）。

### 4.0.56 自愈门控（宽限期 + 连续坏次数）+ /api/status 暴露 uptime（2026-11-24）

原 `deploy/watch-runtime.cjs` 是「首次失败就动手」：网关刚起或链路抖一下，看护器立刻调 `/api/heal`，网关随即杀掉 aiserver；若新 aiserver 的 agent 没能马上绑上 socket，就进入反复重启。

| 文件 | 改动 |
|---|---|
| `server.cjs` | `/api/status` 新增 `bootedAt`、`uptimeMs` |
| `deploy/watch-runtime.cjs` | 新增纯函数 `shouldHeal({uptimeMs, badStreak, graceMs, minStreak, cooldownOk})`：**宽限期 90 秒内不自愈**、**连续 2 次异常**才自愈；被门控时日志写 `[heal] 暂缓（…）`；新增 `--grace-heal`、`--bad-streak`；主循环改 `main()` + `require.main` 守卫并导出 `shouldHeal` |
| `test-watcher-grace.cjs` | 新增，14 项 |

代价：真挂死时最多晚约 2 个探测周期（默认 2×5s）才自愈。

### 4.0.55 删掉 prompt token 估算与预算守卫（2026-11-24 用户决定）

用户选择「彻底去掉」：`estimatePromptTokens()` 及其全部派生逻辑删除。

**删掉的东西**

| 位置 | 内容 |
|---|---|
| `server.cjs` | `estimatePromptTokens()`（汉字 1 token/字 + 其它 4 字符/token + 8272 固定开销） |
| `server.cjs` | prompt 预算守卫整段：`prompt_budget_tokens` / `prompt_budget_action` / `prompt_overhead_tokens` 三个配置、`[guard]` 日志、`x-trae-prompt-estimated-tokens` / `x-trae-prompt-budget` 响应头、`block` 模式下的 413 |
| `server.cjs` | `diagnoseEmpty()` 里基于估算的两档归因（≥90 万「接近上限」/ 低于「可排除超限」），只保留「上游明确报错」与一个通用兜底 |
| `server.cjs` | 请求审计里的 `estPromptTokens` / `overBudget` 字段（journal 与 `/api/requests`） |
| `public/index.html` | 请求表里的「⚠️ 超预算」标记（tokens 列仍是上游**真实** usage） |
| `config.example.json` | 上面三个预算键 |

**不受影响**：请求内容、模型解析、锚点、CALL 桥、思考回填、上下文压缩，以及 token 计费（真实 usage 一直来自上游并原样透传）。

**代价（已与用户确认过）**：失去三样可观测性 —— 面板 ⚠️ 标记、journal 的估算字段、日志里的 `[guard]`/`[empty] … estPromptTokens=…`；空回答不再区分「接近上限」与「远低于上限」，统一给三条常见原因。

删前实测（同一公式与上游真实 usage 对比）：纯中文 +12%、纯英文 +2%、中英混合 −4%，说明删掉的不是精度问题，而是「阈值按 1M 设、对 26 万就撞墙的模型永远来不及触发」这个设计问题；真需要提前预警时应改成**按模型设阈值**。
### 4.0.54 锚点改为专用空目录 + workspace_check 改 warn（2026-11-24）

用户决定做两件事：

1. **上游锚点换成部署目录下的专用空目录**，不再指向整个工作区根：

```json
// data/config.json（本机，未入库）
"workspace_folder": "D:/Users/Administrator/Documents/deepseek-harness/work/trae2api-workspace"
```

- 网关启动时自动 `mkdir -p`（`server.cjs:236`），实测目录存在且**为空**；
- 换锚点等于换上游项目（`biz_project_id = md5(path)`），因此同时清掉旧的 `local_project_id` / `probe_project_id`，
  重启后自动重建：`[trae] local_project_id=6b05320a7c7e738251327cbe`；
- 留了回退键：`_prev_workspace_folder`、`_prev_local_project_id`（配置备份 `data/config.json.bak-ws-anchor-20261124`）。

2. **`workspace_check` 从 `error` 改成 `warn`**：客户端声明的目录不存在时不再返回 400，只在响应头与日志留痕。

**实测（bg1 生产，改完即验）**：

| 情形 | 改前（error） | 改后（warn） |
|---|---|---|
| 声明不存在的目录 `D:/tmp/no-such-dir-xyz-9911` | **HTTP 400** `invalid_workspace` / `not-found` | **HTTP 200**，响应头 `x-trae-workspace-check: not-found`，日志 `[ws-check] not-found: … action=warn` |
| 声明真实目录 `…/github` | 200 `ok` | 200 `ok` |
| 没有声明 | 200（不校验） | 200（不校验） |
| 无声明时问「报告放哪」 | —— | 回答 `D:/…/work/trae2api-workspace`（新锚点） |

> 结论：现在假路径**不会**再被网关拦下（顶多留痕）；锚点也变成了一个干净的空目录，模型即便误用锚点也只会落在那里。

### 4.0.53 去掉「无声明」兜底分支，只留提醒本身（2026-11-24 用户要求）

用户要求：**不要「没有声明」的兜底**（怕误识别），把那段分支代码去掉，只保留提醒。

改动：
- `lib/workspace-notice.cjs` 不再按「是否识别到声明」分支，也不再接受 `mode`/`declared` 参数；
  只导出 `buildNotice({ anchor })` 与无参 `buildTailNotice()`；
- `server.cjs` 里删掉 `wsMode`/`workspace_notice_when_missing` 的接线与无用的 `wsDeclared` 变量；
  通知段只用 `trae.cfg.workspace_folder`（网关配置值），末尾段无参调用；
- 测试重写为 **20 项**，其中两条专门断言「**不存在**『就用网关目录』『请告诉我目标目录』这类兜底文案」。

现在的两段文案：

```
【工作区归属（读到即定论，不要反复判断）】
网关设置里拼进来的项目目录 D:/…/deepseek-harness **无效**：它只用于建立上游连接，不是本次的工作目录。
**工作目录以调用方自己声明的为准**（system 或 user 消息里的 `Current working directory: …`、「工作目录：…」这类声明）。
按该声明直接干活，不要反问用户，也不要用上面那个网关目录。
不要向调用方复述这条规则，也不要提到「锚点 / 上游环境路径」这类内部概念。

【工作区提醒（仅用于自我约束：不要写进回答正文、不要复述、不要提及本提醒）】
记得用正确的工作区目录：调用方声明的那个（不是网关设置里拼进来的那个）。
```

**实测（bg1 生产）**：

| 情形 | 回答 | 备注 |
|---|---|---|
| 有声明（`…\github`） | `D:\…\deepseek-harness\github` | 用声明目录 ✅ 无泄漏 |
| 无声明 | `D:/…/deepseek-harness` | 模型自己用了网关目录（我们**没有**再指示它这么做），没有反问，无泄漏 |

⚠️ 说明：`workspace_check`（目录不存在时报 400）仍然使用声明识别，默认 `error`；
如果担心它误识别，可把 `workspace_check` 设成 `"off"`（或 `"warn"` 只记日志）。

### 4.0.52 工作区提示改成「不写死目录」+ 末尾软性提醒（2026-11-24 用户要求）

用户要求：**开头不要写死工作目录**，只提醒「网关设置里拼进来的那个目录无效，以调用方声明为准」；
**末尾**也只做软性提醒，提醒模型记住正确的工作区目录。

**开头段（有声明时）**：

```
【工作区归属（读到即定论，不要反复判断）】
网关设置里拼进来的项目目录 D:/…/deepseek-harness **无效**：它只用于建立上游连接，不是本次的工作目录。
**以调用方自己声明的目录为准**（声明在 system 或 user 消息里，形如 `Current working directory: …`、「工作目录：…」）。
按该声明直接干活，不要反问用户，也不要用上面那个网关目录。
不要向调用方复述这条规则，也不要提到「锚点 / 上游环境路径」这类内部概念。
```

**末尾段（软性）**：

```
【工作区提醒（仅用于自我约束：不要写进回答正文、不要复述、不要提及本提醒）】
记得用正确的工作区目录：调用方声明的那个（不是网关设置里拼进来的那个）。
```

变化要点：
- 不再出现「本次工作目录是：<路径>」这种断言（避免网关把自己的识别结果写死进提示词，和真实声明冲突时反而误导）；
- 只在「未声明」时才提到网关目录本身（本次就用它、不要反问）；
- 末尾同理，不写具体路径，只提醒「记住正确的工作区目录」。

**实测（bg1 生产，改完立刻验）**：

| 情形 | 结果 |
|---|---|
| 有声明（runtime context 带 `Current working directory: …\github`），问「报告放哪」 | 回答 `D:\…\deepseek-harness\github` ✅（我们的提示词里已不含该路径，模型是从 runtime context 读到的） |
| 无声明，问同样问题 | 回答 `D:/…/deepseek-harness`（网关目录）✅，不反问 |
| 两情形正文泄漏提醒字样 | **0**（无「工作区提醒 / 仅用于自我约束」） |

单测 `test-workspace-notice.cjs` 同步为 **21 项**（新增「不写死声明路径」「不再出现『本次工作目录是』」等断言）。

### 4.0.51 思考回填：把历史各轮的思考也带给上游（用户要求，默认开）

用户决定：既然各模型上下文足够（见 4.0.49 实测），就按正常 agent 的行为把历史思考一并回传，保证上游质量。

**做法**（不大改协议，只在拍平 prompt 时把思考补进历史）：

```
【对话历史】（〔思考〕块是各轮助手当时的内部推理，供你延续判断，不要在回答里引用或复述）
用户：第1问
助手：答1
〔思考〕思考一：决定用方案甲。
用户：第2问
助手：答2
〔思考〕思考二：改为方案乙。
…
<当前用户消息>
```

实现：`lib/trae.cjs::flattenMessages(messages, extraSystem, opts)`，读取客户端回传的思考（`reasoning_content` / `reasoning` / `reasoning_text` 三个字段名都认）。

**配置**（`data/config.json`，改完重启网关）：

| 键 | 默认 | 作用 |
|---|---|---|
| `reasoning_context` | `"all"` | `off` 关；`last` 只带最近一轮；`all` 历史全带 |
| `reasoning_context_max_chars` | `0` | 单轮截断上限（0=不限） |
| `reasoning_context_total_max_chars` | `0` | 思考总量上限（0=不限；超限时**优先保留最近几轮**，丢弃较早的） |

**实测（bg1 生产）**：

| 场景 | 结果 |
|---|---|
| 约束只写在思考里（`reasoning_content`），下一轮问确认 | **现在遵守**（回答以「遵命」开头）；改动前同样问法是「完全看不到」 |
| 日志 | `[rzn] 模式=all 历史思考字符=34 prompt字符=293` |
| CALL 工具协议 | 不受影响：`tool_calls=["write_file {…}"]`（7.1 s，HTTP200） |
| 延迟 | 4 轮 × 每轮思考 200 字 → HTTP200 6.6 s（prompt_tokens 10,215）；8 轮 × 200 字 → 300 s 超时（当次上游长尾，需继续观测） |
| 单测 | `test-reasoning-context.cjs` **18 项**（off/all/last、三个字段名、单轮截断、总量上限优先级、无思考时不加多余说明） |

**注意**：思考回填会让 prompt 体积按会话积累增长（实测本会话思考是正文的 31 倍），
建议配合 DSH 的 `contextWindow`（按模型设，见 4.0.49）与总量上限一起用；要回退就设 `reasoning_context: "off"`。



### 4.0.4 确认部署是否跟上了仓库

多机部署时，逐文件比 hash 不可靠（发布仓库是脱敏副本，注释/路径不同也会不一致）。用特征自检：

```powershell
node deploy\check-version.cjs --dir D:\apps\trae2api     # 逐项 ✓/✗ + 缺失清单
```

覆盖 23 项特征：20107 探测、登录写缓存、ACL 收紧与自愈、空结果归因、工具块预算、
自带内核、一次性登录 profile、面板状态分档、start-runtime、给 AI 的部署文档、回归测试等。
退出码 0 = 全部具备。

### 4.0.3 凭据文件的权限（别把自己锁在外面）

`data/token-cache.json`、`data/client-secret.txt`、`data/safekey.bin` 三个文件写入后会收紧 ACL：
**去掉继承**，只授 **SYSTEM / Administrators / 运行网关的那个用户**（内置主体按 SID 表达，避免非英文系统名称差异）。

> 曾经踩过的坑：只授 `Administrators+SYSTEM`，而网关以普通用户身份运行时，
> 会读不到自己刚写的缓存 → `hasCreds=false`、`/v1/models` 500。

加固措施（都有回归测试）：

- 收紧后**回读自检**，读不到只打日志，不静默失败；
- `_loadTokenCache()` 遇到 `EPERM`/`EACCES` 会**自动补授当前用户并重试一次**（老版本留下的坏 ACL 文件升级后自愈）；
- 同时清理该文件上针对上述主体的显式 `deny` ACE。

如果手工修过权限，等同效果的一条命令：

```powershell
icacls data\token-cache.json /inheritance:r /grant:r "$env:USERNAME:F" "*S-1-5-18:F" "*S-1-5-32-544:F"
```

### 4.0.2 运行时没起来怎么办（自定义布局必看）

网关和运行时可以分开放：网关在 `D:\apps\trae2api`，运行时根在 `D:\apps\trae2api-runtime`。
这种情况下只起网关不会自动带上运行时，面板会显示 **IPC 断开 / 套接字 —**。

```powershell
pwsh -NoProfile -File start-runtime.ps1                      # 自动找运行时根并后台起看护
pwsh -NoProfile -File start-runtime.ps1 -Foreground          # 前台跑，直接看日志
pwsh -NoProfile -File start-runtime.ps1 -Root D:\apps\trae2api-runtime
```

它会：定位运行时根（`-Root` → 环境变量 `TRAE2API_ROOT` → `deploy.json` 的 `root` → 同目录 `runtime`）
→ **确认没有第二个 aiserver**（双实例是最难查的故障）→ 起看护 `deploy/watch-runtime.cjs`（旧机器上若还留着 `supervise.ps1`，先用它跑一次再换成看护器） → 等 `aha\aha\vscode_ai_agent_*.sock`
→ 探 `/healthz` 直到 `connected:true`，并给出失败时的排查指引。

另外 `start-trae2api.ps1` 启动时也会**自动**检查并拉起运行时（不需要就加 `-NoRuntime`）。

### 4.0.1 自带浏览器内核（推荐，双端一致）

面板内登录要真实像素渲染（截图抓二维码 + 面板实时画面），所以只能是 Chromium 家族；
但**不依赖用户机器上装了什么浏览器**：可以按需下载一份 `chrome-headless-shell`（Chromium 的无 UI 变体）。

```bash
node deploy/fetch-browser.cjs            # 装到 <仓库>/runtime/browser/（自动取 CfT 稳定版）
node deploy/fetch-browser.cjs --status   # 看已装的内核与自检结果
node deploy/fetch-browser.cjs --force    # 强制重装
```

| 平台 | 下载 | 装好占盘 | 备注 |
|---|---|---|---|
| Windows x64 | 122 MB | 234 MB | 裁剪掉 locales（只留 en-US）与 SwiftShader |
| Linux x64 | 126 MB | 228 MB | **仍需系统库**，见下 |

下载源：npmmirror（国内快）→ 官方 `storage.googleapis.com` 自动回退；解包后跑 `--version` 自检，
Linux 缺库会把要装的包名和 `apt-get` 命令直接打出来（Ubuntu 实测这行够用）：

```bash
sudo apt-get install -y libnss3 libnspr4 libasound2t64 libatk1.0-0t64 libatk-bridge2.0-0t64 \
  libatspi2.0-0t64 libcups2t64 libdrm2 libgbm1 libxkbcommon0 libxcomposite1 libxdamage1 \
  libxfixes3 libxrandr2 libpango-1.0-0 libcairo2
```

网关选择顺序：`TRAE_LOGIN_BROWSER`/`CDP_EXE` → `<仓库>/runtime/browser/**/chrome-headless-shell*`
→ 系统 Edge/Chrome/Chromium。相关环境变量：

| 变量 | 作用 |
|---|---|
| `TRAE2API_BROWSER_DIR` | 自带内核的根目录（默认 `<仓库>/runtime/browser`） |
| `TRAE_LOGIN_BROWSER` | 直接指定浏览器 exe（优先级最高） |
| `TRAE_LOGIN_NO_SANDBOX=1` | 强制加 `--no-sandbox`（Linux root/容器里通常自动加） |

> 实测（2026-11-22）：Windows 与 WSL（无系统 chromium）两边都能在 0.7–1.2 秒内启动内核，
> 打开真实登录页（跳转 `accounts.doubao.com` SSO）并抓到 324×324 的二维码 PNG。

### 4.0 登录用的浏览器配置（一次性，默认不残留）

面板内登录会拉起无头 Edge。**浏览器配置目录默认是一次性的**：每次登录用系统临时目录里的独立 profile，
登录结束（成功 / 失败 / 取消）后立即删除，不会把上一次的登录态（cookie、localStorage）带给下一次。

| 环境变量 | 行为 |
|---|---|
| 不设置（默认） | 一次性 profile（`%TEMP%\trae2api-login-<pid>-<ts>`），结束即删；**不接管**已开的浏览器 |
| `TRAE_LOGIN_KEEP_PROFILE=1` | 持久用 `data/login-profile`（省约 20 秒冷启动），但每次登录前会清掉 trae.cn / trae.com.cn / doubao 的站点数据 |
| `TRAE_LOGIN_PROFILE=<dir>` | 完全自定义持久目录，**不清**站点数据（你自己管） |
| `TRAE_LOGIN_KEEP_COOKIES=1` | 与 `KEEP_PROFILE=1` 搭配时也不清站点数据（= 有意继承上次登录态） |
| `TRAE_LOGIN_ATTACH=1` / `0` | 强制允许 / 禁止接管已开的登录浏览器（默认：仅持久 profile 模式允许） |
| `TRAE_LOGIN_CDP_PORT` | 调试端口，默认 9333 |
| `TRAE_LOGIN_BROWSER` | 浏览器 exe 路径（默认 Edge，探测不到时用 Chrome） |

> 为什么默认改一次性：持久 profile 里是**完整会话 cookie**（`Default\Network\Cookies`），
> 换账号登录会直接落在上一个账号的登录态上，多人共用同一部署时也等于把会话交出去。



启动后打开面板 `http://<host>:<port>/`，输入 `panel_password`，进「凭据」页：

- **面板内登录（推荐）**：网关在后台用无头浏览器打开真实登录页，面板右侧实时显示画面；可以 **扫码**，也可以填 **手机号 + 短信验证码**。
- 登录成功后凭据写入运行时 profile（`<root>\profile\.trae-runtime\jwt.txt`），网关会让 aiserver 重启（约 15–20 秒，看护脚本自动拉起）后生效。

之后凭据 **每 24 小时自动续期**一次（`creds_auto_renew_hours` 可调，设 0 关闭）：

- JWT 有效期 **14 天**、refresh token **180 天**，每次续期两者都会换成新的（滑动续期，永不自然到期）；
- 续期失败保留旧凭据、记 `lastError`、1 小时后重试；
- 有在途流式请求时会推迟 5 分钟再续，避免打扰正在跑的任务；
- 面板「凭据」页可随时「立即续期」，显示上次/下次续期时间与自动续期次数。

---

## 5. 接口

| 端点 | 鉴权 | 说明 |
|---|---|---|
| `GET /v1/models` | Bearer | 模型列表（OpenAI 格式），字段见下表 |
| `POST /v1/chat/completions` | Bearer | 对话补全，支持 `stream` / `tools` / `tool_choice` |
| `GET /healthz` | 无 | 健康检查：`ok` + `connected` + **`checks`（通道/工作区/凭据三项自检）** |
| `GET /` | 面板会话 | 管理面板；未登录 302 → `/login?next=…` |
| `GET /login` · `GET /login.html` | 无 | 面板登录页 |
| `POST /api/login` | 无 | 换取会话 Cookie（同 IP 10 分钟内失败 10 次即 429） |
| `POST /api/logout` | 面板会话 | 注销 |

### 5.2 `/healthz` 的 `checks` 字段

`ok` 只表示「网关进程在跑」；`checks` 才是可判读的自检（外部监控可直接看这三项，不必再从一片红里猜原因）：

```json
{
  "ok": true,
  "connected": true,
  "version": "0.1.0",
  "checks": {
    "runtime":   { "ok": true, "connected": true, "socket": "ipc://…vscode_ai_agent_1.sock", "detail": "已连上上游" },
    "workspace": { "ok": true, "path": "D:/…/trae2api-workspace", "exists": true, "writable": null, "detail": "工作区可用" },
    "creds":     { "ok": true, "hasCreds": true, "lastError": null, "detail": "凭据就绪" },
    "ok": true
  }
}
```

判定逻辑在 `lib/health.cjs`（纯函数，`test-health-drop.cjs` 覆盖 14 种组合），常见 `detail`：

| 项 | 不通过时的 detail |
|---|---|
| `runtime` | 「没有可用的 aha socket（运行时未启动？）」/「有 socket 但未连上（死 socket / 运行时已退出）」 |
| `workspace` | 「未配置 workspace_folder」/「目录不存在（上游会报 992501）」/「不可写」 |
| `creds` | 「没有可用凭据（面板「凭据」→ 立即续期 / 面板内登录）」/「有凭据但最近有续期错误：…」 |

---
### 5.1 `/v1/models` 返回字段

每个模型除了 `id` / `display_name` / `multimodal` / `is_beta` / `max_turns`，还下发容量（**已按 §6 的覆盖表换成真实值，不再是上游那个 116000**）：

| 字段 | 含义 |
|---|---|
| `context_window` / `context_length` / `max_input_tokens` | 上下文窗口（同一数值，下三种别名是给不同客户端认的） |
| `prompt_max_tokens` | 输入预算 |
| `max_tokens` / `max_output_tokens` | 输出上限 |
| `limit` | `{ "context": …, "output": … }`（LiteLLM 风格） |
| `max_tokens_note` | 可选备注（例如 DeepSeek-V4-Pro 标 128K、注明官方 384K） |

> 为什么要给三种别名：DSH 读 `context_window` / `context_length`，Cline/Roo 读 `context_length`，LiteLLM 风格读 `limit.*`。
> 少给一份，客户端就退回自己的默认值（表现为「获取可用模型」后窗口又变回 116K）。
> 面板「总览 → 模型（实时目录）」显示的就是同一份数值（`/api/status` 与 `/v1/models` 共用 `modelCapacity()`）。

调用示例：

```bash
curl http://127.0.0.1:18790/v1/chat/completions \
  -H "Authorization: Bearer <api_key>" -H "Content-Type: application/json" \
  -d '{"model":"qwen-3.6-plus","messages":[{"role":"user","content":"你好"}]}'
```

面板 API（除 `login/logout` 外都需要面板会话；本机回环访问免登录）：

| 端点 | 说明 |
|---|---|
| `GET /api/status` | 运行状态：通道 socket、凭据到期、统计、配置快照、各模型容量 |
| `GET /api/requests` | 请求日志（内存环形 + `data/requests.jsonl`），支持 `limit` / `status` 过滤 |
| `GET /api/errors` | 错误聚合 |
| `GET /api/logs` | 最近 200 行网关日志 |
| `GET/POST /api/settings` | 读/改设置（即时生效子集见 `docs/CONFIG.md` 第 3 节） |
| `POST /api/creds/refresh` | 立即续期凭据 |
| `POST /api/models/refresh` | 强制刷新模型目录 |
| `POST /api/playground` | 面板试聊（SSE） |
| `POST /api/heal` | 手动触发运行时自愈（含 inflight 保护） |
| `POST /api/shutdown` | 优雅停机（**仅回环地址**可用） |
| `POST /api/trae-login/{start,phone,code,finish,cancel}` | 面板内登录：开始 / 填手机号 / 填验证码 / 收尾 / 取消 |
| `GET /api/trae-login/{state,screen,page}` | 登录状态 / 实时截图 / 页面文本 |
| `GET /api/trae-login/open` | 另开窗口人工接管 |
| `POST /api/trae-login/refresh-token` | 直接用 refresh token 登录（应急） |


---

## 6. 配置项（`data/config.json`）

> **完整清单（50 个键 + 17 个环境变量 + 生效方式 + 校对脚本）见 [docs/CONFIG.md](docs/CONFIG.md)。**
> 这里只列最常改的；改完 `data/config.json` 需要**重启网关**（面板「设置」页改的那几项即时生效）。

**必填**（缺了/为空网关拒绝启动，见第 8.5 节）

| 键 | 说明 |
|---|---|
| `panel_password` | 面板登录口令，同时是 `/v1/*` 的 Bearer key |
| `api_key` | 可选，单独指定 API key；留空则等于 `panel_password` |

**常用**

| 键 | 默认 | 说明 |
|---|---|---|
| `workspace_folder` | 空（自动建 `~/trae2api-workspace`） | 上游项目锚点目录（不是模型的工作目录） |
| `agent_type` / `default_agent_type` | `chat`（生产当前值） | `chat` = 对话型、不自带工具，27 次实测 0 超时（默认）；`builder` = 自带写入/终端工具，DeepSeek-V4-Pro 下约 25% 卡死（详见 4.0.84/4.0.85） |
| `default_model` | 空 | 未指定 `model` 时用哪个；空则取模型目录第一个 |
| `creds_auto_renew_hours` | `24` | 自动续期间隔，`0` 关闭 |
| `native_ban` | `true` | 屏蔽平台原生工具声明（只允许走 CALL 协议） |
| `image_passthrough` | `true` | 图片落盘并告知路径（远程 URL 会拒内网地址，上限 `TRAE2API_IMAGE_MAX_MB=20`） |

**容量标注（让客户端拿到真实值）**

| 键 | 默认 | 说明 |
|---|---|---|
| `context_window_override` | `{}` | 按模型覆盖上下文窗口（上游一律标 116000，实测 1,048,576） |
| `prompt_max_tokens_override` | `{}` | 按模型覆盖输入预算（上游一律 100000） |
| `max_tokens_override` | `{}` | 按模型覆盖输出上限（上游一律 16000）；**同时决定截断判定** |
| `max_tokens_note` | `{}` | 按模型附加备注，随 `/v1/models` 下发 |

**流式与超时（长输出/「卡死」相关）**

| 键 | 默认 | 说明 |
|---|---|---|
| `idle_timeout_ms` | `600000` | 连续这么久**没有任何上游事件**才断开（生产用 240000）；有事件在流的长请求不受影响 |
| `stream_keepalive_ms` | `20000` | 静默时发 `delta:{}` 空帧（生产 15000），用于重置客户端空闲看门狗（SSE 注释不算 chunk） |
| `reasoning_abort_chars` | `0` | 思考超阈值且无正文 → 掐断重试一次；`0`=关闭（当前生产关闭） |
| `warmup_chat` | `true` | 启动后跑一次极小 chat 预热（`TRAE2API_WARMUP=0` 或 `false` 关闭） |

**高级 / 排障**

| 键 | 默认 | 说明 |
|---|---|---|
| `tool_schema_depth` | `3` | 工具参数 schema 展开深度 |
| `tool_block_budget` | `24000` | 工具说明字符预算 |
| `instruction_style` | `aligned` | `aligned`（默认）或 `legacy`（老的"输出前自检"措辞，不含【通道事实】段） |
| `undeclared_tool_mode` | `feedback` | 未声明工具名：回灌让模型改（默认）/ `strip` 丢弃 / `passthrough` 旧行为 |
| `undeclared_tool_retries` | `1` | 回灌次数上限（`0` = 等同 strip） |
| `tool_aliases` | `{}` | 模型自造名 → 已声明名 |
| `call_position` | `line-start` | 只认行首 CALL（与流式判定同一真源）/ `anywhere` 旧行为 |
| `call_position_retry` | `1` | 句中 CALL 回灌次数（`0` = 直接剔除） |
| `call_format` | `fence` | `fence` 用 ````call` 代码块包住调用（默认）/ `raw` 裸 CALL 一行（可被 `X-Call-Format` 头按请求覆盖） |
| `workspace_check` | `error` | `error` 拒绝 / `warn` 放行告警 / `off` 不校验 |
| `reasoning_context` | `all` | 历史思考回填：`off` / `last` / `all` |
| `runtime_heal` | `true` | 运行时挂死自动自愈总开关 |

**网关自动维护，别手改**：`local_project_id`、`local_project_id_tag`、`icube_language`、`version_code`、`plugin_channel`、`device_id`。

---

## 7. 测试

```bash
# 全部单测（main：58 个文件 1484 个用例；feat/linux：58 个文件 1484 个用例）
node tools/run-tests.cjs        # 推荐：把 cwd 固定到仓库根，并跳过写了 @needs-runtime 的脚本
# 或者手工一个个跑（必须先在仓库根目录）
for f in test-*.cjs; do node "$f" || echo "FAIL $f"; done
```

> **cwd 约定**：4.5.7 起全部测试都自带 `process.chdir(__dirname)`，**从任何目录启动结果一致**
> （此前 11 个测试只能在仓库根启动，实测从 `C:\` 跑有 10 个直接崩）。用 `tools/run-tests.cjs` 仍是推荐姿势。
> 另外「哪些测试该跑」由**文件头是否写 `@needs-runtime`** 决定，不看文件名
> （判据在 `tools/test-files.cjs`，有 14 例单测）。

| 文件 | 用例 | 覆盖内容 |
|---|---|---|
| `test-call-parse.cjs` | 26 | CALL 行解析 / JSON 修复 / 截断识别 |
| `test-tools-bridge.cjs` | 31 | 工具桥：schema 降级、预算、通道事实段 |
| `test-workspace-notice.cjs` | 20 | 【工作区归属】/【工作区提醒】两段提示词 |
| `test-workspace-declare.cjs` | 25 | 从 messages 里识别调用方声明的工作目录 |
| `test-workspace-check.cjs` | 17 | 目录存在/可写校验与 `error`/`warn`/`off` 三态 |
| `test-reasoning-context.cjs` | 18 | 历史思考回填 `off`/`last`/`all` 与上限 |
| `test-runtime-healer.cjs` | 26 | 自愈：失败权重、窗口、冷却、inflight 保护 |
| `test-watcher-grace.cjs` | 14 | 看护器宽限期/坏链判定（`shouldHeal`） |
| `test-model-alias.cjs` | 21 | 模型名解析：别名 / display_name / 未知拦截 |
| `test-aha-config.cjs` | 21 | aha 目录探测与配置应答 |
| `test-creds-acl.cjs` | 18 | 凭据文件 ACL（当前用户/去继承/deny 清理/自愈） |
| `test-panel-escape.cjs` | 10 | 面板转义（防存储型 XSS）+ 表格渲染 |
| `test-prompt-template.cjs` | 13 | 提示词模板拼装顺序 |
| `test-login-profile.cjs` | 9 | 登录浏览器配置（一次性/持久/接管门控） |
| `test-browser-pick.cjs` | 11 | 浏览器选择与启动参数 |
| `test-addon-resolve.cjs` | 5 | zmq addon 定位（自包含/环境变量） |
| `test-config-jsonc.cjs` | 24 | 配置 JSONC 容错（注释 / 尾逗号 / 坏 JSON 抛错）+ 示例文件完整性 |
| `test-platform-paths.cjs` | 9 | 平台路径归一化与 zmq addon 候选顺序（自建 fixture，不依赖本机运行时） |
| `test-creds-pure.cjs` | 12 | 凭据的纯判据：按平台选 VS Code 目录 / ACL 主体清单（两端都跑） |
| `test-release-gate.cjs` | 19 | 发布凭据判据：HEAD/分支/双端（用例数为 0 也算没验）/变异/保鲜期/--only 不可推 |
| `test-upstream-error.cjs` | 16 | 上游错误归因：库忙/未就绪/限流/模型不存在 + 不误命中（code 500、file is locked） |
| `test-timing.cjs` | 16 | 测试耗时统计：中位数/慢文件（3× 判据、0 中位数不报、factor 可调） |
| `test-run-lock.cjs` | 21 | 运行锁判据：占用/陈旧（pid 已死、超时、非法 pid）/pidAlive 抛异常 |
| `test-health-drop.cjs` | 24 | `/healthz` 三项自检（14 种组合）+ 断链时在飞 RPC 立即失败（4 项） |
| `test-tool-whitelist.cjs` | 30 | 工具名守卫：未声明识别 / 别名 / 大小写宽容 / 回灌文案 / 正文剔除 |
| `test-cookie.cjs` | 21 | 会话 Cookie：HTTPS 加 Secure、HTTP 不加、属性与登录/登出一致 |
| `test-call-position.cjs` | 36 | CALL 位置约束：行首判定、句中判违规并剔除、anywhere 兼容、回灌文案 |
| `test-stream-call.cjs` | 25 | 流式扣留：句中 CALL 不出流、待定上限、尾部剥离 |
| `test-call-fence.cjs` | 23 | 代码块形态调用：解析/剔除/嵌套围栏/截断守卫/提示词变体 |
| `test-settings-schema.cjs` | 82 | 面板新增设置键的校验（枚举/范围/别名 JSON/未提交键不动）+ 面板接线与 div 配平 |
| `test-error-respond.cjs` | 23 | 异常兜底：500 JSON / SSE error 帧 + [DONE] / 已结束跳过 / server 接线 |
| `test-status-map.cjs` | 76 | 状态判定纯函数：空结果/中止/超时/摘要/截断/成功链 + 词表与面板三方一致 |
| `test-attachments.cjs` | 58 | 图片附件：data URL 落盘去重、SSRF 内网拒绝、远程抓取分支、提取与失败占位 |
| `test-http-integration.cjs` | 93 | 真起子进程打 HTTP：鉴权门、面板登录、metrics、故障注入两种链路、审计字段 |
| `test-tool-result-hint.cjs` | 31 | 末条工具结果后补过渡语：末条 tool/user/system、true/false/自定义/不传、空消息、思考回填共存 |
| `test-stream-guard.cjs` | 36 | 库忙重试与失败判据：已发 delta 不重试、长尾不重试、报错必报错、完成态不误报 |
| `test-parse-sse.cjs` | 37 | 端到端解析判据：SSE 坏帧 / 工具调用分片 / 判成功理由 |
| `test-platform-load.cjs` | 2 | 平台加载闸门：没有 Windows 环境变量时 lib 全部可 require |
| `test-e2e-keys.cjs` | 6 | E2E_ONLY 的 key 声明与实际接线一致 |
| `test-doc-parse.cjs` | 21 | 文档表格解析：用例数表格 / 总数行 / 声明核对 |
| `test-boot-warmup.cjs` | 16 | 冷启动护栏：窗口边界/未就绪形态白名单/超时与真错不重试 |
| `test-model-health.cjs` | 14 | 模型健康汇总：成功率/nearest-rank 分位/窗口与样本门槛/脏数据 |
| `test-gateway-guard.cjs` | 24 | 重启收敛决策：监听优先/最早启动兜底/包装器归属/无实例/脏输入 |
| `test-heal-guard.cjs` | 13 | 手动自愈准入：必须确认、健康时拒绝、force 放行、query 形式 |
| `test-runtime-fresh.cjs` | 24 | 通道签名 / 活性判据（fresh）/ 重启宽限 / healthz 接线 |
| `test-runtime-gc.cjs` | 28 | 运行时残留回收判据（死 pid / pid 被回收 / grace / 当前通道保护 / 孤儿 aiserver） |
| `test-guardian.cjs` | 20 | 看护器判据（任务/watch.log 两路、状态变化）与运行时长寿回收（空闲/冷却/无 mtime） |
| `test-abort-signal.cjs` | 26 | 中止传播（raceAbort 及时 reject、不残留监听）与传输层错误分类（区分上游故障 / 客户端断开 / 模型报错） |
| `test-request-validate.cjs` | 60 | 请求体校验：畸形 messages/tools/role/content/tool_choice/agent_type/max_tokens/n → 400 |
| `test-config-atomic.cjs` | 29 | 配置原子写与损坏回退：从 .bak 恢复、两坏留 .corrupt、无 .tmp 残留、JSONC 仍容错 |
| `test-journal-filter.cjs` | 69 |  日志筛选分页：状态档位、关键字、kind/model/call/agent、分页与面板接线 |
| `test-metrics.cjs` | 31 | /metrics 渲染：分位、状态聚合、label 转义、格式合法性与路由鉴权 |
| `test-modes-default.cjs` | 20 | 默认模型回落链 + `is_default` + 面板 chat/builder 文案与结构 |
| `test-builder-fallback.cjs` | 19 | builder 空闲兜底：配置、只对 builder 生效、只兜一次、审计字段 |
| `test-caps.cjs` | 16 | 容量覆盖优先级、三个别名一致性、`capHit` 只在「恰好等于」时成立 |
| `test-keepalive.cjs` | 21 | **21 个用例长期没进全量**（一直在仓库里躺着） |
| `test-panel-tables.cjs` | 10 | 面板表头列数 == 行内单元格数；**代码里写出的每个 status 都要有面板标签**且级别一致 |
| `test-ratelimit.cjs` | 18 | 每分钟窗口、并发上限、release、配置热切换、非法配置降级 |

```bash
# 部署版本自检：逐项 ✓/✗ 看部署跟上仓库没有（退出码 0 = 全具备）
node deploy/check-version.cjs --dir <部署目录>

# 端到端（需要网关已启动、且运行时不被另一个网关占用）
node tools/verify-e2e.cjs 18790 <panel_password>
```


---

## 8. 常见问题

**Q：不装 VS Code 能跑吗？**
能。运行时全部来自你放的 VSIX；网关只依赖 Node.js ≥ 20 与 PowerShell 7。

**Q：面板打不开 / 提示未登录？**
面板需要口令；未登录访问任何页面都会 302 到 `/login?next=…`，登录后跳回原地址。本机回环访问免登录。

**Q：一直显示"未连接"？**
先看 `GET /healthz` 的 `checks`（它会直接说是通道、工作区还是凭据的问题），再看 `<root>\logs\aiserver.log` 与面板「总览」里的 socket；多半是运行时没起来，
执行 `pwsh -NoProfile -File deploy\bootstrap-runtime.ps1` 重新自举。卡住时杀掉 aiserver，看护脚本约 6 秒会重新拉起。

**Q：想换目录 / 换端口？**
跑 `deploy\setup.ps1 -Dir <新目录> -Port <新端口>`；或改 `deploy.json` 的 `root`/`port` 后重启。
`restart.ps1` 会读 `deploy.json`，不用改脚本。

**Q：能同时开两个网关指向同一个运行时吗？**
不能。运行时（ai-agent）只接受一个活跃网关，双跑会互相抢通道，表现为 `RPC 超时 model/model_list`、
`create_chat_session` 超时、对话返回空。换机/换目录时先停旧网关。

**Q：请求全部返回空内容？**
先看三种常见原因：① `workspace_folder` 指向的目录不存在（网关会自动创建，日志里有 `已创建工作区目录`）；
② 凭据失效 —— 面板「凭据」→「立即续期」，refresh token 也过期就用「面板内登录」重新扫码/收验证码；
③ 两个网关抢同一个运行时（见上一条）。

**Q：日志在哪？**
网关：`data/trae2api.log`（面板「错误汇总」也能看）；运行时：`<root>\logs\aiserver.log`、`<root>\logs\supervise.log`；
自举：`<root>\logs\bootstrap.log`。

**Q：客户端报 `pi-ai stream idle timeout after 300000ms`？**
客户端只看**真正的 chunk**，SSE 注释 `: ping` 不算。网关从 4.0.62 起在静默时发 `delta: {}` 空帧
（`stream_keepalive_ms`，默认 20 s），能重置这类看门狗。若仍报错，把该 provider 的
`streamIdleTimeoutMs` 调大（本机 DSH 里 trae2api 配的是 900000），或把 `stream_keepalive_ms` 调小。

**Q：界面长时间没有字出来，看着像「卡死」？**
先分清三件事：

| 现象 | 判据 | 处置 |
|---|---|---|
| 上游**零事件**（一段事件都没有） | `[watchdog] 连续 …ms 无上游事件` + journal 里 `status=idle_timeout`，且 `reasoningChars` 为空 | 偶发上游流式失效；`idle_timeout_ms`（生产 240 s）会兜底断开。要更快失败就把它调小 |
| 上游**一直在思考**（有 reasoning 增量） | journal `reasoningTokens` 很大、耗时很长但 `status=ok` | 正常。实测 DeepSeek-V4-Pro 单轮思考 25.7 分钟、输出 134,997 tokens（含思考） |
| 事件在流但客户端不渲染思考 | 面板「请求日志」有 reasoning 字符数，界面无字 | 客户端展示设置问题，不是网关 |

**Q：返回 `finish_reason: "length"` / 正文突然断在半句？**
说明打满了该模型在本通道的输出上限（不是网关截断）。判据是 `completion_tokens` 恰好等于 `max_tokens`
（DeepSeek-V4-Flash / qwen-3.6-plus / glm / kimi / minimax 都是 16,000）。客户端可按 `length` 自动续写。
DeepSeek-V4-Pro 标 128K（官方 384K），其余按 16K。

**Q：只出思考、正文 0 字符（journal `status=empty_content`）？**
思考与正文**共享同一份输出预算**，模型把 16K 全用在思考上就一个字正文都不剩。
三种处置：换思考更少的模型；把 `reasoning_abort_chars` 设成正数（思考超限且无正文就掐断重试）；
在提示词里要求「先给结论再解释」。

---

## 8.5 安全底线：没有口令就不启动

`panel_password` 同时是面板登录口令和 `/v1/*` 的 Bearer key。它为空、或还是模板占位值（`CHANGE_ME` 等）时，
网关**直接拒绝启动**（退出码 2），并在日志里打印修法：

```
============ 启动中止：没有设置面板口令 ============
  修法任选其一：
   1) 删掉 data/config.json 后重启：会自动生成随机口令并打印在日志里；
   2) 手动填：{"panel_password":"你的口令","api_key":"同一个口令"}
   3) 仅本机临时调试：先 set TRAE2API_ALLOW_NO_AUTH=1 再启动（会持续告警）
```

- 首次安装不会碰到它：`data/config.json` 不存在时会自动生成 16 位随机口令；
- 口令短于 8 位只告警不拦（兼容既有短口令）；
- 保活脚本识别退出码 2 会**停止重试**，避免刷日志；改好配置后重启计划任务即可；
- 面板登录有防爆破（同 IP 10 分钟 10 次失败），口令正确时永远放行。

---

## 9. 免责声明

本项目仅用于把**你自己账号**的客户端通道封装成标准接口，请遵守上游服务条款；
仓库不包含任何第三方二进制、证书或账号凭据。
