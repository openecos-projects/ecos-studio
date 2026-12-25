// @vitest-environment happy-dom

import { createPinia, setActivePinia } from 'pinia'
import { mount } from '@vue/test-utils'
import { nextTick } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const testState = vi.hoisted(() => ({
  route: { path: '/workspace/demo', query: {} },
  themeStore: vi.fn(),
  toggleTheme: vi.fn(),
  desktopApi: {
    copilot: {},
    window: {
      isMaximized: vi.fn().mockResolvedValue(false),
      onMaximizedChanged: vi.fn(() => () => undefined),
    },
  },
}))

vi.mock('vue-router', () => ({
  useRoute: () => testState.route,
}))
vi.mock('@/stores/themeStore', () => ({
  useThemeStore: testState.themeStore,
}))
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

import TopBar from './TopBar.vue'
import { useI18n } from '@/i18n'
import { appMenuActionIds } from '@ecos-studio/shared'

beforeEach(() => {
  setActivePinia(createPinia())
  vi.clearAllMocks()
  testState.themeStore.mockReturnValue({
    themeName: 'light',
    toggleTheme: testState.toggleTheme,
  })
  testState.route.path = '/workspace/demo'
  testState.route.query = {}
})

afterEach(() => {})

describe('TopBar title', () => {
  it('emits the command palette action', async () => {
    const wrapper = mount(TopBar)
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

  it.each(['/', '/projects', '/workspace/projects', '/tools', '/ecc'])(
    'shows a clickable retained workspace pill on %s and emits open-workspace',
    async (routePath) => {
      testState.route.path = routePath
      testState.route.query = {
        projectRoot: '/work/unrelated',
        projectName: 'unrelated',
      }
      const wrapper = mount(TopBar, {
        props: {
          hasWorkspace: false,
          workspacePath: '/work/gcd/ws_0036',
          projectName: 'ws_0036',
        },
      })

      const returnButton = wrapper.get('.topbar-center button.project-name-return')
      expect(returnButton.text()).toBe('gcd / ws_0036')
      expect(returnButton.attributes('title')).toContain('gcd / ws_0036')
      await returnButton.trigger('click')
      expect(wrapper.emitted('open-workspace')).toHaveLength(1)

      wrapper.unmount()
    },
  )

  it('renders a static project-name span rather than a return button while on an active workspace route', () => {
    testState.route.path = '/workspace/home'
    const wrapper = mount(TopBar, {
      props: {
        hasWorkspace: true,
        workspacePath: '/work/gcd/ws_0036',
        projectName: 'ws_0036',
      },
    })

    expect(wrapper.get('.topbar-center .project-name').text()).toBe('gcd / ws_0036')
    expect(wrapper.find('.topbar-center button.project-name-return').exists()).toBe(false)

    wrapper.unmount()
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
      const gdsLayout = wrapper
        .findAll('button.dropdown-item')
        .find((item) => item.text().includes('GDS Layout'))
      expect(Boolean(defLayout)).toBe(backendWorkspace)
      expect(Boolean(gdsLayout)).toBe(backendWorkspace)
      if (defLayout && gdsLayout) {
        await defLayout.trigger('click')
        await viewMenu!.trigger('click')
        const gdsItem = wrapper
          .findAll('button.dropdown-item')
          .find((item) => item.text().includes('GDS Layout'))!
        await gdsItem.trigger('click')
        expect(wrapper.emitted('menu-action')).toEqual([
          [appMenuActionIds.viewDef],
          [appMenuActionIds.viewGds],
        ])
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

  it('omits the duplicate Edit menu in backend workspaces', () => {
    const wrapper = mount(TopBar, {
      props: { hasWorkspace: true, backendWorkspace: true },
    })

    const editMenu = wrapper
      .findAll('button.menu-btn')
      .find((item) => item.text() === 'Edit')
    expect(editMenu).toBeUndefined()

    wrapper.unmount()
  })

  it('closes the active menu when the theme palette opens', async () => {
    const wrapper = mount(TopBar, { props: { hasWorkspace: true } })
    expect(wrapper.find('.workspace-quick-menu-btn').exists()).toBe(false)
    await wrapper.get('.menu-btn').trigger('click')
    expect(wrapper.find('.dropdown-menu').exists()).toBe(true)
    await wrapper.get('.theme-palette-btn').trigger('click')
    expect(wrapper.find('.dropdown-menu').exists()).toBe(false)
    wrapper.unmount()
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

  it('omits standalone theme mode and user guide toolbar buttons while keeping the palette popover', async () => {
    const wrapper = mount(TopBar, { attachTo: document.body })
    try {
      expect(wrapper.find('.theme-btn').exists()).toBe(false)
      expect(wrapper.find('button[aria-label="User Guide"]').exists()).toBe(false)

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

  it('activates User Guide from the Help menu in English and Chinese', async () => {
    const wrapper = mount(TopBar)
    try {
      const helpMenu = wrapper
        .findAll('button.menu-btn')
        .find((item) => item.text() === 'Help')
      expect(helpMenu).toBeDefined()
      await helpMenu!.trigger('click')

      const items = wrapper.findAll('button.dropdown-item')
      expect(items.some((item) => item.text().includes('Documentation'))).toBe(false)
      const userGuideItem = items.find((item) => item.text().includes('User Guide'))
      expect(userGuideItem).toBeDefined()
      await userGuideItem!.trigger('click')
      expect(wrapper.emitted('menu-action')).toEqual([[appMenuActionIds.documentation]])

      useI18n().setLocale('zh-CN')
      await nextTick()
      const zhHelpMenu = wrapper
        .findAll('button.menu-btn')
        .find((item) => item.text() === '帮助')
      await zhHelpMenu!.trigger('click')
      const zhUserGuideItem = wrapper
        .findAll('button.dropdown-item')
        .find((item) => item.text().includes('用户指南'))
      expect(zhUserGuideItem).toBeDefined()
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

describe('TopBar Copilot toggle', () => {
  it('opens and closes the drawer with an accessible pressed state', async () => {
    const wrapper = mount(TopBar)
    const copilot = wrapper.get('button[aria-label="EDA Copilot"]')
    expect(copilot.attributes('aria-pressed')).toBe('false')
    expect(copilot.find('.ri-sparkling-2-line').exists()).toBe(true)
    await copilot.trigger('click')
    expect(copilot.attributes('aria-pressed')).toBe('true')
    await copilot.trigger('click')
    expect(copilot.attributes('aria-pressed')).toBe('false')
    wrapper.unmount()
  })
})

describe('TopBar locale toggle', () => {
  afterEach(() => {
    useI18n().setLocale('en')
  })

  it('renders a globe language toggle directly to the right of Appearance and switches locales', async () => {
    const wrapper = mount(TopBar)
    const palette = wrapper.get('.theme-palette-btn')
    const localeBtn = wrapper.get('.topbar-locale-btn')
    expect(palette.element.nextElementSibling).toBe(localeBtn.element)
    expect(localeBtn.find('.ri-global-line').exists()).toBe(true)
    expect(localeBtn.text()).toBe('ZH')
    expect(localeBtn.attributes('aria-label')).toBe('Switch language to Chinese')

    await localeBtn.trigger('click')
    expect(useI18n().locale.value).toBe('zh-CN')
    expect(localeBtn.text()).toBe('EN')
    expect(localeBtn.attributes('aria-label')).toBe('切换为英语')

    await localeBtn.trigger('click')
    expect(useI18n().locale.value).toBe('en')
    expect(localeBtn.text()).toBe('ZH')
    wrapper.unmount()
  })
})
