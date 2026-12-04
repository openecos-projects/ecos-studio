import {
  cp,
  lstat,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join, relative, resolve } from 'node:path'
import type {
  EccWorkspaceCreateValidationResult,
  ProjectManifest,
} from '@ecos-studio/shared'
import {
  EccCliCommandError,
  type EccCliResult,
  type EccCliRunOptions,
} from './cliProcess'
import { isPathWithinRoot } from '../pathScope'
import { readProjectManifest, readWorkspaceFlow } from './persistedState'

type Issue = EccWorkspaceCreateValidationResult['issues'][number]
type EccRecord = Record<string, unknown>

interface RehearsalCli {
  run(args: readonly string[], options?: EccCliRunOptions): Promise<EccCliResult>
}

export interface WorkspaceCreateRehearsal {
  /** Canonical root of an existing Project, or the root a new Project gets. */
  projectRoot: string
  newProject: boolean
  targetDirectory: string
  /** `targetDirectory` relative to the Project root; the same place in the copy. */
  targetPath: string
  /**
   * The ECC argv Create runs, in order, for the same request aimed at a
   * Project at `scratchRoot` (including `init` for a new Project).
   */
  commands(scratchRoot: string): string[][]
}

const COMMAND_TIMEOUT_MS = 120_000

/**
 * Check a Workspace creation by running Create's own ECC commands on a
 * temporary copy of the Project, then deleting the copy. The real Project is
 * only read. What the copy cannot show (an occupied target, a registered
 * name, a non-empty new Project root) is checked against the real Project.
 */
export async function rehearseWorkspaceCreate(
  cli: RehearsalCli,
  rehearsal: WorkspaceCreateRehearsal,
): Promise<EccWorkspaceCreateValidationResult> {
  let scratchParent: string | null = null
  try {
    const manifest = rehearsal.newProject
      ? null
      : await readProjectManifest(rehearsal.projectRoot)
    const issues = await targetIssues(rehearsal, manifest)
    if (issues.some((issue) => issue.severity === 'error')) {
      return { availability: 'checked', issues }
    }
    scratchParent = await mkdtemp(join(tmpdir(), 'ecos-create-check-'))
    // The same directory name keeps the default Project name of `init`.
    const scratchRoot = join(scratchParent, basename(rehearsal.projectRoot))
    const checked = (
      steps: string[] | null = null,
    ): EccWorkspaceCreateValidationResult => ({
      availability: 'checked',
      issues: issues.map((value) =>
        withRealPaths(value, scratchRoot, rehearsal.projectRoot),
      ),
      ...(steps ? { plan: { steps } } : {}),
    })
    if (manifest) {
      await copyProject(rehearsal.projectRoot, scratchRoot, manifest)
      const links = await linksOutside(scratchRoot)
      if (links.length) {
        return {
          availability: 'unavailable',
          issues: [],
          reason: `ECC could write through links that leave the Project or are broken (${links.join(', ')}), so the check did not run.`,
        }
      }
    }
    for (const args of rehearsal.commands(scratchRoot)) {
      // Create runs its commands in the Project root; `init` creates it.
      const cwd = args[0] === 'init' ? scratchParent : scratchRoot
      const outcome = await runCommand(cli, args, cwd)
      if (outcome.status === 'unavailable') {
        return { availability: 'unavailable', issues: [], reason: outcome.reason }
      }
      issues.push(...commandIssues(outcome.records, commandName(args)))
      // Create stops at its first failing command.
      if (outcome.status === 'failed') return checked()
    }
    const flow = await readWorkspaceFlow(join(scratchRoot, rehearsal.targetPath)).catch(
      () => null,
    )
    return checked(flow?.steps.map((step) => step.name) ?? null)
  } catch (error) {
    // The Project could not be read or copied, or ECC could not run.
    return {
      availability: 'unavailable',
      issues: [],
      reason: error instanceof Error ? error.message : String(error),
    }
  } finally {
    if (scratchParent) await rm(scratchParent, { force: true, recursive: true })
  }
}

async function targetIssues(
  rehearsal: WorkspaceCreateRehearsal,
  manifest: ProjectManifest | null,
): Promise<Issue[]> {
  if (!manifest) {
    // `ecc init` refuses a non-empty directory. Any other read error is not a
    // finding about the request: the check reports it as unavailable.
    const entries = await readdir(rehearsal.projectRoot).catch(
      (error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return []
        throw error
      },
    )
    if (!entries.length) return []
    return [
      issue('already_exists', 'init', 'error', {
        path: rehearsal.projectRoot,
        reason: 'Project directory is not empty',
      }),
    ]
  }
  const workspaceId = basename(rehearsal.targetDirectory)
  const registered = manifest.workspaces.find(
    (entry) => entry.workspace_id === workspaceId,
  )
  if (registered) {
    const registeredPath = resolve(rehearsal.projectRoot, registered.workspace_path)
    // ECC refreshes a registered Workspace at its own path and refuses its ID
    // anywhere else.
    return registeredPath === join(rehearsal.projectRoot, rehearsal.targetPath)
      ? [
          issue('workspace_registered', 'workspace create', 'warning', {
            reason: `Workspace ${workspaceId} is already registered; Create would refresh it instead of making a new one`,
          }),
        ]
      : [
          issue('workspace_id_conflict', 'workspace create', 'error', {
            path: registeredPath,
            reason: `Workspace ${workspaceId} is already declared at ${registeredPath}`,
          }),
        ]
  }
  const occupied = await lstat(rehearsal.targetDirectory).then(
    () => true,
    (error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return false
      throw error
    },
  )
  return occupied
    ? [
        issue('run_exists', 'workspace create', 'error', {
          path: rehearsal.targetDirectory,
          reason: 'Workspace target already exists',
        }),
      ]
    : []
}

/**
 * Copy everything Create can read from the Project except its Workspaces and
 * ECC lock files (at any depth), and the Project root's hidden entries. The Manifest
 * keeps its design layer but points at the copy and declares no Workspace, so
 * ECC cannot reach a real Workspace from it. Links are copied as links;
 * `linksOutside` then finds those that would lead ECC's writes out of the copy.
 */
async function copyProject(
  root: string,
  scratchRoot: string,
  manifest: ProjectManifest,
): Promise<void> {
  const workspaces = new Set(
    manifest.workspaces.map((entry) => resolve(root, entry.workspace_path)),
  )
  await cp(root, scratchRoot, {
    errorOnExist: true,
    recursive: true,
    verbatimSymlinks: true,
    filter: async (source) => {
      if (source === root) return true
      const name = basename(source)
      if (dirname(source) === root && (name === 'project.json' || name.startsWith('.'))) {
        return false
      }
      if (name.endsWith('.lock') && (await lstat(source)).isFile()) return false
      return !(workspaces.has(source) || (await isWorkspace(source)))
    },
  })
  const raw = JSON.parse(await readFile(join(root, 'project.json'), 'utf8')) as Record<
    string,
    unknown
  >
  const { runtime_processes: _processes, ...document } = raw
  await writeFile(
    join(scratchRoot, 'project.json'),
    JSON.stringify({ ...document, root_path: scratchRoot, workspaces: [] }),
  )
}

/**
 * Links in the copy that do not resolve to an existing place inside it,
 * relative to the Project root. ECC writes into the Project (`ecc.toml`,
 * `rtl/`, the Workspace), so such a link could carry a write into the real
 * Project or elsewhere; a broken link would create its target wherever it
 * points. Each link is followed fully (`realpath`), so chains through other
 * links and `..` are judged by where they really lead.
 */
async function linksOutside(scratchRoot: string): Promise<string[]> {
  const realScratch = await realpath(scratchRoot)
  const outside: string[] = []
  for (const entry of await readdir(scratchRoot, {
    recursive: true,
    withFileTypes: true,
  })) {
    if (!entry.isSymbolicLink()) continue
    const link = join(entry.parentPath, entry.name)
    const target = await realpath(link).catch(() => null)
    if (!target || !isPathWithinRoot(target, realScratch)) {
      outside.push(relative(scratchRoot, link))
    }
  }
  return outside.sort()
}

async function isWorkspace(directory: string): Promise<boolean> {
  return await stat(join(directory, 'home', 'flow.json')).then(
    (flow) => flow.isFile(),
    () => false,
  )
}

type CommandOutcome =
  | { status: 'succeeded' | 'failed'; records: EccRecord[] }
  | { status: 'unavailable'; reason: string }

async function runCommand(
  cli: RehearsalCli,
  args: string[],
  cwd: string,
): Promise<CommandOutcome> {
  // Create's commands print ECC's human format; `--plain` gives parseable records.
  const argv = [...args]
  if (!argv.includes('--plain')) {
    const separator = argv.indexOf('--')
    argv.splice(separator === -1 ? argv.length : separator, 0, '--plain')
  }
  try {
    const { stdout } = await cli.run(argv, { cwd, timeoutMs: COMMAND_TIMEOUT_MS })
    return { status: 'succeeded', records: plainRecords(stdout) }
  } catch (error) {
    if (!(error instanceof EccCliCommandError)) {
      return {
        status: 'unavailable',
        reason: error instanceof Error ? error.message : String(error),
      }
    }
    const records = plainRecords(error.stdout)
    if (records.some((record) => record.kind === 'error')) {
      return { status: 'failed', records }
    }
    return {
      status: 'failed',
      records: [
        {
          kind: 'error',
          error: error.code ?? (error.exitCode === 2 ? 'usage_error' : 'ecc_failed'),
          reason: error.stderr.trim() || error.message,
        },
      ],
    }
  }
}

function commandIssues(records: EccRecord[], command: string): Issue[] {
  const issues: Issue[] = []
  for (const record of records) {
    const { kind, error, warning, ...details } = record
    if (kind === 'error' && typeof error === 'string') {
      issues.push(issue(error, command, 'error', details))
    } else if (kind === 'warning' && typeof warning === 'string') {
      issues.push(issue(warning, command, 'warning', details))
    } else if (kind === undefined && issues.at(-1)?.severity === 'error') {
      // Kind-less records (preflight components) explain the error before them.
      const previous = issues.at(-1)!
      const related = Array.isArray(previous.details.records)
        ? previous.details.records
        : []
      previous.details = { ...previous.details, records: [...related, record] }
    }
  }
  return issues
}

function issue(
  code: string,
  path: string,
  severity: Issue['severity'],
  details: Record<string, unknown>,
): Issue {
  return { code, details, path, severity }
}

/** Report paths in the copy as the real Project paths they stand for. */
function withRealPaths(value: Issue, scratchRoot: string, projectRoot: string): Issue {
  const replace = (item: unknown): unknown => {
    if (typeof item === 'string') return item.split(scratchRoot).join(projectRoot)
    if (Array.isArray(item)) return item.map(replace)
    if (item && typeof item === 'object') {
      return Object.fromEntries(
        Object.entries(item).map(([key, entry]) => [key, replace(entry)]),
      )
    }
    return item
  }
  return { ...value, details: replace(value.details) as Record<string, unknown> }
}

/**
 * The ECC command an issue came from, such as `workspace create`. Taken from
 * the argv: electron-vite's ESM shim injection misreads a quoted literal that
 * ends in the word import as an import statement and splits the bundle there.
 */
function commandName(args: string[]): string {
  return args[0] === 'init' ? 'init' : args.slice(0, 2).join(' ')
}

const PLAIN_FIELD = /([a-z][a-z0-9_]*)=("(?:[^"\\]|\\.)*"|\S*)/g
const PLAIN_ESCAPES: Record<string, string> = { n: '\n', r: '\r', t: '\t' }

/** The records of ECC `--plain` output, one per `key=value` line. */
function plainRecords(stdout: string): EccRecord[] {
  return stdout
    .split('\n')
    .filter((line) => /^[a-z][a-z0-9_]*=/.test(line))
    .map((line) => {
      const record: EccRecord = {}
      for (const [, key, raw] of line.matchAll(PLAIN_FIELD)) {
        record[key!] = raw!.startsWith('"')
          ? raw!
              .slice(1, -1)
              .replace(
                /\\(.)/g,
                (_, escaped: string) => PLAIN_ESCAPES[escaped] ?? escaped,
              )
          : raw
      }
      return record
    })
}
