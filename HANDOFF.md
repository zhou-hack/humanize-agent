# enco 成长智能体 · 手机同步设计与开发交接

更新于 2026-12-14，电脑端分支 `feature/noclosechat`，代码基线 `39e89c2`。本文前两节记录本机源码现状，第三节起是待实施方案。旧版多 Agent 交接保留在文末。

**接手后先复现关键路径**。用临时工作区复现「手机发起 → 电脑续聊修改报告 → 手机重新打开原会话」。先证明两条文本能回到正确会话，再用同一用例验证产物卡。第一版只要能区分“仅在电脑”和“可下载”，不要顺带把个人档案、电脑历史或整个工作区搬上 Relay。

## 1. 主线与交接边界

[产品设计](docs/design1.md)把 enco 定位为陪伴大学四年的成长智能体。平时从项目、课程、比赛中积累经历和证据，按周看行动、按学期看方向。手机是学生随手记录和接着聊的入口，电脑承担本地执行、长期记忆与档案计算。

| 范围 | 已有能力 | 后续衔接 |
| --- | --- | --- |
| 成长档案 | 经历、目标、技能与证据，支持回顾和修正 | 档案继续以电脑为准，手机先沿用会话提问 |
| 周报和学期图卡 | Web「成长档案 → 成长图卡」含趋势、分类、技能、里程碑、目标、追问，可下载 PNG、发起 AI 复盘 | 后续按需分享单张快照，复用现有统计 |
| 微信 iLinkBot | 绑定私聊可按上下文发送图卡，另有周报订阅 | 微信与 Android 的身份、会话、文件传输各自独立 |
| enco Android + Relay | 手机发任务到电脑，电脑执行并交付，绑定会话支持电脑续聊文本回传 | 优先补齐续聊产物展示、离线可靠性和下载 |

图卡入口见 [review.ts](src/growth/review.ts)、[card.ts](src/growth/card.ts)、[GrowthCards.vue](src/ui/src/components/GrowthCards.vue)。本地 `GET /api/growth?reviews=1` 首屏返回 `reviews.week` 和 `reviews.term`，`GET /api/growth/card?period=week|term` 按需生成 PNG。周从周一起算，学期按 2–7 月、8–次年 1 月划分。手机无需自行重算。Web 服务保持监听 `127.0.0.1`。

**注意未提交改动**。`src/ui/server/app.ts` 有未提交的产物清单草稿，未包含在基线提交中。在其他机器仅检出 Git 会缺这段代码。先看 `git status -sb` 和 `git diff -- src/ui/server/app.ts`，保留原改动。相邻 Android 工程也有独立改动。以下对照本机源码，线上 Relay 版本和真机表现仍需核实。

## 2. 三端现状

### 2.1 先分清两条路径

```text
手机发起任务
  enco → Relay session / task → Bridge → 本机 /api/bridge/runs (SSE)
       ← 任务事件、审批与提问、最终回复、交付文件 ID ← TaskExecutor

电脑在已绑定对话续聊
  Web runAgent → recordComputerTurn → ComputerSync.pending
  Bridge 轮询 → POST /api/v1/sessions/{session_id}/computer-messages
  Android ← GET /api/v1/sessions/{session_id}/messages?after_id=…
```

- **手机发起**。`TaskExecutor` 把本机 `conversationId`（协议中的 `context_id`）绑定到 Relay 的 `session_id`。一次任务有独立的 `task_id`。回复中独占一行的 `[交付文件] 相对路径` 经 `splitDeliverables` 拆出，上传成功后通过任务结果关联 `file_ids`。现有任务交付限制为每个文件 16 MiB。
- **电脑续聊**。Web 完成一轮后检查映射，依次写用户文本和非空助手回复。纯电脑对话没有映射就跳过。此时没有新的手机任务，不能拿历史 `task_id` 给新文件挂账。
- **Relay 接收**。桥接签名发送 `{context_id, role, content}`。Relay 校验设备所属会话与上下文，错配返回 409，成功返回 `message_id`。现有电脑客户端没有保存这个回执。
- **手机读取**。Android 以 `after_id` 拉新增、`before_id` 翻历史，按消息 ID 去重。现有产物卡从任务文件和工具事件组装。仅把路径拼进聊天文本，无法获得下载凭据。

### 2.2 排查入口

| 工程 | 从哪里看 | 重点 |
| --- | --- | --- |
| 本仓库 | [app.ts](src/ui/server/app.ts) 的 `runAgent`、`recordComputerTurn` | Web 一轮结束、消息入队与未提交草稿 |
| 本仓库 | [executor.ts](src/bridge/executor.ts)、[bridge.ts](src/bridge/bridge.ts) | 绑定、任务交付、`syncComputerMessages` |
| 本仓库 | [computer_sync.ts](src/relay/computer_sync.ts)、[client.ts](src/relay/client.ts) | 持久化、签名请求与重试边界 |
| 相邻 `../encoBridge` | `app/main.py` 的 `ComputerMessage`、`sync_computer_message`、`list_messages`，`tests/test_api.py` | 入参、事务、分页、权限和兼容测试 |
| 相邻 `../enco` | `app/src/main/java/xyz/her3/enco/` 下的 `relay/RelayModels.kt`、`relay/RelayClient.kt` | 消息模型与解码 |
| 同一 Android 源码根 | `ui/relay/RelayViewModel.kt`、`RelayScreen.kt`、`RelayArtifacts.kt`，`ui/chat/ChatScreen.kt` | 增量合并、会话气泡、任务卡片与保存操作 |

### 2.3 草稿与故障点

1. 草稿在 `tool_call` 时收集 `edit_file` 参数，把路径与交付标记合并，额外排入一条 `[enco-artifacts]` 加 JSON 数组的助手消息。此处没有上传字节。本机 Android 源码未发现此前缀的解析，直接上线可能显示原始 JSON，列表摘要也会受影响。
2. 调用可能被拒绝、失败或没有变化。Android 现有 `editedFiles(events)` 也只看调用。两条路径都应验证结果。`splitDeliverables` 匹配全文独占行，示例和代码块也可能命中。文本标记不能单独证明文件存在或授权上传。
3. `src/data/computer-sync.json` 保存 `sessions` 映射和 `pending` 数组。超过 200 条会丢掉最早记录。临时文件重命名只能保证一次替换完整，两个写者仍可能互相覆盖。逐条入队还会留下半轮消息。
4. 桥接按队首发送，缺映射或失败会阻塞后续会话，成功后按数量删除。若服务端已提交但响应丢失，重试会创建新 ID，手机按 ID 去重也无效。待发项只存 `contextId`，重绑后按最新映射投递有串会话风险。

## 3. 建议的首版体验

> 手机让电脑整理实验报告。回到电脑后，学生补充“加一段误差分析”，并在原对话继续。之后打开手机，原会话里依次出现这句要求、助手回复和紧邻回复的产物卡。切换页面、重新登录、翻历史后，卡片仍在同一轮。

| 手机上的展示 | 产生条件 | 可用操作 |
| --- | --- | --- |
| 实验报告.md · 仅在电脑 | 本轮确实写入，允许展示文件名，尚无远端文件 | 只读，无下载按钮 |
| 实验报告.pdf · 248 KB | 服务端已关联有效文件 ID，并返回大小 | 下载或保存，失败可重试 |
| 实验报告.pdf · 已过期 | Relay 确认文件失效 | 保留名称，禁用下载，提示重新交付 |
| 本轮没有产物 | 没有可信结果或全部被过滤 | 仅显示正文，不留空卡片 |

默认仅展示安全文件名。重名时用经审查的相对目录区分。移动端按轮次归属卡片，不能把所有文件堆到最新任务下。历史消息只读。纯电脑新会话、全量档案镜像和双向文件编辑留到单独立项。

## 4. 三端协议提案（尚未上线）

### 4.1 消息与产物

建议保留现有路径，Relay 先扩展可选字段并声明能力。下面是助手消息示例，用户消息沿用同一 `turn_id`、独立 `client_message_id`，不带产物。

```json
{
  "context_id": "ctx-demo",
  "role": "assistant",
  "content": "已补充误差分析。",
  "client_message_id": "msg-demo-02",
  "turn_id": "turn-demo-01",
  "artifacts": [
    { "kind": "local", "name": "实验报告.md" }
  ]
}
```

- 本机在首次入队前生成稳定 ID。Relay 在设备、会话和客户端消息 ID 上建唯一约束，同一请求重放返回原 `message_id`，同键异内容拒绝并记录冲突。保留现有签名、设备归属及上下文校验。列表接口和历史分页都要回传扩展字段。
- 同一轮用户消息先于助手。产物附在助手消息上。只有文件时用“本轮有 1 个产物”等可读摘要满足非空正文约束。摘要和搜索只用正文。旧 Android 忽略可选字段，未知产物类型跳过。旧 Relay 沿用纯文本，界面标明仅同步正文，不宣称已传文件。
- `local` 只含展示信息。后续 `file` 必须携带经 Relay 核验的 `file_id`、名称、大小和有效状态。禁止用正文前缀、模型生成的 ID 或任意路径触发下载。发布前确认 Relay 如何声明协议版本，避免旧服务静默忽略字段后仍被判定成功。

### 4.2 电脑端如何确定产物

1. 在一轮内按 `agentId + callId` 关联 `tool_call` 和 `tool_result.toolUseId`。仅采信成功且 `changed === true` 的 `edit_file` 返回路径，参考 [edit_file.ts](src/tools/tool_calling/file_tools/edit_file.ts)。失败、拒绝、取消、无变化及未配对结果均跳过。其他工具以后逐个接入。
2. 把“改过”与“交付”分开处理。保留普通正文和引用示例，交付候选经独立校验。以本轮工作区为根核对真实路径与普通文件，拒绝越界、链接逃逸、凭证和受限目录。按规范路径去重，同一文件有有效下载版本时合并展示。不要把绝对路径写入同步元数据。
3. 如需交付字节，确认分享范围后固定文件版本，上传前复核大小与摘要。文件已更改、被删或无法读取时保留正文并报告状态。禁止因一次编辑自动上传整个文件。现有手机任务的上传流程需单独回归。
4. 电脑续聊下载需要 Relay 新增会话级文件关联或等价机制。建议先上传到该设备和会话的暂存区，再随助手消息原子关联，回收未关联文件。下载时复核归属、有效期与完整性。服务端未支持前只做 `local`。

### 4.3 断网、并发与解绑

建议用本机 SQLite 事务同时写入一轮及其投递目标。保存绑定代次、设备、会话、上下文、轮内顺序、稳定消息 ID、重试次数和下次尝试时间。队列不存签名私钥。按会话串行、跨会话独立推进，收到回执后按 ID 确认。

| 场景 | 预期处理 |
| --- | --- |
| 超时、断网、5xx | 持久化待发，指数退避并加抖动，同 ID 重放。Web 显示待同步，不影响本机答案 |
| 401、解绑、切换设备 | 暂停旧绑定队列，清理授权，隔离旧数据，绝不自动转投新设备 |
| 404、上下文 409、缺映射 | 隔离对应会话并显示原因，其他会话继续。恢复前复核原目标 |
| 空间不足、队列超限 | 明示未同步数量，保留可恢复记录，禁止静默截断 |
| 历史分页与实时刷新重叠 | 手机按服务端 ID 合并排序，切换会话后丢弃旧请求的迟到响应 |

迁移时暂停旧写者，保留本地备份，事务导入并记录迁移版本。旧记录缺少绑定证据时先隔离。已发但无回执的旧记录无法凭文本可靠去重，列为待核对。回滚先停新投递，保留新队列和回执，禁止两个队列同时补发。日志只记脱敏标识、数量与错误类别。

## 5. 可独立交付的阶段

| 顺序 | 工作与依赖 | 完成条件 |
| --- | --- | --- |
| 0 · 复现与测试 | 本仓库先固定绑定、无绑定、成功编辑与失败编辑样例，三端共用匿名样例 | 模拟 Relay 能复现当前文本流和草稿问题，明确失败发生在哪一段 |
| 1 · 可靠文本 | Relay 先加幂等和能力声明，电脑再迁移队列，Android 验证顺序 | 断网、进程退出、回执丢失后每条只显示一次，重绑无串发 |
| 2 · 只读产物 | Relay 持久化并回传元数据，Android 先兼容读取，电脑最后打开写入 | 修改成功才出现卡，旧端可读正文，历史与增量一致 |
| 3 · 可下载交付 | 确认分享规则与保留期，补会话文件上传、关联、下载和过期处理 | 真机保存后摘要一致，跨设备访问被拒，过期有提示 |
| 4 · 成长图卡 | 依赖阶段 3，按用户请求生成周报或学期 PNG，再走同一交付链路 | 手机可保存所选周期图卡，纠正记录后重新生成可见新结果，旧快照标明生成时间 |

**下一次提交建议**先在本机 `tests/bridge_loop.test.ts` 和 `tests/ui_bridge.test.ts` 周边补复现用例，再把已验证的编辑结果收集逻辑提成独立函数，暂不启用新消息格式。测试目录被忽略，跨工程交接时保留下表作为可重建的验收清单。

**需要产品确认的边界**包括电脑主动新建会话是否允许手动分享、文件名能否显示目录、下载文件保留多久、解绑是否删除远端副本、图卡是否需要手机原生交互。确认前只在已有绑定会话内做最小同步，图卡按需分享，已下载副本不会随电脑档案修改自动更新。

## 6. 验收与运行

用临时工作区、模拟模型、独立 Relay 测试库和测试设备。先跑自动化，再用 Android 真机覆盖前后台切换和保存。下表是验收计划，本次文档交接未执行三端真机联调。

| 用例 | 检查点 |
| --- | --- |
| 手机发起 A，电脑在 A 续聊，另开本地 B | A 按顺序新增用户与助手，B 无出站记录，原任务结果不重复 |
| 同一文件编辑两次，多 Agent 使用相同调用 ID | 每个成功结果归属正确，文件去重，拒绝、空改和失败不显示 |
| 引用交付示例、伪造前缀、越界路径、链接、凭证、超过 16 MiB | 示例保留为文本，无伪造下载，无受限文件出站 |
| 入队时并发确认，积压超过 200 条，服务端写入后断线 | 无静默丢失或重复，重启后可继续，其他会话不被阻塞 |
| 离线解绑后换设备，旧会话返回 409 | 旧消息不投新设备，界面有可定位的状态 |
| 新旧端混用，翻页、刷新、切后台再回来 | 无裸 JSON、重复卡、错位卡或过期下载按钮 |
| 周一、2 月和 8 月边界，删除经历后再生成 | 与电脑同一周期数据一致，无额外档案明细随附件上传 |

电脑端在仓库根目录使用 Node.js ≥ 22.13 和 PowerShell。针对桥接可先运行以下命令。

```powershell
git status -sb
git diff -- src/ui/server/app.ts
npm.cmd test -- tests/bridge_executor.test.ts tests/bridge_loop.test.ts tests/relay_client.test.ts tests/ui_bridge.test.ts tests/ui_relay.test.ts
npm.cmd run typecheck
npm.cmd test
```

改前端再跑 `npm.cmd --prefix src/ui run build` 并检查 390px。后端运行前按需 `npm.cmd run build`，`ui:hot` 的微信热更新不覆盖桥接代码。联调前查看 `GET /api/relay` 及现有运行实例，避免重复启动。不要在生产绑定上做故障注入。提交遵守 [AGENTS.md](AGENTS.md)，分工程核对改动与签名，不带入本地数据。

---

<details>
<summary>历史交接 · 2026-12-06 多 Agent（当时的分支、测试和服务状态仅供参考）</summary>

## 交接说明

> 最后更新：2026-12-06。分支 `main`。

### 一、现在处于什么状态

多 Agent 功能已按设计稿做完：P0 基础、P1 派活、P2 频道、P3 监督、P4 成长（履历与异构审查）全部完成并提交，设计稿第 14 节的待定问题也都有了结论。

| 项目 | 状态 |
| --- | --- |
| `npm run typecheck` | 通过 |
| `npm test` | 通过，29 个文件 163 项 |
| `npm run build`、`npm --prefix src/ui run build` | 通过，`dist/` 是最新 |
| 后台服务 | 本次会话开始时就没有在跑；需要时用 `.claude/launch.json` 里的 `web-ui`（Vite 5174）和 `web-ui-prod`（后端 3210，跑的是 `dist/`） |

### 二、P4 做了什么

- **履历**：`review_result` 写 `agent_reviews` 表；`TeamStore.modelRecords()` 按模型汇总；`src/team/guide.ts` 渲染成提示文本，和可用模型清单（档位、厂商、擅长、单价）一起经 `TeamHost.leadGuide()` 注入主管提示，每次运行现取。主管读过不可信内容后写的经验带标记，注入时注明「可能受外部内容影响」。
- **异构审查**：`request_review` 派只读审查员（`effect==='read'` 的工具，12 轮 / 40 次），优先选不同厂商的模型；评价时可带 `reviewer_id` 和 `review_adopted`。
- **档案信息**：`ModelProfile` 增加 `inputPrice` / `outputPrice`（美元 / 百万 token，可空）；设置面板每个档案（含主管）可编辑档位、擅长、单价。`TeamProvider.modelInfos()` 把档案摘要交给团队，`escalate` 不指定模型时按档位挑更强的一档。
- **预算**：总墙钟时间（默认 30 分钟）；`estimate_ms` 改成每秒一次的定时检查；暂停期间收到的 `hint` 在恢复后下一次请求前并入上一条用户消息。
- **回看**：`GET /api/history/:id/team` 与历史会话里的「团队回看」（成员轨迹、评价、频道含私聊）；`src/ui/src/teamReplay.js` 把调用与结果配对成步骤。
- **验证**：除了测试，还用本机配置的真实模型（DeepSeek）在临时目录和临时工作区里跑通一次端到端（派活、交付、审查、评价、履历汇总、回看接口），并在浏览器里核对了团队回看和设置面板；临时数据和密钥副本已删除。

### 三、已知限制

- 真实模型只验证了一条最小路径：卡住检测与介入（`hint`、`tool`、接管、升级）、跨厂商接管、命令审批链路仍只在脚本化的假模型下测过，没遇到真实卡住的场景。
- 费用只按输入输出单价和 token 数估算，不区分缓存命中等计价差异；履历按最近 500 条评价汇总。
- 履历按模型而不是按固定「员工」积累（设计稿倾向的做法）。
- 团队运行记录里模型被接管后，用量是新旧模型混合的总数，按交付时的模型归属。

### 四、环境与注意事项

- **`docs/multi-agent.md`**：用户的只读设计稿，未提交，不要改动；实现与设计稿的出入记在 `docs/overview.md`。
- **`src/data/llm-logos/`**：本机 logo，已在 `.gitignore`。
- **`tests/`**：在 `.gitignore` 里，测试只留在本机；P3、P4 的测试在 `tests/team_supervision.test.ts`、`tests/team_review.test.ts`、`tests/team_replay_view.test.ts`。
- **提交规则**：见 `AGENTS.md`，验证通过后提交、只 `git add` 具体文件、一个提交一件事、必须签名。

</details>
