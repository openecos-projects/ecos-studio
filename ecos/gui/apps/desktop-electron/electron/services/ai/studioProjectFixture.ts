import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'

export function writeStudioManifest(
  root: string,
  workspacePaths: string[] = [],
  overrides: Record<string, unknown> = {},
) {
  return writeFile(
    join(root, 'project.json'),
    JSON.stringify({
      schema_version: 1,
      project_id: 'studio',
      name: 'studio',
      design_name: 'studio',
      root_path: root,
      base_design: {},
      objectives: {},
      workspaces: workspacePaths.map((workspace_path, i) => ({
        workspace_id: 'ws_' + i,
        workspace_path,
      })),
      ...overrides,
    }),
  )
}
