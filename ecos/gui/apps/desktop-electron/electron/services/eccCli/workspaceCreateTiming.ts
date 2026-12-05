import { constants } from 'node:fs'
import { lstat, open } from 'node:fs/promises'
import { join } from 'node:path'
import { parse, TomlDate } from 'smol-toml'

export type ExistingProjectTiming = 'absent' | 'placeholder' | 'preserve'

export const PROJECT_TIMING_TEMPLATE = 'timing_constraints_template.tcl'
const DEFAULT_CLOCK = 'create_clock -name CLK_clk -period 10 [get_ports clk]'
const OPTIONAL_FIELDS = [
  'generated_clocks',
  'clock_groups',
  'io_constraints',
  'timing_exceptions',
] as const

/** Read only the two fixed project files. Preserve timing if inspection is inconclusive. */
export async function inspectExistingProjectTiming(
  projectRoot: string,
): Promise<ExistingProjectTiming> {
  try {
    const config = await readProjectFile(join(projectRoot, 'ecc.toml'), 1024 * 1024)
    if (config === null) return 'absent'
    const { design } = parse(config)
    if (design === undefined) return 'absent'
    if (
      typeof design !== 'object' ||
      Array.isArray(design) ||
      design instanceof TomlDate
    ) {
      return 'preserve'
    }
    const { sdc } = design
    if (sdc === undefined || sdc === '') return 'absent'
    if (sdc !== PROJECT_TIMING_TEMPLATE) return 'preserve'

    const template = await readProjectFile(
      join(projectRoot, PROJECT_TIMING_TEMPLATE),
      64 * 1024,
    )
    return template !== null && isUntouchedTemplate(template) ? 'placeholder' : 'preserve'
  } catch {
    return 'preserve'
  }
}

function isUntouchedTemplate(text: string): boolean {
  const fields = parse(text)
  const primaryText = fields.primary_clocks
  if (typeof primaryText !== 'string') return false
  const primary = activeLines(primaryText)
  // A continued comment can hide a physically uncommented clock line in ECC.
  const logicalPrimary = activeLines(primaryText.replace(/\\\r?\n[ \t]*/g, ' '))
  return (
    Object.keys(fields).length === 1 + OPTIONAL_FIELDS.length &&
    primary?.length === 1 &&
    primary[0] === DEFAULT_CLOCK &&
    logicalPrimary?.[0] === DEFAULT_CLOCK &&
    OPTIONAL_FIELDS.every((key) => activeLines(fields[key])?.length === 0)
  )
}

function activeLines(value: unknown): string[] | undefined {
  if (typeof value !== 'string') return undefined
  return value
    .split(/\r?\n/)
    .map((line) => line.replace(/^[ \t]+|[ \t]+$/g, ''))
    .filter((line) => line && !line.startsWith('#'))
}

async function readProjectFile(path: string, maxBytes: number): Promise<string | null> {
  const before = await lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return null
    throw error
  })
  if (!before) return null
  if (!before.isFile() || before.size > maxBytes) {
    throw new Error(`Cannot inspect project timing file: ${path}`)
  }

  // Do not follow a symlink or block on a FIFO swapped in after lstat.
  const handle = await open(
    path,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  )
  try {
    const opened = await handle.stat()
    if (
      !opened.isFile() ||
      opened.dev !== before.dev ||
      opened.ino !== before.ino ||
      opened.size > maxBytes
    ) {
      throw new Error(`Project timing file changed before inspection: ${path}`)
    }
    const buffer = Buffer.alloc(opened.size + 1)
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0)
    const after = await lstat(path)
    if (
      bytesRead !== opened.size ||
      after.dev !== opened.dev ||
      after.ino !== opened.ino ||
      after.ctimeMs !== opened.ctimeMs
    ) {
      throw new Error(`Project timing file changed during inspection: ${path}`)
    }
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(
      buffer.subarray(0, bytesRead),
    )
  } finally {
    await handle.close()
  }
}
