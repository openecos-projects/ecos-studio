import type { StudioStorageApi } from '@ecos-studio/shared'

export const studioStorageApi: StudioStorageApi = {
  async inspect(projectRoots) {
    const storage = globalThis.window?.ecosDesktop?.studioStorage
    if (!storage) throw new Error('Local storage inspection requires ECOS Studio desktop')
    return await storage.inspect([...projectRoots])
  },
  async openInFolder(targetPath) {
    return (
      (await globalThis.window?.ecosDesktop?.studioStorage?.openInFolder(targetPath)) ??
      false
    )
  },
}
