import { describe, expect, expectTypeOf, it } from 'vitest'
import {
  desktopApiIpcChannels,
  type DesktopApi,
  type ProjectSourceFileContent,
  type StudioSourcesApi,
  type WorkspaceSourceDiffResult,
} from '../index.ts'

describe('Studio sources contract', () => {
  it('exposes typed request and result shapes to the desktop bridge', () => {
    expectTypeOf<DesktopApi['studioSources']>().toEqualTypeOf<
      StudioSourcesApi | undefined
    >()
    expectTypeOf<StudioSourcesApi['readFile']>().toEqualTypeOf<
      (root: string, path: string) => Promise<ProjectSourceFileContent>
    >()
    expectTypeOf<StudioSourcesApi['diffWorkspace']>().toEqualTypeOf<
      (root: string, workspace: string) => Promise<WorkspaceSourceDiffResult>
    >()
    expectTypeOf<
      Awaited<ReturnType<StudioSourcesApi['searchFiles']>>['hits'][number]
    >().toEqualTypeOf<{
      relativePath: string
      line: number
      column: number
      preview: string
    }>()
    expect(
      Object.values(desktopApiIpcChannels).filter((channel) =>
        channel.startsWith('studio-sources:'),
      ),
    ).toEqual([
      'studio-sources:list-files',
      'studio-sources:read-file',
      'studio-sources:write-file',
      'studio-sources:search-files',
      'studio-sources:diff-workspace',
    ])
  })
})
