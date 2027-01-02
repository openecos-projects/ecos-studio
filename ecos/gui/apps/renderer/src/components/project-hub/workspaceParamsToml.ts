import { joinLocalPath, workspaceFlowOverrides } from '@ecos-studio/shared'
import { readOptionalProjectTextFile } from '@/utils/projectFiles'

function stripTomlComment(line: string): string {
  let inSingle = false
  let inDouble = false
  let escaped = false
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!
    if (escaped) {
      escaped = false
      continue
    }
    if (inDouble && ch === '\\') {
      escaped = true
      continue
    }
    if (!inSingle && ch === '"') {
      inDouble = !inDouble
      continue
    }
    if (!inDouble && ch === "'") {
      inSingle = !inSingle
      continue
    }
    if (!inSingle && !inDouble && ch === '#') {
      return line.slice(0, i)
    }
  }
  return line
}

function bracketBalance(text: string): number {
  let inSingle = false
  let inDouble = false
  let escaped = false
  let depth = 0
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!
    if (escaped) {
      escaped = false
      continue
    }
    if (inDouble && ch === '\\') {
      escaped = true
      continue
    }
    if (!inSingle && ch === '"') {
      inDouble = !inDouble
      continue
    }
    if (!inDouble && ch === "'") {
      inSingle = !inSingle
      continue
    }
    if (!inSingle && !inDouble) {
      if (ch === '[' || ch === '{') depth++
      else if (ch === ']' || ch === '}') depth--
    }
  }
  return depth
}

function splitTopLevel(text: string, delimiter: string): string[] {
  const parts: string[] = []
  let inSingle = false
  let inDouble = false
  let escaped = false
  let depth = 0
  let start = 0
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!
    if (escaped) {
      escaped = false
      continue
    }
    if (inDouble && ch === '\\') {
      escaped = true
      continue
    }
    if (!inSingle && ch === '"') {
      inDouble = !inDouble
      continue
    }
    if (!inDouble && ch === "'") {
      inSingle = !inSingle
      continue
    }
    if (!inSingle && !inDouble) {
      if (ch === '[' || ch === '{') depth++
      else if (ch === ']' || ch === '}') depth--
      else if (depth === 0 && ch === delimiter) {
        parts.push(text.slice(start, i))
        start = i + 1
      }
    }
  }
  parts.push(text.slice(start))
  return parts
}

function parseTomlValue(raw: string): unknown {
  const text = raw.trim()
  if (!text) return ''
  if (text === 'true') return true
  if (text === 'false') return false
  if (
    (text.startsWith('"') && text.endsWith('"')) ||
    (text.startsWith("'") && text.endsWith("'"))
  ) {
    if (text.startsWith('"')) {
      try {
        return JSON.parse(text) as string
      } catch {
        return text.slice(1, -1)
      }
    }
    return text.slice(1, -1)
  }
  if (/^[+-]?(?:\d+(?:_\d+)*(?:\.\d+(?:_\d+)*)?(?:e[+-]?\d+)?)$/i.test(text)) {
    const num = Number(text.replace(/_/g, ''))
    if (Number.isFinite(num)) return num
  }
  if (text.startsWith('[') && text.endsWith(']')) {
    const inner = text.slice(1, -1).trim()
    if (!inner) return []
    return splitTopLevel(inner, ',')
      .map((item) => item.trim())
      .filter(Boolean)
      .map((item) => parseTomlValue(item))
  }
  if (text.startsWith('{') && text.endsWith('}')) {
    const inner = text.slice(1, -1).trim()
    const obj: Record<string, unknown> = {}
    if (!inner) return obj
    for (const pair of splitTopLevel(inner, ',')) {
      const idx = pair.indexOf('=')
      if (idx === -1) continue
      const k = pair
        .slice(0, idx)
        .trim()
        .replace(/^["']|["']$/g, '')
      if (!k) continue
      obj[k] = parseTomlValue(pair.slice(idx + 1))
    }
    return obj
  }
  return text
}

function flattenObject(
  value: Record<string, unknown>,
  prefix: string,
  out: Record<string, unknown>,
) {
  for (const [key, item] of Object.entries(value)) {
    if (key === 'workspace_param_overrides' || key === 'schema_version') continue
    const fullKey = prefix ? `${prefix}.${key}` : key
    if (item !== null && typeof item === 'object' && !Array.isArray(item)) {
      flattenObject(item as Record<string, unknown>, fullKey, out)
    } else {
      out[fullKey] = item
    }
  }
}

/**
 * Parses an ECC `home/params.toml` file into flat dotted parameter keys suitable
 * for cross-workspace parameter diffing. Extracts canonical override keys from
 * `workspace_param_overrides` and omits internal schema/override metadata rows.
 */
export function parseWorkspaceParamsToml(content: string): Record<string, unknown> {
  const result: Record<string, unknown> = {}
  const overrides: Record<string, unknown>[] = []
  let row: Record<string, unknown> | undefined
  let section = ''
  const lines = content.split(/\r?\n/)

  for (let i = 0; i < lines.length; i++) {
    const clean = stripTomlComment(lines[i]!).trim()
    if (!clean) continue
    if (clean.startsWith('[[') && clean.endsWith(']]')) {
      section = clean
        .slice(2, -2)
        .trim()
        .replace(/^params\./, '')
      row = Object.create(null) as Record<string, unknown>
      if (section === 'workspace_param_overrides') overrides.push(row)
      else {
        const rows = result[section]
        if (Array.isArray(rows)) rows.push(row)
        else result[section] = [row]
      }
      continue
    }
    if (clean.startsWith('[') && clean.endsWith(']')) {
      row = undefined
      section = clean.slice(1, -1).trim()
      continue
    }
    const eqIndex = clean.indexOf('=')
    if (eqIndex === -1) continue
    const rawKey = clean
      .slice(0, eqIndex)
      .trim()
      .replace(/^["']|["']$/g, '')
    if (!rawKey) continue
    let rawValue = clean.slice(eqIndex + 1).trim()
    while (bracketBalance(rawValue) > 0 && i + 1 < lines.length) {
      i++
      rawValue += ` ${stripTomlComment(lines[i]!).trim()}`
    }
    const parsed = parseTomlValue(rawValue)

    if (row) {
      row[rawKey] = parsed
      continue
    }
    if (rawKey === 'workspace_param_overrides' && Array.isArray(parsed)) {
      for (const entry of parsed) {
        if (
          entry &&
          typeof entry === 'object' &&
          'key' in entry &&
          typeof entry.key === 'string' &&
          'value' in entry
        ) {
          overrides.push({ key: entry.key, value: entry.value })
        }
      }
      continue
    }
    if (!section && rawKey === 'schema_version') continue

    const normalizedSection =
      section === 'params'
        ? ''
        : section.startsWith('params.')
          ? section.slice('params.'.length)
          : section
    const fullKey = normalizedSection
      ? `${normalizedSection}.${rawKey}`
      : rawKey.replace(/^params\./, '')
    if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
      flattenObject(parsed as Record<string, unknown>, fullKey, result)
    } else {
      result[fullKey] = parsed
    }
  }

  for (const entry of overrides) {
    if (typeof entry.key === 'string' && 'value' in entry) result[entry.key] = entry.value
  }
  return result
}

export async function readWorkspaceDiskParameters(
  workspacePath: string,
): Promise<Record<string, unknown> | null> {
  if (!workspacePath) return null
  try {
    const toml = await readOptionalProjectTextFile(
      joinLocalPath(workspacePath, 'home/params.toml'),
    )
    if (toml !== null) {
      return parseWorkspaceParamsToml(toml)
    }
    const json = await readOptionalProjectTextFile(
      joinLocalPath(workspacePath, 'home/parameters.json'),
    )
    if (json !== null) {
      const parsed = JSON.parse(json) as unknown
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const out: Record<string, unknown> = {}
        flattenObject(parsed as Record<string, unknown>, '', out)
        return out
      }
    }
  } catch {
    return null
  }
  return null
}

export async function readProjectDesignDefaults(projectRoot: string) {
  const text = await readOptionalProjectTextFile(
    joinLocalPath(projectRoot, 'ecc.toml'),
  ).catch(() => null)
  const values = text ? parseWorkspaceParamsToml(text) : {}
  return {
    top: values['design.top'] ?? values['design.top_module'],
    frequency: values['design.frequency_mhz'],
    rtl: values['design.rtl'],
    flowOverrides: workspaceFlowOverrides(values),
  }
}
