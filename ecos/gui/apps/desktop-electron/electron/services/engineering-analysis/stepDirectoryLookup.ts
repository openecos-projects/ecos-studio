import { readdir } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import {
  ECC_POST_HARDEN_STEP_DIRECTORIES,
  ECC_STEP_DIRECTORIES,
  resolveEccStepDirectory,
} from '@ecos-studio/shared'
import { readSourceText, sourcePath, withSourceDirectory } from '../studioSourcesJail'
import { fields, label, rows, type Fields } from './values'

const directoryRows = Object.entries({
  ...ECC_STEP_DIRECTORIES,
  ...ECC_POST_HARDEN_STEP_DIRECTORIES,
})

const MAX_ARTIFACT_BYTES = 8 * 1024 * 1024

// Pin the parent and reject links at every level, including paths from flow.json
// and corner names. A missing, oversized or concurrently replaced file is optional.
async function readText(root: string, relative: string): Promise<string | null> {
  try {
    const path = join(root, sourcePath(relative))
    return await withSourceDirectory(dirname(path), async (directory, verify) => {
      const file = await readSourceText(
        join(directory, basename(path)),
        MAX_ARTIFACT_BYTES,
        verify,
      )
      return file.content
    })
  } catch {
    return null
  }
}

async function readJson(root: string, relative: string): Promise<Fields> {
  const text = await readText(root, relative)
  if (!text) return {}
  try {
    return fields(JSON.parse(text))
  } catch {
    return {}
  }
}

async function entries(directory: string) {
  return withSourceDirectory(directory, (path) =>
    readdir(path, { withFileTypes: true }),
  ).catch(() => [])
}

export class StepFiles {
  constructor(
    private readonly root: string,
    readonly id: string | null,
    readonly state: string | null,
    private readonly stems: string[],
  ) {}

  async json(relative: string): Promise<Fields> {
    return this.id ? readJson(this.root, this.id + '/' + relative) : {}
  }

  async feature(kind: 'step' | 'db' | 'map' = 'step'): Promise<Fields> {
    if (!this.id) return {}
    for (const stem of this.stems) {
      const data = await this.json('feature/' + stem + '.' + kind + '.json')
      if (Object.keys(data).length) return data
    }
    return {}
  }

  async report(name: string): Promise<string> {
    return this.id ? ((await readText(this.root, this.id + '/report/' + name)) ?? '') : ''
  }

  async lecResult(): Promise<Fields> {
    if (!this.id) return {}
    const files = await entries(join(this.root, this.id, 'output'))
    const result = files.find(
      (file) => file.isFile() && /_post_?route_?lec_result\.json$/i.test(file.name),
    )
    return result ? this.json('output/' + result.name) : {}
  }
}

export type StepLookup = Awaited<ReturnType<typeof stepDirectoryLookup>>

/** root is the canonical, window-authorized workspace. */
export async function stepDirectoryLookup(root: string) {
  const [flow, children] = await Promise.all([
    readJson(root, 'home/flow.json'),
    entries(root),
  ])
  const steps = rows(flow.steps)
  const directories = children
    .filter((item) => item.isDirectory())
    .map((item) => item.name)
  function step(name: string): StepFiles {
    const [legacy, row] = directoryRows.find(([, r]) => r.persisted === name) ?? []
    if (!row || !legacy) throw new Error('Unknown analysis step')
    const record = steps.findLast((s) => s.name === name || s.name === legacy)
    const preferred = resolveEccStepDirectory(name, steps)
    const aliases = [row.base, ...row.legacy, name, legacy]
    const id = directories.includes(preferred)
      ? preferred
      : record?.directory
        ? null
        : (aliases
            .map((alias) => directories.find((dir) => dir.replace(/^\d+_/, '') === alias))
            .find(Boolean) ?? null)
    return new StepFiles(root, id, label(record?.state), [...new Set([name, legacy])])
  }
  return { step, emirConfig: () => readJson(root, 'config/emir_ecc.json') }
}
