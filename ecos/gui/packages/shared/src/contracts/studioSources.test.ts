import { describe, expect, expectTypeOf, it } from 'vitest'
import {
  desktopApiIpcChannels,
  type DesktopApi,
  type DesignTemplateId,
  type ProjectSourceFileContent,
  type StudioSourcesApi,
  type StudioSourceWriteRequest,
  type StudioTemplateScaffoldRequest,
  type StudioTemplateScaffoldResult,
  type WorkspaceSourceDiffResult,
} from '../index.ts'
import type {
  WorkspaceStepLogTailRequest,
  WorkspaceStepLogTailResult,
} from './studioSources.ts'

describe('Studio sources contract', () => {
  it('exposes typed request and result shapes to the desktop bridge', () => {
    expectTypeOf<DesktopApi['studioSources']>().toEqualTypeOf<
      StudioSourcesApi | undefined
    >()
    expectTypeOf<StudioSourcesApi['readFile']>().toEqualTypeOf<
      (root: string, path: string) => Promise<ProjectSourceFileContent>
    >()
    expectTypeOf<StudioTemplateScaffoldRequest>().toEqualTypeOf<{
      targetDir: string
      templateId: DesignTemplateId
    }>()
    expectTypeOf<StudioSourcesApi['scaffoldTemplate']>().toEqualTypeOf<
      (
        targetDir: string,
        templateId: DesignTemplateId,
      ) => Promise<StudioTemplateScaffoldResult>
    >()
    expectTypeOf<StudioSourceWriteRequest['expectedMtimeMs']>().toEqualTypeOf<
      number | undefined
    >()
    expectTypeOf<Parameters<StudioSourcesApi['writeFile']>>().toEqualTypeOf<
      [string, string, string, number?]
    >()
    expectTypeOf<StudioSourcesApi['diffWorkspace']>().toEqualTypeOf<
      (root: string, workspace: string) => Promise<WorkspaceSourceDiffResult>
    >()
    expectTypeOf<StudioSourcesApi['readWorkspaceStepLog']>().toEqualTypeOf<
      (request: WorkspaceStepLogTailRequest) => Promise<WorkspaceStepLogTailResult>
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
      'studio-sources:read-workspace-step-log',
      'studio-sources:scaffold-template',
    ])
  })
})
