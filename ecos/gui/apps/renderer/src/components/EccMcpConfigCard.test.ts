// @vitest-environment happy-dom
import { flushPromises, mount } from '@vue/test-utils'
import { useEcosupStore } from '@/stores/ecosupStore'
import { createPinia } from 'pinia'
import PrimeVue from 'primevue/config'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { DesktopApi, DesktopEccMcpStatus } from '@ecos-studio/shared'
import EccMcpConfigCard from './EccMcpConfigCard.vue'

const { fetchTools } = vi.hoisted(() => ({ fetchTools: vi.fn() }))
vi.mock('@/stores/pluginStore', () => ({ usePluginStore: () => ({ fetchTools }) }))

const ready: DesktopEccMcpStatus = {
  availability: 'ready',
  launch: {
    command: '/bin/python3',
    prefixArgs: ['-I', '/data/agent.pyz', 'mcp'],
    source: 'zipapp',
    version: '0.1.0',
    contractMajor: 1,
    contractDigest: 'a'.repeat(64),
  },
  command: '/bin/python3',
  agentVersion: '0.1.0',
  contractMajor: 1,
  backendAvailable: true,
  prerequisitesReady: true,
  missingPrerequisites: [],
  cloudProxyAvailable: true,
  commandSource: 'shim',
  eccVersion: '1.2.3',
  mcpSupported: true,
  detail: null,
  defaultCloudUrl: 'https://factory.openecos.com/eda',
  defaultTokenEnv: 'ECC_API_TOKEN',
}

function mountCard(eccMcp?: DesktopApi['eccMcp']) {
  window.ecosDesktop = { eccMcp } as DesktopApi
  return mount(EccMcpConfigCard, {
    global: {
      plugins: [PrimeVue, createPinia()],
      stubs: {
        Dialog: {
          props: ['visible'],
          template: '<div v-if="visible" role="dialog"><slot /></div>',
        },
      },
    },
  })
}

describe('ECC MCP config card', () => {
  afterEach(() => {
    delete window.ecosDesktop
    vi.restoreAllMocks()
  })

  it('hides itself when the desktop bridge has no MCP support', async () => {
    const wrapper = mountCard()
    await flushPromises()
    expect(wrapper.find('section').exists()).toBe(false)
    wrapper.unmount()
  })

  it('rechecks unavailable status and enables config export when the CLI is ready', async () => {
    const getStatus = vi
      .fn<NonNullable<DesktopApi['eccMcp']>['getStatus']>()
      .mockResolvedValueOnce({
        ...ready,
        availability: 'unsupported_cli',
        mcpSupported: false,
        detail: 'Unsupported contract major 2.',
      })
      .mockResolvedValue(ready)
    const wrapper = mountCard({ getStatus })
    await flushPromises()
    expect(wrapper.text()).toContain('Unsupported contract')
    expect(
      wrapper.get<HTMLButtonElement>('.ecc-mcp-card__primary').element.disabled,
    ).toBe(true)
    await wrapper.get('.ecc-mcp-card__actions button').trigger('click')
    await flushPromises()
    expect(getStatus).toHaveBeenCalledTimes(2)
    expect(wrapper.text()).toContain(ready.command)
    expect(wrapper.text()).toContain('ecos-agent 0.1.0 (zipapp)')
    expect(wrapper.text()).toContain('ECC backend 1.2.3')
    expect(wrapper.text()).not.toContain('Cloud')
    expect(
      wrapper.get<HTMLButtonElement>('.ecc-mcp-card__primary').element.disabled,
    ).toBe(false)
    expect(wrapper.find('[role="dialog"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('uses only local mode, switches policies, and clients, and copies the active config', async () => {
    const writeText = vi
      .spyOn(navigator.clipboard, 'writeText')
      .mockResolvedValue(undefined)
    const wrapper = mountCard({ getStatus: async () => ready })
    await flushPromises()
    await wrapper.get('.ecc-mcp-card__primary').trigger('click')
    expect(JSON.parse(wrapper.get('pre').text()).mcpServers['ecos-ecc'].args).toEqual([
      '-I',
      '/data/agent.pyz',
      'mcp',
      '--mode',
      'local',
      '--policy',
      'read-only',
    ])

    expect(wrapper.find('input[type="radio"], input[type="url"]').exists()).toBe(false)
    expect(wrapper.text()).not.toContain('ECC_API_TOKEN')
    await wrapper.get('select').setValue('workspace-write')
    const tabs = wrapper.findAll('[role="tab"]')
    expect(tabs.map((tab) => tab.text())).toEqual(['Claude Code', 'Codex', 'Cursor'])
    await tabs[1]!.trigger('click')
    const toml = wrapper.get('pre').element.textContent
    expect(toml).toContain('[mcp_servers.ecos_ecc]')
    expect(toml).toContain('"/data/agent.pyz", "mcp", "--mode"')
    expect(toml).toContain('local')
    expect(toml).toContain('workspace-write')
    expect(toml).not.toContain('env_vars')
    await wrapper.get('.ecc-mcp-config__preview button').trigger('click')
    expect(writeText).toHaveBeenCalledExactlyOnceWith(toml)
    expect(wrapper.text()).toContain('Configuration copied.')

    await tabs[2]!.trigger('click')
    expect(wrapper.text()).toContain('.cursor/mcp.json')
    expect(wrapper.get('pre').text()).not.toContain('ECC_API_TOKEN')
    wrapper.unmount()
  })

  it('offers Setup Suites when ecosup is unavailable and keeps the gate closed after failure', async () => {
    const wrapper = mountCard({
      getStatus: async () => ({
        ...ready,
        availability: 'missing_cli',
        prerequisitesReady: false,
        mcpSupported: false,
        missingPrerequisites: ['ecos-agent'],
      }),
    })
    await flushPromises()
    await wrapper.get('.install').trigger('click')
    expect(wrapper.emitted('resources')).toHaveLength(1)
    const run = vi
      .fn()
      .mockRejectedValueOnce(Error('ecosup is unavailable'))
      .mockRejectedValueOnce(Error('Insufficient disk space'))
    window.ecosDesktop!.ecosup = { run, onProgress: () => vi.fn() }
    await wrapper.get('.install').trigger('click')
    await flushPromises()
    expect(wrapper.emitted('resources')).toHaveLength(2)
    await wrapper.get('.install').trigger('click')
    await flushPromises()
    expect(wrapper.get('[role="alert"]').text()).toContain('Insufficient disk space')
    expect(wrapper.get<HTMLButtonElement>('.install').element.disabled).toBe(false)
    expect(
      wrapper.get<HTMLButtonElement>('.ecc-mcp-card__primary').element.disabled,
    ).toBe(true)
    wrapper.unmount()
  })

  it('guides a missing installation, shows progress and rechecks the gate', async () => {
    const getStatus = vi
      .fn()
      .mockResolvedValueOnce({
        ...ready,
        availability: 'prerequisites_missing',
        prerequisitesReady: false,
        mcpSupported: false,
        missingPrerequisites: ['pdk:ics55', 'slang'],
      })
      .mockResolvedValue(ready)
    const wrapper = mountCard({ getStatus })
    await flushPromises()
    const pending = Promise.withResolvers<{ available: boolean; dataRoot: string }>()
    const run = vi.fn(() => pending.promise)
    const stop = vi.fn()
    window.ecosDesktop!.ecosup = {
      run,
      onProgress: (report) => {
        report({
          protocol_version: 1,
          event: 'stage',
          component_id: 'slang',
          phase: 'verify',
        })
        return stop
      },
    }
    expect(wrapper.text()).toContain('ICS55 9T PDK')
    expect(
      wrapper.get<HTMLButtonElement>('.ecc-mcp-card__primary').element.disabled,
    ).toBe(true)
    await wrapper.get('.install').trigger('click')
    expect(run).toHaveBeenCalledExactlyOnceWith({ action: 'install', withAgent: true })
    expect(wrapper.get<HTMLButtonElement>('.install').element.disabled).toBe(true)
    expect(wrapper.text()).toContain('Verifying slang')
    pending.resolve({ available: true, dataRoot: '/tools' })
    await flushPromises()
    expect(fetchTools).toHaveBeenCalledOnce()
    expect(stop).not.toHaveBeenCalled()
    useEcosupStore().$dispose()
    expect(stop).toHaveBeenCalledOnce()
    expect(wrapper.find('.install').exists()).toBe(false)
    expect(
      wrapper.get<HTMLButtonElement>('.ecc-mcp-card__primary').element.disabled,
    ).toBe(false)
    wrapper.unmount()
  })

  it('auto-refreshes when ecosup completes or resources change and unsubscribes on unmount', async () => {
    const getStatus = vi
      .fn<NonNullable<DesktopApi['eccMcp']>['getStatus']>()
      .mockResolvedValueOnce({
        ...ready,
        availability: 'prerequisites_missing',
        prerequisitesReady: false,
        mcpSupported: false,
        missingPrerequisites: ['pdk:ics55'],
      })
      .mockResolvedValue(ready)
    let onEcosupProgress:
      | ((event: import('@ecos-studio/shared').EcosupEvent) => void)
      | undefined
    let onResourcesChanged: (() => void) | undefined
    const stopEcosup = vi.fn()
    const stopResources = vi.fn()
    window.ecosDesktop = {
      eccMcp: { getStatus },
      ecosup: {
        run: vi.fn(),
        onProgress: (cb: (event: import('@ecos-studio/shared').EcosupEvent) => void) => {
          onEcosupProgress = cb
          return stopEcosup
        },
      },
      resources: {
        onChanged: (cb: () => void) => {
          onResourcesChanged = cb
          return stopResources
        },
      },
    } as unknown as DesktopApi
    const wrapper = mount(EccMcpConfigCard, {
      global: {
        plugins: [PrimeVue, createPinia()],
        stubs: {
          Dialog: {
            props: ['visible'],
            template: '<div v-if="visible" role="dialog"><slot /></div>',
          },
        },
      },
    })
    await flushPromises()
    expect(getStatus).toHaveBeenCalledTimes(1)
    expect(
      wrapper.get<HTMLButtonElement>('.ecc-mcp-card__primary').element.disabled,
    ).toBe(true)

    onEcosupProgress?.({
      protocol_version: 1,
      event: 'complete',
      ok: true,
      profile: 'studio-0.1.0-alpha.12',
    })
    await flushPromises()
    expect(getStatus).toHaveBeenCalledTimes(2)
    expect(
      wrapper.get<HTMLButtonElement>('.ecc-mcp-card__primary').element.disabled,
    ).toBe(false)

    onResourcesChanged?.()
    await flushPromises()
    expect(getStatus).toHaveBeenCalledTimes(3)

    wrapper.unmount()
    expect(stopEcosup).not.toHaveBeenCalled()
    useEcosupStore().$dispose()
    expect(stopEcosup).toHaveBeenCalledOnce()
    expect(stopResources).toHaveBeenCalledOnce()
  })

  it('localizes the optional frontend tools readiness note in zh-CN', async () => {
    const { useI18n } = await import('@/i18n')
    const { setLocale } = useI18n()
    setLocale('zh-CN')
    try {
      const wrapper = mountCard({
        getStatus: async () => ({
          ...ready,
          frontendAvailable: false,
          detail:
            'Optional frontend tools not installed (ecc-fe, slang, verilator); backend RTL-to-GDS MCP and Copilot are ready.',
        }),
      })
      await flushPromises()
      expect(wrapper.text()).toContain(
        '未安装可选前端工具（ecc-fe, slang, verilator）；后端 RTL-to-GDS MCP 与 Copilot 已就绪。',
      )
      wrapper.unmount()
    } finally {
      setLocale('en')
    }
  })
})

it('shares live setup progress, prevents concurrent installs and cancels by task ID', async () => {
  const wrapper = mountCard({
    getStatus: async () => ({
      ...ready,
      availability: 'missing_cli',
      prerequisitesReady: false,
    }),
  })
  await flushPromises()
  const store = useEcosupStore()
  const run = vi.fn().mockResolvedValue({
    available: true,
    dataRoot: '/data',
    migration: { tier: 'full', ccs: [] },
  })
  window.ecosDesktop!.ecosup = { run, onProgress: () => vi.fn() }
  store.state.activeTask = {
    taskId: 'install',
    phase: 'downloading',
    operation: 'install',
    revision: 1,
    origin: 'pdk',
    cancellable: true,
    downloadedBytes: 30,
    totalBytes: 60,
    components: {},
  }
  await flushPromises()
  expect(wrapper.get('.agent-setup').text()).toContain('50%')
  expect(wrapper.get<HTMLButtonElement>('.install').element.disabled).toBe(true)
  await wrapper.get('.progress button').trigger('click')
  expect(run).toHaveBeenLastCalledWith({ action: 'cancel', taskId: 'install' })
  await flushPromises()
  await wrapper.get('.install').trigger('click')
  expect(run).toHaveBeenLastCalledWith({
    action: 'install',
    withAgent: true,
    preservePdk: true,
  })
  wrapper.unmount()
  delete window.ecosDesktop
})
