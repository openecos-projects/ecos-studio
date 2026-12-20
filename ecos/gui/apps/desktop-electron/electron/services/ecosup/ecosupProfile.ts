import { constants } from 'node:fs'
import { open, realpath } from 'node:fs/promises'
import { join } from 'node:path'

async function readRecord(state: string, directory: 'active' | 'bindings', id: string) {
  const root = await realpath(state)
  const dir = join(root, directory)
  if ((await realpath(dir)) !== dir) return
  const handle = await open(
    join(dir, id + '.json'),
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  )
  try {
    const stat = await handle.stat()
    if (!stat.isFile() || stat.size > 4 * 1024 * 1024) return
    return JSON.parse(await handle.readFile('utf8'))
  } finally {
    await handle.close()
  }
}

export function isBindingId(value: unknown): value is string {
  return typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)
}

export async function readActiveBindingId(
  state: string,
  name: 'studio' | 'cli',
): Promise<string | undefined> {
  try {
    const pointer = await readRecord(state, 'active', name)
    if (pointer && pointer.binding === undefined) return
    if (!isBindingId(pointer?.binding)) throw new Error('Invalid active binding')
    return pointer.binding
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
    throw error
  }
}

// Compare the binding identity, not the timestamp. Two PDK views can
// share a snapshot and profile, but have distinct binding hashes.
export async function studioPointerIdentity(state: string) {
  try {
    const pointer = await readRecord(state, 'active', 'studio')
    if (!pointer) throw new Error('Invalid Studio active pointer')
    return JSON.stringify([pointer.profile, pointer.binding, pointer.snapshot_digest])
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
}

export async function readProfileReceipt(
  state: string,
  product: 'cli' | 'studio',
  requireBinding = false,
) {
  const pointer = await readRecord(state, 'active', product).catch(() => undefined)
  if (!pointer) return
  if (pointer.binding === undefined && !requireBinding) return pointer
  if (!isBindingId(pointer.binding)) return
  const record = await readRecord(state, 'bindings', pointer.binding).catch(
    () => undefined,
  )
  if (
    !record ||
    pointer.profile !== record.profile ||
    pointer.snapshot_digest !== record.snapshot_digest
  )
    return
  return record
}
