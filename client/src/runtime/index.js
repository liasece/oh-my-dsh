import { z } from '../base/platform/host.js'
import { createClientData, createSidebar, mountClient } from '../data/index.js'
import { PAGE_NS, OhMyDshSettings, OhMyDshIcon, pageZh, pageEn } from './settings.js'
import { registerPeakValley } from '../features/peak-valley/ui/index.js'
import { PeakValleySettings } from '../features/peak-valley/ui/settings.js'
import { registerCandidates } from '../features/candidates/ui/index.js'
import { registerWorkspace } from '../features/workspace-move/ui/index.js'
import { registerDragReference } from '../features/drag-reference/ui/index.js'
import { registerWorkspaceTreeMove } from '../features/workspace-tree-move/ui/index.js'
import { createDialog } from '../features/workspace-tree-move/ui/dialog.js'
import { registerWorkspaceStatus } from '../features/workspace-status/ui/index.js'
import './styles.js'

// 功能只收到槽位和语言等注册能力。可选菜单服务在独立子上下文激活。
function registrations(ctx) {
  return {
    effect: ctx.effect.bind(ctx), slots: ctx.slots, locale: ctx.locale, shortcuts: ctx.shortcuts,
    withMenus: callback => ctx.inject(['contextMenus'], child => callback({
      contextMenus: child.contextMenus, effect: child.effect.bind(child),
    })),
  }
}

function registerUi(ctx) {
  const data = createClientData(ctx)
  ctx.effect(() => {
    window.addEventListener?.('online', data.reconnect)
    return () => {
      window.removeEventListener?.('online', data.reconnect)
      data.dispose()
    }
  }, 'oh-my-dsh: client data lifetime')
  const ports = registrations(ctx)
  const peak = registerPeakValley(ports, data.settings, data.catalog, PeakValleySettings)
  const candidates = registerCandidates(ports, data.settings, data.candidates, data.sidebar.inputOf)
  const workspace = registerWorkspace(ports, data.settings, data.workspace)
  const dragReference = registerDragReference(ports, data.settings, data.sidebar, data.referenceReady)
  registerWorkspaceTreeMove(ports, data.settings, data.sidebar, data.workspace, createDialog)
  // 工作区状态点要等会话状态表与工作区服务就绪；精简 profile 缺服务时只是不显示，
  // 不把其它功能一起卡住。子上下文随本插件卸载一起释放。
  ctx.inject(
    ['locale', 'workspaces', 'sessions', 'uiSession', 'uiSession.sessionStatus', 'uiWorkspace'],
    child => registerWorkspaceStatus(registrations(child), data.settings, createSidebar(child)),
  )

  ctx.effect(
    () => ctx.locale.register(PAGE_NS, { zh: pageZh, en: pageEn }),
    'oh-my-dsh: page dictionaries',
  )
  const t = ctx.locale.bind(PAGE_NS)

  // 所有设置收在一页里，导航里只有一个「OhMyDSH」。
  ctx.slots.inject('settings.section', () => ctx.slots.register({
    name: 'settings.section',
    id: 'oh-my-dsh',
    order: 35,
    label: () => t('title'),
    locale: PAGE_NS,
    inject: () => ({ getForm: () => data.settings, peak, candidates, workspace, dragReference, t }),
  }, OhMyDshSettings))
  ctx.slots.inject('settings.section.icon', () => ctx.slots.register({
    name: 'settings.section.icon',
    id: 'oh-my-dsh',
    order: 35,
  }, OhMyDshIcon))
}

const SERVICES = ['slots', 'remote', 'shortcuts', 'sessions', 'locale', 'remote.models']

export default {
  inject: SERVICES,
  async apply(ctx) {
    // 候选与工作区的方法挂在同一个服务上：挂载一次，两边都可用。
    const unmountRemote = await mountClient(ctx, z)
    let ui
    let cleanup
    const dispose = () => cleanup ??= Promise.resolve().then(async () => {
      try {
        await ui?.dispose()
      } finally {
        await unmountRemote()
      }
    })
    try {
      ui = ctx.inject(
        ['remote.ohMyDsh', ...SERVICES.filter(name => name !== 'remote')],
        child => registerUi(child),
      )
      await ui
      return dispose
    } catch (error) {
      await dispose()
      throw error
    }
  },
}
