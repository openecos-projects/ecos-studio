import { delimiter, isAbsolute, join } from 'node:path'
import { DEFAULT_ICS55_DATA_VERSION } from '@ecos-studio/shared'
import { ics55DataVersion } from './ics55Pdk'
import { executable, trustedAgentPath, type discoverAgent } from './agentDiscovery'

type Found = Awaited<ReturnType<typeof discoverAgent>>

export async function isNineTrackPdk(root?: string) {
  if (!root || !isAbsolute(root)) return false
  return (await ics55DataVersion(root).catch(() => null)) === DEFAULT_ICS55_DATA_VERSION
}

// Older v1 probes omit PlaceOpt. Fall back to the Agent's trusted search path.
export async function missingAgentPrerequisites(
  found: Found,
  env: NodeJS.ProcessEnv,
  projectRoot?: string,
  pdkReady?: () => boolean | Promise<boolean>,
) {
  const probe = found?.probe
  const hints = new Set(
    probe?.missingCapabilities.map((name) => name.toLowerCase().replaceAll('_', '-')),
  )
  const path = await trustedAgentPath(env.PATH ?? '', projectRoot)
  const dirs = path.split(delimiter).filter(Boolean)
  async function available(name: string, file?: string, root?: string) {
    const program = process.platform === 'win32' ? name + '.exe' : name
    const candidates = file
      ? [file]
      : [
          ...(root ? [join(root, 'bin', program), join(root, program)] : []),
          ...dirs.map((dir) => join(dir, program)),
        ]
    for (const candidate of candidates) {
      if (isAbsolute(candidate) && (await executable(candidate, projectRoot))) return true
    }
    return false
  }
  const missing: string[] = []
  if (!found) missing.push('ecos-agent')
  const cad = env.CHIPCOMPILER_OSS_CAD_DIR
  const checks: [string, boolean | Promise<boolean>][] = [
    ['ecc', probe?.backendAvailable ?? available('ecc', env.ECOS_ECC_BIN)],
    ['yosys', available('yosys', undefined, cad)],
    [
      'ecc-placeopt',
      probe?.placeoptAvailable ??
        available(
          'ecc-placeopt',
          env.ECC_PLACEOPT_BINARY,
          env.CHIPCOMPILER_ECC_PLACEOPT_ROOT,
        ),
    ],
    [
      'kepler-formal',
      available('kepler-formal', undefined, env.CHIPCOMPILER_KEPLER_FORMAL_ROOT),
    ],
    [
      'pdk:ics55',
      ![...hints].some((name) => name.includes('pdk') || name.includes('ics55')) &&
        (pdkReady ? pdkReady() : isNineTrackPdk(env.ECC_PDK_ROOT)),
    ],
    [
      'ecc-fe',
      probe?.frontendAvailable ??
        available(
          'ecc-fe',
          env.ECOS_FE_CLI,
          env.ECOS_FE_COMPILER_ROOT ?? env.CHIPCOMPILER_ECC_FE_ROOT,
        ),
    ],
    ['slang', available('slang', env.ECOS_SLANG, cad)],
    ['verilator', available('verilator', env.ECOS_VERILATOR, cad)],
  ]
  for (const [id, check] of checks) {
    if (!(await check) || hints.has(id) || hints.has('tool:' + id)) missing.push(id)
  }
  return missing
}
