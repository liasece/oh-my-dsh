import { oneLine } from '../../../base/text.js'
import { treeBaseName as baseName } from '../../../base/paths.js'

/** UTF-8 文本转 base64url（不带填充）。 */
function toBase64Url(text) {
  const bytes = new TextEncoder().encode(text)
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary).replace(/\+/gu, '-').replace(/\//gu, '_').replace(/=+$/u, '')
}

/** base64url 还原成 UTF-8 文本；解不开时返回 undefined。 */
function fromBase64Url(text) {
  try {
    const padded = text.replace(/-/gu, '+').replace(/_/gu, '/') + '='.repeat((4 - (text.length % 4)) % 4)
    const binary = atob(padded)
    const bytes = new Uint8Array(binary.length)
    for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index)
    return new TextDecoder().decode(bytes)
  } catch {
    return undefined
  }
}

/**
 * 会话引用的模型侧文本。
 *
 * 语法由 `dsh-session-reference` 定义：`@[标签](dsh-session:base64url(JSON.stringify(id)))`，
 * 标签里的 `\` 与 `]` 要转义。宿主解码后会重新编码并逐字节比对，所以这里不能
 * 自己发明变体；测试里钉了一组固定向量来守住这一点。
 * @param label 芯片上显示的标题，同时作为模型看到的链接文字。
 * @param sessionId 会话 id。
 */
export function sessionReferenceMention(label, sessionId) {
  const escaped = String(label).replace(/[\\\]]/gu, '\\$&')
  return `@[${escaped}](dsh-session:${toBase64Url(JSON.stringify(String(sessionId)))})`
}

/**
 * 从会话引用文本里取回会话 id。
 * @param ref 引用文本。
 * @returns 会话 id；不是会话引用时返回 undefined。
 */
export function sessionIdOfReference(ref) {
  const matched = /^@\[(?:\\.|[^\\\]])*\]\(dsh-session:([A-Za-z0-9_-]+)\)$/u.exec(String(ref))
  if (matched === null) return undefined
  const json = fromBase64Url(matched[1])
  if (json === undefined) return undefined
  try {
    const id = JSON.parse(json)
    return typeof id === 'string' ? id : undefined
  } catch {
    return undefined
  }
}

/**
 * 目录引用的模型侧文本。
 *
 * 规则与 `dsh-file-reference` 的 `formatFileMention` 一致：结尾的斜杠表示目录，
 * 路径里有空白就用引号包起来。唯一的区别是目录这里把引号闭上，因为宿主那条
 * 「还在输入」的未闭合引号不是一条能用的引用。路径里有控制字符或引号时无法
 * 表达，返回 undefined。
 * @param path 绝对路径。
 */
export function folderReferenceMention(path) {
  const normalized = String(path).endsWith('/') ? String(path) : `${path}/`
  if (/[\u0000-\u001f\u007f-\u009f"]/u.test(normalized)) return undefined
  return /\s/u.test(normalized) ? `@"${normalized}"` : `@${normalized}`
}

/**
 * 工作区引用的模型侧文本。
 *
 * 先给一条目录引用（模型按文件引用的规则去读这个目录），再补一句名字与 ID：
 * 名字可能与目录名不同，而插件的宿主工具都按工作区 ID 定位。
 * @param title 工作区名字。
 * @param path 工作区目录。
 * @param workspaceId 工作区 id。
 */
export function workspaceReferenceText(title, path, workspaceId) {
  const mention = folderReferenceMention(path)
  return `${mention ?? path} (workspace: ${title}, workspaceId: ${workspaceId})`
}

/**
 * 一条消息最多带几条会话引用。
 *
 * 取值与宿主 `maxReferences` 的默认值（同时也是上限）一致。超出的引用会让
 * `agent/pre-step` 在用户消息之后直接终止整个回合，所以在插入时就挡住。
 */
export const MAX_SESSION_REFERENCES = 3
/** 侧栏行的身份：`session:<id>` 或 `workspace:<id>`。 */
const ROW_KEY = /^(session|workspace):(.+)$/u
/** 宿主侧栏会话行自 0.3.0 起的专属拖动 MIME（不可排序的会话行只写它）。 */
const SESSION_DRAG_TYPE = 'application/x-dsh-session'

/**
 * 这次落点会成功吗。
 *
 * 失败原因直接写进提示条：用户不用先松手、再看出错才知道为什么插不进去。
 * `reason` 同时决定松手之后留在输入框里的那句话。
 */
export function verdict(payload, sessionId, live) {
  if (live.phase !== 'plain' && live.phase !== 'claimed') return { ok: false, reason: 'busy' }
  if (payload.kind !== 'session') return { ok: true }
  if (payload.id === sessionId) return { ok: false, reason: 'self' }
  const ids = live.referenced === '' ? [] : live.referenced.split('\n')
  if (!ids.includes(payload.id) && ids.length >= MAX_SESSION_REFERENCES) return { ok: false, reason: 'limit' }
  return { ok: true }
}

export function createDragResolver(sidebar, referenceReady) {
  /**
   * 一行会话的引用载荷。
   * @param sessionId 会话 id。
   * @returns 载荷；会话已经不在列表里（刚归档、刚删）时返回 undefined。
   */
  const sessionPayload = (sessionId) => {
    const summary = sidebar.session(sessionId)
    if (summary === undefined || summary.blank === true) return undefined
    const title = oneLine(summary.displayTitle) || oneLine(summary.title) || sessionId
    const mention = sessionReferenceMention(title, sessionId)
    return {
      kind: 'session',
      id: sessionId,
      title,
      label: title,
      appearance: 'session',
      ref: mention,
      clipboardText: mention,
    }
  }

  /**
   * 一行工作区的引用载荷。
   * @param workspaceId 工作区 id。
   * @returns 载荷；工作区快照里没有这一行时返回 undefined。
   */
  const workspacePayload = (workspaceId) => {
    const items = sidebar.items()
    const item = Array.isArray(items) ? items.find(entry => entry?.workspaceId === workspaceId) : undefined
    if (item === undefined || typeof item.path !== 'string' || item.path === '') return undefined
    const title = oneLine(item.title) || baseName(item.path) || workspaceId
    const mention = folderReferenceMention(item.path)
    const ref = workspaceReferenceText(title, item.path, workspaceId)
    return {
      kind: 'workspace',
      id: workspaceId,
      title,
      // 芯片按目录引用显示：名字加斜杠，跟 `@` 菜单里选目录的观感一致。
      label: `${title}/`,
      appearance: 'folder',
      ref,
      // 复制出去的是那条目录引用；名字与 ID 只进模型侧文本。
      clipboardText: mention ?? ref,
    }
  }

  /**
   * 从数据传输对象里读出宿主写的行标识。
   *
   * 0.3.0 的会话行同时写 `application/x-dsh-session`（专属 MIME，不可排序的
   * 会话行只有它）和 `text/plain`；工作区行仍旧只有 `text/plain` 的 id。
   * `dragover` 期间浏览器保护数据，只有 `drop` 读得到，所以这里只在落点核对
   * 这是哪一行，以及没赶上 dragstart 时补上这次拖动。
   */
  const rowKeyOfTransfer = (dataTransfer) => {
    if (dataTransfer === null || dataTransfer === undefined) return null
    const types = Array.from(dataTransfer.types ?? [])
    const mime = types.includes(SESSION_DRAG_TYPE) ? SESSION_DRAG_TYPE
      : types.includes('text/plain') ? 'text/plain' : undefined
    if (mime === undefined) return null
    let key = ''
    try {
      key = dataTransfer.getData(mime)
    } catch {
      return null
    }
    return typeof key === 'string' && key !== '' ? key : null
  }

  /**
   * 宿主给行的拖动意图：工作区行是 `move`，会话行在可排序时是 `copyMove`
   * （0.3.0 起），不可排序时是 `copy`。拖动选中的文字多半是 `copy` 或 `all`，
   * 这里不认 `copy`，以免把复制文字误当成行拖动。
   */
  const looksLikeRowDrag = (dataTransfer) => {
    if (dataTransfer === null || dataTransfer === undefined) return false
    const types = Array.from(dataTransfer.types ?? [])
    if (types.includes(SESSION_DRAG_TYPE)) return true
    if (!types.includes('text/plain')) return false
    return dataTransfer.effectAllowed === 'move' || dataTransfer.effectAllowed === 'copyMove'
  }

  /**
   * 按行标识算出这一次拖动该插入什么。
   *
   * 行节点上的 `data-row-key` 带前缀（`session:`、`workspace:`），而宿主写进
   * `text/plain` 的是不带前缀的裸 id，两种都要认。认不出来就返回 null：那是
   * 别的行（空状态、展开更多），不归这个功能管。
   */
  const dragOfKey = (key) => {
    if (typeof key !== 'string' || key === '') return null
    const matched = ROW_KEY.exec(key)
    const kind = matched === null ? 'session' : matched[1]
    if (!referenceReady()) return { kind, rowKey: key, payload: null, reason: 'capability' }
    if (matched !== null) {
      const payload = kind === 'session' ? sessionPayload(matched[2]) : workspacePayload(matched[2])
      return payload === undefined
        ? { kind, rowKey: key, payload: null, reason: 'unresolved' }
        : { kind, rowKey: key, payload }
    }
    const session = sessionPayload(key)
    if (session !== undefined) return { kind: 'session', rowKey: key, payload: session }
    const workspace = workspacePayload(key)
    if (workspace !== undefined) return { kind: 'workspace', rowKey: key, payload: workspace }
    return null
  }

  return { dragOfKey, rowKeyOfTransfer, looksLikeRowDrag }
}
