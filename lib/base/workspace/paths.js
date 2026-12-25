/**
 * 会话日志的目录约定。
 *
 * 一个会话落在 `<sessionsRoot>/<projectKey(cwd)>/<sessionId>/session.vN.jsonl[.zstd]`，
 * 目录名由 cwd 推导、内容里的 header 又各存一份 cwd。迁移工作区就是让这两处
 * 同时指向新目录：少了任何一处，宿主都会认为会话不属于这个工作区。
 *
 * `projectKey` / `encodeSegment` 与 `@deepseek-ai/dsh-session-persistence-jsonl`
 * 的实现逐字一致（MIT）。这不是可以各自演进的格式：名字算错一个字符，迁移后
 * 的日志就再也不会被扫描到。测试里拿真实目录名做对照，DSH 升级换算法时应当先红。
 */

/** 规范化的会话日志文件名：`session.jsonl`（v0）或 `session.vN.jsonl`，可带 zstd 后缀。 */
export const SESSION_LOG = /^session(?:\.v\d+)?\.jsonl(?:\.zstd)?$/

/** 会话自己目录下除日志外的附属文件（锁文件等），迁移时原样搬运。 */
export const SESSION_LOCK = /^session\.lock$/

/**
 * 把任意字符串编码成一个安全路径段：`?`、`..`、分隔符、NUL 都变成 `~XXXX`。
 * 与持久化后端同一套转义，保证同一 id 在两端落到同一个目录名。
 * @param raw - 非空原始串。
 * @returns 可安全用作目录名的字符串。
 */
export function encodeSegment(raw) {
  if (raw.length === 0) throw new Error('cannot encode an empty path segment')
  if (raw === '.') return '~002E'
  if (raw === '..') return '~002E~002E'
  let out = ''
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i)
    const ch = String.fromCharCode(code)
    if (ch !== '~' && /^[A-Za-z0-9._-]$/.test(ch)) out += ch
    else out += '~' + code.toString(16).toUpperCase().padStart(4, '0')
  }
  return out
}

/**
 * cwd → 项目目录名。分隔符与盘符冒号压成一个 `-`，其余不安全码位走同一套转义，
 * 最后截到 251 字节以适配多数文件系统的单段上限；截断与压缩都是有损的，这是
 * DSH 的人类可读约定，不是可逆编码。
 * @param cwd - 会话的项目目录（绝对路径）。
 * @returns 单段目录名，形如 `--Users-me-project--`。
 */
export function projectKey(cwd) {
  if (cwd.length === 0) throw new Error('cannot encode an empty project path')
  let readable = ''
  let separatorRun = false
  for (let i = 0; i < cwd.length; i++) {
    const code = cwd.charCodeAt(i)
    const ch = String.fromCharCode(code)
    if (ch === '/' || ch === '\\' || ch === ':') {
      if (!separatorRun) readable += '-'
      separatorRun = true
    } else if (ch !== '~' && /^[A-Za-z0-9._-]$/.test(ch)) {
      readable += ch
      separatorRun = false
    } else {
      readable += '~' + code.toString(16).toUpperCase().padStart(4, '0')
      separatorRun = false
    }
  }
  return `--${(readable.replace(/^-+/, '') || 'root').slice(0, 251)}--`
}

/**
 * cwd 对应的项目目录绝对路径。
 * @param root - 会话根目录（`~/.dsh/sessions`）。
 * @param cwd - 项目目录。
 * @returns `<root>/<projectKey(cwd)>`。
 */
export function projectDir(root, cwd) {
  return `${root}/${projectKey(cwd)}`
}

/**
 * 会话自己的目录名。id 走路径段转义，保证不会穿越到上一级。
 * @param id - 会话 id。
 * @returns 安全目录名。
 */
export function sessionDirName(id) {
  return encodeSegment(id)
}
