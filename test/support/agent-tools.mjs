/**
 * 宿主测试共用的替身：0.3.0 的按 Agent 工具注册表与事件总线。
 *
 * 真的 `AgentToolRegistry` 来自 `@deepseek-ai/dsh-tools/pipeline`，测试进程没有
 * 宿主安装目录，所以只用等价语义的替身：先 `register` 再 `set(agent, names)`，
 * 未注册的名字调用 `set` 会抛错。
 */

/** `AgentToolRegistry` 的最小替身。 */
export class FakeAgentToolRegistry {
  constructor() {
    this.tools = new Map()
    this.added = new WeakMap()
  }

  register(tool) {
    this.tools.set(tool.name, tool)
    return () => { this.tools.delete(tool.name) }
  }

  set(agent, names) {
    const unknown = names.filter(name => !this.tools.has(name))
    if (unknown.length > 0) {
      throw new Error(`cannot add unregistered tool${unknown.length > 1 ? 's' : ''} ${unknown.map(name => `"${name}"`).join(', ')} to an Agent`)
    }
    this.added.set(agent, new Set(names))
  }

  get(name, agent) {
    return this.added.get(agent)?.has(name) === true ? this.tools.get(name) : undefined
  }

  /** 工具是否仍在这个 Agent 的集合里；用来测生命周期清理。 */
  has(agent) {
    return (this.added.get(agent)?.size ?? 0) > 0
  }
}

/**
 * 只记录监听器的事件总线，形状与 `ctx.on` 一致。
 * @returns `on`、`emit` 与已登记的监听器表。
 */
export function createEventBus() {
  const listeners = new Map()
  return {
    listeners,
    on(name, listener) {
      let set = listeners.get(name)
      if (set === undefined) listeners.set(name, set = new Set())
      set.add(listener)
      return () => set.delete(listener)
    },
    emit(name, ...args) {
      for (const listener of [...(listeners.get(name) ?? [])]) listener(...args)
    },
  }
}
