// @vitest-environment happy-dom
import { useI18n } from '@/i18n'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { createPinia } from 'pinia'
import { h } from 'vue'
import { expect, it, vi, beforeEach, afterEach } from 'vitest'
import type {
  CopilotConfigSaveInput,
  CopilotProbeResult,
  CopilotStatus,
  DiscoveredLocalModel,
} from '@ecos-studio/shared'
import { useCopilotStore } from '@/stores/copilotStore'
import CopilotSettingsModal from './CopilotSettingsModal.vue'
import CopilotModelBar from './CopilotModelBar.vue'
import { modelBadge } from './copilotCards'

const local: DiscoveredLocalModel = {
  providerLabel: 'vLLM',
  baseUrl: 'http://127.0.0.1:8000/v1',
  model: 'qwen',
  transport: 'openai-compatible',
  networkScope: 'loopback',
  requiresApiKey: false,
  status: 'ready',
}
const protectedModel: DiscoveredLocalModel = {
  ...local,
  baseUrl: 'http://127.0.0.1:8080/v1',
  model: '',
  requiresApiKey: true,
  status: 'auth_required',
}
const verified: CopilotProbeResult = {
  ok: true,
  latencyMs: 95,
  hints: [],
  capabilities: {
    streaming: true,
    toolCalling: true,
    structuredOutput: true,
    vision: true,
    unattended: false,
  },
}

function setup(encryptionAvailable = false) {
  const pinia = createPinia()
  const store = useCopilotStore(pinia)
  store.status = {
    config: {
      mode: 'byok',
      sourceKind: 'local-discovered',
      localCliTool: 'claude',
      byokProvider: local.transport,
      baseUrl: local.baseUrl,
      model: '',
      encryptionAvailable,
      hasApiKey: false,
      policy: 'read-only',
      egressPolicy: 'local_only',
    },
    eccMcp: { availability: 'ready', prerequisitesReady: true, mcpSupported: true },
    localModels: [local, protectedModel],
    localClis: { claude: { availability: 'ready' } },
  } as CopilotStatus
  const status = store.status!
  const save = vi
    .spyOn(store, 'saveConfig')
    .mockImplementation(async (input: CopilotConfigSaveInput) => {
      const { apiKey, ...config } = input
      status.config = { ...status.config, ...config, hasApiKey: !!apiKey }
      status.capabilities = undefined
    })
  const probe = vi.spyOn(store, 'probeCapabilities').mockImplementation(async () => {
    status.capabilities = verified.capabilities
    return verified
  })
  const configure = vi.fn()
  store.showConfig = true
  const wrapper = mount(
    {
      render: () =>
        h('div', [
          h(CopilotModelBar, { status, expanded: false, onConfigure: configure }),
          h(CopilotSettingsModal),
        ]),
    },
    { attachTo: document.body, global: { plugins: [pinia] } },
  )
  const click = async (label: string) => {
    await wrapper
      .findAll('dialog button')
      .find((button) => button.text().includes(label))!
      .trigger('click')
    await flushPromises()
  }
  return {
    wrapper,
    store,
    status,
    probe,
    save,
    click,
    configure,
    pill: () => {
      const button = wrapper.get('.model-bar button.model-pill')
      return {
        state: button.attributes('data-state'),
        model: button.get('.model-name').text(),
        scope: button.get('.scope-tag').text(),
      }
    },
    card: () => wrapper.get('.connection-card').text(),
  }
}

enableAutoUnmount(afterEach)
beforeEach(() => useI18n().setLocale('zh-CN'))
afterEach(() => useI18n().setLocale('en'))

it('shows empty, pending, verifying and ready states for a one-click local selection', async () => {
  const { wrapper, status, click, probe, save, pill, card, configure } = setup()
  expect(pill()).toEqual({ state: 'empty', model: '未配置模型', scope: '本机' })
  expect(card()).toContain('未接入模型')
  expect(modelBadge(status, 'chat')).toMatchObject({ label: '未配置模型', warning: null })
  status.config.model = 'pending'
  await flushPromises()
  expect(pill()).toEqual({ state: 'pending', model: 'pending', scope: '本机' })
  await wrapper.get('button.model-pill').trigger('click')
  expect(configure).toHaveBeenCalledOnce()
  const pending = Promise.withResolvers<CopilotProbeResult>()
  probe.mockImplementationOnce(async () => {
    const result = await pending.promise
    status.capabilities = result.capabilities
    return result
  })
  await click('qwen')
  expect(pill()).toEqual({ state: 'checking', model: 'qwen', scope: '本机' })
  expect(card()).toContain('正在验证连通性')
  expect(save).toHaveBeenCalledWith(
    expect.objectContaining({ model: 'qwen', credentialMode: 'none' }),
  )
  pending.resolve(verified)
  await flushPromises()
  expect(pill()).toEqual({ state: 'ready', model: 'qwen', scope: '本机' })
  expect(wrapper.get('.model[aria-pressed="true"]').text()).toContain('当前已启用')
  for (const label of [
    '已接入 · 模型可用',
    '本机',
    'qwen',
    '延迟 95 ms',
    '✓ 流式',
    '✓ 工具',
    '✓ JSON',
    '✓ 识图',
  ])
    expect(card()).toContain(label)
  expect(modelBadge(status, 'chat').warning).toBeNull()
  expect(wrapper.text()).toContain('已接入并验证可用：qwen')
  status.config.model = 'other'
  status.capabilities = undefined
  await flushPromises()
  expect(card()).not.toContain('95 ms')
})

it.each([true, false])(
  'prefills protected services and binds the probed credential to the endpoint (encryption %s)',
  async (encrypted) => {
    const { wrapper, click, store, save, probe } = setup(encrypted)
    const fetch = vi
      .spyOn(store, 'fetchModels')
      .mockResolvedValue({ models: ['reasoner'] })
    expect(wrapper.text()).toContain('检测到本机鉴权服务')
    await click('填入地址')
    const url = wrapper.get<HTMLInputElement>('[aria-label="本机或内网模型地址"]')
    expect(url.element.value).toBe(protectedModel.baseUrl)
    const key = wrapper.get<HTMLInputElement>('[aria-label="探测 API Key"]')
    expect(key.attributes('type')).toBe('password')
    expect(key.attributes('autocomplete')).toBe('new-password')
    const apiKey = crypto.randomUUID()
    await key.setValue(apiKey)
    await click('探测模型')
    expect(fetch).toHaveBeenCalledWith(
      expect.objectContaining({ apiKey, baseUrl: protectedModel.baseUrl }),
    )
    await url.setValue('http://model.example.internal:8000')
    expect(wrapper.text()).not.toContain('reasoner')
    expect(key.element.value).toBe('')
    await key.setValue(apiKey)
    await click('探测模型')
    const body = wrapper.get('.copilot-settings-body').element
    body.scrollTop = 150
    await click('reasoner')
    expect(body.scrollTop).toBe(0)
    expect(wrapper.get('.model[aria-pressed="true"]').text()).toContain('reasoner')
    expect(save).toHaveBeenCalledWith(
      expect.objectContaining({
        model: 'reasoner',
        apiKey,
        credentialMode: encrypted ? 'keyring' : 'session_memory',
        sourceKind: 'intranet-server',
        egressPolicy: 'intranet_only',
      }),
    )
    expect(probe).toHaveBeenCalledOnce()
    expect(key.element.value).toBe('')
  },
)

it('promotes local managed profiles, suppresses matching auth hints and verifies the import', async () => {
  const { wrapper, store, status, probe, click } = setup()
  const { baseUrl } = protectedModel
  const sourcePath = '/home/user/.config/ecos-studio/providers/local.env'
  status.localConfigs = [
    {
      id: 'profile',
      label: '本地推理',
      model: 'reasoner',
      sourceType: 'managed-env',
      sourcePath,
      networkScope: 'loopback',
      provider: local.transport,
      baseUrl,
      hasApiKey: true,
    },
  ]
  const load = vi.spyOn(store, 'importLocalConfig').mockImplementation(async () => {
    status.config = {
      ...status.config,
      baseUrl,
      model: 'reasoner',
      credentialMode: 'file',
    }
    return status.config
  })
  await flushPromises()
  expect(wrapper.get('section.card').text()).toContain('本地推理')
  expect(wrapper.text()).not.toContain('检测到本机鉴权服务')
  await click('本地推理')
  expect(load).toHaveBeenCalledWith({ sourcePath, allowExternal: false })
  expect(probe).toHaveBeenCalledOnce()
  expect(wrapper.get('.model[aria-pressed="true"]').text()).toContain('当前已启用')
})

it('keeps quick settings after a failed check, redacts errors and retries without saving again', async () => {
  const { wrapper, probe, save, click, status, pill, card } = setup()
  const key = crypto.randomUUID()
  probe.mockResolvedValueOnce({
    ...verified,
    ok: false,
    error: 'HTTP 401 ' + key,
    capabilities: { ...verified.capabilities, streaming: false },
  })
  await wrapper.get('[aria-label="快捷模型 ID"]').setValue('quick')
  await wrapper.get('[aria-label="快捷 API Key"]').setValue(key)
  await click('保存并启用')
  expect(status.config.model).toBe('quick')
  expect(card()).toContain('连接失败')
  expect(card()).toContain('请检查 API Key')
  expect(wrapper.text()).toContain('已保存配置，但连通性验证失败：HTTP 401')
  expect(wrapper.text()).not.toContain(key)
  expect(pill()).toEqual({ state: 'failed', model: 'quick', scope: '本机' })
  probe.mockRejectedValueOnce(Error('Authorization: Bearer ' + key))
  await click('立即验证可用性')
  expect(wrapper.text()).not.toContain(key)
  await click('立即验证可用性')
  expect(save).toHaveBeenCalledOnce()
  expect(pill()).toEqual({ state: 'ready', model: 'quick', scope: '本机' })
  expect(card()).not.toContain('失败')
})

it('verifies pending settings and distinguishes offline and CLI states', async () => {
  const { status, click, save, pill, card } = setup()
  status.config.model = 'local'
  await flushPromises()
  expect(card()).toContain('已配置 · 待验证')
  await click('立即验证可用性')
  expect(save).not.toHaveBeenCalled()
  expect(pill()).toEqual({ state: 'ready', model: 'local', scope: '本机' })
  status.config.sourceKind = 'offline'
  await flushPromises()
  expect(card()).toContain('纯离线模式')
  expect(pill()).toEqual({ state: 'offline', model: '离线分析', scope: '离线' })
  status.config.sourceKind = 'local-cli'
  status.config.mode = 'local-cli'
  await flushPromises()
  expect(pill()).toEqual({ state: 'ready', model: 'Claude Code', scope: '本机 CLI' })
  expect(card()).toContain('Claude Code')
  status.localClis.claude.availability = 'missing'
  await flushPromises()
  expect(pill()).toEqual({ state: 'failed', model: 'Claude Code', scope: '本机 CLI' })
  expect(card()).toContain('CLI 不可用')
})

it('explains auth in advanced mode and removes the old timeout label', async () => {
  const { wrapper, click } = setup()
  await click('高级配置')
  expect(wrapper.text()).toContain('本机鉴权服务需要 API Key')
  expect(wrapper.text()).toContain('keyring')
  expect(wrapper.findAll('button').map((b) => b.text())).toContain('测试连接与能力自检')
})

it('localizes the model bar, connection status and simple setup in place', async () => {
  const { wrapper, status, pill } = setup()
  status.config.model = 'qwen'
  status.capabilities = verified.capabilities
  await flushPromises()
  expect(pill()).toEqual({ state: 'ready', model: 'qwen', scope: '本机' })
  expect(wrapper.get('.connection-card').text()).toContain('✓ 工具')
  expect(wrapper.get('.simple-setup').text()).toContain('检测到本机鉴权服务')
  useI18n().setLocale('en')
  await flushPromises()
  for (const selector of ['.model-bar', '.connection-card', '.simple-setup']) {
    expect(wrapper.get(selector).element.outerHTML).not.toMatch(/\p{Script=Han}/u)
  }
  expect(pill()).toMatchObject({ state: 'ready', model: 'qwen' })
  useI18n().setLocale('zh-CN')
  await flushPromises()
  expect(pill()).toEqual({ state: 'ready', model: 'qwen', scope: '本机' })
  expect(wrapper.get('.connection-card').text()).toContain('✓ 工具')
})
