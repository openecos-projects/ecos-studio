import { copyFlowLogText } from '@/components/flowLogCopy'

export async function copyText(text: string): Promise<boolean> {
  try {
    return (await copyFlowLogText(text, (value) => navigator.clipboard.writeText(value)))
      .ok
  } catch {
    return false
  }
}

export function downloadText(
  filename: string,
  text: string,
  contentType = 'text/plain',
): void {
  const url = URL.createObjectURL(new Blob([text], { type: contentType }))
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  anchor.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
export function exportCsv(
  name: string,
  rows: readonly (readonly (string | number | null | undefined)[])[],
) {
  downloadText(
    name,
    rows
      .map((row) =>
        row
          .map((value) => {
            const text = String(value ?? '')
            const safe =
              typeof value === 'string' && /^[=+@\-\t\r\n]/.test(text) ? "'" + text : text
            return `"${safe.replace(/"/g, '""')}"`
          })
          .join(','),
      )
      .join('\r\n'),
    'text/csv;charset=utf-8',
  )
}
