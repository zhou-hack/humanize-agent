# 交接说明

> 最后更新：2026-12-06。分支 `main`。

## 一、现在处于什么状态

多 Agent 的 P0、P1、P2、P3 都已完成并提交，P4（履历与交叉审查）未开始。

| 项目 | 状态 |
| --- | --- |
| `npm run typecheck` | 通过 |
| `npm test` | 通过，27 个文件 147 项 |
| 后端构建 `dist/` | 已是最新（含 P3），但后台 3210 服务还是旧进程，需要重启才生效 |
| 前端 | Vite 5174 热更新；`npm --prefix src/ui run build` 已构建 |

## 二、已完成并提交

- **编排原型**：`bed334e`、`1b32eb9`
- **P0 基础**、**P1 派活**、**多 Agent 模式入口**、**模型 logo**、**P2 频道**：见 `git log`，最后一个是 `3d83262`
- **P3 监督**：
  - Agent 层：`round_end` 信号、`executeExternal`、`resetForHandoff`、`setLlm`、`splitForHandoff` `2114731`
  - 团队层：`StallDetector`、`inspect_agent`、`intervene` 七种模式、跨厂商接管 `9326eaf`
  - 主管提示词 `c384095`；Web 推送与 CLI 展示 `950a065`；前端成员轨迹的告警与介入记录 `96434ca`；文档 `db92abf`

## 三、P3 的实现要点

- **卡住检测**在 `src/team/stall.ts`，编排器 `onRoundEnd` 喂信号；命中后发 `stall_alert`（界面事件 + 主管 `wait_for` 事件，带 `renderTranscript` 压缩轨迹）。
- **介入**在 `TeamOrchestrator.intervene`：`hint` / `tool` 进成员 `interjections` 队列并计入上限 3 次；`pause` / `resume` / 模型切换走成员的 `gate`（轮边界）；`takeover` 用主管客户端，`escalate` 用 `model` 指定的客户端，缺省换成主管模型；`replace` 先派新成员再终止旧的。
- **接管的上下文重建**：新模型用 `task/compact` 生成摘要（失败退回截短转写），最近 3 次工具结果保留原文并去掉过期的预算提示，只留一条纯文本用户消息。
- **预估耗时**：`delegate_task` 新增可选参数 `estimate_ms`（10 秒到 1 小时），超过触发告警，扣除暂停与等主管回复的时间。
- **污染标记**：`round_end` 带 `untrustedSeen`，成员读过不可信内容就标记；主管 `inspect_agent` 或收到该成员的 `stall_alert` 后同样不能写核心记忆。

## 四、已知限制

- **没有真实模型验证**：多 Agent 模式的所有测试都是脚本化的假模型，没用真实模型做过端到端验证（尤其是跨厂商接管、`tool` 模式代执行经人工审批的链路）。
- **暂停时的 `hint` 延迟**：成员暂停期间收到的 `hint`，要等它恢复后跑完下一批工具才进上下文。
- **超时信号**只在每批工具结束时检查，卡在一次很长的模型调用里不会告警。
- **预算与超时共用一个只告警一次的标记**；连续失败与无进展通常会一起报。
- **`escalate` 不按档位自动挑模型**：缺省只会换成主管模型。
- **P4 未开始**：`review_result`、履历聚合与 `request_review` 异构审查；成本显示（设计稿里「可以预留各模型的请求价格」）也还没做。

## 五、环境与注意事项

- **后台服务**：后端 3210 跑 `dist/ui/server/index.js`，目前是 P3 之前的进程；要看到 P3 需要重启后端。Vite 5174 直接读源码。
- **`docs/multi-agent.md`**：用户的只读设计稿，状态仍写「设计中」，未提交，不要改动。
- **`src/data/llm-logos/`**：本机 logo，已在 `.gitignore`。
- **`tests/`**：在 `.gitignore` 里，测试只留在本机；P3 的测试在 `tests/team_supervision.test.ts`。
- **提交规则**：见 `AGENTS.md`，验证通过后提交、只 `git add` 具体文件、一个提交一件事、必须签名。
