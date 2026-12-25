import { randomUUID } from 'node:crypto'
import { open, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import {
  frontendReviewSettings,
  frontendSdcText,
  reviewSettingKeys,
  reviewInputError,
  type FrontendReviewSettings,
  type FrontendReviewUpdate,
} from '@ecos-studio/shared'

// ECC-FE project runs retain their creation parameters. Only direct workspaces are editable.
export async function isFixedReviewRun(root: string): Promise<boolean> {
  if (basename(dirname(root)) !== 'runs') return false
  const project = dirname(dirname(root))
  try {
    return (
      (await stat(join(project, 'ecc-fe.toml'))).isFile() &&
      (await stat(join(project, '.ecc-fe', 'template'))).isDirectory()
    )
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return false
    throw err
  }
}

function validateSettings(value: FrontendReviewSettings) {
  const defaults = frontendReviewSettings({})
  if (
    !value ||
    typeof value !== 'object' ||
    Object.keys(value).length !== reviewSettingKeys.length ||
    !reviewSettingKeys.every(
      (key) => Object.hasOwn(value, key) && typeof value[key] === typeof defaults[key],
    )
  ) {
    throw new Error('Invalid Review configuration.')
  }
  return frontendReviewSettings(value)
}

export async function saveReviewSettings(
  path: string,
  update: FrontendReviewUpdate,
  assertIdle: () => Promise<void>,
) {
  const previous = validateSettings(update.previous)
  const settings = validateSettings(update.settings)
  const problem = reviewInputError(settings)
  if (problem) throw new Error(problem)
  const raw = await readFile(path, 'utf8')
  const parameters = JSON.parse(raw)
  if (parameters?.['Design Tool'] !== 'frontend')
    throw new Error('Select an ECC-FE workspace.')
  const current = frontendReviewSettings(parameters)
  for (const key of reviewSettingKeys) {
    if (previous[key] !== current[key])
      throw new Error('Review settings changed. Reopen the configuration to reload them.')
    if (settings[key] !== current[key]) parameters[key] = settings[key]
  }
  if (reviewSettingKeys.every((key) => settings[key] === current[key])) return
  // Only create a new sibling of the already authorized parameters file.
  // The selected manual path is never a write target.
  const generated = update.generatedSdc
  const target = settings.review_sdc
  if (
    generated !== undefined &&
    (!generated ||
      target === current.review_sdc ||
      !/^review-[0-9a-f-]{36}\.sdc$/.test(basename(target)) ||
      target !== join(dirname(path), basename(target)))
  )
    throw new Error('Invalid generated Review SDC path.')
  const content = generated && frontendSdcText(generated)
  let created = false
  const temp = path + '.tmp-' + randomUUID()
  try {
    await writeFile(temp, JSON.stringify(parameters, null, 2) + '\n', {
      mode: (await stat(path)).mode & 0o777,
      flag: 'wx',
    })
    await assertIdle()
    if (content) {
      const file = await open(target, 'wx', 0o600)
      created = true
      try {
        await file.writeFile(content, 'utf8')
      } finally {
        await file.close()
      }
      await assertIdle()
    }
    if ((await readFile(path, 'utf8')) !== raw)
      throw new Error('Workspace parameters changed. Reload and try again.')
    await rename(temp, path)
  } catch (error) {
    if (created) await rm(target, { force: true })
    throw error
  } finally {
    await rm(temp, { force: true })
  }
}
