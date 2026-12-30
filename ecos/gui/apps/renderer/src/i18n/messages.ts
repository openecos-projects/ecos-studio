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

/** Render an assembled application message before combining it with other UI copy. */
export function runtimeText(source: string): string {
  return translateText(source, activeLocale.value)
}

export function uiList(values: readonly string[]): string {
  return values.join(activeLocale.value === 'zh-CN' ? '、' : ', ')
}

export function formatLocale() {
  return activeLocale.value === 'zh-CN' ? 'zh-CN' : 'en-US'
}

// Match literal separators without interpreting captures as regular expressions.
const han = /\p{Script=Han}/u
function patterns(messages: Map<string, string>) {
  return [...messages]
    .filter(([key]) => key.includes('{0}'))
    .map(([key, translation]) => ({
      parts: key.split(/\{\d+\}/),
      translation,
      weight: key.replace(slot, '').length,
    }))
    .sort((a, b) => b.weight - a.weight)
}
const englishTemplates = patterns(en).filter(({ parts }) =>
  parts.some((part) => han.test(part)),
)
const chineseTemplates = patterns(zh)

function match(text: string, parts: string[], allowAdjacent = false) {
  const last = parts.at(-1)!
  if (!text.startsWith(parts[0]) || !text.endsWith(last)) return
  let at = parts[0].length
  const values: string[] = []
  for (let i = 1; i < parts.length; i++) {
    const end =
      i === parts.length - 1 ? text.length - last.length : text.indexOf(parts[i], at)
    // Adjacent English slots retain their order. Capture their combined text
    // in the final slot without guessing a boundary inside a name or a value.
    if (end < at || (!allowAdjacent && !parts[i] && i !== parts.length - 1)) return
    values.push(text.slice(at, end))
    at = end + parts[i].length
  }
  return values
}

const punctuation: Record<string, string> = {
  '。': '.',
  '！': '!',
  '？': '?',
  '，': ', ',
  '、': ', ',
  '：': ': ',
  '；': '; ',
}

// A split or template is atomic. Unknown Han in even one slot keeps the
// entire source intact. Keep spaces and replacement tokens in opaque values.
function lookupEnglish(text: string, depth = 0): string | undefined {
  const exact = en.get(normalize(text))
  if (exact !== undefined) return exact
  if (depth >= 5 || text.length > 2000 || !han.test(text)) return
  const nested = (part: string) =>
    han.test(part) ? (lookupEnglish(part.trim(), depth + 1) ?? part) : part
  // Electron may wrap a known IPC failure in an English exception prefix.
  const prefix = text.match(/^(?:Error invoking remote method '[^']+': )?Error: /)?.[0]
  if (prefix) {
    const body = nested(text.slice(prefix.length))
    if (!han.test(body)) return prefix + body
  }
  // Prefer complete sentences over a trailing slot swallowing the next message.
  const sentences = text.split(/(?<=[。！？])\s*/u)
  if (sentences.length > 1) {
    const joined = sentences
      .map((part) =>
        han.test(part)
          ? nested(part)
          : part.replace(/[。！？]$/u, (mark) => punctuation[mark]),
      )
      .join(' ')
    if (!han.test(joined)) return joined
  }
  for (const { parts, translation } of englishTemplates) {
    const values = match(text, parts, true)
    if (!values) continue
    const result = translation.replace(slot, (_, id) => nested(values[Number(id)]))
    if (!han.test(result) && !/[。！？；，：]/u.test(result))
      return result.trim().replaceAll('、', ', ')
    // Avoid retrying shorter, more permissive templates with the same input.
    break
  }
  const mark = text.slice(-1)
  if (/[。！？]/u.test(mark)) {
    const body = nested(text.slice(0, -1))
    if (!han.test(body)) return /[.!?]$/.test(body) ? body : body + punctuation[mark]
  }
  // Keep punctuation inside complete hints when splitting a list of them.
  for (const separator of [/( · |；)/, /( → | \/ |[，、：])/]) {
    const pieces = text.split(separator)
    if (pieces.length === 1) continue
    const joined = pieces
      .map((piece, i) => (i % 2 ? (punctuation[piece] ?? piece) : nested(piece)))
      .join('')
    if (!han.test(joined)) return joined
  }
}

function lookupChinese(text: string, mirrored: boolean) {
  for (const { parts, translation, weight } of chineseTemplates) {
    if (!mirrored && weight < 3) continue
    const values = match(text, parts)
    if (!values || (!mirrored && values.some((value) => !/^[\d.,+%−-]+$/.test(value))))
      continue
    return translation.replace(slot, (_, id) => values[Number(id)])
  }
}

// Mirrored components also render compact labels decorated with units and counts.
function decorated(text: string, dict: Map<string, string>) {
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
  if (changed) {
    const result = parts.join('')
    if (dict === zh || !han.test(result)) return result
  }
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
  const dict = locale === 'en' ? en : zh
  let translated = dict.get(key)
  const text = source.trim()
  if (translated === undefined && text.length <= 2000) {
    if (
      !mirrored &&
      (locale === 'zh-CN'
        ? /[\\/]|\.\w+$/.test(key)
        : /^(?:[A-Za-z]:)?[\\/]|^\S+[\\/]\S+$|^\S+\.\w+$/.test(key))
    )
      return source
    if (locale === 'en') {
      if (!han.test(text)) return source
      translated = lookupEnglish(text)
    } else translated = lookupChinese(text, mirrored)
    if (mirrored) translated ??= decorated(text, dict)
  }
  return translated === undefined || (locale === 'en' && han.test(translated))
    ? source
    : source.replace(/\S[\s\S]*\S|\S/, () => translated)
}
