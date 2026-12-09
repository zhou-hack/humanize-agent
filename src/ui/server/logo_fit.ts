import { inflateSync } from 'node:zlib'

/**
 * 图标在头像里的大小、位置与显示方式。
 *
 * 图标素材是正方形 PNG，图形四周留有透明边，而且各图标的留白不同：
 * 一律按同一个比例放大，顶到素材边缘的图形（如 GLM、Grok）会被切掉；不放大，留白多的又显得小。
 * 这里读出图形实际占的范围，为每个图标算出各自的大小，并判断图形是不是深色的。
 */

export interface LogoFit {
  /** 图形相对头像宽度的缩放比例，如 1.2 表示放大到 120%。 */
  scale: number
  /** 图形中心相对素材中心的偏移（占素材宽度的比例），用来把偏心的图形摆正。 */
  offsetX: number
  offsetY: number
  /** 图形以深色为主：放在深色背景上时需要反相成浅色才看得见。 */
  dark: boolean
}

/** 缩放比例的上下限：太小显得空，太大容易糊。 */
const MIN_SCALE = 1
const MAX_SCALE = 1.6
/** 图形与头像边缘之间留出的余量。 */
const MARGIN = 0.97
/** alpha 低于这个值算透明（抗锯齿的边不算进图形范围）。 */
const ALPHA_THRESHOLD = 16
/** 图形的不透明像素里，深色像素占到这个比例就算深色图标。 */
const DARK_SHARE = 0.6
/** 亮度低于这个值算深色像素（0-255）。 */
const DARK_LUMINANCE = 70
/** 图标无法解析时按普通彩色图标处理，不反相。 */
export const DEFAULT_LOGO_FIT: LogoFit = { scale: 1.3, offsetX: 0, offsetY: 0, dark: false }

interface PngHeader {
  width: number
  height: number
  bitDepth: number
  colorType: number
  interlace: number
}

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

function readHeader(png: Buffer): PngHeader | null {
  if (png.length < 33 || !png.subarray(0, 8).equals(SIGNATURE)) return null
  if (png.readUInt32BE(8) !== 13 || png.toString('latin1', 12, 16) !== 'IHDR') return null
  return {
    width: png.readUInt32BE(16),
    height: png.readUInt32BE(20),
    bitDepth: png[24] as number,
    colorType: png[25] as number,
    interlace: png[28] as number
  }
}

/**
 * 取出 8 位 RGBA、不隔行的 PNG 的像素；其它格式返回 null。
 * 返回按行展开的 RGBA 字节，长度为 width × height × 4。
 */
function readPixels(png: Buffer, header: PngHeader): Uint8Array | null {
  // 只处理最常见的一种格式；其它格式（调色板、灰度、隔行）退回默认值
  if (header.bitDepth !== 8 || header.colorType !== 6 || header.interlace !== 0) return null
  if (header.width <= 0 || header.height <= 0 || header.width * header.height > 4_194_304) return null

  const idat: Buffer[] = []
  for (let offset = 8; offset + 12 <= png.length;) {
    const length = png.readUInt32BE(offset)
    const type = png.toString('latin1', offset + 4, offset + 8)
    const end = offset + 12 + length
    if (end > png.length) break
    if (type === 'IDAT') idat.push(png.subarray(offset + 8, offset + 8 + length))
    else if (type === 'IEND') break
    offset = end
  }
  if (idat.length === 0) return null

  let raw: Buffer
  try {
    raw = inflateSync(Buffer.concat(idat))
  } catch {
    return null
  }
  const stride = header.width * 4
  if (raw.length < (stride + 1) * header.height) return null

  const pixels = new Uint8Array(header.width * header.height * 4)
  // 每行开头一个字节是过滤方式；过滤把每行编码成相对上一行和左边像素的差值，所以逐行还原
  let previous = new Uint8Array(stride)
  for (let y = 0; y < header.height; y += 1) {
    const filter = raw[y * (stride + 1)] as number
    const line = Uint8Array.from(raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1)))
    if (filter !== 0) unfilter(line, previous, filter)
    pixels.set(line, y * stride)
    previous = line
  }
  return pixels
}

/** 还原 PNG 的行过滤（0 无、1 Sub、2 Up、3 Average、4 Paeth）。 */
function unfilter(line: Uint8Array, previous: Uint8Array, filter: number): void {
  const bpp = 4
  for (let i = 0; i < line.length; i += 1) {
    const a = i >= bpp ? (line[i - bpp] as number) : 0
    const b = previous[i] as number
    const c = i >= bpp ? (previous[i - bpp] as number) : 0
    let value = line[i] as number
    if (filter === 1) value += a
    else if (filter === 2) value += b
    else if (filter === 3) value += (a + b) >> 1
    else if (filter === 4) {
      const p = a + b - c
      const pa = Math.abs(p - a)
      const pb = Math.abs(p - b)
      const pc = Math.abs(p - c)
      value += pa <= pb && pa <= pc ? a : pb <= pc ? b : c
    }
    line[i] = value & 0xff
  }
}

/** 根据图形在素材里的范围算出大小、位置和深浅；无法解析时返回默认值。 */
export function fitLogo(png: Buffer): LogoFit {
  const header = readHeader(png)
  const pixels = header ? readPixels(png, header) : null
  if (!header || !pixels) return DEFAULT_LOGO_FIT

  const width = header.width
  const height = header.height
  const side = Math.max(width, height)
  // 素材不是正方形时，按 CSS 的 object-fit: cover 之后的坐标来算
  const originX = (side - width) / 2
  const originY = (side - height) / 2
  let minX = Infinity
  let maxX = -Infinity
  let minY = Infinity
  let maxY = -Infinity
  let opaque = 0
  let darkPixels = 0
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const offset = (y * width + x) * 4
      const alpha = pixels[offset + 3] as number
      if (alpha < ALPHA_THRESHOLD) continue
      // 包围盒按像素的外边缘算：每个像素占 1 个像素宽，所以右边缘和下边缘要加 1
      const left = originX + x
      const top = originY + y
      if (left < minX) minX = left
      if (left + 1 > maxX) maxX = left + 1
      if (top < minY) minY = top
      if (top + 1 > maxY) maxY = top + 1

      // 深浅只看不透明的像素：半透明的抗锯齿边缘的颜色不可靠
      if (alpha < 250) continue
      opaque += 1
      const r = pixels[offset] as number
      const g = pixels[offset + 1] as number
      const b = pixels[offset + 2] as number
      if (0.2126 * r + 0.7152 * g + 0.0722 * b < DARK_LUMINANCE) darkPixels += 1
    }
  }
  // 整张图都是透明的：没有图形可依
  if (minX >= maxX) return DEFAULT_LOGO_FIT

  // 图形摆到头像正中：以包围盒的中心作为图形中心
  const centerX = (minX + maxX) / 2
  const centerY = (minY + maxY) / 2
  // 图形的包围盒放大 scale 倍后要落在头像的范围里。
  // 包围盒不居中时，偏出去的那一侧离头像中心更远，要按更远的一侧算
  const reachX = Math.max(centerX - minX, maxX - centerX)
  const reachY = Math.max(centerY - minY, maxY - centerY)
  const reach = Math.max(reachX, reachY)

  const scale = (side / 2) / (reach * MARGIN)
  if (!Number.isFinite(scale) || scale <= 0) return DEFAULT_LOGO_FIT
  return {
    scale: Math.min(MAX_SCALE, Math.max(MIN_SCALE, Math.round(scale * 1000) / 1000)),
    offsetX: Math.round((centerX / side - 0.5) * 1000) / 1000,
    offsetY: Math.round((centerY / side - 0.5) * 1000) / 1000,
    dark: opaque > 0 && darkPixels / opaque >= DARK_SHARE
  }
}
