import { constants } from 'node:fs'
import { lstat, open } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { gunzip } from 'node:zlib'
import type { WorkspaceEngineeringAnalysisSnapshot } from '@ecos-studio/shared'
import { fields, finite, strings } from './engineering-analysis/values'
import { stepDirectoryLookup } from './engineering-analysis/stepDirectoryLookup'
import { missing, withSourceDirectory } from './studioSourcesJail'

const inflate = promisify(gunzip)
const maxJson = 8 * 1024 * 1024
const maxCompressed = 2 * 1024 * 1024
const maxRecords = 10000

// The summary contains a workspace-controlled detail_artifact. Only open the
// known sibling filenames under the pinned directory of the authorized step.
async function readDetails(directory: string, verify: () => Promise<void>) {
  for (const name of ['drc_violations.json.gz', 'drc_violations.json']) {
    const path = join(directory, name)
    const gzip = name.endsWith('.gz')
    const initial = await lstat(path).catch((error) => {
      if (missing(error)) return null
      throw error
    })
    if (!initial) continue
    if (!initial.isFile() || initial.size > (gzip ? maxCompressed : maxJson)) return null
    const file = await open(
      path,
      constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
    )
    try {
      const stat = await file.stat()
      await verify()
      if (
        !stat.isFile() ||
        stat.dev !== initial.dev ||
        stat.ino !== initial.ino ||
        stat.size !== initial.size
      )
        return null
      const bytes = Buffer.alloc(stat.size + 1)
      let offset = 0
      while (offset < bytes.length) {
        const { bytesRead } = await file.read(
          bytes,
          offset,
          bytes.length - offset,
          offset,
        )
        if (!bytesRead) break
        offset += bytesRead
      }
      await verify()
      if (offset !== stat.size) return null
      const data = bytes.subarray(0, offset)
      const json = gzip ? await inflate(data, { maxOutputLength: maxJson }) : data
      return JSON.parse(json.toString('utf8')) as unknown
    } finally {
      await file.close()
    }
  }
  return null
}

export async function enrichDrcPreview(snapshot: WorkspaceEngineeringAnalysisSnapshot) {
  const drc = snapshot.verification?.drc
  if (
    !drc?.stepId ||
    !drc.available ||
    drc.violations.length ||
    drc.totalViolations === 0
  )
    return
  try {
    const root = snapshot.workspacePath
    const step = (await stepDirectoryLookup(root)).step('drc')
    if (step.id !== drc.stepId) return
    const data = await withSourceDirectory(join(root, drc.stepId, 'feature'), readDetails)
    if (
      !Array.isArray(data) ||
      (drc.totalViolations != null && data.length !== drc.totalViolations)
    )
      return
    const dbu = finite(fields((await step.feature('db'))['Design Layout']).design_dbu)
    const violations: typeof drc.violations = []
    const counts = new Map<string, number>()
    for (const record of data) {
      const { type: rule, shape, net, inst } = fields(record)
      if (!Array.isArray(shape) || shape.length < 5 || typeof rule !== 'string') continue
      const [x1, y1, x2, y2, layer] = shape
      if (typeof layer !== 'string' || ![x1, y1, x2, y2].every(Number.isFinite)) continue
      // Each net becomes an interactive control in the preview.
      if (
        (Array.isArray(net) && net.length > 64) ||
        (Array.isArray(inst) && inst.length > 64)
      )
        continue
      const expected = drc.matrix[rule]?.[layer]
      if (typeof expected !== 'number' || expected <= 0) continue
      const key = JSON.stringify([rule, layer])
      const n = (counts.get(key) ?? 0) + 1
      if (n > expected) return
      counts.set(key, n)
      // Keep a bounded sample per bucket even when a later layer starts
      // after thousands of violations. The renderer filters before slicing.
      if (n > 200 && data.length > maxRecords) continue
      violations.push({
        id: violations.length + 1,
        rule,
        layer,
        nets: strings(net),
        insts: strings(inst),
        bboxUm: dbu && dbu > 0 ? [x1 / dbu, y1 / dbu, x2 / dbu, y2 / dbu] : null,
      })
      if (violations.length >= maxRecords) break
    }
    drc.violations = violations
    drc.violationsTruncated = violations.length < data.length
  } catch {
    // Malformed, oversized or unavailable optional artifacts leave the
    // authoritative summary intact.
  }
}
