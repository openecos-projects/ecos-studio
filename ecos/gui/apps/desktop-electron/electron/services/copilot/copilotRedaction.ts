const TOKEN_PATTERN = String.raw`\b(?:sk-(?:ant-)?|ecc_pat_)[A-Za-z0-9_./+=-]+|\bBearer[ \t]+[^\s"',;]+|\bx-api-key["']?\s*[:=]\s*["']?[^\s"',;}]+`

function secrets(key: string | null): RegExp {
  const literal = key?.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp(literal ? `${TOKEN_PATTERN}|${literal}` : TOKEN_PATTERN, 'gi')
}

export function redactSecrets(text: string, key: string | null): string {
  return text.replace(secrets(key), '[REDACTED]')
}

export function redactValue(value: unknown, key: string | null): unknown {
  if (typeof value === 'string') return redactSecrets(value, key)
  if (Array.isArray(value)) return value.map((part) => redactValue(part, key))
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([name, part]) => [
        redactSecrets(name, key),
        /^(?:authorization|x-api-key|api[_-]?key)$/i.test(name)
          ? '[REDACTED]'
          : redactValue(part, key),
      ]),
    )
  }
  return value
}

export class CopilotTextRedactor {
  private pending = ''
  private total = 0

  constructor(private readonly key: string | null) {}

  push(text: string): string {
    this.total += text.length
    if (this.total > 524_288) throw new Error('Copilot output exceeded the size limit.')
    this.pending += text
    // Keep incomplete words and credential headers until their values arrive.
    const tokens = [...this.pending.matchAll(/\S+/g)]
    let cut = tokens.at(-3)?.index ?? 0
    for (const match of this.pending.matchAll(secrets(this.key))) {
      if (match.index < cut && match.index + match[0].length > cut) cut = match.index
    }
    const ready = this.pending.slice(0, cut)
    this.pending = this.pending.slice(cut)
    if (this.pending.length > 65_536) {
      this.pending = ''
      throw new Error('Copilot output exceeded the streaming buffer limit.')
    }
    return redactSecrets(ready, this.key)
  }

  flush(): string {
    const text = redactSecrets(this.pending, this.key)
    this.pending = ''
    return text
  }
}
