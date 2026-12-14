import { randomUUID } from 'node:crypto'
import { readFile, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { workspaceParameterCatalogEntries } from '@ecos-studio/shared'
import {
  hasWorkspaceConfigurationTransaction,
  withWorkspaceConfigurationLock,
} from './workspaceReadLock'

function parseDb(text: string) {
  const value: unknown = JSON.parse(text)
  if (
    !value ||
    typeof value !== 'object' ||
    !('INPUT' in value) ||
    !value.INPUT ||
    typeof value.INPUT !== 'object' ||
    Array.isArray(value.INPUT)
  ) {
    throw new Error('Invalid db_ecc.json INPUT.')
  }
  return value as { INPUT: Record<string, unknown> }
}

export async function writeLegacyEccDbConfig(
  directory: string,
  content: string,
  discovery: unknown,
  assertWritable: () => void,
) {
  const supported = new Set(
    workspaceParameterCatalogEntries(discovery).map((entry) => entry.id),
  )
  if (!supported.size || supported.has(undefined))
    throw new Error('ECC parameter catalog unavailable.')
  const next = parseDb(content)
  await withWorkspaceConfigurationLock(
    directory,
    async (root) => {
      const path = join(root, 'config', 'db_ecc.json')
      if (
        root !== directory ||
        (await realpath(path)) !== path ||
        hasWorkspaceConfigurationTransaction(root)
      ) {
        throw new Error('Workspace configuration is unavailable.')
      }
      const current = parseDb(await readFile(path, 'utf8'))
      for (const key of ['thread_number', 'spef_path', 'vcd_path']) {
        const value = next.INPUT[key]
        if (value === current.INPUT[key] || supported.has(`db.${key}`)) continue
        const valid =
          key === 'thread_number'
            ? typeof value === 'number' &&
              Number.isInteger(value) &&
              value >= 1 &&
              value <= 256
            : typeof value === 'string' && !value.includes('\0') && !/[\r\n]/.test(value)
        if (!valid) throw new Error(`Invalid db.${key}.`)
        current.INPUT[key] = value
      }
      if (!isDeepStrictEqual(current, next))
        throw new Error('Unexpected db_ecc.json changes. Reload or use ECC parameters.')
      const temporary = `${path}.${randomUUID()}.tmp`
      try {
        await writeFile(temporary, `${JSON.stringify(current, null, 2)}\n`, {
          flag: 'wx',
          mode: 0o600,
        })
        assertWritable()
        await rename(temporary, path)
      } finally {
        await rm(temporary, { force: true })
      }
    },
    'exclusive',
    { timeoutSeconds: 0 },
  )
}
