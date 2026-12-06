# 交接说明

> 最后更新：2026-12-06。分支 `main`。

## 一、现在处于什么状态

多 Agent 功能已按设计稿做完：P0 基础、P1 派活、P2 频道、P3 监督、P4 成长（履历与异构审查）全部完成并提交，设计稿第 14 节的待定问题也都有了结论。

| 项目 | 状态 |
| --- | --- |
| `npm run typecheck` | 通过 |
| `npm test` | 通过，29 个文件 163 项 |
| `npm run build`、`npm --prefix src/ui run build` | 通过，`dist/` 是最新 |
| 后台服务 | 本次会话开始时就没有在跑；需要时用 `.claude/launch.json` 里的 `web-ui`（Vite 5174）和 `web-ui-prod`（后端 3210，跑的是 `dist/`） |

## 二、P4 做了什么

- **履历**：`review_result` 写 `agent_reviews` 表；`TeamStore.modelRecords()` 按模型汇总；`src/team/guide.ts` 渲染成提示文本，和可用模型清单（档位、厂商、擅长、单价）一起经 `TeamHost.leadGuide()` 注入主管提示，每次运行现取。主管读过不可信内容后写的经验带标记，注入时注明「可能受外部内容影响」。
- **异构审查**：`request_review` 派只读审查员（`effect==='read'` 的工具，12 轮 / 40 次），优先选不同厂商的模型；评价时可带 `reviewer_id` 和 `review_adopted`。
- **档案信息**：`ModelProfile` 增加 `inputPrice` / `outputPrice`（美元 / 百万 token，可空）；设置面板每个档案（含主管）可编辑档位、擅长、单价。`TeamProvider.modelInfos()` 把档案摘要交给团队，`escalate` 不指定模型时按档位挑更强的一档。
- **预算**：总墙钟时间（默认 30 分钟）；`estimate_ms` 改成每秒一次的定时检查；暂停期间收到的 `hint` 在恢复后下一次请求前并入上一条用户消息。
- **回看**：`GET /api/history/:id/team` 与历史会话里的「团队回看」（成员轨迹、评价、频道含私聊）；`src/ui/src/teamReplay.js` 把调用与结果配对成步骤。
- **验证**：除了测试，还用本机配置的真实模型（DeepSeek）在临时目录和临时工作区里跑通一次端到端（派活、交付、审查、评价、履历汇总、回看接口），并在浏览器里核对了团队回看和设置面板；临时数据和密钥副本已删除。

## 三、已知限制

- 真实模型只验证了一条最小路径：卡住检测与介入（`hint`、`tool`、接管、升级）、跨厂商接管、命令审批链路仍只在脚本化的假模型下测过，没遇到真实卡住的场景。
- 费用只按输入输出单价和 token 数估算，不区分缓存命中等计价差异；履历按最近 500 条评价汇总。
- 履历按模型而不是按固定「员工」积累（设计稿倾向的做法）。
- 团队运行记录里模型被接管后，用量是新旧模型混合的总数，按交付时的模型归属。

## 四、环境与注意事项

- **`docs/multi-agent.md`**：用户的只读设计稿，未提交，不要改动；实现与设计稿的出入记在 `docs/overview.md`。
- **`src/data/llm-logos/`**：本机 logo，已在 `.gitignore`。
- **`tests/`**：在 `.gitignore` 里，测试只留在本机；P3、P4 的测试在 `tests/team_supervision.test.ts`、`tests/team_review.test.ts`、`tests/team_replay_view.test.ts`。
- **提交规则**：见 `AGENTS.md`，验证通过后提交、只 `git add` 具体文件、一个提交一件事、必须签名。
