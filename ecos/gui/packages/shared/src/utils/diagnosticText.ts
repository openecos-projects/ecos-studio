// Cover network mounts, file URLs, escaped Windows paths and provider variables.
// The main process also removes exact credential values before copying.
export function sanitizeDiagnosticText(text: string, home?: string): string {
  if (home && home !== '/') {
    text = text
      .replaceAll(home, '/home/redacted')
      .replaceAll(encodeURIComponent(home), '%2Fhome%2Fredacted')
  }
  return text
    .replace(
      /(?:file:\/\/)?(?:[a-z]:)?(?:[\\/]+[\w.-]+){0,8}[\\/]+(?:home|users)[\\/]+[^\\/\s"']+(?:[\\/][^\s"']*)?|(?:\/root|~)(?:\/[^\s"']*)?(?=\s|$|['"])/gi,
      '[HOME]',
    )
    .replace(/%2f(?:home|users|root)%2f[^\s"']+/gi, '[HOME]')
    .replace(
      /\b(?:[\w-]{0,64}(?:api[-_ ]?key|access[-_ ]?token|auth[-_ ]?token|authorization|password|secret)|[\w-]{1,64}_token|token|cookie)["']?\s*[:=]\s*(?:"[^"\r\n]*"|'[^'\r\n]*'|(?:bearer|basic)\s+\S+|[^\s,;&}\]]+)/gi,
      '[REDACTED]',
    )
    .replace(/\b(?:sk-|AIza|gsk_|hf_)[\w.-]+|\b(?:bearer|basic)\s+\S+/gi, '[REDACTED]')
}
