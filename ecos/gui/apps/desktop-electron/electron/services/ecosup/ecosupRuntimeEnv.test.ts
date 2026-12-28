import { delimiter } from 'node:path'
import { expect, it } from 'vitest'
import { applyEcosupBindingEnv } from './ecosupRuntimeEnv'
import type { Binding } from './ecosupDiscovery'

const binding: Binding = {
  bin: '/ecc',
  env: {
    ECOS_ECC_BIN: '/ecc/ecc',
    ECOS_AGENT_BIN: '/agent',
    ECOS_PROFILE: 'studio',
    ECOS_SNAPSHOT_DIGEST: 'd',
    ECC_PDK_ROOT: '/pdk',
    CHIPCOMPILER_ICS55_PDK_ROOT: '/pdk',
    CHIPCOMPILER_ECC_PLACEOPT_ROOT: '/ecc-placeopt',
    ECC_PLACEOPT_BINARY: '/ecc-placeopt/bin/ecc-placeopt',
    CHIPCOMPILER_KEPLER_FORMAL_ROOT: '/kepler',
    ECOS_FE_CLI: '/fe/bin/ecc-fe',
    ECOS_FE_COMPILER_ROOT: '/fe',
    CHIPCOMPILER_ECC_FE_ROOT: '/fe',
    ECOS_SLANG: '/slang/bin/slang',
    ECOS_VERILATOR: '/verilator/bin/verilator',
    VERILATOR_ROOT: '/verilator/share/verilator',
    CHIPCOMPILER_OSS_CAD_DIR: '/yosys',
    PYTHONPATH: '/backend',
    PATH: '/unsafe',
  },
  tools: Object.fromEntries(
    [
      'ecc-fe',
      'yosys',
      'riscv-toolchain',
      'ecc-fe-cpu-rtl',
      'ecc-fe-soc-ysyx-am',
      'ecc-fe-difftest-ref',
      'ecc-fe-examples',
    ].map((name) => [name, { name, path: '/' + name, version: '1', sha256: 'abc' }]),
  ),
}

it('scopes the verified compiler and CPU resources to frontend without backend env', () => {
  const base = { PATH: '/usr/bin', ECOS_FE_CLI: '/legacy', ECOS_ECC_BIN: '/old' }
  const env = applyEcosupBindingEnv(base, binding, 'frontend')
  expect(env).toMatchObject({
    ECOS_FE_CLI: '/fe/bin/ecc-fe',
    ECOS_FE_COMPILER_ROOT: '/fe',
    CHIPCOMPILER_ECC_FE_ROOT: '/fe',
    ECOS_SLANG: '/slang/bin/slang',
    ECOS_VERILATOR: '/verilator/bin/verilator',
    VERILATOR_ROOT: '/verilator/share/verilator',
    CHIPCOMPILER_OSS_CAD_DIR: '/yosys',
    ECOS_AGENT_BIN: '/agent',
    RISCV: '/riscv-toolchain',
    RISCV_TOOLCHAIN: '/riscv-toolchain',
    RISCV_PREFIX: 'riscv64-unknown-elf-',
    ECOS_FE_SOC_ROOT: '/ecc-fe-soc-ysyx-am',
    ECOS_FE_RESOURCE_SHA256S: 'abc,abc,abc,abc',
    ECOS_FE_RUNTIME_SHA256: 'abc',
    ECOS_FE_RESOURCE_ROOTS: [
      '/ecc-fe-cpu-rtl',
      '/ecc-fe-soc-ysyx-am',
      '/ecc-fe-difftest-ref',
      '/ecc-fe-examples',
    ].join(delimiter),
  })
  expect(env.PATH?.split(delimiter)).toEqual([
    '/fe/bin',
    '/slang/bin',
    '/verilator/bin',
    '/yosys/bin',
    '/riscv-toolchain/bin',
    '/usr/bin',
  ])
  for (const key of [
    'ECOS_ECC_BIN',
    'ECC_PDK_ROOT',
    'CHIPCOMPILER_ECC_PLACEOPT_ROOT',
    'ECC_PLACEOPT_BINARY',
    'ECOS_PROFILE',
    'PYTHONPATH',
  ])
    expect(env[key]).toBeUndefined()
  expect(base.ECOS_FE_CLI).toBe('/legacy')
})
it('keeps a dev compiler override and applies backend variables only for backend jobs', () => {
  const env = applyEcosupBindingEnv({ ECOS_FE_DEV_ROOT: '/dev/fe' }, binding, 'frontend')
  expect(env.ECOS_FE_COMPILER_ROOT).toBe('/dev/fe')
  expect(env.ECOS_FE_CLI).toBeUndefined()
  const explicit = applyEcosupBindingEnv(
    {
      ECOS_FE_DEV_ROOT: '/dev/fe',
      ECOS_FE_COMPILER_ROOT: '/dev/fe',
      ECOS_FE_CLI: '/dev/fe/bin/ecc-fe',
    },
    binding,
    'backend',
  )
  expect(explicit.ECOS_FE_CLI).toBe('/dev/fe/bin/ecc-fe')
  expect(explicit.ECOS_FE_RUNTIME_SHA256).toBeUndefined()
  const backend = applyEcosupBindingEnv({}, binding, 'backend')
  expect(backend).toMatchObject({
    ECOS_ECC_BIN: '/ecc/ecc',
    ECOS_AGENT_BIN: '/agent',
    ECC_PDK_ROOT: '/pdk',
    CHIPCOMPILER_ICS55_PDK_ROOT: '/pdk',
    ECOS_PROFILE: 'studio',
    CHIPCOMPILER_ECC_PLACEOPT_ROOT: '/ecc-placeopt',
    ECC_PLACEOPT_BINARY: '/ecc-placeopt/bin/ecc-placeopt',
    ECOS_FE_CLI: '/fe/bin/ecc-fe',
    CHIPCOMPILER_KEPLER_FORMAL_ROOT: '/kepler',
  })
  expect(backend.ECOS_FE_RUNTIME_SHA256).toBeUndefined()
  expect(backend.PYTHONPATH).toBeUndefined()
})

it('uses a verified RISC-V prefix before deriving one from the selected GCC', () => {
  const tools = {
    'riscv-toolchain': {
      name: 'riscv-toolchain',
      version: '1',
      sha256: 'abc',
      path: '/tools',
      executable: '/tools/bin/riscv64-elf-gcc',
    },
  }
  const profile = { ...binding, tools }
  expect(applyEcosupBindingEnv({}, profile, 'frontend').RISCV_PREFIX).toBe('riscv64-elf-')
  expect(
    applyEcosupBindingEnv(
      {},
      { ...profile, env: { RISCV_PREFIX: 'riscv32-elf-' } },
      'frontend',
    ).RISCV_PREFIX,
  ).toBe('riscv32-elf-')
})

it('keeps a frontend agent override when the profile has no agent', () => {
  const base = { ECOS_AGENT_BIN: '/external/agent' }
  expect(
    applyEcosupBindingEnv(base, { bin: '/ecc', env: {} }, 'frontend').ECOS_AGENT_BIN,
  ).toBe(base.ECOS_AGENT_BIN)
})
