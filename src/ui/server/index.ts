import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { loadEnvFile } from 'node:process'
import { createCliSession } from '../../cli/session.js'
import { createLlmSummarizer } from '../../cli/summarize.js'
import { SwitchableLlmClient } from '../../llm/index.js'
import { MemoryService } from '../../memory/index.js'
import type { TeamProvider } from '../../team/types.js'
import { createLlmCommandJudge } from '../../tools/tool_calling/index.js'
import { createUiRuntime, type UiRuntime } from './app.js'
import { LlmProfiles } from './llm_profiles.js'
import { SearchConfig } from './search_settings.js'
import { renderPrompt } from '../../prompt/loader.js'

const HOST = '127.0.0.1'
const PORT = 3210

async function main(): Promise<void> {
  let memory: MemoryService | undefined
  let runtime: UiRuntime | undefined
  try {
    const envPath = resolve('.env')
    if (existsSync(envPath)) loadEnvFile(envPath)
    // 模型可在网页设置中热切换，因此各处共用同一个代理客户端。
    const llm = new SwitchableLlmClient()
    // 旧配置自动成为 lead 档案；成员按模型名取客户端，未单独配置的模型沿用主管的协议与 Key
    const profiles = new LlmProfiles()
    await profiles.initialize(process.env, (message) => printError('警告', new Error(message)))
    const leadClient = profiles.buildLeadClient()
    if (leadClient) llm.set(leadClient)
    if (!profiles.leadView().configured) {
      process.stdout.write('尚未配置模型：请在网页左下角设置中填写，或在 .env 中配置。\n')
    }
    const team: TeamProvider = {
      client: (model) => profiles.workerClient(model),
      contextTokens: (model) => profiles.workerContextTokens(model),
      models: () => profiles.view().workerModels,
      modelInfos: () => profiles.modelInfos(),
      maxConcurrentWorkers: () => profiles.view().maxConcurrentWorkers,
      maxWorkersPerTask: () => profiles.view().maxWorkersPerTask,
      leadModel: () => profiles.leadView().model,
      leadClient: () => profiles.buildLeadClient() ?? llm
    }
    const searchConfig = new SearchConfig()
    await searchConfig.initialize(process.env, (message) => printError('警告', new Error(message)))
    memory = new MemoryService({
      summarize: createLlmSummarizer(llm),
      onSummaryError: (error) => printError('警告：会话总结失败', error)
    })
    const memoryService = memory
    const commandJudge = createLlmCommandJudge({ llm })
    runtime = await createUiRuntime({
      memory: memoryService,
      llmProfiles: profiles,
      onLeadSaved: () => { llm.set(profiles.buildLeadClient()) },
      searchConfig,
      createSession: (requestApproval, askUser) => createCliSession({
        memory: memoryService,
        llm,
        requestApproval,
        askUser,
        team,
        contextTokens: () => profiles.contextTokens(),
        getTavilyKey: () => searchConfig.getTavilyKey(),
        getSearchProxy: () => searchConfig.getProxy(),
        commandJudge,
        system: renderPrompt('init/default-system', { platform: process.platform }),
        onBuiltinWarning: (message) => {
          process.stderr.write(`警告：${message}\n`)
        }
      })
    })

    await new Promise<void>((resolveListen, reject) => {
      runtime?.server.once('error', reject)
      runtime?.server.listen(PORT, HOST, () => resolveListen())
    })
    process.stdout.write(`Humanize Agent UI：http://${HOST}:${PORT}\n`)

    let closing = false
    const close = async (): Promise<void> => {
      if (closing) return
      closing = true
      await runtime?.close()
      await memory?.close()
    }
    process.once('SIGINT', () => {
      void close().then(() => { process.exitCode = 0 })
    })
    process.once('SIGTERM', () => {
      void close().then(() => { process.exitCode = 0 })
    })
  } catch (error) {
    await runtime?.close().catch(() => undefined)
    await memory?.close().catch(() => undefined)
    printError('UI 启动或运行失败', error)
    process.exitCode = 1
  }
}

function printError(prefix: string, error: unknown): void {
  const message = error instanceof Error ? error.message : '未知错误'
  process.stderr.write(`${prefix}：${message}\n`)
}

await main()
