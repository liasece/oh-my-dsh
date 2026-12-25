/**
 * 会话日志（zstd 多帧 JSONL）的读头与改头。
 *
 * 日志是「一串独立压缩帧」的拼接：头部一行一帧，此后每批新事件追加一帧。
 * 因此改 cwd 不需要重压整个文件——只重写第一帧，后面的字节原样保留，这也让
 * 校验范围收敛到第一帧（未改动的字节不可能变）。
 *
 * 帧扫描是 DSH 持久化后端同款结构（校验 magic、帧头、块链），这里必须逐字节
 * 一致：误判边界会写出后端读不出来的文件，而那正是「会话看起来消失」的成因。
 */
import { constants, zstdCompressSync, zstdDecompressSync } from 'node:zlib'

/** zstd 帧起始 magic（小端读作 4247762216）。 */
const ZSTD_MAGIC = 0xfd2fb528

/**
 * zstd 能力自查。DSH 宿主跑 Node 24，正常都有；缺失时给出可读结论而不是
 * 一个 `undefined is not a function`。
 * @returns 是否可直接使用同步 zstd API。
 */
export function zstdAvailable() {
  return typeof zstdDecompressSync === 'function' && typeof zstdCompressSync === 'function'
}

/**
 * 扫描完整帧边界，不解析压缩块。
 * @param buffer - 日志文件的全部字节。
 * @returns 完整帧的 `[start, end)` 列表；末尾不完整帧用 `tornStart` 标出。
 */
export function scanFrames(buffer) {
  const frames = []
  let offset = 0
  while (offset < buffer.length) {
    const start = offset
    if (buffer.length - offset < 4) return { frames, tornStart: start }
    if (buffer.readUInt32LE(offset) !== ZSTD_MAGIC) {
      throw new Error(`会话日志在字节 ${offset} 处不是 zstd 帧`)
    }
    offset += 4
    if (offset === buffer.length) return { frames, tornStart: start }
    const descriptor = buffer.readUInt8(offset)
    offset += 1
    if ((descriptor & 24) !== 0) throw new Error(`会话日志在字节 ${offset - 1} 处用了保留位`)
    const contentSizeFlag = descriptor >>> 6
    const singleSegment = (descriptor & 32) !== 0
    const checksum = (descriptor & 4) !== 0
    const dictionaryFlag = descriptor & 3
    const dictionaryBytes = dictionaryFlag === 3 ? 4 : dictionaryFlag
    const contentSizeBytes = contentSizeFlag === 0 ? (singleSegment ? 1 : 0) : 1 << contentSizeFlag
    const remainingHeaderBytes = (singleSegment ? 0 : 1) + dictionaryBytes + contentSizeBytes
    if (buffer.length - offset < remainingHeaderBytes) return { frames, tornStart: start }
    offset += remainingHeaderBytes
    for (;;) {
      if (buffer.length - offset < 3) return { frames, tornStart: start }
      const blockHeader = buffer.readUIntLE(offset, 3)
      offset += 3
      const lastBlock = (blockHeader & 1) !== 0
      const blockType = (blockHeader >>> 1) & 3
      const blockSize = blockHeader >>> 3
      if (blockType === 3) throw new Error(`会话日志在字节 ${offset - 3} 处用了保留块类型`)
      const payloadBytes = blockType === 1 ? 1 : blockSize
      if (buffer.length - offset < payloadBytes) return { frames, tornStart: start }
      offset += payloadBytes
      if (lastBlock) break
    }
    if (checksum) {
      if (buffer.length - offset < 4) return { frames, tornStart: start }
      offset += 4
    }
    frames.push({ start, end: offset })
  }
  return { frames }
}

/**
 * 逐帧解压并拼接，得到日志的完整明文。
 * @param buffer - 日志字节。
 * @param frames - 已扫描出的完整帧。
 * @returns UTF-8 明文（全部事件行）。
 */
export function framesText(buffer, frames) {
  const parts = []
  for (const { start, end } of frames) parts.push(zstdDecompressSync(buffer.subarray(start, end)))
  return Buffer.concat(parts).toString('utf8')
}

/**
 * 读出头部行对象。
 * @param text - 日志明文；取第一行。
 * @returns 解析后的 header（`type: 'session'`）。
 */
export function parseHeaderLine(text) {
  const end = text.indexOf('\n')
  const line = end === -1 ? text : text.slice(0, end)
  let header
  try {
    header = JSON.parse(line)
  } catch (error) {
    throw new Error(`会话日志第一行不是 JSON：${error.message}`)
  }
  if (header === null || typeof header !== 'object' || header.type !== 'session' || typeof header.id !== 'string') {
    throw new Error('会话日志第一行不是会话头')
  }
  return header
}

/**
 * 把 header 的 cwd 换成新目录，保持字段顺序（cwd 原本没有时插在 createdAt 之后）。
 * @param header - 原头部对象。
 * @param cwd - 新项目目录。
 * @returns 新头部对象。
 */
export function withCwd(header, cwd) {
  if (Object.hasOwn(header, 'cwd')) return { ...header, cwd }
  const next = {}
  for (const key of Object.keys(header)) {
    next[key] = header[key]
    if (key === 'createdAt') next.cwd = cwd
  }
  if (!Object.hasOwn(next, 'cwd')) next.cwd = cwd
  return next
}

/**
 * 校验一条日志：帧结构完整、头部 id 与目录一致。
 * @param buffer - 日志字节。
 * @param expected - 期望的 id 与 cwd。
 * @param compression - 'zstd'（默认）或 'none'。
 * @returns 头部对象与完整帧数。
 */
export function inspectLog(buffer, expected, compression = 'zstd') {
  if (compression === 'none') {
    const header = parseHeaderLine(buffer.toString('utf8'))
    if (expected?.id !== undefined && header.id !== expected.id) {
      throw new Error(`会话日志属于 ${header.id}，与目录名 ${expected.id} 不一致`)
    }
    if (expected?.cwd !== undefined && header.cwd !== expected.cwd) {
      throw new Error(`会话头记录的 cwd 是 ${header.cwd}，期望 ${expected.cwd}`)
    }
    return { header, frames: 0 }
  }
  const { frames, tornStart } = scanFrames(buffer)
  if (tornStart !== undefined) throw new Error(`会话日志在字节 ${tornStart} 处以不完整帧结尾`)
  if (frames.length === 0) throw new Error('会话日志没有任何完整帧')
  const header = parseHeaderLine(framesText(buffer, frames.slice(0, 1)))
  if (expected?.id !== undefined && header.id !== expected.id) {
    throw new Error(`会话日志属于 ${header.id}，与目录名 ${expected.id} 不一致`)
  }
  if (expected?.cwd !== undefined && header.cwd !== expected.cwd) {
    throw new Error(`会话头记录的 cwd 是 ${header.cwd}，期望 ${expected.cwd}`)
  }
  return { header, frames: frames.length }
}

/**
 * 重写头部帧，把会话挂到新目录下。其余帧原样保留，因此解密/压缩代价只与头部有关。
 * @param buffer - 原日志字节。
 * @param cwd - 新项目目录。
 * @param options - `compression`：'zstd'（默认）或 'none'（明文 JSONL）。
 * @returns `{ buffer, header, changed }`：改好的字节、新头部、是否真的改了。
 */
export function rewriteLogCwd(buffer, cwd, options = {}) {
  const compression = options.compression ?? 'zstd'
  if (compression === 'none') {
    const text = buffer.toString('utf8')
    const header = parseHeaderLine(text)
    if (header.cwd === cwd) return { buffer, header, changed: false }
    const end = text.indexOf('\n')
    const next = withCwd(header, cwd)
    const line = JSON.stringify(next)
    const rest = end === -1 ? '' : text.slice(end)
    return { buffer: Buffer.from(line + rest, 'utf8'), header: next, changed: true }
  }
  if (!zstdAvailable()) throw new Error('当前 Node 运行时不带同步 zstd，无法改写会话日志')

  const { frames, tornStart } = scanFrames(buffer)
  if (tornStart !== undefined) throw new Error(`会话日志在字节 ${tornStart} 处以不完整帧结尾，先让宿主收尾再迁移`)
  if (frames.length === 0) throw new Error('会话日志没有任何完整帧')
  const first = frames[0]
  const plain = zstdDecompressSync(buffer.subarray(first.start, first.end)).toString('utf8')
  const header = parseHeaderLine(plain)
  if (header.cwd === cwd) return { buffer, header, changed: false }

  const newline = plain.indexOf('\n')
  const rest = newline === -1 ? '' : plain.slice(newline)
  const next = withCwd(header, cwd)
  const frame = zstdCompressSync(Buffer.from(JSON.stringify(next) + rest, 'utf8'), {
    params: { [constants.ZSTD_c_checksumFlag]: 1 },
  })
  return { buffer: Buffer.concat([frame, buffer.subarray(first.end)]), header: next, changed: true }
}
