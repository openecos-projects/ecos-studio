import { expect, it } from 'vitest'
import { sanitizeDiagnosticText } from './diagnosticText.ts'

it('removes local home paths, authorization headers and provider credentials from diagnostics', () => {
  const text = sanitizeDiagnosticText(
    [
      'ERROR src/gcd.sv:42',
      '/home/private/test /nfs/home/private/test file:///Users/private/doc /root/private/key ~/private',
      'C:\\Users\\private\\folder /custom/private/project %2Fhome%2Fprivate%2Fproject',
      'OPENAI_API_KEY=private x-api-key: private Authorization: Bearer private',
      '{"apiKey":"private value","deepseek_token":"private"} sk-proj-private AIzaprivate gsk_private',
    ].join('\n'),
    '/custom/private',
  )
  expect(text).toContain('ERROR src/gcd.sv:42')
  expect(text).not.toMatch(/private|Users|\/home|apiKey|API_KEY|Bearer/)
})
