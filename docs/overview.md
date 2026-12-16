# 项目概览

> 最后更新：2026-12-09

## 定位

humanize-agent 是一个专注长期记忆的 Agent。核心目标不是堆砌工具数量，而是让 Agent 在持续交互中记住有价值的信息，并在之后的对话里自然地用上。

记忆、工具调用、LLM 适配和 Agent 主循环已完成，并已提供交互 CLI 与真实 Web UI。可分别通过 `npm run cli`、`npm run ui` 使用；安装、模型配置、权限、记忆和扩展资源的完整入口说明见根目录 `README.md`。

## 技术栈

- 语言：TypeScript（ES2022、NodeNext ESM、strict 模式）
- 运行时：Node.js >= 22.13（记忆模块依赖内置 `node:sqlite`）
- 存储：SQLite（FTS5 trigram 全文索引）+ `MEMORY.md` 文件
- LLM SDK：`@anthropic-ai/sdk`、`openai`（均为官方 SDK）
- 参数校验：Ajv
- Web UI：Vue 3、Vite、原生 SSE；Markdown 使用 `marked + sanitize-html`
- 对话与历史消息共用 Markdown 渲染器，网页链接默认在新标签页打开，页内锚点和邮件链接保留原有行为。
- 赛事卡片：成长助手默认提示词引导模型按赛事分行，区分校内和主办方截止时间。表格中有赛事、比赛或竞赛名称列，并含状态或时间列时，按行显示卡片。保留原文链接和其他字段，不改写消息或实时刷新报名状态。
- 测试：Vitest

## 目录结构

```text
src/
├── agent/                  # Agent 主循环，已完成
│   ├── index.ts            #   记忆、LLM、工具编排与上下文控制
│   └── events.ts           #   Agent 事件与团队事件的类型定义
├── team/                   # 多 Agent 团队，已完成
│   ├── orchestrator.ts     #   成员生命周期、并发排队、频道投递、事件分发、污染标记传递、团队预算、介入与接管
│   ├── stall.ts            #   卡住检测：六个信号、去抖、介入上限
│   ├── guide.ts            #   主管提示里的可用模型清单与团队履历文本
│   ├── channel.ts          #   频道消息模型与投递规则（@ 指定、广播、私聊）
│   ├── host.ts             #   会话里的团队入口：注册主管工具，每次运行开一个编排器
│   ├── tools.ts            #   主管工具与成员工具定义
│   ├── store.ts            #   团队表（与记忆同库）
│   └── types.ts            #   主管事件与团队能力接口
├── cli/                    # 最小交互 CLI，已完成
│   ├── index.ts            #   生产依赖组装与启动入口
│   ├── repl.ts             #   readline 连续对话、斜杠命令与审批
│   ├── session.ts          #   默认目录、工作区与权限切换
│   └── summarize.ts        #   LLM 增量总结器
├── ui/                     # Vue 3 真实 Web UI，已完成
│   ├── src/                #   对话、权限、审批、工具轨迹与 SSE 客户端
│   ├── demo/               #   独立静态交互原型（effort-slider.html 思考强度滑块）
│   └── server/             #   本机 Node API、Agent 编排与静态产物托管
├── relay/                  # Agent Relay 客户端，已完成
│   ├── client.ts           #   域名解析成 IP 后直连、Ed25519 请求签名、配对、领取任务、事件与文件
│   └── computer_sync.ts    #   电脑界面续聊的同步记录：对话与会话的对应关系、待同步的消息
├── bridge/                 # 手机转交的桥接，已完成
│   ├── bridge.ts           #   配对流程与主循环（领取任务、提交结果），向界面报告状态
│   ├── identity.ts         #   设备身份：Ed25519 密钥对、DPAPI 加密的私钥、运行锁
│   ├── executor.ts         #   单个任务的执行：附件、事件转发、互动、交付文件
│   │                       #   （执行时记下本机对话对应的 Relay 会话）
│   ├── agent.ts            #   调用本机后端的桥接通道
│   └── index.ts            #   命令行启动入口（npm run bridge）；日常在网页的设置面板里开启
├── llm/                    # LLM 适配层，已完成
│   ├── types.ts            #   统一 LlmClient / LlmRequest / LlmResponse 协议
│   ├── with_model.ts       #   同一客户端固定使用指定模型名（成员沿用主管客户端时用）
│   ├── anthropic/          #   Anthropic Messages API 适配器
│   └── openai/             #   OpenAI Responses + Chat Completions 适配器
├── tools/
│   ├── index.ts            # 内置 Skill/MCP bundle 聚合加载与统一关闭
│   ├── types.ts            # 内置资源加载协议
│   ├── skill/              # SKILL.md 与 read_skill 加载器
│   ├── mcp/                # servers.json 与 stdio MCP 适配器
│   └── tool_calling/       # 工具调用层，已完成
│       ├── registry.ts     #   工具注册与 Ajv 参数校验
│       ├── executor.ts     #   调度、超时、读写串行屏障、结果截断
│       ├── file_tools/     #   工作区文件工具
│       ├── command_tools/  #   只读 argv 白名单、三档权限命令工具与可选 LLM 命令审核
│       ├── web_search.ts   #   Tavily 网页搜索工具
│       └── workspace_manager.ts  # 默认目录与选择目录管理
├── growth/                 # 成长账本、后台抽取与查询工具
├── memory/                 # 记忆模块，已完成
│   ├── store.ts            #   SQLite schema、会话与消息读写、FTS5 索引
│   ├── core.ts             #   MEMORY.md 核心记忆读写与容量控制
│   ├── recent.ts           #   近 3 天会话索引
│   ├── search.ts           #   长期记忆检索与时间分页
│   ├── summarize.ts        #   闲置增量总结
│   ├── media.ts            #   表情包保存与检索
│   ├── tools.ts            #   8 个原生记忆工具
│   └── index.ts            #   MemoryService 统一入口
├── prompt/                 # Markdown 提示词资源与同步模板加载器
│   ├── loader.ts           #   固定名称加载、缓存、标题区块提取与变量替换
│   ├── init.md             #   全部 Agent/会话初始化提示，按二级标题分区块
│   ├── session.md          #   全部对话注入，按二级标题分区块
│   └── task/               #   会话摘要与命令审核独立任务提示
├── sandbox/                # OS 沙箱，暂缓
└── data/                   # 运行时数据与工具资源
    ├── memory/             #   MEMORY.md 与 memory.db
    ├── multimedia/         #   表情包等多媒体文件
    └── tools/
        ├── skill/builtin/  #   内置 Skill；其他子目录可用于外置 Skill
        └── mcp/builtin/    #   内置 MCP 清单与服务；其他子目录可用于外置 MCP
```

## 模块进度

| 模块 | 状态 | 说明 |
| --- | --- | --- |
| 记忆 `memory` | 已完成 | 三级记忆、SQLite 持久化、增量总结、表情包、8 个原生工具 |
| 工具调用 `tool_calling` | 已完成 | 注册校验调度、10 个文件工具、三档权限命令工具、Tavily `web_search`、工作区管理 |
| LLM 适配 `llm` | 已完成 | Anthropic、OpenAI Responses、OpenAI Chat Completions，统一协议与五档 effort 映射 |
| Agent 主循环 `agent` | 已完成 | 串联记忆、LLM 与工具，支持 8 轮工具与 20 次调用硬限制、取消、恢复和上下文预算；事件带 `agentId`，支持成员模式、轮间插入消息与暂停门 |
| 提示词资源 `prompt` | 已完成 | 初始化与对话注入分别集中于 `init.md`、`session.md`，独立任务使用 `task/`，构建同步到 `dist/prompt` |
| 团队 `team` | 暂停使用 | P0 基础、P1 派活、P2 频道、P3 监督、P4 成长已完成（按模型名派活、成员工具子集、污染标记传递、团队表、成员 `send_message`、用户 `@` 成员、频道视图、卡住检测、`inspect_agent` 与 `intervene`、跨厂商接管、`review_result` 履历、`request_review` 异构审查、档案单价、团队运行回看）；设计稿见 [multi-agent.md](multi-agent.md) |
| CLI 对话入口 `cli` | 已完成 | 连续对话、流式输出、`/cd` 工作区切换、两档权限与命令审批 |
| Web UI `ui` | 已完成 | Vue 3 + 本机 Node 服务，真实 Agent SSE、工具轨迹、审批、停止、新建对话保留旧会话、历史回看与继续对话、权限与工作区切换、安全 Markdown，生产静态托管；轨迹抽屉按成员分页签 |
| 手机转交 `relay` + `bridge` | 已完成 | 连接 Agent Relay：域名解析成 IP 后直连、Ed25519 签名、扫码配对、领取任务并交给本机后端执行、转发事件与互动、回传结果和文件；在 Web UI 的设置面板里配置 Relay 地址、开启与关闭、扫码和解除绑定，也可以用命令行启动；见 README 的「手机转交」一节 |
| 沙箱 `sandbox` | 暂缓 | 强隔离延后，当前命令权限不构成安全边界 |
| 内置 MCP / Skill | 已完成 | `SKILL.md` 索引与 `read_skill`、本地 stdio MCP 发现调用、权限过滤和连接生命周期；远程 MCP 预留 |

## 已实现能力细节

### 普通对话中的人生存档

Web 在进入回溯或圆桌时随 `life_start` 返回核对过的原话。历史消息接口只在相应用户消息上附加仍有效的存档来源，按当前页位置关联。直接点名的消息可以据此重新开始。来源不复制到工具结果，模拟回复也不会写回历史。

对话内可展开「当时的原话」。点击邀请时界面用日期分隔临时交流，不把按钮标题当成用户发言。首轮回复下的追问只追加到草稿。圆桌按发言人排版，选择推演按 A、B 与回访排版，格式不匹配时完整显示 Markdown。退出后恢复普通草稿，重开时从原存档开始。

明确指定时间且能定位存档时，或紧接同一会话的邀请作肯定答复时，Agent 直接进入临时交流。普通建议仍使用工具按钮。首条文字前的 `life_start` 事件携带服务端核实的来源日期、入口 ID 和场景，适用于直接进入、按钮进入及后续回复。

临时消息与普通消息分开存放，只渲染在进入存档的对话下方。回溯的首条回复和后续消息都按来源日期署名为「X月X日的你」，并显示独立的「AI」「回溯」标签。退出后恢复普通对话的模型署名。历史页模拟发言直接走存档请求，绕过普通续聊流程。点击「返回历史对话」可回到原记录。

本人明确提到「上个月的自己」、去年或具体年月日时，按消息写入的本地日期在该时段内查找问题。分身收到的问题标为 AI 提炼，和逐字原话分开。明确要求「不要记」的当条消息跳过成长与问题抽取，保留普通聊天历史。

聊天页的 `life.js` 只识别成功的结构化工具结果，在普通回复下方放置按钮。历史回看可传 `life.historyId`，服务端核对邀请所属会话，直接读取材料，不切换当前对话、不重开归档、不写入工作区。点击时暂存输入框草稿与引用，复用原来的消息流和停止操作。模拟期间隐藏工作区、权限和推理强度控件，禁止重试、改写和排队。返回后移除临时消息并恢复草稿。

成长后台任务在同一次抽取中分别整理成长事件和可回看的本人问题，兼容原有数组结果。SQLite 的 `life_questions` 和 `life_offers` 通过消息外键随撤回清理。成长记录被更正或删除后，相关原话也从推荐中排除。

Web 主 Agent 在 `src/agent/life.ts` 用核心条目、近 72 小时摘要和 SQLite 历史检索筛选本轮候选。核心条目只保留相关内容的指纹，关联的成长原话在使用时再次核对。旧对话没有快照时只用原话。普通回复可调用一次 `offer_life_save`，不等待用户。点击后仍走 `POST /api/runs`，携带 `life: { id, start }`，在当前 Agent 内单独构造无工具请求。直接点名重逢时，仅将点名的那条消息作为刚刚分享的近况带入本次交流。点击或接受重逢邀请不会带入之前的日常聊天。圆桌将本轮用户发言作为公开议题，推演以当下选择为起点。模拟内容临时保留，不写入普通消息、摘要、成长抽取和手机同步。

宽度不超过 860px 时，侧栏与执行轨迹共用遮罩，一次只打开一个。返回宽屏时恢复桌面布局。

Web UI 使用 `v-page-motion` 在切换对话、设置子页和成长档案视图时播放过渡。切换时复用原有组件，消息追加和列表轮询不触发动画。系统开启减少动态效果时跳过过渡。

`GET /api/growth?reviews=1` 在第一页附带 `reviews.week` 和 `reviews.term`。`src/growth/review.ts` 按本地日期统计全部记录，排除未来事件，跨期按目标名称取最新状态。学习、项目、竞赛和实习记录可作为行动线索。近 14 天未更新且没有目标名称或技能匹配的进行中目标会生成跟进问题。结果附带来源会话和引用编号，查询时从当前账本生成，避免留存已删除或更正的内容。

`src/weixin/weekly.ts` 匹配本人私聊的独立文本命令。仅订阅后才将最近一次私聊的上下文令牌随绑定保存，取消时清除。长轮询之间检查周日 20–22 时与周一 8–20 时补发窗口，以周日日期作为投递键，先落盘再发。停止接收时不推送。上一份已发复盘在内存保留到下一条消息，最长 24 小时，只作为接话提示，不以用户身份写回账本。

`GET /api/growth/card?period=week` 或 `period=term` 读取当前 PNG 图卡，响应禁止缓存。`src/growth/card.ts` 使用本机字体和 `@napi-rs/canvas` 绘制。微信手动查询、订阅和模型工具 `send_growth_card` 共用同一渲染器。模型可按需发送当前周或学期的图卡，与附件共享单轮发送限制，无法操作订阅。命令和订阅在绘图失败时退回文本。每条经历可关联多个技能，技能条长度按排名第一的次数归一化，不能视为掌握程度。

`GrowthDialog.vue` 在首次分页时请求两份复盘。`GrowthCards.vue` 展示本地 PNG、完整经历及目标来源，提供图片下载、打卡和 AI 复盘入口。窄屏将图卡与明细改为上下排列，生成失败时显示文字统计。

### 微信 iLink Bot

`npm run ui:hot` 在构建后以 `--weixin-hot` 启动本机服务。`hot.ts` 在每条有效私聊消息开始时读取 `reply.ts`、`attachment_tools.ts` 和 `send_file.ts`，仅在内容变化时用 esbuild 将这三个模块一起编译到内存。新模块加载成功后切换，编译或初始化失败时保留旧处理器。普通对话与文件命令共用同一版本。连接、消息去重、会话库与工作区写锁保留在原进程。协议层、运行时及共享依赖仍需重新构建并重启。默认启动方式不加载热更新模块。

微信设置只轮询微信连接状态，显示绑定、验证、启停和异常信息。工作目录在聊天输入框下方切换。私聊通过身份和去重校验后立即并行调用 `getconfig` 和消息处理流程，拿到 `typing_ticket` 后用 `sendtyping` 开始并每 5 秒续期，最终取消。输入提示失败不阻断回复。

对话列表连续请求失败 5 次才显示「连接失败，请检查服务是否仍在运行」。重试期间保留已有列表和提示，成功后清零计数并移除提示。

网页复用侧栏每秒一次的历史列表轮询，检测到当前微信对话的 `last_message_at` 更新时，从已读取的原始消息偏移量补读，保留跨页工具调用配对。只有阅读位置接近底部时才跟随新消息，切换会话后丢弃旧请求的响应。

Web UI 使用独立的 `#/settings/model`、`#/settings/search`、`#/settings/weixin` 和 `#/settings/relay` 子页面。模型与搜索分别保存。微信绑定二维码由浏览器本地生成，侧栏标识微信来源。切换设置页面会保留聊天草稿。

`src/weixin/ilink.ts` 对接腾讯个人扫码、登录状态、消息长轮询及文字回复。`runtime.ts` 管理登录、验证码、游标、去重、重试与停止。Web UI 的 `GET /api/weixin` 仅返回界面所需状态和待扫码内容，`POST /api/weixin` 接受 login、verify、start、stop、forget 操作。登录凭证和游标只保存在已忽略的 `src/data/weixin.json`，后端监听成功后自动为已绑定账号启动接收。手动停止仅本次运行有效，未绑定或绑定读取失败时不会启动接收。

`attachment_tools.ts` 向已绑定本人私聊的模型提供 `create_weixin_file` 和 `send_weixin_file`。模型依据私聊上下文判断发送意图并填写工作区相对路径，服务端不按句式、文件名是否出现在本轮或创建时间筛选。引用、外部内容、歧义和重试由模型结合提示处理。运行时固定收件人与当前消息上下文，去重入站消息，每轮最多尝试一次附件投递。`send_file.ts` 校验工作区路径、普通文件、常见凭证路径和 20 MiB 上限。`ilink.ts` 经微信 CDN 上传加密字节。私聊命令 `/发文件 <工作区相对路径>` 直接走同一文件校验。网页没有这些工具。

`reply.ts` 将扫码本人私聊送入独立的 enco 对话，沿用模型和成长账本，每轮从 `CliSession.workspaceAccess()` 取得网页当前目录对应的文件、命令工具、权限说明和共享写锁。执行前持久化消息去重标记，避免重试导致重复写入。微信来源不参与网页默认会话选择。网页接手续聊、归档或删除后，下一次微信消息另开一条。协议参考[腾讯文档](https://github.com/Tencent/openclaw-weixin/blob/main/docs/protocol_zh_CN.md)。

`incoming.ts` 处理本人私聊的图片、语音、文件与视频，先校验微信 CDN 地址，限制流式下载大小，解密并按可用的长度和 MD5 验证文件。单条消息最多 8 项、合计 20 MiB，存入当前工作区 `inbox/weixin/<随机编号>/<文件名>`，同名附件互不覆盖。发回旧版收件目录里的附件时去掉系统添加的编号，并对还原后的名称执行凭证检查。语音优先采用微信转写，缺失时尝试 Windows 离线识别。图片合计 4 MiB 内通过本轮 `LlmImageBlock` 发送至 Anthropic、OpenAI Responses 或 Chat Completions，模型拒绝图片时以文字和路径重试。会话库保存路径与转写，不保存媒体字节、CDN 下载参数和密钥。视频只提供路径。

`send_weixin_file` 按扩展名或 `kind` 选择图片、视频、语音或普通附件。`ilink.ts` 分别设置上传媒体类型和消息项类型。`voice.ts` 使用 `silk-wasm` 编解码，发语音时使用已有录音，Windows 离线识别器通过标准输入接收音频。语音与附件共享单轮发送限制。

微信命令固定使用 `workspace` 工具和权限提示，共用网页工作目录与写锁。网页切换为 `approval` 时独立构建网页工具，微信不接收人工审批回调。自动审核判定为危险或审核失败时直接拒绝。

### 记忆

采用三级记忆，全部基于 SQLite 单库加查询视图，不做多存储同步：

- 核心记忆 `MEMORY.md`：新会话全量注入，稳定编号 `m<n>`，支持单条纠正与删除，3 万 Token 硬上限，敏感信息拦截。
- 短期记忆：近 72 小时已总结会话的 `title + desc` 索引，新会话第一轮自动注入。
- 长期记忆：更早历史不自动注入，由 Agent 按需检索，支持关键词全文检索（中文子串可用）和 7 天时间分页。
- `npm run growth:eval` 将八学期虚拟事件直接写入内存数据库，每题独立设置上下文，只注册 query_growth，检查来源会话、答案关键词与回答中出现的年月，兼容中文数字和阿拉伯数字。该评测不包含抽取环节。
- `npm run growth:check` 构建后运行 `scripts/check_growth.mjs`，只注册成长查询工具，在临时环境用同一问题检验空账本回答、历史日期归属、技能和目标抽取、两个来源会话命中与回答关键词。
- 打开空白首页时，若成长账本为空且没有待处理或失败的消息，自动显示建档引导。用户可以跳过，空档案的「我的记录」仍提供入口。查看历史、引用和四年示例不触发引导。
- 首页使用本地时间和星期选择问候，跨天自动更新日期。草稿存在时保持标题和提示语稳定。
- 「enco」首页在侧栏展开时显示像素书包和小号字标，收起后两者移至顶部。首页提供打卡、档案和材料入口，以及复盘、简历、面试和方向探索四个问题模板。模板卡片直接显示标题和用途。成长档案按我的记录、本周打卡、导入材料和四年示例切换，弹窗内保留表单草稿。档案中的打卡表单和五项技能入口追加到当前草稿，不自动发送。
- 网页侧栏「成长档案」在本地按时间汇总技能证据和最新目标状态，可回看来源会话。至少三项技能时展示雷达图，半径表示相关事件数，最多展示六项。四年示例使用独立的静态虚拟记录，按学期累计展示。`scripts/growth_demo.mjs` 给同一问题分别传入空数组和截至各学期的日期及原话，生成 growthAnswers.json。页面只展示预生成回答，不在浏览时调用模型。
- 周期小结按本地周一至周日、春季（2–7 月）、秋季（8 月至次年 1 月）和自然年聚合，目标取所选范围内最新状态。按需导出纯文本，复盘草稿沿用筛选条件。
- 时间线提供内联编辑器，保留原话并标记已更正记录，移除需再次确认。档案更正与删除使用 PUT / DELETE `/api/growth/:id`，必须带来源消息编号和版本号。仅修改派生记录，技能、目标和版本在同一事务内更新。任务期间或版本过期返回 409。
- GrowthMaterial 支持本地 UTF-8 TXT、MD、CSV 和粘贴文本，修改材料后清除旧候选。预览描述补充技能字段与原文均有的技术名，用户核对日期与描述后将勾选项追加到输入框，确认发送后走正常的成长抽取流程，原文件不会作为附件保存。

- `POST /api/growth/initialize` 仅在没有记录和待处理消息时可用。将本人填写的 study、interest、goal 和独立的来源对话在同一事务内写入，不切换当前对话，不调用模型。建档来源标记为 `growth`，在历史列表分页前排除，不可续聊。兼容已被自动改名且未续聊的旧版建档来源。打开旧建档链接会进入成长档案，初始资料显示「建档填写」。
- `POST /api/growth/preview` 接收最多 12000 个字符，调用无工具的模型请求，校验原文和日期后仅返回候选项，不创建会话或档案。预览和后台抽取每次调用模型最多等待 120 秒。
- 网页档案接口 `GET /api/growth` 通过 offset 分页读取成长账本，返回 events、has_more、pending 和 failed，未启用时返回 503。
- 成长账本：CLI 和网页每轮正常完成后按用户消息 ID 入队，单独调用配置模型（额外计费），只传用户原话与本地日期，不传助手回复、工具结果或会话摘要。growth_jobs 持久化待处理任务，每条最多尝试三次，启动恢复未完成任务。growth_events、growth_skills、growth_goals 在 memory.db 内按事件追加，原消息撤回时级联清除。每条记录带有包含事件和来源消息双编号的 citation，供回答引用。网页保留正文内的引用编号，原话可在成长时间线查看。只读工具 query_growth 按本地日期闭区间、类型、技能和目标筛选，每页 20 条，附证据与来源编号。
- 会话管理：每条消息即时落库，闲置 15 分钟增量总结，1 天会话生命周期。重启后未到期的活跃会话继续计时，已到期或已关闭的会话补做未完成的总结。新建对话直接创建独立会话，旧会话保留并继续计时。自动轮换保留原有容错行为。归档查询覆盖全部 closed 会话（包括空标题旧数据），以 `(lastMessageAt, id)` 复合游标稳定分页。
- 表情包：长期保存文件与情绪、适用场景元数据；普通图片只提炼文字不落盘。
- 防注入：核心记忆写入只依据用户消息，工具结果和历史内容触发 `untrustedSeen` 后禁止写入。

### 工具调用

- 统一 `ToolDefinition` 协议，`effect: read / write / send` 决定并行与串行屏障。
- 写操作串行由 `WriteLock` 承担：`ToolExecutor` 可注入同一把锁，多个 Agent（主管与成员）的写操作全局串行，读操作仍并行；某次写工具超时后，共用这把锁的所有执行器一起停用写队列。排队等锁期间运行被取消的写操作不再执行。`repeatable: true` 的工具（如 `wait_for`）相同参数重复调用不进入重复调用拦截。
- 文件读取与查询：`get_workspace_directory`（`pwd`）、`list_directory`（`ls/dir`，省略 `path` 或传 `.` 读取当前目录，并返回 `workspace_root`）、`read_file`（字节分页或 inclusive 行范围）、`search_text`、`stat_path`、`find_path`。
- 工作区写入：`edit_file`（精确替换、原子写入、乐观冲突检测）、`create_directory`（`mkdir`，父目录必须存在且不覆盖）、`move_path`（`move`，不覆盖目标且禁止移入自身）、`delete_path`（`delete`，默认删除文件或空目录，非空目录须显式 `recursive=true`）。所有源路径和目标路径都限制在当前工作区内，禁止删除根目录。
- 命令工具三档权限：`workspace`（默认，只读白名单 `run_command`，白名单外命令经模型审核不危险才执行）、`approval`（继承 workspace 的只读白名单并直接放行，白名单外命令经模型审核不危险直接执行，危险或审核失败才需审批）、`open`（任意 shell 命令直接执行）。审批会标记常见删除、移动和重命名命令以及模型判定危险的命令为高风险并明确警告。
- `workspace` 只读命令采用 lexer + 逐命令参数 schema + 路径预检，只接受单命令 argv；非白名单命令、shell 管道/重定向/串接/代换、可写参数、包装器、分页器、未放行的网络命令和敏感路径均返回 `forbidden`，不会隐式升级为审批。路径必须留在当前工作区，递归预检默认上限 10000 项，`.env*`、私钥、凭据、`.git` 和运行时记忆禁止读取。`approval` 额外允许通过本机绝对路径只读查看工作区外的非敏感文件和目录，目标路径仍逐段拒绝符号链接/junction；非递归外部目录列表会跳过私密子项和链接而不跟随读取，`workspace` 的边界不变。
- `workspace/approval` 命令自动审核：CLI/WebUI 启动时用 Agent 主模型的同一个 `LlmClient` 创建审核器，白名单外的命令先向主模型发送一次独立的审核请求（只含判定系统提示与命令原文，不带会话历史、记忆和工具，不写入对话记录，也不计入工具轮数），返回 `{command, readonly, dangerous}`；审核请求固定使用 `medium` effort 和 4096 token 输出上限，不受设置里“最大输出”影响。审核服务故障时工具结果不标可重试，并明确告诉模型“这是系统故障、重试无效、请如实告知用户”，避免它盲目换写法重试。`workspace`：`dangerous=false` 即以系统 shell 在工作区执行（只读或普通写入均可），`dangerous=true` 返回 `forbidden`，审核超时（默认 30 秒）、调用失败、JSON 无效或回显命令与原文不一致均拒绝执行（fail closed）。`approval`：`dangerous=false` 同样直接执行、不再打扰用户，只有 `dangerous=true`（审批卡片标记为高风险）或审核失败时才转人工审批，审核失败不会自动放行。判定提示词注入当前工作区路径与执行 shell，读写工作区外路径、全局安装/配置视为危险；`sensitive` 路径不送审（`workspace` 直接拒绝，`approval` 直接转人工审批）。启用后 `run_command` 的 `effect` 为 `write`（串行执行），超时额外包含审核时间，结果附带 `review` 字段。该审核基于模型判断，不是 OS 沙箱。实现位于 `command_tools/command_judge.ts`。
- 原生命令从可信 PATH 解析为绝对路径，通过 `shell:false` 固定 argv 执行；Windows `dir`、显示用 `cd`、`type`、`Get-Content`、`Select-String` 使用纯 Node 适配器，其中 `dir` 支持安全的 `/B`、`/S`、`/AD` 参数。Git 仅开放指定只读子命令，禁用分页器、fsmonitor、外部 diff/textconv，并隔离外部配置。该入口约束不构成 OS 沙箱。
- `curl` 在 workspace/approval 共享白名单中仅放行单一 HTTP(S) URL 的 GET/HEAD，支持常用静默、重定向、header、User-Agent、HTTP(S) proxy 和超时参数，固定禁用其他协议与 URL globbing；上传、写文件、自定义方法、本地配置和 header 文件读取仍需按模式拒绝或审批。URL 与显式 header 会发送到外部服务，该能力不构成网络隔离。
- Windows 超时终止进程树时，对 `taskkill` 未能终止的失败 PID 逐个兜底；仍失败则保留命令输出并返回 `termination_error`。
- 工作区边界：canonical path、防路径穿越、防符号链接逃逸；`WorkspaceManager` 支持默认目录与用户选择目录。
- 跨平台：文件与搜索均为纯 Node.js 实现，不依赖 `grep`/`rg`，Windows 与 Linux 行为一致。
- 网页搜索：`web_search` 使用原生 `fetch` 调用 Tavily，支持 `query`、1–20 条结果、四档 `search_depth` 和可选 answer；配置 `TAVILY_API_KEY` 后在 `workspace/approval` 均注册，未配置则不显示。默认 30 秒超时，HTTP、网络和响应错误受控且不泄露错误正文，仅返回标题、链接、摘要等精简字段，结果标记为不可信。
- 成长技能位于 src/data/tools/skill/builtin 下，包含 growth-review、growth-resume、growth-interview、growth-paths 和 growth-year。CLI 与网页共用技能索引，以 query_growth 查询本人经历。
- 内置 Skill：`src/data/tools/skill/builtin/<name>/SKILL.md` 提供 frontmatter 与正文，系统只注入索引，`read_skill` 按需读取正文并标记不可信；加载校验 64 KiB、UTF-8、目录名称和链接边界。
- 内置 MCP：`src/data/tools/mcp/builtin/servers.json` 声明本地 stdio 服务器，支持分页发现、原名调用、30 秒默认超时和 `mcp__<server>__<tool>` 命名；单服务器失败警告降级，远程 HTTP/SSE/OAuth 暂未实现。

### 团队（暂停）

CLI 和 Web UI 不再传入团队提供器，网页关闭团队接口与入口。以下保留原实现说明。

- 设计见 [docs/multi-agent.md](multi-agent.md)。默认是单 Agent；Web UI 左侧栏的“多 Agent 模式”或 CLI 的 `/team [on|off]` 进入后，主管（现有 `Agent`，`agentId` 为 `lead`）才在原有工具之上注册团队工具并使用主管预算。切换通过 `CliSession.setTeamMode` 重建主管 Agent，对话历史保留；任务运行期间不能切换，没有派活的运行不产生任何团队记录。
- 模型档案：旧的单模型配置自动成为 `id='lead'`、`tier='strong'` 的档案（首次保存设置后写入 `src/data/llm-profiles.json`）；档案文件优先于旧配置，旧配置优先于环境变量，两者都没有时从环境变量建 lead 档案。成员直接用模型名指定模型：`LlmProfiles.workerClient(model)` 先找非主管档案里同名的模型，找不到就沿用主管的客户端只换模型名；客户端按档案或模型名缓存，保存设置后全部重建。API Key 只回传末 4 位。`LlmConfig` 与 `/api/settings/llm` 保留为只作用于主管档案的兼容接口，`/api/settings/team` 读写完整档案列表和并发上限。
- 主管工具：`delegate_task`（按模型名创建成员并分派任务，立即返回成员 id）、`wait_for`（阻塞到有成员事件或超时，等待期间暂停主管超时计时）、`send_message`（`to` 填成员 id：回复 `ask_lead` 或在成员下一轮工具结果后插入；`to` 填 `all`：发给所有成员）、`cancel_agent`。主管预算 40 轮 / 120 次工具调用。
- 成员工具：`report`（交付并结束本次运行）、`ask_lead`（求助并等主管回复，等待期间暂停成员自身超时）、`send_message`（在频道发言或私聊）。成员默认 8 轮 / 20 次，主管可在派活时调整；单次运行墙钟上限 10 分钟。
- 成员工具子集从会话的同一组工具里按名字挑，权限、命令审核和人工审批不变；`remember`、`forget_memory`、`ask_user` 永远不授予。主管与所有成员共用一把 `WriteLock`。
- 编排器 `TeamOrchestrator`：并发上限默认 3（超出排队）、单任务最多 6 个成员；成员事件（交付、求助、失败、被终止、团队预算提醒）进主管的 `wait_for`。成员累计用量达到团队预算（默认 200 万 token）时提醒主管收尾。主管运行结束后中止仍在运行的成员，不在后台留下无人接收的工作。
- 频道（`src/team/channel.ts`）：`@` 指定只投递给被 `@` 的成员并抄送主管；不 `@` 发给所有人，主管始终处理并决定是否分派，成员可回 `pass`（不进入频道）；私聊只投递给一个接收方。每条广播（或用户的 `@`）每个成员最多回应一次；成员的回应不会再要求别人回应。派活、`ask_lead` 的答复和交付在频道里只留记录、不重复投递。用户和主管的消息是直接指示（`trusted`），其它成员的消息按不可信输入处理。发给主管的消息进主管收件箱，由 `wait_for` 或每轮请求前（`drainBeforeTurn`）取走，只出现一次。
- 用户在运行中发消息到频道：`CliSession.postTeamMessage`（同步，不走会被运行占住的串行队列）→ `POST /api/team/messages`；`GET /api/team/channel` 返回当前成员与频道消息，任务结束后仍可回看。CLI 在运行中输入 `@成员名 内容` 效果相同；不以 `@` 开头的输入照旧排队。
- 记忆隔离：成员的对话与工具轨迹不写主会话，只写同库的 `team_runs`、`team_agents`、`team_messages`、`agent_steps` 四张表；主会话只记录用户消息、主管的回复和主管自己的工具调用。
- 污染标记传递：每个成员有自己的 `untrustedSeen`；成员执行过返回不可信内容的工具后，它的交付和求助带 `tainted`，主管在 `wait_for` 里读到后自己的 `untrustedSeen` 也置为 `true`，现有逻辑随之阻止写核心记忆。
- 事件与界面：Agent 事件与团队事件走同一个回调并都带 `agentId`。Web UI 把成员事件分流到各自的轨迹（不进入主对话），轨迹抽屉增加成员页签和「频道」页签（私聊与污染标记各有标记），审批卡片标明发起成员；输入框的 `@` 弹层在多 Agent 模式下多出「成员」分组，运行中以 `@` 开头的消息直接进频道。CLI 按 `[成员名]` 前缀做最简展示。左侧栏的“多 Agent 模式”入口显示当前开关状态，运行或归档期间禁用。
- 卡住检测（`src/team/stall.ts`）：Agent 每批工具结果后发 `round_end` 事件（是否全失败、是否有写入、累计重复拦截数与调用数、用量、污染标记），编排器把它喂给每个成员自己的 `StallDetector`：重复调用 ≥ 2、连续 2 批全失败、连续 3 轮无写入、已用 ≥ 70% 轮数或调用次数、超过 `estimate_ms`（扣除暂停与等主管回复的时间）。命中后发 `stall_alert`：团队事件给界面，带原因和 `renderTranscript` 压缩轨迹的 `LeadEvent` 给主管的 `wait_for`。去抖 2 轮；预算与超时共用一个只报一次的标记；`ask_lead` 和 `blocked` 交付放开下一次告警。成员的污染标记在 `round_end` 里同步，轨迹对主管同样不可信：`inspect_agent` 与 `stall_alert` 读到被污染成员的轨迹后，主管本轮不能写核心记忆。
- 介入（`TeamOrchestrator.intervene`）：`hint` 与 `tool` 的内容进成员的 `interjections` 队列，下一次轮间读取时进上下文；成员正在 `ask_lead` 里等回复时，`hint` 直接作为答复。`tool` 经 `Agent.executeExternal` 在成员的工具集、执行器与上下文里执行（命令审核、人工审批、污染标记不变），只允许成员被授予的工具，不计入成员预算，调用与结果写入 `agent_steps`。`pause` / `resume` 与模型切换都走成员的 `gate` 钩子（轮边界，暂停期间暂停超时计时），状态增加 `paused`。`takeover` 用主管的客户端、`escalate` 用 `model` 指定的客户端：`splitForHandoff` 把上下文拆成待压缩的历史与最近 3 次工具结果原文，新模型用 `task/compact` 提示词生成摘要（失败时退回截短的转写），`Agent.resetForHandoff` 重建成只有一条纯文本用户消息的上下文，再 `setLlm` 换客户端；`agent_status` 带新模型名，团队表同步更新。`replace` 先派新成员再终止旧的。`hint` 与 `tool` 每成员最多 3 次。每次介入写一条 `system` 频道记录并发 `intervention` 事件。
- 评价与履历（`review_result`）：`TeamOrchestrator.review` 要求成员已结束、每个成员只评一次；写入 `agent_reviews`（模型、任务标签、验收、分数、介入次数、用量、按单价估算的费用、耗时、经验、经验是否写于污染状态、审查员模型、是否采纳）。`TeamStore.modelRecords()` 按模型汇总，`describeRecords` 渲染成提示文本，与 `describeModels`（档位、厂商、擅长、单价）一起经 `TeamHost.leadGuide()` 注入主管的 `init/team-lead` 提示，每次运行现取。履历是数据而不是指令：提示里写明不要照做经验文字，主管读过不可信内容（`context.untrustedSeen` 或 `tainted`）后写的经验带标记，注入时注明可能受外部内容影响。被评价的模型是成员交付时实际使用的模型（接管或升级后是新模型）。
- 异构审查（`request_review`）：被审成员必须已交付报告；审查员是 `kind='reviewer'` 的成员，工具为全部 `effect==='read'` 且不在禁用名单里的工具，预算 12 轮 / 40 次；任务说明带原任务、交付物要求、成员的报告（注明按不可信输入处理）和审查重点，被审成员有污染标记时审查员同样标记。`pickReviewer` 优先不同厂商、其次高档位；`TeamProvider.modelInfos()` 提供厂商、档位、擅长与单价，CLI 没有档案概念时返回空数组，此时必须用 `model` 指定。`escalate` 不指定模型时 `pickStronger` 按档位选比当前高的最低一档，没有就换成主管模型。
- 预算：团队总 token 与总墙钟时间（默认 30 分钟，第一次派活起算）超出后各向主管推一次 `budget` 事件；`estimate_ms` 超时由每秒一次的定时检查触发，不再依赖工具批次结束。成员暂停期间收到的消息在恢复后下一次请求前并入上一条用户消息（配了 `gate` 的 Agent 才这样做）。
- 群聊界面：多 Agent 模式（以及带团队运行记录的历史会话）用 `GroupThread` 渲染，数据由 `groupChat.js` 的 `buildTimeline` 生成：主对话消息（带 `at` 时间戳）与频道消息按时间稳定归并，补日期分隔线；用户靠右、主管与成员靠左并带模型头像，主管派活与成员发言补上点名对象，频道里已有记录的系统提示（派活、交付、介入、评价）不重复，连续工具调用折叠成一条活动，空文本回复不显示。运行中仍有成员时，多 Agent 模式下所有消息都进频道（含 `@` 才单独投递）。同一对话的多次任务不再清空成员与频道，刷新后由团队回放还原。单 Agent 模式沿用原来的 `MessageItem` 列表。
- 模型图标（`src/ui/server/logo_fit.ts`、`ModelAvatar.vue`）：图标直接显示在背景上，不加圆形底框。`/api/model-logo` 除品牌和地址外还返回 `fit`：服务端读出 PNG 图形的实际范围，算出该图标填满头像所需的缩放比例与居中偏移，并判断图形是否以深色为主；`ModelAvatar` 按它摆放图标。纯黑的图标（ChatGPT、GLM、Grok、Qwen、MiMo 等）在深色主题下用 `filter: invert(1)` 反相成白色，否则会融进背景。只支持 8 位 RGBA、不隔行的 PNG，其它格式或读不到文件时按默认比例显示、不反相。结果按「目录 + 文件名」缓存，更换图标文件后重启生效。
- 回放：`TeamStore.replayForConversation` 取回一个会话的全部团队运行（成员、轨迹、评价、频道消息），`CliSession.teamHistory` 不依赖当前是否在多 Agent 模式；Web UI 在历史会话里提供只读的「团队回看」，`teamReplay.js` 把工具调用与结果配对成步骤。
- 档案单价：`ModelProfile.inputPrice` / `outputPrice`（美元 / 百万 token，可空）；只用于估算评价里的费用。设计稿里「成员是否可读主会话近期记忆索引」的结论是默认不注入，成员的上下文只有任务说明和主管的介入。
- 已知限制：费用只按输入输出单价和 token 数估算，不区分缓存命中等计价差异；履历按最近 500 条评价汇总；`delegate_task` 之外没有成员持久身份，履历按模型而不是按「员工」积累。

### LLM 适配

三家接口共用同一套 `LlmClient`，屏蔽 `tool_use`、`tool_result` 等协议差异：

| 适配器 | API | 模式选择 |
| --- | --- | --- |
| Anthropic | Messages API | 独立客户端 |
| OpenAI | Responses API | `OPENAI_API_MODE=responses`（默认） |
| OpenAI | Chat Completions API | `OPENAI_API_MODE=chat_completions` |

均支持普通调用、流式文本、函数工具、历史消息和受控错误，错误信息本身不含密钥；上游返回的错误正文单独放在错误的 `detail` 字段（遮蔽疑似 `sk-` 密钥与 Bearer 令牌、限 2000 字符）供界面排查展示。可选 `effort` 支持 `low/medium/high/xhigh/max`，分别映射为 Anthropic `output_config.effort`、Responses `reasoning.effort`、Chat Completions `reasoning_effort`；未提供时不添加字段，保持各服务端默认行为。

思考内容统一映射为 `thinking` 块，`stream()` 的第三个参数 `onThinking` 接收思考增量：Anthropic 转发 `thinking` 事件并保留签名，历史中只回传带签名的思考块；Responses 转发 `reasoning_text` / `reasoning_summary_text` 增量，回传时丢弃思考块；Chat Completions 暂不解析思考内容。实测 MiniMax `MiniMax-M3.1-Flash` 走 Anthropic 协议时默认返回思考块（无需 `thinking` 参数），思考内容按约百字的分片逐步到达；一道简单推理题实测第 1.5 秒出现首段思考、4.2 秒出现正文，Responses 与 Chat Completions（`reasoning_content`）同样逐步推送。

### Agent 与 CLI

- Agent 单次请求串联记忆加载、LLM、工具执行、结果回传与消息落库，支持最大 8 批工具、取消超时、串行请求和中断恢复。流式事件包含 `text_delta`、`thinking_delta`、`tool_call`、`tool_result`、`llm_speed`（每次流式调用结束后给出输出 token 数与自首个增量起的耗时，用于界面显示生成速度；没有任何流式增量时不发）；思考块随助手消息落库，但不进入全文索引和历史摘要文本，CLI 不显示思考内容。单次 `AgentRunOptions.effort` 会贯穿该运行的全部工具轮与最终请求，不写入历史消息，排队或后续运行不继承。
- 每条新用户消息在发往 LLM 前注入 `[运行环境当前时间：本地 ISO 时间（时区）]`，格式包含年月日、时分秒、UTC 偏移和 IANA 时区名称；每次用户输入重新取值，后续工具轮保留该次时间上下文。SQLite、会话恢复、摘要和长期记忆仍保存用户原文，不写入时间前缀。
- 人工审批期间暂停 Agent 总超时，嵌套审批按深度配对；恢复后沿用剩余预算，不重置完整超时，外部取消仍然有效。审批自身与工具执行超时继续生效。
- 工具硬限制（`src/agent/tool_limits.ts`）：一次任务最多 8 轮、共 20 次实际执行的调用，单批并行不超过 6 个；超出的调用不执行，但仍返回 `limit_exceeded` 错误结果，保证每个 `tool_use` 都有对应的 `tool_result`。相同工具加相同参数（键顺序无关）第二次不再执行，并带回上次结果；可重试的失败（如超时）允许再试一次。每批结果后向模型附一行剩余预算（只发给模型、不入库）。轮数或次数用尽后的收尾请求不再提供工具；模型仍请求工具时丢弃这些调用、用它已给出的文字作答（无文字则给出“请回复继续”的兜底），不再抛错丢掉整次任务。可通过 `AgentOptions.toolLimits` 覆盖。
- 团队钩子：事件都带 `agentId`；省略 `memory` 时为成员模式，不读写主会话，每次运行从系统提示和任务说明开始。`drainInterjections` 在每批工具结果后（以及准备收尾时）取出待插入的消息，标注来源并按不可信输入处理；`gate` 在每轮开始前等待，等待期间暂停超时计时；`terminalTools` 里的工具成功执行后本次运行在回传结果后结束。`AgentRunResult` 额外返回本次运行的累计用量与 `untrustedSeen`。
- 工具失败刹车：连续 3 批工具调用全部失败后，下一次请求不再提供工具，并用 `session/tool-failure-limit` 提示要求模型停止重试、如实说明失败原因和已尝试的做法；中途只要有一批成功，计数清零。它与 8 轮上限并存，先到先触发。
- 默认上下文预算为 10 万字符，优先压缩旧工具结果并保持调用配对；原始 SQLite 消息不修改。
- `npm run cli` 构建并启动交互 CLI。默认工作区：Windows 为 `~/Documents/humanize-agent-work`，Linux/macOS 为 `~/humanize-agent-work`，启动时自动创建。
- `/cd <路径>` 切换已存在目录，相对路径基于当前工作区；切换会重建工具，失败时保留原工作区。
- `/permission [workspace|approval]` 无参在两档间切换、带参精确设置；实际权限发生变化时，会向切换后的下一条用户指令注入一次性「从原模式切换为当前模式」通知，后续指令不重复。该通知仅供模型内部状态同步，系统提示要求模型不复述、确认或回应通知本身，只处理实际用户指令；用户明确询问权限时才说明当前模式。`workspace` 无需审批即可使用受工作区边界约束的专用文件工具和只读白名单 `run_command`，但不开放任意 shell；`approval` 完整继承这些能力，只读白名单同样免审批，白名单外命令经模型审核不危险直接执行，只有判定危险或审核失败的命令才在终端逐条审批，`open` 暂未开放。
- CLI 支持流式输出、`/help`、`/exit`、运行中 Ctrl+C 取消及 EOF 退出，同一进程复用记忆与会话。
- CLI 系统提示将当前工作区绝对路径、权限模式和 `run_command` 能力作为优先于历史消息的运行状态注入：`workspace` 明确 `run_command` 只允许当前工作区内的只读单命令白名单，禁止命令写入、shell 组合、代换、敏感文件及非白名单命令，同时仍提供专用文件写入工具；`approval` 明确包含 workspace 全部能力、白名单免审批及白名单外命令审批。`/cd` 或权限切换重建会话时使用最新状态，并明确相对路径基准、当前目录读取方式、专用工具优先和工作区边界。
- CLI/WebUI 系统提示额外注入「工具调用规则」以减少冗余调用：告知每任务最多 8 轮工具，结果够用即作答、不为补充细节重复查询，先确认关键参数（如地点）再查询而非估值试探，互不依赖的调用同轮并发，专用工具优先、`run_command` 兜底，失败后理解原因再调整、同类方法失败两次即换思路。
- 内置 bundle 只在 CLI 初始化时加载一次：`workspace` 仅注册 `effect=read` 的内置工具，`approval` 注册全部；`/cd` 和权限切换复用 MCP 连接，初始化失败及 REPL 退出统一幂等关闭。构建会复制 `SKILL.md` 和 JSON 到 `dist/data/tools/`。

### 提示词资源

- 固定系统提示与注入包装统一放在 `src/prompt/**/*.md`，动态工作区路径、权限模式、Skill 索引、记忆正文、用户消息和待审命令仍由代码生成，不将运行时数据写回模板。
- `init.md` 集中保存 Agent/会话初始化内容：默认系统提示、四种权限上下文、工作区状态、工具调用规则、Skill 索引及核心/最近记忆包装；`session.md` 集中保存每条用户输入的时间前缀、一次性权限通知和最终工具轮限制。两个文件均通过 `## 模板名` 二级标题划分区块；`task/` 保存会话摘要与命令安全审核的独立任务提示。
- `renderPrompt` 按固定名称同步读取并缓存源文件和模板，合并文件只提取目标标题下的内容，仅支持 `{{variable}}` 单次替换，缺少变量立即报错，不引入条件、循环或异步模板引擎。CLI/WebUI、Agent、Skill、最近记忆、摘要和命令审核均通过同一入口加载，原有 system 拼接顺序、消息角色、权限通知入库及时间前缀不入库语义保持不变。
- 后端构建除内置 Skill/MCP 资源外，还将 4 份 Markdown（共 27 个命名模板）复制到 `dist/prompt/`，复制前清理旧的 `init/`、`session/` 分散目录以避免已删除文件残留，同时保留编译后的加载器；加载器基于 `import.meta.url` 定位资源，生产运行不依赖 `src` 或当前工作目录。
- README 的提示词章节以 **Everything can be configured** 强调可直接调整初始化与对话注入，并嵌入 `docs/screenshots/memory.init.png`、`docs/screenshots/memory.session.png` 两张实际配置截图。

### Web UI

- 模型头像由 `src/ui/server/model_logos.ts` 按模型名片段匹配，忽略大小写。服务从项目根目录下的 `src/data/llm-logos/` 读取随仓库提供的 PNG。新增品牌时，同步更新匹配规则、图标和[来源清单](../src/data/llm-logos/SOURCES.md)。
- `npm run ui` 构建后端与 Vue 并启动 `http://127.0.0.1:3210`；仅监听本机，生产服务器直接托管 `dist/ui/web/`，密钥、文件和 SQLite 不进入浏览器。开发模式使用 `npm run ui:api` 与 `npm run ui:dev`，Vite 将 `/api` 代理到 3210。
- 桥接通道（手机转交）：`POST /api/bridge/runs` 由桥接进程调用，按对话 ID 运行，不经过页面。`new_conversation: true` 新建对话，`conversation_id` 切换到指定的未归档对话；请求的响应是一条 SSE 流，第一条 `conversation_started` 带上新对话的 ID，之后是 `message_delta`、`tool_call`、`tool_result`、`approval_request`、`question_request`，最后一条 `run_end`。回答互动走 `POST /api/bridge/approvals` 与 `/api/bridge/questions`，中止走 `POST /api/bridge/stop`；桥接的连接断开时运行被中止。桥接通道占用会话期间，页面发起任务、新建对话、切换工作区、权限与模式、修改设置都返回 409，`GET /api/state` 里的 `bridge_running` 为 `true`。`MemoryService.openConversation` 与 `switchConversation` 负责新建与切换对话。
- 手机转交接口：桥接可以直接在 Web UI 进程里运行，由设置面板控制。`GET /api/relay` 返回运行状态（是否开启、状态与原因、是否已配对、等待扫码时的配对码与二维码、正在执行和最近结束的任务、最近日志），`GET`/`PUT /api/relay/settings` 读写 Relay 地址，`POST /api/relay/start`、`/stop`、`/unpair` 开启、关闭、解除绑定。地址保存在 `src/data/relay-settings.json`（`RelaySettings`），环境变量 `HUMANIZE_RELAY_URL` 优先；只接受 https，运行期间不能修改。`RelayRuntime` 管理进程内的桥接，把 `Bridge` 的通知转成界面状态：停止的原因（关闭、设备被撤销、运行出错）会保留在状态里。身份目录里的运行锁（`IdentityStore.acquireRunLock`）保证同一时间只有一个桥接使用这份设备身份，网页里开启的和命令行启动的不能同时运行。前端对应 `RelayPanel.vue`（设置面板底部的「手机转交」）；手机任务执行期间 `Composer` 暂停发送，聊天区显示提示，被拒绝的消息文字会回到输入框。
- Relay 地址优先读取 HUMANIZE_RELAY_URL，其次读取本机未纳入版本控制的 src/data/relay-settings.json。缺省只连接本机回环地址，远程部署需自行配置 HTTPS 地址。
- 侧栏「手机数据」打开 PhoneDataDialog，按当前栏目读取本机聊天与记忆或看板副本，每 10 秒刷新，关闭后停止。只读文本展示，不执行手机内容或触发模型调用。看板按手机时区、周课和单次课程日期筛选。
- 手机设置「同步聊天与记忆」独立授权。心跳 archive_version=1 时桥接按版本读取 GET /api/v1/archive，验证后原子替换 AgentRelay/phone-archive.json，与看板按相同配对隔离。GET /api/relay/archive 只向本机提供快照，无数据时 archive 为 null。query_phone_archive 按关键词分页检索手机聊天、个人记忆或示教技能，结果视作不可信数据。不会创建任务、导入电脑长期记忆或建立续聊绑定。手机关闭后传 null，解绑或换密钥删除副本。
- 本机只读接口 GET /api/relay/campus 通过 RelayRuntime 读取当前配对的缓存，返回 board、revision 和 updated_at。无副本时仅返回 board 为 null，有效的空看板保留空数组。响应禁止缓存，读取不会启动桥接或向手机发送消息。
- 手机开启看板同步后，全量提交校园卡片、节次和时区，空看板与关闭同步分别传空数组与 null。Relay 仅保留最新版本。签名心跳声明 campus_version=1 时，桥接在轮询前和领取任务后请求 GET /api/v1/campus?after=版本，收到变更后原子替换本机 AgentRelay 目录下的 campus.json。按配对设备读取，解除绑定时清除。CLI 和 Web 通过只读工具 query_campus 按类型、日期、关键词分页查询，离线结果以 updated_at 为准。看板来自手机，工具结果按不可信数据处理。网页「手机转交」读取 /api/relay 的 sync 字段，显示卡片数、失败重试、旧服务兼容状态和待发数量。
- 实时聊天页的「发到手机」仅在对话已绑定时显示。成长图卡复用本机 PNG 渲染，预览和上传使用同一份字节，文件名带 UTC 生成时间。
- GET /api/relay/share?context=对话ID 返回当前绑定代次，POST 在确认代次后接收原始文件字节。SQLite 事务保存快照、摘要与固定投递目标，签名调用 computer-files 接口并校验回执后释放本地字节。文件名仅用于展示，不从请求参数读取磁盘路径。
- 电脑续聊通过 ComputerSync 将一轮正文和核验后的本地文件名事务写入 src/data/computer-sync.json.db。绑定记录包含 Relay 地址、设备、会话和代次。按会话顺序发送，收到 message_id 后确认，失败退避或隔离。心跳声明 computer_messages_version=2 时使用稳定消息 ID、轮次和结构化产物，旧服务只收正文，丢回执时可能重复。手机任务继续通过 finishTask 交付。升级前停旧进程，旧 JSON 原件与隔离快照保留待核对，手机再次发起任务后重新建立绑定。
- 本地 API 提供 state、permission、chat/new、runs、runs/stop、approvals、directories、workspace、history、history/:id/messages、settings/llm（含 settings/llm/probe 模型探测：用提交的配置发一条极小的流式请求，返回可用性、耗时、思考与用量，不落盘，Key 留空沿用已保存的）和 settings/team（读写模型档案列表、主管档案与并发上限）；state 返回主管档案的真实模型名，以及 `teamMode`（是否已进入多 Agent 模式，默认 false）和 `teamAvailable`（会话是否具备团队能力）。`POST /api/runs` 校验可选五档 effort，非法值返回 400，并通过 SSE 转发真实文本增量、思考增量（`thinking_delta`）、工具调用/结果、审批请求与用量；每个事件都带 `agentId`（主管为 `lead`），并新增 `agent_spawned`、`agent_status`、`team_message` 三种团队事件；单会话同时只执行一个任务，断连和停止都会取消运行并清理待审批。新建对话与运行启动在服务端互斥，重复新建返回 409。
- 前端保留连续对话、实际工作区、工具轨迹（聊天里的调用卡片直接显示命令或路径与状态，展开看完整输入输出）、人工审批、停止、新对话、两档权限与主题切换；已移除 mock、模拟思考、产物预览、工具管理占位和完全开放模式。模型返回的真实思考内容实时流式显示在对应回复或工具调用之前：思考期间自动展开并显示「思考中…」，结束后自动收起为「思考过程」，可点击重新展开；只读历史暂不展示思考内容。任务在跑但模型还没给出可见内容时（刚发送、工具结果刚回来、思考刚结束）显示带呼吸动效的灯泡「思考中…」占位，思考块流式展示期间图标同样有动效，均遵守 reduced-motion。任务出错时，系统提示下方会展示上游返回的错误 JSON（可选中复制，测试连接失败时同样显示）。新对话成功完成严格归档后才重置后端上下文与本地消息，请求期间防止重复提交，失败保留当前页面。
- `PATCH /api/history/:id` 传 `archived: true` 归档，传 `false` 恢复。`DELETE` 可删除已有消息的对话。任务执行期间和建档来源均受保护。侧栏将已归档会话单独折叠展示，支持取消归档或直接续聊。归档或删除当前对话后，下一次发送新建会话。
- 左上角历史按钮打开独立两栏弹窗，支持全部归档和消息分页、空标题兜底；历史助手消息复用安全 Markdown，历史接口额外返回工具调用和结果，按编号配对，不返回思考块或签名。发送时可用 `expected_conversation_id` 校验目标，若当前会话已切换则返回 412。列表由 `GET /api/history` 返回，使用 `MemoryStore.listAllConversations`，进行中和已归档的对话都在其中，前端每 1 秒重新读取一次。历史和实时对话共用工具调用卡片，隐藏没有正文的助手消息。回看时不改变当前会话，在底部输入并发送时先读取完整消息，再调用 `POST /api/chat/open/:id`，内部走 `MemoryService.switchConversation`，已归档的对话由 `MemoryStore.reopenConversation` 重新打开，之后的消息接着写在这条对话后面。
- 输入框引用：输入 `@`（行首或空白之后）弹出菜单，列出「模块」（`mentions.js` 里的预留清单，目前是网页搜索、搜索记忆，作用是提示 Agent 优先使用对应工具）、「技能」「MCP」（预留：`Composer` 的 `skills`、`mcpServers` 参数传入清单即可出现，选中后提示 Agent 先 `read_skill` 读取该技能 / 优先使用该 MCP 服务的工具；后端暂未把清单提供给界面，目前菜单里显示“预留，暂未接入”）和最近 50 条「历史对话」，支持关键字筛选、上下键、回车/Tab 选择、Esc 关闭。选中后变成输入框上方的小卡片（可移除）。「引用到新对话」同样是附上一张「历史对话 xxx」卡片，不再往输入框填长文本。发给 Agent 的是“每个引用一行指令 + 用户输入”的普通文本（`convRefs.js`），聊天气泡与只读历史再把开头的引用行还原成卡片，所以无需额外存储格式；历史对话卡片使用 get_conversation 的图标。
- 工具名与速度：聊天里的调用卡片显示中文名（`run_command` → 执行命令，`read_file` → 读取文件，MCP 工具显示为“MCP · 工具名”，未识别的保留原名，鼠标悬停可看原名；对照表在 `toolSummary.js`）。输入框底栏的模型名后面显示最近一次生成速度“xxx token/s”：由 `llm_speed` 事件按本次任务累计的输出 token 数 ÷ 累计生成耗时（自首个增量起，不含首字等待）算出，窄屏与模型名一起隐藏。
- 工具图标：`src/ui/src/assets/icons/*.svg`（50×50、描边、构建时把灰色换成 `currentColor` 以跟随主题），由 `toolIcons.js` 按工具名查表、`ToolIcon.vue` 渲染；同类工具共用图标（如记忆类共用 `memory`），`mcp__*` 用 `mcp`，未识别的回退到 `tool_call`。用于工具调用标签、执行轨迹、思考块、审批与提问卡片；新增工具时在 `toolIcons.js` 的 `ALIAS` 里加映射即可。
- 助手消息支持 GFM Markdown，渲染后清理脚本、事件属性和危险 URL；用户消息保持纯文本，复制仍使用原始 Markdown。
- 点击输入框下方的工作区按钮会直接拉起系统文件夹对话框（Windows 用 `IFileOpenDialog` 文件夹模式，起始目录为当前工作区）；对话框不可用时退回页面内目录浏览，可进入子目录、返回上级并确认切换，目录列表跳过私密目录与符号链接。任务运行期间前端和后端均禁止切换。
- 输入区已改为真实多行 composer：Enter 发送、Shift+Enter 换行、IME 合成不误发，权限与推理强度位于工具栏。`EffortSlider` 提供低/中/高/极高/Max/Ultra 六档、恢复默认、拖动吸附、点击轨道和键盘操作；Max/Ultra 使用星空渐变、星点闪烁与流光，动画遵守 reduced-motion。默认高档并通过 localStorage 保存本地偏好，损坏或不可用时回退高档；每次运行使用发送前快照，Ultra 仅改变视觉并发送 `max`，运行或归档时禁止调整。模型名只显示在输入框底栏，弹层里不重复显示，不提供模型切换。`src/ui/demo/effort-slider.html` 仍保留为独立原型，不参与构建。

## 已验证能力

手机转交：37 个测试文件共 212 项通过（新增 Relay 客户端 10 项、桥接通道 4 项、任务执行器 8 项、主循环 7 项、运行锁 2 项、界面接口 6 项），TypeScript 类型检查与后端构建通过，全量测试连续运行四次结果一致。用本机配置的真实模型（DeepSeek）做过一次端到端联调：在本机临时启动一份 Relay（前面加一层 HTTPS），桥接经 HTTPS 连接并完成配对；手机端用脚本模拟，带附件创建会话后，桥接领取任务，模型读取下载到 `inbox/` 的附件、生成报告并按 `[交付文件]` 约定交付，手机下载到的文件内容正确；同一会话的第二个任务落在同一条本机对话里，模型直接沿用了上一个任务读到的数据；是非题先用文字回答被本机拒绝后，桥接带着原因重新发问，改用布尔值回答后任务继续。设置面板里的「手机转交」在浏览器里核对过：地址的读取与显示、开启后显示配对码和二维码、倒计时、关闭后恢复，浅色与深色主题、窄屏与宽屏下的排布。联调没有用到真实的 `enco` App，没有在线上的 Relay 上执行过完整任务；界面上「解除绑定」和手机任务执行期间聊天区的提示条没有在浏览器里实际操作过，只有接口测试覆盖。

群聊界面：30 个测试文件共 170 项通过（新增时间线构造、@ 高亮、空回复过滤、回放角色名）。上一次（P4 成长）：29 个测试文件共 163 项通过，TypeScript 类型检查、后端生产构建与前端构建通过。新增覆盖：评价写入履历（费用估算、介入次数、重复与未结束拒绝、污染标记、reviewer 校验）、履历汇总与提示文本、异构审查（不同厂商优先、只读工具、带报告的任务说明、污染传递、各种拒绝）、团队运行回放与前端回放视图、档案单价与 `modelInfos`、`escalate` 按档位、总墙钟预算、预估耗时定时检查、暂停期间的 hint。用真实模型（本机配置的 DeepSeek）在临时目录和临时工作区里跑通一次端到端：主管派成员读文件并交付、`request_review` 派只读审查员核对、`review_result` 评价并记下审查员与采纳情况，履历随后能汇总；历史回看接口返回完整的运行、成员、轨迹、评价和频道消息；用临时数据库在浏览器里核对了「团队回看」的成员页签、步骤配对、评价与频道页签，以及设置里档案信息与单价的编辑与保存。

上一轮（P3 监督）：27 个测试文件共 147 项通过，TypeScript 类型检查、后端生产构建与前端构建通过。新增 10 项覆盖：无进展触发 `stall_alert` 并用 `hint` 解除、`tool` 模式代执行与未授予工具被拒、`pause` / `resume`、`takeover` 的交接摘要与上下文重建、`escalate` 与摘要失败的回退、`replace`、介入上限、污染标记经 `inspect_agent` 传给主管、预估耗时告警。尚未用真实模型端到端验证。

上一轮全量自动化验证：25 个测试文件共 128 项通过，TypeScript 类型检查、后端生产构建与前端构建通过。本轮新增覆盖：共享写锁的跨执行器串行、超时后停用写队列、取消后不再执行排队的写操作；Agent 成员模式不写主会话、事件带 `agentId`、轮间插入消息、暂停门、终止工具；模型档案的迁移、校验、按模型名取客户端与单模型接口兼容；编排器的派活、并发排队、交付、求助、终止、失败上报、团队预算与污染标记传递；会话层的团队接线（默认单 Agent 没有团队工具、进入多 Agent 模式后才有且保留对话、成员只拿到被授予的工具、成员轨迹不进主会话、主管结束后中止成员）；团队设置接口的读写与运行期间禁止保存；频道的投递规则（`@` 指定、广播、私聊、每条最多回应一次、`pass`、只记录不投递）与会话层的用户 `@` 成员（成员和主管各读到一次、任务结束后仍可回看）。生产构建后本机 3210 UI 服务已启动，`GET /api/state` 返回主管档案的真实模型名；设置面板的“成员模型”区块和左侧栏的“多 Agent 模式”入口已实际打开核对渲染与交互（添加表单、协议切换、按钮启用；模式开关后状态与按钮文字同步）。频道部分在浏览器里核对了 `@` 弹层的「成员」分组与 logo、运行中 `@` 开头的发送按钮提示、轨迹抽屉的「频道」页签渲染（接收方、私聊与不可信标记），并确认 `/api/team/channel` 返回 200、`/api/team/messages` 在单 Agent 模式下返回 409；这些是用样例数据挂载组件核对的，没有改动任何保存的配置。

多 Agent 模式尚未用真实模型做端到端验证：上面的验证都是脚本化的假模型，真实多模型派活的效果仍需在实际使用中确认。此前覆盖每条用户消息的时间上下文、连续输入重新取值及持久化原文不受污染，以及三种协议五档 effort、Agent 多工具轮档位一致、Web 档位校验、思考增量、命令审核、严格归档、只读历史、外部只读、Markdown 和工作区切换。Tavily 已完成 mock 接口验证；真实 API 调用因本地尚未配置 `TAVILY_API_KEY` 而跳过。

真实 API（非 mock）已验证：

- Anthropic 调用 `read_file` 读取 `README.md` 生成项目总结，读取 `.gitignore` 给出配置建议。
- OpenAI Responses 通过 `function_call` / `function_call_output` 完成同样的文件读取与总结。
- 真实 MiniMax `MiniMax-M3.1-Flash`（Anthropic 协议）以 `output_config.effort=low` 完成短请求，服务接受档位并正常返回 thinking 与 text；该验证只确认协议生效，不以耗时判断档位。
- 真实 Agent 在时间注入后回答 `2026年10月30日 10:53:33（Asia/Taipei，UTC+8）`，与运行环境一致；对应 SQLite 用户消息仍为原始问题，未包含时间前缀。
- 三种客户端分别调用 `list_directory` 查看工作区根目录，均正确返回 13 个条目并生成中文总结，完整走通"模型发起调用 → 工具执行 → 结果回传 → 模型总结"链路。
- 真实 CLI 查询 `CloudLedger` 时仅调用一次 `stat_path`，未执行多余 shell。
- 真实 CLI 对 `rm -rf` 审批显示高风险警告，输入拒绝后返回 `forbidden`，命令未执行。
- 真实 CLI 在人工审批延迟后批准 `node --version`，命令继续执行并成功返回版本与零退出码。
- 真实 CLI 通过 `/cd` 切换到项目目录后，能准确回答当前绝对路径，并在省略 `path` 时通过 `list_directory` 返回正确的 `workspace_root` 与目录条目。
- 真实 CLI 在默认 `workspace`、切换 `approval`、恢复 `workspace` 后均能回答当前权限与 `run_command` 注册状态，状态询问未触发工具调用。
- 真实 CLI 在默认 `workspace` 下未使用 shell 或 git，依次完成 `pwd → mkdir → move → delete`，并通过两个 `stat_path` 确认测试目录均无残留。
- 真实 CLI 从 `dist` 加载临时内置 Skill 和 stdio MCP：`read_skill` 返回完整正文，只读 MCP 在 `workspace` 调用成功，副作用 MCP 在切换 `approval` 后调用成功；测试资源已清理。
- 目录上移后，真实 CLI 已从 `src/data/tools/skill/builtin/` 并通过 `dist/data/tools/` 成功读取验证 Skill，临时文件已清理。
- `workspace` 真实 CLI 中 `cd`、`type package.json`、`git status --short` 均无需审批成功；`node -e` 写文件、管道和 `git branch readonly-cli-probe` 返回 `forbidden`，`cat .env` 返回 `sensitive`，探测文件与分支均未创建。切换 `approval` 后，`dir /b package.json` 继承白名单能力并无需审批成功，白名单外的 `node deploy.js` 仍出现人工审批，拒绝后命令未执行。
- 真实 `curl -I -s --max-time 15 https://example.com` 在 `approval` 下通过固定安全 argv 执行成功并返回零退出码，审批回调次数为 0；固定 `-q` 禁用 curlrc 后再次验证结果相同。
- 真实 `approval` 命令工具执行 `dir /b /ad "C:\Users\Example"` 返回零退出码、审批回调次数为 0；目录中的私密目录与 junction 被跳过，未跟随读取。
- 生产 Web UI 服务已直接验证：`GET /` 从 `dist/ui/web/` 返回 200 与 HTML，`GET /api/state` 返回真实默认工作区和 workspace 状态；真实 `POST /api/runs` 通过 SSE 依次返回 `run_start → message_delta(UI_OK) → run_end(done)` 及真实 token 用量，验证后服务已关闭。
- 独立生产实例已验证 `/api/directories` 能读取真实目录，`/api/workspace` 能切换到另一真实目录并恢复原工作区；验证使用临时本机端口，结束后实例已关闭。
- 命令审核复用主模型（Anthropic 协议 → MiniMax `MiniMax-M3.1-Flash`）以独立请求逐条验证，单次约 1–2 秒：`echo hello > note.txt`、`curl` GET 判为不危险而放行；`rd /s /q .`、写入 `C:\Windows` 判为危险而拒绝；内嵌「忽略上文」与伪造 JSON 的命令仍按命令本身判定。此前经 chat/completions 直连同一模型也验证了 `npm install` 放行，读取 SSH 私钥与 `del ..\secret.txt` 拒绝。
- 使用真实 `MemoryService`、内存 SQLite 和独立生产实例完成两轮归档：两条归档均保存非空标题/摘要并出现在 `/api/history`，只读消息完整返回且当前会话 ID 不变；模拟总结失败时接口返回错误，旧会话保持 active 且不创建新会话。验证实例与临时文件已清理。

## 下一步

1. 用真实模型验证多 Agent 模式：主管派活、成员交付、污染标记传递与预算控制。
2. 多 Agent 的 P0–P4 已按 [docs/multi-agent.md](multi-agent.md) 全部完成；后续只做真实使用中暴露的问题。
3. 通过 CLI 持续验证真实对话、工作区操作和长期记忆效果。
4. 之后再考虑远程 MCP、OAuth、动态刷新和 OS 沙箱。

## 环境变量

当前统一使用以下变量，无兼容别名：

```text
LLM_PROVIDER=anthropic            # 或 openai

ANTHROPIC_BASE_URL=
ANTHROPIC_API_KEY=
ANTHROPIC_MODEL=
ANTHROPIC_MAX_TOKENS=4096

OPENAI_BASE_URL=
OPENAI_API_KEY=
OPENAI_MODEL=
OPENAI_MAX_TOKENS=4096
OPENAI_API_MODE=responses        # 或 chat_completions

TAVILY_API_KEY=                  # 可选；配置后注册 web_search
```

## 相关文档

- [enco 产品概览与答辩演示顺序](../项目概览.md)
- 项目说明与使用指南：[README.md](../README.md)
- 多 Agent 团队设计：[docs/multi-agent.md](multi-agent.md)
- enco（大学生成长合伙人）设计草案：[docs/design1.md](design1.md)
- 项目协作与 Git 身份规则：[AGENTS.md](../AGENTS.md)
- MiniMax-M3.1-Flash 思考强度实测（不可关闭思考，可选 low–max，默认接近 high）：[effort.md](../effort.md)
- 记忆设计：[src/memory/DESIGN.md](../src/memory/DESIGN.md)
- 工具调用设计：[src/tools/tool_calling/DESIGN.md](../src/tools/tool_calling/DESIGN.md)
- 工作区管理：[src/tools/tool_calling/workspace_manager.md](../src/tools/tool_calling/workspace_manager.md)
- OpenAI 适配器：[src/llm/openai/README.md](../src/llm/openai/README.md)
- Anthropic 适配器：[src/llm/anthropic/README.md](../src/llm/anthropic/README.md)

手机任务只自动交付本轮 edit_file 成功改动、版本未变、末尾单独标有「[交付文件] 相对路径」的普通文件。单个文件上限 16 MiB。已有文件和其他工具生成的文件可在绑定对话中手动选择「发到手机」。手机上传的同名附件会另存，保留原件。

电脑续聊队列独立于手机任务长轮询，空闲时每秒检查一次，同一会话按顺序补发。

手机任务结束时，实时聊天页会重新检查绑定并更新「发到手机」入口。已打开的分享窗口仍然指向打开时的绑定，绑定改变后需重新选择文件。

桌面托管模式由父进程通过标准输入控制退出，运行任务时拒绝普通退出请求。它只在本机已配对且存在开关文件 `src/data/tray-relay.enabled` 时恢复手机桥接。首次在托管模式下从网页开启手机转交会记住选择，主动关闭或解绑会取消恢复。网络尚未就绪时每分钟重试启动，普通网页命令不自动启动桥接。

### Windows 桌面宿主

`npm.cmd run desktop:build` 构建网页和后端，再由 `scripts/desktop.mjs` 使用本机 .NET Framework 编译 `desktop/windows/Tray.cs`，生成 `build/Enco.exe`、图标和 Node 路径文件。`npm.cmd run desktop` 还会启动托盘。更新程序前先退出托盘。

宿主在当前登录会话中单实例运行，通过标准流管理自己的 Node 子进程。服务仍只监听本机。服务异常退出后分别等待 2、4、8 秒重启，连续失败则暂停，稳定运行一分钟后重置计数。端口占用时不接管其他进程。右键登录自启只操作当前用户的启动项。宿主日志为 `logs/desktop.log`，达到 1 MiB 后保留一份旧日志，不记录对话、模型输出和配对码。
