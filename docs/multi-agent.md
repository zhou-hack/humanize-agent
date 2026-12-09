# 多 Agent 架构设计

> 状态：设计中，尚未实现。最后更新：2026-12-05

## 1. 目标与定位

多 Agent 本身（主管调度、群聊私聊）已是常见范式，本设计的差异点放在 humanize-agent 已有的长期记忆与安全边界上：

- **强模型做主管**：一个强模型（Lead）理解需求、拆分任务、挑人挑模型、审查产出、对用户负责。
- **成员可异构**：成员（Worker）可以是同一模型，也可以是不同厂商、不同档位的模型。
- **群聊与私聊**：团队内通过频道沟通；`@` 指定接收人，不 `@` 即发给所有人。
- **用户是老板**：用户在 Web UI 里旁观群聊，也可以随时 `@` 任何成员插话、叫停、改需求。
- **主管实时介入**：成员卡住时，主管查看它的执行轨迹，把自己的思考或代为执行的工具结果插入成员上下文，必要时接管或换更强的模型。
- **团队会成长**：主管给每次交付打分并写经验，系统沉淀各模型在各类任务上的履历，下次派活参考。
- **污染标记跨 Agent 传递**：成员接触过不可信内容，其产出对主管同样不可信，沿用现有 `untrustedSeen` 阻止写核心记忆。

非目标：成员再派生成员（深度固定为 1）、远程或跨机器 Agent、OS 级隔离。

## 2. 角色

| 角色 | 由谁担任 | 职责 | 能力边界 |
| --- | --- | --- | --- |
| 用户（老板） | 人 | 提需求、旁观、`@` 插话、审批 | 全部 |
| 主管 Lead | 强模型档案 | 与用户对话、派活、监督、介入、审查、写记忆、写履历 | 现有全部工具 + 团队工具；唯一可写核心记忆、唯一可用 `ask_user` |
| 成员 Worker | 任意模型档案 | 执行被分派的任务、在频道沟通、交付报告 | 主管授予的工具子集，权限不高于当前会话权限；不能写核心记忆、不能直接问用户 |
| 审查员 Reviewer | 成员的一种 | 只读审查另一成员的产出 | 只读工具 |

主管就是现有的 `Agent`，在原有工具之上增加团队工具；单 Agent 模式保持不变，没有派活时行为与现在一致。

## 3. 模型档案

现有 `llm-settings.json` 只有一组模型配置，扩展为多个档案：

```ts
interface ModelProfile {
  id: string                 // 'lead'、'fast'、'gpt-review' 等
  label: string              // 界面显示名
  provider: LlmProvider
  model: string
  baseUrl?: string
  apiKey: string
  apiMode?: LlmApiMode
  maxTokens?: number
  contextTokens?: number
  tier: 'strong' | 'standard' | 'cheap'
  notes?: string             // 擅长什么，给主管派活参考
}

interface TeamSettings {
  leadProfile: string        // 默认取现有单一配置迁移而来的档案
  profiles: ModelProfile[]
  maxConcurrentWorkers: number   // 默认 3
  maxWorkersPerTask: number      // 默认 6
}
```

- 迁移：旧配置自动成为 `id='lead'`、`tier='strong'` 的档案，没有其它档案时等同单 Agent。
- 每个档案用现有 `buildClient` 生成独立的 `LlmClient`；设置面板增加档案列表，“测试连接”按档案逐个测试。
- 档案列表（不含 Key）与 `notes`、履历摘要一起注入主管的系统提示，供其挑选。

## 4. 频道：群聊与私聊

### 4.1 消息模型

```ts
interface TeamMessage {
  id: string
  teamRunId: string
  from: 'user' | 'lead' | string            // string 为成员 id
  to: 'all' | string[]                       // 不 @ 即 'all'
  kind: 'chat' | 'task' | 'report' | 'hint' | 'injected_tool' | 'system'
  content: string
  replyTo?: string
  tainted: boolean                           // 发送方发送时是否已接触不可信内容
  createdAt: number
}
```

### 4.2 投递规则

- **`@` 指定**：只投递给被 `@` 的成员，被 `@` 者必须处理。
- **不 `@`**：投递给所有人。为防止刷屏和 token 暴涨：
  - 主管始终处理并决定是否分派；
  - 成员可以回复 `pass` 表示与自己无关，`pass` 不进入频道；
  - 每条广播每个成员最多回复一次。
- **私聊**：`to` 为单个成员；主管与用户可只读查看所有私聊，其它成员看不到。
- 用户 `@` 成员的消息同时抄送主管，主管保持对全局的掌控。

### 4.3 消息如何进入运行中的 Agent

Agent 只在两轮之间接收新消息，不打断正在进行的 LLM 调用（紧急停止除外）：

- **成员正在跑工具循环**：未读消息在下一批工具结果后追加，沿用现有 tool-budget 提示附在最后一个 `tool_result` 的做法，标注来源，如 `[群聊 · 用户 @你]`。
- **成员这一轮没有工具调用、准备收尾**：若收件箱非空，追加一条 user 消息并继续循环，而不是返回。
- **成员空闲**：新消息唤醒它，作为一次新的 `run`。

为此 `AgentRunOptions` 增加：

```ts
/** 每轮之间调用，取出待插入的消息（频道消息、主管提示、代执行的工具结果）。 */
drainInterjections?: () => Interjection[]
/** 每轮开始前等待，用于主管暂停成员。 */
gate?: () => Promise<void>
```

## 5. 派活与团队工具

### 5.1 主管专用工具

| 工具 | 作用 |
| --- | --- |
| `delegate_task` | 创建成员并分派任务：`profile`、`role`、`instructions`、`tools`（子集）、`limits`、`deliverable`。立即返回 `agentId`，不阻塞 |
| `wait_for` | 阻塞直到任一事件：成员交付、卡住告警、用户消息、超时；返回事件列表 |
| `send_message` | 群发或 `@` 指定成员 |
| `inspect_agent` | 读取成员最近 N 步执行轨迹（思考摘要、工具调用、结果） |
| `intervene` | 介入卡住的成员，见第 6 节 |
| `review_result` | 接受或驳回交付，打分并写一句经验，进入履历（见第 7 节） |
| `request_review` | 指定另一档案的审查员只读审查某次交付 |
| `cancel_agent` | 终止成员 |

主管的事件循环就是普通工具循环：`delegate_task` → `wait_for` → 处理事件 → 再 `wait_for` …… 直到所有交付被接受，再向用户作答。

### 5.2 成员工具

- 主管授予的现有工具子集（文件、命令、搜索、`web_fetch`、只读记忆检索等），不含核心记忆写入与 `ask_user`。
- `send_message`：在频道发言或私聊。
- `ask_lead`：向主管求助，同时触发卡住告警。
- `report`：交付，`{ status: 'done' | 'blocked' | 'partial', summary, artifacts }`，调用后本次运行结束。

### 5.3 预算与超时

- 每个 Agent 独立的 `ToolBudget`，通过现有 `toolLimits` 选项配置；主管默认 40 轮 / 120 次，成员默认沿用 8 轮 / 20 次，主管派活时可调整。
- 主管在 `wait_for` 期间暂停超时计时，复用审批暂停计时的 `onApprovalStart` / `onApprovalEnd` 机制。
- 团队级总预算：总 token、总墙钟时间；超出后系统通知主管收尾。
- 取消：用户“停止”中止整棵树，主管的 `AbortSignal` 作为所有成员信号的父级。

## 6. 卡住检测与主管介入

### 6.1 检测：系统规则判断，强模型只在触发时介入

强模型持续盯着成本太高。编排层用低成本信号判定疑似卡住，触发后才把轨迹交给主管：

| 信号 | 依据 |
| --- | --- |
| 重复调用 | `ToolBudget` 拦截的重复调用次数 ≥ 2 |
| 连续失败 | 连续 2 批工具调用全部失败（早于现有 `MAX_FAILED_TOOL_BATCHES = 3` 的硬停） |
| 无进展 | 连续 K 轮（默认 3）只读、无写入、无 `report` |
| 预算消耗 | 已用 ≥ 70% 轮数或调用次数，仍未交付 |
| 超时 | 墙钟超过派活时预估时间 |
| 主动求助 | 调用 `ask_lead`，或 `report` 状态为 `blocked` |

去抖：同一成员两次告警至少间隔 2 轮；单个成员最多被介入 3 次，超出只能接管、换人或终止。

告警以 `stall_alert` 事件交给主管的 `wait_for`，附带信号原因和用现有 `renderTranscript` 压缩后的最近轨迹。

### 6.2 介入方式

`intervene({ agentId, mode, ... })`：

| mode | 效果 |
| --- | --- |
| `hint` | 把主管的分析和指示插入成员上下文，标注 `[主管 · 介入]` |
| `tool` | 主管指定一次工具调用，系统**在成员的权限和工具集下**执行，把调用与结果插入成员上下文 |
| `pause` / `resume` | 在下一轮边界暂停或恢复成员 |
| `takeover` | 主管档案接手这个成员剩余的工作 |
| `escalate` | 换成更强的档案继续 |
| `replace` | 终止并新派一个成员从头做 |

### 6.3 协议限制与做法

- **不能改写成员的思考块**：Anthropic 的 thinking 带签名，OpenAI Responses 的 reasoning 加密，伪造或篡改会被拒绝。主管的“思考”只能作为普通文本插入。
- **不伪造 `tool_use` 块**：开启 thinking 时，Anthropic 要求带工具调用的 assistant 轮以思考块开头。代执行的工具以文本形式附在下一批 `tool_result` 里，与 4.3 节的插入机制相同：`[主管代你执行了 read_file(...)，结果：...]`。
- **跨厂商接管**：换档案时，原对话里的思考块和工具块格式不兼容。用现有 `compact` 把历史压缩成摘要文本作为新档案的起点，保留最近的工具结果原文。
- 代执行的工具同样经过成员的命令审核和人工审批，不因来自主管而提权。

## 7. 记忆与团队履历

- **主对话**：只记录用户消息、主管的对外回复和一段团队活动摘要，不把成员轨迹写入主会话，避免污染短期记忆索引和会话总结。
- **团队记录**：新增表，与现有 SQLite 同库：
  - `team_runs`：一次用户任务对应的团队运行，关联主会话 id；
  - `team_agents`：成员、档案、角色、状态、用量；
  - `team_messages`：频道消息（第 4.1 节）；
  - `agent_steps`：成员轨迹，供 `inspect_agent`、UI 和事后回看。
- **履历**：`review_result` 写入 `agent_reviews(profile, taskTag, accepted, score, interventions, tokens, durationMs, lesson)`。主管派活前，系统按档案和任务标签聚合成功率、平均介入次数、成本，连同最近几条经验注入主管提示。这是“团队会成长”的数据来源；评价完全由主管做出。
- **核心记忆**：只有主管能写，规则不变。

## 8. 污染标记与权限

- 每个成员有自己的 `ToolContext.untrustedSeen`，执行任何 `untrustedResult` 工具（文件读取与查询、命令、网页搜索、Skill、MCP）后由 executor 置为 `true`。实际上几乎所有干过活的成员都会带污染标记，这与单 Agent 现状一致：读过文件或网页后的那次运行不能写核心记忆。
- 成员发出的消息和交付带 `tainted` 标记；主管收到 `tainted` 内容后，自己的 `untrustedSeen` 也置为 `true`，现有逻辑会阻止写核心记忆。
- 审查员通过了也不清除污染标记：审查只证明质量，不证明来源可信。
- 成员权限不高于会话当前权限（`workspace` / `approval`）；成员的审批请求走同一套人工审批，卡片标明是哪个成员发起的。
- 成员不能调用 `ask_user`，需要用户输入时由主管代问。

## 9. 交叉审查

- `request_review({ target, profile })`：派一个只读审查员审查指定交付，返回问题列表与结论。
- 默认策略：写入类任务交付后，若存在不同厂商的档案，主管优先用异构模型审查。不同模型的错误更不容易重叠。
- 是否采纳审查意见由主管决定，并记入履历。

## 10. 并发与一致性

- **共享写锁**：现在每个 `ToolExecutor` 各自维护 `serialTail`，多个 Agent 之间不互斥。抽出 `WriteLock`，由会话创建并注入所有 executor，所有 Agent 的写操作全局串行；读操作仍并行。
- `edit_file` 现有的乐观冲突检测继续生效；冲突时提示成员先重新读取。
- 并发成员数受 `maxConcurrentWorkers` 限制，超出时 `delegate_task` 排队。

## 11. 事件与界面

### 11.1 SSE 事件

现有 `AgentEvent` 增加 `agentId` 字段（主管为 `lead`），并新增：

```ts
| { type: 'agent_spawned'; agentId: string; profile: string; role: string; task: string }
| { type: 'agent_status'; agentId: string; status: 'running' | 'paused' | 'waiting' | 'done' | 'blocked' | 'cancelled' }
| { type: 'team_message'; message: TeamMessage }
| { type: 'stall_alert'; agentId: string; reasons: string[] }
| { type: 'intervention'; agentId: string; mode: string; summary: string }
```

### 11.2 Web UI

- **主对话区**：用户与主管的对话照旧。
- **群聊视图**：时间线展示 `team_message`，头像区分成员，私聊以锁形标记显示，介入消息高亮。
- **成员轨迹**：`TraceDrawer` 增加成员页签，每个成员显示自己的思考与工具轨迹、档案、用量、状态。
- **`@` 提及**：输入框现有的 `@` 引用弹层增加“成员”分组；发送时 `@` 成员则走频道，不 `@` 则发给所有人（主管回复）。
- **审批卡片**：标明发起成员。

CLI 先只做最简展示：输出加 `[成员名]` 前缀，支持 `@成员名 内容`。

## 12. 对现有代码的改动

| 位置 | 改动 |
| --- | --- |
| `src/agent/index.ts` | `drainInterjections` 与 `gate` 钩子；事件带 `agentId`；成员模式下不写主会话、改写 `agent_steps` |
| `src/agent/tool_limits.ts` | 无需改动，按 Agent 传入 `toolLimits` |
| `src/tools/tool_calling/executor.ts` | 支持注入共享 `WriteLock` |
| `src/llm/` | 按档案构建客户端的注册表 `LlmProfiles` |
| `src/ui/server/llm_settings.ts` | 多档案配置与迁移 |
| `src/cli/session.ts` | `buildAgent` 拆出“按工具子集与档案构建成员”；创建团队编排器 |
| 新增 `src/team/` | `orchestrator.ts`（成员生命周期、调度、并发）、`channel.ts`（消息投递）、`stall.ts`（卡住检测）、`tools.ts`（团队工具）、`store.ts`（团队表） |
| `src/prompt/` | `init.md` 增加 `team-lead`、`team-worker` 区块；`session.md` 增加插入消息、告警等模板 |
| `src/ui/src/` | 群聊视图、成员页签、`@` 成员、设置面板档案列表 |

## 13. 分期

| 阶段 | 内容 | 完成标准 |
| --- | --- | --- |
| P0 基础 | 多档案设置、共享写锁、`drainInterjections` / `gate`、事件带 `agentId` | 单 Agent 行为与现在一致，现有测试全过 |
| P1 派活 | `delegate_task` + `wait_for` + `report`、成员工具子集、污染标记传递、团队表、UI 成员页签 | 主管能并行派 2 个成员完成任务并汇总 |
| P2 频道 | `send_message`、群聊与私聊、广播规则、用户 `@` 成员、群聊视图 | 用户在 UI 中 `@` 成员能改变其后续行为 |
| P3 监督 | 卡住检测、`inspect_agent`、`intervene` 全部模式、跨厂商接管 | 人为制造的卡住场景能被检测并通过 `hint` 或 `tool` 解除 |
| P4 成长 | `review_result`、履历聚合注入、`request_review` 异构审查 | 履历影响后续派活选择 |

## 14. 待定问题

- 成员是否有跨任务的持久身份（固定的“员工”），还是只按档案 + 角色积累履历？当前倾向后者，更简单。
- 成本显示：是否需要各档案单价来估算费用。  可以预留各模型的请求价格
- Web UI 只读历史如何回看团队运行：是否展示群聊与成员轨迹。   展示 可以看 
- 成员是否可读主会话的近期记忆索引：默认不注入，按需由主管在任务说明中提供。    是的 默认不注入
