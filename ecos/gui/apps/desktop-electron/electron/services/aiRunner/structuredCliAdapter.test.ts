import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { StructuredCliAdapter } from './structuredCliAdapter'

let root: string
const cli = new StructuredCliAdapter()
const request = {
  tool: 'codex',
  egressPolicy: 'external_allowed',
  prompt: 'do this sk-token-123',
  validate: (v: unknown) => {
    if (JSON.stringify(v) !== '{"ok":true}') throw Error('invalid')
    return true
  },
} as const
function script(body: string) {
  for (const tool of ['codex', 'claude'])
    writeFileSync(
      join(root, tool),
      '#!/bin/sh\necho "$@" >> ' + root + '/args\ncat >> ' + root + '/input\n' + body,
      { mode: 0o700 },
    )
}
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'cli-test-'))
  vi.stubEnv('PATH', root + ':/usr/bin:/bin')
  script(`echo '{"ok":true}'`)
})
afterEach(() => {
  vi.unstubAllEnvs()
  rmSync(root, { recursive: true, force: true })
})
it.each(['intranet_only', 'local_only'] as const)(
  'never spawns under %s',
  async (egressPolicy) => {
    await expect(cli.run({ ...request, egressPolicy })).rejects.toThrow('egress')
    expect(existsSync(join(root, 'args'))).toBe(false)
  },
)
it.each(['claude', 'codex'] as const)(
  'isolates %s and sends only redacted stdin',
  async (tool) => {
    expect(await cli.run({ ...request, tool })).toBe(true)
    const args = readFileSync(join(root, 'args'), 'utf8')
    expect(args).not.toMatch(/do this|sk-token/)
    expect(args).toContain(tool === 'codex' ? '--sandbox read-only' : '--tools')
    expect(args).toContain(tool === 'codex' ? 'mcp_servers={}' : '--strict-mcp-config')
    expect(readFileSync(join(root, 'input'), 'utf8')).toBe('do this [REDACTED]')
  },
)
it('allows one schema retry', async () => {
  script('echo invalid')
  await expect(cli.run(request)).rejects.toThrow('Invalid structured')
  expect(readFileSync(join(root, 'args'), 'utf8').trim().split('\n')).toHaveLength(2)
})
it('kills an unresponsive process group', async () => {
  script("trap '' TERM\nsleep 30")
  await expect(cli.run({ ...request, timeoutMs: 80 })).rejects.toThrow('timed out')
})
it('blocks leaked secrets in responses', async () => {
  script(`echo '{"key":"sk-leaked"}'`)
  await expect(cli.run(request)).rejects.toThrow('Unsafe')
})
it('bounds aggregate stdout and stderr', async () => {
  script('head -c 300000 /dev/zero >&2')
  await expect(cli.run(request)).rejects.toThrow('exceeded limit')
})
