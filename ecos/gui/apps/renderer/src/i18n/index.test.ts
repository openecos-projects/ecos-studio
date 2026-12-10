// @vitest-environment happy-dom
import { mount } from '@vue/test-utils'
import { computed, nextTick } from 'vue'
import { afterEach, describe, expect, it, vi } from 'vitest'
import AgentCodexSetupCard from '@/components/AgentCodexSetupCard.vue'
import AgentModelSettingsMenu from '@/components/AgentModelSettingsMenu.vue'
import AgentProfileManagerDialog from '@/components/AgentProfileManagerDialog.vue'
import type { DesktopModelProfileState } from '@ecos-studio/shared'
import en from './en'
import zhCN from './zh-CN'
import { useI18n } from './index'

const cjk = /\p{Script=Han}/u
const profile: DesktopModelProfileState = {
  activeProfileId: 'glm',
  apiKeyConfigured: { glm: true },
  profiles: [
    {
      id: 'glm',
      name: 'GLM（智谱）',
      baseUrl: 'https://example.com',
      wireApi: 'responses',
      envKey: 'GLM_KEY',
      defaultModel: 'glm',
      models: [{ slug: 'glm', displayName: 'GLM', contextWindow: 32000 }],
      builtIn: true,
    },
  ],
}

afterEach(() => {
  vi.unstubAllGlobals()
  useI18n().setLocale('en')
  localStorage.clear()
})

describe('renderer localization', () => {
  it('defaults to English and has no CJK in English catalog messages', () => {
    const { locale } = useI18n()
    expect(locale.value).toBe('en')
    expect(Object.values(en).filter((message) => cjk.test(message))).toEqual([])
  })

  it('keeps catalog keys identical across locales', () => {
    expect(Object.keys(zhCN).sort()).toEqual(Object.keys(en).sort())
    for (const key of Object.keys(en) as Array<keyof typeof en>) {
      const placeholders = (text: string) => text.match(/\{\w+\}/g)?.sort() ?? []
      expect({ key, placeholders: placeholders(zhCN[key]) }).toEqual({
        key,
        placeholders: placeholders(en[key]),
      })
    }
  })

  it('reactively interpolates messages and keeps document and storage in sync', () => {
    const { locale, toggleLocale, t } = useI18n()
    const label = computed(() => t('suiteInstall', { count: 4 }))
    expect(label.value).toBe('Install Missing (4)')
    expect(t('flowStepRunningBadge')).toBe('LIVE')
    expect(t('manualLayoutEditCount', { count: 3 })).toBe('Manual Edits (3)')
    toggleLocale()
    expect(t('manualLayoutEditCount', { count: 3 })).toBe('已手动修改 (3)')
    expect(locale.value).toBe('zh-CN')
    expect(label.value).toBe('安装缺少的资源（4）')
    expect(t('flowStepRunningBadge')).toBe('运行中')
    expect(document.documentElement.lang).toBe('zh-CN')
    expect(localStorage.getItem('ecos-studio-locale')).toBe('zh-CN')
    expect(t('profileApiKey', { profile: '$& {percent}' })).toBe('$& {percent} API 密钥')
  })

  it('can switch languages when storage is blocked', () => {
    vi.stubGlobal('localStorage', {
      setItem: () => {
        throw new Error('Storage blocked')
      },
    })
    const { locale, setLocale } = useI18n()
    expect(() => setLocale('zh-CN')).not.toThrow()
    expect(locale.value).toBe('zh-CN')
  })

  it('loads a saved locale in a new module instance and falls back to English for missing messages', async () => {
    localStorage.setItem('ecos-studio-locale', 'zh-CN')
    vi.resetModules()
    vi.doMock('./zh-CN', () => ({ default: {} }))
    try {
      const { useI18n: useReloadedI18n } = await import('./index')
      const { locale, t } = useReloadedI18n()
      expect(locale.value).toBe('zh-CN')
      expect(t('suiteInstall', { count: 2 })).toBe('Install Missing (2)')
    } finally {
      vi.doUnmock('./zh-CN')
      vi.resetModules()
    }
  })

  it('switches the Agent setup, model menu, and profile dialog while they are open', async () => {
    const setup = mount(AgentCodexSetupCard, {
      props: {
        profiles: profile.profiles,
        status: {
          activeProfileId: 'glm',
          authState: 'unauthenticated',
          platformSupportsInstall: true,
          state: 'needs_api_key',
        },
      },
    })
    const manager = mount(AgentProfileManagerDialog, {
      props: { open: true, state: profile },
    })
    const menu = mount(AgentModelSettingsMenu, {
      props: {
        profiles: profile.profiles,
        activeProfileId: 'glm',
        settings: {
          model: 'glm',
          displayName: 'GLM',
          reasoningEffort: 'medium',
          models: [],
        },
      },
    })
    try {
      await menu.get('button').trigger('click')
      const dialog = document.body.querySelector('.profile-manager')!
      const popover = document.body.querySelector('.model-settings__popover')!
      expect(setup.text()).toContain('Needs configuration')
      expect(dialog.textContent).toContain('Model profiles')
      expect(popover.textContent).toContain('Model source')
      expect(
        [setup.text(), dialog.textContent, popover.textContent].join(' '),
      ).not.toMatch(cjk)
      useI18n().setLocale('zh-CN')
      await nextTick()
      expect(setup.text()).toContain('待配置')
      expect(dialog.textContent).toContain('模型配置')
      expect(popover.textContent).toContain('模型来源')
    } finally {
      setup.unmount()
      manager.unmount()
      menu.unmount()
    }
  })
})
