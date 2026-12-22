import type { ResourceRegistry } from './resourceManagerService'
import { electronLogger } from './logger'

// Same release channel used by ECC-FE's resource manager.
const CLI_REGISTRY = 'https://emin017.github.io/ecos-registry/tool-registry.json'
const PUBLISHER = 'https://github.com/openecos-projects/ecos-resource-assets/releases'
const RELEASES = PUBLISHER + '/download'
const FRONTEND_PACKAGES = new Set([
  'ecc-fe',
  'ecc-fe-soc-ysyx-am',
  'ecc-fe-cpu-rtl',
  'ecc-fe-difftest-ref',
  'ecc-fe-examples',
])

/**
 * Studio's mirror may lag the mutable ECC-FE releases. Only reconcile the
 * checksums and sizes of existing official assets, never URLs or install
 * instructions. The CLI registry and the publisher must agree on every
 * changed lock before committing the group to the newly fetched snapshot.
 */
export async function reconcileFrontendLocks(
  registry: ResourceRegistry,
  platform: string,
  fetchImpl: typeof fetch,
  parseRegistry: (value: unknown) => ResourceRegistry,
  signal?: AbortSignal,
): Promise<void> {
  const releases = registry.tools.flatMap(({ name, versions }) => {
    if (!FRONTEND_PACKAGES.has(name) || versions[0]?.version !== 'latest') return []
    const asset = versions[0].platforms[platform]
    const prefix = name + '-latest'
    const base = RELEASES + '/' + prefix + '/' + prefix
    if (
      asset?.url !== base + '.tar.gz' ||
      asset.metadata_url !== base + '.metadata.json' ||
      asset.strip_prefix !== prefix
    )
      return []
    return [{ name, asset, metadataUrl: asset.metadata_url }]
  })
  if (!releases.length) return

  const timeout = AbortSignal.timeout(8000)
  const requestSignal = signal ? AbortSignal.any([signal, timeout]) : timeout
  async function load(url: string) {
    const response = await fetchImpl(url, { signal: requestSignal })
    if (!response.ok) throw new Error('HTTP ' + response.status)
    return await response.json()
  }

  try {
    const cli = parseRegistry(await load(CLI_REGISTRY))
    const changes = await Promise.all(
      releases.map(async ({ name, asset, metadataUrl }) => {
        const version = cli.tools.find((item) => item.name === name)?.versions[0]
        const candidate = version?.platforms[platform]
        if (
          version?.version !== 'latest' ||
          candidate?.url !== asset.url ||
          candidate.metadata_url !== metadataUrl ||
          candidate.strip_prefix !== asset.strip_prefix ||
          !/^[a-f0-9]{64}$/.test(candidate.sha256) ||
          !candidate.size
        )
          throw new Error('Incompatible CLI registry entry for ' + name)
        const { sha256, size } = candidate
        if (asset.sha256 === sha256 && asset.size === size) return null

        const metadata = await load(metadataUrl)
        if (
          metadata?.name !== name ||
          metadata.version !== 'latest' ||
          metadata.archive !== name + '-latest.tar.gz' ||
          metadata.strip_prefix !== asset.strip_prefix ||
          metadata.sha256 !== sha256 ||
          metadata.size !== size
        )
          throw new Error('Unconfirmed release for ' + name)
        return { asset, sha256, size }
      }),
    )
    requestSignal.throwIfAborted()
    for (const change of changes) {
      if (change)
        Object.assign(change.asset, { sha256: change.sha256, size: change.size })
    }
  } catch (error) {
    signal?.throwIfAborted()
    electronLogger.warn(
      '[resources] Keeping Studio ECC-FE locks: %s',
      error instanceof Error ? error.message : String(error),
    )
  }
}

// The default mirror has not yet published the optional crossing tools.
// Match the versions used by ECC-FE acceptance. The standard installer still
// verifies each archive against the published release digest before extraction.
const crossingTools = [
  {
    name: 'clockcross',
    display_name: 'ClockCross',
    description: 'Clock and reset domain crossing checks for ECC-FE Review.',
    version: '0.1.0',
    sha256: 'cf2e9738ae7ef40cec9127db5ee475af3d0a101ecdc9c12cf4ec7725f51a619e',
    size: 10213231,
  },
  {
    name: 'rtl-buddy-cdc',
    display_name: 'rtl-buddy-cdc',
    description: 'Supplemental crossing checks using Yosys and SDC constraints.',
    version: '0.8.2',
    sha256: 'ff9a2d29fbe4f97e9aacb033d70eaf3c99cde71a04fab23a0250d7fac5569f6a',
    size: 17652004,
  },
]

export function includeCrossingTools(
  tools: ResourceRegistry['tools'],
  platform: string,
): ResourceRegistry['tools'] {
  const names = new Set(tools.map((tool) => tool.name))
  if (platform !== 'linux-x86_64' || !names.has('ecc-fe') || !names.has('yosys'))
    return tools
  const result = [...tools]
  for (const {
    name,
    display_name,
    description,
    version,
    sha256,
    size,
  } of crossingTools) {
    if (names.has(name)) continue
    const tag = name + '-v' + version
    const prefix = tag + '-' + platform
    result.push({
      name,
      display_name,
      description,
      category: 'frontend',
      homepage: PUBLISHER + '/tag/' + tag,
      versions: [
        {
          version,
          requires: ['tool:yosys'],
          platforms: {
            [platform]: {
              url: RELEASES + '/' + tag + '/' + prefix + '.tar.gz',
              sha256,
              size,
              strip_prefix: prefix,
              packages: [],
              supplemental_assets: [],
              post_install: [],
            },
          },
        },
      ],
    })
  }
  return result
}
