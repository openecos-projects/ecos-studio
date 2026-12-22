import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { includeCrossingTools } from './frontendResourceLocks'
import { ResourceManagerService, type ResourceRegistry } from './resourceManagerService'

const studio = 'https://release.openecos.com/tools/registry.json'
const cli = 'https://emin017.github.io/ecos-registry/tool-registry.json'
const platform =
  process.platform + '-' + (process.arch === 'x64' ? 'x86_64' : process.arch)
const previous = 'a'.repeat(64)
const published = 'b'.repeat(64)
const dirs: string[] = []

afterEach(async () => {
  await Promise.all(
    dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  )
})

function metadata(name: string, sha256: string) {
  return {
    name,
    version: 'latest',
    sha256,
    size: sha256 === previous ? 1 : 2,
    archive: name + '-latest.tar.gz',
    strip_prefix: name + '-latest',
  }
}

function registry(sha256: string) {
  return {
    schema_version: 2,
    tools: ['ecc-fe', 'ecc-fe-soc-ysyx-am', 'ecc'].map((name) => {
      const release = metadata(name, sha256)
      const prefix = release.strip_prefix
      const url =
        'https://github.com/openecos-projects/ecos-resource-assets/releases/download/' +
        prefix +
        '/' +
        prefix
      return {
        name,
        versions: [
          {
            version: 'latest',
            platforms: {
              [platform]: {
                url: url + '.tar.gz',
                metadata_url: url + '.metadata.json',
                strip_prefix: prefix,
                sha256,
                size: release.size,
              },
            },
          },
        ],
      }
    }),
  }
}

async function refresh(
  options: {
    custom?: boolean
    offline?: boolean
    mismatch?: boolean
    redirect?: boolean
  } = {},
) {
  const cacheDir = await mkdtemp(join(tmpdir(), 'frontend-locks-'))
  dirs.push(cacheDir)
  const registryUrl = options.custom ? 'https://example.test/registry.json' : studio
  const fetchImpl = vi.fn(async (url: string | URL | Request) => {
    if (url === registryUrl) return Response.json(registry(previous))
    if (url === cli) {
      if (options.offline) throw new Error('unreachable')
      const replacement = registry(published)
      if (options.redirect)
        replacement.tools[0].versions[0].platforms[platform].url =
          'https://example.test/replaced'
      return Response.json(replacement)
    }
    const name = String(url).split('/').pop()?.replace('-latest.metadata.json', '') ?? ''
    return Response.json(
      metadata(
        name,
        options.mismatch && name === 'ecc-fe-soc-ysyx-am' ? previous : published,
      ),
    )
  })
  const service = new ResourceManagerService({
    cacheDir,
    registryUrl,
    fetchImpl: fetchImpl as typeof fetch,
  })
  expect(await service.refreshRegistry()).toMatchObject({
    status: 'refreshed',
    tools_count: 3,
  })
  if (options.custom) expect(fetchImpl).toHaveBeenCalledTimes(1)
  const [cacheFile] = await readdir(cacheDir)
  const cache = JSON.parse(await readFile(join(cacheDir, cacheFile), 'utf8')) as {
    registry: ResourceRegistry
  }
  return cache.registry.tools.map((tool) => tool.versions[0].platforms[platform])
}

it('refreshes both mutable frontend locks without changing the backend', async () => {
  expect(await refresh()).toMatchObject([
    { sha256: published, size: 2 },
    { sha256: published, size: 2 },
    { sha256: previous, size: 1 },
  ])
})
it.each(['offline', 'mismatch', 'redirect'])(
  'retains the complete original snapshot on %s',
  async (reason) => {
    expect((await refresh({ [reason]: true })).map((asset) => asset.sha256)).toEqual([
      previous,
      previous,
      previous,
    ])
  },
)
it('never contacts the CLI registry for a custom registry', async () => {
  const assets = await refresh({ custom: true })
  expect(assets.map((asset) => asset.sha256)).toEqual([previous, previous, previous])
})

it('fills only missing crossing releases on supported frontend registries', () => {
  const entry = (name: string) => ({
    name,
    display_name: name,
    description: '',
    category: 'frontend',
    homepage: '',
    versions: [],
  })
  const tools = [entry('ecc-fe'), entry('yosys'), entry('clockcross')]
  const resolved = includeCrossingTools(tools, 'linux-x86_64')
  expect(resolved.map((t) => t.name)).toEqual([
    'ecc-fe',
    'yosys',
    'clockcross',
    'rtl-buddy-cdc',
  ])
  expect(resolved[2]).toBe(tools[2])
  expect(resolved[3].versions[0]).toMatchObject({
    requires: ['tool:yosys'],
    platforms: {
      'linux-x86_64': {
        sha256: expect.stringMatching(/^[a-f0-9]{64}$/),
        post_install: [],
      },
    },
  })
  expect(includeCrossingTools(tools, 'darwin-arm64')).toEqual(tools)
  expect(includeCrossingTools([tools[0]], 'linux-x86_64')).toHaveLength(1)
})
