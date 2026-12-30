import { expect, it } from 'vitest'
import { createProjectManifestDraft } from '@ecos-studio/shared'
import { buildProjectManagementProject } from './projectManagement'

it.each(['backend', 'frontend'] as const)(
  'preserves the %s manifest identity alongside the selection path',
  (projectType) => {
    const manifest = createProjectManifestDraft({
      rootPath: '/projects/gcd',
      name: 'gcd',
      designName: 'gcd',
      projectType,
    })
    expect(buildProjectManagementProject(null, manifest)).toMatchObject({
      id: manifest.root_path,
      projectId: 'proj_gcd',
    })
  },
)
