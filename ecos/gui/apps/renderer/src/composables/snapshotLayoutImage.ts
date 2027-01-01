import type { WorkspaceArtifactDescriptor } from '@ecos-studio/shared'

export function isSnapshotLayoutImage(artifact: WorkspaceArtifactDescriptor): boolean {
  return artifact.kind === 'layout_image' || artifact.kind === 'layout_thumbnail'
}

export function preferredSnapshotLayoutImage(
  artifacts: readonly WorkspaceArtifactDescriptor[],
): WorkspaceArtifactDescriptor | undefined {
  return (
    artifacts.find(
      (artifact) =>
        artifact.kind === 'layout_image' && artifact.availability === 'available',
    ) ??
    artifacts.find(
      (artifact) =>
        artifact.kind === 'layout_thumbnail' && artifact.availability === 'available',
    ) ??
    artifacts.find(isSnapshotLayoutImage)
  )
}
