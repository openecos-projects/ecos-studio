// @vitest-environment happy-dom
import { computed } from 'vue'
import { afterEach, describe, expect, it, vi } from 'vitest'
import en from './en'
import zhCN from './zh-CN'
import { useI18n } from './index'

const cjk = /\p{Script=Han}/u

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
})
