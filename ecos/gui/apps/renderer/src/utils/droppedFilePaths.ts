export function droppedFilePaths(files: ArrayLike<File>): string[] | null {
  const resolvePath = window.ecosDesktop?.getPathForFile
  const paths: string[] = []
  for (const file of Array.from(files)) {
    try {
      const path = resolvePath
        ? resolvePath(file)
        : (file as File & { path?: string }).path
      if (!path || !/^(?:\/|[A-Za-z]:[\\/]|\\\\[^\\]+\\[^\\]+)/.test(path)) return null
      paths.push(path)
    } catch {
      return null
    }
  }
  return paths
}
