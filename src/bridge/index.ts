import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { loadEnvFile } from 'node:process'
import { agentStatus, DEFAULT_AGENT_BASE_URL } from './agent.js'
import { Bridge } from './bridge.js'
import { RelayClient } from '../relay/client.js'
import { parseRelayUrl, RelaySettings } from '../ui/server/relay_settings.js'

/**
 * 按地址创建 Relay 客户端。地址的取值规则与网页设置相同：
 * 环境变量 HUMANIZE_RELAY_URL 优先，其次是网页上保存的地址，最后是默认地址。
 */
async function createRelayClient(): Promise<RelayClient> {
  const settings = new RelaySettings()
  await settings.initialize(process.env, (message) => { process.stderr.write(`警告：${message}\n`) })
  const { hostname, port } = parseRelayUrl(settings.url)
  return new RelayClient({ hostname, port })
}

async function main(): Promise<void> {
  const envPath = resolve('.env')
  if (existsSync(envPath)) loadEnvFile(envPath)
  const agentBaseUrl = process.env.HUMANIZE_AGENT_URL ?? DEFAULT_AGENT_BASE_URL
  const controller = new AbortController()
  process.once('SIGINT', () => { controller.abort() })
  process.once('SIGTERM', () => { controller.abort() })

  // 本机 Web UI 后端必须先启动：任务由它执行
  const agent = await agentStatus(agentBaseUrl)
  if (!agent.ok) {
    process.stderr.write(`连接不上本机后端 ${agentBaseUrl}。请先启动 Web UI（npm run ui），再运行桥接。\n`)
    process.exitCode = 1
    return
  }
  // 网页里已经开启桥接时，这里不再开启：两个桥接会互相干扰
  const relayState = await fetch(`${agentBaseUrl}/api/relay`, { signal: AbortSignal.timeout(5000) })
    .then(async (response) => (await response.json()) as { running?: boolean }).catch(() => ({ running: false }))
  if (relayState.running) {
    process.stderr.write('网页上已经开启了手机转交。请先在网页的设置面板里关闭，再用命令行启动。\n')
    process.exitCode = 1
    return
  }
  const bridge = await Bridge.create({
    agentBaseUrl,
    relay: await createRelayClient(),
    // 任务在电脑端界面当前选中的工作区里执行
    workspaceDirectory: async () => {
      const response = await fetch(`${agentBaseUrl}/api/state`, { signal: AbortSignal.timeout(5000) })
      if (!response.ok) throw new Error(`读取本机后端状态失败（HTTP ${response.status}）`)
      const state = (await response.json()) as { workspace?: { current_directory?: string } }
      return state.workspace?.current_directory ?? process.cwd()
    }
  })
  process.stdout.write(`桥接已启动：Relay ${bridge.relayEndpoint}，本机后端 ${agentBaseUrl}\n`)
  try {
    await bridge.run()
  } catch (error) {
    process.stderr.write(`桥接运行失败：${error instanceof Error ? error.message : String(error)}\n`)
    process.exitCode = 1
  }
}

await main()
