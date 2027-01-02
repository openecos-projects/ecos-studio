import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { EXPECTED_ECC_BUNDLE_VERSION } from '@ecos-studio/shared'
import { createHash } from 'node:crypto'
import { execFile } from 'node:child_process'
import {
  chmod,
  cp,
  link,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  readlink,
  rename,
  rm,
  stat,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { join, dirname } from 'node:path'
import { tmpdir } from 'node:os'
import { writeJsonAtomic } from './pdkInventoryMigration'
import { ResourceManagerService } from './resourceManagerService'

const tempDirectories: string[] = []

async function createTempDir(prefix: string): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), prefix))
  tempDirectories.push(directory)
  return directory
}

async function createFixtureArchive(
  root: string,
): Promise<{ path: string; sha256: string; size: number }> {
  const archive = join(root, 'yosys.tar')
  const payload = 'fake archive payload'
  await writeFile(archive, payload, 'utf8')
  return {
    path: archive,
    sha256: 'fixture-sha',
    size: Buffer.byteLength(payload),
  }
}

async function archiveLock(path: string): Promise<{ sha256: string; size: number }> {
  const bytes = await readFile(path)
  return {
    sha256: createHash('sha256').update(bytes).digest('hex'),
    size: bytes.byteLength,
  }
}

async function createYosysArchiveWithInternalLinks(
  root: string,
): Promise<{ path: string; sha256: string; size: number }> {
  const sourceRoot = join(root, 'yosys-source')
  const archive = join(root, 'yosys-links.tar')
  const binDir = join(sourceRoot, 'yosys-runtime', 'bin')
  await mkdir(binDir, { recursive: true })
  await writeFile(join(binDir, 'yosys'), '#!/bin/sh\n', 'utf8')
  await chmod(join(binDir, 'yosys'), 0o755)
  await symlink('yosys', join(binDir, 'yosys-alias'))
  await link(join(binDir, 'yosys'), join(binDir, 'yosys-hardlink'))
  await mkdir(join(sourceRoot, 'yosys-runtime', 'share', 'nested'), {
    recursive: true,
  })
  await writeFile(join(sourceRoot, 'yosys-runtime', 'share', 'target.txt'), 'target\n')
  await symlink(
    '../target.txt',
    join(sourceRoot, 'yosys-runtime', 'share', 'nested', 'target-link.txt'),
  )
  await runFixtureCommand('tar', ['-cf', archive, '-C', sourceRoot, 'yosys-runtime'])
  const archiveBytes = await readFile(archive)
  return {
    path: archive,
    sha256: createHash('sha256').update(archiveBytes).digest('hex'),
    size: archiveBytes.byteLength,
  }
}

async function runFixtureCommand(
  command: string,
  args: string[],
  options: { cwd?: string } = {},
): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const child = execFile(
      command,
      args,
      { cwd: options.cwd },
      (error, _stdout, stderr) => {
        if (error) {
          reject(new Error(`${command} failed: ${stderr || error.message}`))
          return
        }
        resolve()
      },
    )
    child.on('error', reject)
  })
}

const pdkArchivePrefix = 'icsprout55-pdk-2-2026.10.28'

function fixturePdkFiles(root: string) {
  const views = ['SVT', 'LVT', 'HVT'].map((vt) => ({
    dir: join(root, 'IP', 'STD_cell', `ICsprout55_SC9T_BASIC_${vt}`),
    name: `ICsprout55_9T${vt}`,
  }))
  return {
    techLef: join(root, 'prtech', 'techLEF', 'N551P6M_ecos.lef'),
    cellLefs: views.map(({ dir, name }) => join(dir, 'lef', `${name}_basic.lef`)),
    liberty: views.map(({ dir, name }) =>
      join(dir, 'liberty', `${name}_ss_v1p08_125c_basic_nldm.lib`),
    ),
  }
}

async function createPdkRoot(root: string, valid = true) {
  const { techLef, cellLefs, liberty } = fixturePdkFiles(root)
  for (const path of [techLef, ...cellLefs, ...liberty]) {
    await mkdir(dirname(path), { recursive: true })
    // Package tests complete the base archive by installing the LVT Liberty view.
    if (!valid && path === liberty[1]) continue
    await writeFile(
      path,
      path.endsWith('.lef') ? 'VERSION 5.8 ;\n' : 'library(test) {}\n',
    )
  }
  await writeFile(join(root, 'VERSION'), 'ics55-v2\n')
}

async function createPdkArchive(
  root: string,
  options: { makefileContent?: string; valid?: boolean } = {},
): Promise<{ path: string; sha256: string; size: number }> {
  const sourceRoot = join(root, 'pdk-source')
  const sourceDir = join(sourceRoot, pdkArchivePrefix)
  const archive = join(root, 'ics55.tar')
  await createPdkRoot(sourceDir, options.valid)
  await writeFile(join(sourceDir, 'README.md'), 'fixture pdk\n', 'utf8')
  if (options.makefileContent) {
    await writeFile(join(sourceDir, 'Makefile'), options.makefileContent, 'utf8')
  }
  await runFixtureCommand('tar', ['-cf', archive, '-C', sourceRoot, pdkArchivePrefix])
  const size = Buffer.byteLength(await readFile(archive))
  return {
    path: archive,
    sha256: 'fixture-pdk-sha',
    size,
  }
}

async function createSurferAssetsZip(
  root: string,
): Promise<{ path: string; sha256: string; size: number }> {
  const sourceRoot = join(root, 'surfer-source')
  const sourceDir = join(sourceRoot, 'surfer-web-assets')
  const archive = join(root, 'surfer.zip')
  await mkdir(sourceDir, { recursive: true })
  await writeFile(join(sourceDir, 'index.html'), '<!doctype html>\n', 'utf8')
  await writeFile(
    join(sourceDir, 'integration.js'),
    'function register_message_listener() {}\n',
    'utf8',
  )
  await writeFile(
    join(sourceDir, 'surfer.js'),
    'export default async function init() {}\n',
    'utf8',
  )
  await writeFile(join(sourceDir, 'surfer_bg.wasm'), 'wasm', 'utf8')
  await runFixtureCommand('zip', ['-qr', archive, 'surfer-web-assets'], {
    cwd: sourceRoot,
  })
  const size = Buffer.byteLength(await readFile(archive))
  return {
    path: archive,
    sha256: 'fixture-surfer-sha',
    size,
  }
}

async function createEccFeArchive(
  root: string,
): Promise<{ path: string; sha256: string; size: number }> {
  const sourceRoot = join(root, 'ecc-fe-source')
  const sourceDir = join(sourceRoot, 'ecc-fe-runtime')
  const archive = join(root, 'ecc-fe.tar')
  await mkdir(join(sourceDir, 'bin'), { recursive: true })
  await mkdir(join(sourceDir, 'fecompiler'), { recursive: true })
  await writeFile(join(sourceDir, 'bin', 'ecc-fe'), '#!/bin/sh\n', 'utf8')
  await chmod(join(sourceDir, 'bin', 'ecc-fe'), 0o755)
  await writeFile(join(sourceDir, 'fecompiler', '__init__.py'), '', 'utf8')
  await runFixtureCommand('tar', ['-cf', archive, '-C', sourceRoot, 'ecc-fe-runtime'])
  const size = Buffer.byteLength(await readFile(archive))
  return {
    path: archive,
    sha256: 'fixture-ecc-fe-sha',
    size,
  }
}

async function createEccFeSocArchive(
  root: string,
): Promise<{ path: string; sha256: string; size: number }> {
  const sourceRoot = join(root, 'ecc-fe-soc-source')
  const sourceDir = join(sourceRoot, 'ecc-fe-soc-ysyx-am')
  const archive = join(root, 'ecc-fe-soc.tar')
  await mkdir(join(sourceDir, 'driver'), { recursive: true })
  await writeFile(join(sourceDir, 'manifest.json'), '{"id":"ysyx-am-soc"}\n', 'utf8')
  await writeFile(join(sourceDir, 'catalog.json'), '{"id":"ysyx-am-soc"}\n', 'utf8')
  await writeFile(join(sourceDir, 'filelist.soc.f'), 'ecos_sim_top.v\n', 'utf8')
  await writeFile(
    join(sourceDir, 'driver', 'main.cpp'),
    'int main() { return 0; }\n',
    'utf8',
  )
  await writeFile(
    join(sourceDir, 'ecos_sim_top.v'),
    'module ecos_sim_top; endmodule\n',
    'utf8',
  )
  await runFixtureCommand('tar', ['-cf', archive, '-C', sourceRoot, 'ecc-fe-soc-ysyx-am'])
  const size = Buffer.byteLength(await readFile(archive))
  return {
    path: archive,
    sha256: 'fixture-ecc-fe-soc-sha',
    size,
  }
}

async function createEccFeCpuRtlArchive(
  root: string,
): Promise<{ path: string; sha256: string; size: number }> {
  const sourceRoot = join(root, 'ecc-fe-cpu-rtl-source')
  const sourceDir = join(sourceRoot, 'ecc-fe-cpu-rtl')
  const archive = join(root, 'ecc-fe-cpu-rtl.tar')
  for (const name of [
    'cv32e40p',
    'cva6',
    'darkriscv',
    'ibex',
    'learn-fpga',
    'picorv32',
    'scr1',
    'serv',
    'vexriscv',
  ]) {
    await mkdir(join(sourceDir, 'thirdparty', name), { recursive: true })
  }
  await writeFile(
    join(sourceDir, 'thirdparty', 'README'),
    'fixture thirdparty bundle\n',
    'utf8',
  )
  await writeFile(
    join(sourceDir, 'thirdparty', 'cv32e40p', 'README.md'),
    'fixture cpu rtl\n',
    'utf8',
  )
  await runFixtureCommand('tar', ['-cf', archive, '-C', sourceRoot, 'ecc-fe-cpu-rtl'])
  const size = Buffer.byteLength(await readFile(archive))
  return {
    path: archive,
    sha256: 'fixture-ecc-fe-cpu-rtl-sha',
    size,
  }
}

async function createEccFeExamplesArchive(
  root: string,
): Promise<{ path: string; sha256: string; size: number }> {
  const sourceRoot = join(root, 'ecc-fe-examples-source')
  const sourceDir = join(sourceRoot, 'ecc-fe-examples')
  const archive = join(root, 'ecc-fe-examples.tar')
  await mkdir(join(sourceDir, 'examples', 'ysyx_00000000', 'rtl'), { recursive: true })
  await writeFile(
    join(sourceDir, 'examples', 'ysyx_00000000', 'filelist.cpu.f'),
    '+define+ECOS_DIFFTEST\nrtl/ysyx_00000000_difftest.sv\nrtl/ysyx_00000000.sv\n',
    'utf8',
  )
  await writeFile(
    join(sourceDir, 'examples', 'ysyx_00000000', 'rtl', 'ysyx_00000000_difftest.sv'),
    'module ysyx_00000000_difftest; endmodule\n',
    'utf8',
  )
  await writeFile(
    join(sourceDir, 'examples', 'ysyx_00000000', 'rtl', 'ysyx_00000000.sv'),
    'module ysyx_00000000; endmodule\n',
    'utf8',
  )
  await runFixtureCommand('tar', ['-cf', archive, '-C', sourceRoot, 'ecc-fe-examples'])
  const size = Buffer.byteLength(await readFile(archive))
  return {
    path: archive,
    sha256: 'fixture-ecc-fe-examples-sha',
    size,
  }
}

async function createInstalledEccFeRoot(root: string): Promise<void> {
  await mkdir(join(root, 'bin'), { recursive: true })
  await mkdir(join(root, 'fecompiler'), { recursive: true })
  await writeFile(join(root, 'bin', 'ecc-fe'), '#!/bin/sh\n', 'utf8')
  await chmod(join(root, 'bin', 'ecc-fe'), 0o755)
  await writeFile(join(root, 'fecompiler', '__init__.py'), '', 'utf8')
}

async function createInstalledVerilatorRoot(root: string): Promise<void> {
  await mkdir(join(root, 'bin'), { recursive: true })
  await mkdir(join(root, 'share', 'verilator', 'include'), { recursive: true })
  await writeFile(join(root, 'bin', 'verilator'), '#!/bin/sh\n', 'utf8')
  await writeFile(join(root, 'bin', 'verilator_bin'), '#!/bin/sh\n', 'utf8')
  await writeFile(
    join(root, 'share', 'verilator', 'include', 'verilated.cpp'),
    '// fixture\n',
    'utf8',
  )
  await chmod(join(root, 'bin', 'verilator'), 0o755)
  await chmod(join(root, 'bin', 'verilator_bin'), 0o755)
}

async function createInstalledEccFeSocRoot(root: string): Promise<void> {
  await mkdir(join(root, 'driver'), { recursive: true })
  await writeFile(join(root, 'manifest.json'), '{"id":"ysyx-am-soc"}\n', 'utf8')
  await writeFile(join(root, 'catalog.json'), '{"id":"ysyx-am-soc"}\n', 'utf8')
  await writeFile(join(root, 'filelist.soc.f'), 'ecos_sim_top.v\n', 'utf8')
  await writeFile(join(root, 'driver', 'main.cpp'), 'int main() { return 0; }\n', 'utf8')
}

async function createInstalledEccFeCpuRtlRoot(root: string): Promise<void> {
  for (const name of [
    'cv32e40p',
    'cva6',
    'darkriscv',
    'ibex',
    'learn-fpga',
    'picorv32',
    'scr1',
    'serv',
    'vexriscv',
  ]) {
    await mkdir(join(root, 'thirdparty', name), { recursive: true })
  }
  await writeFile(
    join(root, 'thirdparty', 'README'),
    'fixture thirdparty bundle\n',
    'utf8',
  )
}

function deferred<T = void>(): {
  promise: Promise<T>
  resolve: (value: T | PromiseLike<T>) => void
  reject: (reason?: unknown) => void
} {
  let resolve!: (value: T | PromiseLike<T>) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((innerResolve, innerReject) => {
    resolve = innerResolve
    reject = innerReject
  })
  return { promise, resolve, reject }
}

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  return await Promise.race([
    promise,
    new Promise<T>((_resolve, reject) => {
      setTimeout(() => reject(new Error(`Timed out after ${timeoutMs}ms`)), timeoutMs)
    }),
  ])
}

async function isProcessRunning(pid: number): Promise<boolean> {
  try {
    if (process.platform === 'linux') {
      const processStat = await readFile(`/proc/${pid}/stat`, 'utf8')
      const commandEnd = processStat.lastIndexOf(')')
      return commandEnd < 0 || processStat.slice(commandEnd + 2, commandEnd + 3) !== 'Z'
    }
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

function testRegistryCachePath(cacheDir: string, registryUrl: string): string {
  const key = createHash('sha256').update(registryUrl).digest('hex').slice(0, 12)
  return join(cacheDir, `resource-registry-${key}.json`)
}

function testUpdateCheckCachePath(cacheDir: string, registryUrl: string): string {
  const key = createHash('sha256').update(registryUrl).digest('hex').slice(0, 12)
  return join(cacheDir, `resource-update-checks-${key}.json`)
}

async function verifyFixturePdk(root: string) {
  const { techLef, cellLefs, liberty } = fixturePdkFiles(root)
  await Promise.all([techLef, ...cellLefs, ...liberty].map((file) => stat(file)))
  return { techLef, cellLefs, liberty }
}

function testResourceDirs(root: string) {
  return {
    resourcesDir: join(root, 'state', 'resources'),
    toolsDir: join(root, 'data', 'tools'),
    pdksDir: join(root, 'data', 'pdks'),
    cacheDir: join(root, 'cache'),
    verifyIcs55Root: verifyFixturePdk,
  }
}

async function writeTestManifest(
  root: string,
  installed: Record<string, unknown>,
): Promise<void> {
  const dirs = testResourceDirs(root)
  await mkdir(dirs.resourcesDir, { recursive: true })
  await writeFile(
    join(dirs.resourcesDir, 'manifest.json'),
    JSON.stringify({
      schema_version: 1,
      resources_dir: dirs.resourcesDir,
      tools_dir: dirs.toolsDir,
      pdks_dir: dirs.pdksDir,
      installed,
    }),
    'utf8',
  )
}

async function writeYosysRegistry(
  registryPath: string,
  options: {
    platforms?: Record<string, unknown>
    sha256?: string
    size?: number | null
    url?: string
    version?: string
    stripPrefix?: string
    versions?: unknown[]
  } = {},
): Promise<void> {
  await writeFile(
    registryPath,
    JSON.stringify({
      schema_version: 2,
      tools: [
        {
          name: 'yosys',
          display_name: 'Yosys',
          description: 'RTL synthesis',
          category: 'synthesis',
          homepage: '',
          versions: options.versions ?? [
            {
              version: options.version ?? '2026-05-13',
              platforms: options.platforms ?? {
                'all-platform': {
                  url: options.url ?? 'file:///tmp/yosys.tar',
                  sha256: options.sha256 ?? 'managed-sha',
                  size: options.size === undefined ? 12 : options.size,
                  strip_prefix: options.stripPrefix,
                },
              },
            },
          ],
        },
      ],
      pdks: [],
    }),
    'utf8',
  )
}

async function writeIcs55Registry(
  registryPath: string,
  asset: { url: string; sha256: string; size: number; packages?: unknown[] },
): Promise<void> {
  await writeFile(
    registryPath,
    JSON.stringify({
      schema_version: 2,
      tools: [],
      pdks: [
        {
          id: 'ics55',
          versions: [
            {
              version: '2.0.0',
              platforms: {
                'all-platform': {
                  ...asset,
                  strip_prefix: pdkArchivePrefix,
                },
              },
            },
          ],
        },
      ],
    }),
    'utf8',
  )
}

function localYosysEntry(localYosys: string): Record<string, unknown> {
  return {
    type: 'tool',
    name: 'yosys',
    version: '0.66+154',
    path: localYosys,
    installed_at: '2026-06-30T00:00:00Z',
    sha256: '',
    detected_executables: ['bin/yosys'],
    executable: 'bin/yosys',
    active: true,
    managed: false,
  }
}

async function createLocalYosysRoot(localYosys: string): Promise<void> {
  await mkdir(join(localYosys, 'bin'), { recursive: true })
  await writeFile(join(localYosys, 'bin', 'yosys'), '#!/bin/sh\n', 'utf8')
  await chmod(join(localYosys, 'bin', 'yosys'), 0o755)
}

async function writeMpcRegistry(
  registryPath: string,
  archive: { path: string; sha256: string; size: number },
  version = '0.1.0',
  options: { updateSource?: Record<string, unknown>; url?: string } = {},
): Promise<void> {
  await writeFile(
    registryPath,
    JSON.stringify({
      schema_version: 2,
      tools: [],
      pdks: [],
      mpcs: [
        {
          id: 'mpc-frame',
          display_name: 'MPC Frame',
          description: 'Multi-project chip frame template.',
          category: 'mpc',
          homepage: 'https://github.com/openecos-projects/mpc-frame',
          versions: [
            {
              version,
              platforms: {
                'all-platform': {
                  url: options.url ?? `file://${archive.path}`,
                  sha256: archive.sha256,
                  size: archive.size,
                  strip_prefix: `mpc-frame-${version}`,
                  ...(options.updateSource
                    ? { update_source: options.updateSource }
                    : {}),
                },
              },
            },
          ],
        },
      ],
    }),
    'utf8',
  )
}

function installedMpcEntry(
  root: string,
  options: { version: string; sha256: string; sourceUrl: string },
): Record<string, unknown> {
  return {
    type: 'mpc',
    id: 'mpc-frame',
    name: 'MPC Frame',
    version: options.version,
    sha256: options.sha256,
    source: 'registry',
    source_url: options.sourceUrl,
    path: join(root, 'data', 'mpcs', 'mpc-frame', options.version),
    installed_at: '2026-08-02T00:00:00.000Z',
    managed: true,
    health: 'ok',
  }
}

async function writePinnedEccFeRegistry(
  registryPath: string,
  options: { version: string; asset: Record<string, unknown> },
): Promise<void> {
  await writeFile(
    registryPath,
    JSON.stringify({
      schema_version: 2,
      tools: [
        {
          name: 'ecc-fe',
          display_name: 'ECC-FE Frontend Flow',
          description: 'Frontend flow runtime CLI',
          category: 'frontend',
          homepage: 'https://github.com/openecos-projects/ecc-fe',
          versions: [
            {
              version: options.version,
              platforms: { 'all-platform': options.asset },
              requires: [],
            },
          ],
        },
      ],
      pdks: [],
    }),
    'utf8',
  )
}

function installedEccFeEntry(
  root: string,
  options: { version: string; sha256: string },
): Record<string, unknown> {
  const dirs = testResourceDirs(root)
  return {
    type: 'tool',
    name: 'ecc-fe',
    version: options.version,
    path: join(dirs.toolsDir, 'ecc-fe', options.version),
    installed_at: '2026-06-30T00:00:00Z',
    sha256: options.sha256,
    executable: 'bin/ecc-fe',
    detected_executables: ['bin/ecc-fe'],
    active: true,
    managed: true,
  }
}

describe('ResourceManagerService', () => {
  const isolatedXdgRoot = join(tmpdir(), `ecos-resources-xdg-${process.pid}`)
  let xdgEnvBackup: {
    cache: string | undefined
    state: string | undefined
    data: string | undefined
  }

  beforeAll(() => {
    xdgEnvBackup = {
      cache: process.env.XDG_CACHE_HOME,
      state: process.env.XDG_STATE_HOME,
      data: process.env.XDG_DATA_HOME,
    }
    // Constructions that omit explicit dirs must never touch the developer's
    // real XDG directories; they fall back to this isolated root instead.
    process.env.XDG_CACHE_HOME = join(isolatedXdgRoot, 'cache')
    process.env.XDG_STATE_HOME = join(isolatedXdgRoot, 'state')
    process.env.XDG_DATA_HOME = join(isolatedXdgRoot, 'data')
  })

  afterAll(async () => {
    for (const [key, value] of [
      ['XDG_CACHE_HOME', xdgEnvBackup.cache],
      ['XDG_STATE_HOME', xdgEnvBackup.state],
      ['XDG_DATA_HOME', xdgEnvBackup.data],
    ] as const) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    await rm(isolatedXdgRoot, { force: true, recursive: true })
  })

  it('blocks resource removal while an active ECC run holds its runtime lease', async () => {
    const service = new ResourceManagerService({
      resourceInUse: (resourceId) => resourceId === 'tool:ecc',
    })

    await expect(service.uninstallResource('tool:ecc')).rejects.toThrow(
      'in use by an active ECC run',
    )
  })
  afterEach(async () => {
    await Promise.all(
      tempDirectories
        .splice(0)
        .map((directory) => rm(directory, { force: true, recursive: true })),
    )
  })

  it.each(['macro.json', 'macro.json.in'])(
    'installs the built-in MPC User Kit and reports the %s contract',
    async (filename) => {
      const root = await createTempDir('ecos-resources-')
      const mpcsDir = join(root, 'data', 'mpcs')
      const macro = { rtl: { sources: ['rtl/MacroTop.sv'] }, describe: '' }
      const service = new ResourceManagerService({
        ...testResourceDirs(root),
        mpcsDir,
        fetchImpl: vi.fn(async (input) => {
          if (String(input).endsWith('/registry.json'))
            return new Response(null, { status: 503 })
          return new Response(new Uint8Array(64276))
        }),
        sha256Verifier: async () => true,
        archiveExtractor: async (_archive, destination, prefix) => {
          expect(prefix).toMatch(/^mpc-user-kit-[a-f0-9]{40}$/)
          await mkdir(destination, { recursive: true })
          await writeFile(join(destination, filename), JSON.stringify(macro))
        },
      })
      const id = 'mpc:mpc-user-kit'
      await expect(service.getResource(id)).resolves.toMatchObject({
        status: 'available',
        display_name: 'MPC User Kit (mpc66-v1)',
        homepage: 'https://github.com/openecos-projects/mpc-user-kit',
      })
      const installed = await service.installResource(id)
      const mpcRoot = join(mpcsDir, 'mpc-user-kit', installed.version!)
      const specPath = join(mpcRoot, filename)
      await expect(service.getResource(id)).resolves.toMatchObject({
        health: { contract_version: 'mpc66_v1', spec_path: specPath },
      })
      await expect(service.readMpcSpec(id)).resolves.toMatchObject({
        contract_version: 'mpc66_v1',
        mpc_root: mpcRoot,
        spec_path: specPath,
        spec: macro,
      })
      const outside = join(root, 'outside.json')
      await rename(specPath, outside)
      await symlink(outside, specPath)
      await expect(service.readMpcSpec(id)).rejects.toThrow('Unable to read MPC spec')

      const spec = join(mpcRoot, 'spec', 'spec.json.in')
      await mkdir(dirname(spec), { recursive: true })
      await writeFile(spec, JSON.stringify({ designs: [{ core_template: {} }] }))
      await expect(service.readMpcSpec(id)).resolves.toMatchObject({
        contract_version: 'legacy_spec_v0',
        spec_path: spec,
      })
    },
  )

  it('identifies a local ICS55 9T layout without a VERSION file', async () => {
    const root = await createTempDir('ecos-resources-')
    const pdk = join(root, 'custom-pdk')
    await mkdir(join(pdk, 'prtech'), { recursive: true })
    await mkdir(join(pdk, 'IP', 'STD_cell', 'ICsprout55_SC9T_BASIC_SVT'), {
      recursive: true,
    })
    const service = new ResourceManagerService({
      ...testResourceDirs(root),
      verifyIcs55Root: async () => ({ techLef: 'tech.lef', cellLefs: [], liberty: [] }),
    })
    await expect(service.importPdkPath(pdk)).resolves.toMatchObject({
      description: 'ICSPROUT 55nm 9T process library (ICS55 9T)',
      installed_version: 'ics55-v2',
    })
  })

  it('pins the default ECC catalog on remote, cached and offline reads without relabeling old archives', async () => {
    const root = await createTempDir('ecc-catalog-')
    const dirs = testResourceDirs(root)
    const stale = {
      name: 'ecc',
      versions: [
        {
          version: '0.1.0-alpha.12',
          platforms: {
            'linux-x86_64': {
              url: 'https://example.org/old.tar.gz',
              sha256: 'a'.repeat(64),
              size: 500,
            },
          },
        },
      ],
    }
    const offline = async () => {
      throw new Error('offline')
    }
    const online = async () =>
      new Response(
        JSON.stringify({ schema_version: 2, tools: [stale], pdks: [], mpcs: [] }),
      )
    for (const fetchImpl of [offline, online, offline]) {
      const service = new ResourceManagerService({ ...dirs, fetchImpl })
      const ecc = await service.getResource('tool:ecc')
      expect(ecc).toMatchObject({
        available_versions: [EXPECTED_ECC_BUNDLE_VERSION],
        size: null,
        actions: [],
      })
      expect(ecc.installed_version).toBeNull()
    }
  })

  it('uses the matching ECC asset even when the registry lists a stale version first', async () => {
    const root = await createTempDir('ecc-matching-')
    const tool = {
      name: 'ecc',
      description:
        'Backend RTL-to-GDS compiler integrating Yosys, ECC-DreamPlace, ECC-Tools, and KLayout',
      versions: ['0.1.0-alpha.12', EXPECTED_ECC_BUNDLE_VERSION].map((version, index) => ({
        version,
        platforms: {
          'all-platform': {
            url: 'https://example.org/' + version,
            sha256: 'a'.repeat(64),
            size: 100 + index,
          },
        },
      })),
    }
    const service = new ResourceManagerService({
      ...testResourceDirs(root),
      fetchImpl: async () =>
        new Response(
          JSON.stringify({ schema_version: 2, tools: [tool], pdks: [], mpcs: [] }),
        ),
    })
    expect(await service.getResource('tool:ecc')).toMatchObject({
      available_versions: [EXPECTED_ECC_BUNDLE_VERSION],
      description:
        'Backend RTL-to-GDS compiler integrating Yosys, ECC-PlaceOpt, ECC-Tools, and KLayout',
      size: 101,
      actions: ['install'],
    })
  })

  it('resolves equivalent PEP 440 and semver ECC post-release spellings in both directions', async () => {
    for (const [registryVersion, requestedVersion] of [
      ['0.2.0a2.post1', '0.2.0-alpha.2.post1'],
      ['0.2.0-alpha.2.post1', '0.2.0a2.post1'],
    ] as const) {
      const root = await createTempDir('ecc-post-release-')
      const tool = {
        name: 'ecc',
        versions: [
          {
            version: registryVersion,
            platforms: {
              'all-platform': {
                url: 'https://example.org/' + registryVersion,
                sha256: 'b'.repeat(64),
                size: 2048,
              },
            },
          },
        ],
      }
      const service = new ResourceManagerService({
        ...testResourceDirs(root),
        registryUrl: 'https://custom.example.org/registry.json',
        fetchImpl: async () =>
          new Response(
            JSON.stringify({ schema_version: 2, tools: [tool], pdks: [], mpcs: [] }),
          ),
      })
      await expect(
        service.resolveRegistryToolAsset('tool:ecc', requestedVersion),
      ).resolves.toMatchObject({
        version: registryVersion,
        sha256: 'b'.repeat(64),
        size: 2048,
      })
    }

    const defaultRoot = await createTempDir('ecc-default-pep440-')
    const pep440Expected = EXPECTED_ECC_BUNDLE_VERSION.replace(
      /-(alpha|beta|rc)\.(\d+)/,
      (_, label: string, num: string) => (label === 'rc' ? 'rc' : label[0]!) + num,
    )
    const defaultService = new ResourceManagerService({
      ...testResourceDirs(defaultRoot),
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            schema_version: 2,
            tools: [
              {
                name: 'ecc',
                versions: [
                  {
                    version: pep440Expected,
                    platforms: {
                      'all-platform': {
                        url: 'https://example.org/' + pep440Expected,
                        sha256: 'c'.repeat(64),
                        size: 4096,
                      },
                    },
                  },
                ],
              },
            ],
            pdks: [],
            mpcs: [],
          }),
        ),
    })
    expect(await defaultService.getResource('tool:ecc')).toMatchObject({
      available_versions: [EXPECTED_ECC_BUNDLE_VERSION],
      size: 4096,
      actions: ['install'],
    })
    await expect(
      defaultService.resolveRegistryToolAsset('tool:ecc', EXPECTED_ECC_BUNDLE_VERSION),
    ).resolves.toMatchObject({
      version: EXPECTED_ECC_BUNDLE_VERSION,
      sha256: 'c'.repeat(64),
      size: 4096,
    })

    // Existing PEP 440 installation with the same SHA256 must not trigger a false update.
    const installedDir = join(defaultRoot, 'data', 'tools', 'ecc', pep440Expected)
    const installedBin = join(installedDir, 'ecc')
    const fakeEccScript = '#!/bin/sh\nexit 0\n'
    await mkdir(installedDir, { recursive: true })
    await writeFile(installedBin, fakeEccScript, { mode: 0o755 })
    await mkdir(join(defaultRoot, 'state', 'resources'), { recursive: true })
    await writeFile(
      join(defaultRoot, 'state', 'resources', 'manifest.json'),
      JSON.stringify({
        schema_version: 2,
        installed: {
          'tool:ecc': {
            type: 'tool',
            name: 'ecc',
            version: pep440Expected,
            managed: true,
            active: true,
            path: installedDir,
            executable: 'ecc',
            detected_executables: ['ecc'],
            installed_at: '2026-12-31T00:00:00.000Z',
            sha256: 'c'.repeat(64),
            ecc9tSha256: createHash('sha256').update(fakeEccScript).digest('hex'),
          },
        },
      }),
    )
    const installedService = new ResourceManagerService({
      ...testResourceDirs(defaultRoot),
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            schema_version: 2,
            tools: [
              {
                name: 'ecc',
                versions: [
                  {
                    version: pep440Expected,
                    platforms: {
                      'all-platform': {
                        url: 'https://example.org/' + pep440Expected,
                        sha256: 'c'.repeat(64),
                        size: 4096,
                      },
                    },
                  },
                ],
              },
            ],
            pdks: [],
            mpcs: [],
          }),
        ),
    })
    const installedEcc = await installedService.getResource('tool:ecc')
    expect(installedEcc).toMatchObject({
      status: 'installed',
      actions: ['uninstall'],
      available_versions: [EXPECTED_ECC_BUNDLE_VERSION],
    })
    expect(installedEcc.update_kind).toBeUndefined()

    // Dependency resolution must match the normalized ECC version, not fall back to versions[0].
    const depRoot = await createTempDir('ecc-deps-pep440-')
    const depRegistry = {
      schema_version: 2,
      tools: [
        {
          name: 'ecc',
          versions: [
            {
              version: '0.2.0-alpha.3',
              requires: ['tool:dep-alpha3'],
              platforms: {
                'all-platform': {
                  url: 'https://example.org/a3',
                  sha256: 'd'.repeat(64),
                  size: 100,
                },
              },
            },
            {
              version: '0.2.0a2.post1',
              requires: ['tool:dep-post1'],
              platforms: {
                'all-platform': {
                  url: 'https://example.org/a2p1',
                  sha256: 'e'.repeat(64),
                  size: 200,
                },
              },
            },
          ],
        },
      ],
      pdks: [],
      mpcs: [],
    }
    const depService = new ResourceManagerService({
      ...testResourceDirs(depRoot),
      registryUrl: 'https://custom.example.org/registry.json',
      fetchImpl: async () => new Response(JSON.stringify(depRegistry)),
    })
    const requires = (
      depService as unknown as {
        registryRequiresForResource: (
          registry: unknown,
          resourceId: string,
          requestedVersion?: string,
        ) => string[]
      }
    ).registryRequiresForResource(depRegistry, 'tool:ecc', '0.2.0-alpha.2.post1')
    expect(requires).toEqual(['tool:dep-post1'])
  })

  it('includes the built-in mpc-frame archive resource with the default registry', async () => {
    const root = await createTempDir('ecos-resources-')
    const service = new ResourceManagerService({
      cacheDir: join(root, 'cache'),
      fetchImpl: vi.fn(async () => {
        throw new Error('offline')
      }),
      resourcesDir: join(root, 'state', 'resources'),
      toolsDir: join(root, 'data', 'tools'),
      pdksDir: join(root, 'data', 'pdks'),
      mpcsDir: join(root, 'data', 'mpcs'),
    })

    await expect(service.getResource('mpc:mpc-frame')).resolves.toMatchObject({
      type: 'mpc',
      name: 'mpc-frame',
      has_mirror: false,
      category: 'mpc',
      status: 'available',
      available_versions: ['0.1.0'],
      source: 'registry',
      actions: ['install'],
      homepage: 'https://github.com/openecos-projects/mpc-frame',
    })
  })

  it('prefers a default-registry MPC over the built-in fallback', async () => {
    const root = await createTempDir('ecos-resources-')
    const service = new ResourceManagerService({
      cacheDir: join(root, 'cache'),
      fetchImpl: vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              schema_version: 2,
              tools: [],
              pdks: [],
              mpcs: [
                {
                  id: 'mpc-frame',
                  display_name: 'MPC Frame',
                  description: 'Registry-managed MPC frame.',
                  category: 'mpc',
                  homepage: 'https://github.com/openecos-projects/mpc-frame',
                  versions: [
                    {
                      version: '0.1.1',
                      platforms: {
                        'all-platform': {
                          url: 'https://example.com/mpc-frame-0.1.1.tar.gz',
                          sha256: 'a'.repeat(64),
                          size: 123,
                          strip_prefix: 'mpc-frame-0.1.1',
                        },
                      },
                    },
                  ],
                },
              ],
            }),
          ),
      ),
      mpcsDir: join(root, 'data', 'mpcs'),
      pdksDir: join(root, 'data', 'pdks'),
      resourcesDir: join(root, 'state', 'resources'),
      toolsDir: join(root, 'data', 'tools'),
    })

    await expect(service.getResource('mpc:mpc-frame')).resolves.toMatchObject({
      available_versions: ['0.1.1'],
      description: 'Registry-managed MPC frame.',
    })
  })

  it('migrates a cached legacy built-in MPC without offering an unverified offline branch update', async () => {
    const root = await createTempDir('ecos-resources-')
    const cacheDir = join(root, 'cache')
    const mpcsDir = join(root, 'data', 'mpcs')
    const mpcPath = join(mpcsDir, 'mpc-frame', '0.1.0')
    await mkdir(cacheDir, { recursive: true })
    await writeFile(
      join(cacheDir, 'resource-registry.json'),
      JSON.stringify({
        schema_version: 2,
        tools: [],
        pdks: [],
        mpcs: [
          {
            id: 'mpc-frame',
            display_name: 'MPC Frame',
            versions: [
              {
                version: '0.1.0',
                platforms: {
                  'all-platform': {
                    url: 'https://github.com/openecos-projects/mpc-frame/archive/cc47470b72537ba3f0726468f5d5e27d317d9706.tar.gz',
                    sha256:
                      'b6042bf6e0322cb1e532973a3811a06067e92fca808cb657c81cf7ad16399594',
                    size: 470085,
                  },
                },
              },
            ],
          },
        ],
      }),
      'utf8',
    )
    await writeTestManifest(root, {
      'mpc:mpc-frame': {
        type: 'mpc',
        id: 'mpc-frame',
        name: 'MPC Frame',
        version: '0.1.0',
        sha256: 'b6042bf6e0322cb1e532973a3811a06067e92fca808cb657c81cf7ad16399594',
        source: 'registry',
        source_url: 'https://example.com/old-mpc-frame.tar.gz',
        path: mpcPath,
        installed_at: '2026-08-02T00:00:00.000Z',
        managed: true,
        health: 'ok',
      },
    })
    const service = new ResourceManagerService({
      cacheDir,
      fetchImpl: vi.fn(async () => {
        throw new Error('offline')
      }),
      mpcsDir,
      pdksDir: join(root, 'data', 'pdks'),
      resourcesDir: join(root, 'state', 'resources'),
      toolsDir: join(root, 'data', 'tools'),
    })

    await expect(service.getResource('mpc:mpc-frame')).resolves.toMatchObject({
      status: 'installed',
      available_versions: ['0.1.0'],
      actions: ['uninstall'],
    })
  })

  it('installs and uninstalls an MPC source archive through the resource manager', async () => {
    const root = await createTempDir('ecos-resources-')
    const registryPath = join(root, 'registry.json')
    const archive = await createFixtureArchive(root)
    const installedSha = 'a'.repeat(64)
    const replacementSha = 'e'.repeat(64)
    const mpcsDir = join(root, 'data', 'mpcs')
    await writeMpcRegistry(registryPath, { ...archive, sha256: installedSha })
    let frameSource = 'module FrameTop; endmodule\n'
    const extract = vi.fn(async (_archivePath: string, destination: string) => {
      await mkdir(join(destination, 'spec'), { recursive: true })
      await writeFile(join(destination, 'FrameTop.sv'), frameSource, 'utf8')
      await writeFile(
        join(destination, 'spec', 'spec.json.in'),
        JSON.stringify({ designs: [{ core_template: { name: 'frame' } }] }),
        'utf8',
      )
    })
    const progress: string[] = []
    const service = new ResourceManagerService({
      archiveExtractor: extract,
      cacheDir: join(root, 'cache'),
      mpcsDir,
      pdksDir: join(root, 'data', 'pdks'),
      registryUrl: `file://${registryPath}`,
      resourcesDir: join(root, 'state', 'resources'),
      sha256Verifier: vi.fn(async () => true),
      toolsDir: join(root, 'data', 'tools'),
    })

    await expect(service.getResource('mpc:mpc-frame')).resolves.toMatchObject({
      type: 'mpc',
      category: 'mpc',
      status: 'available',
      managed_root: mpcsDir,
      actions: ['install'],
    })
    await expect(
      service.installResource('mpc:mpc-frame', undefined, (event) => {
        progress.push(event.phase)
      }),
    ).resolves.toEqual({
      status: 'started',
      resource_id: 'mpc:mpc-frame',
      version: '0.1.0',
    })

    expect(extract).toHaveBeenCalledTimes(1)
    expect(progress).toEqual(
      expect.arrayContaining(['downloading', 'verifying', 'extracting', 'done']),
    )
    await expect(
      readFile(join(mpcsDir, 'mpc-frame', '0.1.0', 'FrameTop.sv'), 'utf8'),
    ).resolves.toContain('module FrameTop')
    const manifest = JSON.parse(
      await readFile(join(root, 'state', 'resources', 'manifest.json'), 'utf8'),
    ) as { mpcs_dir: string; schema_version: number }
    expect(manifest).toMatchObject({ schema_version: 3, mpcs_dir: mpcsDir })
    await expect(service.getResource('mpc:mpc-frame')).resolves.toMatchObject({
      status: 'installed',
      installed_version: '0.1.0',
      path: join(mpcsDir, 'mpc-frame', '0.1.0'),
      actions: ['uninstall'],
      health: expect.objectContaining({ managed: true, source: 'registry' }),
    })

    await writeMpcRegistry(registryPath, { ...archive, sha256: replacementSha })
    await service.refreshRegistry()
    await expect(service.getResource('mpc:mpc-frame')).resolves.toMatchObject({
      status: 'update_available',
      update_kind: 'rebuild',
      available_versions: ['0.1.0'],
      actions: ['update', 'uninstall'],
    })
    frameSource = 'module FrameTop; // replacement\nendmodule\n'
    await expect(service.updateResource('mpc:mpc-frame')).resolves.toMatchObject({
      status: 'started',
      resource_id: 'mpc:mpc-frame',
      version: '0.1.0',
    })
    await expect(
      readFile(join(mpcsDir, 'mpc-frame', '0.1.0', 'FrameTop.sv'), 'utf8'),
    ).resolves.toBe(frameSource)
    await expect(service.getResource('mpc:mpc-frame')).resolves.toMatchObject({
      status: 'installed',
      actions: ['uninstall'],
    })

    await writeMpcRegistry(registryPath, archive, '0.1.1')
    await service.refreshRegistry()
    await expect(service.getResource('mpc:mpc-frame')).resolves.toMatchObject({
      status: 'update_available',
      available_versions: ['0.1.1'],
      actions: ['update', 'uninstall'],
    })
    await expect(service.updateResource('mpc:mpc-frame')).resolves.toEqual({
      status: 'started',
      resource_id: 'mpc:mpc-frame',
      version: '0.1.1',
    })
    await expect(
      readFile(join(mpcsDir, 'mpc-frame', '0.1.1', 'FrameTop.sv'), 'utf8'),
    ).resolves.toContain('module FrameTop')

    await expect(service.uninstallResource('mpc:mpc-frame')).resolves.toEqual({
      status: 'uninstalled',
      resource_id: 'mpc:mpc-frame',
    })
    await expect(service.getResource('mpc:mpc-frame')).resolves.toMatchObject({
      status: 'available',
      actions: ['install'],
    })
  })

  it('does not replace an installed MPC when the new archive has an unusable spec', async () => {
    const root = await createTempDir('ecos-resources-')
    const registryPath = join(root, 'registry.json')
    const archive = await createFixtureArchive(root)
    const mpcsDir = join(root, 'data', 'mpcs')
    const mpcPath = join(mpcsDir, 'mpc-frame', '0.1.0')
    await writeMpcRegistry(registryPath, archive)
    await mkdir(mpcPath, { recursive: true })
    await writeFile(join(mpcPath, 'FrameTop.sv'), 'old installation\n', 'utf8')
    await writeTestManifest(root, {
      'mpc:mpc-frame': {
        type: 'mpc',
        id: 'mpc-frame',
        name: 'MPC Frame',
        version: '0.1.0',
        sha256: 'stale-sha',
        source: 'registry',
        source_url: 'https://example.com/stale-mpc-frame.tar.gz',
        path: mpcPath,
        installed_at: '2026-08-02T00:00:00.000Z',
        managed: true,
        health: 'ok',
      },
    })
    const service = new ResourceManagerService({
      archiveExtractor: async (_archivePath, destination) => {
        await mkdir(join(destination, 'spec'), { recursive: true })
        await writeFile(join(destination, 'FrameTop.sv'), 'new installation\n', 'utf8')
        await writeFile(join(destination, 'spec', 'spec.json.in'), '{}\n', 'utf8')
      },
      cacheDir: join(root, 'cache'),
      mpcsDir,
      pdksDir: join(root, 'data', 'pdks'),
      registryUrl: `file://${registryPath}`,
      resourcesDir: join(root, 'state', 'resources'),
      sha256Verifier: async () => true,
      toolsDir: join(root, 'data', 'tools'),
    })

    await expect(service.updateResource('mpc:mpc-frame')).rejects.toThrow(
      'Unable to read MPC spec',
    )
    await expect(readFile(join(mpcPath, 'FrameTop.sv'), 'utf8')).resolves.toBe(
      'old installation\n',
    )
  })

  it('rolls back a same-version update when the manifest commit fails', async () => {
    const root = await createTempDir('ecos-resources-')
    const registryPath = join(root, 'registry.json')
    const archive = await createFixtureArchive(root)
    const mpcsDir = join(root, 'data', 'mpcs')
    const mpcPath = join(mpcsDir, 'mpc-frame', '0.1.0')
    const resourcesDir = join(root, 'state', 'resources')
    await writeMpcRegistry(registryPath, { ...archive, sha256: 'replacement-sha' })
    await mkdir(join(mpcPath, 'spec'), { recursive: true })
    await writeFile(join(mpcPath, 'FrameTop.sv'), 'old installation\n', 'utf8')
    await writeFile(
      join(mpcPath, 'spec', 'spec.json.in'),
      JSON.stringify({ designs: [{ core_template: { name: 'old-frame' } }] }),
      'utf8',
    )
    await writeTestManifest(root, {
      'mpc:mpc-frame': {
        type: 'mpc',
        id: 'mpc-frame',
        name: 'MPC Frame',
        version: '0.1.0',
        sha256: 'stale-sha',
        source: 'registry',
        source_url: 'https://example.com/stale-mpc-frame.tar.gz',
        path: mpcPath,
        installed_at: '2026-08-02T00:00:00.000Z',
        managed: true,
        health: 'ok',
      },
    })
    const service = new ResourceManagerService({
      archiveExtractor: async (_archivePath, destination) => {
        await mkdir(join(destination, 'spec'), { recursive: true })
        await writeFile(join(destination, 'FrameTop.sv'), 'new installation\n', 'utf8')
        await writeFile(
          join(destination, 'spec', 'spec.json.in'),
          JSON.stringify({ designs: [{ core_template: { name: 'new-frame' } }] }),
          'utf8',
        )
      },
      cacheDir: join(root, 'cache'),
      manifestWriter: async () => {
        throw new Error('manifest write failed')
      },
      mpcsDir,
      pdksDir: join(root, 'data', 'pdks'),
      registryUrl: `file://${registryPath}`,
      resourcesDir,
      sha256Verifier: async () => true,
      toolsDir: join(root, 'data', 'tools'),
    })

    await expect(service.updateResource('mpc:mpc-frame')).rejects.toThrow(
      'manifest write failed',
    )
    await expect(readFile(join(mpcPath, 'FrameTop.sv'), 'utf8')).resolves.toBe(
      'old installation\n',
    )
    await expect(readdir(join(mpcsDir, 'mpc-frame'))).resolves.toEqual(['0.1.0'])
    await expect(
      readFile(join(resourcesDir, 'manifest.json'), 'utf8'),
    ).resolves.toContain('stale-sha')
  })

  it('reads a spec only from the fixed path of a healthy managed MPC', async () => {
    const root = await createTempDir('ecos-resources-')
    const resourcesDir = join(root, 'state', 'resources')
    const mpcsDir = join(root, 'data', 'mpcs')
    const mpcPath = join(mpcsDir, 'mpc-frame', '0.1.0')
    const specPath = join(mpcPath, 'spec', 'spec.json.in')
    await mkdir(join(mpcPath, 'spec'), { recursive: true })
    await writeFile(
      specPath,
      JSON.stringify({
        designs: [{ design_name: 'frame', core_template: { minimum_area: 100 } }],
      }),
      'utf8',
    )
    await writeTestManifest(root, {
      'mpc:mpc-frame': {
        type: 'mpc',
        id: 'mpc-frame',
        name: 'MPC Frame',
        version: '0.1.0',
        sha256: 'fixture-sha',
        source: 'registry',
        source_url: 'https://example.com/mpc-frame.tar.gz',
        path: mpcPath,
        installed_at: '2026-08-02T00:00:00.000Z',
        managed: true,
        health: 'ok',
      },
    })
    const service = new ResourceManagerService({
      resourcesDir,
      mpcsDir,
      pdksDir: join(root, 'data', 'pdks'),
      toolsDir: join(root, 'data', 'tools'),
    })

    await expect(service.readMpcSpec('mpc:mpc-frame')).resolves.toEqual({
      resource_id: 'mpc:mpc-frame',
      installed_version: '0.1.0',
      spec_path: specPath,
      contract_version: 'legacy_spec_v0',
      mpc_root: mpcPath,
      spec: {
        designs: [{ design_name: 'frame', core_template: { minimum_area: 100 } }],
      },
    })
    await expect(service.readMpcSpec('tool:yosys')).rejects.toThrow(
      'Expected mpc resource id',
    )
  })

  it('rejects unhealthy, missing, and malformed MPC specs', async () => {
    const root = await createTempDir('ecos-resources-')
    const resourcesDir = join(root, 'state', 'resources')
    const mpcsDir = join(root, 'data', 'mpcs')
    const mpcPath = join(mpcsDir, 'mpc-frame', '0.1.0')
    const entry = {
      type: 'mpc',
      id: 'mpc-frame',
      name: 'MPC Frame',
      version: '0.1.0',
      sha256: 'fixture-sha',
      source: 'registry',
      source_url: 'https://example.com/mpc-frame.tar.gz',
      path: mpcPath,
      installed_at: '2026-08-02T00:00:00.000Z',
      managed: true,
      health: 'missing',
    }
    await writeTestManifest(root, { 'mpc:mpc-frame': entry })
    const service = new ResourceManagerService({
      resourcesDir,
      mpcsDir,
      pdksDir: join(root, 'data', 'pdks'),
      toolsDir: join(root, 'data', 'tools'),
    })

    await expect(service.readMpcSpec('mpc:mpc-frame')).rejects.toThrow(
      'not a healthy managed resource',
    )

    await writeTestManifest(root, {
      'mpc:mpc-frame': { ...entry, health: 'ok' },
    })
    await expect(service.readMpcSpec('mpc:mpc-frame')).rejects.toThrow(
      'Unable to read MPC spec',
    )

    await mkdir(join(mpcPath, 'spec'), { recursive: true })
    await writeFile(join(mpcPath, 'spec', 'spec.json.in'), '{invalid json', 'utf8')
    await expect(service.readMpcSpec('mpc:mpc-frame')).rejects.toThrow(
      'Unable to read MPC spec',
    )

    await writeFile(join(mpcPath, 'spec', 'spec.json.in'), '{}', 'utf8')
    await expect(service.readMpcSpec('mpc:mpc-frame')).rejects.toThrow(
      'Unable to read MPC spec',
    )

    const externalSpecDir = join(root, 'external-spec')
    await mkdir(externalSpecDir, { recursive: true })
    await writeFile(
      join(externalSpecDir, 'spec.json.in'),
      JSON.stringify({ designs: [{ core_template: { name: 'external' } }] }),
      'utf8',
    )
    await rm(join(mpcPath, 'spec'), { force: true, recursive: true })
    await symlink(externalSpecDir, join(mpcPath, 'spec'), 'dir')
    await expect(service.readMpcSpec('mpc:mpc-frame')).rejects.toThrow(
      'Unable to read MPC spec',
    )
  })

  it('includes imported PDK inventory entries without registry update status', async () => {
    const root = await createTempDir('ecos-resources-')
    const registryPath = join(root, 'registry.json')
    const pdkPath = join(root, 'pdks', 'ics55')
    await mkdir(pdkPath, { recursive: true })
    await writeFile(
      registryPath,
      JSON.stringify({
        schema_version: 2,
        tools: [
          {
            name: 'yosys',
            display_name: 'Yosys',
            description: 'RTL synthesis',
            category: 'synthesis',
            homepage: 'https://example.com/yosys',
            versions: [
              {
                version: '0.61',
                platforms: {
                  'all-platform': {
                    url: 'file:///tmp/yosys.tar',
                    sha256: 'sha',
                    size: 12,
                  },
                },
              },
            ],
          },
        ],
        pdks: [
          {
            id: 'ics55',
            display_name: 'ICSPROUT 55nm PDK',
            description: 'Integrated Circuit Systems 55nm PDK',
            category: 'pdk',
            homepage: 'https://example.com/ics55',
            versions: [
              {
                version: '2.0.0',
                platforms: {
                  'all-platform': {
                    url: 'file:///tmp/ics55.tar',
                    sha256: 'pdk-sha',
                    size: 432,
                  },
                },
              },
            ],
          },
        ],
      }),
      'utf8',
    )

    const service = new ResourceManagerService({
      registryUrl: `file://${registryPath}`,
      resourcesDir: join(root, 'state', 'resources'),
      toolsDir: join(root, 'data', 'tools'),
      pdksDir: join(root, 'data', 'pdks'),
    })
    const imported = await service.importPdkPath(pdkPath)

    const result = await service.listResources()

    expect(result.diagnostics).toEqual([])
    expect(result.resources).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: 'tool:yosys',
          type: 'tool',
          status: 'available',
          available_versions: ['0.61'],
          actions: ['install'],
        }),
        expect.objectContaining({
          id: 'pdk:ics55',
          type: 'pdk',
          status: 'available',
          actions: ['install'],
        }),
      ]),
    )
    expect(result.resources).toContainEqual(
      expect.objectContaining({ id: imported.id, path: pdkPath, status: 'invalid' }),
    )
    await expect(service.getResource(imported.id)).resolves.toMatchObject({
      id: imported.id,
      path: pdkPath,
      status: 'invalid',
    })
  })

  it('recursively detects PDK LEF and Liberty files with relative directory paths', async () => {
    const root = await createTempDir('ecos-resources-')
    const pdkRoot = join(root, 'local', 'ics55')
    await mkdir(join(pdkRoot, 'IP', 'STD_cell', 'ICsprout55_SC9T_BASIC_HVT', 'lef'), {
      recursive: true,
    })
    await mkdir(join(pdkRoot, 'IP', 'STD_cell', 'ICsprout55_SC9T_BASIC_HVT', 'liberty'), {
      recursive: true,
    })
    await mkdir(join(pdkRoot, 'prtech', 'techLEF'), { recursive: true })
    await writeFile(join(pdkRoot, 'README.md'), 'fixture pdk\n', 'utf8')
    await writeFile(
      join(pdkRoot, 'prtech', 'techLEF', 'N551P6M_ecos.lef'),
      'VERSION 5.8 ;\n',
      'utf8',
    )
    await writeFile(
      join(
        pdkRoot,
        'IP',
        'STD_cell',
        'ICsprout55_SC9T_BASIC_HVT',
        'lef',
        'ICsprout55_9THVT_basic.lef',
      ),
      'VERSION 5.8 ;\n',
      'utf8',
    )
    await writeFile(
      join(
        pdkRoot,
        'IP',
        'STD_cell',
        'ICsprout55_SC9T_BASIC_HVT',
        'liberty',
        'ICsprout55_9THVT_tt_v1p2_25c_basic_nldm.lib',
      ),
      'library(test) {}\n',
      'utf8',
    )
    const dirs = testResourceDirs(root)
    const service = new ResourceManagerService({
      ...dirs,
    })

    const imported = await service.importPdkPath(pdkRoot)

    expect(imported.health.detected_file_groups).toMatchObject({
      files: [
        'IP/STD_cell/ICsprout55_SC9T_BASIC_HVT/lef/ICsprout55_9THVT_basic.lef',
        'IP/STD_cell/ICsprout55_SC9T_BASIC_HVT/liberty/ICsprout55_9THVT_tt_v1p2_25c_basic_nldm.lib',
        'prtech/techLEF/N551P6M_ecos.lef',
      ],
      directories: [
        'IP',
        'IP/STD_cell',
        'IP/STD_cell/ICsprout55_SC9T_BASIC_HVT',
        'IP/STD_cell/ICsprout55_SC9T_BASIC_HVT/lef',
        'IP/STD_cell/ICsprout55_SC9T_BASIC_HVT/liberty',
        'prtech',
        'prtech/techLEF',
      ],
    })
  })

  it('marks installed registry tools as missing when their install directory is gone', async () => {
    const root = await createTempDir('ecos-resources-')
    const registryPath = join(root, 'registry.json')
    const resourcesDir = join(root, 'state', 'resources')
    const toolsDir = join(root, 'data', 'tools')
    const missingPath = join(toolsDir, 'ecc-fe', 'latest')
    await mkdir(resourcesDir, { recursive: true })
    await writeFile(
      registryPath,
      JSON.stringify({
        schema_version: 2,
        tools: [
          {
            name: 'ecc-fe',
            display_name: 'ECC-FE Frontend Flow',
            description: 'Frontend flow runtime CLI',
            category: 'frontend',
            homepage: 'https://github.com/openecos-projects/ecc-fe',
            versions: [
              {
                version: 'latest',
                platforms: {
                  'all-platform': {
                    url: 'https://example.com/ecc-fe-latest.tar.gz',
                    sha256: 'a'.repeat(64),
                    size: 1024,
                    strip_prefix: 'ecc-fe-latest',
                  },
                },
              },
            ],
          },
        ],
        pdks: [],
      }),
      'utf8',
    )
    await writeFile(
      join(resourcesDir, 'manifest.json'),
      JSON.stringify({
        schema_version: 1,
        installed: {
          'tool:ecc-fe': {
            type: 'tool',
            name: 'ecc-fe',
            version: 'latest',
            path: missingPath,
            executable: 'bin/ecc-fe',
            detected_executables: ['bin/ecc-fe'],
            active: true,
            managed: true,
          },
        },
      }),
      'utf8',
    )
    const service = new ResourceManagerService({
      registryUrl: `file://${registryPath}`,
      resourcesDir,
      toolsDir,
      pdksDir: join(root, 'data', 'pdks'),
    })

    await expect(service.getResource('tool:ecc-fe')).resolves.toMatchObject({
      id: 'tool:ecc-fe',
      status: 'missing',
      active: false,
      active_version: null,
      path: missingPath,
      actions: ['update', 'uninstall'],
      error: 'Installed resource path is missing',
      health: expect.objectContaining({
        status: 'missing',
        path_exists: false,
        missing_markers: ['bin/ecc-fe', 'fecompiler'],
      }),
    })
  })

  it('marks installed registry tools as invalid when required content markers are missing', async () => {
    const root = await createTempDir('ecos-resources-')
    const registryPath = join(root, 'registry.json')
    const resourcesDir = join(root, 'state', 'resources')
    const toolsDir = join(root, 'data', 'tools')
    const eccFeRoot = join(toolsDir, 'ecc-fe', 'latest')
    await mkdir(join(eccFeRoot, 'bin'), { recursive: true })
    await mkdir(resourcesDir, { recursive: true })
    await writeFile(join(eccFeRoot, 'bin', 'ecc-fe'), '#!/bin/sh\n', 'utf8')
    await chmod(join(eccFeRoot, 'bin', 'ecc-fe'), 0o755)
    await writeFile(
      registryPath,
      JSON.stringify({
        schema_version: 2,
        tools: [
          {
            name: 'ecc-fe',
            display_name: 'ECC-FE Frontend Flow',
            description: 'Frontend flow runtime CLI',
            category: 'frontend',
            homepage: 'https://github.com/openecos-projects/ecc-fe',
            versions: [
              {
                version: 'latest',
                platforms: {
                  'all-platform': {
                    url: 'https://example.com/ecc-fe-latest.tar.gz',
                    sha256: 'a'.repeat(64),
                    size: 1024,
                    strip_prefix: 'ecc-fe-latest',
                  },
                },
              },
            ],
          },
        ],
        pdks: [],
      }),
      'utf8',
    )
    await writeFile(
      join(resourcesDir, 'manifest.json'),
      JSON.stringify({
        schema_version: 1,
        installed: {
          'tool:ecc-fe': {
            type: 'tool',
            name: 'ecc-fe',
            version: 'latest',
            path: eccFeRoot,
            executable: 'bin/ecc-fe',
            detected_executables: ['bin/ecc-fe'],
            active: true,
            managed: true,
          },
        },
      }),
      'utf8',
    )
    const service = new ResourceManagerService({
      registryUrl: `file://${registryPath}`,
      resourcesDir,
      toolsDir,
      pdksDir: join(root, 'data', 'pdks'),
    })

    await expect(service.getResource('tool:ecc-fe')).resolves.toMatchObject({
      id: 'tool:ecc-fe',
      status: 'invalid',
      active: false,
      actions: ['update', 'uninstall'],
      error: 'Installed resource is missing required files: fecompiler',
      health: expect.objectContaining({
        status: 'invalid',
        path_exists: true,
        missing_markers: ['fecompiler'],
      }),
    })
  })

  it('marks installed tools as invalid when an executable marker is unusable', async () => {
    const root = await createTempDir('ecos-resources-')
    const registryPath = join(root, 'registry.json')
    const resourcesDir = join(root, 'state', 'resources')
    const toolsDir = join(root, 'data', 'tools')
    const eccFeRoot = join(toolsDir, 'ecc-fe', 'latest')
    await mkdir(join(eccFeRoot, 'bin', 'ecc-fe'), { recursive: true })
    await mkdir(join(eccFeRoot, 'fecompiler'), { recursive: true })
    await mkdir(resourcesDir, { recursive: true })
    await writeFile(
      registryPath,
      JSON.stringify({ schema_version: 2, tools: [], pdks: [] }),
      'utf8',
    )
    await writeFile(
      join(resourcesDir, 'manifest.json'),
      JSON.stringify({
        schema_version: 1,
        installed: {
          'tool:ecc-fe': {
            type: 'tool',
            name: 'ecc-fe',
            version: 'latest',
            path: eccFeRoot,
            executable: 'bin/ecc-fe',
            detected_executables: ['bin/ecc-fe'],
            active: true,
            managed: true,
          },
        },
      }),
      'utf8',
    )
    const service = new ResourceManagerService({
      registryUrl: `file://${registryPath}`,
      resourcesDir,
      toolsDir,
      pdksDir: join(root, 'data', 'pdks'),
    })

    await expect(service.getResource('tool:ecc-fe')).resolves.toMatchObject({
      id: 'tool:ecc-fe',
      status: 'invalid',
      active: false,
      error: 'Installed resource is missing required files: bin/ecc-fe',
      health: expect.objectContaining({
        status: 'invalid',
        missing_markers: ['bin/ecc-fe'],
      }),
    })

    if (process.platform !== 'win32') {
      await rm(join(eccFeRoot, 'bin', 'ecc-fe'), { recursive: true })
      await writeFile(join(eccFeRoot, 'bin', 'ecc-fe'), '#!/bin/sh\n', 'utf8')
      await chmod(join(eccFeRoot, 'bin', 'ecc-fe'), 0o644)

      await expect(service.getResource('tool:ecc-fe')).resolves.toMatchObject({
        status: 'invalid',
        active: false,
        health: expect.objectContaining({
          status: 'invalid',
          missing_markers: ['bin/ecc-fe'],
        }),
      })
    }
  })

  it('marks installed tools as invalid when marker filesystem types are wrong', async () => {
    const root = await createTempDir('ecos-resources-')
    const registryPath = join(root, 'registry.json')
    const dirs = testResourceDirs(root)
    const eccFeRoot = join(dirs.toolsDir, 'ecc-fe', 'latest')
    const verilatorRoot = join(dirs.toolsDir, 'verilator', '5.050')
    const customCpuRoot = join(dirs.toolsDir, 'ecc-fe-cpu-custom', 'latest')
    const difftestRoot = join(dirs.toolsDir, 'ecc-fe-difftest-ref', 'latest')
    const smokeTestRoot = join(dirs.toolsDir, 'ecc-fe-test-smoke', 'latest')

    await mkdir(join(eccFeRoot, 'bin'), { recursive: true })
    await writeFile(join(eccFeRoot, 'bin', 'ecc-fe'), '#!/bin/sh\n', 'utf8')
    await chmod(join(eccFeRoot, 'bin', 'ecc-fe'), 0o755)
    await writeFile(join(eccFeRoot, 'fecompiler'), 'not a directory\n', 'utf8')

    await mkdir(join(verilatorRoot, 'bin'), { recursive: true })
    await mkdir(join(verilatorRoot, 'share', 'verilator', 'include', 'verilated.cpp'), {
      recursive: true,
    })
    for (const executable of ['verilator', 'verilator_bin']) {
      await writeFile(join(verilatorRoot, 'bin', executable), '#!/bin/sh\n', 'utf8')
      await chmod(join(verilatorRoot, 'bin', executable), 0o755)
    }

    await mkdir(customCpuRoot, { recursive: true })
    await writeFile(join(customCpuRoot, 'thirdparty'), 'not a directory\n', 'utf8')
    await mkdir(join(difftestRoot, 'tools', 'riscv32-spike-so'), { recursive: true })
    await mkdir(smokeTestRoot, { recursive: true })
    await writeFile(join(smokeTestRoot, 'tests'), 'not a directory\n', 'utf8')

    await writeFile(
      registryPath,
      JSON.stringify({ schema_version: 2, tools: [], pdks: [] }),
      'utf8',
    )
    await writeTestManifest(root, {
      'tool:ecc-fe': {
        type: 'tool',
        name: 'ecc-fe',
        version: 'latest',
        path: eccFeRoot,
        executable: 'bin/ecc-fe',
        detected_executables: ['bin/ecc-fe'],
        active: true,
        managed: true,
      },
      'tool:verilator': {
        type: 'tool',
        name: 'verilator',
        version: '5.050',
        path: verilatorRoot,
        executable: 'bin/verilator',
        detected_executables: ['bin/verilator', 'bin/verilator_bin'],
        active: true,
        managed: true,
      },
      'tool:ecc-fe-cpu-custom': {
        type: 'tool',
        name: 'ecc-fe-cpu-custom',
        version: 'latest',
        path: customCpuRoot,
        executable: '',
        detected_executables: [],
        active: true,
        managed: true,
      },
      'tool:ecc-fe-difftest-ref': {
        type: 'tool',
        name: 'ecc-fe-difftest-ref',
        version: 'latest',
        path: difftestRoot,
        executable: '',
        detected_executables: [],
        active: true,
        managed: true,
      },
      'tool:ecc-fe-test-smoke': {
        type: 'tool',
        name: 'ecc-fe-test-smoke',
        version: 'latest',
        path: smokeTestRoot,
        executable: '',
        detected_executables: [],
        active: true,
        managed: true,
      },
    })
    const service = new ResourceManagerService({
      registryUrl: `file://${registryPath}`,
      ...dirs,
    })

    await expect(service.getResource('tool:ecc-fe')).resolves.toMatchObject({
      status: 'invalid',
      active: false,
      health: expect.objectContaining({
        status: 'invalid',
        missing_markers: ['fecompiler'],
      }),
    })
    await expect(service.getResource('tool:verilator')).resolves.toMatchObject({
      status: 'invalid',
      active: false,
      health: expect.objectContaining({
        status: 'invalid',
        missing_markers: ['share/verilator/include/verilated.cpp'],
      }),
    })
    await expect(service.getResource('tool:ecc-fe-cpu-custom')).resolves.toMatchObject({
      status: 'invalid',
      active: false,
      health: expect.objectContaining({
        status: 'invalid',
        missing_markers: ['thirdparty'],
      }),
    })
    await expect(service.getResource('tool:ecc-fe-difftest-ref')).resolves.toMatchObject({
      status: 'invalid',
      active: false,
      health: expect.objectContaining({
        status: 'invalid',
        missing_markers: ['tools/riscv32-spike-so'],
      }),
    })
    await expect(service.getResource('tool:ecc-fe-test-smoke')).resolves.toMatchObject({
      status: 'invalid',
      active: false,
      health: expect.objectContaining({
        status: 'invalid',
        missing_markers: ['tests'],
      }),
    })
  })

  it('marks the RISC-V toolchain invalid when objdump is missing', async () => {
    const root = await createTempDir('ecos-resources-')
    const registryPath = join(root, 'registry.json')
    const resourcesDir = join(root, 'state', 'resources')
    const toolsDir = join(root, 'data', 'tools')
    const riscvRoot = join(toolsDir, 'riscv-toolchain', '2026.06.06')
    await mkdir(join(riscvRoot, 'bin'), { recursive: true })
    await mkdir(resourcesDir, { recursive: true })

    const presentExecutables = [
      'riscv64-unknown-elf-gcc',
      'riscv64-unknown-elf-ld',
      'riscv64-unknown-elf-objcopy',
    ]
    for (const executable of presentExecutables) {
      await writeFile(join(riscvRoot, 'bin', executable), '#!/bin/sh\n', 'utf8')
      await chmod(join(riscvRoot, 'bin', executable), 0o755)
    }
    await writeFile(
      registryPath,
      JSON.stringify({
        schema_version: 2,
        tools: [
          {
            name: 'riscv-toolchain',
            display_name: 'RISC-V GCC & Binutils Toolchain',
            description: 'RISC-V compiler and binary utilities',
            category: 'toolchain',
            homepage: 'https://github.com/riscv-collab/riscv-gnu-toolchain',
            versions: [
              {
                version: '2026.06.06',
                platforms: {
                  'all-platform': {
                    url: 'https://example.com/riscv-toolchain.tar.xz',
                    sha256: 'a'.repeat(64),
                    size: 1024,
                  },
                },
              },
            ],
          },
        ],
        pdks: [],
      }),
      'utf8',
    )
    await writeFile(
      join(resourcesDir, 'manifest.json'),
      JSON.stringify({
        schema_version: 1,
        installed: {
          'tool:riscv-toolchain': {
            type: 'tool',
            name: 'riscv-toolchain',
            version: '2026.06.06',
            path: riscvRoot,
            executable: 'bin/riscv64-unknown-elf-gcc',
            detected_executables: presentExecutables.map(
              (executable) => `bin/${executable}`,
            ),
            active: true,
            managed: true,
          },
        },
      }),
      'utf8',
    )
    const service = new ResourceManagerService({
      registryUrl: `file://${registryPath}`,
      resourcesDir,
      toolsDir,
      pdksDir: join(root, 'data', 'pdks'),
    })

    await expect(service.getResource('tool:riscv-toolchain')).resolves.toMatchObject({
      id: 'tool:riscv-toolchain',
      status: 'invalid',
      active: false,
      error:
        'Installed resource is missing required files: bin/riscv64-unknown-elf-objdump',
      health: expect.objectContaining({
        status: 'invalid',
        missing_markers: ['bin/riscv64-unknown-elf-objdump'],
      }),
    })
  })

  it('builds a runtime env from active healthy Resource Manager resources', async () => {
    const root = await createTempDir('ecos-resources-')
    const resourcesDir = join(root, 'state', 'resources')
    const toolsDir = join(root, 'data', 'tools')
    const pdksDir = join(root, 'data', 'pdks')
    const packagedBin = join(root, 'packaged', 'binaries')
    const yosysRoot = join(toolsDir, 'yosys', '2026-05-13')
    const slangRoot = join(toolsDir, 'slang', '10.0')
    const verilatorRoot = join(toolsDir, 'verilator', '5.050')
    const eccFeRoot = join(toolsDir, 'ecc-fe', '0.1.0-alpha.0-ecos')
    const eccFeSocRoot = join(toolsDir, 'ecc-fe-soc-ysyx-am', '0.1.0-alpha.0-ecos')
    const eccFeExamplesRoot = join(toolsDir, 'ecc-fe-examples', '0.1.0-alpha.0-ecos')
    const riscvRoot = join(toolsDir, 'riscv-toolchain', 'rv32')
    const surferRoot = join(toolsDir, 'surfer', '0.4.0')
    const duplicateRoot = join(toolsDir, 'duplicate', '1.0')
    const inactiveRoot = join(toolsDir, 'inactive', '1.0')
    const missingRoot = join(toolsDir, 'missing', '1.0')
    const ics55Root = join(pdksDir, 'ics55', '2.0.0')
    await mkdir(join(yosysRoot, 'bin'), { recursive: true })
    await mkdir(join(slangRoot, 'bin'), { recursive: true })
    await createInstalledVerilatorRoot(verilatorRoot)
    await createInstalledEccFeRoot(eccFeRoot)
    await createInstalledEccFeSocRoot(eccFeSocRoot)
    await mkdir(join(eccFeExamplesRoot, 'examples', 'ysyx_00000000', 'rtl'), {
      recursive: true,
    })
    await mkdir(join(riscvRoot, 'bin'), { recursive: true })
    await mkdir(surferRoot, { recursive: true })
    await mkdir(join(duplicateRoot, 'bin'), { recursive: true })
    await mkdir(join(inactiveRoot, 'bin'), { recursive: true })
    await createPdkRoot(ics55Root)
    await mkdir(resourcesDir, { recursive: true })
    await writeFile(join(yosysRoot, 'bin', 'yosys'), '#!/bin/sh\n', 'utf8')
    await writeFile(join(yosysRoot, 'bin', 'verilator'), '#!/bin/sh\n', 'utf8')
    await writeFile(join(slangRoot, 'bin', 'slang'), '#!/bin/sh\n', 'utf8')
    await writeFile(
      join(riscvRoot, 'bin', 'riscv32-unknown-elf-gcc'),
      '#!/bin/sh\n',
      'utf8',
    )
    for (const executable of [
      'riscv64-unknown-elf-gcc',
      'riscv64-unknown-elf-ld',
      'riscv64-unknown-elf-objdump',
      'riscv64-unknown-elf-objcopy',
    ]) {
      await writeFile(join(riscvRoot, 'bin', executable), '#!/bin/sh\n', 'utf8')
      await chmod(join(riscvRoot, 'bin', executable), 0o755)
    }
    await writeFile(
      join(eccFeExamplesRoot, 'examples', 'ysyx_00000000', 'filelist.cpu.f'),
      '+define+ECOS_DIFFTEST\nrtl/ysyx_00000000_difftest.sv\nrtl/ysyx_00000000.sv\n',
      'utf8',
    )
    await writeFile(
      join(
        eccFeExamplesRoot,
        'examples',
        'ysyx_00000000',
        'rtl',
        'ysyx_00000000_difftest.sv',
      ),
      'module ysyx_00000000_difftest; endmodule\n',
      'utf8',
    )
    await writeFile(
      join(eccFeExamplesRoot, 'examples', 'ysyx_00000000', 'rtl', 'ysyx_00000000.sv'),
      'module ysyx_00000000; endmodule\n',
      'utf8',
    )
    await writeFile(join(surferRoot, 'index.html'), '<!doctype html>\n', 'utf8')
    await writeFile(
      join(surferRoot, 'integration.js'),
      'function register_message_listener() {}\n',
      'utf8',
    )
    await writeFile(
      join(surferRoot, 'surfer.js'),
      'export default async function init() {}\n',
      'utf8',
    )
    await writeFile(join(surferRoot, 'surfer_bg.wasm'), 'wasm', 'utf8')
    await writeFile(join(duplicateRoot, 'bin', 'duplicate'), '#!/bin/sh\n', 'utf8')
    await writeFile(join(inactiveRoot, 'bin', 'inactive'), '#!/bin/sh\n', 'utf8')
    await chmod(join(yosysRoot, 'bin', 'yosys'), 0o755)
    await chmod(join(yosysRoot, 'bin', 'verilator'), 0o755)
    await chmod(join(slangRoot, 'bin', 'slang'), 0o755)
    await chmod(join(riscvRoot, 'bin', 'riscv32-unknown-elf-gcc'), 0o755)
    await chmod(join(duplicateRoot, 'bin', 'duplicate'), 0o755)
    await chmod(join(inactiveRoot, 'bin', 'inactive'), 0o755)
    await writeFile(
      join(resourcesDir, 'manifest.json'),
      JSON.stringify({
        schema_version: 1,
        installed: {
          'tool:yosys': {
            type: 'tool',
            name: 'yosys',
            version: '2026-05-13',
            path: yosysRoot,
            executable: 'bin/yosys',
            detected_executables: ['bin/yosys', 'bin/verilator'],
            active: true,
            managed: true,
          },
          'tool:duplicate': {
            type: 'tool',
            name: 'duplicate',
            version: '1.0',
            path: duplicateRoot,
            executable: 'bin/duplicate',
            active: true,
            managed: true,
          },
          'tool:slang': {
            type: 'tool',
            name: 'slang',
            version: '10.0',
            path: slangRoot,
            executable: 'bin/slang',
            active: true,
            managed: true,
          },
          'tool:verilator': {
            type: 'tool',
            name: 'verilator',
            version: '5.050',
            path: verilatorRoot,
            executable: 'bin/verilator',
            active: true,
            managed: true,
          },
          'tool:ecc-fe': {
            type: 'tool',
            name: 'ecc-fe',
            version: '0.1.0-alpha.0-ecos',
            path: eccFeRoot,
            executable: 'bin/ecc-fe',
            detected_executables: ['bin/ecc-fe'],
            active: true,
            managed: true,
          },
          'tool:ecc-fe-soc-ysyx-am': {
            type: 'tool',
            name: 'ecc-fe-soc-ysyx-am',
            version: '0.1.0-alpha.0-ecos',
            path: eccFeSocRoot,
            sha256: 'b'.repeat(64),
            executable: '',
            detected_executables: [],
            active: true,
            managed: true,
          },
          'tool:ecc-fe-examples': {
            type: 'tool',
            name: 'ecc-fe-examples',
            version: '0.1.0-alpha.0-ecos',
            path: eccFeExamplesRoot,
            executable: '',
            detected_executables: [],
            active: true,
            managed: true,
          },
          'tool:riscv-toolchain': {
            type: 'tool',
            name: 'riscv-toolchain',
            version: 'rv32',
            path: riscvRoot,
            executable: 'bin/riscv32-unknown-elf-gcc',
            detected_executables: ['bin/riscv32-unknown-elf-gcc'],
            active: true,
            managed: true,
          },
          'tool:surfer': {
            type: 'tool',
            name: 'surfer',
            version: '0.4.0',
            path: surferRoot,
            executable: 'index.html',
            active: true,
            managed: true,
          },
          'tool:inactive': {
            type: 'tool',
            name: 'inactive',
            version: '1.0',
            path: inactiveRoot,
            executable: 'bin/inactive',
            active: false,
            managed: true,
          },
          'tool:missing': {
            type: 'tool',
            name: 'missing',
            version: '1.0',
            path: missingRoot,
            executable: 'bin/missing',
            active: true,
            managed: true,
          },
          'pdk:ics55': {
            type: 'pdk',
            id: 'ics55',
            name: 'ICsprout 55nm',
            pdk_id: 'ics55',
            version: '2.0.0',
            path: ics55Root,
            canonical_path: ics55Root,
            active: true,
            managed: true,
            health: 'ok',
          },
        },
      }),
      'utf8',
    )
    const service = new ResourceManagerService({
      resourcesDir,
      toolsDir,
      pdksDir,
    })
    const baseEnv = {
      PATH: [
        packagedBin,
        join(duplicateRoot, 'bin'),
        '/usr/bin',
        join(yosysRoot, 'bin'),
      ].join(':'),
      ECOS_ELECTRON_OSS_CAD_DIR: '/packaged/oss-cad-suite',
      KEEP_ME: 'yes',
    }

    const env = await service.createRuntimeEnv(baseEnv, { platform: 'linux' })

    expect(baseEnv.PATH).toBe(
      [packagedBin, join(duplicateRoot, 'bin'), '/usr/bin', join(yosysRoot, 'bin')].join(
        ':',
      ),
    )
    expect(env).not.toBe(baseEnv)
    expect(env.PATH?.split(':')).toEqual([
      packagedBin,
      join(verilatorRoot, 'bin'),
      join(yosysRoot, 'bin'),
      join(duplicateRoot, 'bin'),
      join(slangRoot, 'bin'),
      join(eccFeRoot, 'bin'),
      join(riscvRoot, 'bin'),
      '/usr/bin',
    ])
    expect(env.CHIPCOMPILER_OSS_CAD_DIR).toBe(yosysRoot)
    expect(env.ECOS_ELECTRON_OSS_CAD_DIR).toBe(yosysRoot)
    expect(env.ECOS_SLANG).toBe(join(slangRoot, 'bin', 'slang'))
    expect(env.ECOS_VERILATOR).toBe(join(verilatorRoot, 'bin', 'verilator'))
    expect(env.VERILATOR_ROOT).toBe(join(verilatorRoot, 'share', 'verilator'))
    expect(env.ECOS_FE_CLI).toBe(join(eccFeRoot, 'bin', 'ecc-fe'))
    expect(env.ECOS_FE_COMPILER_ROOT).toBe(eccFeRoot)
    expect(env.CHIPCOMPILER_ECC_FE_ROOT).toBe(eccFeRoot)
    const dev = await service.createRuntimeEnv(
      { ...baseEnv, ECOS_FE_DEV_ROOT: eccFeRoot },
      { platform: 'linux', designTool: 'frontend' },
    )
    expect(dev.PATH?.split(':').slice(0, 2)).toEqual([
      packagedBin,
      join(eccFeRoot, 'bin'),
    ])
    expect(dev.ECOS_FE_CLI).toBe(join(eccFeRoot, 'bin', 'ecc-fe'))
    expect(dev.ECOS_FE_RUNTIME_SHA256).toBeUndefined()
    expect(env.ECOS_FE_RESOURCE_ROOTS).toBe(`${eccFeSocRoot}:${eccFeExamplesRoot}`)
    expect(env.ECOS_FE_SOC_ROOT).toBe(eccFeSocRoot)
    expect(env.ECOS_FE_RESOURCE_SHA256S).toBeUndefined()
    const frontend = await service.createRuntimeEnv(baseEnv, {
      platform: 'linux',
      designTool: 'frontend',
    })
    expect(frontend.ECOS_FE_RESOURCE_SHA256S).toBe('b'.repeat(64) + ',')
    expect(env.RISCV_PREFIX).toBe('riscv32-unknown-elf-')
    expect(env.RISCV).toBe(riscvRoot)
    expect(env.RISCV_TOOLCHAIN).toBe(riscvRoot)
    expect(env.ECOS_SURFER_ASSETS_PATH).toBe(surferRoot)
    expect(env.CHIPCOMPILER_ICS55_PDK_ROOT).toBeUndefined()
    expect(env.ICS55_PDK_ROOT).toBeUndefined()
    expect(env.KEEP_ME).toBe('yes')
    expect(env.PATH).not.toContain(join(inactiveRoot, 'bin'))
    expect(env.PATH).not.toContain(join(missingRoot, 'bin'))
  })

  it('resolves OSS CAD Suite Yosys and Verilator executables separately', async () => {
    const root = await createTempDir('ecos-resources-')
    const resourcesDir = join(root, 'state', 'resources')
    const toolsDir = join(root, 'data', 'tools')
    const pdksDir = join(root, 'data', 'pdks')
    const ossRoot = join(toolsDir, 'yosys', '2026-05-13')
    await mkdir(join(ossRoot, 'bin'), { recursive: true })
    await mkdir(join(ossRoot, 'share', 'verilator'), { recursive: true })
    await mkdir(resourcesDir, { recursive: true })
    await writeFile(join(ossRoot, 'bin', 'yosys'), '#!/bin/sh\n', 'utf8')
    await writeFile(join(ossRoot, 'bin', 'verilator'), '#!/bin/sh\n', 'utf8')
    await chmod(join(ossRoot, 'bin', 'yosys'), 0o755)
    await chmod(join(ossRoot, 'bin', 'verilator'), 0o755)
    await writeFile(
      join(resourcesDir, 'manifest.json'),
      JSON.stringify({
        schema_version: 1,
        installed: {
          'tool:yosys': {
            type: 'tool',
            name: 'yosys',
            version: '2026-05-13',
            path: ossRoot,
            executable: 'bin/yosys',
            detected_executables: ['bin/yosys', 'bin/verilator'],
            active: true,
            managed: true,
          },
        },
      }),
      'utf8',
    )
    const service = new ResourceManagerService({
      resourcesDir,
      toolsDir,
      pdksDir,
    })

    const env = await service.createRuntimeEnv(
      { PATH: '/usr/bin' },
      { platform: 'linux' },
    )

    expect(env.CHIPCOMPILER_OSS_CAD_DIR).toBe(ossRoot)
    expect(env.ECOS_ELECTRON_OSS_CAD_DIR).toBe(ossRoot)
    expect(env.ECOS_VERILATOR).toBe(join(ossRoot, 'bin', 'verilator'))
    expect(env.ECOS_VERILATOR).not.toBe(join(ossRoot, 'bin', 'yosys'))
    expect(env.VERILATOR_ROOT).toBe(join(ossRoot, 'share', 'verilator'))
    expect(env.PATH?.split(':')).toEqual([join(ossRoot, 'bin'), '/usr/bin'])
  })

  it('resolves Review tools and prioritizes standalone Slang for frontend workspaces', async () => {
    const root = await createTempDir('ecos-resources-')
    const registryPath = join(root, 'registry.json')
    await writeYosysRegistry(registryPath)
    const dirs = testResourceDirs(root)
    const service = new ResourceManagerService({
      ...dirs,
      registryUrl: 'file://' + registryPath,
    })
    const installed: Record<string, unknown> = {}
    for (const name of ['slang', 'clockcross', 'rtl-buddy-cdc', 'yosys']) {
      const path = join(dirs.toolsDir, name, '1')
      await mkdir(join(path, 'bin'), { recursive: true })
      const executables = name === 'yosys' ? ['bin/yosys', 'bin/slang'] : ['bin/' + name]
      for (const file of executables)
        await writeFile(join(path, file), '#!/bin/sh\n', { mode: 0o755 })
      installed['tool:' + name] = {
        type: 'tool',
        name,
        version: '1',
        path,
        executable: executables[0],
        detected_executables: executables,
        active: true,
        managed: true,
      }
    }
    await mkdir(dirs.resourcesDir, { recursive: true })
    await writeFile(
      join(dirs.resourcesDir, 'manifest.json'),
      JSON.stringify({ schema_version: 1, installed }),
    )
    const options = { platform: 'linux', designTool: 'frontend' } as const
    const env = await service.createRuntimeEnv({ PATH: '/usr/bin' }, options)
    expect(env.ECOS_SLANG).toBe(join(dirs.toolsDir, 'slang/1/bin/slang'))
    expect(env.ECOS_CLOCKCROSS).toBe(join(dirs.toolsDir, 'clockcross/1/bin/clockcross'))
    expect(env.ECOS_RTL_BUDDY_CDC).toBe(
      join(dirs.toolsDir, 'rtl-buddy-cdc/1/bin/rtl-buddy-cdc'),
    )
    const explicit = await service.createRuntimeEnv(
      { ECOS_CLOCKCROSS: '/custom/clockcross' },
      options,
    )
    expect(explicit.ECOS_CLOCKCROSS).toBe('/custom/clockcross')
    const backend = await service.createRuntimeEnv(
      {},
      { platform: 'linux', designTool: 'backend' },
    )
    expect(backend.ECOS_CLOCKCROSS).toBeUndefined()
    const sta = join(root, 'local-opensta')
    await mkdir(join(sta, 'bin'), { recursive: true })
    await writeFile(join(sta, 'bin/sta'), '#!/bin/sh\n', { mode: 0o755 })
    await service.importLocalPath('tool:sta', sta)
    const refreshed = await service.createRuntimeEnv({}, options)
    expect(refreshed.PATH?.split(':')).toContain(join(sta, 'bin'))
  })

  it('prefers standalone Verilator regardless of Resource Manager manifest order', async () => {
    const root = await createTempDir('ecos-resources-')
    const resourcesDir = join(root, 'state', 'resources')
    const toolsDir = join(root, 'data', 'tools')
    const ossRoot = join(toolsDir, 'yosys', '2026-05-13')
    const verilatorRoot = join(toolsDir, 'verilator', '5.050')
    await mkdir(join(ossRoot, 'bin'), { recursive: true })
    await mkdir(join(ossRoot, 'share', 'verilator'), { recursive: true })
    await createInstalledVerilatorRoot(verilatorRoot)
    await mkdir(resourcesDir, { recursive: true })
    await writeFile(join(ossRoot, 'bin', 'yosys'), '#!/bin/sh\n', 'utf8')
    await writeFile(join(ossRoot, 'bin', 'verilator'), '#!/bin/sh\n', 'utf8')
    await chmod(join(ossRoot, 'bin', 'yosys'), 0o755)
    await chmod(join(ossRoot, 'bin', 'verilator'), 0o755)
    await writeFile(
      join(resourcesDir, 'manifest.json'),
      JSON.stringify({
        schema_version: 1,
        installed: {
          'tool:verilator': {
            type: 'tool',
            name: 'verilator',
            version: '5.050',
            path: verilatorRoot,
            executable: 'bin/verilator',
            detected_executables: ['bin/verilator', 'bin/verilator_bin'],
            active: true,
            managed: true,
          },
          'tool:yosys': {
            type: 'tool',
            name: 'yosys',
            version: '2026-05-13',
            path: ossRoot,
            executable: 'bin/yosys',
            detected_executables: ['bin/yosys', 'bin/verilator'],
            active: true,
            managed: true,
          },
        },
      }),
      'utf8',
    )
    const service = new ResourceManagerService({
      resourcesDir,
      toolsDir,
      pdksDir: join(root, 'data', 'pdks'),
    })

    const env = await service.createRuntimeEnv(
      { PATH: '/usr/bin' },
      { platform: 'linux' },
    )

    expect(env.ECOS_VERILATOR).toBe(join(verilatorRoot, 'bin', 'verilator'))
    expect(env.VERILATOR_ROOT).toBe(join(verilatorRoot, 'share', 'verilator'))
    expect(env.PATH?.split(':')).toEqual([
      join(verilatorRoot, 'bin'),
      join(ossRoot, 'bin'),
      '/usr/bin',
    ])
  })

  it('skips incomplete standalone Verilator resources at runtime', async () => {
    const root = await createTempDir('ecos-resources-')
    const resourcesDir = join(root, 'state', 'resources')
    const toolsDir = join(root, 'data', 'tools')
    const verilatorRoot = join(toolsDir, 'verilator', '5.050')
    await mkdir(join(verilatorRoot, 'bin'), { recursive: true })
    await mkdir(resourcesDir, { recursive: true })
    await writeFile(join(verilatorRoot, 'bin', 'verilator'), '#!/bin/sh\n', 'utf8')
    await chmod(join(verilatorRoot, 'bin', 'verilator'), 0o755)
    await writeFile(
      join(resourcesDir, 'manifest.json'),
      JSON.stringify({
        schema_version: 1,
        installed: {
          'tool:verilator': {
            type: 'tool',
            name: 'verilator',
            version: '5.050',
            path: verilatorRoot,
            executable: 'bin/verilator',
            detected_executables: ['bin/verilator'],
            active: true,
            managed: true,
          },
        },
      }),
      'utf8',
    )
    const service = new ResourceManagerService({
      resourcesDir,
      toolsDir,
      pdksDir: join(root, 'data', 'pdks'),
    })

    const env = await service.createRuntimeEnv(
      { PATH: '/usr/bin' },
      { platform: 'linux' },
    )

    expect(env.ECOS_VERILATOR).toBeUndefined()
    expect(env.VERILATOR_ROOT).toBeUndefined()
    expect(env.PATH).toBe('/usr/bin')
  })

  it('recovers runtime tools when an old manifest points at the wrong executable path', async () => {
    const root = await createTempDir('ecos-resources-')
    const resourcesDir = join(root, 'state', 'resources')
    const toolsDir = join(root, 'data', 'tools')
    const pdksDir = join(root, 'data', 'pdks')
    const slangRoot = join(toolsDir, 'slang', '11.0')
    await mkdir(slangRoot, { recursive: true })
    await mkdir(resourcesDir, { recursive: true })
    await writeFile(join(slangRoot, 'slang'), '#!/bin/sh\n', 'utf8')
    await chmod(join(slangRoot, 'slang'), 0o755)
    await writeFile(
      join(resourcesDir, 'manifest.json'),
      JSON.stringify({
        schema_version: 1,
        installed: {
          'tool:slang': {
            type: 'tool',
            name: 'slang',
            version: '11.0',
            path: slangRoot,
            executable: 'bin/slang',
            detected_executables: [],
            active: true,
            managed: true,
          },
        },
      }),
      'utf8',
    )
    const service = new ResourceManagerService({
      resourcesDir,
      toolsDir,
      pdksDir,
    })

    const env = await service.createRuntimeEnv(
      { PATH: '/usr/bin' },
      { platform: 'linux' },
    )

    expect(env.ECOS_SLANG).toBe(join(slangRoot, 'slang'))
    expect(env.PATH?.split(':')).toEqual([slangRoot, '/usr/bin'])
  })

  it('serializes runtime migration and caches only the parsed manifest until its stamp changes', async () => {
    const root = await createTempDir('ecos-runtime-manifest-')
    const dirs = testResourceDirs(root)
    const path = join(dirs.resourcesDir, 'manifest.json')
    await writeTestManifest(root, {})
    const manifestWriter = vi.fn(async (file: string, content: string) =>
      writeFile(file, content),
    )
    const service = new ResourceManagerService({ ...dirs, manifestWriter })
    const env = (PATH: string) =>
      service.createRuntimeEnv({ PATH }, { platform: 'linux' })
    const [first, second] = await Promise.all([env('/one'), env('/two')])
    expect(manifestWriter).toHaveBeenCalledOnce()
    expect(first.PATH).toBe('/one')
    expect(second.PATH).toBe('/two')
    first.PATH = 'mutated'
    const migrated = await readFile(path, 'utf8')
    expect(JSON.parse(migrated).schema_version).toBe(3)
    const parse = vi.spyOn(JSON, 'parse')
    try {
      expect((await env('/one')).PATH).toBe('/one')
      await env('/one')
      expect(parse.mock.calls.filter(([text]) => text === migrated)).toHaveLength(0)
      await writeFile(path, migrated + '\n')
      await env('/one')
      expect(parse).toHaveBeenCalledWith(migrated + '\n')
    } finally {
      parse.mockRestore()
    }
  })

  it('cancels an unused HTTP error stream before reporting a failed asset', async () => {
    const root = await createTempDir('ecos-http-stream-')
    const registryPath = join(root, 'registry.json')
    await writeYosysRegistry(registryPath, {
      url: 'https://example.com/asset.tar',
      version: '0.61',
    })
    const cancel = vi.fn()
    const service = new ResourceManagerService({
      ...testResourceDirs(root),
      registryUrl: `file://${registryPath}`,
      fetchImpl: async () =>
        new Response(new ReadableStream({ cancel }), { status: 404 }),
    })
    await expect(service.installResource('tool:yosys', '0.61')).rejects.toThrow('404')
    expect(cancel).toHaveBeenCalledOnce()
  })

  it('preserves pre-resolved ECC runtime env when no Resource Manager manifest exists', async () => {
    const root = await createTempDir('ecos-resources-')
    const service = new ResourceManagerService({
      resourcesDir: join(root, 'state', 'resources'),
      toolsDir: join(root, 'data', 'tools'),
      pdksDir: join(root, 'data', 'pdks'),
    })
    const baseEnv = {
      PATH: '/usr/bin',
      ECOS_ELECTRON_OSS_CAD_DIR: '/packaged/oss-cad-suite',
      CHIPCOMPILER_ECC_PLACEOPT_ROOT: '/packaged/ecc-placeopt',
    }

    const env = await service.createRuntimeEnv(baseEnv, { platform: 'linux' })

    expect(env).toEqual(baseEnv)
    expect(env).not.toBe(baseEnv)
  })

  it('installs a managed tool and emits progress without using the legacy server', async () => {
    const root = await createTempDir('ecos-resources-')
    const archive = await createFixtureArchive(root)
    const registryPath = join(root, 'registry.json')
    await writeFile(
      registryPath,
      JSON.stringify({
        schema_version: 2,
        tools: [
          {
            name: 'yosys',
            display_name: 'Yosys',
            description: 'RTL synthesis',
            category: 'synthesis',
            homepage: '',
            versions: [
              {
                version: '0.61',
                platforms: {
                  'all-platform': {
                    url: `file://${archive.path}`,
                    sha256: archive.sha256,
                    size: archive.size,
                  },
                },
              },
            ],
          },
        ],
        pdks: [],
      }),
      'utf8',
    )
    const extract = vi.fn(async (_archivePath: string, destination: string) => {
      await mkdir(join(destination, 'bin'), { recursive: true })
      const executable = join(destination, 'bin', 'yosys')
      await writeFile(executable, '#!/bin/sh\n', 'utf8')
      await chmod(executable, 0o755)
    })
    const verifySha256 = vi.fn(async () => true)
    const service = new ResourceManagerService({
      registryUrl: `file://${registryPath}`,
      resourcesDir: join(root, 'state', 'resources'),
      toolsDir: join(root, 'data', 'tools'),
      pdksDir: join(root, 'data', 'pdks'),
      archiveExtractor: extract,
      sha256Verifier: verifySha256,
    })
    const progress = vi.fn()

    await expect(
      service.installResource('tool:yosys', '0.61', progress),
    ).resolves.toEqual({
      status: 'started',
      resource_id: 'tool:yosys',
      version: '0.61',
    })

    const installed = await service.getResource('tool:yosys')
    expect(installed).toMatchObject({
      id: 'tool:yosys',
      status: 'installed',
      installed_version: '0.61',
      path: join(root, 'data', 'tools', 'yosys', '0.61'),
      size: archive.size,
      actions: ['uninstall'],
    })
    expect(progress).toHaveBeenCalledWith(
      expect.objectContaining({
        resource_id: 'tool:yosys',
        phase: 'downloading',
      }),
    )
    expect(progress).toHaveBeenLastCalledWith(
      expect.objectContaining({
        resource_id: 'tool:yosys',
        phase: 'done',
        progress: 1,
      }),
    )
    expect(extract).toHaveBeenCalledTimes(1)
    expect(verifySha256).toHaveBeenCalledTimes(1)

    const manifest = JSON.parse(
      await readFile(join(root, 'state', 'resources', 'manifest.json'), 'utf8'),
    ) as {
      installed: Record<string, { detected_executables?: string[]; executable?: string }>
    }
    expect(manifest.installed['tool:yosys']).toMatchObject({
      version: '0.61',
      managed: true,
      size: archive.size,
      detected_executables: ['bin/yosys'],
      executable: 'bin/yosys',
    })
  })

  it('installs managed tool archives with safe internal links', async () => {
    const root = await createTempDir('ecos-resources-')
    const archive = await createYosysArchiveWithInternalLinks(root)
    const registryPath = join(root, 'registry.json')
    await writeYosysRegistry(registryPath, {
      url: `file://${archive.path}`,
      sha256: archive.sha256,
      size: archive.size,
      version: '0.61',
      stripPrefix: 'yosys-runtime',
    })
    const dirs = testResourceDirs(root)
    const service = new ResourceManagerService({
      registryUrl: `file://${registryPath}`,
      ...dirs,
    })

    await expect(service.installResource('tool:yosys', '0.61')).resolves.toEqual({
      status: 'started',
      resource_id: 'tool:yosys',
      version: '0.61',
    })

    const installedRoot = join(dirs.toolsDir, 'yosys', '0.61')
    await expect(
      readFile(join(installedRoot, 'bin', 'yosys-alias'), 'utf8'),
    ).resolves.toBe('#!/bin/sh\n')
    await expect(
      readFile(join(installedRoot, 'bin', 'yosys-hardlink'), 'utf8'),
    ).resolves.toBe('#!/bin/sh\n')
    await expect(
      readFile(join(installedRoot, 'share', 'nested', 'target-link.txt'), 'utf8'),
    ).resolves.toBe('target\n')
  })

  it('lists an unmanaged local registry tool as local with a replace install action', async () => {
    const root = await createTempDir('ecos-resources-')
    const registryPath = join(root, 'registry.json')
    const localYosys = join(root, 'local', 'oss-cad-suite')
    await createLocalYosysRoot(localYosys)
    await writeYosysRegistry(registryPath)
    await writeTestManifest(root, {
      'tool:yosys': localYosysEntry(localYosys),
    })
    const dirs = testResourceDirs(root)
    const service = new ResourceManagerService({
      registryUrl: `file://${registryPath}`,
      ...dirs,
    })

    await expect(service.getResource('tool:yosys')).resolves.toMatchObject({
      id: 'tool:yosys',
      type: 'tool',
      status: 'installed',
      source: 'local',
      installed_version: '0.66+154',
      available_versions: ['2026-05-13'],
      active: true,
      active_version: '0.66+154',
      path: localYosys,
      actions: ['install', 'remove_reference'],
      health: expect.objectContaining({
        managed: false,
      }),
    })
  })

  it('does not offer replace for an unmanaged local registry tool without a usable platform asset', async () => {
    const root = await createTempDir('ecos-resources-')
    const registryPath = join(root, 'registry.json')
    const localYosys = join(root, 'local', 'oss-cad-suite')
    await createLocalYosysRoot(localYosys)
    await writeYosysRegistry(registryPath, {
      platforms: {
        'unsupported-platform': {
          url: 'file:///tmp/yosys.tar',
          sha256: 'managed-sha',
          size: 12,
        },
      },
    })
    await writeTestManifest(root, {
      'tool:yosys': localYosysEntry(localYosys),
    })
    const dirs = testResourceDirs(root)
    const service = new ResourceManagerService({
      registryUrl: `file://${registryPath}`,
      ...dirs,
    })

    await expect(service.getResource('tool:yosys')).resolves.toMatchObject({
      status: 'installed',
      source: 'local',
      actions: ['remove_reference'],
      health: expect.objectContaining({
        managed: false,
      }),
    })
  })

  it('replaces an unmanaged local tool with a managed registry install without deleting the local directory', async () => {
    const root = await createTempDir('ecos-resources-')
    const archive = await createFixtureArchive(root)
    const registryPath = join(root, 'registry.json')
    const localYosys = join(root, 'local', 'oss-cad-suite')
    await mkdir(join(localYosys, 'bin'), { recursive: true })
    await writeFile(join(localYosys, 'bin', 'yosys'), '#!/bin/sh\n', 'utf8')
    await writeYosysRegistry(registryPath, {
      url: `file://${archive.path}`,
      sha256: archive.sha256,
      size: archive.size,
    })
    await writeTestManifest(root, {
      'tool:yosys': localYosysEntry(localYosys),
    })
    const extract = vi.fn(async (_archivePath: string, destination: string) => {
      await mkdir(join(destination, 'bin'), { recursive: true })
      const executable = join(destination, 'bin', 'yosys')
      await writeFile(executable, '#!/bin/sh\n', 'utf8')
      await chmod(executable, 0o755)
    })
    const dirs = testResourceDirs(root)
    const service = new ResourceManagerService({
      registryUrl: `file://${registryPath}`,
      ...dirs,
      archiveExtractor: extract,
      sha256Verifier: vi.fn(async () => true),
    })

    await expect(service.installResource('tool:yosys')).resolves.toEqual({
      status: 'started',
      resource_id: 'tool:yosys',
      version: '2026-05-13',
    })
    await expect(readFile(join(localYosys, 'bin', 'yosys'), 'utf8')).resolves.toBe(
      '#!/bin/sh\n',
    )
    await expect(service.getResource('tool:yosys')).resolves.toMatchObject({
      status: 'installed',
      source: 'registry',
      installed_version: '2026-05-13',
      path: join(dirs.toolsDir, 'yosys', '2026-05-13'),
      actions: ['uninstall'],
      health: expect.objectContaining({ managed: true }),
    })
  })

  it('preserves the local tool manifest entry when a replace install fails verification', async () => {
    const root = await createTempDir('ecos-resources-')
    const archive = await createFixtureArchive(root)
    const registryPath = join(root, 'registry.json')
    const localYosys = join(root, 'local', 'oss-cad-suite')
    await createLocalYosysRoot(localYosys)
    await writeYosysRegistry(registryPath, {
      url: `file://${archive.path}`,
      sha256: archive.sha256,
      size: archive.size,
    })
    await writeTestManifest(root, {
      'tool:yosys': localYosysEntry(localYosys),
    })
    const dirs = testResourceDirs(root)
    const service = new ResourceManagerService({
      registryUrl: `file://${registryPath}`,
      ...dirs,
      sha256Verifier: vi.fn(async () => false),
    })

    await expect(service.installResource('tool:yosys')).rejects.toThrow(
      'SHA256 verification failed for yosys',
    )
    await expect(service.getResource('tool:yosys')).resolves.toMatchObject({
      status: 'installed',
      source: 'local',
      installed_version: '0.66+154',
      path: localYosys,
      actions: ['install', 'remove_reference'],
      health: expect.objectContaining({ managed: false }),
    })
  })

  it('removes an unmanaged local tool reference without deleting the local directory', async () => {
    const root = await createTempDir('ecos-resources-')
    const registryPath = join(root, 'registry.json')
    const localYosys = join(root, 'local', 'oss-cad-suite')
    await mkdir(join(localYosys, 'bin'), { recursive: true })
    await writeFile(join(localYosys, 'bin', 'yosys'), '#!/bin/sh\n', 'utf8')
    await writeYosysRegistry(registryPath)
    await writeTestManifest(root, {
      'tool:yosys': localYosysEntry(localYosys),
    })
    const dirs = testResourceDirs(root)
    const service = new ResourceManagerService({
      registryUrl: `file://${registryPath}`,
      ...dirs,
    })

    await expect(service.uninstallResource('tool:yosys')).resolves.toEqual({
      status: 'removed',
      resource_id: 'tool:yosys',
    })
    await expect(readFile(join(localYosys, 'bin', 'yosys'), 'utf8')).resolves.toBe(
      '#!/bin/sh\n',
    )
    await expect(service.getResource('tool:yosys')).resolves.toMatchObject({
      status: 'available',
      source: 'registry',
      installed_version: null,
      actions: ['install'],
    })
  })

  it('imports a local tool reference from a row-bound resource id', async () => {
    const root = await createTempDir('ecos-resources-')
    const registryPath = join(root, 'registry.json')
    const localYosys = join(root, 'local', 'oss-cad-suite')
    await mkdir(join(localYosys, 'bin'), { recursive: true })
    await writeFile(join(localYosys, 'bin', 'yosys'), '#!/bin/sh\n', 'utf8')
    await chmod(join(localYosys, 'bin', 'yosys'), 0o755)
    await mkdir(join(localYosys, 'share', 'tools'), { recursive: true })
    await writeFile(join(localYosys, 'share', 'tools', 'helper'), '#!/bin/sh\n', 'utf8')
    await chmod(join(localYosys, 'share', 'tools', 'helper'), 0o755)
    await writeYosysRegistry(registryPath)
    const dirs = testResourceDirs(root)
    const service = new ResourceManagerService({
      registryUrl: `file://${registryPath}`,
      ...dirs,
    })

    await expect(
      service.importLocalPath('tool:yosys', localYosys),
    ).resolves.toMatchObject({
      id: 'tool:yosys',
      status: 'installed',
      source: 'local',
      path: localYosys,
      actions: ['install', 'remove_reference'],
      health: expect.objectContaining({
        detected_executables: ['bin/yosys'],
        executable: 'bin/yosys',
        managed: false,
      }),
    })
    const manifest = JSON.parse(
      await readFile(join(dirs.resourcesDir, 'manifest.json'), 'utf8'),
    ) as { installed: Record<string, unknown> }
    expect(manifest.installed['tool:yosys']).toMatchObject({
      type: 'tool',
      name: 'yosys',
      version: '',
      path: localYosys,
      sha256: '',
      detected_executables: ['bin/yosys'],
      executable: 'bin/yosys',
      active: true,
      managed: false,
    })
  })

  it('rejects a local tool import when the expected executable is missing', async () => {
    const root = await createTempDir('ecos-resources-')
    const localYosys = join(root, 'local', 'oss-cad-suite')
    await mkdir(join(localYosys, 'bin'), { recursive: true })
    const dirs = testResourceDirs(root)
    const service = new ResourceManagerService({
      ...dirs,
    })

    await expect(service.importLocalPath('tool:yosys', localYosys)).rejects.toThrow(
      'Expected executable not found for yosys',
    )
  })

  it('rejects a local tool import when the expected executable path is a directory', async () => {
    const root = await createTempDir('ecos-resources-')
    const localYosys = join(root, 'local', 'oss-cad-suite')
    await mkdir(join(localYosys, 'bin', 'yosys'), { recursive: true })
    const dirs = testResourceDirs(root)
    const service = new ResourceManagerService({
      ...dirs,
    })

    await expect(service.importLocalPath('tool:yosys', localYosys)).rejects.toThrow(
      'Expected executable is not a file for yosys',
    )
  })

  it('imports a row-bound local PDK when the scanned PDK id matches', async () => {
    const root = await createTempDir('ecos-resources-')
    const pdkRoot = join(root, 'local', 'ics55')
    await mkdir(join(pdkRoot, 'IP'), { recursive: true })
    await mkdir(join(pdkRoot, 'prtech'), { recursive: true })
    const dirs = testResourceDirs(root)
    const service = new ResourceManagerService({
      ...dirs,
    })

    await expect(service.importLocalPath('pdk:ics55', pdkRoot)).resolves.toMatchObject({
      id: expect.stringMatching(/^pdk:ics55:local:/),
      status: 'invalid',
      source: 'local',
      path: pdkRoot,
      actions: ['validate', 'remove_reference'],
      health: expect.objectContaining({
        managed: false,
        status: 'invalid',
      }),
    })

    const inventory = JSON.parse(
      await readFile(join(dirs.resourcesDir, 'pdk-inventory.json'), 'utf8'),
    ) as { installations: unknown[] }
    expect(inventory.installations).toEqual([
      expect.objectContaining({
        familyId: 'ics55',
        root: pdkRoot,
        ownership: 'imported',
      }),
    ])
  })

  it('rejects row-bound local PDK import when the scanned PDK id differs', async () => {
    const root = await createTempDir('ecos-resources-')
    const pdkRoot = join(root, 'local', 'otherpdk')
    await mkdir(pdkRoot, { recursive: true })
    const dirs = testResourceDirs(root)
    const service = new ResourceManagerService({
      ...dirs,
    })

    await expect(service.importLocalPath('pdk:ics55', pdkRoot)).rejects.toThrow(
      "Selected directory contains PDK 'otherpdk', expected 'ics55'",
    )
  })

  it('keeps managed tool update semantics on the update path', async () => {
    const root = await createTempDir('ecos-resources-')
    const archive = await createFixtureArchive(root)
    const registryPath = join(root, 'registry.json')
    const oldManagedYosys = join(root, 'data', 'tools', 'yosys', '2026-04-01')
    await createLocalYosysRoot(oldManagedYosys)
    await writeYosysRegistry(registryPath, {
      url: `file://${archive.path}`,
      sha256: archive.sha256,
      size: archive.size,
      versions: [
        {
          version: '2026-05-13',
          platforms: {
            'all-platform': {
              url: `file://${archive.path}`,
              sha256: archive.sha256,
              size: archive.size,
            },
          },
        },
        {
          version: '2026-04-01',
          platforms: {
            'all-platform': {
              url: `file://${archive.path}`,
              sha256: 'old-sha',
              size: archive.size,
            },
          },
        },
      ],
    })
    await writeTestManifest(root, {
      'tool:yosys': {
        type: 'tool',
        name: 'yosys',
        version: '2026-04-01',
        path: oldManagedYosys,
        installed_at: '2026-04-01T00:00:00Z',
        sha256: 'old-sha',
        detected_executables: ['bin/yosys'],
        executable: 'bin/yosys',
        active: true,
        managed: true,
      },
    })
    const extract = vi.fn(async (_archivePath: string, destination: string) => {
      await mkdir(join(destination, 'bin'), { recursive: true })
      const executable = join(destination, 'bin', 'yosys')
      await writeFile(executable, '#!/bin/sh\n', 'utf8')
      await chmod(executable, 0o755)
    })
    const dirs = testResourceDirs(root)
    const service = new ResourceManagerService({
      registryUrl: `file://${registryPath}`,
      ...dirs,
      archiveExtractor: extract,
      sha256Verifier: vi.fn(async () => true),
    })
    const progress = vi.fn()

    await expect(service.getResource('tool:yosys')).resolves.toMatchObject({
      status: 'update_available',
      source: 'registry',
      installed_version: '2026-04-01',
      available_versions: ['2026-05-13', '2026-04-01'],
      actions: ['update', 'uninstall'],
    })
    await expect(service.updateResource('tool:yosys', progress)).resolves.toEqual({
      status: 'started',
      resource_id: 'tool:yosys',
      version: '2026-05-13',
    })
    expect(progress).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'update',
        resource_id: 'tool:yosys',
      }),
    )
    await expect(service.getResource('tool:yosys')).resolves.toMatchObject({
      status: 'installed',
      installed_version: '2026-05-13',
      actions: ['uninstall'],
    })
  })

  it('fails closed instead of installing a tool without a checksum', async () => {
    const root = await createTempDir('ecos-resources-')
    const archive = await createFixtureArchive(root)
    const registryPath = join(root, 'registry.json')
    await writeFile(
      registryPath,
      JSON.stringify({
        schema_version: 2,
        tools: [
          {
            name: 'yosys',
            display_name: 'Yosys',
            description: 'RTL synthesis',
            category: 'synthesis',
            homepage: '',
            versions: [
              {
                version: '0.61',
                platforms: {
                  'all-platform': {
                    url: `file://${archive.path}`,
                    sha256: '',
                    size: archive.size,
                  },
                },
              },
            ],
          },
        ],
        pdks: [],
      }),
      'utf8',
    )
    const extract = vi.fn(async () => undefined)
    const verifySha256 = vi.fn(async () => true)
    const progress = vi.fn()
    const service = new ResourceManagerService({
      registryUrl: `file://${registryPath}`,
      resourcesDir: join(root, 'state', 'resources'),
      toolsDir: join(root, 'data', 'tools'),
      pdksDir: join(root, 'data', 'pdks'),
      archiveExtractor: extract,
      sha256Verifier: verifySha256,
    })

    await expect(service.installResource('tool:yosys', '0.61', progress)).rejects.toThrow(
      'Missing SHA256 checksum for yosys',
    )
    expect(verifySha256).not.toHaveBeenCalled()
    expect(extract).not.toHaveBeenCalled()
    expect(progress).toHaveBeenCalledWith(
      expect.objectContaining({
        phase: 'error',
        error: 'Missing SHA256 checksum for yosys',
      }),
    )
  })

  it('keeps the previous tool when a replacement archive fails health validation', async () => {
    const root = await createTempDir('ecos-resources-')
    const sourceRoot = join(root, 'incomplete-ecc-fe-source')
    const sourceDir = join(sourceRoot, 'ecc-fe-runtime')
    const archivePath = join(root, 'incomplete-ecc-fe.tar')
    await mkdir(join(sourceDir, 'bin'), { recursive: true })
    await writeFile(join(sourceDir, 'bin', 'ecc-fe'), '#!/bin/sh\n', 'utf8')
    await chmod(join(sourceDir, 'bin', 'ecc-fe'), 0o755)
    await writeFile(join(sourceDir, 'fecompiler'), 'not a directory\n', 'utf8')
    await runFixtureCommand('tar', [
      '-cf',
      archivePath,
      '-C',
      sourceRoot,
      'ecc-fe-runtime',
    ])

    const registryPath = join(root, 'registry.json')
    const resourcesDir = join(root, 'state', 'resources')
    const toolsDir = join(root, 'data', 'tools')
    const destination = join(toolsDir, 'ecc-fe', 'latest')
    await createInstalledEccFeRoot(destination)
    await writeFile(join(destination, 'previous-version.txt'), 'keep me\n', 'utf8')
    await mkdir(resourcesDir, { recursive: true })
    await writeFile(
      join(resourcesDir, 'manifest.json'),
      JSON.stringify({
        schema_version: 1,
        installed: {
          'tool:ecc-fe': {
            type: 'tool',
            name: 'ecc-fe',
            version: 'latest',
            path: destination,
            installed_at: '2026-07-01T00:00:00Z',
            sha256: 'old-sha',
            executable: 'bin/ecc-fe',
            detected_executables: ['bin/ecc-fe'],
            active: true,
            managed: true,
          },
        },
      }),
      'utf8',
    )
    await writeFile(
      registryPath,
      JSON.stringify({
        schema_version: 2,
        tools: [
          {
            name: 'ecc-fe',
            display_name: 'ECC-FE',
            versions: [
              {
                version: 'latest',
                platforms: {
                  'all-platform': {
                    url: `file://${archivePath}`,
                    sha256: 'new-sha',
                    size: Buffer.byteLength(await readFile(archivePath)),
                    strip_prefix: 'ecc-fe-runtime',
                  },
                },
              },
            ],
          },
        ],
        pdks: [],
      }),
      'utf8',
    )

    const service = new ResourceManagerService({
      registryUrl: `file://${registryPath}`,
      resourcesDir,
      toolsDir,
      pdksDir: join(root, 'data', 'pdks'),
      sha256Verifier: vi.fn(async () => true),
    })

    await expect(service.updateResource('tool:ecc-fe')).rejects.toThrow(
      'Extracted ecc-fe archive failed health validation: fecompiler',
    )
    await expect(
      readFile(join(destination, 'previous-version.txt'), 'utf8'),
    ).resolves.toBe('keep me\n')
    const manifest = JSON.parse(
      await readFile(join(resourcesDir, 'manifest.json'), 'utf8'),
    ) as {
      installed: Record<string, { sha256: string }>
    }
    expect(manifest.installed['tool:ecc-fe'].sha256).toBe('old-sha')
  })

  it('installs a zip-packaged Surfer web asset tool', async () => {
    const root = await createTempDir('ecos-resources-')
    const archive = await createSurferAssetsZip(root)
    const registryPath = join(root, 'registry.json')
    await writeFile(
      registryPath,
      JSON.stringify({
        schema_version: 2,
        tools: [
          {
            name: 'surfer',
            display_name: 'Surfer',
            description: 'Waveform viewer web assets',
            category: 'viewer',
            homepage: 'https://gitlab.com/surfer-project/surfer',
            versions: [
              {
                version: '0.7.0-ecos',
                platforms: {
                  'all-platform': {
                    url: `file://${archive.path}`,
                    sha256: archive.sha256,
                    size: archive.size,
                    strip_prefix: 'surfer-web-assets',
                  },
                },
              },
            ],
          },
        ],
        pdks: [],
      }),
      'utf8',
    )
    const verifySha256 = vi.fn(async () => true)
    const service = new ResourceManagerService({
      registryUrl: `file://${registryPath}`,
      resourcesDir: join(root, 'state', 'resources'),
      toolsDir: join(root, 'data', 'tools'),
      pdksDir: join(root, 'data', 'pdks'),
      sha256Verifier: verifySha256,
    })

    await expect(service.installResource('tool:surfer', '0.7.0-ecos')).resolves.toEqual({
      status: 'started',
      resource_id: 'tool:surfer',
      version: '0.7.0-ecos',
    })

    const surferRoot = join(root, 'data', 'tools', 'surfer', '0.7.0-ecos')
    await expect(readFile(join(surferRoot, 'index.html'), 'utf8')).resolves.toContain(
      '<!doctype html>',
    )
    await expect(readFile(join(surferRoot, 'surfer.js'), 'utf8')).resolves.toContain(
      'init',
    )
    await expect(readFile(join(surferRoot, 'surfer_bg.wasm'), 'utf8')).resolves.toBe(
      'wasm',
    )

    const manifest = JSON.parse(
      await readFile(join(root, 'state', 'resources', 'manifest.json'), 'utf8'),
    ) as {
      installed: Record<string, { executable?: string; detected_executables?: string[] }>
    }
    expect(manifest.installed['tool:surfer']).toMatchObject({
      executable: 'index.html',
      detected_executables: [],
    })
    expect(verifySha256).toHaveBeenCalledTimes(1)
  })

  it('migrates old registry Surfer asset URLs to the release asset host', async () => {
    const root = await createTempDir('ecos-resources-')
    const archive = await createSurferAssetsZip(root)
    const registryPath = join(root, 'registry.json')
    await writeFile(
      registryPath,
      JSON.stringify({
        schema_version: 2,
        tools: [
          {
            name: 'surfer',
            display_name: 'Surfer',
            description: 'Waveform viewer web assets',
            category: 'viewer',
            homepage: 'https://gitlab.com/surfer-project/surfer',
            versions: [
              {
                version: '0.7.0-ecos',
                platforms: {
                  'all-platform': {
                    url: 'https://raw.githubusercontent.com/Luyoung0001/ecos-registry/main/assets/surfer-web-assets-0.7.0-ecos.zip',
                    sha256: 'fixture-surfer-sha',
                    size: 1035,
                    strip_prefix: 'surfer-web-assets',
                  },
                },
              },
            ],
          },
        ],
        pdks: [],
      }),
      'utf8',
    )
    const fetchImpl = vi.fn(async (url: string | URL | Request) => {
      expect(String(url)).toBe(
        'https://github.com/openecos-projects/ecos-resource-assets/releases/download/v0.7.0-ecos/surfer-web-assets-0.7.0-ecos.zip',
      )
      return new Response(await readFile(archive.path), { status: 200 })
    })
    const verifySha256 = vi.fn(async () => true)
    const service = new ResourceManagerService({
      registryUrl: `file://${registryPath}`,
      resourcesDir: join(root, 'state', 'resources'),
      toolsDir: join(root, 'data', 'tools'),
      pdksDir: join(root, 'data', 'pdks'),
      fetchImpl: fetchImpl as typeof fetch,
      sha256Verifier: verifySha256,
    })

    await expect(service.installResource('tool:surfer', '0.7.0-ecos')).resolves.toEqual({
      status: 'started',
      resource_id: 'tool:surfer',
      version: '0.7.0-ecos',
    })

    expect(fetchImpl).toHaveBeenCalledTimes(1)
    expect(verifySha256).toHaveBeenCalledTimes(1)
  })

  it('lists and installs ecc-fe with its managed frontend resource dependency', async () => {
    const root = await createTempDir('ecos-resources-')
    const archive = await createEccFeArchive(root)
    const socArchive = await createEccFeSocArchive(root)
    const examplesArchive = await createEccFeExamplesArchive(root)
    const registryPath = join(root, 'registry.json')
    await writeFile(
      registryPath,
      JSON.stringify({
        schema_version: 2,
        tools: [
          {
            name: 'ecc-fe',
            display_name: 'ECC-FE Frontend Flow',
            description: 'Frontend flow runtime CLI',
            category: 'frontend',
            homepage: 'https://github.com/openecos-projects/ecc-fe',
            versions: [
              {
                version: '0.1.0-alpha.0-ecos',
                platforms: {
                  'all-platform': {
                    url: `file://${archive.path}`,
                    sha256: archive.sha256,
                    size: archive.size,
                    strip_prefix: 'ecc-fe-runtime',
                  },
                },
                requires: ['tool:ecc-fe-soc-ysyx-am', 'tool:ecc-fe-examples'],
              },
            ],
          },
          {
            name: 'ecc-fe-soc-ysyx-am',
            display_name: 'ECC-FE YSYX AM SoC Harness',
            description: 'Frontend SoC harness resource',
            category: 'frontend',
            homepage: 'https://github.com/openecos-projects/ecc-fe',
            versions: [
              {
                version: '0.1.0-alpha.0-ecos',
                platforms: {
                  'all-platform': {
                    url: `file://${socArchive.path}`,
                    sha256: socArchive.sha256,
                    size: socArchive.size,
                    strip_prefix: 'ecc-fe-soc-ysyx-am',
                  },
                },
                requires: [],
              },
            ],
          },
          {
            name: 'ecc-fe-examples',
            display_name: 'ECC-FE Examples',
            description: 'Frontend example projects',
            category: 'frontend',
            homepage: 'https://github.com/openecos-projects/ecc-fe',
            versions: [
              {
                version: '0.1.0-alpha.0-ecos',
                platforms: {
                  'all-platform': {
                    url: `file://${examplesArchive.path}`,
                    sha256: examplesArchive.sha256,
                    size: examplesArchive.size,
                    strip_prefix: 'ecc-fe-examples',
                  },
                },
                requires: [],
              },
            ],
          },
        ],
        pdks: [],
      }),
      'utf8',
    )
    const verifySha256 = vi.fn(async () => true)
    const service = new ResourceManagerService({
      registryUrl: `file://${registryPath}`,
      resourcesDir: join(root, 'state', 'resources'),
      toolsDir: join(root, 'data', 'tools'),
      pdksDir: join(root, 'data', 'pdks'),
      sha256Verifier: verifySha256,
    })
    const listedBefore = await service.listResources()

    expect(listedBefore.resources).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: 'tool:ecc-fe',
          requires: ['tool:ecc-fe-soc-ysyx-am', 'tool:ecc-fe-examples'],
          installed_requires: [],
          missing_requires: ['tool:ecc-fe-soc-ysyx-am', 'tool:ecc-fe-examples'],
        }),
      ]),
    )

    await expect(
      service.installResource('tool:ecc-fe', '0.1.0-alpha.0-ecos'),
    ).resolves.toEqual({
      status: 'started',
      resource_id: 'tool:ecc-fe',
      version: '0.1.0-alpha.0-ecos',
    })

    const eccFeRoot = join(root, 'data', 'tools', 'ecc-fe', '0.1.0-alpha.0-ecos')
    const eccFeSocRoot = join(
      root,
      'data',
      'tools',
      'ecc-fe-soc-ysyx-am',
      '0.1.0-alpha.0-ecos',
    )
    const eccFeExamplesRoot = join(
      root,
      'data',
      'tools',
      'ecc-fe-examples',
      '0.1.0-alpha.0-ecos',
    )
    await expect(readFile(join(eccFeRoot, 'bin', 'ecc-fe'), 'utf8')).resolves.toContain(
      '#!/bin/sh',
    )
    await expect(
      readFile(join(eccFeRoot, 'fecompiler', '__init__.py'), 'utf8'),
    ).resolves.toBe('')
    await expect(
      readFile(join(eccFeSocRoot, 'ecos_sim_top.v'), 'utf8'),
    ).resolves.toContain('module ecos_sim_top')
    await expect(
      readFile(
        join(eccFeExamplesRoot, 'examples', 'ysyx_00000000', 'filelist.cpu.f'),
        'utf8',
      ),
    ).resolves.toContain('ysyx_00000000.sv')

    const manifest = JSON.parse(
      await readFile(join(root, 'state', 'resources', 'manifest.json'), 'utf8'),
    ) as {
      installed: Record<string, { executable?: string; detected_executables?: string[] }>
    }
    expect(manifest.installed['tool:ecc-fe']).toMatchObject({
      executable: 'bin/ecc-fe',
      detected_executables: ['bin/ecc-fe'],
    })
    expect(manifest.installed['tool:ecc-fe-soc-ysyx-am']).toMatchObject({
      executable: '',
      detected_executables: [],
    })
    expect(manifest.installed['tool:ecc-fe-examples']).toMatchObject({
      executable: '',
      detected_executables: [],
    })
    expect(verifySha256).toHaveBeenCalledTimes(3)

    const listedAfter = await service.listResources()
    expect(listedAfter.resources).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: 'tool:ecc-fe',
          installed_requires: ['tool:ecc-fe-soc-ysyx-am', 'tool:ecc-fe-examples'],
          missing_requires: [],
        }),
      ]),
    )
  })

  it.each(['tool:ecc-fe', 'tool:ecc-fe-soc-ysyx-am'])(
    'cancels the whole install chain from the %s resource row',
    async (cancelResourceId) => {
      const root = await createTempDir('ecos-resources-')
      const registryPath = join(root, 'registry.json')
      await writeFile(
        registryPath,
        JSON.stringify({
          schema_version: 2,
          tools: [
            {
              name: 'ecc-fe',
              display_name: 'Parent Tool',
              description: 'Depends on another tool',
              category: 'frontend',
              homepage: '',
              versions: [
                {
                  version: '1.0.0',
                  platforms: {
                    'all-platform': {
                      url: 'https://example.com/ecc-fe.tar',
                      sha256: 'parent-sha',
                      size: 9,
                    },
                  },
                  requires: ['tool:ecc-fe-soc-ysyx-am'],
                },
              ],
            },
            {
              name: 'ecc-fe-soc-ysyx-am',
              display_name: 'Dependency Tool',
              description: 'Blocking dependency download',
              category: 'frontend',
              homepage: '',
              versions: [
                {
                  version: '1.0.0',
                  platforms: {
                    'all-platform': {
                      url: 'https://example.com/ecc-fe-soc-ysyx-am.tar',
                      sha256: 'dependency-sha',
                      size: 9,
                    },
                  },
                  requires: [],
                },
              ],
            },
          ],
          pdks: [],
        }),
        'utf8',
      )
      let downloadController: ReadableStreamDefaultController<Uint8Array> | null = null
      let dependencyStarted = false
      const fetchImpl = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
        expect(String(url)).toBe('https://example.com/ecc-fe-soc-ysyx-am.tar')
        init?.signal?.addEventListener('abort', () => {
          downloadController?.error(
            new DOMException('The operation was aborted.', 'AbortError'),
          )
        })
        return new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              dependencyStarted = true
              downloadController = controller
              controller.enqueue(new Uint8Array([1, 2, 3]))
            },
          }),
          { status: 200 },
        )
      }) as typeof fetch
      const service = new ResourceManagerService({
        registryUrl: `file://${registryPath}`,
        resourcesDir: join(root, 'state', 'resources'),
        toolsDir: join(root, 'data', 'tools'),
        pdksDir: join(root, 'data', 'pdks'),
        fetchImpl,
      })
      const progress = vi.fn()

      const install = service.installResource('tool:ecc-fe', '1.0.0', progress)
      await vi.waitFor(() => {
        expect(dependencyStarted).toBe(true)
      })

      await expect(service.cancelResource(cancelResourceId)).resolves.toEqual({
        status: 'cancelled',
        resource_id: cancelResourceId,
      })
      await expect(install).rejects.toThrow('Cancelled installation for tool:ecc-fe')
      expect(progress).toHaveBeenCalledWith(
        expect.objectContaining({
          resource_id: 'tool:ecc-fe-soc-ysyx-am',
          phase: 'cancelled',
        }),
      )
      expect(progress).toHaveBeenCalledWith(
        expect.objectContaining({
          resource_id: 'tool:ecc-fe',
          phase: 'cancelled',
          message: 'Cancelled installation for tool:ecc-fe',
        }),
      )
      expect(fetchImpl).toHaveBeenCalledTimes(1)
      await expect(service.cancelResource(cancelResourceId)).rejects.toThrow(
        `No active job for ${cancelResourceId}`,
      )
    },
  )

  it('aborts a pending registry request before cancellation completes', async () => {
    const root = await createTempDir('ecos-resources-')
    const registryStarted = deferred()
    let registrySignal: AbortSignal | null = null
    const fetchImpl = vi.fn(
      async (_url: string | URL | Request, init?: RequestInit): Promise<Response> => {
        registrySignal = init?.signal ?? null
        registryStarted.resolve()
        return await new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener(
            'abort',
            () => reject(new DOMException('The operation was aborted.', 'AbortError')),
            { once: true },
          )
        })
      },
    ) as typeof fetch
    const progress = vi.fn()
    const service = new ResourceManagerService({
      cacheDir: join(root, 'cache'),
      fetchImpl,
      pdksDir: join(root, 'data', 'pdks'),
      registryUrl: 'https://example.com/registry.json',
      resourcesDir: join(root, 'state', 'resources'),
      toolsDir: join(root, 'data', 'tools'),
    })

    const install = service.installResource('tool:yosys', undefined, progress)
    const installResult = install.catch((error: unknown) => error)
    await withTimeout(registryStarted.promise, 2000)

    await expect(
      withTimeout(service.cancelResource('tool:yosys'), 2000),
    ).resolves.toEqual({
      status: 'cancelled',
      resource_id: 'tool:yosys',
    })
    expect(registrySignal).toMatchObject({ aborted: true })
    await expect(installResult).resolves.toMatchObject({
      message: 'Cancelled installation for tool:yosys',
    })
    expect(progress).toHaveBeenCalledWith(
      expect.objectContaining({
        resource_id: 'tool:yosys',
        phase: 'cancelled',
      }),
    )
  })

  it('satisfies registry dependencies from a Ready managed PDK Installation', async () => {
    const root = await createTempDir('ecos-resources-')
    const dirs = testResourceDirs(root)
    const registryPath = join(root, 'registry.json')
    const pdkRoot = join(dirs.pdksDir, 'ics55', '2.0.0')
    await createPdkRoot(pdkRoot)
    await writeFile(
      registryPath,
      JSON.stringify({
        schema_version: 2,
        tools: [
          {
            name: 'yosys',
            display_name: 'Yosys',
            description: '',
            category: 'synthesis',
            homepage: '',
            versions: [
              {
                version: '1',
                platforms: {
                  'all-platform': { url: 'file:///yosys.tar', sha256: 'tool-sha' },
                },
                requires: ['pdk:ics55'],
              },
            ],
          },
        ],
        pdks: [
          {
            id: 'ics55',
            versions: [
              {
                version: '2.0.0',
                platforms: {
                  'all-platform': { url: 'file:///ics55.tar', sha256: 'pdk-sha' },
                },
              },
            ],
          },
        ],
      }),
    )
    const service = new ResourceManagerService({
      ...dirs,
      registryUrl: `file://${registryPath}`,
    })
    const imported = await service.getPdkInventoryService().importInstallation({
      displayName: 'Local ICS55',
      familyId: 'ics55',
      root: pdkRoot,
      version: '2.0.0',
    })
    let yosys = (await service.listResources()).resources.find(
      (resource) => resource.id === 'tool:yosys',
    )
    expect(yosys).toMatchObject({
      installed_requires: [],
      missing_requires: ['pdk:ics55'],
    })
    await service.getPdkInventoryService().removeInstallation(imported.id)
    await service.getPdkInventoryService().registerManagedInstallation({
      id: 'pdk:ics55:managed:2.0.0',
      displayName: 'ICS55',
      familyId: 'ics55',
      root: pdkRoot,
      version: '2.0.0',
      registrySha256: 'pdk-sha',
    })

    yosys = (await service.listResources()).resources.find(
      (resource) => resource.id === 'tool:yosys',
    )
    expect(yosys).toMatchObject({
      installed_requires: ['pdk:ics55'],
      missing_requires: [],
    })
  })

  it('updates healthy managed dependencies whose registry lock has changed', async () => {
    const root = await createTempDir('ecos-resources-')
    const archive = await createEccFeArchive(root)
    const cpuRtlArchive = await createEccFeCpuRtlArchive(root)
    const registryPath = join(root, 'registry.json')
    const resourcesDir = join(root, 'state', 'resources')
    const toolsDir = join(root, 'data', 'tools')
    const staleCpuRtlRoot = join(toolsDir, 'ecc-fe-cpu-rtl', 'latest')
    for (const name of [
      'cv32e40p',
      'cva6',
      'darkriscv',
      'ibex',
      'learn-fpga',
      'picorv32',
      'scr1',
      'serv',
      'vexriscv',
    ]) {
      await mkdir(join(staleCpuRtlRoot, 'thirdparty', name), { recursive: true })
    }
    await writeFile(
      join(staleCpuRtlRoot, 'thirdparty', 'README'),
      'stale bundle\n',
      'utf8',
    )
    await mkdir(resourcesDir, { recursive: true })
    await writeFile(
      registryPath,
      JSON.stringify({
        schema_version: 2,
        tools: [
          {
            name: 'ecc-fe',
            display_name: 'ECC-FE Frontend Flow',
            description: 'Frontend flow runtime CLI',
            category: 'frontend',
            homepage: 'https://github.com/openecos-projects/ecc-fe',
            versions: [
              {
                version: 'latest',
                platforms: {
                  'all-platform': {
                    url: `file://${archive.path}`,
                    sha256: archive.sha256,
                    size: archive.size,
                    strip_prefix: 'ecc-fe-runtime',
                  },
                },
                requires: ['tool:ecc-fe-cpu-rtl'],
              },
            ],
          },
          {
            name: 'ecc-fe-cpu-rtl',
            display_name: 'ECC-FE CPU RTL Resources',
            description: 'Frontend CPU RTL resource bundle',
            category: 'frontend',
            homepage: 'https://github.com/openecos-projects/ecc-fe',
            versions: [
              {
                version: 'latest',
                platforms: {
                  'all-platform': {
                    url: `file://${cpuRtlArchive.path}`,
                    sha256: cpuRtlArchive.sha256,
                    size: cpuRtlArchive.size,
                    strip_prefix: 'ecc-fe-cpu-rtl',
                  },
                },
                requires: [],
              },
            ],
          },
        ],
        pdks: [],
      }),
      'utf8',
    )
    await writeFile(
      join(resourcesDir, 'manifest.json'),
      JSON.stringify({
        schema_version: 1,
        installed: {
          'tool:ecc-fe-cpu-rtl': {
            type: 'tool',
            name: 'ecc-fe-cpu-rtl',
            version: 'latest',
            path: staleCpuRtlRoot,
            installed_at: '2026-06-30T00:00:00Z',
            sha256: 'old-cpu-rtl-sha',
            executable: '',
            detected_executables: [],
            active: true,
            managed: true,
          },
        },
      }),
      'utf8',
    )
    const verifySha256 = vi.fn(async () => true)
    const progress = vi.fn()
    const service = new ResourceManagerService({
      registryUrl: `file://${registryPath}`,
      resourcesDir,
      toolsDir,
      pdksDir: join(root, 'data', 'pdks'),
      sha256Verifier: verifySha256,
    })

    await expect(service.getResource('tool:ecc-fe')).resolves.toMatchObject({
      missing_requires: ['tool:ecc-fe-cpu-rtl'],
    })
    await expect(
      service.installResource('tool:ecc-fe', 'latest', progress),
    ).resolves.toEqual({
      status: 'started',
      resource_id: 'tool:ecc-fe',
      version: 'latest',
    })

    const manifest = JSON.parse(
      await readFile(join(resourcesDir, 'manifest.json'), 'utf8'),
    ) as { installed: Record<string, { sha256?: string }> }
    expect(manifest.installed['tool:ecc-fe-cpu-rtl']).toMatchObject({
      sha256: cpuRtlArchive.sha256,
    })
    await expect(
      readFile(join(staleCpuRtlRoot, 'thirdparty', 'cv32e40p', 'README.md'), 'utf8'),
    ).resolves.toContain('fixture cpu rtl')
    expect(verifySha256).toHaveBeenCalledTimes(2)
    expect(progress).toHaveBeenCalledWith(
      expect.objectContaining({
        resource_id: 'tool:ecc-fe',
        phase: 'installing_dependency',
      }),
    )
  })

  it('waits for an active shared dependency job during concurrent resource updates', async () => {
    const root = await createTempDir('ecos-resources-')
    const archive = await createEccFeArchive(root)
    const socArchive = await createEccFeSocArchive(root)
    const cpuRtlArchive = await createEccFeCpuRtlArchive(root)
    const registryPath = join(root, 'registry.json')
    const resourcesDir = join(root, 'state', 'resources')
    const toolsDir = join(root, 'data', 'tools')
    await mkdir(join(toolsDir, 'ecc-fe', 'latest'), { recursive: true })
    await mkdir(join(toolsDir, 'ecc-fe-soc-ysyx-am', 'latest'), { recursive: true })
    await mkdir(resourcesDir, { recursive: true })
    await writeFile(
      registryPath,
      JSON.stringify({
        schema_version: 2,
        tools: [
          {
            name: 'ecc-fe',
            display_name: 'ECC-FE Frontend Flow',
            description: 'Frontend flow runtime CLI',
            category: 'frontend',
            homepage: 'https://github.com/openecos-projects/ecc-fe',
            versions: [
              {
                version: 'latest',
                platforms: {
                  'all-platform': {
                    url: `file://${archive.path}`,
                    sha256: archive.sha256,
                    size: archive.size,
                    strip_prefix: 'ecc-fe-runtime',
                  },
                },
                requires: ['tool:ecc-fe-cpu-rtl'],
              },
            ],
          },
          {
            name: 'ecc-fe-soc-ysyx-am',
            display_name: 'ECC-FE YSYX AM SoC Harness',
            description: 'Frontend SoC harness resource',
            category: 'frontend',
            homepage: 'https://github.com/openecos-projects/ecc-fe',
            versions: [
              {
                version: 'latest',
                platforms: {
                  'all-platform': {
                    url: `file://${socArchive.path}`,
                    sha256: socArchive.sha256,
                    size: socArchive.size,
                    strip_prefix: 'ecc-fe-soc-ysyx-am',
                  },
                },
                requires: ['tool:ecc-fe-cpu-rtl'],
              },
            ],
          },
          {
            name: 'ecc-fe-cpu-rtl',
            display_name: 'ECC-FE CPU RTL Resources',
            description: 'Frontend CPU RTL resource bundle',
            category: 'frontend',
            homepage: 'https://github.com/openecos-projects/ecc-fe',
            versions: [
              {
                version: 'latest',
                platforms: {
                  'all-platform': {
                    url: `file://${cpuRtlArchive.path}`,
                    sha256: cpuRtlArchive.sha256,
                    size: cpuRtlArchive.size,
                    strip_prefix: 'ecc-fe-cpu-rtl',
                  },
                },
                requires: [],
              },
            ],
          },
        ],
        pdks: [],
      }),
      'utf8',
    )
    await createInstalledEccFeRoot(join(toolsDir, 'ecc-fe', 'latest'))
    await createInstalledEccFeSocRoot(join(toolsDir, 'ecc-fe-soc-ysyx-am', 'latest'))
    await writeFile(
      join(resourcesDir, 'manifest.json'),
      JSON.stringify({
        schema_version: 1,
        installed: {
          'tool:ecc-fe': {
            type: 'tool',
            name: 'ecc-fe',
            version: 'latest',
            path: join(toolsDir, 'ecc-fe', 'latest'),
            installed_at: '2026-06-30T00:00:00Z',
            sha256: 'old-ecc-fe-sha',
            executable: 'bin/ecc-fe',
            detected_executables: ['bin/ecc-fe'],
            active: true,
            managed: true,
          },
          'tool:ecc-fe-soc-ysyx-am': {
            type: 'tool',
            name: 'ecc-fe-soc-ysyx-am',
            version: 'latest',
            path: join(toolsDir, 'ecc-fe-soc-ysyx-am', 'latest'),
            installed_at: '2026-06-30T00:00:00Z',
            sha256: 'old-ecc-fe-soc-sha',
            executable: '',
            detected_executables: [],
            active: true,
            managed: true,
          },
        },
      }),
      'utf8',
    )

    const cpuExtractStarted = deferred()
    const releaseCpuExtract = deferred()
    const waitedForCpuJob = deferred()
    const extract = vi.fn(async (archivePath: string, destination: string) => {
      if (archivePath.includes('ecc-fe-cpu-rtl-latest')) {
        cpuExtractStarted.resolve()
        await releaseCpuExtract.promise
        await createInstalledEccFeCpuRtlRoot(destination)
        return
      }
      if (archivePath.includes('ecc-fe-soc-ysyx-am-latest')) {
        await createInstalledEccFeSocRoot(destination)
        return
      }
      if (archivePath.includes('ecc-fe-latest')) {
        await createInstalledEccFeRoot(destination)
        return
      }
      throw new Error(`unexpected archive ${archivePath}`)
    })
    const verifySha256 = vi.fn(async () => true)
    const progress = vi.fn((event: { resource_id: string; phase: string }) => {
      if (
        event.resource_id === 'tool:ecc-fe-cpu-rtl' &&
        event.phase === 'waiting_for_active_job'
      ) {
        waitedForCpuJob.resolve()
      }
    })
    const service = new ResourceManagerService({
      registryUrl: `file://${registryPath}`,
      resourcesDir,
      toolsDir,
      pdksDir: join(root, 'data', 'pdks'),
      archiveExtractor: extract,
      sha256Verifier: verifySha256,
    })

    const firstUpdate = service.updateResource('tool:ecc-fe', progress)
    await withTimeout(cpuExtractStarted.promise, 2000)
    const secondUpdate = service.updateResource('tool:ecc-fe-soc-ysyx-am', progress)

    let waitError: unknown = null
    try {
      await withTimeout(waitedForCpuJob.promise, 2000)
    } catch (error) {
      waitError = error
    } finally {
      releaseCpuExtract.resolve()
    }
    await expect(Promise.all([firstUpdate, secondUpdate])).resolves.toEqual([
      {
        status: 'started',
        resource_id: 'tool:ecc-fe',
        version: 'latest',
      },
      {
        status: 'started',
        resource_id: 'tool:ecc-fe-soc-ysyx-am',
        version: 'latest',
      },
    ])
    if (waitError) throw waitError

    const cpuExtractCalls = extract.mock.calls.filter(([archivePath]) => {
      return archivePath.includes('ecc-fe-cpu-rtl-latest')
    })
    expect(cpuExtractCalls).toHaveLength(1)
    expect(progress).toHaveBeenCalledWith(
      expect.objectContaining({
        resource_id: 'tool:ecc-fe-cpu-rtl',
        phase: 'waiting_for_active_job',
      }),
    )
    const manifest = JSON.parse(
      await readFile(join(resourcesDir, 'manifest.json'), 'utf8'),
    ) as {
      installed: Record<
        string,
        { version?: string; sha256?: string; detected_executables?: string[] }
      >
    }
    expect(manifest.installed['tool:ecc-fe']).toMatchObject({
      version: 'latest',
      sha256: archive.sha256,
    })
    expect(manifest.installed['tool:ecc-fe-soc-ysyx-am']).toMatchObject({
      version: 'latest',
      sha256: socArchive.sha256,
    })
    expect(manifest.installed['tool:ecc-fe-cpu-rtl']).toMatchObject({
      version: 'latest',
      sha256: cpuRtlArchive.sha256,
      detected_executables: [],
    })
  })

  it('marks a versioned PDK dependency operation as installing', async () => {
    const root = await createTempDir('ecos-resources-')
    const pdkArchive = await createPdkArchive(root)
    const toolArchive = await createFixtureArchive(root)
    const registryPath = join(root, 'registry.json')
    await writeFile(
      registryPath,
      JSON.stringify({
        schema_version: 2,
        tools: [
          {
            name: 'parent',
            display_name: 'Parent Tool',
            description: 'Installs a PDK dependency.',
            category: 'test',
            homepage: '',
            versions: [
              {
                version: '1.0.0',
                platforms: {
                  'all-platform': {
                    url: `file://${toolArchive.path}`,
                    sha256: toolArchive.sha256,
                    size: toolArchive.size,
                  },
                },
                requires: ['pdk:ics55'],
              },
            ],
          },
        ],
        pdks: [
          {
            id: 'ics55',
            display_name: 'ICsprout 55nm PDK',
            versions: [
              {
                version: '2.0.0',
                platforms: {
                  'all-platform': {
                    url: `file://${pdkArchive.path}`,
                    sha256: pdkArchive.sha256,
                    size: pdkArchive.size,
                    strip_prefix: pdkArchivePrefix,
                  },
                },
              },
            ],
          },
        ],
      }),
      'utf8',
    )
    const extractStarted = deferred()
    const service = new ResourceManagerService({
      registryUrl: `file://${registryPath}`,
      ...testResourceDirs(root),
      archiveExtractor: async (_archivePath, _destination, _stripPrefix, signal) => {
        extractStarted.resolve()
        await new Promise<void>((_resolve, reject) => {
          const abort = (): void =>
            reject(new DOMException('The operation was aborted.', 'AbortError'))
          signal?.addEventListener('abort', abort, { once: true })
          if (signal?.aborted) abort()
        })
      },
      sha256Verifier: vi.fn(async () => true),
    })

    const install = service.installResource('tool:parent', '1.0.0')
    const installResult = install.catch((error: unknown) => error)
    await withTimeout(extractStarted.promise, 2000)

    await expect(service.getResource('pdk:ics55')).resolves.toMatchObject({
      status: 'installing',
      actions: [],
    })
    await expect(service.cancelResource('tool:parent')).resolves.toEqual({
      status: 'cancelled',
      resource_id: 'tool:parent',
    })
    await expect(installResult).resolves.toMatchObject({
      message: 'Cancelled installation for tool:parent',
    })
  })

  it('keeps a shared dependency running when one concurrent root is cancelled', async () => {
    const root = await createTempDir('ecos-resources-')
    const archive = await createEccFeArchive(root)
    const socArchive = await createEccFeSocArchive(root)
    const cpuRtlArchive = await createEccFeCpuRtlArchive(root)
    const registryPath = join(root, 'registry.json')
    const resourcesDir = join(root, 'state', 'resources')
    const toolsDir = join(root, 'data', 'tools')
    await mkdir(join(toolsDir, 'ecc-fe', 'latest'), { recursive: true })
    await mkdir(join(toolsDir, 'ecc-fe-soc-ysyx-am', 'latest'), { recursive: true })
    await mkdir(resourcesDir, { recursive: true })
    await writeFile(
      registryPath,
      JSON.stringify({
        schema_version: 2,
        tools: [
          {
            name: 'ecc-fe',
            display_name: 'ECC-FE Frontend Flow',
            description: 'Frontend flow runtime CLI',
            category: 'frontend',
            homepage: 'https://github.com/openecos-projects/ecc-fe',
            versions: [
              {
                version: 'latest',
                platforms: {
                  'all-platform': {
                    url: `file://${archive.path}`,
                    sha256: archive.sha256,
                    size: archive.size,
                    strip_prefix: 'ecc-fe-runtime',
                  },
                },
                requires: ['tool:ecc-fe-cpu-rtl'],
              },
            ],
          },
          {
            name: 'ecc-fe-soc-ysyx-am',
            display_name: 'ECC-FE YSYX AM SoC Harness',
            description: 'Frontend SoC harness resource',
            category: 'frontend',
            homepage: 'https://github.com/openecos-projects/ecc-fe',
            versions: [
              {
                version: 'latest',
                platforms: {
                  'all-platform': {
                    url: `file://${socArchive.path}`,
                    sha256: socArchive.sha256,
                    size: socArchive.size,
                    strip_prefix: 'ecc-fe-soc-ysyx-am',
                  },
                },
                requires: ['tool:ecc-fe-cpu-rtl'],
              },
            ],
          },
          {
            name: 'ecc-fe-cpu-rtl',
            display_name: 'ECC-FE CPU RTL Resources',
            description: 'Frontend CPU RTL resource bundle',
            category: 'frontend',
            homepage: 'https://github.com/openecos-projects/ecc-fe',
            versions: [
              {
                version: 'latest',
                platforms: {
                  'all-platform': {
                    url: `file://${cpuRtlArchive.path}`,
                    sha256: cpuRtlArchive.sha256,
                    size: cpuRtlArchive.size,
                    strip_prefix: 'ecc-fe-cpu-rtl',
                  },
                },
                requires: [],
              },
            ],
          },
        ],
        pdks: [],
      }),
      'utf8',
    )
    await createInstalledEccFeRoot(join(toolsDir, 'ecc-fe', 'latest'))
    await createInstalledEccFeSocRoot(join(toolsDir, 'ecc-fe-soc-ysyx-am', 'latest'))
    await writeFile(
      join(resourcesDir, 'manifest.json'),
      JSON.stringify({
        schema_version: 1,
        installed: {
          'tool:ecc-fe': {
            type: 'tool',
            name: 'ecc-fe',
            version: 'latest',
            path: join(toolsDir, 'ecc-fe', 'latest'),
            installed_at: '2026-06-30T00:00:00Z',
            sha256: 'old-ecc-fe-sha',
            executable: 'bin/ecc-fe',
            detected_executables: ['bin/ecc-fe'],
            active: true,
            managed: true,
          },
          'tool:ecc-fe-soc-ysyx-am': {
            type: 'tool',
            name: 'ecc-fe-soc-ysyx-am',
            version: 'latest',
            path: join(toolsDir, 'ecc-fe-soc-ysyx-am', 'latest'),
            installed_at: '2026-06-30T00:00:00Z',
            sha256: 'old-ecc-fe-soc-sha',
            executable: '',
            detected_executables: [],
            active: true,
            managed: true,
          },
        },
      }),
      'utf8',
    )

    const cpuExtractStarted = deferred()
    const releaseCpuExtract = deferred()
    const waitedForCpuJob = deferred()
    const extract = vi.fn(async (archivePath: string, destination: string) => {
      if (archivePath.includes('ecc-fe-cpu-rtl-latest')) {
        cpuExtractStarted.resolve()
        await releaseCpuExtract.promise
        await createInstalledEccFeCpuRtlRoot(destination)
        return
      }
      if (archivePath.includes('ecc-fe-soc-ysyx-am-latest')) {
        await createInstalledEccFeSocRoot(destination)
        return
      }
      if (archivePath.includes('ecc-fe-latest')) {
        await createInstalledEccFeRoot(destination)
        return
      }
      throw new Error(`unexpected archive ${archivePath}`)
    })
    const verifySha256 = vi.fn(async () => true)
    const progress = vi.fn((event: { resource_id: string; phase: string }) => {
      if (
        event.resource_id === 'tool:ecc-fe-cpu-rtl' &&
        event.phase === 'waiting_for_active_job'
      ) {
        waitedForCpuJob.resolve()
      }
    })
    const service = new ResourceManagerService({
      registryUrl: `file://${registryPath}`,
      resourcesDir,
      toolsDir,
      pdksDir: join(root, 'data', 'pdks'),
      archiveExtractor: extract,
      sha256Verifier: verifySha256,
    })

    const firstUpdate = service.updateResource('tool:ecc-fe', progress)
    const firstResult = firstUpdate.catch((error: unknown) => error)
    await withTimeout(cpuExtractStarted.promise, 2000)
    const secondUpdate = service.updateResource('tool:ecc-fe-soc-ysyx-am', progress)

    await withTimeout(waitedForCpuJob.promise, 2000)
    await expect(service.cancelResource('tool:ecc-fe')).resolves.toEqual({
      status: 'cancelled',
      resource_id: 'tool:ecc-fe',
    })
    await expect(firstResult).resolves.toMatchObject({
      message: 'Cancelled installation for tool:ecc-fe',
    })

    releaseCpuExtract.resolve()
    await expect(secondUpdate).resolves.toEqual({
      status: 'started',
      resource_id: 'tool:ecc-fe-soc-ysyx-am',
      version: 'latest',
    })

    const cpuExtractCalls = extract.mock.calls.filter(([archivePath]) => {
      return archivePath.includes('ecc-fe-cpu-rtl-latest')
    })
    expect(cpuExtractCalls).toHaveLength(1)
    expect(progress).toHaveBeenCalledWith(
      expect.objectContaining({
        resource_id: 'tool:ecc-fe-cpu-rtl',
        phase: 'waiting_for_active_job',
      }),
    )
    const manifest = JSON.parse(
      await readFile(join(resourcesDir, 'manifest.json'), 'utf8'),
    ) as {
      installed: Record<
        string,
        { version?: string; sha256?: string; detected_executables?: string[] }
      >
    }
    expect(manifest.installed['tool:ecc-fe']).toMatchObject({
      version: 'latest',
      sha256: 'old-ecc-fe-sha',
    })
    expect(manifest.installed['tool:ecc-fe-soc-ysyx-am']).toMatchObject({
      version: 'latest',
      sha256: socArchive.sha256,
    })
    expect(manifest.installed['tool:ecc-fe-cpu-rtl']).toMatchObject({
      version: 'latest',
      sha256: cpuRtlArchive.sha256,
      detected_executables: [],
    })
  })

  it('does not fetch rolling release sidecars while listing resources', async () => {
    const root = await createTempDir('ecos-resources-')
    const archive = await createEccFeArchive(root)
    const registryPath = join(root, 'registry.json')
    const resourcesDir = join(root, 'state', 'resources')
    const toolsDir = join(root, 'data', 'tools')
    const metadataUrl = 'https://example.com/ecc-fe-latest.metadata.json'
    const shaUrl = 'https://example.com/ecc-fe-latest.tar.gz.sha256'
    await mkdir(resourcesDir, { recursive: true })
    await writeFile(
      registryPath,
      JSON.stringify({
        schema_version: 2,
        tools: [
          {
            name: 'ecc-fe',
            display_name: 'ECC-FE Frontend Flow',
            description: 'Frontend flow runtime CLI',
            category: 'frontend',
            homepage: 'https://github.com/openecos-projects/ecc-fe',
            versions: [
              {
                version: 'latest',
                platforms: {
                  'all-platform': {
                    url: `file://${archive.path}`,
                    metadata_url: metadataUrl,
                    sha256_url: shaUrl,
                    sha256: 'b'.repeat(64),
                    size: 1,
                    strip_prefix: 'ecc-fe-runtime',
                  },
                },
                requires: [],
              },
            ],
          },
        ],
        pdks: [],
      }),
      'utf8',
    )
    await createInstalledEccFeRoot(join(toolsDir, 'ecc-fe', 'latest'))
    await writeFile(
      join(resourcesDir, 'manifest.json'),
      JSON.stringify({
        schema_version: 1,
        installed: {
          'tool:ecc-fe': {
            type: 'tool',
            name: 'ecc-fe',
            version: 'latest',
            path: join(toolsDir, 'ecc-fe', 'latest'),
            installed_at: '2026-06-30T00:00:00Z',
            sha256: 'c'.repeat(64),
            size: 1,
            executable: 'bin/ecc-fe',
            detected_executables: ['bin/ecc-fe'],
            active: true,
            managed: true,
          },
        },
      }),
      'utf8',
    )
    const fetchImpl = vi.fn(async (url: string | URL | Request) => {
      throw new Error(`unexpected fetch ${String(url)}`)
    })
    const service = new ResourceManagerService({
      registryUrl: `file://${registryPath}`,
      resourcesDir,
      toolsDir,
      pdksDir: join(root, 'data', 'pdks'),
      fetchImpl: fetchImpl as typeof fetch,
    })

    await expect(service.getResource('tool:ecc-fe')).resolves.toMatchObject({
      status: 'installed',
      installed_version: 'latest',
      available_versions: ['latest'],
      size: 1,
      actions: ['uninstall'],
    })
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('checks rolling release sha256 sidecars manually and then marks latest tools as updatable', async () => {
    const root = await createTempDir('ecos-resources-')
    const archive = await createEccFeArchive(root)
    const registryPath = join(root, 'registry.json')
    const resourcesDir = join(root, 'state', 'resources')
    const toolsDir = join(root, 'data', 'tools')
    const shaUrl = 'https://example.com/ecc-fe-latest.tar.gz.sha256'
    const installedSha = 'c'.repeat(64)
    const latestSha = 'd'.repeat(64)
    await mkdir(resourcesDir, { recursive: true })
    await writeFile(
      registryPath,
      JSON.stringify({
        schema_version: 2,
        tools: [
          {
            name: 'ecc-fe',
            display_name: 'ECC-FE Frontend Flow',
            description: 'Frontend flow runtime CLI',
            category: 'frontend',
            homepage: 'https://github.com/openecos-projects/ecc-fe',
            versions: [
              {
                version: 'latest',
                platforms: {
                  'all-platform': {
                    url: `file://${archive.path}`,
                    sha256_url: shaUrl,
                    sha256: latestSha,
                    size: archive.size,
                    strip_prefix: 'ecc-fe-runtime',
                  },
                },
                requires: [],
              },
            ],
          },
        ],
        pdks: [],
      }),
      'utf8',
    )
    await createInstalledEccFeRoot(join(toolsDir, 'ecc-fe', 'latest'))
    await writeFile(
      join(resourcesDir, 'manifest.json'),
      JSON.stringify({
        schema_version: 1,
        installed: {
          'tool:ecc-fe': {
            type: 'tool',
            name: 'ecc-fe',
            version: 'latest',
            path: join(toolsDir, 'ecc-fe', 'latest'),
            installed_at: '2026-06-30T00:00:00Z',
            sha256: installedSha,
            executable: 'bin/ecc-fe',
            detected_executables: ['bin/ecc-fe'],
            active: true,
            managed: true,
          },
        },
      }),
      'utf8',
    )
    const fetchImpl = vi.fn(async (url: string | URL | Request) => {
      const requestUrl = String(url)
      if (requestUrl === shaUrl) {
        return new Response(`${latestSha}  ecc-fe-latest.tar.gz\n`, { status: 200 })
      }
      throw new Error(`unexpected fetch ${requestUrl}`)
    })
    const service = new ResourceManagerService({
      registryUrl: `file://${registryPath}`,
      resourcesDir,
      toolsDir,
      cacheDir: join(root, 'cache'),
      pdksDir: join(root, 'data', 'pdks'),
      fetchImpl: fetchImpl as typeof fetch,
    })

    await expect(service.getResource('tool:ecc-fe')).resolves.toMatchObject({
      status: 'installed',
      actions: ['uninstall'],
    })

    await expect(service.checkResourceUpdates({ force: true })).resolves.toMatchObject({
      status: 'ok',
      checked_count: 1,
      update_count: 1,
      resources: [
        expect.objectContaining({
          resource_id: 'tool:ecc-fe',
          sha256: latestSha,
          status: 'checked',
          update_available: true,
        }),
      ],
    })

    await expect(service.getResource('tool:ecc-fe')).resolves.toMatchObject({
      status: 'update_available',
      actions: ['update', 'uninstall'],
      health: expect.objectContaining({
        update_check: expect.objectContaining({
          sha256: latestSha,
          update_url: shaUrl,
          status: 'checked',
        }),
      }),
    })
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })

  it('checks rolling release metadata manually and then marks latest tools as updatable', async () => {
    const root = await createTempDir('ecos-resources-')
    const archive = await createEccFeArchive(root)
    const registryPath = join(root, 'registry.json')
    const resourcesDir = join(root, 'state', 'resources')
    const toolsDir = join(root, 'data', 'tools')
    const metadataUrl = 'https://example.com/ecc-fe-latest.metadata.json'
    const installedSha = 'c'.repeat(64)
    const latestSha = 'd'.repeat(64)
    await mkdir(resourcesDir, { recursive: true })
    await writeFile(
      registryPath,
      JSON.stringify({
        schema_version: 2,
        tools: [
          {
            name: 'ecc-fe',
            display_name: 'ECC-FE Frontend Flow',
            description: 'Frontend flow runtime CLI',
            category: 'frontend',
            homepage: 'https://github.com/openecos-projects/ecc-fe',
            versions: [
              {
                version: 'latest',
                platforms: {
                  'all-platform': {
                    url: `file://${archive.path}`,
                    metadata_url: metadataUrl,
                    sha256: latestSha,
                    size: 1,
                    strip_prefix: 'ecc-fe-runtime',
                  },
                },
                requires: [],
              },
            ],
          },
        ],
        pdks: [],
      }),
      'utf8',
    )
    await createInstalledEccFeRoot(join(toolsDir, 'ecc-fe', 'latest'))
    await writeFile(
      join(resourcesDir, 'manifest.json'),
      JSON.stringify({
        schema_version: 1,
        installed: {
          'tool:ecc-fe': {
            type: 'tool',
            name: 'ecc-fe',
            version: 'latest',
            path: join(toolsDir, 'ecc-fe', 'latest'),
            installed_at: '2026-06-30T00:00:00Z',
            sha256: installedSha,
            executable: 'bin/ecc-fe',
            detected_executables: ['bin/ecc-fe'],
            active: true,
            managed: true,
          },
        },
      }),
      'utf8',
    )
    const fetchImpl = vi.fn(async (url: string | URL | Request) => {
      const requestUrl = String(url)
      if (requestUrl === metadataUrl) {
        return new Response(
          JSON.stringify({
            sha256: latestSha,
            size: archive.size,
            commit: 'abcdef0',
            built_at: '2026-06-30T00:00:00Z',
          }),
          { status: 200 },
        )
      }
      throw new Error(`unexpected fetch ${requestUrl}`)
    })
    const service = new ResourceManagerService({
      registryUrl: `file://${registryPath}`,
      resourcesDir,
      toolsDir,
      cacheDir: join(root, 'cache'),
      pdksDir: join(root, 'data', 'pdks'),
      fetchImpl: fetchImpl as typeof fetch,
    })

    await expect(service.checkResourceUpdates({ force: true })).resolves.toMatchObject({
      status: 'ok',
      checked_count: 1,
      update_count: 1,
      resources: [
        expect.objectContaining({
          resource_id: 'tool:ecc-fe',
          sha256: latestSha,
          status: 'checked',
          update_available: true,
        }),
      ],
    })

    await expect(service.getResource('tool:ecc-fe')).resolves.toMatchObject({
      status: 'update_available',
      actions: ['update', 'uninstall'],
      health: expect.objectContaining({
        update_check: expect.objectContaining({
          sha256: latestSha,
          update_url: metadataUrl,
          status: 'checked',
        }),
      }),
    })
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })

  it('uses the registry lock to verify downloads even when release metadata changes', async () => {
    const root = await createTempDir('ecos-resources-')
    const archive = await createEccFeArchive(root)
    const registryPath = join(root, 'registry.json')
    const resourcesDir = join(root, 'state', 'resources')
    const toolsDir = join(root, 'data', 'tools')
    const metadataUrl = 'https://example.com/ecc-fe-latest.metadata.json'
    const shaUrl = 'https://example.com/ecc-fe-latest.tar.gz.sha256'
    const latestSha = 'a'.repeat(64)
    const registrySha = 'b'.repeat(64)
    await mkdir(resourcesDir, { recursive: true })
    await writeFile(
      registryPath,
      JSON.stringify({
        schema_version: 2,
        tools: [
          {
            name: 'ecc-fe',
            display_name: 'ECC-FE Frontend Flow',
            description: 'Frontend flow runtime CLI',
            category: 'frontend',
            homepage: 'https://github.com/openecos-projects/ecc-fe',
            versions: [
              {
                version: 'latest',
                platforms: {
                  'all-platform': {
                    url: `file://${archive.path}`,
                    metadata_url: metadataUrl,
                    sha256_url: shaUrl,
                    sha256: registrySha,
                    size: archive.size,
                    strip_prefix: 'ecc-fe-runtime',
                  },
                },
                requires: [],
              },
            ],
          },
        ],
        pdks: [],
      }),
      'utf8',
    )
    await createInstalledEccFeRoot(join(toolsDir, 'ecc-fe', 'latest'))
    await writeFile(
      join(resourcesDir, 'manifest.json'),
      JSON.stringify({
        schema_version: 1,
        installed: {
          'tool:ecc-fe': {
            type: 'tool',
            name: 'ecc-fe',
            version: 'latest',
            path: join(toolsDir, 'ecc-fe', 'latest'),
            installed_at: '2026-06-30T00:00:00Z',
            sha256: 'c'.repeat(64),
            size: 1,
            executable: 'bin/ecc-fe',
            detected_executables: ['bin/ecc-fe'],
            active: true,
            managed: true,
          },
        },
      }),
      'utf8',
    )
    const fetchImpl = vi.fn(async (url: string | URL | Request) => {
      const requestUrl = String(url)
      if (requestUrl === metadataUrl) {
        return new Response(
          JSON.stringify({
            sha256: latestSha,
            size: archive.size,
            commit: 'abcdef0',
            built_at: '2026-06-30T00:00:00Z',
          }),
          { status: 200 },
        )
      }
      if (requestUrl === shaUrl) {
        return new Response(`${latestSha}  ecc-fe-latest.tar.gz\n`, { status: 200 })
      }
      throw new Error(`unexpected fetch ${requestUrl}`)
    })
    const verifySha256 = vi.fn(
      async (_path: string, expected: string) => expected === registrySha,
    )
    const service = new ResourceManagerService({
      registryUrl: `file://${registryPath}`,
      resourcesDir,
      toolsDir,
      pdksDir: join(root, 'data', 'pdks'),
      fetchImpl: fetchImpl as typeof fetch,
      sha256Verifier: verifySha256,
    })

    await expect(service.updateResource('tool:ecc-fe')).resolves.toEqual({
      status: 'started',
      resource_id: 'tool:ecc-fe',
      version: 'latest',
    })

    const manifest = JSON.parse(
      await readFile(join(resourcesDir, 'manifest.json'), 'utf8'),
    ) as {
      installed: Record<string, { sha256?: string; size?: number; version?: string }>
    }
    expect(manifest.installed['tool:ecc-fe']).toMatchObject({
      version: 'latest',
      sha256: registrySha,
      size: archive.size,
    })
    expect(verifySha256).toHaveBeenCalledWith(
      expect.any(String),
      registrySha,
      expect.any(AbortSignal),
    )
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('waits for the registry lock before offering a rolling latest update', async () => {
    const root = await createTempDir('ecos-resources-')
    const archive = await createEccFeArchive(root)
    const registryPath = join(root, 'registry.json')
    const resourcesDir = join(root, 'state', 'resources')
    const toolsDir = join(root, 'data', 'tools')
    const metadataUrl = 'https://example.com/ecc-fe-latest.metadata.json'
    const registrySha = 'b'.repeat(64)
    const latestSha = 'd'.repeat(64)
    await mkdir(resourcesDir, { recursive: true })
    await writeFile(
      registryPath,
      JSON.stringify({
        schema_version: 2,
        tools: [
          {
            name: 'ecc-fe',
            display_name: 'ECC-FE Frontend Flow',
            description: 'Frontend flow runtime CLI',
            category: 'frontend',
            homepage: 'https://github.com/openecos-projects/ecc-fe',
            versions: [
              {
                version: 'latest',
                platforms: {
                  'all-platform': {
                    url: `file://${archive.path}`,
                    metadata_url: metadataUrl,
                    sha256: registrySha,
                    size: 1,
                    strip_prefix: 'ecc-fe-runtime',
                  },
                },
                requires: [],
              },
            ],
          },
        ],
        pdks: [],
      }),
      'utf8',
    )
    await createInstalledEccFeRoot(join(toolsDir, 'ecc-fe', 'latest'))
    await writeFile(
      join(resourcesDir, 'manifest.json'),
      JSON.stringify({
        schema_version: 1,
        installed: {
          'tool:ecc-fe': {
            type: 'tool',
            name: 'ecc-fe',
            version: 'latest',
            path: join(toolsDir, 'ecc-fe', 'latest'),
            installed_at: '2026-06-30T00:00:00Z',
            sha256: registrySha,
            size: 1,
            executable: 'bin/ecc-fe',
            detected_executables: ['bin/ecc-fe'],
            active: true,
            managed: true,
          },
        },
      }),
      'utf8',
    )
    const fetchImpl = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            sha256: latestSha,
            size: archive.size,
            commit: 'abcdef0',
            built_at: '2026-06-30T00:00:00Z',
          }),
          { status: 200 },
        ),
    )
    const service = new ResourceManagerService({
      registryUrl: `file://${registryPath}`,
      resourcesDir,
      toolsDir,
      pdksDir: join(root, 'data', 'pdks'),
      fetchImpl: fetchImpl as typeof fetch,
    })

    await expect(service.getResource('tool:ecc-fe')).resolves.toMatchObject({
      status: 'installed',
      installed_version: 'latest',
      available_versions: ['latest'],
      size: 1,
      actions: ['uninstall'],
    })
    expect(fetchImpl).not.toHaveBeenCalled()

    await expect(service.checkResourceUpdates({ force: true })).resolves.toMatchObject({
      status: 'ok',
      checked_count: 0,
      update_count: 0,
      resources: [
        expect.objectContaining({
          resource_id: 'tool:ecc-fe',
          sha256: latestSha,
          status: 'skipped',
          update_available: false,
          error: 'Registry lock has not caught up with the published asset',
        }),
      ],
    })

    await expect(service.getResource('tool:ecc-fe')).resolves.toMatchObject({
      status: 'installed',
      actions: ['uninstall'],
      health: expect.objectContaining({
        update_check: expect.objectContaining({
          sha256: latestSha,
          status: 'skipped',
          error: 'Registry lock has not caught up with the published asset',
        }),
      }),
    })
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })

  it('marks a managed tool version bump as a version update kind', async () => {
    const root = await createTempDir('ecos-resources-')
    const registryPath = join(root, 'registry.json')
    const dirs = testResourceDirs(root)
    await writePinnedEccFeRegistry(registryPath, {
      version: '1.2.0',
      asset: {
        url: 'file:///tmp/ecc-fe.tar',
        sha256: 'b'.repeat(64),
        size: 1,
        strip_prefix: 'ecc-fe-runtime',
      },
    })
    await createInstalledEccFeRoot(join(dirs.toolsDir, 'ecc-fe', '1.1.0'))
    await writeTestManifest(root, {
      'tool:ecc-fe': installedEccFeEntry(root, {
        version: '1.1.0',
        sha256: 'a'.repeat(64),
      }),
    })
    const service = new ResourceManagerService({
      registryUrl: `file://${registryPath}`,
      ...dirs,
    })

    await expect(service.getResource('tool:ecc-fe')).resolves.toMatchObject({
      status: 'update_available',
      update_kind: 'version',
      installed_version: '1.1.0',
      available_versions: ['1.2.0'],
      actions: ['update', 'uninstall'],
    })
  })

  it('marks a same-version tool checksum drift as a rebuild update kind', async () => {
    const root = await createTempDir('ecos-resources-')
    const registryPath = join(root, 'registry.json')
    const dirs = testResourceDirs(root)
    await writePinnedEccFeRegistry(registryPath, {
      version: '1.2.0',
      asset: {
        url: 'file:///tmp/ecc-fe.tar',
        sha256: 'b'.repeat(64),
        size: 1,
        strip_prefix: 'ecc-fe-runtime',
      },
    })
    await createInstalledEccFeRoot(join(dirs.toolsDir, 'ecc-fe', '1.2.0'))
    await writeTestManifest(root, {
      'tool:ecc-fe': installedEccFeEntry(root, {
        version: '1.2.0',
        sha256: 'c'.repeat(64),
      }),
    })
    const service = new ResourceManagerService({
      registryUrl: `file://${registryPath}`,
      ...dirs,
    })

    await expect(service.getResource('tool:ecc-fe')).resolves.toMatchObject({
      status: 'update_available',
      update_kind: 'rebuild',
      installed_version: '1.2.0',
      actions: ['update', 'uninstall'],
    })
  })

  it('keeps a tool with a matching registry checksum installed without an update kind', async () => {
    const root = await createTempDir('ecos-resources-')
    const registryPath = join(root, 'registry.json')
    const dirs = testResourceDirs(root)
    await writePinnedEccFeRegistry(registryPath, {
      version: '1.2.0',
      asset: {
        url: 'file:///tmp/ecc-fe.tar',
        sha256: 'b'.repeat(64),
        size: 1,
        strip_prefix: 'ecc-fe-runtime',
      },
    })
    await createInstalledEccFeRoot(join(dirs.toolsDir, 'ecc-fe', '1.2.0'))
    await writeTestManifest(root, {
      'tool:ecc-fe': installedEccFeEntry(root, {
        version: '1.2.0',
        sha256: 'b'.repeat(64),
      }),
    })
    const service = new ResourceManagerService({
      registryUrl: `file://${registryPath}`,
      ...dirs,
    })

    const resource = await service.getResource('tool:ecc-fe')
    expect(resource).toMatchObject({
      status: 'installed',
      actions: ['uninstall'],
    })
    expect(resource.update_kind).toBeUndefined()
    expect(resource.checksum_missing).toBeUndefined()
  })

  it('flags a managed tool without a recorded checksum instead of reporting drift', async () => {
    const root = await createTempDir('ecos-resources-')
    const registryPath = join(root, 'registry.json')
    const dirs = testResourceDirs(root)
    await writePinnedEccFeRegistry(registryPath, {
      version: '1.2.0',
      asset: {
        url: 'file:///tmp/ecc-fe.tar',
        sha256: 'b'.repeat(64),
        size: 1,
        strip_prefix: 'ecc-fe-runtime',
      },
    })
    await createInstalledEccFeRoot(join(dirs.toolsDir, 'ecc-fe', '1.2.0'))
    await writeTestManifest(root, {
      'tool:ecc-fe': installedEccFeEntry(root, { version: '1.2.0', sha256: '' }),
    })
    const service = new ResourceManagerService({
      registryUrl: `file://${registryPath}`,
      ...dirs,
    })

    const resource = await service.getResource('tool:ecc-fe')
    expect(resource).toMatchObject({
      status: 'installed',
      actions: ['uninstall'],
    })
    expect(resource.checksum_missing).toBe(true)
    expect(resource.update_kind).toBeUndefined()
  })

  it('flags a managed tool missing from the registry when its checksum is unknown', async () => {
    const root = await createTempDir('ecos-resources-')
    const registryPath = join(root, 'registry.json')
    const dirs = testResourceDirs(root)
    await writeFile(
      registryPath,
      JSON.stringify({ schema_version: 2, tools: [], pdks: [] }),
      'utf8',
    )
    await createInstalledEccFeRoot(join(dirs.toolsDir, 'ecc-fe', '1.2.0'))
    await writeTestManifest(root, {
      'tool:ecc-fe': installedEccFeEntry(root, { version: '1.2.0', sha256: '' }),
    })
    const service = new ResourceManagerService({
      registryUrl: `file://${registryPath}`,
      ...dirs,
    })

    const resource = await service.getResource('tool:ecc-fe')
    expect(resource).toMatchObject({
      status: 'installed',
      actions: ['uninstall'],
    })
    expect(resource.checksum_missing).toBe(true)
  })

  it('checks sidecar-less pinned tools against the registry checksum without fetching', async () => {
    const root = await createTempDir('ecos-resources-')
    const registryPath = join(root, 'registry.json')
    const dirs = testResourceDirs(root)
    const registrySha = 'b'.repeat(64)
    const installedSha = 'c'.repeat(64)
    await writePinnedEccFeRegistry(registryPath, {
      version: '1.2.0',
      asset: {
        url: 'file:///tmp/ecc-fe.tar',
        sha256: registrySha,
        size: 1,
        strip_prefix: 'ecc-fe-runtime',
      },
    })
    await createInstalledEccFeRoot(join(dirs.toolsDir, 'ecc-fe', '1.2.0'))
    await writeTestManifest(root, {
      'tool:ecc-fe': installedEccFeEntry(root, {
        version: '1.2.0',
        sha256: installedSha,
      }),
    })
    const fetchImpl = vi.fn(async (url: string | URL | Request) => {
      throw new Error(`unexpected fetch ${String(url)}`)
    })
    const service = new ResourceManagerService({
      registryUrl: `file://${registryPath}`,
      ...dirs,
      fetchImpl: fetchImpl as typeof fetch,
    })

    await expect(service.checkResourceUpdates({ force: true })).resolves.toMatchObject({
      status: 'ok',
      checked_count: 1,
      update_count: 1,
      resources: [
        expect.objectContaining({
          resource_id: 'tool:ecc-fe',
          sha256: registrySha,
          status: 'checked',
          update_available: true,
        }),
      ],
    })
    expect(fetchImpl).not.toHaveBeenCalled()

    await expect(service.getResource('tool:ecc-fe')).resolves.toMatchObject({
      status: 'update_available',
      update_kind: 'rebuild',
      health: expect.objectContaining({
        update_check: expect.objectContaining({
          sha256: registrySha,
          update_url: null,
          status: 'checked',
          update_available: true,
        }),
      }),
    })
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('reports no update for a sidecar-less tool matching the registry checksum', async () => {
    const root = await createTempDir('ecos-resources-')
    const registryPath = join(root, 'registry.json')
    const dirs = testResourceDirs(root)
    const registrySha = 'b'.repeat(64)
    await writePinnedEccFeRegistry(registryPath, {
      version: '1.2.0',
      asset: {
        url: 'file:///tmp/ecc-fe.tar',
        sha256: registrySha,
        size: 1,
        strip_prefix: 'ecc-fe-runtime',
      },
    })
    await createInstalledEccFeRoot(join(dirs.toolsDir, 'ecc-fe', '1.2.0'))
    await writeTestManifest(root, {
      'tool:ecc-fe': installedEccFeEntry(root, {
        version: '1.2.0',
        sha256: registrySha,
      }),
    })
    const fetchImpl = vi.fn(async (url: string | URL | Request) => {
      throw new Error(`unexpected fetch ${String(url)}`)
    })
    const service = new ResourceManagerService({
      registryUrl: `file://${registryPath}`,
      ...dirs,
      fetchImpl: fetchImpl as typeof fetch,
    })

    await expect(service.checkResourceUpdates({ force: true })).resolves.toMatchObject({
      status: 'ok',
      checked_count: 1,
      update_count: 0,
      resources: [
        expect.objectContaining({
          resource_id: 'tool:ecc-fe',
          sha256: registrySha,
          status: 'checked',
          update_available: false,
        }),
      ],
    })
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('skips a sidecar-less tool when the registry asset has no usable checksum', async () => {
    const root = await createTempDir('ecos-resources-')
    const registryPath = join(root, 'registry.json')
    const dirs = testResourceDirs(root)
    await writePinnedEccFeRegistry(registryPath, {
      version: '1.2.0',
      asset: {
        url: 'file:///tmp/ecc-fe.tar',
        sha256: 'not-a-valid-sha',
        size: 1,
        strip_prefix: 'ecc-fe-runtime',
      },
    })
    await createInstalledEccFeRoot(join(dirs.toolsDir, 'ecc-fe', '1.2.0'))
    await writeTestManifest(root, {
      'tool:ecc-fe': installedEccFeEntry(root, {
        version: '1.2.0',
        sha256: 'c'.repeat(64),
      }),
    })
    const service = new ResourceManagerService({
      registryUrl: `file://${registryPath}`,
      ...dirs,
    })

    await expect(service.checkResourceUpdates({ force: true })).resolves.toMatchObject({
      status: 'ok',
      checked_count: 0,
      update_count: 0,
      resources: [
        expect.objectContaining({
          resource_id: 'tool:ecc-fe',
          sha256: null,
          status: 'skipped',
          update_available: false,
          error: 'No sha256 in registry asset',
        }),
      ],
    })

    await expect(service.getResource('tool:ecc-fe')).resolves.toMatchObject({
      status: 'installed',
      actions: ['uninstall'],
    })
  })

  it('records release metadata provenance in the update check cache and health', async () => {
    const root = await createTempDir('ecos-resources-')
    const archive = await createEccFeArchive(root)
    const registryPath = join(root, 'registry.json')
    const dirs = testResourceDirs(root)
    const metadataUrl = 'https://example.com/ecc-fe-latest.metadata.json'
    const installedSha = 'c'.repeat(64)
    const latestSha = 'd'.repeat(64)
    const publishedCommit = 'f'.repeat(40)
    const publishedBuiltAt = '2026-06-30T00:00:00Z'
    await writePinnedEccFeRegistry(registryPath, {
      version: 'latest',
      asset: {
        url: `file://${archive.path}`,
        metadata_url: metadataUrl,
        sha256: latestSha,
        size: 1,
        strip_prefix: 'ecc-fe-runtime',
      },
    })
    await createInstalledEccFeRoot(join(dirs.toolsDir, 'ecc-fe', 'latest'))
    await writeTestManifest(root, {
      'tool:ecc-fe': installedEccFeEntry(root, {
        version: 'latest',
        sha256: installedSha,
      }),
    })
    const fetchImpl = vi.fn(async (url: string | URL | Request) => {
      const requestUrl = String(url)
      if (requestUrl === metadataUrl) {
        return new Response(
          JSON.stringify({
            sha256: latestSha,
            size: archive.size,
            commit: publishedCommit,
            built_at: publishedBuiltAt,
          }),
          { status: 200 },
        )
      }
      throw new Error(`unexpected fetch ${requestUrl}`)
    })
    const service = new ResourceManagerService({
      registryUrl: `file://${registryPath}`,
      ...dirs,
      fetchImpl: fetchImpl as typeof fetch,
    })

    await expect(service.checkResourceUpdates({ force: true })).resolves.toMatchObject({
      status: 'ok',
      checked_count: 1,
      update_count: 1,
      resources: [
        expect.objectContaining({
          resource_id: 'tool:ecc-fe',
          sha256: latestSha,
          status: 'checked',
          update_available: true,
          commit: publishedCommit,
          built_at: publishedBuiltAt,
        }),
      ],
    })

    const cache = JSON.parse(
      await readFile(
        testUpdateCheckCachePath(dirs.cacheDir, `file://${registryPath}`),
        'utf8',
      ),
    ) as { resources: Record<string, unknown> }
    expect(cache.resources['tool:ecc-fe']).toMatchObject({
      sha256: latestSha,
      status: 'checked',
      update_available: true,
      update_url: metadataUrl,
      commit: publishedCommit,
      built_at: publishedBuiltAt,
    })

    await expect(service.getResource('tool:ecc-fe')).resolves.toMatchObject({
      status: 'update_available',
      update_kind: 'rebuild',
      health: expect.objectContaining({
        update_check: expect.objectContaining({
          sha256: latestSha,
          update_url: metadataUrl,
          status: 'checked',
          update_available: true,
          commit: publishedCommit,
          built_at: publishedBuiltAt,
        }),
      }),
    })
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })

  it('normalizes legacy update check caches without release provenance', async () => {
    const root = await createTempDir('ecos-resources-')
    const archive = await createEccFeArchive(root)
    const registryPath = join(root, 'registry.json')
    const dirs = testResourceDirs(root)
    const metadataUrl = 'https://example.com/ecc-fe-latest.metadata.json'
    const installedSha = 'c'.repeat(64)
    const latestSha = 'd'.repeat(64)
    await writePinnedEccFeRegistry(registryPath, {
      version: 'latest',
      asset: {
        url: `file://${archive.path}`,
        metadata_url: metadataUrl,
        sha256: latestSha,
        size: 1,
        strip_prefix: 'ecc-fe-runtime',
      },
    })
    await createInstalledEccFeRoot(join(dirs.toolsDir, 'ecc-fe', 'latest'))
    await writeTestManifest(root, {
      'tool:ecc-fe': installedEccFeEntry(root, {
        version: 'latest',
        sha256: installedSha,
      }),
    })
    await mkdir(dirs.cacheDir, { recursive: true })
    await writeFile(
      testUpdateCheckCachePath(dirs.cacheDir, `file://${registryPath}`),
      JSON.stringify({
        schema_version: 1,
        checked_at: '2026-06-30T00:00:00Z',
        resources: {
          'tool:ecc-fe': {
            resource_id: 'tool:ecc-fe',
            checked_at: '2026-06-30T00:00:00Z',
            sha256: latestSha,
            status: 'checked',
            update_available: true,
            error: null,
            update_url: metadataUrl,
          },
        },
      }),
      'utf8',
    )
    const fetchImpl = vi.fn(async (url: string | URL | Request) => {
      throw new Error(`unexpected fetch ${String(url)}`)
    })
    const service = new ResourceManagerService({
      registryUrl: `file://${registryPath}`,
      ...dirs,
      fetchImpl: fetchImpl as typeof fetch,
    })

    await expect(service.getResource('tool:ecc-fe')).resolves.toMatchObject({
      status: 'update_available',
      update_kind: 'rebuild',
      actions: ['update', 'uninstall'],
      health: expect.objectContaining({
        update_check: expect.objectContaining({
          sha256: latestSha,
          update_url: metadataUrl,
          status: 'checked',
          update_available: true,
          commit: null,
          built_at: null,
        }),
      }),
    })
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('reports a missing update-check cache as stale', async () => {
    const root = await createTempDir('ecos-resources-')
    const dirs = testResourceDirs(root)
    const service = new ResourceManagerService({
      registryUrl: 'https://example.com/registry.json',
      ...dirs,
    })

    await expect(
      service.isUpdateCheckCacheStale(Date.parse('2026-10-10T12:00:00.000Z')),
    ).resolves.toBe(true)
  })

  it('reports update-check cache staleness from the cached checked_at age', async () => {
    const root = await createTempDir('ecos-resources-')
    const dirs = testResourceDirs(root)
    const registryUrl = 'https://example.com/registry.json'
    const cachePath = testUpdateCheckCachePath(dirs.cacheDir, registryUrl)
    await mkdir(dirs.cacheDir, { recursive: true })
    await writeFile(
      cachePath,
      JSON.stringify({
        schema_version: 1,
        checked_at: '2026-10-10T11:00:00.000Z',
        resources: {},
      }),
      'utf8',
    )
    const service = new ResourceManagerService({ registryUrl, ...dirs })

    await expect(
      service.isUpdateCheckCacheStale(Date.parse('2026-10-10T12:00:00.000Z')),
    ).resolves.toBe(false)

    await writeFile(
      cachePath,
      JSON.stringify({
        schema_version: 1,
        checked_at: '2026-10-10T05:00:00.000Z',
        resources: {},
      }),
      'utf8',
    )
    const rereadService = new ResourceManagerService({ registryUrl, ...dirs })
    await expect(
      rereadService.isUpdateCheckCacheStale(Date.parse('2026-10-10T12:00:00.000Z')),
    ).resolves.toBe(true)
  })

  it('marks health.update_check stale from the cached check age', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(Date.parse('2026-10-10T12:00:00.000Z'))
    try {
      const root = await createTempDir('ecos-resources-')
      const archive = await createEccFeArchive(root)
      const registryPath = join(root, 'registry.json')
      const dirs = testResourceDirs(root)
      const metadataUrl = 'https://example.com/ecc-fe-latest.metadata.json'
      const installedSha = 'c'.repeat(64)
      const latestSha = 'd'.repeat(64)
      await writePinnedEccFeRegistry(registryPath, {
        version: 'latest',
        asset: {
          url: `file://${archive.path}`,
          metadata_url: metadataUrl,
          sha256: latestSha,
          size: 1,
          strip_prefix: 'ecc-fe-runtime',
        },
      })
      await createInstalledEccFeRoot(join(dirs.toolsDir, 'ecc-fe', 'latest'))
      await writeTestManifest(root, {
        'tool:ecc-fe': installedEccFeEntry(root, {
          version: 'latest',
          sha256: installedSha,
        }),
      })
      const cachePath = testUpdateCheckCachePath(dirs.cacheDir, `file://${registryPath}`)
      const writeCache = async (checkedAt: string) => {
        await mkdir(dirs.cacheDir, { recursive: true })
        await writeFile(
          cachePath,
          JSON.stringify({
            schema_version: 1,
            checked_at: checkedAt,
            resources: {
              'tool:ecc-fe': {
                resource_id: 'tool:ecc-fe',
                checked_at: checkedAt,
                sha256: latestSha,
                status: 'checked',
                update_available: true,
                error: null,
                update_url: metadataUrl,
              },
            },
          }),
          'utf8',
        )
      }
      const fetchImpl = vi.fn(async (url: string | URL | Request) => {
        throw new Error(`unexpected fetch ${String(url)}`)
      })

      await writeCache('2026-10-10T05:00:00.000Z')
      const staleService = new ResourceManagerService({
        registryUrl: `file://${registryPath}`,
        ...dirs,
        fetchImpl: fetchImpl as typeof fetch,
      })
      const staleResource = await staleService.getResource('tool:ecc-fe')
      expect(staleResource.health.update_check).toMatchObject({ stale: true })

      await writeCache('2026-10-10T11:30:00.000Z')
      const freshService = new ResourceManagerService({
        registryUrl: `file://${registryPath}`,
        ...dirs,
        fetchImpl: fetchImpl as typeof fetch,
      })
      const freshResource = await freshService.getResource('tool:ecc-fe')
      expect(freshResource.health.update_check).toMatchObject({ stale: false })
    } finally {
      vi.useRealTimers()
    }
  })

  it('checks sidecar-less pinned PDKs against the registry checksum without fetching', async () => {
    const root = await createTempDir('ecos-resources-')
    const registryPath = join(root, 'registry.json')
    const dirs = testResourceDirs(root)
    const registrySha = 'b'.repeat(64)
    const installedSha = 'c'.repeat(64)
    await writeIcs55Registry(registryPath, {
      url: 'file:///tmp/ics55.tar',
      sha256: registrySha,
      size: 1,
    })
    await writeTestManifest(root, {
      'pdk:ics55': {
        type: 'pdk',
        id: 'ics55',
        name: 'ICS55 PDK',
        pdk_id: 'ics55',
        version: '2.0.0',
        sha256: installedSha,
        source: 'registry',
        source_url: 'file:///tmp/ics55.tar',
        canonical_path: join(dirs.pdksDir, 'ics55', '2.0.0'),
        path: join(dirs.pdksDir, 'ics55', '2.0.0'),
        detected_files: [],
        detected_file_groups: { directories: [], files: [] },
        imported_at: '2026-06-30T00:00:00Z',
        active: false,
        managed: true,
        health: 'ok',
      },
    })
    const fetchImpl = vi.fn(async (url: string | URL | Request) => {
      throw new Error(`unexpected fetch ${String(url)}`)
    })
    const service = new ResourceManagerService({
      registryUrl: `file://${registryPath}`,
      ...dirs,
      fetchImpl: fetchImpl as typeof fetch,
    })

    await expect(service.checkResourceUpdates({ force: true })).resolves.toMatchObject({
      status: 'ok',
      checked_count: 1,
      update_count: 1,
      resources: [
        expect.objectContaining({
          resource_id: 'pdk:ics55',
          sha256: registrySha,
          status: 'checked',
          update_available: true,
        }),
      ],
    })
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('flags a managed PDK installation without a registry checksum', async () => {
    const root = await createTempDir('ecos-resources-')
    const dirs = testResourceDirs(root)
    const managedRoot = join(dirs.pdksDir, 'demo', '1.0.0')
    const importedRoot = join(root, 'imported-pdk')
    await mkdir(managedRoot, { recursive: true })
    await mkdir(importedRoot, { recursive: true })
    await mkdir(dirs.resourcesDir, { recursive: true })
    await writeFile(
      join(dirs.resourcesDir, 'pdk-inventory.json'),
      JSON.stringify({
        schemaVersion: 1,
        installations: [
          {
            id: 'pdk:demo:managed:1.0.0',
            familyId: 'demo',
            displayName: 'Demo PDK',
            version: '1.0.0',
            root: managedRoot,
            ownership: 'managed',
            registrySha256: null,
          },
          {
            id: 'pdk:demo:local:imported',
            familyId: 'demo',
            displayName: 'Demo PDK',
            version: '1.0.0',
            root: importedRoot,
            ownership: 'imported',
            registrySha256: null,
          },
        ],
        bindings: [],
      }),
      'utf8',
    )
    const service = new ResourceManagerService({
      registryUrl: `file://${join(root, 'registry.json')}`,
      ...dirs,
    })

    const managed = await service.getResource('pdk:demo:managed:1.0.0')
    expect(managed).toMatchObject({ status: 'installed', source: 'registry' })
    expect(managed.checksum_missing).toBe(true)

    const imported = await service.getResource('pdk:demo:local:imported')
    expect(imported).toMatchObject({ status: 'installed', source: 'local' })
    expect(imported.checksum_missing).toBeUndefined()
  })

  it('marks an MPC version bump as a version update kind in the listing', async () => {
    const root = await createTempDir('ecos-resources-')
    const registryPath = join(root, 'registry.json')
    const archive = await createFixtureArchive(root)
    const mpcsDir = join(root, 'data', 'mpcs')
    await writeMpcRegistry(registryPath, { ...archive, sha256: 'b'.repeat(64) }, '0.2.0')
    await mkdir(join(mpcsDir, 'mpc-frame', '0.1.0'), { recursive: true })
    await writeTestManifest(root, {
      'mpc:mpc-frame': installedMpcEntry(root, {
        version: '0.1.0',
        sha256: 'a'.repeat(64),
        sourceUrl: 'https://example.com/mpc-frame-0.1.0.tar.gz',
      }),
    })
    const service = new ResourceManagerService({
      registryUrl: `file://${registryPath}`,
      ...testResourceDirs(root),
      mpcsDir,
    })

    await expect(service.getResource('mpc:mpc-frame')).resolves.toMatchObject({
      status: 'update_available',
      update_kind: 'version',
      installed_version: '0.1.0',
      available_versions: ['0.2.0'],
      actions: ['update', 'uninstall'],
    })
  })

  it('flags a managed MPC without a recorded checksum instead of reporting drift', async () => {
    const root = await createTempDir('ecos-resources-')
    const registryPath = join(root, 'registry.json')
    const archive = await createFixtureArchive(root)
    const mpcsDir = join(root, 'data', 'mpcs')
    await writeMpcRegistry(registryPath, { ...archive, sha256: 'b'.repeat(64) })
    await mkdir(join(mpcsDir, 'mpc-frame', '0.1.0'), { recursive: true })
    await writeTestManifest(root, {
      'mpc:mpc-frame': installedMpcEntry(root, {
        version: '0.1.0',
        sha256: '',
        sourceUrl: 'https://example.com/mpc-frame-0.1.0.tar.gz',
      }),
    })
    const service = new ResourceManagerService({
      registryUrl: `file://${registryPath}`,
      ...testResourceDirs(root),
      mpcsDir,
    })

    const resource = await service.getResource('mpc:mpc-frame')
    expect(resource).toMatchObject({
      status: 'installed',
      actions: ['uninstall'],
    })
    expect(resource.checksum_missing).toBe(true)
    expect(resource.update_kind).toBeUndefined()
  })

  it('probes the upstream branch of a GitHub-sourced MPC and reports a moved head', async () => {
    const root = await createTempDir('ecos-resources-')
    const registryPath = join(root, 'registry.json')
    const archive = await createFixtureArchive(root)
    const mpcsDir = join(root, 'data', 'mpcs')
    const installedSha = 'a'.repeat(64)
    const registrySha = 'b'.repeat(64)
    const installedCommit = '1'.repeat(40)
    const headCommit = '2'.repeat(40)
    await writeMpcRegistry(registryPath, { ...archive, sha256: registrySha }, '0.1.0', {
      updateSource: { type: 'github_branch', branch: 'main' },
      url: `https://github.com/openecos-projects/mpc-frame/archive/${headCommit}.tar.gz`,
    })
    await mkdir(join(mpcsDir, 'mpc-frame', '0.1.0'), { recursive: true })
    await writeTestManifest(root, {
      'mpc:mpc-frame': installedMpcEntry(root, {
        version: '0.1.0',
        sha256: installedSha,
        sourceUrl: `https://github.com/openecos-projects/mpc-frame/archive/${installedCommit}.tar.gz`,
      }),
    })
    const fetchImpl = vi.fn(async (url: string | URL | Request) => {
      const requestUrl = String(url)
      if (
        requestUrl ===
        'https://api.github.com/repos/openecos-projects/mpc-frame/commits/main'
      ) {
        return new Response(JSON.stringify({ sha: headCommit }), { status: 200 })
      }
      throw new Error(`unexpected fetch ${requestUrl}`)
    })
    const service = new ResourceManagerService({
      registryUrl: `file://${registryPath}`,
      ...testResourceDirs(root),
      mpcsDir,
      fetchImpl: fetchImpl as typeof fetch,
    })

    await expect(service.checkResourceUpdates({ force: true })).resolves.toMatchObject({
      status: 'ok',
      checked_count: 1,
      update_count: 1,
      resources: [
        expect.objectContaining({
          resource_id: 'mpc:mpc-frame',
          sha256: null,
          status: 'checked',
          update_available: true,
          commit: headCommit,
          error: null,
        }),
      ],
    })
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })

  it('reports no MPC update when the probed branch head matches the install', async () => {
    const root = await createTempDir('ecos-resources-')
    const registryPath = join(root, 'registry.json')
    const archive = await createFixtureArchive(root)
    const mpcsDir = join(root, 'data', 'mpcs')
    const installedSha = 'a'.repeat(64)
    const installedCommit = '1'.repeat(40)
    await writeMpcRegistry(registryPath, { ...archive, sha256: installedSha }, '0.1.0', {
      updateSource: { type: 'github_branch', branch: 'main' },
      url: `https://github.com/openecos-projects/mpc-frame/archive/${installedCommit}.tar.gz`,
    })
    await mkdir(join(mpcsDir, 'mpc-frame', '0.1.0'), { recursive: true })
    await writeTestManifest(root, {
      'mpc:mpc-frame': installedMpcEntry(root, {
        version: '0.1.0',
        sha256: installedSha,
        sourceUrl: `https://codeload.github.com/openecos-projects/mpc-frame/tar.gz/${installedCommit}`,
      }),
    })
    const fetchImpl = vi.fn(async (url: string | URL | Request) => {
      const requestUrl = String(url)
      if (
        requestUrl ===
        'https://api.github.com/repos/openecos-projects/mpc-frame/commits/main'
      ) {
        return new Response(JSON.stringify({ sha: installedCommit }), { status: 200 })
      }
      throw new Error(`unexpected fetch ${requestUrl}`)
    })
    const service = new ResourceManagerService({
      registryUrl: `file://${registryPath}`,
      ...testResourceDirs(root),
      mpcsDir,
      fetchImpl: fetchImpl as typeof fetch,
    })

    await expect(service.checkResourceUpdates({ force: true })).resolves.toMatchObject({
      status: 'ok',
      checked_count: 1,
      update_count: 0,
      resources: [
        expect.objectContaining({
          resource_id: 'mpc:mpc-frame',
          sha256: null,
          status: 'checked',
          update_available: false,
          commit: installedCommit,
          error: null,
        }),
      ],
    })
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })

  it('skips the MPC update probe silently when the upstream probe fails', async () => {
    const root = await createTempDir('ecos-resources-')
    const registryPath = join(root, 'registry.json')
    const archive = await createFixtureArchive(root)
    const mpcsDir = join(root, 'data', 'mpcs')
    const installedSha = 'a'.repeat(64)
    const installedCommit = '1'.repeat(40)
    await writeMpcRegistry(registryPath, { ...archive, sha256: installedSha }, '0.1.0', {
      updateSource: { type: 'github_branch', branch: 'main' },
    })
    await mkdir(join(mpcsDir, 'mpc-frame', '0.1.0'), { recursive: true })
    await writeTestManifest(root, {
      'mpc:mpc-frame': installedMpcEntry(root, {
        version: '0.1.0',
        sha256: installedSha,
        sourceUrl: `https://github.com/openecos-projects/mpc-frame/archive/${installedCommit}.tar.gz`,
      }),
    })
    const fetchImpl = vi.fn(async () => new Response('not found', { status: 404 }))
    const service = new ResourceManagerService({
      registryUrl: `file://${registryPath}`,
      ...testResourceDirs(root),
      mpcsDir,
      fetchImpl: fetchImpl as typeof fetch,
    })

    await expect(service.checkResourceUpdates({ force: true })).resolves.toMatchObject({
      status: 'ok',
      checked_count: 0,
      update_count: 0,
      resources: [
        expect.objectContaining({
          resource_id: 'mpc:mpc-frame',
          sha256: null,
          status: 'skipped',
          update_available: false,
          error: 'Unable to probe the upstream branch head',
          commit: null,
        }),
      ],
    })
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })

  it('skips the MPC update probe when the installed source URL has no pinned commit', async () => {
    const root = await createTempDir('ecos-resources-')
    const registryPath = join(root, 'registry.json')
    const archive = await createFixtureArchive(root)
    const mpcsDir = join(root, 'data', 'mpcs')
    const installedSha = 'a'.repeat(64)
    await writeMpcRegistry(registryPath, { ...archive, sha256: installedSha }, '0.1.0', {
      updateSource: { type: 'github_branch', branch: 'main' },
    })
    await mkdir(join(mpcsDir, 'mpc-frame', '0.1.0'), { recursive: true })
    await writeTestManifest(root, {
      'mpc:mpc-frame': installedMpcEntry(root, {
        version: '0.1.0',
        sha256: installedSha,
        sourceUrl: 'https://example.com/stale-mpc-frame.tar.gz',
      }),
    })
    const fetchImpl = vi.fn(async (url: string | URL | Request) => {
      throw new Error(`unexpected fetch ${String(url)}`)
    })
    const service = new ResourceManagerService({
      registryUrl: `file://${registryPath}`,
      ...testResourceDirs(root),
      mpcsDir,
      fetchImpl: fetchImpl as typeof fetch,
    })

    await expect(service.checkResourceUpdates({ force: true })).resolves.toMatchObject({
      status: 'ok',
      checked_count: 0,
      update_count: 0,
      resources: [
        expect.objectContaining({
          resource_id: 'mpc:mpc-frame',
          sha256: null,
          status: 'skipped',
          update_available: false,
          error: 'Unable to resolve the installed MPC source commit',
          commit: null,
        }),
      ],
    })
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('never offers a downgrade when an installed MPC is newer than the registry lock', async () => {
    const root = await createTempDir('ecos-resources-')
    const registryPath = join(root, 'registry.json')
    const archive = await createFixtureArchive(root)
    const mpcsDir = join(root, 'data', 'mpcs')
    const installedSha = 'a'.repeat(64)
    const installedCommit = '1'.repeat(40)
    const headCommit = '2'.repeat(40)
    await writeMpcRegistry(
      registryPath,
      { ...archive, sha256: 'b'.repeat(64) },
      '0.1.0',
      {
        updateSource: { type: 'github_branch', branch: 'main' },
        url: `https://github.com/openecos-projects/mpc-frame/archive/${installedCommit}.tar.gz`,
      },
    )
    await mkdir(join(mpcsDir, 'mpc-frame', '0.1.0'), { recursive: true })
    await writeTestManifest(root, {
      'mpc:mpc-frame': installedMpcEntry(root, {
        version: '0.1.0',
        sha256: installedSha,
        sourceUrl: `https://github.com/openecos-projects/mpc-frame/archive/${headCommit}.tar.gz`,
      }),
    })
    const fetchImpl = vi.fn(async (url: string | URL | Request) => {
      const requestUrl = String(url)
      if (
        requestUrl ===
        'https://api.github.com/repos/openecos-projects/mpc-frame/commits/main'
      ) {
        return new Response(JSON.stringify({ sha: headCommit }), { status: 200 })
      }
      throw new Error(`unexpected fetch ${requestUrl}`)
    })
    const service = new ResourceManagerService({
      registryUrl: `file://${registryPath}`,
      ...testResourceDirs(root),
      mpcsDir,
      fetchImpl: fetchImpl as typeof fetch,
    })

    await expect(service.checkResourceUpdates({ force: true })).resolves.toMatchObject({
      status: 'ok',
      checked_count: 0,
      update_count: 0,
      resources: [
        expect.objectContaining({
          resource_id: 'mpc:mpc-frame',
          sha256: null,
          status: 'skipped',
          update_available: false,
          error: 'Registry lock has not caught up with the published branch',
          commit: headCommit,
        }),
      ],
    })
    expect(fetchImpl).toHaveBeenCalledTimes(1)

    await expect(service.getResource('mpc:mpc-frame')).resolves.toMatchObject({
      status: 'installed',
      actions: ['uninstall'],
    })
  })

  it('skips the MPC branch probe when the registry asset currency cannot be verified', async () => {
    const root = await createTempDir('ecos-resources-')
    const registryPath = join(root, 'registry.json')
    const archive = await createFixtureArchive(root)
    const mpcsDir = join(root, 'data', 'mpcs')
    const installedSha = 'a'.repeat(64)
    const installedCommit = '1'.repeat(40)
    const headCommit = '2'.repeat(40)
    await writeMpcRegistry(registryPath, { ...archive, sha256: installedSha }, '0.1.0', {
      updateSource: { type: 'github_branch', branch: 'main' },
    })
    await mkdir(join(mpcsDir, 'mpc-frame', '0.1.0'), { recursive: true })
    await writeTestManifest(root, {
      'mpc:mpc-frame': installedMpcEntry(root, {
        version: '0.1.0',
        sha256: installedSha,
        sourceUrl: `https://github.com/openecos-projects/mpc-frame/archive/${installedCommit}.tar.gz`,
      }),
    })
    const fetchImpl = vi.fn(async (url: string | URL | Request) => {
      const requestUrl = String(url)
      if (
        requestUrl ===
        'https://api.github.com/repos/openecos-projects/mpc-frame/commits/main'
      ) {
        return new Response(JSON.stringify({ sha: headCommit }), { status: 200 })
      }
      throw new Error(`unexpected fetch ${requestUrl}`)
    })
    const service = new ResourceManagerService({
      registryUrl: `file://${registryPath}`,
      ...testResourceDirs(root),
      mpcsDir,
      fetchImpl: fetchImpl as typeof fetch,
    })

    await expect(service.checkResourceUpdates({ force: true })).resolves.toMatchObject({
      status: 'ok',
      checked_count: 0,
      update_count: 0,
      resources: [
        expect.objectContaining({
          resource_id: 'mpc:mpc-frame',
          sha256: null,
          status: 'skipped',
          update_available: false,
          error: 'Unable to verify registry asset currency',
          commit: null,
        }),
      ],
    })
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })

  it('surfaces the MPC branch probe result in the listed resource health', async () => {
    const root = await createTempDir('ecos-resources-')
    const registryPath = join(root, 'registry.json')
    const archive = await createFixtureArchive(root)
    const mpcsDir = join(root, 'data', 'mpcs')
    const installedSha = 'a'.repeat(64)
    const registrySha = 'b'.repeat(64)
    const installedCommit = '1'.repeat(40)
    const headCommit = '2'.repeat(40)
    await writeMpcRegistry(registryPath, { ...archive, sha256: registrySha }, '0.1.0', {
      updateSource: { type: 'github_branch', branch: 'main' },
      url: `https://github.com/openecos-projects/mpc-frame/archive/${headCommit}.tar.gz`,
    })
    await mkdir(join(mpcsDir, 'mpc-frame', '0.1.0'), { recursive: true })
    await writeTestManifest(root, {
      'mpc:mpc-frame': installedMpcEntry(root, {
        version: '0.1.0',
        sha256: installedSha,
        sourceUrl: `https://github.com/openecos-projects/mpc-frame/archive/${installedCommit}.tar.gz`,
      }),
    })
    const fetchImpl = vi.fn(async (url: string | URL | Request) => {
      const requestUrl = String(url)
      if (
        requestUrl ===
        'https://api.github.com/repos/openecos-projects/mpc-frame/commits/main'
      ) {
        return new Response(JSON.stringify({ sha: headCommit }), { status: 200 })
      }
      throw new Error(`unexpected fetch ${requestUrl}`)
    })
    const service = new ResourceManagerService({
      registryUrl: `file://${registryPath}`,
      ...testResourceDirs(root),
      mpcsDir,
      fetchImpl: fetchImpl as typeof fetch,
    })

    await expect(service.checkResourceUpdates({ force: true })).resolves.toMatchObject({
      status: 'ok',
      checked_count: 1,
      update_count: 1,
    })

    await expect(service.getResource('mpc:mpc-frame')).resolves.toMatchObject({
      status: 'update_available',
      update_kind: 'rebuild',
      health: expect.objectContaining({
        update_check: expect.objectContaining({
          checked_at: expect.any(String),
          sha256: null,
          status: 'checked',
          update_available: true,
          commit: headCommit,
        }),
      }),
    })
  })

  it('streams remote downloads and emits byte progress while downloading a managed tool', async () => {
    const root = await createTempDir('ecos-resources-')
    const registryPath = join(root, 'registry.json')
    await writeFile(
      registryPath,
      JSON.stringify({
        schema_version: 2,
        tools: [
          {
            name: 'yosys',
            display_name: 'Yosys',
            description: 'RTL synthesis',
            category: 'synthesis',
            homepage: '',
            versions: [
              {
                version: '0.61',
                platforms: {
                  'all-platform': {
                    url: 'https://example.com/yosys.tar',
                    sha256: 'fixture-sha',
                    size: 9,
                  },
                },
              },
            ],
          },
        ],
        pdks: [],
      }),
      'utf8',
    )
    const chunks = [
      new Uint8Array([1, 2, 3]),
      new Uint8Array([4, 5, 6]),
      new Uint8Array([7, 8, 9]),
    ]
    const fetchImpl = vi.fn(async (url: string | URL | Request) => {
      expect(String(url)).toBe('https://example.com/yosys.tar')
      return new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            for (const chunk of chunks) {
              controller.enqueue(chunk)
            }
            controller.close()
          },
        }),
        {
          status: 200,
        },
      )
    })
    const extract = vi.fn(async (_archivePath: string, destination: string) => {
      await mkdir(join(destination, 'bin'), { recursive: true })
      const executable = join(destination, 'bin', 'yosys')
      await writeFile(executable, '#!/bin/sh\n', 'utf8')
      await chmod(executable, 0o755)
    })
    const verifySha256 = vi.fn(async () => true)
    const service = new ResourceManagerService({
      registryUrl: `file://${registryPath}`,
      resourcesDir: join(root, 'state', 'resources'),
      toolsDir: join(root, 'data', 'tools'),
      pdksDir: join(root, 'data', 'pdks'),
      archiveExtractor: extract,
      fetchImpl: fetchImpl as typeof fetch,
      sha256Verifier: verifySha256,
    })
    const progress = vi.fn()

    await service.installResource('tool:yosys', '0.61', progress)

    const extractingEvents = progress.mock.calls
      .map(([event]) => event)
      .filter((event) => event.phase === 'extracting')
    expect(extractingEvents).not.toContainEqual(
      expect.objectContaining({
        progress: 0,
      }),
    )
    expect(progress).toHaveBeenCalledWith(
      expect.objectContaining({
        phase: 'downloading',
        progress: 1 / 3,
      }),
    )
    expect(progress).toHaveBeenCalledWith(
      expect.objectContaining({
        phase: 'downloading',
        progress: 2 / 3,
      }),
    )
    expect(progress).toHaveBeenCalledWith(
      expect.objectContaining({
        phase: 'downloading',
        progress: 1,
      }),
    )
    const downloadingProgress = progress.mock.calls
      .map(([event]) => event)
      .filter((event) => event.phase === 'downloading')
      .map((event) => event.progress)
    expect(downloadingProgress.at(-1)).toBe(1)
    expect(downloadingProgress.slice(0, -1)).not.toContain(1)
    expect(progress).toHaveBeenCalledWith(
      expect.objectContaining({
        phase: 'extracting',
        progress: 0.05,
      }),
    )
    expect(progress).toHaveBeenCalledWith(
      expect.objectContaining({
        phase: 'extracting',
        progress: 0.98,
      }),
    )
  })

  it('resumes a stream after an interrupted download using a byte range', async () => {
    const root = await createTempDir('ecos-resources-')
    const registryPath = join(root, 'registry.json')
    await writeFile(
      registryPath,
      JSON.stringify({
        schema_version: 2,
        tools: [
          {
            name: 'yosys',
            display_name: 'Yosys',
            description: 'RTL synthesis',
            category: 'synthesis',
            homepage: '',
            versions: [
              {
                version: '0.61',
                platforms: {
                  'all-platform': {
                    url: 'https://example.com/yosys.tar',
                    sha256: 'fixture-sha',
                    size: 9,
                  },
                },
              },
            ],
          },
        ],
        pdks: [],
      }),
      'utf8',
    )
    let calls = 0
    const fetchImpl = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      calls += 1
      if (calls === 1) {
        return new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(new Uint8Array([1, 2, 3]))
              controller.close()
            },
          }),
          { status: 200, headers: { 'content-length': '9' } },
        )
      }
      const headers = init?.headers as Record<string, string> | undefined
      expect(headers?.Range).toBe('bytes=3-')
      return new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new Uint8Array([4, 5, 6, 7, 8, 9]))
            controller.close()
          },
        }),
        {
          status: 206,
          headers: {
            'content-range': 'bytes 3-8/9',
            'content-length': '6',
          },
        },
      )
    })
    const extract = vi.fn(async (_archivePath: string, destination: string) => {
      await mkdir(join(destination, 'bin'), { recursive: true })
      const executable = join(destination, 'bin', 'yosys')
      await writeFile(executable, '#!/bin/sh\n', 'utf8')
      await chmod(executable, 0o755)
    })
    const service = new ResourceManagerService({
      registryUrl: `file://${registryPath}`,
      resourcesDir: join(root, 'state', 'resources'),
      toolsDir: join(root, 'data', 'tools'),
      pdksDir: join(root, 'data', 'pdks'),
      archiveExtractor: extract,
      fetchImpl: fetchImpl as typeof fetch,
      sha256Verifier: vi.fn(async () => true),
    })

    await service.installResource('tool:yosys', '0.61')

    expect(fetchImpl).toHaveBeenCalledTimes(2)
    expect(extract).toHaveBeenCalledTimes(1)
  })

  it('reports the source URL and network cause when a tool download fails before a response', async () => {
    const root = await createTempDir('ecos-resources-')
    const registryPath = join(root, 'registry.json')
    await writeFile(
      registryPath,
      JSON.stringify({
        schema_version: 2,
        tools: [
          {
            name: 'yosys',
            display_name: 'Yosys',
            description: 'RTL synthesis',
            category: 'synthesis',
            homepage: '',
            versions: [
              {
                version: '0.61',
                platforms: {
                  'all-platform': {
                    url: 'https://github.com/YosysHQ/oss-cad-suite-build/releases/download/0.61/yosys.tar',
                    sha256: 'fixture-sha',
                    size: 20,
                  },
                },
              },
            ],
          },
        ],
        pdks: [],
      }),
      'utf8',
    )
    const cause = Object.assign(new Error('Connect Timeout Error'), {
      code: 'UND_ERR_CONNECT_TIMEOUT',
    })
    const fetchError = Object.assign(new TypeError('fetch failed'), { cause })
    const fetchImpl = vi.fn(async () => {
      throw fetchError
    }) as unknown as typeof fetch
    const service = new ResourceManagerService({
      registryUrl: `file://${registryPath}`,
      resourcesDir: join(root, 'state', 'resources'),
      toolsDir: join(root, 'data', 'tools'),
      pdksDir: join(root, 'data', 'pdks'),
      fetchImpl,
    })
    const progress = vi.fn()
    const expectedMessage =
      'Failed to download https://github.com/YosysHQ/oss-cad-suite-build/releases/download/0.61/yosys.tar: fetch failed (UND_ERR_CONNECT_TIMEOUT: Connect Timeout Error) (after 3 attempts; received 0 B)'

    await expect(service.installResource('tool:yosys', '0.61', progress)).rejects.toThrow(
      expectedMessage,
    )
    expect(progress).toHaveBeenCalledWith(
      expect.objectContaining({
        phase: 'error',
        message: expectedMessage,
        error: expectedMessage,
      }),
    )
  })

  it('falls back to the direct GitHub codeload URL for archive downloads', async () => {
    const root = await createTempDir('ecos-resources-')
    const registryPath = join(root, 'registry.json')
    const archiveUrl =
      'https://github.com/openecos-projects/mpc-frame/archive/80f226fdd11d7a9e651ca0b113d320606b2c549c.tar.gz'
    const codeloadUrl =
      'https://codeload.github.com/openecos-projects/mpc-frame/tar.gz/80f226fdd11d7a9e651ca0b113d320606b2c549c'
    const archive = Buffer.from('archive')
    await writeFile(
      registryPath,
      JSON.stringify({
        schema_version: 2,
        tools: [],
        pdks: [],
        mpcs: [
          {
            id: 'mpc-frame',
            display_name: 'MPC Frame',
            versions: [
              {
                version: '0.1.0',
                platforms: {
                  'all-platform': {
                    url: archiveUrl,
                    sha256: createHash('sha256').update(archive).digest('hex'),
                    size: archive.byteLength,
                    strip_prefix: 'mpc-frame-80f226fdd11d7a9e651ca0b113d320606b2c549c',
                  },
                },
              },
            ],
          },
        ],
      }),
      'utf8',
    )
    const fetchImpl = vi.fn(async (url: string | URL | Request) => {
      if (String(url) === archiveUrl) throw new TypeError('fetch failed')
      expect(String(url)).toBe(codeloadUrl)
      return new Response(archive)
    })
    const service = new ResourceManagerService({
      registryUrl: `file://${registryPath}`,
      ...testResourceDirs(root),
      fetchImpl: fetchImpl as typeof fetch,
      archiveExtractor: vi.fn(async () => undefined),
    })

    await expect(service.installResource('mpc:mpc-frame')).rejects.toThrow(
      'Unable to read MPC spec',
    )
    expect(fetchImpl).toHaveBeenCalledWith(archiveUrl, expect.anything())
    expect(fetchImpl).toHaveBeenCalledWith(codeloadUrl, expect.anything())
  })

  it('cancels an active tool download and removes temporary downloads', async () => {
    const root = await createTempDir('ecos-resources-')
    const registryPath = join(root, 'registry.json')
    await writeFile(
      registryPath,
      JSON.stringify({
        schema_version: 2,
        tools: [
          {
            name: 'yosys',
            display_name: 'Yosys',
            description: 'RTL synthesis',
            category: 'synthesis',
            homepage: '',
            versions: [
              {
                version: '0.61',
                platforms: {
                  'all-platform': {
                    url: 'https://example.com/yosys.tar',
                    sha256: 'fixture-sha',
                    size: 9,
                  },
                },
              },
            ],
          },
        ],
        pdks: [],
      }),
      'utf8',
    )
    let controller: ReadableStreamDefaultController<Uint8Array> | null = null
    let started = false
    const fetchImpl = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      init?.signal?.addEventListener('abort', () => {
        controller?.error(new DOMException('The operation was aborted.', 'AbortError'))
      })
      return new Response(
        new ReadableStream<Uint8Array>({
          start(nextController) {
            started = true
            controller = nextController
            nextController.enqueue(new Uint8Array([1, 2, 3]))
          },
        }),
        { status: 200 },
      )
    }) as typeof fetch
    const service = new ResourceManagerService({
      registryUrl: `file://${registryPath}`,
      resourcesDir: join(root, 'state', 'resources'),
      toolsDir: join(root, 'data', 'tools'),
      pdksDir: join(root, 'data', 'pdks'),
      fetchImpl,
    })
    const progress = vi.fn()

    const install = service.installResource('tool:yosys', '0.61', progress)
    await vi.waitFor(() => {
      expect(started).toBe(true)
    })

    await expect(service.cancelResource('tool:yosys')).resolves.toEqual({
      status: 'cancelled',
      resource_id: 'tool:yosys',
    })
    await expect(install).rejects.toThrow('Cancelled download for tool:yosys')
    expect(progress).toHaveBeenCalledWith(
      expect.objectContaining({
        resource_id: 'tool:yosys',
        phase: 'cancelled',
        message: 'Cancelled download for tool:yosys',
        error: 'Cancelled download for tool:yosys',
      }),
    )
    await expect(readdir(join(root, 'state', 'resources', 'downloads'))).resolves.toEqual(
      [expect.stringMatching(/\.part$/)],
    )
  })

  it('stops copying a local archive before cancellation completes', async () => {
    const root = await createTempDir('ecos-resources-')
    const registryPath = join(root, 'registry.json')
    const archivePath = join(root, 'large-yosys.tar')
    const archiveSize = 4 * 1024 * 1024
    await writeFile(archivePath, Buffer.alloc(archiveSize, 1))
    await writeYosysRegistry(registryPath, {
      url: `file://${archivePath}`,
      sha256: 'fixture-sha',
      size: archiveSize,
    })
    const extract = vi.fn(async () => undefined)
    let cancellation: Promise<unknown> | undefined
    let service!: ResourceManagerService
    const progress = vi.fn((event: { phase: string; progress: number }) => {
      if (
        event.phase === 'downloading' &&
        event.progress > 0 &&
        event.progress < 1 &&
        !cancellation
      ) {
        cancellation = service.cancelResource('tool:yosys')
      }
    })
    service = new ResourceManagerService({
      registryUrl: `file://${registryPath}`,
      ...testResourceDirs(root),
      archiveExtractor: extract,
      sha256Verifier: vi.fn(async () => true),
    })

    const installResult = service
      .installResource('tool:yosys', undefined, progress)
      .catch((error: unknown) => error)
    await vi.waitFor(() => expect(cancellation).toBeDefined())

    await expect(cancellation).resolves.toEqual({
      status: 'cancelled',
      resource_id: 'tool:yosys',
    })
    await expect(installResult).resolves.toMatchObject({
      message: 'Cancelled download for tool:yosys',
    })
    expect(extract).not.toHaveBeenCalled()
  })

  it('passes cancellation to checksum verification and waits for it to stop', async () => {
    const root = await createTempDir('ecos-resources-')
    const registryPath = join(root, 'registry.json')
    const archive = await createFixtureArchive(root)
    await writeYosysRegistry(registryPath, {
      url: `file://${archive.path}`,
      sha256: archive.sha256,
      size: archive.size,
    })
    const verifierStarted = deferred()
    const verifierStopped = deferred()
    const verifySha256 = vi.fn(
      async (_filePath: string, _expected: string, signal?: AbortSignal) => {
        verifierStarted.resolve()
        await new Promise<void>((_resolve, reject) => {
          const abort = (): void => {
            verifierStopped.resolve()
            reject(new DOMException('The operation was aborted.', 'AbortError'))
          }
          if (signal?.aborted) {
            abort()
            return
          }
          signal?.addEventListener('abort', abort, { once: true })
        })
        return true
      },
    )
    const service = new ResourceManagerService({
      registryUrl: `file://${registryPath}`,
      ...testResourceDirs(root),
      sha256Verifier: verifySha256,
    })

    const installResult = service
      .installResource('tool:yosys')
      .catch((error: unknown) => error)
    await withTimeout(verifierStarted.promise, 2000)
    const cancellation = service.cancelResource('tool:yosys')

    await withTimeout(verifierStopped.promise, 2000)
    await expect(cancellation).resolves.toEqual({
      status: 'cancelled',
      resource_id: 'tool:yosys',
    })
    await expect(installResult).resolves.toMatchObject({
      message: 'Cancelled download for tool:yosys',
    })
    expect(verifySha256).toHaveBeenCalledWith(
      expect.any(String),
      archive.sha256,
      expect.any(AbortSignal),
    )
  })

  it('rolls back a tool install cancelled during its manifest commit', async () => {
    const root = await createTempDir('ecos-resources-')
    const registryPath = join(root, 'registry.json')
    const archive = await createFixtureArchive(root)
    await writeYosysRegistry(registryPath, {
      url: `file://${archive.path}`,
      sha256: archive.sha256,
      size: archive.size,
    })
    const commitStarted = deferred()
    const allowCommit = deferred()
    let operationSignal: AbortSignal | undefined
    const progress = vi.fn()
    const service = new ResourceManagerService({
      registryUrl: `file://${registryPath}`,
      ...testResourceDirs(root),
      archiveExtractor: async (_archivePath, destination, _stripPrefix, signal) => {
        operationSignal = signal
        await mkdir(join(destination, 'bin'), { recursive: true })
        await writeFile(join(destination, 'bin', 'yosys'), '#!/bin/sh\n', 'utf8')
        await chmod(join(destination, 'bin', 'yosys'), 0o755)
      },
      manifestWriter: async (path, content) => {
        commitStarted.resolve()
        await allowCommit.promise
        await writeFile(path, content, 'utf8')
      },
      sha256Verifier: vi.fn(async () => true),
    })
    const installResult = service
      .installResource('tool:yosys', undefined, progress)
      .catch((error: unknown) => error)
    await withTimeout(commitStarted.promise, 2000)

    let cancellationCompleted = false
    const cancellation = service.cancelResource('tool:yosys').then((result) => {
      cancellationCompleted = true
      return result
    })
    try {
      await vi.waitFor(() => expect(operationSignal?.aborted).toBe(true))
      expect(cancellationCompleted).toBe(false)
      allowCommit.resolve()

      await expect(withTimeout(cancellation, 2000)).resolves.toEqual({
        status: 'cancelled',
        resource_id: 'tool:yosys',
      })
      await expect(withTimeout(installResult, 2000)).resolves.toMatchObject({
        message: 'Cancelled download for tool:yosys',
      })
      await expect(
        stat(join(root, 'data', 'tools', 'yosys', '2026-05-13')),
      ).rejects.toMatchObject({ code: 'ENOENT' })
      await expect(service.getResource('tool:yosys')).resolves.toMatchObject({
        status: 'available',
      })
      expect(progress).not.toHaveBeenCalledWith(
        expect.objectContaining({ phase: 'done' }),
      )
      expect(progress).toHaveBeenLastCalledWith(
        expect.objectContaining({ phase: 'cancelled' }),
      )
    } finally {
      allowCommit.resolve()
      await Promise.allSettled([
        withTimeout(cancellation, 2000),
        withTimeout(installResult, 2000),
      ])
    }
  })

  it('preserves tool files when a cancelled manifest cannot be restored', async () => {
    const root = await createTempDir('ecos-resources-')
    const registryPath = join(root, 'registry.json')
    const archive = await createFixtureArchive(root)
    await writeYosysRegistry(registryPath, {
      url: `file://${archive.path}`,
      sha256: archive.sha256,
      size: archive.size,
    })
    const commitStarted = deferred()
    const allowCommit = deferred()
    let operationSignal: AbortSignal | undefined
    let manifestWriteCount = 0
    const service = new ResourceManagerService({
      registryUrl: `file://${registryPath}`,
      ...testResourceDirs(root),
      archiveExtractor: async (_archivePath, destination, _stripPrefix, signal) => {
        operationSignal = signal
        await mkdir(join(destination, 'bin'), { recursive: true })
        await writeFile(join(destination, 'bin', 'yosys'), '#!/bin/sh\n', 'utf8')
        await chmod(join(destination, 'bin', 'yosys'), 0o755)
      },
      manifestWriter: async (path, content) => {
        manifestWriteCount += 1
        if (manifestWriteCount === 1) {
          commitStarted.resolve()
          await allowCommit.promise
          await writeFile(path, content, 'utf8')
          return
        }
        throw new Error('manifest restore failed')
      },
      sha256Verifier: vi.fn(async () => true),
    })
    const installResult = service
      .installResource('tool:yosys')
      .catch((error: unknown) => error)
    await withTimeout(commitStarted.promise, 2000)
    const cancellation = service.cancelResource('tool:yosys')

    try {
      await vi.waitFor(() => expect(operationSignal?.aborted).toBe(true))
      allowCommit.resolve()

      await expect(withTimeout(cancellation, 2000)).rejects.toThrow(
        'Resource installation was cancelled but its manifest could not be restored',
      )
      await expect(withTimeout(installResult, 2000)).resolves.toMatchObject({
        message:
          'Resource installation was cancelled but its manifest could not be restored',
      })
      await expect(
        stat(join(root, 'data', 'tools', 'yosys', '2026-05-13')),
      ).resolves.toMatchObject({})
      await expect(service.getResource('tool:yosys')).resolves.toMatchObject({
        status: 'installed',
        installed_version: '2026-05-13',
      })
      expect(manifestWriteCount).toBe(2)
    } finally {
      allowCommit.resolve()
      await Promise.allSettled([
        withTimeout(cancellation, 2000),
        withTimeout(installResult, 2000),
      ])
    }
  })

  it('rolls back an MPC install cancelled during its manifest commit', async () => {
    const root = await createTempDir('ecos-resources-')
    const registryPath = join(root, 'registry.json')
    const archive = await createFixtureArchive(root)
    await writeMpcRegistry(registryPath, archive)
    const commitStarted = deferred()
    const allowCommit = deferred()
    let operationSignal: AbortSignal | undefined
    const progress = vi.fn()
    const service = new ResourceManagerService({
      registryUrl: `file://${registryPath}`,
      ...testResourceDirs(root),
      mpcsDir: join(root, 'data', 'mpcs'),
      archiveExtractor: async (_archivePath, destination, _stripPrefix, signal) => {
        operationSignal = signal
        await mkdir(join(destination, 'spec'), { recursive: true })
        await writeFile(join(destination, 'FrameTop.sv'), 'module FrameTop; endmodule\n')
        await writeFile(
          join(destination, 'spec', 'spec.json.in'),
          JSON.stringify({ designs: [{ core_template: { name: 'frame' } }] }),
        )
      },
      manifestWriter: async (path, content) => {
        commitStarted.resolve()
        await allowCommit.promise
        await writeFile(path, content, 'utf8')
      },
      sha256Verifier: vi.fn(async () => true),
    })
    const installResult = service
      .installResource('mpc:mpc-frame', undefined, progress)
      .catch((error: unknown) => error)
    await withTimeout(commitStarted.promise, 2000)

    let cancellationCompleted = false
    const cancellation = service.cancelResource('mpc:mpc-frame').then((result) => {
      cancellationCompleted = true
      return result
    })
    try {
      await vi.waitFor(() => expect(operationSignal?.aborted).toBe(true))
      expect(cancellationCompleted).toBe(false)
      allowCommit.resolve()

      await expect(withTimeout(cancellation, 2000)).resolves.toEqual({
        status: 'cancelled',
        resource_id: 'mpc:mpc-frame',
      })
      await expect(withTimeout(installResult, 2000)).resolves.toMatchObject({
        message: 'Cancelled download for mpc:mpc-frame',
      })
      await expect(
        stat(join(root, 'data', 'mpcs', 'mpc-frame', '0.1.0')),
      ).rejects.toMatchObject({ code: 'ENOENT' })
      await expect(service.getResource('mpc:mpc-frame')).resolves.toMatchObject({
        status: 'available',
      })
      expect(progress).not.toHaveBeenCalledWith(
        expect.objectContaining({ phase: 'done' }),
      )
      expect(progress).toHaveBeenLastCalledWith(
        expect.objectContaining({ phase: 'cancelled' }),
      )
    } finally {
      allowCommit.resolve()
      await Promise.allSettled([
        withTimeout(cancellation, 2000),
        withTimeout(installResult, 2000),
      ])
    }
  })

  it('rolls back a PDK install cancelled during its inventory commit', async () => {
    const root = await createTempDir('ecos-resources-')
    const registryPath = join(root, 'registry.json')
    const archive = await createPdkArchive(root)
    await writeIcs55Registry(registryPath, {
      url: `file://${archive.path}`,
      sha256: archive.sha256,
      size: archive.size,
    })
    const commitStarted = deferred()
    const allowCommit = deferred()
    let operationSignal: AbortSignal | undefined
    const progress = vi.fn()
    const service = new ResourceManagerService({
      registryUrl: `file://${registryPath}`,
      ...testResourceDirs(root),
      archiveExtractor: async (_archivePath, destination, _stripPrefix, signal) => {
        operationSignal = signal
        await cp(join(root, 'pdk-source', pdkArchivePrefix), destination, {
          recursive: true,
        })
      },
      pdkInventoryWriter: async (path, value) => {
        commitStarted.resolve()
        await allowCommit.promise
        await writeJsonAtomic(path, value)
      },
      sha256Verifier: vi.fn(async () => true),
    })
    const installResult = service
      .installResource('pdk:ics55', '2.0.0', progress)
      .catch((error: unknown) => error)
    await withTimeout(commitStarted.promise, 2000)

    let cancellationCompleted = false
    const cancellation = service.cancelResource('pdk:ics55').then((result) => {
      cancellationCompleted = true
      return result
    })
    try {
      await vi.waitFor(() => expect(operationSignal?.aborted).toBe(true))
      expect(cancellationCompleted).toBe(false)
      allowCommit.resolve()

      await expect(withTimeout(cancellation, 2000)).resolves.toEqual({
        status: 'cancelled',
        resource_id: 'pdk:ics55',
      })
      await expect(withTimeout(installResult, 2000)).resolves.toMatchObject({
        message: 'Cancelled download for pdk:ics55',
      })
      await expect(
        stat(join(root, 'data', 'pdks', 'ics55', '2.0.0')),
      ).rejects.toMatchObject({ code: 'ENOENT' })
      await expect(service.getPdkInventoryService().listInstallations()).resolves.toEqual(
        [],
      )
      expect(progress).not.toHaveBeenCalledWith(
        expect.objectContaining({ phase: 'done' }),
      )
      expect(progress).toHaveBeenLastCalledWith(
        expect.objectContaining({ phase: 'cancelled' }),
      )
    } finally {
      allowCommit.resolve()
      await Promise.allSettled([
        withTimeout(cancellation, 2000),
        withTimeout(installResult, 2000),
      ])
    }
  })

  it('does not cancel a tool install after its manifest commit', async () => {
    const root = await createTempDir('ecos-resources-')
    const registryPath = join(root, 'registry.json')
    const archive = await createFixtureArchive(root)
    await writeYosysRegistry(registryPath, {
      url: `file://${archive.path}`,
      sha256: archive.sha256,
      size: archive.size,
    })
    let cancellation: Promise<unknown> | undefined
    let service!: ResourceManagerService
    const progress = vi.fn((event: { phase: string }) => {
      if (event.phase === 'done' && !cancellation) {
        cancellation = service
          .cancelResource('tool:yosys')
          .catch((error: unknown) => error)
      }
    })
    service = new ResourceManagerService({
      registryUrl: `file://${registryPath}`,
      ...testResourceDirs(root),
      archiveExtractor: async (_archivePath, destination) => {
        await mkdir(join(destination, 'bin'), { recursive: true })
        await writeFile(join(destination, 'bin', 'yosys'), '#!/bin/sh\n', 'utf8')
        await chmod(join(destination, 'bin', 'yosys'), 0o755)
      },
      sha256Verifier: vi.fn(async () => true),
    })

    await expect(
      service.installResource('tool:yosys', undefined, progress),
    ).resolves.toEqual({
      status: 'started',
      resource_id: 'tool:yosys',
      version: '2026-05-13',
    })
    expect(cancellation).toBeDefined()
    await expect(cancellation).resolves.toMatchObject({
      message: 'Resource installation has already committed for tool:yosys',
    })
    await expect(
      stat(join(root, 'data', 'tools', 'yosys', '2026-05-13')),
    ).resolves.toMatchObject({})
    await expect(service.getResource('tool:yosys')).resolves.toMatchObject({
      status: 'installed',
      installed_version: '2026-05-13',
    })
    expect(progress).toHaveBeenLastCalledWith(expect.objectContaining({ phase: 'done' }))
    expect(progress).not.toHaveBeenCalledWith(
      expect.objectContaining({ phase: 'cancelled' }),
    )
  })

  it('does not cancel an MPC install after its manifest commit', async () => {
    const root = await createTempDir('ecos-resources-')
    const registryPath = join(root, 'registry.json')
    const archive = await createFixtureArchive(root)
    await writeMpcRegistry(registryPath, archive)
    let cancellation: Promise<unknown> | undefined
    let service!: ResourceManagerService
    const progress = vi.fn((event: { phase: string }) => {
      if (event.phase === 'done' && !cancellation) {
        cancellation = service
          .cancelResource('mpc:mpc-frame')
          .catch((error: unknown) => error)
      }
    })
    service = new ResourceManagerService({
      registryUrl: `file://${registryPath}`,
      ...testResourceDirs(root),
      mpcsDir: join(root, 'data', 'mpcs'),
      archiveExtractor: async (_archivePath, destination) => {
        await mkdir(join(destination, 'spec'), { recursive: true })
        await writeFile(join(destination, 'FrameTop.sv'), 'module FrameTop; endmodule\n')
        await writeFile(
          join(destination, 'spec', 'spec.json.in'),
          JSON.stringify({ designs: [{ core_template: { name: 'frame' } }] }),
        )
      },
      sha256Verifier: vi.fn(async () => true),
    })

    await expect(
      service.installResource('mpc:mpc-frame', undefined, progress),
    ).resolves.toEqual({
      status: 'started',
      resource_id: 'mpc:mpc-frame',
      version: '0.1.0',
    })
    expect(cancellation).toBeDefined()
    await expect(cancellation).resolves.toMatchObject({
      message: 'Resource installation has already committed for mpc:mpc-frame',
    })
    await expect(
      stat(join(root, 'data', 'mpcs', 'mpc-frame', '0.1.0')),
    ).resolves.toMatchObject({})
    await expect(service.getResource('mpc:mpc-frame')).resolves.toMatchObject({
      status: 'installed',
      installed_version: '0.1.0',
    })
    expect(progress).toHaveBeenLastCalledWith(expect.objectContaining({ phase: 'done' }))
    expect(progress).not.toHaveBeenCalledWith(
      expect.objectContaining({ phase: 'cancelled' }),
    )
  })

  it('does not cancel a PDK install after its inventory commit', async () => {
    const root = await createTempDir('ecos-resources-')
    const registryPath = join(root, 'registry.json')
    const archive = await createPdkArchive(root)
    await writeIcs55Registry(registryPath, {
      url: `file://${archive.path}`,
      sha256: archive.sha256,
      size: archive.size,
    })
    let cancellation: Promise<unknown> | undefined
    let service!: ResourceManagerService
    const progress = vi.fn((event: { phase: string }) => {
      if (event.phase === 'done' && !cancellation) {
        cancellation = service
          .cancelResource('pdk:ics55')
          .catch((error: unknown) => error)
      }
    })
    service = new ResourceManagerService({
      registryUrl: `file://${registryPath}`,
      ...testResourceDirs(root),
      archiveExtractor: async (_archivePath, destination) => {
        await cp(join(root, 'pdk-source', pdkArchivePrefix), destination, {
          recursive: true,
        })
      },
      sha256Verifier: vi.fn(async () => true),
    })

    await expect(
      service.installResource('pdk:ics55', '2.0.0', progress),
    ).resolves.toEqual({
      status: 'started',
      resource_id: 'pdk:ics55',
      version: '2.0.0',
    })
    expect(cancellation).toBeDefined()
    await expect(cancellation).resolves.toMatchObject({
      message: 'Resource installation has already committed for pdk:ics55',
    })
    await expect(
      stat(join(root, 'data', 'pdks', 'ics55', '2.0.0')),
    ).resolves.toMatchObject({})
    await expect(service.getPdkInventoryService().listInstallations()).resolves.toEqual([
      expect.objectContaining({
        familyId: 'ics55',
        readiness: 'ready',
        version: '2.0.0',
      }),
    ])

    let repeatCancellation: Promise<unknown> | undefined
    const repeatProgress = vi.fn((event: { phase: string }) => {
      if (event.phase === 'done' && !repeatCancellation) {
        repeatCancellation = service
          .cancelResource('pdk:ics55')
          .catch((error: unknown) => error)
      }
    })
    await expect(service.updateResource('pdk:ics55', repeatProgress)).resolves.toEqual({
      status: 'started',
      resource_id: 'pdk:ics55',
      version: '2.0.0',
    })
    await expect(repeatCancellation).resolves.toMatchObject({
      message: 'Resource installation has already committed for pdk:ics55',
    })
    expect(repeatProgress).toHaveBeenLastCalledWith(
      expect.objectContaining({
        message: 'ics55 v2.0.0 is already installed',
        phase: 'done',
      }),
    )
    expect(progress).toHaveBeenLastCalledWith(expect.objectContaining({ phase: 'done' }))
    expect(progress).not.toHaveBeenCalledWith(
      expect.objectContaining({ phase: 'cancelled' }),
    )
  })

  it('preserves PDK files when a cancelled inventory cannot be restored', async () => {
    const root = await createTempDir('ecos-resources-')
    const registryPath = join(root, 'registry.json')
    const archive = await createPdkArchive(root)
    await writeIcs55Registry(registryPath, {
      url: `file://${archive.path}`,
      sha256: archive.sha256,
      size: archive.size,
    })
    const commitStarted = deferred()
    const allowCommit = deferred()
    let operationSignal: AbortSignal | undefined
    let inventoryWriteCount = 0
    const service = new ResourceManagerService({
      registryUrl: `file://${registryPath}`,
      ...testResourceDirs(root),
      archiveExtractor: async (_archivePath, destination, _stripPrefix, signal) => {
        operationSignal = signal
        await cp(join(root, 'pdk-source', pdkArchivePrefix), destination, {
          recursive: true,
        })
      },
      pdkInventoryWriter: async (path, value) => {
        inventoryWriteCount += 1
        if (inventoryWriteCount === 1) {
          commitStarted.resolve()
          await allowCommit.promise
          await writeJsonAtomic(path, value)
          return
        }
        throw new Error('inventory restore failed')
      },
      sha256Verifier: vi.fn(async () => true),
    })
    const installResult = service
      .installResource('pdk:ics55', '2.0.0')
      .catch((error: unknown) => error)
    await withTimeout(commitStarted.promise, 2000)
    const cancellation = service.cancelResource('pdk:ics55')

    try {
      await vi.waitFor(() => expect(operationSignal?.aborted).toBe(true))
      allowCommit.resolve()

      await expect(withTimeout(cancellation, 2000)).rejects.toThrow(
        'PDK installation was cancelled but its inventory could not be restored',
      )
      await expect(withTimeout(installResult, 2000)).resolves.toMatchObject({
        message: 'PDK installation was cancelled but its inventory could not be restored',
      })
      await expect(
        stat(join(root, 'data', 'pdks', 'ics55', '2.0.0')),
      ).resolves.toMatchObject({})
      await expect(service.getPdkInventoryService().listInstallations()).resolves.toEqual(
        [
          expect.objectContaining({
            familyId: 'ics55',
            version: '2.0.0',
            readiness: 'ready',
          }),
        ],
      )
      expect(inventoryWriteCount).toBe(2)
    } finally {
      allowCommit.resolve()
      await Promise.allSettled([
        withTimeout(cancellation, 2000),
        withTimeout(installResult, 2000),
      ])
    }
  })

  it('feeds a recovered archive into download resumption', async () => {
    const root = await createTempDir('ecos-resources-')
    const registryPath = join(root, 'registry.json')
    const sourceUrl = 'https://example.com/yosys.tar'
    const payload = Buffer.from('completed archive payload')
    const sha256 = createHash('sha256').update(payload).digest('hex')
    await writeYosysRegistry(registryPath, { url: sourceUrl, sha256, size: null })
    const downloadsDir = join(root, 'state', 'resources', 'downloads')
    const sourceHash = createHash('sha256').update(sourceUrl).digest('hex').slice(0, 12)
    const checksumHash = createHash('sha256').update(sha256).digest('hex').slice(0, 16)
    const interruptedArchive = join(
      downloadsDir,
      `tool-yosys-2026-05-13-${sourceHash}-${checksumHash}-11111111-1111-4111-8111-111111111111.tar`,
    )
    await mkdir(downloadsDir, { recursive: true })
    await writeFile(interruptedArchive, payload)
    const fetchImpl = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      expect(new Headers(init?.headers).get('range')).toBe(`bytes=${payload.byteLength}-`)
      return new Response(null, {
        status: 416,
        headers: { 'content-range': `bytes */${payload.byteLength}` },
      })
    }) as typeof fetch
    const service = new ResourceManagerService({
      registryUrl: `file://${registryPath}`,
      ...testResourceDirs(root),
      archiveExtractor: async (archivePath, destination) => {
        expect(archivePath).not.toBe(interruptedArchive)
        await expect(readFile(archivePath)).resolves.toEqual(payload)
        await mkdir(join(destination, 'bin'), { recursive: true })
        await writeFile(join(destination, 'bin', 'yosys'), '#!/bin/sh\n', 'utf8')
        await chmod(join(destination, 'bin', 'yosys'), 0o755)
      },
      fetchImpl,
    })

    await expect(service.installResource('tool:yosys')).resolves.toMatchObject({
      status: 'started',
      resource_id: 'tool:yosys',
    })
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    await expect(stat(interruptedArchive)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('aborts extraction and waits for extractor cleanup before reporting cancellation', async () => {
    const root = await createTempDir('ecos-resources-')
    const registryPath = join(root, 'registry.json')
    const archive = await createFixtureArchive(root)
    await writeMpcRegistry(registryPath, archive)
    const extractStarted = deferred()
    const allowExtractorCleanup = deferred()
    const extractorStopped = deferred()
    const extract = vi.fn(
      async (
        _archivePath: string,
        _destination: string,
        _stripPrefix?: string | null,
        signal?: AbortSignal,
      ) => {
        extractStarted.resolve()
        await new Promise<void>((_resolve, reject) => {
          signal?.addEventListener(
            'abort',
            async () => {
              await allowExtractorCleanup.promise
              extractorStopped.resolve()
              reject(new DOMException('The operation was aborted.', 'AbortError'))
            },
            { once: true },
          )
        })
      },
    )
    const progress = vi.fn()
    const service = new ResourceManagerService({
      archiveExtractor: extract,
      mpcsDir: join(root, 'data', 'mpcs'),
      pdksDir: join(root, 'data', 'pdks'),
      registryUrl: `file://${registryPath}`,
      resourcesDir: join(root, 'state', 'resources'),
      sha256Verifier: vi.fn(async () => true),
      toolsDir: join(root, 'data', 'tools'),
    })

    const install = service.installResource('mpc:mpc-frame', undefined, progress)
    const installResult = install.catch((error: unknown) => error)
    await withTimeout(extractStarted.promise, 2000)

    let cancellationCompleted = false
    const cancellation = service.cancelResource('mpc:mpc-frame').then((result) => {
      cancellationCompleted = true
      return result
    })
    await Promise.resolve()
    expect(cancellationCompleted).toBe(false)

    allowExtractorCleanup.resolve()
    await withTimeout(extractorStopped.promise, 2000)
    await expect(cancellation).resolves.toEqual({
      status: 'cancelled',
      resource_id: 'mpc:mpc-frame',
    })
    await expect(installResult).resolves.toMatchObject({
      message: 'Cancelled download for mpc:mpc-frame',
    })
    const eventCountAfterCancellation = progress.mock.calls.length
    await new Promise((resolve) => setTimeout(resolve, 550))
    expect(progress).toHaveBeenCalledTimes(eventCountAfterCancellation)
    expect(extract).toHaveBeenCalledWith(
      expect.any(String),
      expect.any(String),
      expect.anything(),
      expect.any(AbortSignal),
    )
  })

  it('returns cached registry data immediately and refreshes the registry in the background', async () => {
    const root = await createTempDir('ecos-resources-')
    const cacheDir = join(root, 'cache')
    const registryUrl = 'https://example.com/registry.json'
    await mkdir(cacheDir, { recursive: true })
    await writeFile(
      testRegistryCachePath(cacheDir, registryUrl),
      JSON.stringify({
        schema_version: 2,
        tools: [
          {
            name: 'cached-yosys',
            display_name: 'Cached Yosys',
            description: 'Cached synthesis tool',
            category: 'synthesis',
            homepage: '',
            versions: [
              {
                version: '0.61',
                platforms: {
                  'all-platform': {
                    url: 'file:///tmp/cached-yosys.tar',
                    sha256: 'fixture-sha',
                    size: 9,
                  },
                },
              },
            ],
          },
        ],
        pdks: [],
      }),
      'utf8',
    )
    const fetchImpl = vi.fn(() => new Promise<Response>(() => {}))
    const service = new ResourceManagerService({
      registryUrl,
      resourcesDir: join(root, 'state', 'resources'),
      toolsDir: join(root, 'data', 'tools'),
      pdksDir: join(root, 'data', 'pdks'),
      cacheDir,
      fetchImpl: fetchImpl as typeof fetch,
    })

    const result = await withTimeout(service.listResources(), 100)

    expect(fetchImpl).toHaveBeenCalledTimes(1)
    expect(result.diagnostics).toContain(
      'Using cached registry data while refreshing in background',
    )
    expect(result.resources).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: 'tool:cached-yosys',
          display_name: 'Cached Yosys',
        }),
      ]),
    )
  })

  it('notifies registry change listeners when the background refresh applies new data', async () => {
    const root = await createTempDir('ecos-resources-')
    const cacheDir = join(root, 'cache')
    const registryUrl = 'https://example.com/registry.json'
    const registryV1 = {
      schema_version: 2,
      tools: [
        {
          name: 'cached-yosys',
          display_name: 'Cached Yosys',
          description: 'Cached synthesis tool',
          category: 'synthesis',
          homepage: '',
          versions: [
            {
              version: '0.61',
              platforms: {
                'all-platform': {
                  url: 'file:///tmp/cached-yosys.tar',
                  sha256: 'fixture-sha',
                  size: 9,
                },
              },
            },
          ],
        },
      ],
      pdks: [],
    }
    const registryV2 = {
      ...registryV1,
      tools: [
        {
          ...registryV1.tools[0],
          versions: [
            {
              version: '0.62',
              platforms: registryV1.tools[0].versions[0].platforms,
            },
          ],
        },
      ],
    }
    await mkdir(cacheDir, { recursive: true })
    await writeFile(
      testRegistryCachePath(cacheDir, registryUrl),
      JSON.stringify(registryV1),
      'utf8',
    )
    const refresh = deferred<Response>()
    const fetchImpl = vi.fn(() => refresh.promise)
    const service = new ResourceManagerService({
      registryUrl,
      ...testResourceDirs(root),
      cacheDir,
      fetchImpl: fetchImpl as typeof fetch,
    })
    const onRegistryChanged = vi.fn()
    service.onRegistryChanged(onRegistryChanged)

    const cached = await service.listResources()
    expect(cached.diagnostics).toContain(
      'Using cached registry data while refreshing in background',
    )
    expect(
      cached.resources.find((resource) => resource.id === 'tool:cached-yosys')
        ?.available_versions,
    ).toEqual(['0.61'])
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    expect(onRegistryChanged).not.toHaveBeenCalled()

    refresh.resolve(new Response(JSON.stringify(registryV2)))
    await vi.waitFor(() => {
      expect(onRegistryChanged).toHaveBeenCalledTimes(1)
    })

    const refreshed = await service.listResources()
    expect(
      refreshed.resources.find((resource) => resource.id === 'tool:cached-yosys')
        ?.available_versions,
    ).toEqual(['0.62'])
  })

  it('stays silent when the background registry refresh changes nothing', async () => {
    const root = await createTempDir('ecos-resources-')
    const cacheDir = join(root, 'cache')
    const registryUrl = 'https://example.com/registry.json'
    const registry = {
      schema_version: 2,
      tools: [
        {
          name: 'cached-yosys',
          display_name: 'Cached Yosys',
          description: 'Cached synthesis tool',
          category: 'synthesis',
          homepage: '',
          versions: [
            {
              version: '0.61',
              platforms: {
                'all-platform': {
                  url: 'file:///tmp/cached-yosys.tar',
                  sha256: 'fixture-sha',
                  size: 9,
                },
              },
            },
          ],
        },
      ],
      pdks: [],
    }
    await mkdir(cacheDir, { recursive: true })
    const cacheFile = testRegistryCachePath(cacheDir, registryUrl)
    await writeFile(cacheFile, JSON.stringify(registry), 'utf8')
    const refresh = deferred<Response>()
    const fetchImpl = vi.fn(() => refresh.promise)
    const service = new ResourceManagerService({
      registryUrl,
      ...testResourceDirs(root),
      cacheDir,
      fetchImpl: fetchImpl as typeof fetch,
    })
    const onRegistryChanged = vi.fn()
    service.onRegistryChanged(onRegistryChanged)

    await service.listResources()
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    const cacheMtimeBefore = (await stat(cacheFile)).mtimeMs
    // Keep the refresh write strictly after the recorded mtime.
    await new Promise((resolve) => setTimeout(resolve, 10))
    refresh.resolve(new Response(JSON.stringify(registry)))
    await vi.waitFor(async () => {
      expect((await stat(cacheFile)).mtimeMs).toBeGreaterThan(cacheMtimeBefore)
    })

    expect(onRegistryChanged).not.toHaveBeenCalled()
  })

  it('retries the background registry refresh on the next listing after a failure', async () => {
    const root = await createTempDir('ecos-resources-')
    const cacheDir = join(root, 'cache')
    const registryUrl = 'https://example.com/registry.json'
    const registryV1 = {
      schema_version: 2,
      tools: [
        {
          name: 'cached-yosys',
          display_name: 'Cached Yosys',
          description: 'Cached synthesis tool',
          category: 'synthesis',
          homepage: '',
          versions: [
            {
              version: '0.61',
              platforms: {
                'all-platform': {
                  url: 'file:///tmp/cached-yosys.tar',
                  sha256: 'fixture-sha',
                  size: 9,
                },
              },
            },
          ],
        },
      ],
      pdks: [],
    }
    const registryV2 = {
      ...registryV1,
      tools: [
        {
          ...registryV1.tools[0],
          versions: [
            {
              version: '0.62',
              platforms: registryV1.tools[0].versions[0].platforms,
            },
          ],
        },
      ],
    }
    await mkdir(cacheDir, { recursive: true })
    await writeFile(
      testRegistryCachePath(cacheDir, registryUrl),
      JSON.stringify(registryV1),
      'utf8',
    )
    const first = deferred<Response>()
    const second = deferred<Response>()
    const fetchImpl = vi
      .fn()
      .mockImplementationOnce(() => first.promise)
      .mockImplementationOnce(() => second.promise)
    const service = new ResourceManagerService({
      registryUrl,
      ...testResourceDirs(root),
      cacheDir,
      fetchImpl: fetchImpl as typeof fetch,
    })
    const onRegistryChanged = vi.fn()
    service.onRegistryChanged(onRegistryChanged)

    const cached = await service.listResources()
    expect(
      cached.resources.find((resource) => resource.id === 'tool:cached-yosys')
        ?.available_versions,
    ).toEqual(['0.61'])
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    expect(fetchImpl.mock.calls[0]?.[1]?.signal).toBeInstanceOf(AbortSignal)

    first.reject(new Error('network down'))
    // Let the failed background refresh settle and release the in-flight guard.
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(onRegistryChanged).not.toHaveBeenCalled()

    await service.listResources()
    expect(fetchImpl).toHaveBeenCalledTimes(2)

    second.resolve(new Response(JSON.stringify(registryV2)))
    await vi.waitFor(() => {
      expect(onRegistryChanged).toHaveBeenCalledTimes(1)
    })

    const refreshed = await service.listResources()
    expect(
      refreshed.resources.find((resource) => resource.id === 'tool:cached-yosys')
        ?.available_versions,
    ).toEqual(['0.62'])
    expect(fetchImpl).toHaveBeenCalledTimes(2)
  })

  it('installs a managed registry PDK with strip prefix and post-install steps', async () => {
    const root = await createTempDir('ecos-resources-')
    const archive = await createPdkArchive(root)
    const registryPath = join(root, 'registry.json')
    const postInstallRunner = vi.fn(
      async (command: string, args: string[], options?: { cwd?: string }) => {
        expect(command).toBe('make')
        expect(args).toEqual(['unzip'])
        expect(options?.cwd).toContain(`${join('data', 'pdks', 'ics55')}`)
        await writeFile(
          join(options?.cwd ?? root, 'post-install-ran.txt'),
          'ok\n',
          'utf8',
        )
      },
    )
    await writeFile(
      registryPath,
      JSON.stringify({
        schema_version: 2,
        tools: [],
        pdks: [
          {
            id: 'ics55',
            display_name: 'ICsprout 55nm PDK',
            description: 'ICsprout 55nm open-source process design kit.',
            category: 'pdk',
            homepage: 'https://example.com/ics55',
            versions: [
              {
                version: '2.0.0',
                platforms: {
                  'all-platform': {
                    url: `file://${archive.path}`,
                    sha256: archive.sha256,
                    size: archive.size,
                    strip_prefix: pdkArchivePrefix,
                    post_install: [
                      {
                        command: ['make', 'unzip'],
                        cwd: '.',
                      },
                    ],
                  },
                },
              },
            ],
          },
        ],
      }),
      'utf8',
    )
    const verifySha256 = vi.fn(async () => true)
    const service = new ResourceManagerService({
      registryUrl: `file://${registryPath}`,
      ...testResourceDirs(root),
      commandRunner: postInstallRunner,
      sha256Verifier: verifySha256,
    })
    const progress = vi.fn()

    await expect(
      service.installResource('pdk:ics55', '2.0.0', progress),
    ).resolves.toEqual({
      status: 'started',
      resource_id: 'pdk:ics55',
      version: '2.0.0',
    })

    const destination = join(root, 'data', 'pdks', 'ics55', '2.0.0')
    const installed = await service.getResource('pdk:ics55')
    expect(installed).toMatchObject({
      id: 'pdk:ics55:managed:2.0.0',
      type: 'pdk',
      status: 'installed',
      installed_version: '2.0.0',
      active: false,
      active_version: null,
      path: destination,
      managed_root: destination,
      size: null,
      source: 'registry',
      actions: ['validate', 'uninstall'],
      health: expect.objectContaining({
        managed: true,
        status: 'ok',
      }),
    })
    await expect(
      readFile(join(destination, 'post-install-ran.txt'), 'utf8'),
    ).resolves.toBe('ok\n')
    expect(postInstallRunner).toHaveBeenCalledWith(
      'make',
      ['unzip'],
      expect.objectContaining({
        cwd: expect.stringContaining(`${join('data', 'pdks', 'ics55')}`),
      }),
    )
    expect(verifySha256).toHaveBeenCalledTimes(1)
    expect(progress).toHaveBeenCalledWith(
      expect.objectContaining({
        resource_id: 'pdk:ics55',
        phase: 'post_install',
      }),
    )
    expect(progress).toHaveBeenLastCalledWith(
      expect.objectContaining({
        resource_id: 'pdk:ics55',
        phase: 'done',
        progress: 1,
      }),
    )

    const inventory = JSON.parse(
      await readFile(join(root, 'state', 'resources', 'pdk-inventory.json'), 'utf8'),
    ) as { installations: unknown[] }
    expect(inventory.installations).toEqual([
      expect.objectContaining({
        id: 'pdk:ics55:managed:2.0.0',
        familyId: 'ics55',
        version: '2.0.0',
        root: destination,
        ownership: 'managed',
      }),
    ])
  })

  it('shares a PDK install across canonical, managed, and local IDs', async () => {
    const root = await createTempDir('ecos-resources-')
    const archive = await createPdkArchive(root)
    const registryPath = join(root, 'registry.json')
    await writeIcs55Registry(registryPath, {
      url: `file://${archive.path}`,
      sha256: archive.sha256,
      size: archive.size,
    })
    const extractStarted = deferred()
    const releaseExtract = deferred()
    const sourceDir = join(root, 'pdk-source', pdkArchivePrefix)
    const extract = vi.fn(async (_archivePath: string, destination: string) => {
      extractStarted.resolve()
      await releaseExtract.promise
      await cp(sourceDir, destination, { recursive: true })
    })
    const progress = vi.fn()
    const service = new ResourceManagerService({
      registryUrl: `file://${registryPath}`,
      ...testResourceDirs(root),
      archiveExtractor: extract,
      sha256Verifier: vi.fn(async () => true),
    })

    const canonicalInstall = service.installResource('pdk:ics55', '2.0.0')
    await withTimeout(extractStarted.promise, 2000)
    const instanceInstall = service.installResource(
      'pdk:ics55:managed:2.0.0',
      undefined,
      progress,
    )
    const localInstall = service.installResource(
      'pdk:ics55:local:fixture',
      undefined,
      progress,
    )

    await vi.waitFor(() => {
      expect(
        progress.mock.calls.filter(([event]) => event.phase === 'waiting_for_active_job'),
      ).toHaveLength(2)
    })
    releaseExtract.resolve()
    await expect(canonicalInstall).resolves.toMatchObject({
      status: 'started',
      version: '2.0.0',
    })
    await expect(instanceInstall).resolves.toMatchObject({
      status: 'started',
      version: '2.0.0',
    })
    await expect(localInstall).resolves.toMatchObject({
      status: 'started',
      version: '2.0.0',
    })
    expect(extract).toHaveBeenCalledTimes(1)
    expect(progress).toHaveBeenCalledWith(
      expect.objectContaining({ phase: 'waiting_for_active_job' }),
    )
  })

  it('shares a latest PDK update started from an older managed ID', async () => {
    const root = await createTempDir('ecos-resources-')
    const archive = await createPdkArchive(root)
    const registryPath = join(root, 'registry.json')
    const asset = {
      url: `file://${archive.path}`,
      sha256: archive.sha256,
      size: archive.size,
      strip_prefix: pdkArchivePrefix,
    }
    await writeFile(
      registryPath,
      JSON.stringify({
        schema_version: 2,
        tools: [],
        pdks: [
          {
            id: 'ics55',
            versions: [
              { version: '2.0.1', platforms: { 'all-platform': asset } },
              { version: '2.0.0', platforms: { 'all-platform': asset } },
            ],
          },
        ],
      }),
      'utf8',
    )
    const extractStarted = deferred()
    const releaseExtract = deferred()
    const sourceDir = join(root, 'pdk-source', pdkArchivePrefix)
    const extract = vi.fn(async (_archivePath: string, destination: string) => {
      extractStarted.resolve()
      await releaseExtract.promise
      await cp(sourceDir, destination, { recursive: true })
    })
    const progress = vi.fn()
    const service = new ResourceManagerService({
      registryUrl: `file://${registryPath}`,
      ...testResourceDirs(root),
      archiveExtractor: extract,
      sha256Verifier: vi.fn(async () => true),
    })

    const update = service.updateResource('pdk:ics55:managed:2.0.0')
    const updateResult = update.catch((error: unknown) => error)
    await withTimeout(extractStarted.promise, 2000)
    const canonicalInstall = service.installResource('pdk:ics55', undefined, progress)
    const canonicalResult = canonicalInstall.catch((error: unknown) => error)

    try {
      await vi.waitFor(() => {
        expect(progress).toHaveBeenCalledWith(
          expect.objectContaining({ phase: 'waiting_for_active_job' }),
        )
      })
      expect(extract).toHaveBeenCalledTimes(1)
    } finally {
      releaseExtract.resolve()
    }

    await expect(updateResult).resolves.toMatchObject({
      status: 'started',
      version: '2.0.1',
    })
    await expect(canonicalResult).resolves.toMatchObject({
      status: 'started',
      version: '2.0.1',
    })
    expect(extract).toHaveBeenCalledTimes(1)
  })

  it('aborts PDK post-install work before cancellation completes', async () => {
    const root = await createTempDir('ecos-resources-')
    const archive = await createPdkArchive(root)
    const registryPath = join(root, 'registry.json')
    await writeFile(
      registryPath,
      JSON.stringify({
        schema_version: 2,
        tools: [],
        pdks: [
          {
            id: 'ics55',
            display_name: 'ICsprout 55nm PDK',
            description: 'ICsprout 55nm open-source process design kit.',
            category: 'pdk',
            homepage: 'https://example.com/ics55',
            versions: [
              {
                version: '2.0.0',
                platforms: {
                  'all-platform': {
                    url: `file://${archive.path}`,
                    sha256: archive.sha256,
                    size: archive.size,
                    strip_prefix: pdkArchivePrefix,
                    post_install: [{ command: ['make', 'unzip'], cwd: '.' }],
                  },
                },
              },
            ],
          },
        ],
      }),
      'utf8',
    )
    const runnerStarted = deferred()
    const allowRunnerCleanup = deferred()
    const runnerStopped = deferred()
    const commandRunner = vi.fn(
      async (
        _command: string,
        _args: string[],
        options?: { cwd?: string; signal?: AbortSignal },
      ) => {
        runnerStarted.resolve()
        await new Promise<void>((_resolve, reject) => {
          options?.signal?.addEventListener(
            'abort',
            async () => {
              await allowRunnerCleanup.promise
              runnerStopped.resolve()
              reject(new DOMException('The operation was aborted.', 'AbortError'))
            },
            { once: true },
          )
        })
      },
    )
    const service = new ResourceManagerService({
      commandRunner,
      pdksDir: join(root, 'data', 'pdks'),
      registryUrl: `file://${registryPath}`,
      resourcesDir: join(root, 'state', 'resources'),
      sha256Verifier: vi.fn(async () => true),
      toolsDir: join(root, 'data', 'tools'),
    })

    const install = service.installResource('pdk:ics55', '2.0.0')
    const installResult = install.catch((error: unknown) => error)
    await withTimeout(runnerStarted.promise, 2000)

    let cancellationCompleted = false
    const cancellation = service.cancelResource('pdk:ics55').then((result) => {
      cancellationCompleted = true
      return result
    })
    await Promise.resolve()
    expect(cancellationCompleted).toBe(false)

    allowRunnerCleanup.resolve()
    await withTimeout(runnerStopped.promise, 2000)
    await expect(cancellation).resolves.toEqual({
      status: 'cancelled',
      resource_id: 'pdk:ics55',
    })
    await expect(installResult).resolves.toMatchObject({
      message: 'Cancelled download for pdk:ics55',
    })
    expect(commandRunner).toHaveBeenCalledWith(
      'make',
      ['unzip'],
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    )
  })

  it('waits for post-install descendants to be force-terminated', async () => {
    if (process.platform === 'win32') return

    const root = await createTempDir('ecos-resources-')
    const archivePath = join(root, 'fixture-pdk.tar')
    const descendantPidPath = join(root, 'descendant.pid')
    await writeFile(archivePath, 'fixture', 'utf8')
    const descendantScript = [
      "const fs = require('node:fs')",
      "process.on('SIGTERM', () => {})",
      `fs.writeFileSync(${JSON.stringify(descendantPidPath)}, String(process.pid))`,
      'setInterval(() => {}, 1000)',
    ].join(';')
    const parentScript = [
      "const { spawn } = require('node:child_process')",
      `spawn(process.execPath, ['-e', ${JSON.stringify(descendantScript)}], { stdio: 'ignore' })`,
      'setInterval(() => {}, 1000)',
    ].join(';')
    const registryPath = join(root, 'registry.json')
    await writeFile(
      registryPath,
      JSON.stringify({
        schema_version: 2,
        tools: [],
        pdks: [
          {
            id: 'fixture',
            display_name: 'Fixture PDK',
            versions: [
              {
                version: '1.0.0',
                platforms: {
                  'all-platform': {
                    url: `file://${archivePath}`,
                    sha256: 'fixture-sha',
                    size: 7,
                    post_install: [
                      { command: [process.execPath, '-e', parentScript], cwd: '.' },
                    ],
                  },
                },
              },
            ],
          },
        ],
      }),
      'utf8',
    )
    const service = new ResourceManagerService({
      registryUrl: `file://${registryPath}`,
      ...testResourceDirs(root),
      archiveExtractor: async (_archive, destination) => {
        await mkdir(destination, { recursive: true })
      },
      sha256Verifier: vi.fn(async () => true),
    })
    const install = service.installResource('pdk:fixture', '1.0.0')
    const installResult = install.catch((error: unknown) => error)
    let descendantPid = 0

    try {
      await vi.waitFor(async () => {
        descendantPid = Number(await readFile(descendantPidPath, 'utf8'))
        expect(descendantPid).toBeGreaterThan(0)
      })

      const cancelStartedAt = Date.now()
      await expect(service.cancelResource('pdk:fixture')).resolves.toEqual({
        status: 'cancelled',
        resource_id: 'pdk:fixture',
      })
      expect(Date.now() - cancelStartedAt).toBeGreaterThanOrEqual(800)
      await vi.waitFor(async () => {
        expect(await isProcessRunning(descendantPid)).toBe(false)
      })
      await expect(installResult).resolves.toMatchObject({
        message: 'Cancelled download for pdk:fixture',
      })
    } finally {
      await service.cancelResource('pdk:fixture').catch(() => undefined)
      if (descendantPid && (await isProcessRunning(descendantPid))) {
        process.kill(descendantPid, 'SIGKILL')
      }
      await installResult
    }
  })

  it('fails closed instead of installing a PDK without a checksum', async () => {
    const root = await createTempDir('ecos-resources-')
    const archive = await createPdkArchive(root)
    const registryPath = join(root, 'registry.json')
    await writeFile(
      registryPath,
      JSON.stringify({
        schema_version: 2,
        tools: [],
        pdks: [
          {
            id: 'ics55',
            display_name: 'ICsprout 55nm PDK',
            versions: [
              {
                version: '2.0.0',
                platforms: {
                  'all-platform': {
                    url: `file://${archive.path}`,
                    sha256: '',
                    size: archive.size,
                    strip_prefix: pdkArchivePrefix,
                  },
                },
              },
            ],
          },
        ],
      }),
      'utf8',
    )
    const extract = vi.fn(async () => undefined)
    const verifySha256 = vi.fn(async () => true)
    const progress = vi.fn()
    const service = new ResourceManagerService({
      registryUrl: `file://${registryPath}`,
      resourcesDir: join(root, 'state', 'resources'),
      toolsDir: join(root, 'data', 'tools'),
      pdksDir: join(root, 'data', 'pdks'),
      archiveExtractor: extract,
      sha256Verifier: verifySha256,
    })

    await expect(service.installResource('pdk:ics55', '2.0.0', progress)).rejects.toThrow(
      'Missing SHA256 checksum for ics55',
    )
    expect(verifySha256).not.toHaveBeenCalled()
    expect(extract).not.toHaveBeenCalled()
    expect(progress).toHaveBeenCalledWith(
      expect.objectContaining({
        phase: 'error',
        error: 'Missing SHA256 checksum for ics55',
      }),
    )
  })

  it('hides the ICS55 download when the registry has no 9T release', async () => {
    const root = await createTempDir('ecos-pdk-unavailable-')
    const registryPath = join(root, 'registry.json')
    await writeFile(
      registryPath,
      JSON.stringify({
        schema_version: 2,
        tools: [],
        pdks: ['ics55', 'ICS55', 'ICsprout55-PDK'].map((id) => ({
          id,
          versions: [{ version: '0.9.0', platforms: {} }],
        })),
      }),
    )
    const service = new ResourceManagerService({
      registryUrl: `file://${registryPath}`,
      ...testResourceDirs(root),
    })
    await expect(service.listResources()).resolves.toEqual({
      diagnostics: [],
      resources: [],
    })
  })

  it('offers only ICS55 9T releases and installs a pinned main commit', async () => {
    const root = await createTempDir('ecos-pdk-versions-')
    const archive = await createPdkArchive(root)
    const commit = 'a'.repeat(40)
    const platforms = {
      'all-platform': {
        url: `file://${archive.path}`,
        sha256: (await archiveLock(archive.path)).sha256,
        strip_prefix: pdkArchivePrefix,
      },
    }
    const registryPath = join(root, 'registry.json')
    await writeFile(
      registryPath,
      JSON.stringify({
        schema_version: 2,
        tools: [],
        pdks: [
          {
            id: 'ICS-55',
            versions: [
              { version: '0.9.0', platforms },
              { version: commit, platforms },
              { version: '2.0.0', platforms },
              { version: 'v2-2026.10.28-r1', platforms },
            ],
          },
          { id: 'vendor', versions: [{ version: '0.9.0', platforms }] },
        ],
      }),
    )
    const service = new ResourceManagerService({
      registryUrl: `file://${registryPath}`,
      ...testResourceDirs(root),
    })
    await expect(service.getResource('pdk:ics55')).resolves.toMatchObject({
      available_versions: [commit, '2.0.0', 'v2-2026.10.28-r1'],
    })
    await expect(service.getResource('pdk:vendor')).resolves.toMatchObject({
      available_versions: ['0.9.0'],
    })
    await expect(service.installResource('pdk:ics55', '0.9.0')).rejects.toThrow(
      'Version not found for ics55',
    )
    await expect(service.installResource('pdk:ics55')).resolves.toMatchObject({
      version: commit,
    })
    const inventory = service.getPdkInventoryService()
    await expect(
      inventory.resolveBinding({
        projectRoot: join(root, 'project'),
        projectId: 'gcd',
        requirement: { familyId: 'ics55', version: commit, manualConfig: null },
      }),
    ).resolves.toMatchObject({ installationId: `pdk:ics55:managed:${commit}` })
  })

  it('removes an invalid managed PDK download before recording it', async () => {
    const root = await createTempDir('ecos-resources-')
    const archive = await createPdkArchive(root, { valid: false })
    const registryPath = join(root, 'registry.json')
    await writeIcs55Registry(registryPath, {
      url: `file://${archive.path}`,
      sha256: archive.sha256,
      size: archive.size,
    })
    const dirs = testResourceDirs(root)
    const service = new ResourceManagerService({
      registryUrl: `file://${registryPath}`,
      ...dirs,
      sha256Verifier: vi.fn(async () => true),
    })
    const destination = join(dirs.pdksDir, 'ics55', '2.0.0')

    await expect(service.installResource('pdk:ics55:managed:2.0.0')).rejects.toThrow(
      'PDK validation failed for ics55 v2.0.0',
    )
    await expect(readdir(destination)).rejects.toThrow('ENOENT')
    await expect(
      readFile(join(dirs.resourcesDir, 'manifest.json'), 'utf8'),
    ).rejects.toThrow('ENOENT')
  })

  it('cleans up a managed PDK download when checksum verification fails', async () => {
    const root = await createTempDir('ecos-resources-')
    const archive = await createPdkArchive(root)
    const registryPath = join(root, 'registry.json')
    await writeIcs55Registry(registryPath, {
      url: `file://${archive.path}`,
      sha256: archive.sha256,
      size: archive.size,
    })
    const dirs = testResourceDirs(root)
    const service = new ResourceManagerService({
      registryUrl: `file://${registryPath}`,
      ...dirs,
      sha256Verifier: vi.fn(async () => false),
    })

    await expect(service.installResource('pdk:ics55')).rejects.toThrow(
      'SHA256 verification failed for ics55',
    )
    await expect(readdir(join(dirs.pdksDir, 'ics55', '2.0.0'))).rejects.toThrow('ENOENT')
    await expect(readdir(join(dirs.resourcesDir, 'downloads'))).resolves.toEqual([])
  })

  it('reports a PDK download failure without writing an instance', async () => {
    const root = await createTempDir('ecos-resources-')
    const registryPath = join(root, 'registry.json')
    const assetUrl = 'https://example.invalid/ics55.tar'
    await writeIcs55Registry(registryPath, { url: assetUrl, sha256: 'sha', size: 20 })
    const dirs = testResourceDirs(root)
    const fetchImpl = vi.fn(async () => {
      throw new TypeError('fetch failed')
    }) as unknown as typeof fetch
    const service = new ResourceManagerService({
      registryUrl: `file://${registryPath}`,
      ...dirs,
      fetchImpl,
    })

    await expect(service.installResource('pdk:ics55')).rejects.toThrow(
      `Failed to download ${assetUrl}: fetch failed`,
    )
    await expect(readdir(join(dirs.pdksDir, 'ics55', '2.0.0'))).rejects.toThrow('ENOENT')
    await expect(
      readFile(join(dirs.resourcesDir, 'manifest.json'), 'utf8'),
    ).rejects.toThrow('ENOENT')
  })

  it('rejects a PDK archive with a path that escapes its destination', async () => {
    const root = await createTempDir('ecos-resources-')
    const source = join(root, 'unsafe-pdk')
    const archivePath = join(root, 'unsafe-pdk.tar')
    await mkdir(source, { recursive: true })
    await writeFile(join(source, 'payload'), 'unsafe\n', 'utf8')
    await runFixtureCommand('tar', [
      '-cf',
      archivePath,
      '--transform=s|^payload|../payload|',
      '-C',
      source,
      'payload',
    ])
    const archiveBytes = await readFile(archivePath)
    const registryPath = join(root, 'registry.json')
    await writeIcs55Registry(registryPath, {
      url: `file://${archivePath}`,
      sha256: createHash('sha256').update(archiveBytes).digest('hex'),
      size: archiveBytes.byteLength,
    })
    const dirs = testResourceDirs(root)
    const service = new ResourceManagerService({
      registryUrl: `file://${registryPath}`,
      ...dirs,
    })

    await expect(service.installResource('pdk:ics55')).rejects.toThrow(
      'Archive entry escapes destination: ../payload',
    )
    await expect(readdir(join(dirs.pdksDir, 'ics55', '2.0.0'))).rejects.toThrow('ENOENT')
    await expect(
      readFile(join(dirs.resourcesDir, 'manifest.json'), 'utf8'),
    ).rejects.toThrow('ENOENT')
  })

  it('rejects a PDK archive whose strip_prefix turns a member path into an escape', async () => {
    const root = await createTempDir('ecos-resources-')
    const source = join(root, 'unsafe-pdk')
    const archivePath = join(root, 'unsafe-pdk.tar')
    await mkdir(source, { recursive: true })
    await writeFile(join(source, 'payload'), 'unsafe\n', 'utf8')
    await runFixtureCommand('tar', [
      '-cf',
      archivePath,
      `--transform=s|^payload|${pdkArchivePrefix}/../payload|`,
      '-C',
      source,
      'payload',
    ])
    const archive = await archiveLock(archivePath)
    const registryPath = join(root, 'registry.json')
    await writeIcs55Registry(registryPath, {
      url: `file://${archivePath}`,
      ...archive,
    })
    const dirs = testResourceDirs(root)
    const service = new ResourceManagerService({
      registryUrl: `file://${registryPath}`,
      ...dirs,
    })

    await expect(service.installResource('pdk:ics55')).rejects.toThrow(
      `Archive entry escapes destination: ${pdkArchivePrefix}/../payload`,
    )
    await expect(readdir(join(dirs.pdksDir, 'ics55', '2.0.0'))).rejects.toThrow('ENOENT')
    await expect(
      readFile(join(dirs.resourcesDir, 'manifest.json'), 'utf8'),
    ).rejects.toThrow('ENOENT')
  })

  it('rejects a PDK archive containing a symlink', async () => {
    const root = await createTempDir('ecos-resources-')
    const source = join(root, 'unsafe-pdk')
    const archivePath = join(root, 'unsafe-pdk.tar')
    await mkdir(source, { recursive: true })
    await symlink('/tmp', join(source, 'outside'))
    await runFixtureCommand('tar', ['-cf', archivePath, '-C', source, 'outside'])
    const archiveBytes = await readFile(archivePath)
    const registryPath = join(root, 'registry.json')
    await writeIcs55Registry(registryPath, {
      url: `file://${archivePath}`,
      sha256: createHash('sha256').update(archiveBytes).digest('hex'),
      size: archiveBytes.byteLength,
    })
    const dirs = testResourceDirs(root)
    const service = new ResourceManagerService({
      registryUrl: `file://${registryPath}`,
      ...dirs,
    })

    await expect(service.installResource('pdk:ics55')).rejects.toThrow(
      'Archive link target is outside the extract root: /tmp',
    )
    await expect(readdir(join(dirs.pdksDir, 'ics55', '2.0.0'))).rejects.toThrow('ENOENT')
    await expect(
      readFile(join(dirs.resourcesDir, 'manifest.json'), 'utf8'),
    ).rejects.toThrow('ENOENT')
  })

  it('installs a tool archive that contains an in-root relative symlink', async () => {
    const root = await createTempDir('ecos-resources-')
    const source = join(root, 'yosys-source')
    const archivePath = join(root, 'yosys-symlink.tar')
    await mkdir(join(source, 'bin'), { recursive: true })
    await writeFile(join(source, 'bin', 'yosys'), '#!/bin/sh\n', 'utf8')
    await chmod(join(source, 'bin', 'yosys'), 0o755)
    await writeFile(join(source, 'bin', 'yosys.real'), 'real\n', 'utf8')
    await symlink('yosys.real', join(source, 'bin', 'yosys-link'))
    await runFixtureCommand('tar', ['-cf', archivePath, '-C', source, '.'])
    const archive = await archiveLock(archivePath)
    const registryPath = join(root, 'registry.json')
    await writeYosysRegistry(registryPath, {
      url: `file://${archivePath}`,
      ...archive,
    })
    const dirs = testResourceDirs(root)
    const service = new ResourceManagerService({
      registryUrl: `file://${registryPath}`,
      ...dirs,
    })

    await expect(service.installResource('tool:yosys')).resolves.toEqual({
      status: 'started',
      resource_id: 'tool:yosys',
      version: '2026-05-13',
    })
    const installedRoot = join(dirs.toolsDir, 'yosys', '2026-05-13')
    await expect(readlink(join(installedRoot, 'bin', 'yosys-link'))).resolves.toBe(
      'yosys.real',
    )
    await expect(service.getResource('tool:yosys')).resolves.toMatchObject({
      id: 'tool:yosys',
      status: 'installed',
      path: installedRoot,
    })
  })

  it('installs a tool archive that contains an in-root hardlink', async () => {
    const root = await createTempDir('ecos-resources-')
    const source = join(root, 'yosys-source')
    const archivePath = join(root, 'yosys-hardlink.tar')
    await mkdir(join(source, 'bin'), { recursive: true })
    await writeFile(join(source, 'bin', 'yosys'), '#!/bin/sh\n', 'utf8')
    await chmod(join(source, 'bin', 'yosys'), 0o755)
    await runFixtureCommand('ln', [
      join(source, 'bin', 'yosys'),
      join(source, 'bin', 'yosys.hard'),
    ])
    await runFixtureCommand('tar', ['-cf', archivePath, '-C', source, '.'])
    const archive = await archiveLock(archivePath)
    const registryPath = join(root, 'registry.json')
    await writeYosysRegistry(registryPath, {
      url: `file://${archivePath}`,
      ...archive,
    })
    const dirs = testResourceDirs(root)
    const service = new ResourceManagerService({
      registryUrl: `file://${registryPath}`,
      ...dirs,
    })

    await expect(service.installResource('tool:yosys')).resolves.toEqual({
      status: 'started',
      resource_id: 'tool:yosys',
      version: '2026-05-13',
    })
    const installedRoot = join(dirs.toolsDir, 'yosys', '2026-05-13')
    const original = await lstat(join(installedRoot, 'bin', 'yosys'))
    const hardlink = await lstat(join(installedRoot, 'bin', 'yosys.hard'))
    expect(hardlink.ino).toBe(original.ino)
    await expect(service.getResource('tool:yosys')).resolves.toMatchObject({
      id: 'tool:yosys',
      status: 'installed',
      path: installedRoot,
    })
  })

  it('installs a tool archive that contains an in-root hardlink after strip_prefix', async () => {
    const root = await createTempDir('ecos-resources-')
    const source = join(root, 'yosys-source')
    const nested = join(source, 'oss-cad-suite')
    const archivePath = join(root, 'yosys-hardlink-stripped.tar')
    await mkdir(join(nested, 'bin'), { recursive: true })
    await mkdir(join(nested, 'lib'), { recursive: true })
    await writeFile(join(nested, 'bin', 'yosys'), '#!/bin/sh\n', 'utf8')
    await chmod(join(nested, 'bin', 'yosys'), 0o755)
    await runFixtureCommand('ln', [
      join(nested, 'bin', 'yosys'),
      join(nested, 'lib', 'yosys.hard'),
    ])
    await runFixtureCommand('tar', ['-cf', archivePath, '-C', source, 'oss-cad-suite'])
    const archive = await archiveLock(archivePath)
    const registryPath = join(root, 'registry.json')
    await writeYosysRegistry(registryPath, {
      url: `file://${archivePath}`,
      ...archive,
      platforms: {
        'all-platform': {
          url: `file://${archivePath}`,
          ...archive,
          strip_prefix: 'oss-cad-suite',
        },
      },
    })
    const dirs = testResourceDirs(root)
    const service = new ResourceManagerService({
      registryUrl: `file://${registryPath}`,
      ...dirs,
    })

    await expect(service.installResource('tool:yosys')).resolves.toEqual({
      status: 'started',
      resource_id: 'tool:yosys',
      version: '2026-05-13',
    })
    const installedRoot = join(dirs.toolsDir, 'yosys', '2026-05-13')
    const original = await lstat(join(installedRoot, 'bin', 'yosys'))
    const hardlink = await lstat(join(installedRoot, 'lib', 'yosys.hard'))
    expect(hardlink.ino).toBe(original.ino)
  })

  it('rejects a tool archive whose hardlink escapes the extract root', async () => {
    const root = await createTempDir('ecos-resources-')
    const source = join(root, 'yosys-source')
    const archivePath = join(root, 'yosys-hardlink-escape.tar')
    await mkdir(join(source, 'bin'), { recursive: true })
    await writeFile(join(source, 'bin', 'yosys'), '#!/bin/sh\n', 'utf8')
    await chmod(join(source, 'bin', 'yosys'), 0o755)
    await runFixtureCommand('ln', [
      join(source, 'bin', 'yosys'),
      join(source, 'bin', 'yosys.hard'),
    ])
    await runFixtureCommand('tar', [
      '-cf',
      archivePath,
      '-C',
      source,
      'bin/yosys',
      '--transform=s|^bin/yosys.hard|../yosys.hard|',
      'bin/yosys.hard',
    ])
    const archive = await archiveLock(archivePath)
    const registryPath = join(root, 'registry.json')
    await writeYosysRegistry(registryPath, {
      url: `file://${archivePath}`,
      ...archive,
    })
    const dirs = testResourceDirs(root)
    const service = new ResourceManagerService({
      registryUrl: `file://${registryPath}`,
      ...dirs,
    })

    await expect(service.installResource('tool:yosys')).rejects.toThrow(
      'Archive entry escapes destination: ../yosys.hard',
    )
    await expect(readdir(join(dirs.toolsDir, 'yosys', '2026-05-13'))).rejects.toThrow(
      'ENOENT',
    )
    await expect(
      readFile(join(dirs.resourcesDir, 'manifest.json'), 'utf8'),
    ).rejects.toThrow('ENOENT')
  })

  it('installs a tool archive that contains a dangling in-root relative symlink', async () => {
    const root = await createTempDir('ecos-resources-')
    const source = join(root, 'yosys-source')
    const archivePath = join(root, 'yosys-dangling.tar')
    await mkdir(join(source, 'bin'), { recursive: true })
    await writeFile(join(source, 'bin', 'yosys'), '#!/bin/sh\n', 'utf8')
    await chmod(join(source, 'bin', 'yosys'), 0o755)
    await symlink('missing-optional.so', join(source, 'bin', 'optional.so'))
    await runFixtureCommand('tar', ['-cf', archivePath, '-C', source, '.'])
    const archive = await archiveLock(archivePath)
    const registryPath = join(root, 'registry.json')
    await writeYosysRegistry(registryPath, {
      url: `file://${archivePath}`,
      ...archive,
    })
    const dirs = testResourceDirs(root)
    const service = new ResourceManagerService({
      registryUrl: `file://${registryPath}`,
      ...dirs,
    })

    await expect(service.installResource('tool:yosys')).resolves.toMatchObject({
      status: 'started',
      resource_id: 'tool:yosys',
    })
    await expect(
      readlink(join(dirs.toolsDir, 'yosys', '2026-05-13', 'bin', 'optional.so')),
    ).resolves.toBe('missing-optional.so')
  })

  it('rejects a tool archive whose strip_prefix turns a link into an escape', async () => {
    const root = await createTempDir('ecos-resources-')
    const source = join(root, 'yosys-source')
    const nested = join(source, 'oss-cad-suite')
    const archivePath = join(root, 'yosys-stripped-escape.tar')
    await mkdir(join(nested, 'bin'), { recursive: true })
    await writeFile(join(nested, 'bin', 'yosys'), '#!/bin/sh\n', 'utf8')
    await chmod(join(nested, 'bin', 'yosys'), 0o755)
    await symlink('..', join(nested, 'escape'))
    await runFixtureCommand('tar', ['-cf', archivePath, '-C', source, 'oss-cad-suite'])
    const archive = await archiveLock(archivePath)
    const registryPath = join(root, 'registry.json')
    await writeYosysRegistry(registryPath, {
      url: `file://${archivePath}`,
      ...archive,
      platforms: {
        'all-platform': {
          url: `file://${archivePath}`,
          ...archive,
          strip_prefix: 'oss-cad-suite',
        },
      },
    })
    const dirs = testResourceDirs(root)
    const service = new ResourceManagerService({
      registryUrl: `file://${registryPath}`,
      ...dirs,
    })

    await expect(service.installResource('tool:yosys')).rejects.toThrow(
      'Archive link target is outside the extract root: ..',
    )
    await expect(readdir(join(dirs.toolsDir, 'yosys', '2026-05-13'))).rejects.toThrow(
      'ENOENT',
    )
    await expect(
      readFile(join(dirs.resourcesDir, 'manifest.json'), 'utf8'),
    ).rejects.toThrow('ENOENT')
  })

  it('installs a zip tool archive that contains an in-root relative symlink', async () => {
    const root = await createTempDir('ecos-resources-')
    const source = join(root, 'yosys-source')
    const archivePath = join(root, 'yosys-symlink.zip')
    await mkdir(join(source, 'bin'), { recursive: true })
    await writeFile(join(source, 'bin', 'yosys'), '#!/bin/sh\n', 'utf8')
    await chmod(join(source, 'bin', 'yosys'), 0o755)
    await writeFile(join(source, 'bin', 'yosys.real'), 'real\n', 'utf8')
    await symlink('yosys.real', join(source, 'bin', 'yosys-link'))
    await runFixtureCommand('zip', ['-rqy', archivePath, 'bin'], { cwd: source })
    const archive = await archiveLock(archivePath)
    const registryPath = join(root, 'registry.json')
    await writeYosysRegistry(registryPath, {
      url: `file://${archivePath}`,
      ...archive,
    })
    const dirs = testResourceDirs(root)
    const service = new ResourceManagerService({
      registryUrl: `file://${registryPath}`,
      ...dirs,
    })

    await expect(service.installResource('tool:yosys')).resolves.toMatchObject({
      status: 'started',
      resource_id: 'tool:yosys',
    })
    await expect(
      readlink(join(dirs.toolsDir, 'yosys', '2026-05-13', 'bin', 'yosys-link')),
    ).resolves.toBe('yosys.real')
  })

  it('rejects a zip tool archive whose symlink escapes the extract root', async () => {
    const root = await createTempDir('ecos-resources-')
    const source = join(root, 'unsafe-yosys')
    const archivePath = join(root, 'unsafe-yosys.zip')
    await mkdir(join(source, 'bin'), { recursive: true })
    await writeFile(join(source, 'bin', 'yosys'), '#!/bin/sh\n', 'utf8')
    await chmod(join(source, 'bin', 'yosys'), 0o755)
    await symlink('/tmp', join(source, 'outside'))
    await runFixtureCommand('zip', ['-rqy', archivePath, 'bin', 'outside'], {
      cwd: source,
    })
    const archive = await archiveLock(archivePath)
    const registryPath = join(root, 'registry.json')
    await writeYosysRegistry(registryPath, {
      url: `file://${archivePath}`,
      ...archive,
    })
    const dirs = testResourceDirs(root)
    const service = new ResourceManagerService({
      registryUrl: `file://${registryPath}`,
      ...dirs,
    })

    await expect(service.installResource('tool:yosys')).rejects.toThrow(
      'Archive link target is outside the extract root: /tmp',
    )
    await expect(readdir(join(dirs.toolsDir, 'yosys', '2026-05-13'))).rejects.toThrow(
      'ENOENT',
    )
    await expect(
      readFile(join(dirs.resourcesDir, 'manifest.json'), 'utf8'),
    ).rejects.toThrow('ENOENT')
  })

  it('rejects a zip tool archive whose relative symlink escapes the extract root', async () => {
    const root = await createTempDir('ecos-resources-')
    const source = join(root, 'unsafe-yosys')
    const archivePath = join(root, 'unsafe-yosys-relative.zip')
    await mkdir(join(source, 'bin'), { recursive: true })
    await writeFile(join(source, 'bin', 'yosys'), '#!/bin/sh\n', 'utf8')
    await chmod(join(source, 'bin', 'yosys'), 0o755)
    await symlink('../outside', join(source, 'escape'))
    await runFixtureCommand('zip', ['-rqy', archivePath, 'bin', 'escape'], {
      cwd: source,
    })
    const archive = await archiveLock(archivePath)
    const registryPath = join(root, 'registry.json')
    await writeYosysRegistry(registryPath, {
      url: `file://${archivePath}`,
      ...archive,
    })
    const dirs = testResourceDirs(root)
    const service = new ResourceManagerService({
      registryUrl: `file://${registryPath}`,
      ...dirs,
    })

    await expect(service.installResource('tool:yosys')).rejects.toThrow(
      'Archive link target is outside the extract root: ../outside',
    )
    await expect(readdir(join(dirs.toolsDir, 'yosys', '2026-05-13'))).rejects.toThrow(
      'ENOENT',
    )
    await expect(
      readFile(join(dirs.resourcesDir, 'manifest.json'), 'utf8'),
    ).rejects.toThrow('ENOENT')
  })

  it('installs PDK upgrades alongside the bound version and reuses the latest installation for rebuilds', async () => {
    const root = await createTempDir('ecos-resources-')
    const archive = await createPdkArchive(root)
    await cp(
      join(root, 'pdk-source', pdkArchivePrefix),
      join(root, 'data', 'pdks', 'ics55', '2.0.0'),
      { recursive: true },
    )
    const registryPath = join(root, 'registry.json')
    await writeFile(
      registryPath,
      JSON.stringify({
        schema_version: 2,
        tools: [],
        pdks: [
          {
            id: 'ics55',
            display_name: 'ICsprout 55nm PDK',
            description: 'ICsprout 55nm open-source process design kit.',
            category: 'pdk',
            homepage: 'https://example.com/ics55',
            versions: [
              {
                version: '2.0.1',
                platforms: {
                  'all-platform': {
                    url: `file://${archive.path}`,
                    sha256: archive.sha256,
                    size: archive.size,
                    strip_prefix: pdkArchivePrefix,
                  },
                },
              },
              {
                version: '2.0.0',
                platforms: {
                  'all-platform': {
                    url: `file://${archive.path}`,
                    sha256: archive.sha256,
                    size: archive.size,
                    strip_prefix: pdkArchivePrefix,
                  },
                },
              },
            ],
          },
        ],
      }),
      'utf8',
    )
    await mkdir(join(root, 'state', 'resources'), { recursive: true })
    await writeFile(
      join(root, 'state', 'resources', 'manifest.json'),
      JSON.stringify({
        schema_version: 1,
        resources_dir: join(root, 'state', 'resources'),
        tools_dir: join(root, 'data', 'tools'),
        pdks_dir: join(root, 'data', 'pdks'),
        installed: {
          'pdk:ics55': {
            type: 'pdk',
            id: 'ics55',
            name: 'ics55',
            pdk_id: 'ics55',
            version: '2.0.0',
            sha256: 'old-sha',
            source: 'registry',
            source_url: 'file:///old/ics55.tar',
            canonical_path: join(root, 'data', 'pdks', 'ics55', '2.0.0'),
            path: join(root, 'data', 'pdks', 'ics55', '2.0.0'),
            detected_files: ['IP', 'prtech'],
            detected_file_groups: {
              directories: ['IP', 'prtech'],
              files: [],
            },
            imported_at: '2026-01-01T00:00:00Z',
            active: true,
            managed: true,
            health: 'ok',
          },
        },
      }),
      'utf8',
    )
    const verifySha256 = vi.fn(async () => true)
    const service = new ResourceManagerService({
      registryUrl: `file://${registryPath}`,
      ...testResourceDirs(root),
      sha256Verifier: verifySha256,
    })

    await expect(service.getResource('pdk:ics55')).resolves.toMatchObject({
      status: 'update_available',
      installed_version: '2.0.0',
      available_versions: ['2.0.1', '2.0.0'],
      active: false,
      size: null,
      actions: ['validate', 'update', 'uninstall'],
    })
    await expect(service.updateResource('pdk:ics55')).resolves.toEqual({
      status: 'started',
      resource_id: 'pdk:ics55',
      version: '2.0.1',
    })
    const inventory = JSON.parse(
      await readFile(join(root, 'state', 'resources', 'pdk-inventory.json'), 'utf8'),
    ) as { installations: Array<{ id: string; version: string }> }
    expect(inventory.installations).toContainEqual(
      expect.objectContaining({ id: 'pdk:ics55:managed:2.0.1', version: '2.0.1' }),
    )
    expect(inventory.installations).toContainEqual(
      expect.objectContaining({ id: 'pdk:ics55', version: '2.0.0' }),
    )
    await expect(service.getResource('pdk:ics55')).resolves.toMatchObject({
      status: 'update_available',
      installed_version: '2.0.0',
    })
    await expect(service.getResource('pdk:ics55:managed:2.0.1')).resolves.toMatchObject({
      status: 'installed',
      installed_version: '2.0.1',
      active: false,
      active_version: null,
      size: null,
      actions: ['validate', 'uninstall'],
    })
    await service.getPdkInventoryService().registerManagedInstallation({
      id: 'pdk:ics55:managed:2.0.1',
      familyId: 'ics55',
      displayName: 'ICsprout 55nm PDK',
      root: join(root, 'data', 'pdks', 'ics55', '2.0.1'),
      version: '2.0.1',
      registrySha256: 'stale-sha',
    })
    await expect(service.updateResource('pdk:ics55:managed:2.0.0')).resolves.toEqual({
      status: 'started',
      resource_id: 'pdk:ics55',
      version: '2.0.1',
    })
    expect(verifySha256).toHaveBeenCalledTimes(2)
    const updatedInventory = JSON.parse(
      await readFile(join(root, 'state', 'resources', 'pdk-inventory.json'), 'utf8'),
    ) as { installations: Array<{ id: string; registrySha256: string }> }
    expect(
      updatedInventory.installations.find((item) => item.id === 'pdk:ics55:managed:2.0.1')
        ?.registrySha256,
    ).toBe(archive.sha256)
  })

  it('reports known PDK download sizes and flags unknown post-install downloads', async () => {
    const root = await createTempDir('ecos-resources-')
    const service = new ResourceManagerService({
      ...testResourceDirs(root),
      registryUrl: 'https://registry.example/tools.json',
      fetchImpl: vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              schema_version: 2,
              tools: [],
              pdks: [
                {
                  id: 'ics55',
                  display_name: 'ICS55',
                  versions: [
                    {
                      version: '2.0.2',
                      platforms: {
                        'all-platform': {
                          url: 'https://primary.example/ics55-2.tar',
                          size: null,
                          supplemental_assets: [
                            {
                              path: 'macros.tar',
                              url: 'https://primary.example/macros.tar',
                              cnb_url: 'https://mirror.example/macros.tar',
                              size: 30 * 1024 ** 2,
                            },
                          ],
                        },
                      },
                    },
                    {
                      version: '2.0.1',
                      platforms: {
                        'all-platform': {
                          url: 'https://primary.example/ics55-3.tar',
                          size: 10_000_000,
                          supplemental_assets: [
                            {
                              path: 'macros.tar',
                              url: 'https://primary.example/macros.tar',
                              size: 30_000_000,
                            },
                          ],
                          post_install: [{ command: ['make', 'unzip'], cwd: '.' }],
                        },
                      },
                    },
                    {
                      version: '2.0.0',
                      platforms: {
                        'all-platform': {
                          url: 'https://primary.example/ics55.tar',
                          size: 10_000_000,
                          sub_packages: [
                            {
                              path: 'lib.tar',
                              url: 'https://primary.example/lib.tar',
                              dest: 'lib',
                              size: 110_000_000,
                            },
                          ],
                          supplemental_assets: [
                            {
                              path: 'macros.tar',
                              url: 'https://primary.example/macros.tar',
                              size: 30_000_000,
                            },
                          ],
                        },
                      },
                    },
                  ],
                },
              ],
            }),
          ),
      ),
    })
    const result = await service.listResources()
    expect(
      result.resources.find((resource) => resource.id === 'pdk:ics55'),
    ).toMatchObject({
      size: 30 * 1024 ** 2,
      size_partial: true,
      has_mirror: true,
      available_version_sizes: {
        '2.0.1': 40_000_000,
        '2.0.2': 30 * 1024 ** 2,
        '2.0.0': 150_000_000,
      },
      partial_size_versions: ['2.0.2', '2.0.1'],
      mirror_available_versions: ['2.0.2'],
    })
  })

  it('downloads only locked PDK supplemental assets before post-install', async () => {
    const root = await createTempDir('ecos-resources-')
    const archive = await createPdkArchive(root, {
      makefileContent: 'RELEASE_FILE := unlocked-extra.tar.bz2\n',
    })
    const archiveBytes = await readFile(archive.path)
    const registryPath = join(root, 'registry.json')
    const archiveUrl =
      'https://github.com/openecos-projects/icsprout55-pdk/archive/refs/tags/v2-2026.10.28.tar.gz'
    const supplemental = [
      {
        path: 'ics55_mock_liberty.tar.bz2',
        url: 'https://example.com/ics55_mock_liberty.tar.bz2',
        payload: Buffer.from('locked liberty payload'),
      },
      {
        path: 'nested/ics55_mock_gds.tar.bz2',
        url: 'https://example.com/ics55_mock_gds.tar.bz2',
        payload: Buffer.from('locked gds payload'),
      },
    ].map((asset) => ({
      ...asset,
      sha256: createHash('sha256').update(asset.payload).digest('hex'),
      size: asset.payload.byteLength,
    }))
    const fetchedUrls: string[] = []
    const fetchImpl = vi.fn(async (url: string | URL | Request) => {
      const requestUrl = String(url)
      fetchedUrls.push(requestUrl)
      if (requestUrl === archiveUrl) {
        return new Response(archiveBytes)
      }
      const asset = supplemental.find((candidate) => candidate.url === requestUrl)
      return asset ? new Response(asset.payload) : new Response(null, { status: 404 })
    })
    const postInstallRunner = vi.fn(
      async (_command: string, _args: string[], options?: { cwd?: string }) => {
        const cwd = options?.cwd ?? root
        await expect(readFile(join(cwd, supplemental[0].path))).resolves.toEqual(
          supplemental[0].payload,
        )
        await expect(readFile(join(cwd, supplemental[1].path))).resolves.toEqual(
          supplemental[1].payload,
        )
      },
    )
    const verifySha256 = vi.fn(async (path: string, expected: string) => {
      return (
        createHash('sha256')
          .update(await readFile(path))
          .digest('hex') === expected
      )
    })
    await writeFile(
      registryPath,
      JSON.stringify({
        schema_version: 2,
        tools: [],
        pdks: [
          {
            id: 'ics55',
            display_name: 'ICsprout 55nm PDK',
            versions: [
              {
                version: '2.0.0',
                platforms: {
                  'all-platform': {
                    url: archiveUrl,
                    sha256: createHash('sha256').update(archiveBytes).digest('hex'),
                    size: archiveBytes.byteLength,
                    strip_prefix: pdkArchivePrefix,
                    supplemental_assets: supplemental.map(
                      ({ path, url, sha256, size }) => ({
                        path,
                        url,
                        sha256,
                        size,
                      }),
                    ),
                    post_install: [
                      {
                        command: ['make', 'unzip'],
                        cwd: '.',
                      },
                    ],
                  },
                },
              },
            ],
          },
        ],
      }),
      'utf8',
    )
    const service = new ResourceManagerService({
      registryUrl: `file://${registryPath}`,
      ...testResourceDirs(root),
      commandRunner: postInstallRunner,
      fetchImpl: fetchImpl as typeof fetch,
      sha256Verifier: verifySha256,
    })

    await service.installResource('pdk:ics55', '2.0.0')

    expect(fetchedUrls).toEqual([archiveUrl, supplemental[0].url, supplemental[1].url])
    expect(verifySha256).toHaveBeenCalledTimes(3)
    expect(postInstallRunner).toHaveBeenCalledTimes(1)
  })

  it('downloads and extracts registry PDK packages into their destinations', async () => {
    const root = await createTempDir('ecos-resources-')
    const archive = await createPdkArchive(root, { valid: false })
    const packageRoot = join(root, 'package-source')
    const packagePath = join(root, 'ICsprout55_SC9T_BASIC_LVT_liberty_nldm.tar.bz2')
    const libertyName = 'ICsprout55_9TLVT_ss_v1p08_125c_basic_nldm.lib'
    await mkdir(join(packageRoot, 'liberty'), { recursive: true })
    await writeFile(join(packageRoot, 'liberty', libertyName), 'library(test) {}\n')
    await runFixtureCommand('tar', ['-cjf', packagePath, '-C', packageRoot, 'liberty'])
    const packageLock = await archiveLock(packagePath)
    const packageBytes = await readFile(packagePath)
    const primaryUrl =
      'https://example.com/ICsprout55_SC9T_BASIC_LVT_liberty_nldm.tar.bz2'
    const mirrorUrl =
      'https://mirror.example.com/ICsprout55_SC9T_BASIC_LVT_liberty_nldm.tar.bz2'
    const registryPath = join(root, 'registry.json')
    await writeFile(
      registryPath,
      JSON.stringify({
        schema_version: 2,
        tools: [],
        pdks: [
          {
            id: 'ics55',
            versions: [
              {
                version: '2.0.0',
                platforms: {
                  'all-platform': {
                    url: `file://${archive.path}`,
                    sha256: archive.sha256,
                    size: archive.size,
                    strip_prefix: pdkArchivePrefix,
                    packages: [
                      {
                        path: 'ICsprout55_SC9T_BASIC_LVT_liberty_nldm.tar.bz2',
                        url: primaryUrl,
                        cnb_url: mirrorUrl,
                        sha256: packageLock.sha256,
                        size: packageLock.size,
                        dest: 'IP/STD_cell/ICsprout55_SC9T_BASIC_LVT',
                      },
                    ],
                  },
                },
              },
            ],
          },
        ],
      }),
      'utf8',
    )
    const service = new ResourceManagerService({
      registryUrl: `file://${registryPath}`,
      ...testResourceDirs(root),
      fetchImpl: vi.fn(async (url) =>
        String(url) === mirrorUrl
          ? new Response(packageBytes)
          : new Response(null, { status: 404 }),
      ) as typeof fetch,
      sha256Verifier: async (path, expected) =>
        expected === archive.sha256 || (await archiveLock(path)).sha256 === expected,
    })

    await expect(service.installResource('pdk:ics55', '2.0.0')).resolves.toMatchObject({
      status: 'started',
    })
    await expect(
      readFile(
        join(
          root,
          'data/pdks/ics55/2.0.0/IP/STD_cell/ICsprout55_SC9T_BASIC_LVT/liberty',
          libertyName,
        ),
        'utf8',
      ),
    ).resolves.toBe('library(test) {}\n')
  })

  it('reports PDK package downloads as downloading with byte progress and mirror fallback', async () => {
    const root = await createTempDir('ecos-resources-')
    const archive = await createPdkArchive(root, { valid: false })
    const packageRoot = join(root, 'package-source')
    const packagePath = join(root, 'ICsprout55_SC9T_BASIC_LVT_liberty_nldm.tar.bz2')
    const libertyName = 'ICsprout55_9TLVT_ss_v1p08_125c_basic_nldm.lib'
    await mkdir(join(packageRoot, 'liberty'), { recursive: true })
    await writeFile(join(packageRoot, 'liberty', libertyName), 'library(test) {}\n')
    await runFixtureCommand('tar', ['-cjf', packagePath, '-C', packageRoot, 'liberty'])
    const packageLock = await archiveLock(packagePath)
    const packageBytes = await readFile(packagePath)
    const primaryUrl =
      'https://example.com/ICsprout55_SC9T_BASIC_LVT_liberty_nldm.tar.bz2'
    const mirrorUrl =
      'https://mirror.example.com/ICsprout55_SC9T_BASIC_LVT_liberty_nldm.tar.bz2'
    const registryPath = join(root, 'registry.json')
    await writeIcs55Registry(registryPath, {
      url: `file://${archive.path}`,
      sha256: archive.sha256,
      size: archive.size,
      packages: [
        {
          path: 'ICsprout55_SC9T_BASIC_LVT_liberty_nldm.tar.bz2',
          url: primaryUrl,
          cnb_url: mirrorUrl,
          sha256: packageLock.sha256,
          size: packageLock.size,
          dest: 'IP/STD_cell/ICsprout55_SC9T_BASIC_LVT',
        },
      ],
    })
    const service = new ResourceManagerService({
      registryUrl: `file://${registryPath}`,
      ...testResourceDirs(root),
      fetchImpl: vi.fn(async (url) =>
        String(url) === mirrorUrl
          ? new Response(packageBytes)
          : new Response(null, { status: 404 }),
      ) as typeof fetch,
      sha256Verifier: async (path, expected) =>
        expected === archive.sha256 || (await archiveLock(path)).sha256 === expected,
    })
    const progress = vi.fn()

    await service.installResource('pdk:ics55', '2.0.0', progress)

    const events = progress.mock.calls.map(([event]) => event)
    const packageEvents = events.filter((event) =>
      String(event.message).includes('package 1/1'),
    )
    expect(packageEvents.length).toBeGreaterThan(0)
    expect(packageEvents.every((event) => event.phase === 'downloading')).toBe(true)
    expect(
      packageEvents.some((event) =>
        String(event.message).includes('(switching to mirror)'),
      ),
    ).toBe(true)
    expect(
      packageEvents.some((event) =>
        /\(\d+(?:\.\d+)? (?:B|KB|MB|GB) \/ \d+(?:\.\d+)? (?:B|KB|MB|GB)\)/.test(
          String(event.message),
        ),
      ),
    ).toBe(true)
    expect(packageEvents.at(-1)).toMatchObject({ phase: 'downloading', progress: 1 })
    expect(events.some((event) => event.phase === 'post_install')).toBe(false)
  })

  it('announces auto-retry when a PDK package download attempt fails and recovers', async () => {
    const root = await createTempDir('ecos-resources-')
    const archive = await createPdkArchive(root, { valid: false })
    const packageRoot = join(root, 'package-source')
    const packagePath = join(root, 'ICsprout55_SC9T_BASIC_LVT_liberty_nldm.tar.bz2')
    const libertyName = 'ICsprout55_9TLVT_ss_v1p08_125c_basic_nldm.lib'
    await mkdir(join(packageRoot, 'liberty'), { recursive: true })
    await writeFile(join(packageRoot, 'liberty', libertyName), 'library(test) {}\n')
    await runFixtureCommand('tar', ['-cjf', packagePath, '-C', packageRoot, 'liberty'])
    const packageLock = await archiveLock(packagePath)
    const packageBytes = await readFile(packagePath)
    const primaryUrl =
      'https://example.com/ICsprout55_SC9T_BASIC_LVT_liberty_nldm.tar.bz2'
    const mirrorUrl =
      'https://mirror.example.com/ICsprout55_SC9T_BASIC_LVT_liberty_nldm.tar.bz2'
    const registryPath = join(root, 'registry.json')
    await writeIcs55Registry(registryPath, {
      url: `file://${archive.path}`,
      sha256: archive.sha256,
      size: archive.size,
      packages: [
        {
          path: 'ICsprout55_SC9T_BASIC_LVT_liberty_nldm.tar.bz2',
          url: primaryUrl,
          cnb_url: mirrorUrl,
          sha256: packageLock.sha256,
          size: packageLock.size,
          dest: 'IP/STD_cell/ICsprout55_SC9T_BASIC_LVT',
        },
      ],
    })
    let primaryAttempts = 0
    const service = new ResourceManagerService({
      registryUrl: `file://${registryPath}`,
      ...testResourceDirs(root),
      fetchImpl: vi.fn(async (url) => {
        if (String(url) === primaryUrl) {
          primaryAttempts += 1
          if (primaryAttempts === 1) {
            return new Response(null, { status: 500 })
          }
          return new Response(packageBytes)
        }
        return new Response(null, { status: 404 })
      }) as typeof fetch,
      sha256Verifier: async (path, expected) =>
        expected === archive.sha256 || (await archiveLock(path)).sha256 === expected,
    })
    const progress = vi.fn()

    await service.installResource('pdk:ics55', '2.0.0', progress)

    expect(primaryAttempts).toBe(2)
    const events = progress.mock.calls.map(([event]) => event)
    const retryEvents = events.filter(
      (event) =>
        String(event.message).includes('package 1/1') &&
        String(event.message).includes('auto-retry 1/3'),
    )
    expect(retryEvents.length).toBeGreaterThan(0)
    expect(retryEvents.every((event) => event.phase === 'downloading')).toBe(true)
    expect(
      events.some((event) => String(event.message).includes('switching to mirror')),
    ).toBe(false)
  })

  async function createLibertyPackageFixture(
    root: string,
    packageName: string,
    libertyName: string,
  ): Promise<{ bytes: Buffer<ArrayBuffer>; sha256: string; size: number }> {
    const packageRoot = join(root, `${packageName}-source`)
    const packagePath = join(root, packageName)
    await mkdir(join(packageRoot, 'liberty'), { recursive: true })
    await writeFile(join(packageRoot, 'liberty', libertyName), 'library(test) {}\n')
    await runFixtureCommand('tar', ['-cjf', packagePath, '-C', packageRoot, 'liberty'])
    const lock = await archiveLock(packagePath)
    return { bytes: await readFile(packagePath), sha256: lock.sha256, size: lock.size }
  }

  it('skips the primary URL for later packages after the host fails over to the mirror', async () => {
    const root = await createTempDir('ecos-resources-')
    const archive = await createPdkArchive(root, { valid: false })
    const first = await createLibertyPackageFixture(
      root,
      'ICsprout55_SC9T_BASIC_LVT_liberty_nldm.tar.bz2',
      'ICsprout55_9TLVT_ss_v1p08_125c_basic_nldm.lib',
    )
    const second = await createLibertyPackageFixture(
      root,
      'ICsprout55_SC9T_BASIC_HVT_liberty_nldm.tar.bz2',
      'ICsprout55_9THVT_ss_v1p08_125c_basic_nldm.lib',
    )
    const registryPath = join(root, 'registry.json')
    await writeIcs55Registry(registryPath, {
      url: `file://${archive.path}`,
      sha256: archive.sha256,
      size: archive.size,
      packages: [
        {
          path: 'ICsprout55_SC9T_BASIC_LVT_liberty_nldm.tar.bz2',
          url: 'https://example.com/ICsprout55_SC9T_BASIC_LVT_liberty_nldm.tar.bz2',
          cnb_url:
            'https://mirror.example.com/ICsprout55_SC9T_BASIC_LVT_liberty_nldm.tar.bz2',
          sha256: first.sha256,
          size: first.size,
          dest: 'IP/STD_cell/ICsprout55_SC9T_BASIC_LVT',
        },
        {
          path: 'ICsprout55_SC9T_BASIC_HVT_liberty_nldm.tar.bz2',
          url: 'https://example.com/ICsprout55_SC9T_BASIC_HVT_liberty_nldm.tar.bz2',
          cnb_url:
            'https://mirror.example.com/ICsprout55_SC9T_BASIC_HVT_liberty_nldm.tar.bz2',
          sha256: second.sha256,
          size: second.size,
          dest: 'IP/STD_cell/ICsprout55_SC9T_BASIC_HVT',
        },
      ],
    })
    const fetchedUrls: string[] = []
    const payloads = new Map<string, Buffer<ArrayBuffer>>([
      [
        'https://mirror.example.com/ICsprout55_SC9T_BASIC_LVT_liberty_nldm.tar.bz2',
        first.bytes,
      ],
      [
        'https://mirror.example.com/ICsprout55_SC9T_BASIC_HVT_liberty_nldm.tar.bz2',
        second.bytes,
      ],
    ])
    const service = new ResourceManagerService({
      registryUrl: `file://${registryPath}`,
      ...testResourceDirs(root),
      fetchImpl: vi.fn(async (url) => {
        const text = String(url)
        fetchedUrls.push(text)
        const payload = payloads.get(text)
        return payload ? new Response(payload) : new Response(null, { status: 404 })
      }) as typeof fetch,
      sha256Verifier: async (path, expected) =>
        expected === archive.sha256 || (await archiveLock(path)).sha256 === expected,
    })

    await service.installResource('pdk:ics55', '2.0.0')

    expect(fetchedUrls).toEqual([
      'https://example.com/ICsprout55_SC9T_BASIC_LVT_liberty_nldm.tar.bz2',
      'https://mirror.example.com/ICsprout55_SC9T_BASIC_LVT_liberty_nldm.tar.bz2',
      'https://mirror.example.com/ICsprout55_SC9T_BASIC_HVT_liberty_nldm.tar.bz2',
    ])
  })

  it('retries the primary URL when the remembered mirror fails and clears the failover', async () => {
    const root = await createTempDir('ecos-resources-')
    const archive = await createPdkArchive(root, { valid: false })
    const first = await createLibertyPackageFixture(
      root,
      'ICsprout55_SC9T_BASIC_LVT_liberty_nldm.tar.bz2',
      'ICsprout55_9TLVT_ss_v1p08_125c_basic_nldm.lib',
    )
    const second = await createLibertyPackageFixture(
      root,
      'ICsprout55_SC9T_BASIC_HVT_liberty_nldm.tar.bz2',
      'ICsprout55_9THVT_ss_v1p08_125c_basic_nldm.lib',
    )
    const third = await createLibertyPackageFixture(
      root,
      'ICsprout55_SC9T_BASIC_SVT_liberty_nldm.tar.bz2',
      'ICsprout55_9TSVT_ss_v1p08_125c_basic_nldm.lib',
    )
    const registryPath = join(root, 'registry.json')
    const packageEntry = (
      name: string,
      fixture: { sha256: string; size: number },
      corner: string,
    ) => ({
      path: name,
      url: `https://example.com/${name}`,
      cnb_url: `https://mirror.example.com/${name}`,
      sha256: fixture.sha256,
      size: fixture.size,
      dest: `IP/STD_cell/${corner}`,
    })
    await writeIcs55Registry(registryPath, {
      url: `file://${archive.path}`,
      sha256: archive.sha256,
      size: archive.size,
      packages: [
        packageEntry(
          'ICsprout55_SC9T_BASIC_LVT_liberty_nldm.tar.bz2',
          first,
          'ICsprout55_SC9T_BASIC_LVT',
        ),
        packageEntry(
          'ICsprout55_SC9T_BASIC_HVT_liberty_nldm.tar.bz2',
          second,
          'ICsprout55_SC9T_BASIC_HVT',
        ),
        packageEntry(
          'ICsprout55_SC9T_BASIC_SVT_liberty_nldm.tar.bz2',
          third,
          'ICsprout55_SC9T_BASIC_SVT',
        ),
      ],
    })
    const fetchedUrls: string[] = []
    const payloads = new Map<string, Buffer<ArrayBuffer>>([
      [
        'https://mirror.example.com/ICsprout55_SC9T_BASIC_LVT_liberty_nldm.tar.bz2',
        first.bytes,
      ],
      [
        'https://example.com/ICsprout55_SC9T_BASIC_HVT_liberty_nldm.tar.bz2',
        second.bytes,
      ],
      ['https://example.com/ICsprout55_SC9T_BASIC_SVT_liberty_nldm.tar.bz2', third.bytes],
    ])
    const service = new ResourceManagerService({
      registryUrl: `file://${registryPath}`,
      ...testResourceDirs(root),
      fetchImpl: vi.fn(async (url) => {
        const text = String(url)
        fetchedUrls.push(text)
        const payload = payloads.get(text)
        return payload ? new Response(payload) : new Response(null, { status: 404 })
      }) as typeof fetch,
      sha256Verifier: async (path, expected) =>
        expected === archive.sha256 || (await archiveLock(path)).sha256 === expected,
    })

    await service.installResource('pdk:ics55', '2.0.0')

    expect(fetchedUrls).toEqual([
      'https://example.com/ICsprout55_SC9T_BASIC_LVT_liberty_nldm.tar.bz2',
      'https://mirror.example.com/ICsprout55_SC9T_BASIC_LVT_liberty_nldm.tar.bz2',
      'https://mirror.example.com/ICsprout55_SC9T_BASIC_HVT_liberty_nldm.tar.bz2',
      'https://example.com/ICsprout55_SC9T_BASIC_HVT_liberty_nldm.tar.bz2',
      'https://example.com/ICsprout55_SC9T_BASIC_SVT_liberty_nldm.tar.bz2',
    ])
  })

  it('rejects a PDK package destination outside the staged PDK', async () => {
    const root = await createTempDir('ecos-resources-')
    const archive = await createPdkArchive(root)
    const registryPath = join(root, 'registry.json')
    await writeIcs55Registry(registryPath, {
      url: `file://${archive.path}`,
      sha256: archive.sha256,
      size: archive.size,
      packages: [
        {
          path: 'locked.tar.bz2',
          url: 'https://example.com/locked.tar.bz2',
          cnb_url: 'https://mirror.example.com/locked.tar.bz2',
          sha256: 'a'.repeat(64),
          size: 10,
          dest: '../outside',
        },
      ],
    })
    const service = new ResourceManagerService({
      registryUrl: `file://${registryPath}`,
      ...testResourceDirs(root),
      sha256Verifier: vi.fn(async () => true),
    })

    await expect(service.installResource('pdk:ics55', '2.0.0')).rejects.toThrow(
      'Invalid PDK package destination: ../outside',
    )
    await expect(stat(join(root, 'data/pdks/ics55/outside'))).rejects.toMatchObject({
      code: 'ENOENT',
    })
  })

  it('rejects malformed or unlocked PDK supplemental assets before post-install', async () => {
    const root = await createTempDir('ecos-resources-')
    const archive = await createPdkArchive(root)
    const registryPath = join(root, 'registry.json')
    const commandRunner = vi.fn(async () => undefined)
    await writeFile(
      registryPath,
      JSON.stringify({
        schema_version: 2,
        tools: [],
        pdks: [
          {
            id: 'ics55',
            display_name: 'ICsprout 55nm PDK',
            versions: [
              {
                version: '2.0.0',
                platforms: {
                  'all-platform': {
                    url: `file://${archive.path}`,
                    sha256: archive.sha256,
                    size: archive.size,
                    strip_prefix: pdkArchivePrefix,
                    supplemental_assets: [
                      {
                        path: '../outside.tar.bz2',
                        url: 'https://example.com/outside.tar.bz2',
                        sha256: 'a'.repeat(64),
                        size: 10,
                      },
                    ],
                    post_install: [{ command: ['make', 'unzip'], cwd: '.' }],
                  },
                },
              },
            ],
          },
        ],
      }),
      'utf8',
    )
    const service = new ResourceManagerService({
      registryUrl: `file://${registryPath}`,
      resourcesDir: join(root, 'state', 'resources'),
      toolsDir: join(root, 'data', 'tools'),
      pdksDir: join(root, 'data', 'pdks'),
      commandRunner,
      sha256Verifier: vi.fn(async () => true),
    })

    await expect(service.installResource('pdk:ics55', '2.0.0')).rejects.toThrow(
      'Invalid supplemental asset path: ../outside.tar.bz2',
    )
    expect(commandRunner).not.toHaveBeenCalled()
    await expect(readFile(join(root, 'outside.tar.bz2'))).rejects.toThrow(/ENOENT/)
  })

  it('rejects PDK supplemental asset size and checksum mismatches', async () => {
    const root = await createTempDir('ecos-resources-')
    const archive = await createPdkArchive(root)
    const payload = Buffer.from('supplemental payload')
    const cases = [
      {
        name: 'size',
        size: payload.byteLength + 1,
        sha256: createHash('sha256').update(payload).digest('hex'),
        error: 'size mismatch',
      },
      {
        name: 'sha',
        size: payload.byteLength,
        sha256: '0'.repeat(64),
        error: 'SHA256 verification failed',
      },
    ]

    for (const mismatch of cases) {
      const caseRoot = join(root, mismatch.name)
      const registryPath = join(caseRoot, 'registry.json')
      await mkdir(caseRoot, { recursive: true })
      await writeFile(
        registryPath,
        JSON.stringify({
          schema_version: 2,
          tools: [],
          pdks: [
            {
              id: 'ics55',
              display_name: 'ICsprout 55nm PDK',
              versions: [
                {
                  version: '2.0.0',
                  platforms: {
                    'all-platform': {
                      url: `file://${archive.path}`,
                      sha256: archive.sha256,
                      size: archive.size,
                      strip_prefix: pdkArchivePrefix,
                      supplemental_assets: [
                        {
                          path: 'locked.tar.bz2',
                          url: 'https://example.com/locked.tar.bz2',
                          sha256: mismatch.sha256,
                          size: mismatch.size,
                        },
                      ],
                      post_install: [{ command: ['make', 'unzip'], cwd: '.' }],
                    },
                  },
                },
              ],
            },
          ],
        }),
        'utf8',
      )
      const commandRunner = vi.fn(async () => undefined)
      const verifySha256 = vi.fn(async (path: string, expected: string) => {
        if (expected === archive.sha256) return true
        return (
          createHash('sha256')
            .update(await readFile(path))
            .digest('hex') === expected
        )
      })
      const service = new ResourceManagerService({
        registryUrl: `file://${registryPath}`,
        resourcesDir: join(caseRoot, 'state', 'resources'),
        toolsDir: join(caseRoot, 'data', 'tools'),
        pdksDir: join(caseRoot, 'data', 'pdks'),
        commandRunner,
        fetchImpl: vi.fn(async () => new Response(payload)) as typeof fetch,
        sha256Verifier: verifySha256,
      })

      await expect(service.installResource('pdk:ics55', '2.0.0')).rejects.toThrow(
        mismatch.error,
      )
      expect(commandRunner).not.toHaveBeenCalled()
    }
  })

  it('pre-downloads PDK release assets before running Makefile post-install steps', async () => {
    const root = await createTempDir('ecos-resources-')
    const archive = await createPdkArchive(root, {
      makefileContent: [
        'RELEASE_FILE_LIB := ics55_mock_liberty.tar.bz2 \\',
        '                    ics55_mock_gds.tar.bz2',
        'RELEASE_FILE := $(RELEASE_FILE_LIB)',
        '',
        'unzip:',
        '\t@echo unzip',
        '',
      ].join('\n'),
    })
    const archiveBytes = await readFile(archive.path)
    const registryPath = join(root, 'registry.json')
    const archiveUrl =
      'https://github.com/openecos-projects/icsprout55-pdk/archive/refs/tags/v2-2026.10.28.tar.gz'
    const fetchedUrls: string[] = []
    const fetchImpl = vi.fn(async (url: string | URL | Request) => {
      const requestUrl = String(url)
      fetchedUrls.push(requestUrl)
      if (requestUrl === archiveUrl) {
        return new Response(archiveBytes)
      }
      return new Response(new TextEncoder().encode(`payload for ${requestUrl}`))
    })
    const postInstallRunner = vi.fn(
      async (_command: string, _args: string[], options?: { cwd?: string }) => {
        const cwd = options?.cwd ?? root
        await expect(
          readFile(join(cwd, 'ics55_mock_liberty.tar.bz2'), 'utf8'),
        ).resolves.toContain('payload for')
        await expect(
          readFile(join(cwd, 'ics55_mock_gds.tar.bz2'), 'utf8'),
        ).resolves.toContain('payload for')
      },
    )
    await writeFile(
      registryPath,
      JSON.stringify({
        schema_version: 2,
        tools: [],
        pdks: [
          {
            id: 'ics55',
            display_name: 'ICsprout 55nm PDK',
            versions: [
              {
                version: '2.0.0',
                platforms: {
                  'all-platform': {
                    url: archiveUrl,
                    sha256: 'fixture-pdk-sha',
                    size: archiveBytes.byteLength,
                    strip_prefix: pdkArchivePrefix,
                    post_install: [
                      {
                        command: ['make', 'unzip'],
                        cwd: '.',
                      },
                    ],
                  },
                },
              },
            ],
          },
        ],
      }),
      'utf8',
    )
    const service = new ResourceManagerService({
      registryUrl: `file://${registryPath}`,
      ...testResourceDirs(root),
      commandRunner: postInstallRunner,
      fetchImpl: fetchImpl as typeof fetch,
      sha256Verifier: vi.fn(async () => true),
    })

    const { resources } = await service.listResources()
    expect(resources.find((resource) => resource.id === 'pdk:ics55')).toMatchObject({
      size: archiveBytes.byteLength,
      size_partial: true,
      available_version_sizes: { '2.0.0': archiveBytes.byteLength },
      partial_size_versions: ['2.0.0'],
    })

    await service.installResource('pdk:ics55', '2.0.0')

    expect(fetchedUrls).toEqual(
      expect.arrayContaining([
        archiveUrl,
        'https://github.com/openecos-projects/icsprout55-pdk/releases/download/v2-2026.10.28/ics55_mock_liberty.tar.bz2',
        'https://github.com/openecos-projects/icsprout55-pdk/releases/download/v2-2026.10.28/ics55_mock_gds.tar.bz2',
      ]),
    )
    expect(postInstallRunner).toHaveBeenCalledTimes(1)
  })

  it('keeps post-install command failures concise when commands emit large output', async () => {
    const root = await createTempDir('ecos-resources-')
    const archive = await createPdkArchive(root)
    const registryPath = join(root, 'registry.json')
    await writeFile(
      registryPath,
      JSON.stringify({
        schema_version: 2,
        tools: [],
        pdks: [
          {
            id: 'ics55',
            display_name: 'ICsprout 55nm PDK',
            versions: [
              {
                version: '2.0.0',
                platforms: {
                  'all-platform': {
                    url: `file://${archive.path}`,
                    sha256: archive.sha256,
                    size: archive.size,
                    strip_prefix: pdkArchivePrefix,
                    post_install: [
                      {
                        command: [
                          process.execPath,
                          '-e',
                          "process.stderr.write('x'.repeat(12000)); process.exit(7)",
                        ],
                        cwd: '.',
                      },
                    ],
                  },
                },
              },
            ],
          },
        ],
      }),
      'utf8',
    )
    const service = new ResourceManagerService({
      registryUrl: `file://${registryPath}`,
      resourcesDir: join(root, 'state', 'resources'),
      toolsDir: join(root, 'data', 'tools'),
      pdksDir: join(root, 'data', 'pdks'),
      sha256Verifier: vi.fn(async () => true),
    })

    try {
      await service.installResource('pdk:ics55', '2.0.0')
      throw new Error('Expected post-install command to fail')
    } catch (error) {
      expect(error).toEqual(
        expect.objectContaining({
          message: expect.stringMatching(/failed with exit code 7/),
        }),
      )
      expect(error).toEqual(
        expect.objectContaining({
          message: expect.not.stringMatching(/x{10000}/),
        }),
      )
      expect(error).toEqual(
        expect.objectContaining({
          message: expect.not.stringMatching(/x{3000}/),
        }),
      )
    }
  })

  it('keeps the previous PDK when replacement post-install fails', async () => {
    const root = await createTempDir('ecos-resources-')
    const archive = await createPdkArchive(root)
    const registryPath = join(root, 'registry.json')
    const resourcesDir = join(root, 'state', 'resources')
    const pdksDir = join(root, 'data', 'pdks')
    const destination = join(pdksDir, 'ics55', '2.0.0')
    await mkdir(destination, { recursive: true })
    await writeFile(join(destination, 'previous-version.txt'), 'keep me\n', 'utf8')
    await mkdir(resourcesDir, { recursive: true })
    await writeFile(
      join(resourcesDir, 'manifest.json'),
      JSON.stringify({
        schema_version: 1,
        installed: {
          'pdk:ics55': {
            type: 'pdk',
            id: 'ics55',
            name: 'ics55',
            pdk_id: 'ics55',
            version: '2.0.0',
            sha256: 'old-sha',
            source: 'registry',
            source_url: 'https://example.com/old.tar.gz',
            canonical_path: destination,
            path: destination,
            detected_files: ['previous-version.txt'],
            imported_at: '2026-07-01T00:00:00Z',
            active: true,
            managed: true,
            health: 'ok',
          },
        },
      }),
      'utf8',
    )
    await writeFile(
      registryPath,
      JSON.stringify({
        schema_version: 2,
        tools: [],
        pdks: [
          {
            id: 'ics55',
            display_name: 'ICsprout 55nm PDK',
            versions: [
              {
                version: '2.0.0',
                platforms: {
                  'all-platform': {
                    url: `file://${archive.path}`,
                    sha256: archive.sha256,
                    size: archive.size,
                    strip_prefix: pdkArchivePrefix,
                    post_install: [{ command: ['false'], cwd: '.' }],
                  },
                },
              },
            ],
          },
        ],
      }),
      'utf8',
    )

    const service = new ResourceManagerService({
      registryUrl: `file://${registryPath}`,
      resourcesDir,
      toolsDir: join(root, 'data', 'tools'),
      pdksDir,
      commandRunner: vi.fn(async () => {
        throw new Error('post-install failed')
      }),
      sha256Verifier: vi.fn(async () => true),
    })

    await expect(service.updateResource('pdk:ics55')).rejects.toThrow(
      'post-install failed',
    )
    await expect(
      readFile(join(destination, 'previous-version.txt'), 'utf8'),
    ).resolves.toBe('keep me\n')
    const inventory = JSON.parse(
      await readFile(join(resourcesDir, 'pdk-inventory.json'), 'utf8'),
    ) as { installations: Array<{ id: string; version: string }> }
    expect(inventory.installations).toContainEqual(
      expect.objectContaining({
        id: 'pdk:ics55:managed:2.0.0',
        version: '2.0.0',
      }),
    )
  })

  it('fails closed without overwriting an invalid resource manifest', async () => {
    const root = await createTempDir('ecos-resources-')
    const registryPath = join(root, 'registry.json')
    const resourcesDir = join(root, 'state', 'resources')
    const manifestPath = join(resourcesDir, 'manifest.json')
    await mkdir(resourcesDir, { recursive: true })
    await writeFile(manifestPath, '{not-json\n', 'utf8')
    await writeFile(
      registryPath,
      JSON.stringify({ schema_version: 2, tools: [], pdks: [] }),
      'utf8',
    )
    const service = new ResourceManagerService({
      registryUrl: `file://${registryPath}`,
      resourcesDir,
      toolsDir: join(root, 'data', 'tools'),
      pdksDir: join(root, 'data', 'pdks'),
    })

    await expect(service.listResources()).rejects.toThrow(
      'Legacy resource manifest is invalid and was left unchanged',
    )
    await expect(readFile(manifestPath, 'utf8')).resolves.toBe('{not-json\n')
  })

  it('keeps same-name local PDK instances separate and deduplicates realpaths', async () => {
    const root = await createTempDir('ecos-resources-')
    const first = join(root, 'local-a', 'ics55')
    const second = join(root, 'local-b', 'ics55')
    await mkdir(join(first, 'IP'), { recursive: true })
    await mkdir(join(first, 'prtech'), { recursive: true })
    await mkdir(join(second, 'IP'), { recursive: true })
    await mkdir(join(second, 'prtech'), { recursive: true })
    // getResource also loads registry metadata. Keep this local inventory test offline.
    const registryPath = join(root, 'registry.json')
    await writeIcs55Registry(registryPath, {
      url: 'https://example.invalid/ics55.tar',
      sha256: 'a'.repeat(64),
      size: 20,
    })
    const service = new ResourceManagerService({
      ...testResourceDirs(root),
      registryUrl: 'file://' + registryPath,
    })

    const firstResource = await service.importPdkPath(first)
    const duplicate = await service.importPdkPath(first)
    const secondResource = await service.importPdkPath(second)

    expect(duplicate.id).toBe(firstResource.id)
    expect(secondResource.id).not.toBe(firstResource.id)
    await expect(service.getResource(firstResource.id)).resolves.toMatchObject({
      active: false,
    })
    await expect(service.getResource(secondResource.id)).resolves.toMatchObject({
      active: false,
    })
  })

  it('revalidates an existing local PDK when it is imported again', async () => {
    const root = await createTempDir('ecos-resources-')
    const pdkRoot = join(root, 'local', 'ics55')
    await mkdir(join(pdkRoot, 'IP'), { recursive: true })
    await mkdir(join(pdkRoot, 'prtech'), { recursive: true })
    const service = new ResourceManagerService(testResourceDirs(root))

    const first = await service.importPdkPath(pdkRoot)
    expect(first.status).toBe('invalid')

    const second = await service.importPdkPath(pdkRoot)
    expect(second.status).toBe('invalid')
    expect(second.health).toMatchObject({
      detected_file_groups: { directories: expect.arrayContaining(['IP', 'prtech']) },
    })
  })

  it('deduplicates PDK records by real path without rescanning on listing', async () => {
    const root = await createTempDir('ecos-resources-')
    const dirs = testResourceDirs(root)
    const pdkRoot = join(root, 'local', 'ics55')
    const pdkLink = join(root, 'local', 'ics55-link')
    await mkdir(join(pdkRoot, 'IP'), { recursive: true })
    await mkdir(join(pdkRoot, 'prtech'), { recursive: true })
    await symlink(pdkRoot, pdkLink)
    await mkdir(dirs.resourcesDir, { recursive: true })

    const entry = {
      type: 'pdk',
      id: 'ics55',
      name: 'ics55',
      pdk_id: 'ics55',
      version: '',
      sha256: '',
      source: 'local',
      source_url: '',
      canonical_path: pdkLink,
      path: pdkLink,
      detected_files: [],
      detected_file_groups: { directories: [], files: [] },
      imported_at: '2026-08-21T00:00:00.000Z',
      active: true,
      managed: false,
      health: 'ok',
    }
    await writeFile(
      join(dirs.resourcesDir, 'manifest.json'),
      JSON.stringify({
        schema_version: 3,
        resources_dir: dirs.resourcesDir,
        tools_dir: dirs.toolsDir,
        pdks_dir: dirs.pdksDir,
        installed: {
          'pdk:ics55': entry,
          'pdk:ics55:local:duplicate': {
            ...entry,
            canonical_path: pdkLink,
            path: pdkLink,
            active: false,
            managed: true,
          },
        },
        pdk_references: [
          {
            project_path: '/tmp/project',
            pdk_root: pdkRoot,
            resource_id: 'pdk:ics55',
          },
        ],
      }),
      'utf8',
    )

    const service = new ResourceManagerService({
      ...dirs,
      fetchImpl: vi.fn(
        async () =>
          new Response(JSON.stringify({ schema_version: 2, tools: [], pdks: [] })),
      ),
    })

    const result = await service.listResources()
    const pdks = result.resources.filter(
      (resource) => resource.type === 'pdk' && resource.path !== null,
    )

    expect(pdks).toHaveLength(1)
    await expect(service.getResource('pdk:ics55')).resolves.toMatchObject({
      id: 'pdk:ics55',
      path: pdkRoot,
      status: 'invalid',
    })
    const inventory = JSON.parse(
      await readFile(join(dirs.resourcesDir, 'pdk-inventory.json'), 'utf8'),
    ) as { bindings: Array<{ installationId: string }>; installations: unknown[] }
    expect(inventory.installations).toHaveLength(1)
    expect(inventory.bindings[0]?.installationId).toBe('pdk:ics55')
  })

  it('serializes listing normalization with concurrent PDK imports', async () => {
    const root = await createTempDir('ecos-resources-')
    const dirs = testResourceDirs(root)
    const existingRoot = join(root, 'local', 'existing')
    const existingLink = join(root, 'local', 'existing-link')
    const importedRoot = join(root, 'local', 'imported')
    await mkdir(join(existingRoot, 'IP'), { recursive: true })
    await mkdir(join(existingRoot, 'prtech'), { recursive: true })
    await symlink(existingRoot, existingLink)
    await mkdir(join(importedRoot, 'IP'), { recursive: true })
    await mkdir(join(importedRoot, 'prtech'), { recursive: true })
    await mkdir(dirs.resourcesDir, { recursive: true })

    await writeFile(
      join(dirs.resourcesDir, 'manifest.json'),
      JSON.stringify({
        schema_version: 3,
        resources_dir: dirs.resourcesDir,
        tools_dir: dirs.toolsDir,
        pdks_dir: dirs.pdksDir,
        mpcs_dir: join(root, 'data', 'mpcs'),
        installed: {
          'pdk:ics55:local:existing': {
            type: 'pdk',
            id: 'ics55',
            name: 'ics55',
            pdk_id: 'ics55',
            version: '',
            sha256: '',
            source: 'local',
            source_url: '',
            canonical_path: existingLink,
            path: existingLink,
            detected_files: [],
            detected_file_groups: { directories: [], files: [] },
            imported_at: '2026-08-21T00:00:00.000Z',
            active: true,
            managed: false,
            health: 'ok',
          },
        },
        pdk_references: [],
      }),
      'utf8',
    )

    const service = new ResourceManagerService({
      ...dirs,
      fetchImpl: vi.fn(
        async () =>
          new Response(JSON.stringify({ schema_version: 2, tools: [], pdks: [] })),
      ),
    })

    await Promise.all([service.listResources(), service.importPdkPath(importedRoot)])

    const inventory = JSON.parse(
      await readFile(join(dirs.resourcesDir, 'pdk-inventory.json'), 'utf8'),
    ) as { installations: Array<{ root: string }> }
    expect(inventory.installations.map((entry) => entry.root)).toEqual(
      expect.arrayContaining([existingRoot, importedRoot]),
    )
  })

  it('preserves concurrent tool imports while removing legacy PDK data', async () => {
    const root = await createTempDir('ecos-resources-')
    const dirs = testResourceDirs(root)
    const registryPath = join(root, 'registry.json')
    const localYosys = join(root, 'local', 'yosys')
    const pdkRoot = join(root, 'local', 'ics55')
    await createLocalYosysRoot(localYosys)
    await mkdir(pdkRoot, { recursive: true })
    await writeYosysRegistry(registryPath)
    await writeTestManifest(root, {
      'pdk:ics55': {
        type: 'pdk',
        id: 'ics55',
        pdk_id: 'ics55',
        version: '',
        canonical_path: pdkRoot,
        path: pdkRoot,
        active: true,
        managed: false,
      },
    })
    const service = new ResourceManagerService({
      ...dirs,
      registryUrl: `file://${registryPath}`,
    })

    await Promise.all([
      service.listResources(),
      service.importLocalPath('tool:yosys', localYosys),
    ])

    const manifest = JSON.parse(
      await readFile(join(dirs.resourcesDir, 'manifest.json'), 'utf8'),
    ) as { installed: Record<string, unknown> }
    expect(manifest.installed['tool:yosys']).toBeDefined()
    expect(manifest.installed['pdk:ics55']).toBeUndefined()
  })

  it('migrates a legacy managed PDK parent path to its installed version directory', async () => {
    const root = await createTempDir('ecos-resources-')
    const dirs = testResourceDirs(root)
    const versionRoot = join(dirs.pdksDir, 'ics55', '2.0.0')
    await mkdir(join(versionRoot, 'IP'), { recursive: true })
    await mkdir(join(versionRoot, 'prtech'), { recursive: true })
    await writeTestManifest(root, {
      'pdk:ics55': {
        type: 'pdk',
        id: 'ics55',
        pdk_id: 'ics55',
        version: '2.0.0',
        canonical_path: join(dirs.pdksDir, 'ics55'),
        path: join(dirs.pdksDir, 'ics55'),
        detected_files: [],
        detected_file_groups: { directories: [], files: [] },
        active: true,
        managed: true,
        health: 'ok',
      },
    })
    const service = new ResourceManagerService({
      ...dirs,
      fetchImpl: vi.fn(async () => {
        throw new Error('offline')
      }),
    })

    await expect(service.getResource('pdk:ics55')).resolves.toMatchObject({
      id: 'pdk:ics55',
      path: versionRoot,
    })
  })

  it('marks a legacy managed PDK missing when its version directory is absent', async () => {
    const root = await createTempDir('ecos-resources-')
    const dirs = testResourceDirs(root)
    await writeTestManifest(root, {
      'pdk:ics55': {
        type: 'pdk',
        id: 'ics55',
        pdk_id: 'ics55',
        version: '2.0.0',
        canonical_path: join(dirs.pdksDir, 'ics55'),
        path: join(dirs.pdksDir, 'ics55'),
        detected_files: [],
        detected_file_groups: { directories: [], files: [] },
        active: true,
        managed: true,
        health: 'ok',
      },
    })
    const service = new ResourceManagerService({
      ...dirs,
      fetchImpl: vi.fn(async () => {
        throw new Error('offline')
      }),
    })

    await expect(service.getResource('pdk:ics55')).resolves.toMatchObject({
      id: 'pdk:ics55',
      path: join(dirs.pdksDir, 'ics55', '2.0.0'),
      status: 'missing',
    })
  })

  it('revalidates local PDK entries while migrating the manifest', async () => {
    const root = await createTempDir('ecos-resources-')
    const dirs = testResourceDirs(root)
    const pdkRoot = join(root, 'local', 'ics55')
    await mkdir(join(pdkRoot, 'IP'), { recursive: true })
    await mkdir(join(pdkRoot, 'prtech'), { recursive: true })
    await writeTestManifest(root, {
      'pdk:ics55': {
        type: 'pdk',
        id: 'ics55',
        pdk_id: 'ics55',
        version: '',
        canonical_path: pdkRoot,
        path: pdkRoot,
        detected_files: [],
        detected_file_groups: { directories: [], files: [] },
        active: true,
        managed: false,
        health: 'ok',
      },
    })
    const service = new ResourceManagerService({
      ...dirs,
      fetchImpl: vi.fn(async () => {
        throw new Error('offline')
      }),
    })

    await expect(service.getResource('pdk:ics55')).resolves.toMatchObject({
      status: 'invalid',
      active: false,
    })
  })

  it('uninstalls a managed PDK and leaves its project available for rebinding', async () => {
    const root = await createTempDir('ecos-resources-')
    const dirs = testResourceDirs(root)
    const pdkRoot = join(dirs.pdksDir, 'ics55', '2.0.0')
    const projectRoot = join(root, 'projects', 'demo')
    await mkdir(pdkRoot, { recursive: true })
    await mkdir(projectRoot, { recursive: true })
    await writeTestManifest(root, {
      'pdk:ics55:managed:2.0.0': {
        type: 'pdk',
        id: 'ics55',
        pdk_id: 'ics55',
        version: '2.0.0',
        canonical_path: pdkRoot,
        path: pdkRoot,
        detected_files: [],
        detected_file_groups: { directories: [], files: [] },
        active: true,
        managed: true,
        health: 'invalid',
      },
    })
    const service = new ResourceManagerService(dirs)
    await expect(
      service.uninstallResource('pdk:ics55:managed:2.0.0'),
    ).resolves.toMatchObject({ status: 'uninstalled' })
    await expect(stat(projectRoot)).resolves.toMatchObject({})
  })
})

describe('ResourceManagerService external bundle download', () => {
  const ecc9t = `#!/bin/sh
[ "$*" = "version --json" ] || exit 1
echo '${JSON.stringify({
    schema_version: 2,
    version: '0.1.0-alpha.11',
    commit: 'custom-9t',
    cli_protocol_version: 2,
    workspace_schema_version: 3,
    pdk_schema: 'ics55-v2',
    supported_pdk_profiles: ['ics55-9t-lite', 'ics55-9t-standard', 'ics55-9t-full'],
  })}'
`

  async function createEccBundleArchive(
    root: string,
    script = ecc9t,
  ): Promise<{ path: string; sha256: string; size: number }> {
    const sourceRoot = join(root, 'ecc-source')
    const bundleDir = join(sourceRoot, 'ecc-bundle-0.1.0-alpha.11')
    await mkdir(join(bundleDir, 'bin'), { recursive: true })
    await mkdir(join(bundleDir, '_internal', 'ecc_tools_bin'), { recursive: true })
    await writeFile(join(bundleDir, 'bin', 'ecc'), script, 'utf8')
    await chmod(join(bundleDir, 'bin', 'ecc'), 0o755)
    await writeFile(
      join(bundleDir, '_internal', 'ecc_tools_bin', 'lib.txt'),
      'library\n',
      'utf8',
    )
    const archive = join(root, 'ecc-bundle.tar')
    await runFixtureCommand('tar', [
      '-cf',
      archive,
      '-C',
      sourceRoot,
      'ecc-bundle-0.1.0-alpha.11',
    ])
    const archiveBytes = await readFile(archive)
    return {
      path: archive,
      sha256: createHash('sha256').update(archiveBytes).digest('hex'),
      size: archiveBytes.byteLength,
    }
  }

  function createDownloadService(
    root: string,
    archive: { path: string; sha256: string; size: number },
    registryOverrides: Record<string, unknown> = {},
    onArchiveFetch?: () => Promise<void>,
  ): ResourceManagerService {
    const registry = {
      schema_version: 2,
      tools: [
        {
          name: 'ecc',
          display_name: 'ECC',
          description: 'ECC runtime bundle',
          category: 'runtime',
          homepage: '',
          versions: [
            {
              version: '0.1.0-alpha.11',
              platforms: {
                'all-platform': {
                  url: 'https://example.com/ecc-bundle.tar',
                  sha256: archive.sha256,
                  size: archive.size,
                  strip_prefix: 'ecc-bundle-0.1.0-alpha.11',
                  ...registryOverrides,
                },
              },
            },
          ],
        },
      ],
      pdks: [],
    }
    return new ResourceManagerService({
      cacheDir: join(root, 'cache'),
      registryUrl: 'https://registry.example/tool-registry.json',
      fetchImpl: vi.fn(async (url: string | URL | Request) => {
        if (String(url).startsWith('https://registry.example/')) {
          return new Response(JSON.stringify(registry))
        }
        await onArchiveFetch?.()
        return new Response(await readFile(archive.path))
      }),
      resourcesDir: join(root, 'state', 'resources'),
      toolsDir: join(root, 'data', 'tools'),
      pdksDir: join(root, 'data', 'pdks'),
    })
  }

  it('rejects an incompatible ECC before registering a tool or replacing an import', async () => {
    const root = await createTempDir('ecos-resources-')
    const legacy = '#!/bin/sh\necho \'{"version":"0.1.0-alpha.11"}\'\n'
    const archive = await createEccBundleArchive(root, legacy)
    const service = createDownloadService(root, archive)
    const custom = join(root, 'custom')
    await mkdir(join(custom, 'bin'), { recursive: true })
    await writeFile(join(custom, 'bin/ecc'), ecc9t, { mode: 0o755 })
    await service.importLocalPath('tool:ecc', custom)
    await expect(service.installResource('tool:ecc')).rejects.toThrow(/ICS55 9T/)
    await expect(
      service.importLocalPath(
        'tool:ecc',
        join(root, 'ecc-source/ecc-bundle-0.1.0-alpha.11'),
      ),
    ).rejects.toThrow(/ICS55 9T/)
    const environment = () =>
      service.createRuntimeEnv({ PATH: '/bin' }, { platform: 'linux' })
    expect((await environment()).PATH).toContain(join(custom, 'bin'))
    await writeFile(join(custom, 'bin/ecc'), legacy)
    expect((await environment()).PATH).toBe('/bin')
    await expect(service.getResource('tool:ecc')).resolves.toMatchObject({
      status: 'invalid',
    })
  })

  it('keeps unverified ECC receipts out of PATH without executing them at startup', async () => {
    const root = await createTempDir('ecos-resources-')
    const archive = await createEccBundleArchive(root)
    await createDownloadService(root, archive).installResource('tool:ecc')
    const file = join(root, 'state/resources/manifest.json')
    const manifest = JSON.parse(await readFile(file, 'utf8'))
    const tool = manifest.installed['tool:ecc']
    delete tool.ecc9tSha256
    await writeFile(file, JSON.stringify(manifest))
    await writeFile(join(tool.path, tool.executable), `#!/bin/sh\ntouch '${root}/ran'\n`)
    const service = createDownloadService(root, archive)
    await expect(service.getResource('tool:ecc')).resolves.toMatchObject({
      status: 'invalid',
    })
    expect(
      (await service.createRuntimeEnv({ PATH: '/bin' }, { platform: 'linux' })).PATH,
    ).toBe('/bin')
    await expect(stat(join(root, 'ran'))).rejects.toThrow(/ENOENT/)
  })

  it('downloads and extracts a registry asset into an arbitrary directory', async () => {
    const root = await createTempDir('ecos-resources-')
    const archive = await createEccBundleArchive(root)
    const service = createDownloadService(root, archive)
    const destinationDir = join(root, 'bundle-home', 'binaries-root')
    const events: Array<Record<string, unknown>> = []

    const result = await service.downloadRegistryAssetToDirectory({
      resourceId: 'tool:ecc',
      version: '0.1.0-alpha.11',
      destinationDir,
      listener: (event) => events.push({ ...event }),
    })

    expect(result).toEqual({
      version: '0.1.0-alpha.11',
      sha256: archive.sha256,
      size: archive.size,
    })
    await expect(readFile(join(destinationDir, 'bin', 'ecc'), 'utf8')).resolves.toBe(
      ecc9t,
    )
    await expect(
      readFile(join(destinationDir, '_internal', 'ecc_tools_bin', 'lib.txt'), 'utf8'),
    ).resolves.toBe('library\n')
    expect(events.map((event) => event.phase)).toContain('downloading')
    expect(events.at(-1)).toMatchObject({ phase: 'done', progress: 1 })
    // No manifest is written for external downloads.
    await expect(stat(join(root, 'state', 'resources', 'manifest.json'))).rejects.toThrow(
      /ENOENT/,
    )
  })

  function createMirrorDownloadService(
    root: string,
    archive: { path: string; sha256: string; size: number },
    fetchedUrls: string[],
    onFetchAsset?: (url: string) => Promise<void>,
    variant?: boolean,
  ): ResourceManagerService {
    const primaryUrl = 'https://example.com/ecc-bundle.tar'
    const mirrorUrl = 'https://mirror.example/ecc-bundle.tar'
    const registry = {
      schema_version: 2,
      tools: [
        {
          name: 'ecc',
          display_name: 'ECC',
          description: 'ECC runtime bundle',
          category: 'runtime',
          homepage: '',
          versions: [
            {
              version: '0.1.0-alpha.11',
              platforms: {
                'all-platform': {
                  url: primaryUrl,
                  cnb_url: mirrorUrl,
                  sha256: archive.sha256,
                  size: archive.size,
                  strip_prefix: 'ecc-bundle-0.1.0-alpha.11',
                  ...(variant
                    ? {
                        sha256: 'b'.repeat(64),
                        size: 12,
                        strip_prefix: 'github-only',
                        cnb_sha256: archive.sha256,
                        cnb_size: archive.size,
                        cnb_strip_prefix: 'ecc-bundle-0.1.0-alpha.11',
                      }
                    : {}),
                },
              },
            },
          ],
        },
      ],
      pdks: [],
    }
    return new ResourceManagerService({
      cacheDir: join(root, 'cache'),
      registryUrl: 'https://registry.example/tool-registry.json',
      fetchImpl: vi.fn(async (url: string | URL | Request) => {
        const text = String(url)
        if (text.startsWith('https://registry.example/')) {
          return new Response(JSON.stringify(registry))
        }
        if (!fetchedUrls.includes(text)) fetchedUrls.push(text)
        await onFetchAsset?.(text)
        if (text === mirrorUrl) return new Response(await readFile(archive.path))
        if (variant) return new Response('<html>bad!!!')
        return new Response(null, { status: 404 })
      }),
      resourcesDir: join(root, 'state', 'resources'),
      toolsDir: join(root, 'data', 'tools'),
      pdksDir: join(root, 'data', 'pdks'),
    })
  }

  it('retries a 200 HTML body with CNB-specific SHA, size and prefix and reports its identity', async () => {
    const root = await createTempDir('ecos-cnb-')
    const archive = await createEccBundleArchive(root)
    const urls: string[] = []
    const service = createMirrorDownloadService(root, archive, urls, undefined, true)
    const destinationDir = join(root, 'out')
    const result = await service.downloadRegistryAssetToDirectory({
      resourceId: 'tool:ecc',
      version: '0.1.0-alpha.11',
      destinationDir,
    })
    expect(urls).toEqual([
      'https://example.com/ecc-bundle.tar',
      'https://mirror.example/ecc-bundle.tar',
    ])
    expect(result).toMatchObject({ sha256: archive.sha256, size: archive.size })
    expect(await readFile(join(destinationDir, 'bin/ecc'), 'utf8')).toContain('#!/bin/sh')
  })

  it('runs a queued CNB retry independently after an active GitHub-only install fails', async () => {
    const root = await createTempDir('ecos-resources-')
    const archive = await createEccBundleArchive(root)
    const fetchedUrls: string[] = []
    const primaryStarted = deferred()
    const releasePrimary = deferred()
    const retryQueued = deferred()
    const service = createMirrorDownloadService(
      root,
      archive,
      fetchedUrls,
      async (url) => {
        if (url === 'https://example.com/ecc-bundle.tar') {
          primaryStarted.resolve()
          await releasePrimary.promise
        }
      },
    )
    await expect(service.getResource('tool:ecc')).resolves.toMatchObject({
      has_mirror: true,
    })
    const first = service.installResource('tool:ecc', undefined, undefined, 'github')
    const firstResult = first.catch((error: unknown) => error)
    await primaryStarted.promise
    const retry = service.installResource(
      'tool:ecc',
      undefined,
      (event) => {
        if (event.phase === 'waiting_for_active_job') retryQueued.resolve()
      },
      'cnb',
    )
    await retryQueued.promise
    expect(fetchedUrls).toEqual(['https://example.com/ecc-bundle.tar'])
    releasePrimary.resolve()
    await expect(firstResult).resolves.toMatchObject({
      message: expect.stringMatching(/404/),
    })
    await expect(retry).resolves.toMatchObject({ resource_id: 'tool:ecc' })
    expect(fetchedUrls).toEqual([
      'https://example.com/ecc-bundle.tar',
      'https://mirror.example/ecc-bundle.tar',
    ])
  })

  it('falls back to the mirror URL when a tool archive download fails', async () => {
    const root = await createTempDir('ecos-resources-')
    const archive = await createEccBundleArchive(root)
    const fetchedUrls: string[] = []
    const service = createMirrorDownloadService(root, archive, fetchedUrls)

    await service.installResource('tool:ecc', '0.1.0-alpha.11')

    expect(fetchedUrls).toEqual([
      'https://example.com/ecc-bundle.tar',
      'https://mirror.example/ecc-bundle.tar',
    ])
    await expect(
      readFile(join(root, 'data/tools/ecc/0.1.0-alpha.11/bin/ecc'), 'utf8'),
    ).resolves.toBe(ecc9t)
  })

  it('persists GitHub-only mode and lets an individual install retry with CNB', async () => {
    const root = await createTempDir('ecos-resources-')
    const archive = await createEccBundleArchive(root)
    const fetchedUrls: string[] = []
    const service = createMirrorDownloadService(root, archive, fetchedUrls)
    await expect(service.getMirrorPreference()).resolves.toBe('auto')
    await expect(service.setMirrorPreference('github')).resolves.toBe('github')

    const restarted = createMirrorDownloadService(root, archive, fetchedUrls)
    await expect(restarted.getMirrorPreference()).resolves.toBe('github')
    await expect(restarted.installResource('tool:ecc')).rejects.toThrow(/404/)
    expect(fetchedUrls).toEqual(['https://example.com/ecc-bundle.tar'])

    fetchedUrls.length = 0
    await restarted.installResource('tool:ecc', undefined, undefined, 'cnb')
    expect(fetchedUrls).toEqual(['https://mirror.example/ecc-bundle.tar'])
    await expect(restarted.getMirrorPreference()).resolves.toBe('github')
  })

  it('prefers CNB from the persisted preference for pinned bundle downloads', async () => {
    const root = await createTempDir('ecos-resources-')
    const archive = await createEccBundleArchive(root)
    const fetchedUrls: string[] = []
    const service = createMirrorDownloadService(root, archive, fetchedUrls)
    await service.setMirrorPreference('cnb')
    await service.downloadRegistryAssetToDirectory({
      resourceId: 'tool:ecc',
      version: '0.1.0-alpha.11',
      destinationDir: join(root, 'binaries-root'),
    })
    expect(fetchedUrls).toEqual(['https://mirror.example/ecc-bundle.tar'])
  })

  it('falls back to the mirror URL for external bundle downloads', async () => {
    const root = await createTempDir('ecos-resources-')
    const archive = await createEccBundleArchive(root)
    const fetchedUrls: string[] = []
    const service = createMirrorDownloadService(root, archive, fetchedUrls)
    const destinationDir = join(root, 'bundle-home', 'binaries-root')

    await service.downloadRegistryAssetToDirectory({
      resourceId: 'tool:ecc',
      version: '0.1.0-alpha.11',
      destinationDir,
    })

    expect(fetchedUrls).toEqual([
      'https://example.com/ecc-bundle.tar',
      'https://mirror.example/ecc-bundle.tar',
    ])
    await expect(readFile(join(destinationDir, 'bin', 'ecc'), 'utf8')).resolves.toBe(
      ecc9t,
    )
  })

  it('fails on a sha256 mismatch and leaves no extracted content', async () => {
    const root = await createTempDir('ecos-resources-')
    const archive = await createEccBundleArchive(root)
    const service = createDownloadService(root, archive, {
      sha256: 'b'.repeat(64),
    })
    const destinationDir = join(root, 'bundle-home', 'binaries-root')

    await expect(
      service.downloadRegistryAssetToDirectory({
        resourceId: 'tool:ecc',
        version: '0.1.0-alpha.11',
        destinationDir,
      }),
    ).rejects.toThrow(/SHA256 verification failed/)
    await expect(stat(destinationDir)).rejects.toThrow(/ENOENT/)
  })

  it('reports the expected version when the registry lacks it', async () => {
    const root = await createTempDir('ecos-resources-')
    const archive = await createEccBundleArchive(root)
    const service = createDownloadService(root, archive)
    const destinationDir = join(root, 'bundle-home', 'binaries-root')

    await expect(
      service.downloadRegistryAssetToDirectory({
        resourceId: 'tool:ecc',
        version: '9.9.9-missing',
        destinationDir,
      }),
    ).rejects.toThrow(/Version 9\.9\.9-missing of tool 'ecc' not found in registry/)
  })

  it('notifies manifest change listeners on install and uninstall', async () => {
    const root = await createTempDir('ecos-resources-')
    const archive = await createEccBundleArchive(root)
    const service = createDownloadService(root, archive)
    const manifestChange = vi.fn()
    const unsubscribe = service.onManifestChanged(manifestChange)

    await service.installResource('tool:ecc')
    expect(manifestChange).toHaveBeenCalledTimes(1)

    await service.uninstallResource('tool:ecc')
    expect(manifestChange).toHaveBeenCalledTimes(2)

    unsubscribe()
    await service.installResource('tool:ecc')
    expect(manifestChange).toHaveBeenCalledTimes(2)
  })

  it('publishes a cancelled event when the download signal aborts', async () => {
    const root = await createTempDir('ecos-resources-')
    const archive = await createEccBundleArchive(root)
    const service = createDownloadService(root, archive)
    const events: Array<Record<string, unknown>> = []
    const controller = new AbortController()
    controller.abort()

    await expect(
      service.downloadRegistryAssetToDirectory({
        resourceId: 'tool:ecc',
        version: '0.1.0-alpha.11',
        destinationDir: join(root, 'bundle-home', 'binaries-root'),
        listener: (event) => events.push({ ...event }),
        signal: controller.signal,
      }),
    ).rejects.toThrow(/Cancelled download/)

    expect(events.at(-1)).toMatchObject({ phase: 'cancelled' })
  })

  it('serializes concurrent downloads so their staging never interleaves', async () => {
    const root = await createTempDir('ecos-resources-')
    const archive = await createEccBundleArchive(root)
    let inFlight = 0
    let maxInFlight = 0
    const service = createDownloadService(root, archive, {}, async () => {
      inFlight += 1
      maxInFlight = Math.max(maxInFlight, inFlight)
      await new Promise((resolve) => setTimeout(resolve, 20))
      inFlight -= 1
    })
    const destinations = [
      join(root, 'bundle-home', 'one'),
      join(root, 'bundle-home', 'two'),
    ]

    await Promise.all(
      destinations.map((destinationDir) =>
        service.downloadRegistryAssetToDirectory({
          resourceId: 'tool:ecc',
          version: '0.1.0-alpha.11',
          destinationDir,
        }),
      ),
    )

    expect(maxInFlight).toBe(1)
    for (const destinationDir of destinations) {
      await expect(readFile(join(destinationDir, 'bin', 'ecc'), 'utf8')).resolves.toBe(
        ecc9t,
      )
    }
    // No staging archives are left behind next to the destinations.
    const siblings = await readdir(dirname(destinations[0]))
    expect(siblings.filter((entry) => entry.includes('.archive-'))).toEqual([])
  })
})

it('resolves only active managed ecos-agent executables and keeps them off tool PATH', async () => {
  const root = await createTempDir('agent-runtime-')
  const toolsDir = join(root, 'tools')
  const path = join(toolsDir, 'ecos-agent', '0.1.0')
  await mkdir(path, { recursive: true })
  const command = join(path, 'ecos-agent')
  await writeFile(command, '#!/bin/sh\n', { mode: 0o755 })
  const service = new ResourceManagerService({ resourcesDir: root, toolsDir })
  const entry = {
    type: 'tool',
    name: 'ecos-agent',
    version: '0.1.0',
    path,
    executable: 'ecos-agent',
    managed: true,
    active: true,
  }
  for (const active of [true, false]) {
    await writeFile(
      join(root, 'manifest.json'),
      JSON.stringify({
        schema_version: 3,
        installed: { 'tool:ecos-agent': { ...entry, active } },
      }),
    )
    expect(await service.resolveAgentExecutable()).toBe(active ? command : null)
    const env = await service.createRuntimeEnv(
      { PATH: '/bin' },
      { platform: 'linux', designTool: 'backend' },
    )
    expect(env.PATH).toBe('/bin')
  }
})

it('reflects ecosup-managed tools and PDKs in resource listings and dependency resolution without exposing destructive actions', async () => {
  const root = await createTempDir('ecosup-resources-')
  const eccDir = join(root, 'trees', 'ecc')
  const yosysDir = join(root, 'trees', 'yosys')
  const agentDir = join(root, 'trees', 'ecos-agent')
  const placeoptDir = join(root, 'trees', 'ecc-placeopt')
  const pdkDir = join(root, 'views', 'ics55-9t')
  for (const dir of [eccDir, yosysDir, agentDir, placeoptDir, pdkDir]) {
    await mkdir(dir, { recursive: true })
  }
  const eccBin = join(eccDir, 'ecc')
  const agentBin = join(agentDir, 'ecos-agent')
  await writeFile(eccBin, '#!/bin/sh\n', { mode: 0o755 })
  await writeFile(agentBin, '#!/bin/sh\n', { mode: 0o755 })
  await writeFile(join(pdkDir, 'VERSION'), 'ics55-v2\n', 'utf8')

  const registry = {
    schema_version: 2,
    tools: [
      {
        name: 'ecc',
        display_name: 'ECOS Chip Compiler',
        description: 'Backend flow',
        category: 'backend',
        homepage: 'https://example.com/ecc',
        versions: [
          {
            version: '0.1.0-alpha.12',
            platforms: {
              'linux-x86_64': {
                url: 'https://example.com/ecc.tar.gz',
                sha256: 'a'.repeat(64),
                size: 500,
                packages: [],
                supplemental_assets: [],
                post_install: [],
              },
            },
            requires: ['tool:yosys', 'pdk:ics55'],
          },
        ],
      },
      {
        name: 'yosys',
        display_name: 'Yosys',
        description: 'Synthesis',
        category: 'synthesis',
        homepage: 'https://example.com/yosys',
        versions: [
          {
            version: '20260827',
            platforms: {
              'linux-x86_64': {
                url: 'https://example.com/yosys.tgz',
                sha256: 'b'.repeat(64),
                size: 700,
                packages: [],
                supplemental_assets: [],
                post_install: [],
              },
            },
            requires: [],
          },
        ],
      },
    ],
    pdks: [
      {
        id: 'ics55',
        display_name: 'ICsprout 55nm PDK',
        versions: [
          {
            version: '2.0.0',
            platforms: {
              'all-platform': {
                url: 'https://example.com/ics55.tar.gz',
                sha256: 'c'.repeat(64),
                size: 1000,
                packages: [],
                supplemental_assets: [],
                post_install: [],
              },
            },
            requires: [],
          },
        ],
      },
    ],
    mpcs: [],
  }

  const service = new ResourceManagerService({
    resourcesDir: join(root, 'state'),
    toolsDir: join(root, 'tools'),
    pdksDir: join(root, 'pdks'),
    mpcsDir: join(root, 'mpcs'),
    cacheDir: join(root, 'cache'),
    registryUrl: 'https://registry.test/registry.json',
    fetchImpl: async () =>
      new Response(JSON.stringify(registry), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    verifyIcs55Root: async () => ({ techLef: 'tech.lef', cellLefs: [], liberty: [] }),
  })

  const onChanged = vi.fn()
  service.onRegistryChanged(onChanged)

  service.setEcosupEnabled(true, { ECOS_HOME: root })
  expect(service.getStorageRoots()).toContain(join(root, 'cache'))
  expect(service.getSharedDataRoots()).toContain(join(root, 'data'))
  const before = (await service.listResources()).resources
  expect(before.some((item) => item.id === 'pdk:ics55')).toBe(false)
  expect(before.find((item) => item.id === 'tool:yosys')).toMatchObject({
    provider: 'ecosup',
    ecosup_suite: 'backend',
    actions: [],
  })
  for (const id of ['tool:ecc', 'tool:ecos-agent', 'pdk:ics55', 'pdk:ics55:managed:2']) {
    await expect(service.installResource(id)).rejects.toThrow('ecosup')
    await expect(service.updateResource(id)).rejects.toThrow('ecosup')
  }
  expect(before.find((item) => item.id === 'tool:ecc')).toMatchObject({
    status: 'available',
    missing_requires: ['tool:yosys', 'pdk:ics55'],
  })

  const importedPdk = await service.getPdkInventoryService().importInstallation({
    root: pdkDir,
    origin: { provider: 'ecosup', viewDigest: 'a'.repeat(64) },
    displayName: 'ICS55 9T standard',
    familyId: 'ics55',
    version: '2',
  })

  const runtime = {
    pdkRoot: importedPdk.root,
    tools: {
      ecc: {
        name: 'ecc',
        version: '0.1.0-alpha.12',
        path: eccDir,
        executable: eccBin,
        sha256: '1'.repeat(64),
        size: 120,
      },
      yosys: {
        name: 'yosys',
        version: '0.45-slim',
        path: yosysDir,
        sha256: '2'.repeat(64),
        size: 80,
      },
      'ecos-agent': {
        name: 'ecos-agent',
        version: '0.1.0',
        path: agentDir,
        executable: agentBin,
        sha256: '3'.repeat(64),
        size: 40,
      },
      'ecc-placeopt': {
        name: 'ecc-placeopt',
        version: '0.1.0',
        path: placeoptDir,
        sha256: '4'.repeat(64),
        size: 60,
      },
    },
  }
  await writeJsonAtomic(join(root, 'state/manifest.json'), {
    schema_version: 1,
    installed: {
      'tool:ecc': {
        type: 'tool',
        name: 'ecc',
        path: join(root, 'broken'),
        version: 'legacy',
        active: true,
        managed: true,
        executable: 'ecc',
        detected_executables: ['ecc'],
      },
    },
  })
  service.setEcosupRuntime(runtime)
  service.setEcosupRuntime(runtime)
  expect(onChanged).toHaveBeenCalledTimes(1)

  const after = (await service.listResources()).resources
  expect(after.find((item) => item.id === 'tool:ecc')).toMatchObject({
    status: 'installed',
    source: 'ecosup',
    installed_version: '0.1.0-alpha.12',
    managed_root: null,
    actions: [],
    installed_requires: ['tool:yosys', 'pdk:ics55'],
    missing_requires: [],
  })
  expect(after.find((item) => item.id === 'tool:ecc')?.checksum_missing).toBeUndefined()
  expect(after.find((item) => item.id === 'tool:yosys')).toMatchObject({
    status: 'installed',
    source: 'ecosup',
    installed_version: '0.45-slim',
    actions: [],
  })
  expect(after.find((item) => item.id === 'tool:ecos-agent')).toMatchObject({
    display_name: 'ECOS Agent',
    category: 'agent',
    status: 'installed',
    source: 'ecosup',
    actions: [],
  })
  expect(after.find((item) => item.id === 'tool:ecc-placeopt')).toMatchObject({
    display_name: 'ECC PlaceOpt',
    category: 'backend',
    status: 'installed',
    source: 'ecosup',
    actions: [],
  })

  expect(after.find((item) => item.id === importedPdk.id)).toMatchObject({
    pdk_origin: 'ecosup-active',
    actions: ['validate'],
  })
  service.setEcosupRuntime({ ...runtime, pdkRoot: join(root, 'other') })
  expect(await service.getResource(importedPdk.id)).toMatchObject({
    pdk_origin: 'ecosup-archived',
    actions: ['validate'],
  })
  await rm(agentBin)
  const degraded = (await service.listResources()).resources
  expect(degraded.find((item) => item.id === 'tool:ecos-agent')).toMatchObject({
    status: 'invalid',
    source: 'ecosup',
    actions: [],
  })
})

it('blocks indirect registry installation of managed dependencies', async () => {
  const root = await createTempDir('ecosup-deps-')
  const path = join(root, 'registry.json')
  await writeYosysRegistry(path, { sha256: 'a'.repeat(64) })
  const registry = JSON.parse(await readFile(path, 'utf8'))
  const surfer = structuredClone(registry.tools[0])
  surfer.name = 'surfer'
  surfer.versions[0].requires = ['tool:yosys']
  registry.tools.push(surfer)
  await writeFile(path, JSON.stringify(registry))
  const service = new ResourceManagerService({
    registryUrl: 'file://' + path,
    resourcesDir: join(root, 'state'),
    toolsDir: join(root, 'tools'),
    cacheDir: join(root, 'cache'),
    pdksDir: join(root, 'pdks'),
  })
  service.setEcosupEnabled(true)
  await expect(service.installResource('tool:surfer')).rejects.toThrow(
    /tool:yosys.*ecosup/,
  )
})
