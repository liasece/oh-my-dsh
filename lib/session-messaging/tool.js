/**
 * 会话间的消息工具：把一个会话的话投进另一个独立会话，并允许对方回话。
 *
 * DSH 自带的 `send_message` 只认同一棵 subagent 树；侧栏里的普通会话各是一棵
 * 树，互相看不见。这里换成宿主给界面用的会话入口：`sessionController.resolveAgent`
 * 取到实时或冷恢复的 Agent，再以 `agent-message` 投一条普通用户消息，目标会话
 * 收到的就是一条带发送方身份的输入。
 *
 * 授权沿用 `create_session` 的口径：只有「本回合由用户本人发起」才能主动发给
 * 任意会话；若本回合是别的会话发消息触发的，就只能回给那个发送方。这样 A↔B
 * 可以对话，但两个会话不会自己串成一条没人发起的链。中继链还有跳数上限，到顶
 * 后要求人来接手，避免两个会话互相刷额度。
 */

import { Buffer } from 'node:buffer'
import { mountAgentTool, topLevelAgentGate } from '../agent-tools.js'

const TOOL = 'message_session'

/** 一条中继链最多几跳；到顶后必须由用户再发起一回合。 */
const MAX_RELAY_HOPS = 8

/** 单条消息的字节上限，避免把整个日志搬进另一个会话的上下文。 */
const MAX_MESSAGE_BYTES = 64 * 1024

/**
 * 一个回合最多投几条。
 *
 * 跳数上限只约束链的长度，不约束同一个回合里的扇出：一个会话若在一轮里给
 * 十个会话各发一条，收件方各自再回一条，链长没变，消息数却翻倍。这条上限
 * 把扇出按回合按住，仍然够「先发结论、再补一条细节」这种正常用法。
 */
const MAX_RELAYS_PER_TURN = 4

/** 按标题解析时最多读多少个最近会话的标题；更旧的会话只接受精确 ID。 */
const TITLE_SCAN_LIMIT = 40

/** 报错里最多列几个候选。 */
const CANDIDATE_LIMIT = 5

/** 看起来像会话 ID 的入参：不再按标题扫描，直接报找不到。 */
const SESSION_ID_SHAPE = /^session-[0-9a-z-]{8,}$/i

/**
 * 授权投影：记录本回合的触发来源。
 *
 * 与 `create_session` 用的是同一套判断：`turn/start` 先清零，触发回合的那条
 * `user/message` 再写入。用户本人发起的回合记 `owner`；访客记 `guest`；由别的
 * 会话以 `agent-message` 投来的消息触发时记下发送方，供回复通道使用。
 * @param state 上一状态。
 * @param event 会话事件。
 * @returns 新状态；不相关的事件原样返回。
 */
function accessInTurn(state, event) {
  if (event.type === 'turn/start' || event.type === 'turn/end') return { requester: 'none' }
  if (event.type !== 'user/message' || event.surfaceOp !== 'append') return state
  const source = event.data.source
  if (source?.kind === 'user') {
    const owner = source.principal === undefined || source.principal?.kind === 'owner'
    return { requester: owner ? 'owner' : 'guest' }
  }
  if (source?.kind === 'agent-message' && typeof source.senderSessionId === 'string' && source.senderSessionId !== '') {
    return { ...state, replyTo: source.senderSessionId }
  }
  return state
}

/** 「标题 (会话 ID)」形式的候选串，用于歧义与找不到时的报错。 */
function describe(entries) {
  return entries
    .slice(0, CANDIDATE_LIMIT)
    .map(entry => (entry.title === undefined ? entry.id : `"${entry.title}" (${entry.id})`))
    .join(', ')
}

/**
 * 等一个 Promise，但调用方取消时立即放弃等待。
 *
 * `resolveAgent` 恢复冷会话可能要很久；工具取消后不能再等它返回再投递。
 * 共享的恢复仍会在后台完成，调用方拿不回这次工具结果而已。
 */
function untilAborted(promise, signal) {
  if (signal === undefined) return promise
  signal.throwIfAborted()
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(signal.reason)
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort))
  })
}

/** 投递失败的几种常见原因，给模型能照着改的说明。 */
function archivedMessage(target) {
  return `The conversation "${target.title ?? target.id}" (${target.id}) is archived. Unarchive it in the sidebar first.`
}

/**
 * 注册 `message_session`：解析目标会话、检查本轮授权、投递并回执收件箱接受的消息 id。
 * @param ctx 宿主上下文（需要 tools、agents、sessionController、sessionQuery、sessionProjections、workspaceRegistry）。
 * @param section 本功能的配置段。
 * @param api 随包发布的运行时依赖。
 */
export async function registerMessageSession(ctx, section, api) {
  const access = await ctx.sessionProjections.register({
    key: 'ohMyDshSessionMessaging',
    stateVersion: 1,
    stateSchema: api.z.object({
      requester: api.z.enum(['none', 'owner', 'guest']),
      replyTo: api.z.string().optional(),
    }),
    init: () => ({ requester: 'none' }),
    apply: accessInTurn,
  })
  // 中继深度按会话记在内存里：链只活在当前进程，重启后从 1 重新数。
  // 只在回复最近的中继时读取。用户再次发言会清除回复限制，重新从第一跳开始。
  const depths = new Map()
  // 本回合已经投了几条，防止一轮里向很多会话扇出。
  const relays = new Map()
  // callId 只在本步比较：模型一步里重放同一个调用不会投两遍，下一模型步可以复用名字。
  const calls = new WeakMap()

  const enabled = () => (typeof section?.enabled?.get === 'function' ? section.enabled.get() : section?.enabled) !== false
  const topLevel = topLevelAgentGate(ctx)
  const available = agent => enabled() && topLevel(agent)

  /**
   * 读一个会话的最新标题。
   * @param sessionId 会话 ID。
   * @param signal 取消信号。
   * @returns 标题；没有标题或读取失败时为 undefined。
   */
  async function titleOf(sessionId, signal) {
    try {
      const [result] = await ctx.sessionQuery.readTitleSnapshots([sessionId], signal)
      return result?.status === 'fulfilled' ? result.value.title?.title : undefined
    } catch (error) {
      if (signal?.aborted) throw error
      return undefined
    }
  }

  /**
   * 把工具入参解析成一个可投递的会话。
   *
   * 先按精确 ID 匹配；不是 ID 时读最近若干个会话的标题，要求标题唯一。歧义、
   * 找不到、归档、子代理会话各自给一条能照着改的报错。
   * @param argument 会话 ID 或标题。
   * @param selfId 调用方自己的会话 ID。
   * @param signal 取消信号。
   * @returns 目标会话的 ID 与标题。
   */
  async function resolveTarget(argument, selfId, signal) {
    const wanted = String(argument ?? '').trim()
    if (wanted === '') throw new Error('Tell me which conversation to message: its session ID or its exact title.')
    if (wanted === selfId) throw new Error('A conversation cannot message itself.')

    const records = await ctx.sessionQuery.listSessions(signal)
    const archived = new Set(ctx.workspaceRegistry?.archivedSessionIds ?? [])
    const direct = records.find(record => record.header.id === wanted)
    if (direct !== undefined) {
      if (direct.header.origin === 'subagent') {
        throw new Error(`"${wanted}" is a subagent session. Use send_message to talk to it.`)
      }
      if (archived.has(direct.header.id)) {
        throw new Error(`The conversation "${wanted}" is archived. Unarchive it in the sidebar first.`)
      }
      return { id: direct.header.id, title: (await titleOf(direct.header.id, signal)) ?? direct.header.id }
    }
    if (SESSION_ID_SHAPE.test(wanted)) throw new Error(`No conversation has the session ID "${wanted}".`)

    const ordinary = records.filter(record => record.header.origin !== 'subagent' && !archived.has(record.header.id))
    const candidates = ordinary.slice(0, TITLE_SCAN_LIMIT)
    let titles = []
    if (candidates.length > 0) {
      const observed = await ctx.sessionQuery.readTitleSnapshots(candidates.map(record => record.header.id), signal)
      titles = observed.map((result, index) => ({
        id: candidates[index].header.id,
        title: result?.status === 'fulfilled' ? result.value.title?.title : undefined,
      }))
    }
    const matches = titles.filter(entry => entry.title === wanted)
    const loose = matches.length > 0
      ? matches
      : titles.filter(entry => entry.title !== undefined && entry.title.toLowerCase() === wanted.toLowerCase())
    if (loose.length === 1) {
      if (loose[0].id === selfId) throw new Error('A conversation cannot message itself.')
      return { id: loose[0].id, title: loose[0].title }
    }
    if (loose.length > 1) {
      throw new Error(`Several conversations are titled "${wanted}": ${describe(loose)}. Pass one of their session IDs.`)
    }
    const hint = titles.filter(entry => entry.title !== undefined)
    const scope = candidates.length < ordinary.length
      ? ` (searched the ${candidates.length} most recent conversations; pass the session ID for an older one)`
      : ''
    throw new Error(
      `No conversation matches "${wanted}" by session ID or title${scope}.`
      + (hint.length === 0 ? '' : ` Recent conversations: ${describe(hint)}.`),
    )
  }

  /**
   * 把一个会话的 Agent 打开（冷会话会被恢复），投一条 `agent-message`。
   *
   * 用 `steer` 而不是 `followup`：两者都进收件箱，但 `followup` 落在 `next-turn`
   * 队列，只有等对方当前这一轮彻底结束才会被读走；`steer` 落在 `next-step`
   * 队列，对方在下一个 step 边界就能拿到（正卡在 `wait_agent` 时会立刻被唤醒）。
   * 协作会话常常一轮里跑几十分钟，等回合边界的延迟远超消息本身的价值——实测
   * 有一条消息在 `next-turn` 里躺了 13 分钟才被投递。宿主的 `session_send_message`
   * 用的也是 `steer`，这里与它对齐。
   *
   * 代价是不再承诺「忙时排队不打断」：对方会在下一次能接收输入时看到这条消息，
   * 而不是等手上这一轮跑完。与 DSH 的 `session_send_message` 一样，结果只确认
   * 收件箱接受了这条消息（返回消息 id），不承诺它已经处理或落盘。
   *
   * 正文采用官方工具的两段 block 格式：`Session <id> sent a message: ` 加原文。
   * `source` 保留 agent-message / relay / senderSessionId，宿主界面据此标明发送方；
   * 不要自己另拼「不是用户本人发的」等说明，避免与宿主归属提示重复。
   * @param sender 发送方的 Agent。
   * @param mode 发起调用时的回合与授权。
   * @param target 目标会话的 ID 与标题。
   * @param text 用户要转达的正文。
   * @param signal 取消信号。
   * @returns 新消息的稳定 id，供调用方引用与后续去重。
   */
  async function deliver(sender, mode, target, text, signal) {
    const resolved = await untilAborted(ctx.sessionController.resolveAgent(target.id), signal)
    // 等待恢复期间，发起者可能失去授权，目标也可能已归档或换成子代理。
    checkAccess(sender, signal, mode)
    if ('error' in resolved) {
      const error = resolved.error
      if (error?.code === 'session/agent-busy') {
        throw new Error(`"${target.title}" is a subagent session. Use send_message to talk to it.`)
      }
      throw new Error(`Could not open conversation "${target.title}" (${target.id}): ${error?.message ?? String(error)}`)
    }
    const agent = resolved.agent
    if (agent.session.header.origin === 'subagent') {
      throw new Error(`"${target.title}" is a subagent session. Use send_message to talk to it.`)
    }
    const archived = new Set(ctx.workspaceRegistry?.archivedSessionIds ?? [])
    if (archived.has(target.id) || archived.has(agent.session.id)) throw new Error(archivedMessage(target))
    const message = api.createUserMessage({
      content: [
        { type: 'text', text: `Session ${sender.id} sent a message: ` },
        { type: 'text', text },
      ],
      source: { kind: 'agent-message', form: 'relay', senderSessionId: sender.id },
    })
    if (typeof message?.id !== 'string' || message.id === '') {
      throw new Error('createUserMessage did not return a message id; the message was not delivered.')
    }
    // `steer` 落 `next-step`：对方空闲则开一轮，运行中则下一个 step 边界读取。
    agent.steer(message)
    depths.set(target.id, mode.depth)
    return message.id
  }

  /**
   * 并发调用先预留名额，只有收件箱接受才计入已发送条数。
   * @param agent 发送方 Agent。
   */
  function reserveTurn(agent, turn) {
    let state = relays.get(agent.id)
    if (state === undefined || state.turn !== turn) {
      state = { turn, count: 0 }
      relays.set(agent.id, state)
    }
    if (state.count >= MAX_RELAYS_PER_TURN) {
      throw new Error(`This turn already sent ${MAX_RELAYS_PER_TURN} messages to other conversations. Send more in a later turn.`)
    }
    state.count++
    return () => { state.count-- }
  }

  /**
   * 本轮允许怎么发：用户回合可主动发，relay 回合只能回给发送方。
   * @param agent 调用方 Agent。
   * @returns 授权信息；本轮没有任何授权时为 undefined。
   */
  function accessFor(agent) {
    const state = access.stateOf(agent.session)
    if (state?.requester === 'guest') return undefined
    // steer 会把中继追加到正在进行的用户回合。直到用户再次发言，只能回给最后一个发送方。
    if (typeof state?.replyTo === 'string' && state.replyTo !== '') {
      // 收件深度未知时按「第一跳」保守估计，避免重启后绕过上限。
      return { replyTo: state.replyTo, depth: (depths.get(agent.id) ?? 1) + 1 }
    }
    return state?.requester === 'owner' ? { replyTo: undefined, depth: 1 } : undefined
  }

  function checkAccess(agent, signal, previous) {
    signal.throwIfAborted()
    if (!available(agent) || ctx.agents.get(agent.id) !== agent) {
      throw new Error('Session messaging is unavailable for this agent.')
    }
    const mode = accessFor(agent)
    if (mode === undefined) {
      throw new Error(
        'Messaging another conversation requires a request from this conversation\'s user, '
        + 'or a reply to a message another conversation sent in this turn.',
      )
    }
    const { lastTurn: turn, lastStepStartSeq: step } = ctx.agents.turnBoundaryOf(agent.session)
    if (previous && (previous.turn !== turn || previous.replyTo !== mode.replyTo || previous.depth !== mode.depth)) {
      throw new Error('The requesting turn or reply authorization changed before delivery. Try again.')
    }
    if (mode.depth > MAX_RELAY_HOPS) {
      throw new Error(`This relay chain already ran ${MAX_RELAY_HOPS} hops. Ask the user to continue it in the target conversation.`)
    }
    return { ...mode, turn, step }
  }

  const tool = api.defineTool({
    name: TOOL,
    description:
      'Send a message to another DSH conversation (a sidebar session, not a subagent). '
      + 'Use it when the user asks you to pass something to another conversation, or to reply to a conversation that messaged you. '
      + 'The target receives it as an ordinary user message attributed to this conversation, and can answer with the same tool. '
      + 'Use send_message instead for subagents you started.',
    parameters: {
      session: {
        type: 'string',
        required: true,
        description: 'Session ID or exact title of the conversation to message.',
      },
      message: {
        type: 'string',
        required: true,
        description: 'The message to deliver to that conversation.',
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          sessionId: { type: 'string', required: true },
          title: { type: 'string', required: true },
          messageId: { type: 'string', required: true },
        },
      },
      render: (_args, value) => [{
        type: 'text',
        text: `message ${value.messageId} was accepted into the inbox of conversation "${value.title}" (${value.sessionId})`,
      }],
    },
    async execute(args, exec) {
      const { agent, signal } = exec
      if (agent === undefined || agent === null) throw new Error('message_session requires a calling agent (exec.agent was undefined)')
      const mode = checkAccess(agent, signal)
      const text = String(args.message ?? '')
      if (!text.trim()) throw new Error('The message must contain text.')
      const bytes = Buffer.byteLength(text, 'utf8')
      if (bytes > MAX_MESSAGE_BYTES) {
        throw new Error(`The message is too long (${bytes} bytes; the limit is ${MAX_MESSAGE_BYTES}).`)
      }
      const { step } = mode
      let batch = calls.get(agent)
      if (batch === undefined || batch.step !== step) {
        batch = { step, results: new Map() }
        calls.set(agent, batch)
      }
      if (!batch.results.has(exec.callId)) {
        batch.results.set(exec.callId, send(agent, mode, args.session, text, signal))
      }
      return await batch.results.get(exec.callId)
    },
  })

  /**
   * 解析、校验并投递一次；同一步的同一 callId 只会走到这里一次。
   * @param agent 发送方 Agent。
   * @param mode 本轮授权信息。
   * @param session 目标会话 ID 或标题。
   * @param text 正文。
   * @param signal 取消信号。
   * @returns 工具结果。
   */
  async function send(agent, mode, session, text, signal) {
    const target = await resolveTarget(session, agent.id, signal)
    if (mode.replyTo !== undefined && target.id !== mode.replyTo) {
      throw new Error(`In this turn you can only reply to the conversation that messaged you ("${mode.replyTo}").`)
    }
    checkAccess(agent, signal, mode)
    const release = reserveTurn(agent, mode.turn)
    try {
      const messageId = await deliver(agent, mode, target, text, signal)
      return { sessionId: target.id, title: target.title, messageId }
    } catch (error) {
      release()
      throw error
    }
  }

  mountAgentTool(ctx, api.AgentToolRegistry, tool, available)
}
