// @vitest-environment happy-dom
import { flushPromises, mount } from '@vue/test-utils'
import PrimeVue from 'primevue/config'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { DesktopApi, DesktopEccMcpStatus } from '@ecos-studio/shared'
import EccMcpConfigCard from './EccMcpConfigCard.vue'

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
  backendAvailable: false,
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
      plugins: [PrimeVue],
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
    expect(wrapper.text()).toContain('ECC backend unavailable')
    expect(wrapper.text()).toContain('Cloud proxy available')
    expect(
      wrapper.get<HTMLButtonElement>('.ecc-mcp-card__primary').element.disabled,
    ).toBe(false)
    expect(wrapper.find('[role="dialog"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('switches modes, policies, and clients, and copies the active config', async () => {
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

    await wrapper.get('input[value="cloud"]').setValue()
    expect(wrapper.get<HTMLInputElement>('input[type="url"]').element.value).toBe(
      ready.defaultCloudUrl,
    )
    expect(wrapper.text()).toContain('Set ECC_API_TOKEN in your client’s environment.')
    await wrapper.get('select').setValue('workspace-write')
    await wrapper.get('input[type="url"]').setValue('https://factory.example.com/eda')
    const tabs = wrapper.findAll('[role="tab"]')
    expect(tabs.map((tab) => tab.text())).toEqual(['Claude Code', 'Codex', 'Cursor'])
    await tabs[1]!.trigger('click')
    const toml = wrapper.get('pre').element.textContent
    expect(toml).toContain('[mcp_servers.ecos_ecc]')
    expect(toml).toContain('"/data/agent.pyz", "mcp", "--mode"')
    expect(toml).toContain('https://factory.example.com/eda')
    expect(toml).toContain('workspace-write')
    expect(toml).toContain('env_vars = ["ECC_API_TOKEN"]')
    await wrapper.get('.ecc-mcp-config__preview button').trigger('click')
    expect(writeText).toHaveBeenCalledExactlyOnceWith(toml)
    expect(wrapper.text()).toContain('Configuration copied.')

    await tabs[2]!.trigger('click')
    expect(wrapper.text()).toContain('.cursor/mcp.json')
    expect(wrapper.get('pre').text()).toContain('${env:ECC_API_TOKEN}')
    await wrapper.get('input[type="url"]').setValue('https://user:secret@example.com')
    expect(wrapper.find('pre').exists()).toBe(false)
    expect(wrapper.get('[role="alert"]').text()).toContain('cloud base URL')
    wrapper.unmount()
  })
})
