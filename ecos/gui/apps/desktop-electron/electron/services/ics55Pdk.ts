import { readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { DEFAULT_ICS55_DATA_VERSION, DEFAULT_ICS55_FAMILY_ID } from '@ecos-studio/shared'

// Studio snapshots, portable bundles and project metadata use several spellings.
// Match entire family IDs so vendor-specific PDK names stay distinct.
export function isIcs55Family(id: unknown): boolean {
  return (
    typeof id === 'string' &&
    /^(?:ics[-_ ]?55(?:[-_]9t)?|icsprout55(?:[-_]pdk)?)$/i.test(id.trim())
  )
}

export function canonicalPdkFamilyId(id: string): string {
  return isIcs55Family(id) ? DEFAULT_ICS55_FAMILY_ID : id
}

// The installer pins main by commit, while ecosup and release catalogs use
// v2 identifiers. A commit alone cannot establish the data version.
export function isIcs55V2Release(version: string): boolean {
  return (
    version === DEFAULT_ICS55_DATA_VERSION ||
    /^v?2(?:\.\d+){0,2}(?:-[0-9a-zA-Z.-]+)?$/.test(version)
  )
}

export function isIcs55ReleaseCandidate(version: string): boolean {
  return isIcs55V2Release(version) || /^[0-9a-f]{40}$/.test(version)
}

export async function ics55DataVersion(root: string): Promise<string | null> {
  try {
    return (await readFile(join(root, 'VERSION'), 'utf8')).trim()
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
  // Early 9T archives have no marker. Let ECC verify the complete layout
  // before an installation can be used for a workspace.
  const svt = await stat(join(root, 'IP', 'STD_cell', 'ICsprout55_SC9T_BASIC_SVT')).catch(
    () => null,
  )
  return svt?.isDirectory() ? DEFAULT_ICS55_DATA_VERSION : null
}
