import { constants } from 'node:fs'
import { open, realpath } from 'node:fs/promises'
import { dirname, isAbsolute, relative, resolve } from 'node:path'
import { isUtf8 } from 'node:buffer'
import { frontendInputRoles, type FrontendInputs } from '@ecos-studio/shared'

type Approve = (path: string) => Promise<boolean>
type Inspect = (directory: string, approved: string[]) => Promise<unknown>

function strings(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((entry) => typeof entry === 'string')
}

function validSelection(value: unknown) {
  if (value === undefined) return true
  if (!value || typeof value !== 'object') return false
  if ('reason' in value)
    return (
      typeof value.reason === 'string' && !('revision' in value) && !('paths' in value)
    )
  if ('missingLinks' in value && !strings(value.missingLinks)) return false
  if ('links' in value) {
    if (
      !value.links ||
      typeof value.links !== 'object' ||
      Array.isArray(value.links) ||
      !('paths' in value) ||
      !strings(value.paths)
    )
      return false
    const selected = new Set(value.paths)
    if (
      !Object.entries(value.links).every(
        ([path, rel]) =>
          selected.has(path) &&
          typeof rel === 'string' &&
          /^(rtl|include)\//.test(rel) &&
          !rel.split('/').some((part) => !part || part === '..' || part === '.') &&
          /\.s?vh?$/i.test(rel),
      )
    )
      return false
  }
  return (
    'revision' in value &&
    typeof value.revision === 'string' &&
    !!value.revision &&
    'paths' in value &&
    strings(value.paths) &&
    value.paths.every((p) => isAbsolute(p))
  )
}

function validInputs(
  value: Record<string, unknown>,
): value is Record<string, unknown> & FrontendInputs {
  return (
    value.kind === 'project_inputs' &&
    value.design_kind === 'generic_rtl' &&
    (value.layout === 'project' || value.layout === 'workspace') &&
    strings([value.root, value.design, value.top, value.clock]) &&
    (!value.sourceRoot ||
      (typeof value.root === 'string' &&
        value.layout === 'workspace' &&
        value.sourceRoot === dirname(value.root) &&
        value.sourceRoot !== '/')) &&
    (value.port_error === undefined || typeof value.port_error === 'string') &&
    (value.ports === undefined ||
      (Array.isArray(value.ports) &&
        value.ports.every(
          (port) =>
            port &&
            typeof port.name === 'string' &&
            port.name.length > 0 &&
            ['input', 'output', 'inout'].includes(port.direction) &&
            Number.isSafeInteger(port.width) &&
            port.width > 0,
        ))) &&
    validSelection(value.selection) &&
    strings(value.defines) &&
    strings(value.extensions) &&
    strings(value.unsupported) &&
    strings(value.runs) &&
    value.runs.every((id) => /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(id)) &&
    Array.isArray(value.files) &&
    value.files.every(
      (file) =>
        file &&
        frontendInputRoles.includes(file.role) &&
        typeof file.path === 'string' &&
        typeof file.origin === 'string' &&
        (file.role === 'missing' || isAbsolute(file.path)),
    )
  )
}

export async function inspectFrontendInputs(
  root: string,
  inspect: Inspect,
  approve: Approve,
) {
  const directory = await realpath(root)
  const approved: string[] = []
  for (;;) {
    const data = await inspect(directory, approved)
    if (!data || typeof data !== 'object') throw new Error('Invalid ECC-FE input report.')
    const result = data as Record<string, unknown>
    const path = result.requires_filelist
    if (typeof path === 'string' && isAbsolute(path) && !approved.includes(path)) {
      if (!(await approve(path))) throw new Error('External file access declined.')
      approved.push(path)
      continue
    }
    if (result.design_kind === 'cpu_core') return null
    if (!validInputs(result) || result.root !== directory)
      throw new Error('Invalid ECC-FE input report.')
    delete result.project
    return result
  }
}

// No workspace is registered for a preview. Only files in this window's
// last native selection are eligible for this read-only operation.
export async function readFrontendInput(
  inputs: FrontendInputs,
  path: unknown,
  approve: Approve,
) {
  if (
    typeof path !== 'string' ||
    !inputs.files.some(
      (file) =>
        file.path === path &&
        ['source', 'header', 'filelist', 'constraint', 'testbench'].includes(file.role),
    ) ||
    !/\.(s?vh?|fl?|filelist|sdc)$/i.test(path)
  )
    throw new Error('Select a project source or filelist to preview.')
  const target = await realpath(path)
  if (target !== path || resolve(path) !== path)
    throw new Error('Input path changed. Reopen the project.')
  const local = relative(inputs.root, target)
  if ((local.startsWith('../') || isAbsolute(local)) && !(await approve(target)))
    throw new Error('External source access declined.')
  return readRegularPreview(target)
}

export async function readRegularPreview(target: string) {
  const handle = await open(
    target,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  )
  try {
    const info = await handle.stat()
    if (
      !info.isFile() ||
      (await realpath(target)) !== target ||
      (process.platform === 'linux' &&
        (await realpath('/proc/self/fd/' + handle.fd)) !== target)
    )
      throw new Error('Only regular project files can be previewed.')
    if (info.size > 2 * 1024 * 1024) throw new Error('Preview is limited to 2 MiB.')
    const data = Buffer.alloc(info.size)
    let offset = 0
    while (offset < data.length) {
      const { bytesRead } = await handle.read(data, offset, data.length - offset, offset)
      if (!bytesRead) throw new Error('File changed while reading. Try again.')
      offset += bytesRead
    }
    if (!isUtf8(data) || data.includes(0)) throw new Error('Preview requires UTF-8 text.')
    return data.toString('utf8')
  } finally {
    await handle.close()
  }
}
