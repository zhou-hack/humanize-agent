import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { build } from 'esbuild'
import { weixinReply } from './reply.js'
import { parseFileRequest, sendRequestedFile } from './send_file.js'
import type { WeixinHandlers } from './runtime.js'

const modules = ['./reply.js', './attachment_tools.js', './send_file.js']

/** 开发模式只更新无状态的消息处理部分，连接、会话库和工具锁沿用原实例。 */
export function hotWeixin(options: Parameters<typeof weixinReply>[0], directory = resolve('src/weixin')) {
  let active: WeixinHandlers = { reply: weixinReply(options), parseFileRequest, sendRequestedFile }
  let previous: string[] = []
  return {
    async load(): Promise<WeixinHandlers> {
      try {
        const sources = await Promise.all(modules.map(name =>
          readFile(resolve(directory, name.replace(/\.js$/, '.ts')), 'utf8')))
        if (sources.every((source, i) => source === previous[i])) return active
        const result = await build({
          stdin: { contents: "export { weixinReply } from './reply.js'; export { parseFileRequest, sendRequestedFile } from './send_file.js'" },
          platform: 'node', format: 'esm', bundle: true, write: false, logLevel: 'silent',
          plugins: [{
            name: 'weixin',
            setup(builder) {
              // 打包刚读到的源码快照；共享依赖仍从后端已构建的模块加载。
              builder.onResolve({ filter: /^\./ }, ({ path }) => modules.includes(path)
                ? { path, namespace: 'weixin' }
                : { path: new URL(path, import.meta.url).href, external: true })
              builder.onLoad({ filter: /.*/, namespace: 'weixin' }, ({ path }) =>
                ({ contents: sources[modules.indexOf(path)]!, loader: 'ts' }))
            }
          }]
        })
        const code = Buffer.from(result.outputFiles[0]!.contents).toString('base64')
        const next = await import('data:text/javascript;base64,' + code)
        const reply = next.weixinReply(options)
        if (![reply, next.parseFileRequest, next.sendRequestedFile].every(fn => typeof fn === 'function')) {
          throw new Error('微信处理器导出不完整')
        }
        active = { reply, parseFileRequest: next.parseFileRequest, sendRequestedFile: next.sendRequestedFile }
        previous = sources
      } catch {
        console.warn('微信热更新失败，继续使用上一版处理器。请检查 src/weixin 源码。')
      }
      return active
    }
  }
}
