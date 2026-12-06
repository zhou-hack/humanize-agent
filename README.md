# humanize-agent

一个具备长期记忆、真实工具调用和本机 Web UI 的 TypeScript Agent。

humanize-agent 会把持续交互中有价值的信息保存下来，并在后续对话中自然使用。项目包含三级记忆、Agent 主循环、工作区文件工具、命令权限控制、交互 CLI，以及接入真实 Agent 的 Vue Web UI。

> 项目仍在开发中，接口和行为可能调整。请勿直接用于生产环境或处理敏感信息。

## 功能概览

- **三级记忆**：`MEMORY.md` 核心记忆、近 72 小时会话索引、可检索的长期历史。
- **完整 Agent 循环**：连续对话、流式输出、思考增量、工具多轮调用、取消超时和会话恢复。
- **三种模型协议**：Anthropic Messages、OpenAI Responses、OpenAI Chat Completions。
- **工作区工具**：读取、编辑、搜索、路径查询、建目录、移动和删除，支持工作区切换。
- **两档权限**：`workspace` 与 `approval`，包含只读命令白名单、模型安全审核和人工审批。
- **主动提问**：`ask_user` 工具支持单选、多选、是非题与自由输入，Web UI 以问卷卡片呈现；编码任务会先拆解需求，仅在有实质歧义时提问。
- **多 Agent 模式**：从左侧栏进入后，主管（Lead）可按模型名把任务并行派给成员（Worker）；默认关闭，此时是单 Agent。
- **真实 Web UI**：SSE 对话、工具轨迹、思考展示、推理强度、严格归档、只读历史和安全 Markdown。
- **可扩展资源**：内置 Skill、本地 stdio MCP，以及网页搜索（Tavily 优先，自动回退 Bing）。

## 快速开始

### 1. 环境要求

- Node.js >= 22.13（记忆模块使用内置 `node:sqlite`）
- npm

安装后端依赖：

```bash
npm install
```

如需使用 Web UI，再安装前端依赖：

```bash
npm --prefix src/ui install
```

### 2. 配置模型

在项目根目录创建 `.env`。该文件已被 Git 忽略，不要提交真实密钥。

使用 Anthropic Messages 协议：

```dotenv
LLM_PROVIDER=anthropic

ANTHROPIC_BASE_URL=
ANTHROPIC_API_KEY=your-api-key
ANTHROPIC_MODEL=your-model
ANTHROPIC_MAX_TOKENS=4096
```

或使用 OpenAI 协议：

```dotenv
LLM_PROVIDER=openai

OPENAI_BASE_URL=
OPENAI_API_KEY=your-api-key
OPENAI_MODEL=your-model
OPENAI_MAX_TOKENS=4096
OPENAI_API_MODE=responses
```

`OPENAI_API_MODE` 仅支持：

- `responses`：OpenAI Responses API，默认值。
- `chat_completions`：OpenAI Chat Completions API。

项目只读取当前 `LLM_PROVIDER` 对应的配置，不提供旧变量别名，也不会在配置错误时静默切换协议。

多 Agent 模式下成员直接用模型名指定模型：没有单独配置的模型名沿用主管的协议和 Key，只换模型名；需要换协议或 Key 时在 Web UI 设置面板的“成员模型”里添加。首次启动会把上面的配置自动迁移为主管档案（`id` 为 `lead`），之后保存的配置写入 `src/data/llm-profiles.json`（已被 Git 忽略）。CLI 没有档案文件，成员填的模型名始终沿用主管的客户端。

### 3. 启动 CLI

```bash
npm run cli
```

命令会先构建 TypeScript，再进入连续对话。默认工作区：

- Windows：`~/Documents/humanize-agent-work`
- Linux / macOS：`~/humanize-agent-work`

| 命令 | 作用 |
| --- | --- |
| `/help` | 查看可用命令 |
| `/cd <路径>` | 切换工作区；无参显示当前工作区 |
| `/permission [workspace\|approval]` | 无参切换权限，带参精确设置 |
| `/exit` | 退出 |
| `Ctrl+C` | 取消当前请求 |

Agent 通过 `ask_user` 提问时，终端会列出编号选项：单选输入编号，多选用逗号分隔，是非题输入 `y/n`，输入 `/skip` 跳过全部问题。

### 4. 启动 Web UI

```bash
npm run ui
```

打开 `http://127.0.0.1:3210`。服务仅监听本机，API 密钥、工作区文件和 SQLite 均保留在 Node 服务端。

Web UI 已接入：

- 真实流式回复、思考过程、工具调用轨迹和 token 用量。
- 多行输入、安全 Markdown、任务停止和人工审批。
- Agent 主动提问：单选、多选、是非题和自由输入的问卷卡片，可提交或跳过。
- 工作区切换：点击输入框下方的工作区按钮会直接由服务端拉起系统文件夹选择对话框（Windows 为带地址栏与侧边栏的新式对话框，另支持 macOS / Linux），不可用时退回页面内目录浏览；另有 `workspace/approval` 权限切换。
- 侧栏左下角的设置图标可在线配置模型（协议、模型名、Base URL、API Key、接口模式、最大输出 token、上下文长度），保存后无需重启即生效。最大输出可选"不限制"（OpenAI 不发送上限；Anthropic 接口必须带上限，按 64000 发送）；上下文长度提供 128K / 200K / 272K / 400K / 960K / 1M 预设，默认 272K。配置写入本机 `src/data/llm-profiles.json`（已被 Git 忽略，页面只显示 Key 末 4 位），优先级高于 `.env`；旧的 `src/data/llm-settings.json` 在首次启动时自动迁移为主管档案；任务运行期间不能修改。同一面板的“成员模型”可添加需要换协议或 Key 的成员模型，并逐个测试或删除。输入框里键入 `@` 可引用模块或历史对话，引用会以小卡片显示。面板里的“测试连接”会用当前表单（无需先保存）发一条极小的真实请求，依次测试流式和非流式两条路径（命令审核、对话压缩、总结走非流式），显示是否可用、首字与耗时、是否返回思考和 token 用量，失败时给出排查提示，会产生两次极小的调用费用。未配置模型时服务也能启动，首次打开页面会自动弹出设置面板。
- 上下文用量（以模型返回的真实 token 数为准，首次无数据时粗略估算）达到窗口的 95% 时，自动把较早的对话压缩成摘要，只保留最近的消息后继续，并在对话中提示。压缩只作用于本次运行的上下文，不会改动已保存的历史记录。
- 推理强度设置；同一次任务的所有工具轮使用相同档位。
- 新建对话时严格归档当前会话，归档失败不会清空当前页面。
- 只读历史对话，不支持修改、恢复或写入历史。

开发模式可在两个终端分别运行：

```bash
npm run ui:api   # 后端：http://127.0.0.1:3210
npm run ui:dev   # 前端：http://127.0.0.1:5173，/api 自动代理
```

仅构建产物：

```bash
npm run ui:build
```

后端输出到 `dist/ui/server/`，前端输出到 `dist/ui/web/`。

## 记忆与会话

记忆数据默认保存在 `src/data/memory/`，由 SQLite 单库和 `MEMORY.md` 组成，不维护多套存储之间的同步逻辑。

- **核心记忆**：新会话注入稳定、长期有效的用户偏好和重要事实。
- **短期记忆**：新会话注入近 72 小时已总结会话的标题与摘要索引。
- **长期记忆**：更早历史不自动注入，由 Agent 按需进行全文检索和时间分页。
- **会话归档**：Web UI 新建对话时，严格按照“总结成功 → 关闭旧会话 → 创建新会话”执行；总结失败会保留原会话和页面现场。
- **时间上下文**：每条用户消息发往模型前都会注入当前本地时间、UTC 偏移和时区；SQLite 仍保存用户原文，不写入时间前缀。

工具结果和网页内容按不可信输入处理，不能直接成为核心记忆写入依据。

## 权限与命令审核

### 权限模式

| 模式 | 行为 |
| --- | --- |
| `workspace`（默认） | 提供工作区内的专用文件工具和只读命令白名单；白名单外命令经模型审核，不危险才执行，危险或审核失败直接拒绝。 |
| `approval` | 继承 `workspace` 能力，并允许本机绝对路径的非敏感只读查看；白名单外命令经模型审核，不危险直接执行，危险或审核失败转人工审批。 |

只读白名单使用固定 argv 和路径预检，不经过 shell。管道、重定向、串接、命令代换、可写参数和敏感路径不会借白名单直接执行。专用文件工具禁止越界、删除工作区根目录或覆盖移动目标；非空目录必须显式设置 `recursive=true` 才能递归删除。

### 模型自动审核

白名单外命令会由当前主模型进行一次独立审核。审核请求只包含判定规则和命令原文，不带会话历史、记忆或工具，也不写入对话记录。

| 模式 | `dangerous=false` | `dangerous=true` | 审核超时或失败 |
| --- | --- | --- | --- |
| `workspace` | 在工作区内执行 | 拒绝 | 拒绝 |
| `approval` | 直接执行 | 人工审批并标记高风险 | 人工审批 |

批量删除、提权、敏感信息读取或外传、工作区外写入和全局配置修改等会被视为危险。模型审核、固定 argv 和路径预检都不是 OS 沙箱；执行前仍应核对命令、工作目录与潜在影响。

## 多 Agent 模式

默认是单 Agent。Web UI 左侧栏的“多 Agent 模式”可以随时开关，CLI 用 `/team [on|off]`；任务运行期间不能切换。进入后主管是现有 Agent，额外拿到团队工具；任务能并行、彼此独立时，主管用 `delegate_task` 按模型名派活，用 `wait_for` 等成员交付或求助，再用 `send_message` 回复或追加指示、用 `cancel_agent` 终止成员。成员用 `report` 交付后结束本次运行，卡住时用 `ask_lead` 向主管求助。切换模式不会丢失当前对话。

- **成员直接用模型名**：同一个模型名在成员档案里配置过就用那份配置，否则沿用主管的协议和 Key。
- **工具子集**：成员只拿到主管授予的工具；核心记忆写入（`remember`、`forget_memory`）和 `ask_user` 永远不授予，需要用户输入时由主管代问。
- **权限不变**：成员的工具、命令审核和人工审批与当前会话一致，审批卡片标明是哪个成员发起的；所有 Agent 的写操作共用一把写锁，全局串行。
- **预算**：主管 40 轮 / 120 次工具调用；成员默认 8 轮 / 20 次，主管派活时可调整。默认同时最多运行 3 个成员，单次任务最多 6 个。
- **记忆隔离**：成员的对话和工具轨迹不写入主会话，只进同库的团队表；成员的思考、输出和工具调用在 Web UI 的“执行轨迹”里按成员分页签显示。
- **污染标记传递**：成员读过文件、网页或命令输出后，它的交付带污染标记，主管读到后本轮同样不能写核心记忆。
- **频道**：运行中可以直接插话。Web UI 的输入框里键入 `@` 会列出成员，选中后写内容发送，消息直接进频道，不等任务结束；CLI 在运行中输入 `@成员名 内容` 效果相同。不以 `@` 开头的消息照旧排队，任务结束后发给主管。
  - `@` 某个成员：只投递给它并抄送主管。
  - 不 `@`：发给所有人。主管决定是否分派；每个成员最多回应一次，回 `pass` 表示与自己无关，不进入频道。
  - 私聊：只有接收方、主管和你能看到。其它成员看不到。
  - 成员的频道消息按不可信输入处理；你和主管的消息是直接指示。
  - 频道消息在 Web UI「执行轨迹」的「频道」页签里，私聊带「私聊」标记，带污染标记的显示「不可信」。

- **卡住检测**：系统按规则判定成员疑似卡住，不额外调用模型：重复调用 ≥ 2 次、连续 2 批工具调用全部失败、连续 3 轮只读无写入、已用 70% 轮数或调用次数仍未交付、超过派活时填的预估耗时（`estimate_ms`）。命中后主管在 `wait_for` 里收到带原因和最近轨迹的 `stall_alert`；同一成员两次告警至少间隔 2 轮；成员 `ask_lead` 或交付 `blocked` 时下一次告警不受限制。
- **主管介入**：`inspect_agent` 读成员最近几步轨迹；`intervene` 有七种方式——`hint`（把指示插进成员上下文，标注 `[主管 · 介入]`）、`tool`（在成员的权限与工具集下代它执行一次工具，结果以文本插进它的上下文）、`pause` / `resume`、`takeover`（主管模型接手剩余工作）、`escalate`（换成指定模型）、`replace`（终止并重新派一个）。`hint` 与 `tool` 每个成员最多 3 次，超出后只能接管、升级、替换或终止。接管与升级在成员下一个轮边界生效：新模型把此前的过程压缩成摘要，最近 3 次工具结果保留原文，不带思考块和工具块，所以可以跨厂商。
- Web UI 的成员轨迹里显示「疑似卡住」和「主管介入」记录，状态增加「已暂停」，接管后成员的模型名随之更新。

交叉审查和履历属于后续阶段，尚未实现。

## 提示词

**Everything can be configured.** 系统提示、每次对话注入和独立任务提示都可以直接修改，无需改动 Agent 主循环。

固定提示词集中在 `src/prompt/`，不再散落在业务代码中：

```text
src/prompt/
├── loader.ts
├── init.md          # 初始化系统提示、权限、工作区、Skill 和记忆包装
├── session.md       # 每条消息的时间、权限通知和工具轮次注入
└── task/            # 会话摘要与命令安全审核
```

`init.md` 和 `session.md` 使用 `## 模板名` 区分区块，动态值通过 `{{variable}}` 注入。工作区路径、记忆正文、用户消息等运行数据仍由代码生成。

初始化提示词集中在一个文件中，可以直接查看和调整 Agent 的默认行为、工具规则、权限说明与记忆包装：

![init.md 中的初始化提示词配置](docs/screenshots/memory.init.png)

每次对话需要注入的内容也集中管理，包括当前时间、权限切换通知和工具轮次限制：

![session.md 中的对话注入配置](docs/screenshots/memory.session.png)

构建时模板会复制到 `dist/prompt/`，生产加载不依赖源目录或当前工作目录。

## 可选工具与扩展

### 网页搜索

`web_search` 始终可用：默认走 Tavily，没有配置 Key，或 Tavily 认证失败、额度受限、超时、网络错误时，自动回退到 Bing 网页搜索（无需 Key）。回退时结果带 `provider: "bing"` 和 `fallback_reason`。

Tavily Key 有两种配置方式，网页设置优先：

- Web UI：左下角设置 → 网页搜索，保存后立即生效，存放在 `src/data/search-settings.json`（已被 git 忽略）。
- `.env`：`TAVILY_API_KEY=tvly-your-api-key`。

国内网络通常连不上 Tavily（会静默回退到 Bing）。可以给搜索单独配置 HTTP 代理，只作用于 `web_search`（Tavily 与 Bing），不影响模型请求：网页设置里的「搜索代理」，或 `.env` 里的 `WEB_SEARCH_PROXY=http://127.0.0.1:7897`，网页保存的优先。

搜索只返回标题、链接、摘要（Tavily 另有可选 answer），不获取原始网页正文，结果按不可信外部内容处理。Bing 是解析公开结果页，页面改版或被限流时可能失效，此时会返回明确错误而不是空结果。

### 网页读取 `web_fetch`

搜索只返回摘要；需要核对细节时，模型可以用 `web_fetch` 打开某个结果，读取网页正文（去掉脚本、样式、导航后转成纯文本，保留标题层级和列表）。支持 http/https、HTML、纯文本和 JSON，按声明字符集解码（含 GBK）；长页面通过 `offset` / `next_offset` 分页。与 `web_search` 共用「搜索代理」。

安全边界：拒绝本机、内网、链路本地、云元数据地址（含 `localhost`、`*.local`、`::ffff:` 映射地址）；域名解析结果和每一跳重定向都会重新校验；单页最多读取 2MB。部分网站（如百度百科）会屏蔽自动访问并返回 403，这是网站限制，工具会如实报错。

### Skill

每个内置 Skill 使用独立目录：

```text
src/data/tools/skill/builtin/<name>/SKILL.md
```

文件包含 `name`、`description` frontmatter 和 Markdown 正文。系统只注入技能索引，模型通过 `read_skill` 按需读取完整正文。

### 本地 stdio MCP

在 `src/data/tools/mcp/builtin/servers.json` 中声明服务器。工具以 `mcp__<server>__<tool>` 注册：

- `workspace` 仅加载只读工具。
- `approval` 加载全部工具，副作用调用按写操作串行执行。
- 单个服务器加载失败会警告并跳过，不阻断其他工具。
- 工作区与权限切换复用连接，退出时统一关闭。

构建会复制 Skill 和 MCP 资源到 `dist/data/tools/`。远程 HTTP、SSE、OAuth 和动态工具刷新暂未接入。

## 开发

```bash
npm test           # 全量测试
npm run typecheck  # TypeScript 类型检查
npm run build      # 构建后端并复制提示词、Skill 和 MCP 资源
npm run cli        # 启动 CLI 连续对话
npm run ui         # 启动 Web UI
```

## 文档

- [项目概览与当前实现状态](docs/overview.md)
- [项目协作规则](AGENTS.md)
- [记忆设计](src/memory/DESIGN.md)
- [工具调用设计](src/tools/tool_calling/DESIGN.md)
- [工作区管理](src/tools/tool_calling/workspace_manager.md)