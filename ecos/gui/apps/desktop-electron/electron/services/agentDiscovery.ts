// Also loaded directly by the Node GUI doctor. Keep this module independent of Electron.
import { execFile } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import {
  access,
  mkdir,
  readFile,
  realpath,
  rename,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises'
import { basename, delimiter, isAbsolute, join, relative, sep } from 'node:path'
import { promisify } from 'node:util'
import type { AgentLaunch, AgentLaunchSource } from '@ecos-studio/shared'

export interface DiscoveryOptions {
  devRoot?: string
  resourcesPath?: string
  userDataPath?: string
  profileExecutable?: string
  managedExecutable?: () => Promise<string | null>
  env?: NodeJS.ProcessEnv
  projectRoot?: string
}

interface AgentProbe {
  agentVersion: string
  contractDigest: string
  contractMajor: number
  backendAvailable: boolean
  frontendAvailable: boolean
  cloudProxyAvailable: boolean
  missingCapabilities: string[]
  eccVersion: string | null
  placeoptAvailable?: boolean
  placeoptVersion?: string | null
}

const execute = promisify(execFile)
const limit = 16 * 1024
const alias = /^ecc-mcp(?:\.exe)?$/i
const temporary = /(?:^|\/)\.mount_[^/]+(?:\/|$)/
const executableName = (name: string) =>
  process.platform === 'win32' ? name + '.exe' : name

function inside(root: string, path: string) {
  const rel = relative(root, path)
  return !isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep)
}

export async function executable(file: string, projectRoot?: string) {
  try {
    await access(file, constants.X_OK)
    const target = await realpath(file)
    if (temporary.test(target) || (projectRoot && inside(projectRoot, target)))
      return false
    const info = await stat(target)
    return info.isFile() && (process.platform === 'win32' || !(info.mode & 0o002))
  } catch {
    return false
  }
}

export async function trustedAgentPath(path: string, projectRoot?: string) {
  const cwd = await realpath(process.cwd())
  const project = projectRoot && (await realpath(projectRoot).catch(() => projectRoot))
  const entries = await Promise.all(
    path.split(delimiter).map(async (entry) => {
      if (!isAbsolute(entry) || temporary.test(entry)) return null
      try {
        const dir = await realpath(entry)
        if (dir === cwd || temporary.test(dir) || (project && inside(project, dir)))
          return null
        const info = await stat(dir)
        if (!info.isDirectory() || (process.platform !== 'win32' && info.mode & 0o002))
          return null
        return entry
      } catch {
        return null
      }
    }),
  )
  return [...new Set(entries.filter((entry): entry is string => !!entry))].join(delimiter)
}

async function durableArchive(archive: string, userDataPath?: string) {
  if (!temporary.test(archive)) return archive
  if (!userDataPath || temporary.test(userDataPath))
    throw Error('Persistent user data directory required.')
  const bytes = await readFile(archive)
  const hash = createHash('sha256').update(bytes).digest('hex')
  const dir = join(userDataPath, 'runtime-bin', 'ecos-agent', hash)
  await mkdir(dir, { recursive: true, mode: 0o700 })
  const target = join(dir, 'ecos-agent.pyz')
  if (
    await readFile(target).then(
      (existing) => existing.equals(bytes),
      () => false,
    )
  )
    return target
  const staging = join(dir, randomUUID())
  try {
    await writeFile(staging, bytes, { mode: 0o600, flag: 'wx' })
    await rename(staging, target)
  } finally {
    await rm(staging, { force: true })
  }
  return target
}

export class IncompatibleContract extends Error {}

function parseProbe(stdout: string): AgentProbe {
  if (Buffer.byteLength(stdout) >= limit) throw Error('Probe exceeded the 16 KiB limit.')
  let data
  try {
    data = JSON.parse(stdout)
  } catch {
    throw Error('Invalid ecos-agent probe JSON.')
  }
  if (Number.isInteger(data?.contractMajor) && data.contractMajor !== 1)
    throw new IncompatibleContract(
      `Unsupported contract major ${data.contractMajor}. Studio requires 1.`,
    )
  if (
    data?.schemaVersion !== 1 ||
    data.serverName !== 'ecc-mcp' ||
    data.contractMajor !== 1 ||
    typeof data.agentVersion !== 'string' ||
    !data.agentVersion ||
    typeof data.contractDigest !== 'string' ||
    !/^[0-9a-f]{64}$/i.test(data.contractDigest) ||
    typeof data.backendAvailable !== 'boolean' ||
    typeof data.frontendAvailable !== 'boolean' ||
    typeof data.cloudProxyAvailable !== 'boolean' ||
    !Array.isArray(data.missingCapabilities) ||
    !data.missingCapabilities.every((v: unknown) => typeof v === 'string') ||
    !(
      data.placeoptAvailable === undefined || typeof data.placeoptAvailable === 'boolean'
    ) ||
    !(data.placeoptVersion == null || typeof data.placeoptVersion === 'string') ||
    !(data.eccVersion == null || typeof data.eccVersion === 'string')
  )
    throw Error('Invalid ecos-agent v1 probe response.')
  return data
}

async function run(command: string, args: string[], env: NodeJS.ProcessEnv) {
  try {
    return (
      await execute(command, args, {
        env,
        shell: false,
        windowsHide: true,
        timeout: 15_000,
        killSignal: 'SIGKILL',
        maxBuffer: limit - 1,
      })
    ).stdout
  } catch (error) {
    const failure = error as { code?: string | number; killed?: boolean }
    if (failure.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER')
      throw Error('Probe exceeded the 16 KiB limit.')
    if (failure.killed) throw Error('Agent probe timed out.')
    // Never expose raw stdout, stderr or the environment in diagnostics.
    throw Error(`Agent probe failed (${failure.code ?? 'process error'}).`)
  }
}

// The v0.1.0 wheel's ecc-mcp console script enters the MCP parser directly.
// Probe its own installed module with the script's interpreter. Older ECC
// console scripts must never be paired with an unrelated agent on PATH.
async function aliasProbe(command: string, env: NodeJS.ProcessEnv) {
  if ((await stat(command)).size <= 8192) {
    const script = await readFile(command, 'utf8')
    const interpreter = /^#!([^\r\n]+)\r?\n/.exec(script)?.[1]
    if (
      interpreter &&
      isAbsolute(interpreter) &&
      script.includes('from ecos_agent.cli.compat import ecc_mcp_main')
    )
      return run(interpreter, ['-I', '-B', '-m', 'ecos_agent', 'probe', '--json'], env)
  }
  return run(command, ['probe', '--json'], env)
}

export async function discoverAgent(options: DiscoveryOptions) {
  const environment = options.env ?? process.env
  const env = {
    ...environment,
    PATH: await trustedAgentPath(environment.PATH ?? '', options.projectRoot),
  }
  const project =
    options.projectRoot &&
    (await realpath(options.projectRoot).catch(() => options.projectRoot))
  const dirs = env.PATH.split(delimiter).filter(Boolean)
  const paths = (name: string) => dirs.map((dir) => join(dir, executableName(name)))
  // A verified profile also exports ECOS_AGENT_BIN to children. Keep it
  // classified as managed so discovery can still fall back to the zipapp.
  const override =
    environment.ECOS_AGENT_BIN === options.profileExecutable
      ? undefined
      : environment.ECOS_AGENT_BIN
  const sources: AgentLaunchSource[] =
    override !== undefined
      ? ['override']
      : options.devRoot
        ? ['managed', 'dev', 'path', 'legacy-alias']
        : ['managed', 'zipapp', 'path', 'legacy-alias']
  const errors: string[] = []
  let incompatible = false
  let attempted = false
  for (const source of sources) {
    try {
      let command: string | undefined
      let prefix: string[] = []
      if (source === 'override') {
        if (!override || !isAbsolute(override))
          throw Error('ECOS_AGENT_BIN must be an absolute executable path.')
        command = override
      } else if (source === 'managed') {
        command = (await options.managedExecutable?.()) ?? undefined
      } else if (source === 'path' || source === 'legacy-alias') {
        for (const file of paths(source === 'path' ? 'ecos-agent' : 'ecc-mcp')) {
          if (await executable(file, project)) {
            command = file
            break
          }
        }
      } else {
        const src = options.devRoot && join(options.devRoot, 'src')
        const archive =
          options.resourcesPath &&
          join(options.resourcesPath, 'binaries', 'ecos-agent', 'ecos-agent.pyz')
        const file = src ? join(src, 'ecos_agent', '__main__.py') : archive
        if (!file || !(await stat(file).catch(() => null))?.isFile()) continue
        for (const python of paths(process.platform === 'win32' ? 'python' : 'python3')) {
          if (!(await executable(python, project))) continue
          const version = await run(
            python,
            ['-I', '-B', '-c', 'import sys; print(int(sys.version_info >= (3,10)))'],
            env,
          ).catch(() => '')
          if (version.trim() === '1') {
            command = python
            break
          }
        }
        if (!command) throw Error('Python 3.10 or newer required.')
        prefix = src
          ? [
              '-I',
              '-B',
              '-c',
              "import sys,runpy; sys.path.insert(0,sys.argv.pop(1)); runpy.run_module('ecos_agent',run_name='__main__')",
              src,
            ]
          : ['-I', await durableArchive(file, options.userDataPath)]
      }
      if (!command) continue
      attempted = true
      if (
        !isAbsolute(command) ||
        temporary.test(command) ||
        !(await executable(command, project)) ||
        /^(?:ecos-)?ecc(?:\.(?:exe|cmd))?$/i.test(basename(command))
      )
        throw Error('Expected a persistent ecos-agent executable.')
      const direct = alias.test(basename(command))
      const probe = parseProbe(
        await (direct
          ? aliasProbe(command, env)
          : run(command, [...prefix, 'probe', '--json'], env)),
      )
      const launch: AgentLaunch = {
        command,
        prefixArgs: direct ? [] : [...prefix, 'mcp'],
        source,
        version: probe.agentVersion,
        contractMajor: probe.contractMajor,
        contractDigest: probe.contractDigest,
      }
      return { launch, probe, detail: errors.join(' ') || null }
    } catch (error) {
      incompatible ||= error instanceof IncompatibleContract
      errors.push(
        `${source === 'override' ? 'ECOS_AGENT_BIN' : source}: ${error instanceof Error ? error.message : 'Discovery failed.'}`,
      )
    }
  }
  const message = [
    ...errors,
    'Install tool:ecos-agent in Resource Manager or set ECOS_AGENT_BIN.',
  ].join(' ')
  if (incompatible) throw new IncompatibleContract(message)
  if (errors.length && (attempted || override !== undefined)) throw Error(message)
  return null
}
