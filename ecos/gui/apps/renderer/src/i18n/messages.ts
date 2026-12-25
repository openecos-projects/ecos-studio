import english from './english.json'
import chinese from './chinese.json'
import { edaGlossary, sharedEn, sharedZh } from './shared'
import { useI18n, type Locale } from './index'

const en = new Map(Object.entries({ ...sharedEn, ...english }))
const zh = new Map(Object.entries({ ...sharedZh, ...chinese }))
for (const [name, label] of Object.entries(edaGlossary)) {
  en.set(label, name)
  zh.set(name, label)
}

const normalize = (text: string) => text.trim().replace(/\s+/g, ' ')
const { locale: activeLocale } = useI18n()
const slot = /\{(\d+)\}/g

/** Only interpolate explicitly supplied arguments. Never look up a user's value as copy. */
export function ui(source: string, ...values: unknown[]): string {
  if (!source) return source
  const language = activeLocale.value
  const result = (language === 'en' ? en : zh).get(normalize(source)) ?? source
  return result.replace(slot, (match, index) =>
    index < values.length ? String(values[index]) : match,
  )
}

export function formatLocale() {
  return activeLocale.value === 'zh-CN' ? 'zh-CN' : 'en-US'
}

// Vue coalesces literals and interpolations in a text node. Restrict automatic
// substitution to known UI templates and numeric counts. Preserve captures verbatim.
function patterns(messages: Map<string, string>) {
  return [...messages]
    .filter(([key]) => key.includes('{0}'))
    .map(([key, translation]) => ({
      parts: key.split(slot).filter((_, index) => index % 2 === 0),
      translation,
      weight: key.replace(slot, '').length,
    }))
    .sort((a, b) => b.weight - a.weight)
}
const templates = { en: patterns(en), 'zh-CN': patterns(zh) }
function lookup(text: string, locale: Locale, mirrored: boolean) {
  const dict = locale === 'en' ? en : zh
  if (text.length > 2000 || (locale === 'en' && !/\p{Script=Han}/u.test(text))) return
  for (const { parts, translation, weight } of templates[locale]) {
    if (
      (!mirrored && weight < 3) ||
      !text.startsWith(parts[0]) ||
      !text.endsWith(parts.at(-1)!)
    )
      continue
    let at = parts[0].length
    const values: string[] = []
    for (let i = 1; i < parts.length; i++) {
      const end =
        i === parts.length - 1
          ? text.length - parts[i].length
          : text.indexOf(parts[i], at)
      if (end < at || (!parts[i] && i !== parts.length - 1)) break
      const capture = text.slice(at, end)
      if (!mirrored && !/^[\d.,+%−-]+$/.test(capture)) break
      values.push(capture)
      at = end + parts[i].length
    }
    if (values.length === parts.length - 1)
      return translation.replace(slot, (_, id) => values[Number(id)])
  }
  if (!mirrored) return
  const parts = text.split(
    /( · | → | \/ |[：，；、]|(?<![A-Za-z\d])[\d,.]+%?|[✓×★·▲▼()（）])/,
  )
  if (parts.length === 1) return
  let changed = false
  for (const [i, part] of parts.entries()) {
    const key = part.trim()
    if (!key) continue
    const target = dict.get(key)
    if (target !== undefined) {
      parts[i] = part.replace(key, () => target)
      changed = true
    } else if (/[\p{Letter}]/u.test(key) && !/^([A-Z]{2,}|ns|ms|s|MB|MHz|µm)$/.test(key))
      return
  }
  if (changed) return parts.join('')
}

export function translateText(source: string, locale: Locale, mirrored = false): string {
  if (!source.trim()) return source
  const key = normalize(source)
  // The recovery banner deliberately ships both languages without importing Vue.
  if (
    locale === 'zh-CN' &&
    en.has(key) &&
    / \/ [A-Z]/.test(key) &&
    key.endsWith(en.get(key)!)
  )
    return key.split(' / ')[0]
  if (!mirrored && !en.has(key) && !zh.has(key) && /[\\/]|\.\w+$/.test(key)) return source
  // Ignore layout whitespace in fixed copy only. Interpolated file names
  // and model output may contain significant runs of spaces.
  const translated =
    (locale === 'en' ? en : zh).get(key) ?? lookup(source.trim(), locale, mirrored)
  return translated === undefined
    ? source
    : source.replace(/\S[\s\S]*\S|\S/, () => translated)
}
