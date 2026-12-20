export interface StudioWorkspaceStorageItem {
  workspaceId: string
  name: string
  path: string
  sizeBytes: number
  pinned: boolean
  isBaseline: boolean
  exists: boolean
}

export interface StudioProjectStorageItem {
  projectRoot: string
  name: string
  totalBytes: number
  workspaces: StudioWorkspaceStorageItem[]
}

export interface StudioStorageSnapshot {
  scannedAt: string
  projects: StudioProjectStorageItem[]
  totalProjectBytes: number
  sharedDataBytes?: number
  resourceCacheBytes: number | null
  totalBytes: number
  truncated: boolean
}

export interface StudioStorageApi {
  inspect(projectRoots: readonly string[]): Promise<StudioStorageSnapshot>
  openInFolder(targetPath: string): Promise<boolean>
}
