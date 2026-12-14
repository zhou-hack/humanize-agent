import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { createCanvas, loadImage } from '@napi-rs/canvas'

if (process.platform !== 'win32') throw new Error('托盘模式仅支持 Windows')
const root = fileURLToPath(new URL('../', import.meta.url))
const dir = join(root, 'build')
const exe = join(dir, 'Enco.exe')
mkdirSync(dir, { recursive: true })

// 与聊天页面共用书包图标，用 PNG 帧生成多尺寸 Windows 图标。
const logo = readFileSync(join(root, 'src/ui/src/components/EncoLogo.vue'), 'utf8')
const paths = logo.match(/<path [^>]+\/>/g)?.join('')
if (!paths) throw new Error('未找到 enco 图标')
const styles = readFileSync(join(root, 'src/ui/src/styles.css'), 'utf8')
const shapes = paths.replaceAll('currentColor', '#652c1c').replace(/var\((--bag[\w-]*)\)/g,
  (_, name) => styles.match(new RegExp(name + ':\\s*(#[0-9a-fA-F]+)'))[1])
const sizes = [16, 20, 24, 32, 40, 48, 64, 128]
const header = Buffer.alloc(6 + 16 * sizes.length)
header.writeUInt16LE(1, 2)
header.writeUInt16LE(sizes.length, 4)
let offset = header.length
const frames = []
for (const [index, size] of sizes.entries()) {
  const image = await loadImage(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="' + size +
    '" height="' + size + '" viewBox="0 0 24 24" shape-rendering="crispEdges">' + shapes + '</svg>'))
  const canvas = createCanvas(size, size)
  canvas.getContext('2d').drawImage(image, 0, 0)
  const png = canvas.toBuffer('image/png')
  const entry = 6 + index * 16
  header[entry] = header[entry + 1] = size
  header.writeUInt16LE(1, entry + 4)
  header.writeUInt16LE(32, entry + 6)
  header.writeUInt32LE(png.length, entry + 8)
  header.writeUInt32LE(offset, entry + 12)
  frames.push(png)
  offset += png.length
}
writeFileSync(join(dir, 'enco.ico'), Buffer.concat([header, ...frames]))
const csc = ['Framework64', 'Framework'].map(folder =>
  join(process.env.SystemRoot, 'Microsoft.NET', folder, 'v4.0.30319', 'csc.exe')).find(existsSync)
if (!csc) throw new Error('需要 Windows .NET Framework 4.x 编译器')
const result = spawnSync(csc, ['/nologo', '/target:winexe', '/optimize+', '/codepage:65001',
  '/win32icon:' + join(dir, 'enco.ico'), '/out:' + exe, '/r:System.Windows.Forms.dll',
  '/r:System.Drawing.dll', join(root, 'desktop', 'windows', 'Tray.cs')], { cwd: root, stdio: 'inherit', windowsHide: true })
if (result.status !== 0) throw new Error('托盘构建失败，请先退出正在运行的托盘程序再重试')
writeFileSync(join(dir, 'node.path'), process.execPath)
console.log(exe)
if (process.argv.includes('--start')) {
  const tray = spawn(exe, [], { cwd: root, detached: true, stdio: 'ignore', windowsHide: true })
  tray.unref()
}
