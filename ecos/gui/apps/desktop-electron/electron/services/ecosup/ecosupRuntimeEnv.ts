import { basename, delimiter, dirname, join } from 'node:path'
import type { DesignTool } from '@ecos-studio/shared'
import type { Binding } from './ecosupDiscovery'

const backendKeys = [
  'ECOS_ECC_BIN',
  'ECC_PDK_ROOT',
  'CHIPCOMPILER_ICS55_PDK_ROOT',
  'CHIPCOMPILER_ECC_PLACEOPT_ROOT',
  'ECC_PLACEOPT_BINARY',
  'CHIPCOMPILER_KEPLER_FORMAL_ROOT',
  'ECOS_PROFILE',
  'ECOS_SNAPSHOT_DIGEST',
]
const compilerKeys = ['ECOS_FE_CLI', 'ECOS_FE_COMPILER_ROOT', 'CHIPCOMPILER_ECC_FE_ROOT']
const frontendKeys = [
  'ECOS_AGENT_BIN',
  'ECOS_SLANG',
  'ECOS_VERILATOR',
  'VERILATOR_ROOT',
  'CHIPCOMPILER_OSS_CAD_DIR',
]

export function applyEcosupBindingEnv(
  baseEnv: NodeJS.ProcessEnv,
  binding: Binding | undefined,
  designTool: DesignTool,
): NodeJS.ProcessEnv {
  const env = { ...baseEnv }
  if (!binding) return env
  const { tools = {}, env: verified } = binding
  const dev = env.ECOS_FE_DEV_ROOT?.trim()
  const keys = [...frontendKeys]
  if (!dev) keys.push(...compilerKeys)
  if (designTool === 'backend') {
    keys.push(...backendKeys)
    if (verified.CHIPCOMPILER_ECC_PLACEOPT_ROOT) delete env.ECC_PLACEOPT_BINARY
  } else for (const key of backendKeys) delete env[key]
  for (const key of keys) {
    if (verified[key]) env[key] = verified[key]
  }
  if (dev) {
    if (env.ECOS_FE_COMPILER_ROOT !== dev) delete env.ECOS_FE_CLI
    env.ECOS_FE_COMPILER_ROOT = env.CHIPCOMPILER_ECC_FE_ROOT = dev
    delete env.ECOS_FE_RUNTIME_SHA256
  } else if (designTool === 'frontend' && tools['ecc-fe']) {
    env.ECOS_FE_RUNTIME_SHA256 = tools['ecc-fe'].sha256
  }

  const dirs = [
    dev ? undefined : verified.ECOS_FE_CLI,
    verified.ECOS_SLANG,
    verified.ECOS_VERILATOR,
  ].flatMap((file) => (file ? [dirname(file)] : []))
  if (dev) dirs.unshift(join(dev, 'bin'))
  if (verified.CHIPCOMPILER_OSS_CAD_DIR) {
    env.ECOS_ELECTRON_OSS_CAD_DIR = verified.CHIPCOMPILER_OSS_CAD_DIR
    dirs.push(join(verified.CHIPCOMPILER_OSS_CAD_DIR, 'bin'))
  }
  const riscv = tools['riscv-toolchain']
  if (riscv) {
    env.RISCV = verified.RISCV ?? riscv.path
    env.RISCV_TOOLCHAIN = verified.RISCV_TOOLCHAIN ?? riscv.path
    env.RISCV_PREFIX =
      verified.RISCV_PREFIX ??
      basename(riscv.executable ?? '').match(/^(riscv(?:32|64)?-[\w-]+-)gcc$/)?.[1] ??
      'riscv64-unknown-elf-'
    dirs.push(join(riscv.path, 'bin'))
  }
  const roots = [
    'ecc-fe-cpu-rtl',
    'ecc-fe-soc-ysyx-am',
    'ecc-fe-difftest-ref',
    'ecc-fe-examples',
  ].flatMap((id) => (tools[id] ? [tools[id].path] : []))
  if (roots.length) {
    env.ECOS_FE_RESOURCE_ROOTS = verified.ECOS_FE_RESOURCE_ROOTS ?? roots.join(delimiter)
    if (designTool === 'frontend') {
      const hashes = new Map(Object.values(tools).map((tool) => [tool.path, tool.sha256]))
      env.ECOS_FE_RESOURCE_SHA256S = env.ECOS_FE_RESOURCE_ROOTS.split(delimiter)
        .map((root) => hashes.get(root) ?? '')
        .join(',')
    }
  }
  if (tools['ecc-fe-soc-ysyx-am'])
    env.ECOS_FE_SOC_ROOT = verified.ECOS_FE_SOC_ROOT ?? tools['ecc-fe-soc-ysyx-am'].path
  if (dirs.length)
    env.PATH = [...new Set([...dirs, ...(env.PATH?.split(delimiter) ?? [])])].join(
      delimiter,
    )
  return env
}
