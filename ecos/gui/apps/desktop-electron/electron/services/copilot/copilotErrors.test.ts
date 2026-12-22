import { expect, it } from 'vitest'
import { copilotFailure } from './copilotErrors'

it.each([
  ['Copilot reached the tool round limit.', 'tool round limit'],
  ['tool_policy_denied', 'permissions'],
  ['Tool calling disabled.', 'permissions'],
  ['Tool permission denied.', 'permissions'],
  ['Candidate adoption requires workspace-write policy.', 'permissions'],
  ['ECC MCP did not reply within 60 seconds.', 'timed out'],
  ['The operation timed out.', 'timed out'],
])('reports %s without exposing raw provider details', (raw, expected) => {
  const { message } = copilotFailure(new Error(raw + ' sensitive'), null, true)
  expect(message).toContain(expected)
  expect(message).not.toContain('sensitive')
  expect(message).not.toContain('connection')
})
