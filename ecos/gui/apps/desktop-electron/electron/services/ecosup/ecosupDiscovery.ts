import { spawn } from 'node:child_process'
import { constants, accessSync, realpathSync, statSync } from 'node:fs'
import { readFile, readdir, realpath, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { delimiter, isAbsolute, join, sep } from 'node:path'
import {
  EXPECTED_ECC_BUNDLE_VERSION,
  EXPECTED_ECC_COMMIT,
  type PdkTier,
  type EcosupMigrationHint,
} from '@ecos-studio/shared'
import { checkCompatibility, runSelfCheck, type CliSpawnLike } from '../cliSelfCheck'
import { isBindingId, readActiveBindingId, readProfileReceipt } from './ecosupProfile'
import { temporaryMount } from './paths'
import type { EcosupClient } from './ecosupClient'

export interface EcosupBoundTool {
  name: string
  version: string
  path: string
  executable?: string
  sha256: string
  size?: number
}

export interface Binding {
  bindingId?: string
  bin: string
  env: NodeJS.ProcessEnv
  tools?: Record<string, EcosupBoundTool>
  tier?: PdkTier
  ccs?: boolean
  ccsList?: string[]
  withAgent?: boolean
  withCpuSim?: boolean
  eccOnly?: boolean
  ownership?: EcosupMigrationHint['ownership']
  viewDigest?: string
}
export function findEngine(env: NodeJS.ProcessEnv, resources?: string) {
  const paths = env.ECOSUP_BIN
    ? [env.ECOSUP_BIN]
    : [
        ...(resources ? [join(resources, 'binaries/ecosup')] : []),
        join(env.HOME || homedir(), '.local/bin/ecosup'),
        ...(env.PATH || '')
          .split(delimiter)
          .filter(isAbsolute)
          .map((path) => join(path, 'ecosup')),
      ]
  for (const path of paths) {
    try {
      if (!isAbsolute(path)) continue
      const command = realpathSync(path)
      accessSync(command, constants.X_OK)
      if (statSync(command).isFile()) return command
    } catch {
      continue
    }
  }
  return null
}

function executable(root: string, name = 'ecc') {
  for (const bin of [root, join(root, 'bin'), join(root, name)]) {
    try {
      const file = realpathSync(join(bin, name))
      accessSync(file, constants.X_OK)
      if (file.startsWith(realpathSync(root) + sep) && statSync(file).isFile()) return bin
    } catch {
      continue
    }
  }
  throw new Error('Missing executable ' + name)
}

const json = async (path: string) => JSON.parse(await readFile(path, 'utf8'))

// Receipt fields are hints only. Ignore install_prefix (a mutable global shim)
// and refuse paths outside the conventional versioned installation.
export async function legacyBinding(
  env: NodeJS.ProcessEnv,
): Promise<Binding | undefined> {
  const home = env.HOME || homedir()
  const receipt = join(
    env.XDG_CONFIG_HOME || join(home, '.config'),
    'ecc/ecc-receipt.json',
  )
  try {
    const hint = await json(receipt)
    const data = await realpath(
      join(env.XDG_DATA_HOME || join(home, '.local/share'), 'ecc'),
    )
    if (
      hint.provider?.name !== 'ecos-release' ||
      hint.provider.format !== 1 ||
      hint.version !== EXPECTED_ECC_BUNDLE_VERSION ||
      !isAbsolute(hint.data_root) ||
      (await realpath(hint.data_root)) !== data ||
      temporaryMount(data)
    )
      return
    const root = join(data, 'v' + hint.version)
    if (
      (await realpath(root)) !== root ||
      !(await stat(join(root, '_internal'))).isDirectory()
    )
      return
    const bin = executable(root)
    const vars: NodeJS.ProcessEnv = {}
    if (hint.pdk_root) {
      const pdk = await realpath(hint.pdk_root)
      if (!pdk.startsWith(data + '/pdks/')) return
      vars.ECC_PDK_ROOT = vars.CHIPCOMPILER_ICS55_PDK_ROOT = pdk
    }
    const check = await runSelfCheck(
      spawn as unknown as CliSpawnLike,
      join(bin, 'ecc'),
      { ...env, ...vars },
      30000,
      hint.version,
    )
    if (check.ok) return { bin, env: vars }
  } catch {
    return
  }
}

export function tierName(profile: unknown): PdkTier | undefined {
  return (['lite', 'standard', 'full'] as const).find(
    (name) => profile === 'ics55-9t-' + name,
  )
}

export async function readVerifiedSnapshotIdentity(
  client: EcosupClient,
  data: string,
  digest: string,
  signal?: AbortSignal,
) {
  if (!/^[a-f0-9]{64}$/.test(digest)) throw new Error('Invalid snapshot digest')
  const file = join(data, 'snapshots', digest + '.json')
  const contents = await readFile(file, 'utf8')
  const proof = await client.run(['--offline', 'verify-manifest', file], () => {}, signal)
  if (contents !== (await readFile(file, 'utf8')))
    throw new Error('Snapshot changed during verification')
  const snapshot = JSON.parse(contents)
  if (!('digest' in proof) || proof.digest !== digest || snapshot.kind !== 'snapshot')
    throw new Error('Snapshot identity mismatch')
  return snapshot.payload
}

export function assertStudioCompatibility(
  payload: Awaited<ReturnType<typeof readVerifiedSnapshotIdentity>>,
) {
  const { compatibility: c, components } = payload
  checkCompatibility(
    {
      schema_version: 2,
      cli_protocol_version: c.cli_protocol_version,
      workspace_schema_version: c.workspace_schema_version,
      pdk_schema: c.pdk_schema,
      version: c.ecc_version,
      commit: c.ecc_commit,
      supported_pdk_profiles: c.pdk_supported_profiles,
    },
    EXPECTED_ECC_BUNDLE_VERSION,
  )
  if (
    (payload.release_tag !== undefined &&
      payload.release_tag !== 'v' + EXPECTED_ECC_BUNDLE_VERSION) ||
    components.ecc.commit !== EXPECTED_ECC_COMMIT
  )
    throw new Error('Incompatible ECC snapshot')
}

export async function verifiedSnapshot(
  client: EcosupClient,
  data: string,
  digest: string,
  signal?: AbortSignal,
) {
  const payload = await readVerifiedSnapshotIdentity(client, data, digest, signal)
  assertStudioCompatibility(payload)
  return payload
}

type Active = Awaited<ReturnType<EcosupClient['run']>> & {
  binding?: unknown
  ownership?: unknown
  with_agent?: unknown
  with_cpu_sim?: unknown
  ccs?: unknown
  ecc_only?: unknown
}

// Some protocol v1 commands return only the PDK summary. Use the active
// pointer as a selection hint, never as authority for executable paths.
export async function activeProfile(
  state: string,
  profile: 'studio' | 'cli',
  result: Active,
): Promise<Active> {
  async function pointer(name: 'cli' | 'studio') {
    const record = await readProfileReceipt(state, name)
    if (
      !record ||
      record.snapshot_digest !== result.snapshot_digest ||
      (name === profile && record.profile !== result.profile)
    )
      return
    return record
  }
  const binding = isBindingId(result.binding)
    ? result.binding
    : await readActiveBindingId(state, profile)
  const active = await pointer(profile)
  const trees = { ...active?.trees, ...result.trees }
  const env = { ...result.env }
  // A CLI install may add Agent after the Studio PDK was selected. Reuse
  // only tools from this exact signed snapshot, never the CLI PDK or PATH.
  if (profile === 'studio' && !trees['ecos-agent'] && !env.ECOS_AGENT_BIN) {
    const cli = await pointer('cli')
    if (cli?.trees?.['ecos-agent']) {
      for (const id of ['ecos-agent', 'ecc-fe', 'slang', 'verilator'])
        trees[id] ??= cli.trees[id]
    }
  }
  return { ccs: active?.ccs, ecc_only: active?.ecc_only, ...result, binding, trees, env }
}

async function riscvCompiler(root: string, preferred?: string) {
  const bin = join(root, 'bin')
  const canonical = await realpath(root)
  const names = (await readdir(bin)).sort()
  let fallback: string | undefined
  for (const name of names) {
    const prefix = /^(riscv(?:32|64)?-[\w-]+-)gcc$/.exec(name)?.[1]
    if (!prefix) continue
    const path = join(bin, name)
    try {
      const file = await realpath(path)
      if (!file.startsWith(canonical + sep) || !(await stat(file)).isFile()) continue
      accessSync(file, constants.X_OK)
    } catch {
      continue
    }
    if (prefix === preferred) return path
    fallback ??= path
  }
  return fallback
}

export async function managedBinding(
  client: EcosupClient,
  data: string,
  result: Active,
): Promise<Binding> {
  const bindingId = result.binding
  if (bindingId !== undefined && !isBindingId(bindingId))
    throw new Error('Invalid Studio binding')
  const digest = result.snapshot_digest
  if (!digest || result.profile !== 'studio-' + EXPECTED_ECC_BUNDLE_VERSION)
    throw new Error('Invalid Studio profile')
  const snapshot = await verifiedSnapshot(client, data, digest)
  const env: NodeJS.ProcessEnv = {
    ECOS_PROFILE: result.profile,
    ECOS_SNAPSHOT_DIGEST: digest,
  }
  let bin = ''
  const tools: Record<string, EcosupBoundTool> = {}
  const dataReal = await realpath(data)
  async function verifyTree(id: string) {
    const selected = result.trees?.[id]
    const component = snapshot.components[id]
    const hash = component?.tree_sha256
    if (!/^[a-f0-9]{64}$/.test(hash)) throw new Error('Missing snapshot component ' + id)
    const root = join(data, 'trees', hash)
    if (selected && selected !== hash && selected !== root)
      throw new Error('Incorrect tree for ' + id)
    const marker = await json(join(root, '.ecos-complete.json'))
    if (
      temporaryMount(root) ||
      (await realpath(root)) !== join(dataReal, 'trees', hash) ||
      marker.tree_sha256 !== hash ||
      (marker.component_id !== undefined && marker.component_id !== id) ||
      marker.schema_version !== 1 ||
      marker.ownership !== 'managed'
    )
      throw new Error('Incomplete ' + id)
    const version =
      typeof component?.version === 'string' && component.version
        ? component.version
        : id === 'ecc'
          ? EXPECTED_ECC_BUNDLE_VERSION
          : 'ecosup'
    const sha256 =
      typeof component?.archive_sha256 === 'string' &&
      /^[a-f0-9]{64}$/i.test(component.archive_sha256)
        ? component.archive_sha256.toLowerCase()
        : hash
    const size =
      typeof component?.size === 'number' && component.size > 0
        ? component.size
        : undefined
    return { root, version, sha256, size }
  }
  for (const [id, key] of Object.entries({
    ecc: '',
    yosys: 'CHIPCOMPILER_OSS_CAD_DIR',
    'ecc-placeopt': 'CHIPCOMPILER_ECC_PLACEOPT_ROOT',
    'kepler-formal': 'CHIPCOMPILER_KEPLER_FORMAL_ROOT',
    'ecc-fe': 'ECOS_FE_CLI',
    slang: 'ECOS_SLANG',
    verilator: 'ECOS_VERILATOR',
    'ecos-agent': 'ECOS_AGENT_BIN',
  })) {
    const selected = result.trees?.[id]
    const binary = id === 'ecc-placeopt' && result.env?.ECC_PLACEOPT_BINARY
    if (key && !selected && !result.env?.[key] && !binary) continue
    const { root, version, sha256, size } = await verifyTree(id)
    if (id === 'ecc') {
      bin = executable(root)
      tools[id] = {
        name: id,
        version,
        path: root,
        executable: join(bin, 'ecc'),
        sha256,
        size,
      }
      continue
    }
    const value = key.startsWith('CHIPCOMPILER_') ? root : join(executable(root, id), id)
    if (result.env?.[key] && result.env[key] !== value)
      throw new Error('Incorrect ' + key)
    if (binary) {
      if (binary !== join(root, 'bin', id) || binary !== join(executable(root, id), id))
        throw new Error('Incorrect ECC_PLACEOPT_BINARY')
      env.ECC_PLACEOPT_BINARY = binary
    }
    env[key] = value
    tools[id] = {
      name: id,
      version,
      path: root,
      ...(key.startsWith('CHIPCOMPILER_') ? {} : { executable: value }),
      sha256,
      size,
    }
    if (id === 'ecc-fe') env.ECOS_FE_COMPILER_ROOT = env.CHIPCOMPILER_ECC_FE_ROOT = root
    if (id === 'verilator') {
      const share = join(root, 'share/verilator')
      if (result.env?.VERILATOR_ROOT && result.env.VERILATOR_ROOT !== share)
        throw new Error('Incorrect VERILATOR_ROOT')
      env.VERILATOR_ROOT = share
    }
  }
  const resourceRoots: string[] = []
  for (const id of [
    'riscv-toolchain',
    'ecc-fe-cpu-rtl',
    'ecc-fe-soc-ysyx-am',
    'ecc-fe-difftest-ref',
    'ecc-fe-examples',
  ]) {
    if (!result.trees?.[id]) continue
    const { root, version, sha256, size } = await verifyTree(id)
    tools[id] = { name: id, version, path: root, sha256, size }
    if (id === 'riscv-toolchain') {
      const prefix = result.env?.RISCV_PREFIX
      const compiler = await riscvCompiler(root, prefix)
      if (compiler) tools[id].executable = compiler
      if (
        prefix &&
        compiler === join(root, 'bin', prefix + 'gcc') &&
        !prefix.includes('/')
      )
        env.RISCV_PREFIX = prefix
      for (const key of ['RISCV', 'RISCV_TOOLCHAIN'])
        if (result.env?.[key] === root) env[key] = root
    } else {
      resourceRoots.push(root)
      if (id === 'ecc-fe-soc-ysyx-am' && result.env?.ECOS_FE_SOC_ROOT === root)
        env.ECOS_FE_SOC_ROOT = root
    }
  }
  if (
    resourceRoots.length &&
    result.env?.ECOS_FE_RESOURCE_ROOTS === resourceRoots.join(delimiter)
  )
    env.ECOS_FE_RESOURCE_ROOTS = result.env.ECOS_FE_RESOURCE_ROOTS
  if (
    (result.pdk_profile || result.pdk_root) &&
    (!tierName(result.pdk_profile) || !result.pdk_root)
  )
    throw new Error('Incomplete Studio PDK binding')
  const ownership =
    'ownership' in result &&
    (result.ownership === 'imported' || result.ownership === 'shared-readonly')
      ? result.ownership
      : 'managed'
  let viewDigest: string | undefined
  if (result.pdk_root) {
    const pdk = result.pdk_root
    const canonical = await realpath(pdk)
    if (
      !isAbsolute(pdk) ||
      temporaryMount(pdk) ||
      temporaryMount(canonical) ||
      !(await stat(pdk)).isDirectory()
    )
      throw new Error('Invalid PDK root')
    if (ownership === 'managed') {
      const view = await json(join(pdk, '.ecos-view.json'))
      if (
        view.schema_version !== 1 ||
        view.kind !== 'pdk' ||
        view.pdk_profile !== result.pdk_profile ||
        !/^[a-f0-9]{64}$/.test(view.view_sha256) ||
        canonical !== join(await realpath(data), 'views/pdk', view.view_sha256)
      )
        throw new Error('Incomplete managed PDK view')
      viewDigest = view.view_sha256
    }
    env.ECC_PDK_ROOT = env.CHIPCOMPILER_ICS55_PDK_ROOT = pdk
  }
  const ccsList =
    'ccs' in result && Array.isArray(result.ccs)
      ? result.ccs.filter((item): item is string => typeof item === 'string')
      : []
  env.ECOS_ECC_BIN = join(bin, 'ecc')
  return {
    bindingId,
    bin,
    env,
    tools,
    tier: tierName(result.pdk_profile),
    ccs: ccsList.length > 0,
    ccsList,
    ownership,
    viewDigest,
    withAgent: !!tools['ecos-agent'],
    withCpuSim: !!tools['riscv-toolchain'] || !!tools['ecc-fe-cpu-rtl'],
    eccOnly:
      'ecc_only' in result && typeof result.ecc_only === 'boolean'
        ? result.ecc_only
        : !result.pdk_root,
  }
}
