# AGENTS.md

humanize-agent 的协作规则，面向所有在本仓库工作的编码 Agent。Claude Code 通过 [CLAUDE.md](CLAUDE.md) 引用本文件。

## 提交规则

**每次修改都要提交。** 一项改动完成并验证通过后，立即提交，不要把多项无关改动攒成一个提交，也不要把改动留在工作区。

1. 提交前先验证：`npm run typecheck` 与 `npm test` 必须通过；改动了前端时再跑 `npm --prefix src/ui run build`。
2. 只用 `git add <具体文件>` 暂存本次改动涉及的文件，不用 `git add .` / `git add -A`，避免带入无关改动或密钥。
3. 一个提交只做一件事；前后端、文档、重构分别提交。
4. 提交信息沿用现有风格：`<type>(<scope>): <中文描述>`，scope 可省略。
   - type：`feat` 新功能、`fix` 修复、`refactor` 重构、`docs` 文档、`test` 测试、`style` 样式、`structure` 结构调整。
   - 示例：`feat(ui): 目录选择改为拉起系统对话框`、`fix: 构建时容忍缺失的内置工具目录`。
5. 提交信息末尾加一行 `Co-authored-by: Copilot <223556219+Copilot@users.noreply.github.com>`（由 Copilot 参与时）。
6. 提交必须签名：仓库已配置 SSH 签名（`commit.gpgsign=true`、`gpg.format=ssh`，密钥 `~/.ssh/humanize_agent_signing`），直接 `git commit` 即可自动签名。提交后用 `git log -1 --format='%h %G?'` 确认为 `G`；不要用 `--no-gpg-sign` 或 `-c commit.gpgsign=false` 绕过，签名失败就停下来告诉用户，不要改配置或换密钥。
7. 不要 `--no-verify`，不要 `git push --force`，不要改写已有历史。除非用户明确要求，不要自动 push。
8. 没有任何改动时不要创建空提交。

## 项目概览

TypeScript Agent：三级长期记忆、真实工具调用、命令权限控制、交互 CLI，以及 Vue Web UI。Node.js >= 22.13（记忆模块使用内置 `node:sqlite`）。详细设计见 [docs/overview.md](docs/overview.md)。

| 目录 | 职责 |
| --- | --- |
| `src/agent/` | Agent 主循环与上下文压缩 |
| `src/cli/` | CLI 入口与 `createCliSession`（CLI 与 Web UI 共用） |
| `src/llm/` | Anthropic / OpenAI（Responses、Chat Completions）适配与运行时切换 |
| `src/memory/` | 三级记忆、会话归档与检索（设计见 `src/memory/DESIGN.md`） |
| `src/tools/` | 工具调用、命令审核、Skill、MCP、`ask_user`（设计见 `src/tools/tool_calling/DESIGN.md`） |
| `src/prompt/` | 提示词资源与加载 |
| `src/sandbox/` | 工作区与命令沙箱 |
| `src/ui/server/` | Web UI 后端（Node http + SSE） |
| `src/ui/src/` | Web UI 前端（Vue 3 + Vite），独立 `package.json` |
| `tests/` | Vitest 测试 |

## 常用命令

PowerShell 默认禁止运行 `npm.ps1`，在 Windows 下请用 `npm.cmd`。

```bash
npm install                      # 后端依赖
npm --prefix src/ui install      # 前端依赖（使用 Web UI 时）
npm run typecheck                # tsc --noEmit，包含 tests/
npm test                         # vitest run
npm run build                    # 构建后端并复制内置资源
npm run cli                      # CLI
npm run ui                       # 构建并启动 Web UI（http://127.0.0.1:3210）
npm run ui:api                   # 仅后端，端口 3210
npm run ui:dev                   # 仅前端 Vite，端口 5173，/api 代理到 3210
```

改了后端代码后，`ui:api` 需要重启才会生效；前端由 Vite 热更新。

## 代码约定

- ESM + TypeScript `strict`，导入本地模块时带 `.js` 后缀（NodeNext）。
- 前端用 Vue 3 `<script setup>` 与普通 JS，样式集中在 `src/ui/src/styles.css`，使用其中的 CSS 变量，不要写死颜色。
- 注释只写需要解释的地方；界面文案与注释使用中文。
- 只做与任务相关的改动，不顺手重构无关代码。
- 新增行为时在 `tests/` 补少量针对性的 Vitest 用例。注意 `tests` 目前在 `.gitignore` 中，用例只留在本机、不会进入提交。

## 必须注意的事

- **会话处理器要两边都接**：`requestApproval` 和 `askUser` 必须同时传给 `src/cli/index.ts` 与 `src/ui/server/index.ts` 里的 `createCliSession`，漏一处会报 `unknown_tool`。
- **密钥与本机数据不入库**：`.env`、`src/data/llm-settings.json`、`*.db`、`src/data/memory/MEMORY.md` 已在 `.gitignore`，不要提交，也不要在日志、提交信息或界面里输出完整 API Key（页面只显示末 4 位）。
- **服务只监听本机**：Web UI 后端绑定 `127.0.0.1`，不要改成对外监听。
- **历史只读**：Web UI 的历史对话不支持修改、恢复或写入。
- **文件夹选择**：浏览器拿不到本地绝对路径，目录选择通过 `POST /api/pick-directory` 由服务端调起系统对话框（实现在 `src/ui/server/folder_dialog.ts`），失败时退回页面内目录浏览。
- 任务运行期间不能修改模型配置、切换工作区或权限，接口会返回 409。

## 前端设计

保持现有风格（奶油底、衬线标题、陶土橙强调色）。调整界面时：

- 文案精简，不堆说明文字；表单提示能删则删。
- 文字对比度不低于 WCAG AA（正文 4.5:1），强调色文字用 `--accent-ink`，实心按钮底色用 `--accent-fill`。
- 保留可见的键盘焦点，尊重 `prefers-reduced-motion`，动效避免弹跳曲线。
- 窄屏（≤860px）下侧栏与执行轨迹为浮层，改布局后需检查 390px 宽度无横向滚动。
- 可用 `npx impeccable detect http://localhost:5173` 检查渲染后的页面（Inter 字体告警是已知且接受的）。

## 文档维护

改动影响用户可见行为、命令或目录结构时，同步更新 [README.md](README.md) 与 [docs/overview.md](docs/overview.md)，并和代码放在同一个提交里。
