import { realpath, stat } from 'node:fs/promises'
import { isAbsolute, join, resolve } from 'node:path'
import { parse } from 'smol-toml'
import {
  DEFAULT_ICS55_FAMILY_ID,
  type EccEngineeringSnapshot,
  rtl2gdsRangeIncludesEmir,
} from '@ecos-studio/shared'
import { isIcs55Family } from '../ics55Pdk'
import { isPathWithinRoot } from '../pathScope'
import { missing, readSourceText, withSourceDirectory } from '../studioSourcesJail'
import type { EccCliProcess } from './cliProcess'
import { readProjectManifest } from './persistedState'

const parameter = 'emir.technology_file_path'
const prefix = parameter + '='

interface CreationOptions {
  family?: string
  pdkRoot?: string
  fallbackPdkRoot?: string
  preset?: string
  from?: string
  to?: string
}

export function includesEmir({ family, preset, from, to }: CreationOptions): boolean {
  return (
    (!family || isIcs55Family(family)) &&
    (!preset || preset === 'rtl2gds') &&
    rtl2gdsRangeIncludesEmir(from, to)
  )
}

function replaceable(value: unknown): boolean {
  // Match ECC #702's workspace copy, never an explicitly selected test fixture.
  return (
    value == null ||
    (typeof value === 'string' &&
      (!value.trim() || /(?:^|[/\\])config[/\\]ics55_synthetic\.tech$/.test(value)))
  )
}

function table(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

function configured(params: Record<string, unknown>): unknown {
  return (
    params[parameter] ??
    table(params.emir).technology_file_path ??
    table(table(params.config_overrides).emir).technology_file_path
  )
}

async function projectConfig(root: string) {
  return withSourceDirectory(root, async (directory, verify) => {
    const file = await readSourceText(join(directory, 'ecc.toml'), 1024 * 1024, verify)
    return parse(file.content)
  }).catch((error) => {
    if (missing(error)) return {}
    throw error
  })
}

async function technologyPath(root: string): Promise<string | undefined> {
  try {
    const canonical = await realpath(root)
    const path = join(canonical, 'techfile', 'tech', 'ICsprout55_TYP.tech')
    const target = await realpath(path)
    if (isPathWithinRoot(target, canonical) && (await stat(target)).isFile()) return path
  } catch {
    // Missing or inaccessible PDK data is handled by ECC's preflight.
  }
}

export function withoutLegacyEmir(sets: readonly string[]) {
  return sets.filter(
    (set) => !set.startsWith(prefix) || !replaceable(set.slice(prefix.length)),
  )
}

/** Supply a workspace override only. ECC owns project defaults and all file writes. */
export async function workspaceEmirSettings(
  projectRoot: string,
  sets: readonly string[],
  options: CreationOptions = {},
): Promise<readonly string[]> {
  if (!includesEmir(options)) return sets

  const remaining = withoutLegacyEmir(sets)
  if (remaining.some((set) => set.startsWith(prefix))) return remaining
  try {
    const doc = table(await projectConfig(projectRoot))
    const flow = table(doc.flow)
    const pdk = table(doc.pdk)
    const base = (
      await readProjectManifest(projectRoot).catch((error) => {
        if (missing(error)) return null
        throw error
      })
    )?.base_design
    const family =
      options.family ??
      pdk.name ??
      base?.pdk ??
      base?.pdk_requirement?.familyId ??
      DEFAULT_ICS55_FAMILY_ID
    if (
      !isIcs55Family(family) ||
      (!options.preset && flow.preset && flow.preset !== 'rtl2gds') ||
      (Array.isArray(flow.skip_steps) && flow.skip_steps.includes('emir'))
    )
      return sets

    if (
      !replaceable(configured(table(doc.params))) ||
      !replaceable(configured(table(base?.parameters)))
    )
      return remaining

    const selected = options.pdkRoot ?? pdk.root ?? base?.pdk_root
    const raw = selected || options.fallbackPdkRoot
    if (typeof raw !== 'string' || !raw.trim()) return remaining
    const path = await technologyPath(resolve(projectRoot, raw))
    return path ? [...remaining, prefix + path] : remaining
  } catch {
    // Do not shadow an override if the project settings cannot be inspected.
    return remaining
  }
}

/** ECC forks inherit the source instead of accepting creation-time --set flags.
 * Only configure an unrun EMIR step on the verified first revision of the child. */
export async function applyForkEmir(
  cli: Pick<EccCliProcess, 'run'>,
  projectRoot: string,
  snapshot: EccEngineeringSnapshot,
  commandId: string,
): Promise<boolean> {
  const steps = snapshot.flow?.steps
  const spec = snapshot.workspaceSpec
  const root = table(snapshot.workspaceBindings?.pdk).root
  if (
    snapshot.workspaceRevision !== 1 ||
    snapshot.cause !== 'workspace.derived' ||
    !Array.isArray(steps) ||
    !steps.some((step) => step?.name === 'emir' && step.state === 'Unstart') ||
    !isIcs55Family(table(spec?.pdk).familyId) ||
    typeof root !== 'string' ||
    !isAbsolute(root) ||
    !replaceable(configured(table(spec?.parameters))) ||
    !replaceable(configured(table(snapshot.parameters)))
  )
    return false

  const path = await technologyPath(root)
  if (!path) return false
  await cli.run(
    [
      'param',
      'apply',
      '--project',
      projectRoot,
      '--workspace',
      snapshot.workspaceId,
      '--expected-revision',
      '1',
      '--command-id',
      commandId + '-emir',
      '--no-wait',
      '--set',
      prefix + path,
    ],
    { cwd: projectRoot },
  )
  return true
}
