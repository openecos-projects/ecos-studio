// @vitest-environment happy-dom

import { mount } from '@vue/test-utils'
import { nextTick } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const testState = vi.hoisted(() => ({
  route: { path: '/workspace/demo', query: {} },
  routerPush: vi.fn(),
  routerReplace: vi.fn(),
  themeStore: vi.fn(),
  toggleTheme: vi.fn(),
  desktopApi: {
    window: {
      isMaximized: vi.fn().mockResolvedValue(false),
      onMaximizedChanged: vi.fn(() => () => undefined),
    },
  },
}))

vi.mock('vue-router', () => ({
  useRoute: () => testState.route,
  useRouter: () => ({ push: testState.routerPush, replace: testState.routerReplace }),
}))
vi.mock('@/stores/themeStore', () => ({
  useThemeStore: testState.themeStore,
}))
vi.mock('@/stores/agentShellStore', async () => {
  const { ref } = await import('vue')
  const agentStore = {
    homeAgentOpen: ref(false),
    workspaceAgentOpen: ref(false),
    panelWidthPx: ref(400),
    closeHomeAgent: vi.fn(() => {
      agentStore.homeAgentOpen.value = false
    }),
    closeWorkspaceAgent: vi.fn(() => {
      agentStore.workspaceAgentOpen.value = false
    }),
    toggleHomeAgent: vi.fn(() => {
      agentStore.homeAgentOpen.value = !agentStore.homeAgentOpen.value
    }),
    toggleWorkspaceAgent: vi.fn(() => {
      agentStore.workspaceAgentOpen.value = !agentStore.workspaceAgentOpen.value
    }),
  }
  return { useAgentShellStore: () => agentStore }
})
vi.mock('@/stores/userGuideStore', async () => {
  const { ref } = await import('vue')
  return {
    useUserGuideStore: () => ({ open: ref(false), togglePanel: vi.fn() }),
  }
})
vi.mock('@/platform/desktop', () => ({
  getDesktopApi: () => testState.desktopApi,
}))
vi.mock('@/components/NotificationCenter.vue', () => ({
  default: { template: '<div />' },
}))
vi.mock('@/components/BackgroundTasksButton.vue', () => ({
  default: { template: '<div />' },
}))
vi.mock('@/components/ShutdownStatusButton.vue', () => ({
  default: { template: '<div />' },
}))
vi.mock('./AIChatPanel.vue', () => ({ default: { template: '<div />' } }))

import TopBar from './TopBar.vue'
import HomeAgentDrawer from './HomeAgentDrawer.vue'
import { useI18n } from '@/i18n'
import { registerAgentSlotAdapter } from '@/shell/agentSlotBridge'
import { createLegacyAgentAdapter } from '@/shell/legacyAgentAdapter'
import { appMenuActionIds } from '@ecos-studio/shared'

beforeEach(async () => {
  const { useAgentShellStore } = await import('@/stores/agentShellStore')
  const store = useAgentShellStore()
  store.closeHomeAgent()
  store.closeWorkspaceAgent()
  vi.clearAllMocks()
  testState.themeStore.mockReturnValue({
    themeName: 'light',
    toggleTheme: testState.toggleTheme,
  })
  testState.route.path = '/workspace/demo'
  testState.route.query = {}
})

afterEach(() => {
  registerAgentSlotAdapter(null)
})

describe('TopBar title', () => {
  it('emits the command palette action and hides the Agent without an adapter', async () => {
    const wrapper = mount(TopBar)
    expect(wrapper.find('[aria-label="ECOS Agent"]').exists()).toBe(false)
    expect(wrapper.find('.topbar-center button').exists()).toBe(false)
    await wrapper.get('.topbar-right .command-trigger-btn').trigger('click')
    expect(wrapper.emitted('open-command-palette')).toHaveLength(1)
    wrapper.unmount()
  })
  it('leaves the Dashboard title area empty', () => {
    testState.route.path = '/'
    const wrapper = mount(TopBar, { props: { hasWorkspace: false } })
    expect(wrapper.get('.topbar-center').text()).toBe('')
    expect(wrapper.find('.topbar-center button').exists()).toBe(false)
    expect(wrapper.text()).not.toContain('Design Dashboard')
    wrapper.unmount()
  })

  it('toggles the workspace Agent panel from the workspace route', async () => {
    testState.route.path = '/workspace/home'
    const agentStore = await import('@/stores/agentShellStore')
    const store = agentStore.useAgentShellStore()
    registerAgentSlotAdapter(createLegacyAgentAdapter(() => true))
    const wrapper = mount(TopBar, {
      props: { hasWorkspace: true },
    })

    const button = wrapper.get('button[aria-label="ECOS Agent"]')
    expect(button.attributes('aria-pressed')).toBe('false')
    await button.trigger('click')
    expect(store.toggleWorkspaceAgent).toHaveBeenCalledTimes(1)
    expect(store.toggleHomeAgent).not.toHaveBeenCalled()
    await nextTick()
    expect(button.attributes('aria-pressed')).toBe('true')

    await button.trigger('click')
    expect(store.toggleWorkspaceAgent).toHaveBeenCalledTimes(2)
    await nextTick()
    expect(button.attributes('aria-pressed')).toBe('false')

    wrapper.unmount()
  })

  it.each(['/workspace/projects', '/workspace/home'])(
    'opens the shared Agent drawer on %s without a workspace workbench',
    async (path) => {
      testState.route.path = path
      registerAgentSlotAdapter(createLegacyAgentAdapter(() => false))
      const wrapper = mount(TopBar, {
        props: { hasWorkspace: true },
      })
      const drawer = mount(HomeAgentDrawer, { global: { stubs: { Teleport: true } } })
      const button = wrapper.get('button[aria-label="ECOS Agent"]')
      expect(drawer.find('[role="dialog"]').exists()).toBe(false)
      await button.trigger('click')
      expect(button.attributes('aria-pressed')).toBe('true')
      expect(drawer.get('[role="dialog"]').attributes('aria-label')).toBe('ECOS Agent')
      await button.trigger('click')
      expect(button.attributes('aria-pressed')).toBe('false')
      expect(drawer.find('[role="dialog"]').exists()).toBe(false)
      drawer.unmount()
      wrapper.unmount()
    },
  )
  it('shows the Background Tasks identity label from the route query before project state loads', async () => {
    testState.route.path = '/workspace/home'
    testState.route.query = {
      projectRoot: '/work/gcd',
      projectName: 'gcd',
      workspaceId: 'ws_0036',
    }
    const wrapper = mount(TopBar, { props: { hasWorkspace: true } })

    expect(wrapper.get('.project-name').text()).toBe('gcd / ws_0036')

    wrapper.unmount()
    testState.route.path = '/workspace/demo'
    testState.route.query = {}
  })
})

describe('TopBar signoff export menu', () => {
  it('keeps workspace actions unavailable on Project Management with a retained workspace', async () => {
    testState.route.path = '/workspace/projects'
    const wrapper = mount(TopBar, { props: { hasWorkspace: true } })
    const menus = wrapper.findAll('.menu-btn')
    expect(menus.some((button) => button.text() === 'Edit')).toBe(false)
    expect(wrapper.find('[aria-label="Workspace shortcuts"]').exists()).toBe(false)
    await menus.find((button) => button.text() === 'File')!.trigger('click')
    expect(wrapper.text()).not.toContain('Export Signoff Package')
    expect(wrapper.text()).not.toContain('Export Design Summary')
    const update = wrapper
      .findAll('.dropdown-item')
      .find((button) => button.text() === 'Update Workspace')!
    expect(update.attributes('disabled')).toBeDefined()
    wrapper.unmount()
  })

  it.each([
    ['MacIntel', ['⇧⌘N', '⌘N', '⌘O'], ['⌘+', '⌘−', '⌘0']],
    [
      'Linux x86_64',
      ['Ctrl+Shift+N', 'Ctrl+N', 'Ctrl+O'],
      ['Ctrl++', 'Ctrl+−', 'Ctrl+0'],
    ],
    ['Win32', ['Ctrl+Shift+N', 'Ctrl+N', 'Ctrl+O'], ['Ctrl++', 'Ctrl+−', 'Ctrl+0']],
  ])(
    'uses platform shortcut labels on %s',
    async (platform, fileShortcuts, viewShortcuts) => {
      const platformGetter = vi
        .spyOn(navigator, 'platform', 'get')
        .mockReturnValue(platform)
      const wrapper = mount(TopBar)
      const menus = wrapper.findAll('.menu-btn')
      await menus.find((button) => button.text() === 'File')!.trigger('click')
      expect(wrapper.findAll('.item-shortcut').map((label) => label.text())).toEqual(
        fileShortcuts,
      )
      await menus.find((button) => button.text() === 'View')!.trigger('click')
      expect(wrapper.findAll('.item-shortcut').map((label) => label.text())).toEqual(
        viewShortcuts,
      )
      wrapper.unmount()
      platformGetter.mockRestore()
    },
  )

  it.each([false, true])(
    'gates DEF layout on backend workspace availability (%s)',
    async (backendWorkspace) => {
      testState.route.path = '/workspace/home'
      const wrapper = mount(TopBar, { props: { hasWorkspace: true, backendWorkspace } })

      const viewMenu = wrapper
        .findAll('button.menu-btn')
        .find((item) => item.text() === 'View')
      await viewMenu!.trigger('click')

      const defLayout = wrapper
        .findAll('button.dropdown-item')
        .find((item) => item.text().includes('DEF Layout'))
      expect(Boolean(defLayout)).toBe(backendWorkspace)
      if (defLayout) {
        await defLayout.trigger('click')
        expect(wrapper.emitted('menu-action')).toEqual([[appMenuActionIds.viewDef]])
      }

      wrapper.unmount()
    },
  )

  it('disables signoff export while a flow is running and explains why', async () => {
    const wrapper = mount(TopBar, {
      props: { hasWorkspace: true, backendWorkspace: true, signoffExportDisabled: true },
    })

    await wrapper.get('button.menu-btn').trigger('click')
    const exportItem = wrapper
      .findAll('button.dropdown-item')
      .find((item) => item.text().includes('Export Signoff Package'))

    expect((exportItem?.element as HTMLButtonElement | undefined)?.disabled).toBe(true)
    expect(exportItem?.attributes('title')).toContain('flow is running')

    await wrapper.setProps({ signoffExportDisabled: false })
    await nextTick()
    const enabledExportItem = wrapper
      .findAll('button.dropdown-item')
      .find((item) => item.text().includes('Export Signoff Package'))
    expect((enabledExportItem?.element as HTMLButtonElement | undefined)?.disabled).toBe(
      false,
    )
    expect(enabledExportItem?.attributes('title')).toBeUndefined()

    wrapper.unmount()
  })

  it('keeps the active workspace shell when opening Project Management', async () => {
    testState.route.path = '/workspace/floorplan'
    testState.route.query = { projectRoot: '/work/demo', workspaceId: 'ws_0001' }
    testState.routerPush.mockReset()

    const wrapper = mount(TopBar, {
      props: { hasWorkspace: true, projectName: 'demo' },
    })

    await wrapper.get('.workspace-quick-menu-btn').trigger('click')
    const projectManagementButton = document.body.querySelector(
      'button[title="Return to Project Management"]',
    )
    expect(projectManagementButton).not.toBeNull()
    projectManagementButton?.dispatchEvent(new MouseEvent('click', { bubbles: true }))

    expect(testState.routerPush).toHaveBeenCalledWith({
      path: '/workspace/projects',
      query: { projectRoot: '/work/demo', workspaceId: 'ws_0001' },
    })
    wrapper.unmount()
  })

  it('opens Step Configuration from the workspace Edit menu', async () => {
    const wrapper = mount(TopBar, {
      props: { hasWorkspace: true, backendWorkspace: true },
    })

    const editMenu = wrapper
      .findAll('button.menu-btn')
      .find((item) => item.text() === 'Edit')
    expect(editMenu).toBeDefined()
    await editMenu!.trigger('click')

    const configItem = wrapper
      .findAll('button.dropdown-item')
      .find((item) => item.text().includes('Config'))
    expect(configItem).toBeDefined()
    expect((configItem!.element as HTMLButtonElement).disabled).toBe(false)
    await configItem!.trigger('click')
    expect(wrapper.emitted('step-config')).toEqual([[]])

    wrapper.unmount()
  })

  it('coordinates workspace shortcuts with the other topbar popovers', async () => {
    const overlayOpened = vi.fn()
    document.addEventListener('ecos-topbar-overlay-open', overlayOpened)
    const wrapper = mount(TopBar, { props: { hasWorkspace: true } })
    const trigger = wrapper.get('.workspace-quick-menu-btn')

    for (const overlay of ['background-tasks', 'notifications', 'shutdown-status']) {
      await trigger.trigger('click')
      expect(trigger.attributes('aria-expanded')).toBe('true')
      expect(overlayOpened).toHaveBeenLastCalledWith(
        expect.objectContaining({ detail: 'workspace-shortcuts' }),
      )

      document.dispatchEvent(
        new CustomEvent('ecos-topbar-overlay-open', { detail: overlay }),
      )
      await nextTick()
      expect(trigger.attributes('aria-expanded')).toBe('false')
    }

    await trigger.trigger('click')
    overlayOpened.mockClear()
    await trigger.trigger('click')
    expect(trigger.attributes('aria-expanded')).toBe('false')
    expect(overlayOpened).not.toHaveBeenCalled()

    wrapper.unmount()
    document.removeEventListener('ecos-topbar-overlay-open', overlayOpened)
  })

  it('disables Workspace mutations while shutdown is draining', async () => {
    const wrapper = mount(TopBar, {
      props: { hasWorkspace: true, mutationsDisabled: true },
    })

    await wrapper.get('button.menu-btn').trigger('click')
    const items = wrapper.findAll('button.dropdown-item')
    const newWorkspace = items.find((item) => item.text().includes('New Workspace'))
    const updateWorkspace = items.find((item) => item.text().includes('Update Workspace'))

    expect(newWorkspace).toBeDefined()
    expect(updateWorkspace).toBeDefined()
    expect((newWorkspace!.element as HTMLButtonElement).disabled).toBe(true)
    expect((updateWorkspace!.element as HTMLButtonElement).disabled).toBe(true)
  })

  it('disables only Workspace update while the current flow is running', async () => {
    const wrapper = mount(TopBar, {
      props: { hasWorkspace: true, workspaceUpdateDisabled: true },
    })

    await wrapper.get('button.menu-btn').trigger('click')
    const items = wrapper.findAll('button.dropdown-item')
    const newWorkspace = items.find((item) => item.text().includes('New Workspace'))
    const updateWorkspace = items.find((item) => item.text().includes('Update Workspace'))

    expect((newWorkspace!.element as HTMLButtonElement).disabled).toBe(false)
    expect((updateWorkspace!.element as HTMLButtonElement).disabled).toBe(true)
    expect(updateWorkspace!.attributes('title')).toContain('flow is running')

    wrapper.unmount()
  })
})

describe('TopBar theme palette', () => {
  afterEach(() => {
    useI18n().setLocale('en')
  })

  it('keeps the mode toggle clickable and tolerates a partial theme store', async () => {
    const wrapper = mount(TopBar, { attachTo: document.body })
    try {
      await wrapper.get('.theme-btn').trigger('click')
      expect(testState.toggleTheme).toHaveBeenCalledOnce()

      await wrapper.get('.theme-palette-btn').trigger('click')
      const cards =
        document.body.querySelectorAll<HTMLButtonElement>('.theme-preset-card')
      expect(cards).toHaveLength(4)
      expect(cards[0]?.textContent).toContain('Studio Light')
      expect(cards[0]?.getAttribute('aria-pressed')).toBe('true')
      cards[3]?.click()
      expect(document.body.querySelector('.theme-palette-popover')).not.toBeNull()
    } finally {
      wrapper.unmount()
    }
  })

  it('selects presets and modes live in the current locale', async () => {
    const { reactive } = await import('vue')
    const theme = reactive({
      themeName: 'light',
      themePreset: 'silicon-obsidian',
      setThemePreset: vi.fn((id: string) => {
        theme.themePreset = id
      }),
      setTheme: vi.fn((mode: string) => {
        theme.themeName = mode
      }),
    })
    testState.themeStore.mockReturnValue(theme)
    useI18n().setLocale('zh-CN')
    const wrapper = mount(TopBar, { attachTo: document.body })
    try {
      await wrapper.get('.theme-palette-btn').trigger('click')
      const popover = document.body.querySelector('.theme-palette-popover')!
      expect(popover.getAttribute('aria-label')).toBe('外观')
      const card = popover.querySelector<HTMLButtonElement>(
        '[data-theme-option="amber-litho"]',
      )!
      expect(card.textContent).toContain('护眼米白')
      card.click()
      await nextTick()
      expect(theme.setThemePreset).toHaveBeenCalledExactlyOnceWith('amber-litho')
      expect(card.getAttribute('aria-pressed')).toBe('true')
      expect(card.querySelector('.preset-check')).not.toBeNull()

      popover.querySelector<HTMLButtonElement>('.theme-mode-picker button')!.click()
      await nextTick()
      expect(theme.setTheme).toHaveBeenCalledExactlyOnceWith('dark')
      expect(card.textContent).toContain('暖炭护眼')
      expect(card.getAttribute('aria-pressed')).toBe('true')
    } finally {
      wrapper.unmount()
    }
  })

  it('dismisses on Escape, outside click, and opening another topbar overlay', async () => {
    const wrapper = mount(TopBar, { attachTo: document.body })
    const trigger = wrapper.get('.theme-palette-btn')
    const popover = () => document.body.querySelector('.theme-palette-popover')
    try {
      await trigger.trigger('click')
      expect(trigger.attributes('aria-expanded')).toBe('true')
      expect(popover()?.contains(document.activeElement)).toBe(true)
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
      await nextTick()
      expect(popover()).toBeNull()
      expect(document.activeElement).toBe(trigger.element)

      await trigger.trigger('click')
      document.body.click()
      await nextTick()
      expect(popover()).toBeNull()

      await trigger.trigger('click')
      document.dispatchEvent(
        new CustomEvent('ecos-topbar-overlay-open', { detail: 'notifications' }),
      )
      await nextTick()
      expect(popover()).toBeNull()
    } finally {
      wrapper.unmount()
    }
  })
})
