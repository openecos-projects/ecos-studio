import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtemp, mkdir, rm, writeFile, readFile, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve, delimiter } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentLaunch } from '@ecos-studio/shared'
import {
  EccMcpDiscoveryService,
  EcosAgentDiscoveryService,
} from './eccMcpDiscoveryService'

const devRoot = resolve(import.meta.dirname, '../../../../../../ecos-agent')
const probe = {
  schemaVersion: 1,
  serverName: 'ecc-mcp',
  agentVersion: '0.1.0',
  contractMajor: 1,
  contractDigest: 'a'.repeat(64),
  backendAvailable: false,
  frontendAvailable: true,
  cloudProxyAvailable: true,
  missingCapabilities: ['ecc'],
  eccVersion: null,
}

let root: string
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'studio-agent-'))
})
afterEach(async () => {
  await rm(root, { force: true, recursive: true })
})

async function fixture(name: string, output = JSON.stringify(probe)) {
  const file = join(root, name)
  await writeFile(
    file,
    `#!/bin/sh
echo "$@" >> "${root}/calls"
printf '%s' '${output}'
`,
    { mode: 0o755 },
  )
  return file
}

describe('ecos-agent discovery', () => {
  it('keeps the service alias, verifies explicit overrides and coalesces probes', async () => {
    expect(EccMcpDiscoveryService).toBe(EcosAgentDiscoveryService)
    const command = await fixture('custom agent')
    const service = new EcosAgentDiscoveryService({
      devRoot,
      env: { ECOS_AGENT_BIN: command, PATH: root },
    })
    const [status] = await Promise.all([service.getStatus(), service.getStatus()])
    expect(status).toMatchObject({
      availability: 'ready',
      command,
      launch: { command, prefixArgs: ['mcp'], source: 'override' },
      mcpSupported: true,
      localAvailable: true,
      cloudProxyAvailable: true,
      backendAvailable: false,
      frontendAvailable: true,
      agentVersion: '0.1.0',
      contractMajor: 1,
      contractDigest: probe.contractDigest,
      missingCapabilities: ['ecc'],
    })
    await service.getStatus()
    expect(await readFile(join(root, 'calls'), 'utf8')).toBe('probe --json\n')
  })
  it.each(['', 'relative', '/missing/ecos-agent'])(
    'rejects invalid override %s even with PATH available',
    async (ECOS_AGENT_BIN) => {
      await fixture('ecos-agent')
      const status = await new EcosAgentDiscoveryService({
        env: { ECOS_AGENT_BIN, PATH: root },
      }).getStatus()
      expect(status).toMatchObject({
        availability: 'error',
        detail: expect.stringContaining('ECOS_AGENT_BIN'),
        launch: null,
      })
    },
  )
  it.each([
    ['oops', 'Invalid'],
    [' '.repeat(16384), '16 KiB'],
    [JSON.stringify({ ...probe, contractMajor: 2 }), 'Unsupported contract major 2'],
    [JSON.stringify({ ...probe, serverName: 'other' }), 'Invalid'],
  ])(
    'rejects malformed, oversized or incompatible metadata (%#)',
    async (output, detail) => {
      const command = await fixture('ecos-agent', output)
      const status = await new EcosAgentDiscoveryService({
        env: { ECOS_AGENT_BIN: command },
      }).getStatus()
      expect(status).toMatchObject({
        detail: expect.stringContaining(detail),
        mcpSupported: false,
        launch: null,
      })
    },
  )
  it('prefers managed in production and PATH then direct alias before managed in development', async () => {
    const managedExecutable = vi.fn(async () => join(root, 'managed'))
    await fixture('managed')
    const path = await fixture('ecos-agent')
    await fixture('ecc-mcp')
    const env = { PATH: root }
    const status = (devRoot?: string) =>
      new EcosAgentDiscoveryService({ env, devRoot, managedExecutable }).getStatus()
    expect((await status()).launch?.source).toBe('managed')
    expect((await status(root)).launch?.source).toBe('path')
    await rm(path)
    expect((await status(root)).launch).toMatchObject({
      source: 'legacy-alias',
      prefixArgs: [],
    })
    expect(managedExecutable).toHaveBeenCalledTimes(1)
    await rm(join(root, 'ecc-mcp'))
    expect((await status(root)).launch?.source).toBe('managed')
  })
  it('never searches a project, a relative PATH entry, or a backend ECC executable', async () => {
    await fixture('ecos-agent')
    await fixture('ecc')
    const status = await new EcosAgentDiscoveryService({
      projectRoot: root,
      env: { PATH: ['.', root, ''].join(delimiter) },
    }).getStatus()
    expect(status).toMatchObject({ availability: 'missing_cli', launch: null })
    await expect(readFile(join(root, 'calls'))).rejects.toMatchObject({ code: 'ENOENT' })
  })
  it('rejects a PATH symlink into a project and an explicit ECC backend', async () => {
    const projectRoot = join(root, 'project')
    await mkdir(projectRoot)
    const target = await fixture('project/agent')
    await symlink(target, join(root, 'ecos-agent'))
    const service = new EcosAgentDiscoveryService({ projectRoot, env: { PATH: root } })
    expect((await service.getStatus()).launch).toBeNull()
    const backend = await fixture('ecc')
    const override = new EcosAgentDiscoveryService({ env: { ECOS_AGENT_BIN: backend } })
    expect((await override.getStatus()).launch).toBeNull()
    await expect(readFile(join(root, 'calls'))).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('skips a packaged archive with old Python and reports the fallback', async () => {
    const dir = join(root, 'binaries', 'ecos-agent')
    await mkdir(dir, { recursive: true })
    await writeFile(join(dir, 'ecos-agent.pyz'), '')
    await fixture('python3', '0')
    await fixture('ecos-agent')
    const status = await new EcosAgentDiscoveryService({
      resourcesPath: root,
      env: { PATH: root },
    }).getStatus()
    expect(status.launch?.source).toBe('path')
    expect(status.detail).toContain('Python 3.11')
  })
})

function handshake(launch: AgentLaunch, env: NodeJS.ProcessEnv) {
  const requests = [
    {
      method: 'initialize',
      id: 1,
      params: {
        protocolVersion: '2025-03-26',
        capabilities: {},
        clientInfo: { name: 'Studio', version: '1' },
      },
    },
    { method: 'notifications/initialized' },
    { method: 'tools/list', id: 2 },
  ]
  const child = spawnSync(launch.command, launch.prefixArgs, {
    env,
    cwd: root,
    encoding: 'utf8',
    timeout: 15000,
    input: requests.map((r) => JSON.stringify({ jsonrpc: '2.0', ...r }) + '\n').join(''),
  })
  expect(child.status).toBe(0)
  const [init, list] = child.stdout
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line).result)
  expect(init.serverInfo).toEqual({ name: 'ecc-mcp', version: '0.1.0' })
  expect(list.tools).toContainEqual(
    expect.objectContaining({ name: 'ecc_waveform_inspect' }),
  )
  expect(list.tools.length).toBeGreaterThanOrEqual(28)
}

const noBackend = { PATH: process.env.PATH, ECOS_ECC_BIN: '/missing/ecc' }
it('discovers the pinned submodule and completes a real MCP handshake without ECC', async () => {
  const status = await new EcosAgentDiscoveryService({
    devRoot,
    env: noBackend,
  }).getStatus()
  expect(status).toMatchObject({
    agentVersion: '0.1.0',
    contractMajor: 1,
    backendAvailable: false,
    cloudProxyAvailable: true,
    launch: { source: 'dev' },
  })
  handshake(status.launch!, noBackend)
}, 30000)

it('launches the real packaged zipapp after its AppImage mount disappears', async () => {
  const resourcesPath = join(root, '.mount_ECOS123')
  const target = join(resourcesPath, 'binaries', 'ecos-agent')
  execFileSync('bash', [join(devRoot, '../ecos/scripts/stage-ecos-agent.sh'), target], {
    env: noBackend,
    timeout: 30000,
  })
  const status = await new EcosAgentDiscoveryService({
    resourcesPath,
    userDataPath: join(root, 'user data'),
    env: noBackend,
  }).getStatus()
  expect(status.launch?.source).toBe('zipapp')
  await rm(resourcesPath, { recursive: true })
  handshake(status.launch!, noBackend)
}, 45000)
