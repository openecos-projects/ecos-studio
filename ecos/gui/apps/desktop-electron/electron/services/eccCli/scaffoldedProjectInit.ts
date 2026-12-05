import { lstat, mkdtemp, open, readFile, readdir, rm, unlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join, posix, resolve } from 'node:path'
import { BUILTIN_DESIGN_TEMPLATES } from '@ecos-studio/shared'
import { missing, readSourceText, withSourceDirectory } from '../studioSourcesJail'
import { readProjectManifest } from './persistedState'
import { PROJECT_TIMING_TEMPLATE } from './workspaceCreateTiming'

export async function scaffoldedProjectInputs(root: string) {
  const entries = await readdir(root, { withFileTypes: true }).catch((error) => {
    if (missing(error)) return []
    throw error
  })
  const directories = entries.filter((entry) => entry.isDirectory())
  if (
    directories.length !== 2 ||
    !directories.some(({ name }) => name === 'rtl') ||
    !directories.some(({ name }) => name === 'constraints') ||
    entries.some(
      (entry) =>
        !entry.isDirectory() && !(entry.name === '.manifest.lock' && entry.isFile()),
    )
  ) {
    return null
  }
  const files: string[] = []
  for (const { name } of directories) {
    const contents = await withSourceDirectory(join(root, name), (directory) =>
      readdir(directory, { withFileTypes: true }),
    )
    if (contents.some((entry) => !entry.isFile())) return null
    files.push(...contents.map((entry) => `${name}/${entry.name}`))
  }
  const template = BUILTIN_DESIGN_TEMPLATES.find(
    (item) =>
      item.files.length === files.length &&
      item.files.every(({ relativePath }) => files.includes(relativePath)),
  )
  const sdc = template?.files.find(({ relativePath }) => relativePath.endsWith('.sdc'))
  return sdc
    ? {
        rtlPaths: files.filter((path) => posix.dirname(path) === 'rtl'),
        sdcPath: sdc.relativePath,
      }
    : null
}

export async function readScaffoldedTiming(
  root: string,
  relativeSdc: string | undefined,
  selectedSdc: string | undefined,
) {
  if (!relativeSdc || !selectedSdc || resolve(selectedSdc) !== join(root, relativeSdc))
    return undefined
  const { content } = await withSourceDirectory(
    join(root, posix.dirname(relativeSdc)),
    (directory, verify) =>
      readSourceText(join(directory, posix.basename(relativeSdc)), 64 * 1024, verify),
  )
  // Keep the starter SDC intact and put its primary clock in ECC's editable
  // multiline TOML format.
  const primaryClocks = content
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => JSON.stringify(line).slice(1, -1).replace(/\x7f/g, '\\u007f'))
    .join('\n')
  return [
    `primary_clocks = """\n${primaryClocks}"""`,
    'generated_clocks = ""',
    'clock_groups = ""',
    'io_constraints = ""',
    'timing_exceptions = ""',
    '',
  ].join('\n')
}

export async function initializeScaffoldedProject(
  root: string,
  init: (directory: string) => Promise<unknown>,
  timing?: string,
): Promise<() => Promise<void>> {
  const temp = await mkdtemp(join(tmpdir(), 'ecos-scaffolded-project-'))
  const created: { name: string; dev: number; ino: number }[] = []
  let projectId: string | undefined

  async function cleanup(directory: string, verify: () => Promise<void>) {
    for (const { name, dev, ino } of [...created].reverse()) {
      await verify()
      const file = join(directory, name)
      const stat = await lstat(file).catch((error) => {
        if (!missing(error)) throw error
      })
      if (stat?.isFile() && stat.dev === dev && stat.ino === ino) await unlink(file)
    }
  }

  try {
    const stage = join(temp, basename(root))
    await init(stage)
    const manifest = await readProjectManifest(stage)
    if (!manifest) throw new Error('ECC did not initialize the template project')
    projectId = manifest.project_id
    // ECC requires an empty directory for init. Publish its generated metadata
    // into the scaffold directory, with the manifest last.
    await withSourceDirectory(root, async (directory, verify) => {
      try {
        for (const name of ['ecc.toml', PROJECT_TIMING_TEMPLATE, 'project.json']) {
          const content =
            name === 'project.json'
              ? JSON.stringify(
                  {
                    ...JSON.parse(await readFile(join(stage, name), 'utf8')),
                    root_path: root,
                  },
                  null,
                  2,
                ) + '\n'
              : name === PROJECT_TIMING_TEMPLATE && timing !== undefined
                ? timing
                : await readFile(join(stage, name))
          await verify()
          const handle = await open(join(directory, name), 'wx')
          try {
            const { dev, ino } = await handle.stat()
            created.push({ name, dev, ino })
            await handle.writeFile(content)
          } finally {
            await handle.close()
          }
        }
      } catch (error) {
        await cleanup(directory, verify)
        throw error
      }
    })
  } finally {
    await rm(temp, { recursive: true, force: true })
  }

  return async () => {
    const manifest = await readProjectManifest(root)
    if (manifest?.project_id !== projectId || manifest?.workspaces.length) return
    // ECC can replace configuration files atomically during project apply.
    // Remove the metadata belonging to this failed initialization for retry.
    await withSourceDirectory(root, async (directory, verify) => {
      for (const file of [...created].reverse()) {
        await verify()
        await unlink(join(directory, file.name))
      }
    })
  }
}
