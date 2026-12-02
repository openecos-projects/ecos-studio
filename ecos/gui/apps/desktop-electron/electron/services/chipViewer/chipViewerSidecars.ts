import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ChipViewerSnapshotPaths } from '@ecos-studio/shared'

const emptyReports = {
  drc_data: ['drc.json', '{"drc":{"distribution":{}}}'],
  drc_statis: ['drc.csv', ''],
  antenna_data: ['antenna.json', '{"violations":[]}'],
  antenna_statis: ['antenna.csv', ''],
  lvs_data: ['lvs.json', '{}'],
} as const
const sidecars = [
  ...(Object.keys(emptyReports) as Array<keyof typeof emptyReports>),
  'sta_feature_dir',
  'map_root',
] as const

/** The v1 viewer keeps its previous override when a reload field is null. */
export class ViewerSidecars {
  private emptyDirectory?: Promise<string>

  constructor(private active: ChipViewerSnapshotPaths) {}

  async forReload(next: ChipViewerSnapshotPaths): Promise<ChipViewerSnapshotPaths> {
    const paths = { ...next }
    for (const field of sidecars) {
      if (!this.active[field] || paths[field]) continue
      this.emptyDirectory ??= this.createEmptyReports().catch((error: unknown) => {
        this.emptyDirectory = undefined
        throw error
      })
      const directory = await this.emptyDirectory
      // The report files and the empty analysis directory are per session.
      paths[field] =
        field === 'sta_feature_dir' || field === 'map_root'
          ? directory
          : join(directory, emptyReports[field][0])
    }
    return paths
  }

  commit(paths: ChipViewerSnapshotPaths): void {
    this.active = paths
  }

  async dispose(): Promise<void> {
    const directory = await this.emptyDirectory?.catch(() => undefined)
    if (directory) await rm(directory, { recursive: true, force: true })
  }

  private async createEmptyReports(): Promise<string> {
    const directory = await mkdtemp(join(tmpdir(), 'ecos-viewer-sidecars-'))
    try {
      const results = await Promise.allSettled(
        Object.values(emptyReports).map(([file, contents]) =>
          writeFile(join(directory, file), contents),
        ),
      )
      const failed = results.find((result) => result.status === 'rejected')
      if (failed) throw failed.reason
      return directory
    } catch (error) {
      await rm(directory, { recursive: true, force: true })
      throw error
    }
  }
}
