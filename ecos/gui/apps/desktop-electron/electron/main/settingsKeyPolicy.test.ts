import { describe, expect, it } from 'vitest'
import { assertRendererSettingKeyAllowed } from './settingsKeyPolicy'

describe('renderer settings policy', () => {
  it.each([
    'ui.zoomFactor',
    'current_project_path',
    'recent_projects',
    'project_history',
    'x'.repeat(256),
  ])('allows %s', (key) => expect(assertRendererSettingKeyAllowed(key)).toBe(key))

  it.each([
    'copilot.config',
    ' CoPilot.other ',
    'Agent.modelProfiles',
    'Secret.x',
    'SECRETS.x',
    'aUtH.x',
    'token.x',
    'tokens.x',
    'ecc.x',
    'cli.x',
    'Runtime.x',
    'pdk.x',
    'mpc.x',
    'security.x',
    'ui.AgentApiKey',
    'ui.sharedSecret',
    'ui.myToken',
    '__proto__',
    'constructor',
  ])('denies %s', (key) => {
    expect(() => assertRendererSettingKeyAllowed(key)).toThrow('denied')
  })

  it.each([
    null,
    undefined,
    42,
    {},
    '',
    '   ',
    'abc\0',
    'abc\n',
    'abc\x85',
    'x'.repeat(257),
  ])('rejects malformed settings keys', (key) =>
    expect(() => assertRendererSettingKeyAllowed(key)).toThrow('Invalid'),
  )
})
