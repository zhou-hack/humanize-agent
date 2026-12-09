import { loadEnvFile } from 'node:process'
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { agentStatus, DEFAULT_AGENT_BASE_URL } from './agent.js'
import { Bridge } from './bridge.js'
import { RelayClient } from '../relay/client.js'

/** 按地址创建 Relay 客户端；地址无效时提示并退出。 */
function createRelayClient(address: string | undefined): RelayClient {
  if (!address) return new RelayClient()
  let url: URL
  try {
    url = new URL(address)
  } catch {
    throw new Error(`HUMANIZE_RELAY_URL 不是有效的地址：${address}`)
  }
  if (url.protocol !== 'https:') throw new Error('HUMANIZE_RELAY_URL 只支持 https 地址')
  return new RelayClient({ hostname: url.hostname, port: Number(url.port) || 9174 })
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
  const bridge = await Bridge.create({
    agentBaseUrl,
    // 缺省连接 my.her3.xyz:9174（域名先解析成 IP 再连接）；可用环境变量换成别的 Relay
    relay: createRelayClient(process.env.HUMANIZE_RELAY_URL),
    // 任务在电脑端界面当前选中的工作区里执行
    workspaceDirectory: async () => {
      const response = await fetch(`${agentBaseUrl}/api/state`, { signal: AbortSignal.timeout(5000) })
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
