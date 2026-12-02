import { computed, readonly, ref, watch } from 'vue'
import en from './en'
import zhCN from './zh-CN'

export type Locale = 'en' | 'zh-CN'
export type MessageKey = keyof typeof en
type MessageParams = Readonly<Record<string, string | number>>

const preferenceKey = 'ecos-studio-locale'
const chinese: Partial<Record<MessageKey, string>> = zhCN

function initialLocale(): Locale {
  try {
    return globalThis.localStorage?.getItem(preferenceKey) === 'zh-CN' ? 'zh-CN' : 'en'
  } catch {
    return 'en'
  }
}

const locale = ref<Locale>(initialLocale())
const messages = computed(() => (locale.value === 'zh-CN' ? chinese : en))

watch(
  locale,
  (value) => {
    if (typeof document !== 'undefined') document.documentElement.lang = value
  },
  { immediate: true, flush: 'sync' },
)

function setLocale(value: Locale): void {
  locale.value = value
  try {
    globalThis.localStorage?.setItem(preferenceKey, value)
  } catch {
    // The current session can still change language when storage is unavailable.
  }
}

function toggleLocale(): void {
  setLocale(locale.value === 'en' ? 'zh-CN' : 'en')
}

function t(key: MessageKey, params: MessageParams = {}): string {
  const message = messages.value[key] ?? en[key]
  return message.replace(/\{(\w+)\}/g, (placeholder, name: string) =>
    Object.prototype.hasOwnProperty.call(params, name)
      ? String(params[name])
      : placeholder,
  )
}

export function useI18n() {
  return { locale: readonly(locale), setLocale, toggleLocale, t }
}
