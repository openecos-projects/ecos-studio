import { expect, it } from 'vitest'
import type { ProjectSourceFileEntry } from '@ecos-studio/shared'
import { readProjectHubRoute } from '../project-hub/projectHubRoute'
import {
  groupProjectSourceFiles,
  parseUnifiedSourceDiff,
  projectSourceLanguage,
} from './projectSourcesModel'

function file(
  relativePath: string,
  category: ProjectSourceFileEntry['category'],
): ProjectSourceFileEntry {
  return { relativePath, name: relativePath, category, sizeBytes: 1, mtimeMs: 0 }
}

it('groups the source file list and filters by case-insensitive path', () => {
  const sources = [
    file('rtl/top.v', 'rtl'),
    file('refs/top.sdc', 'constraints'),
    file('config.toml', 'config'),
    file('top.md', 'doc'),
    file('Makefile', 'other'),
  ]
  expect(groupProjectSourceFiles(sources, '')).toEqual({
    rtl: [sources[0]],
    constraints: [sources[1]],
    config: [sources[2]],
    docs: sources.slice(3),
  })
  expect(groupProjectSourceFiles(sources, 'TOP')).toEqual({
    rtl: [sources[0]],
    constraints: [sources[1]],
    config: [],
    docs: [sources[3]],
  })
})

it.each([
  ['rtl/core.svh', 'systemverilog'],
  ['rtl/top.V', 'systemverilog'],
  ['design.SDC', 'tcl'],
  ['pin.xdc', 'tcl'],
  ['settings.toml', 'ini'],
  ['data.json', 'json'],
  ['README.md', 'markdown'],
  ['project.yaml', 'plaintext'],
])('maps %s to Monaco language %s', (path, language) => {
  expect(projectSourceLanguage(path)).toBe(language)
})

it('distinguishes body content from file headers and hunk ranges', () => {
  const lines =
    '--- workspace/a.v\n+++ project/a.v\n@@ -1,2 +1,2 @@\n---removed\n+++added\n \n'
  expect(parseUnifiedSourceDiff(lines).map(({ kind }) => kind)).toEqual([
    'header',
    'header',
    'hunk',
    'removed',
    'added',
    'context',
  ])
})

it('reads source deep links and preserves the legacy config sources view', () => {
  expect(
    readProjectHubRoute({
      hubTab: 'sources',
      file: ['rtl/clock module.v', 'ignored'],
      line: '42',
      returnWs: 'ws_01',
      returnWsPath: '/work/ws_01',
    }),
  ).toMatchObject({
    tab: 'sources',
    initialFile: 'rtl/clock module.v',
    initialLine: 42,
    returnId: 'ws_01',
    returnPath: '/work/ws_01',
  })
  for (const line of ['0', '-1', '1.5', '10000000000000000000']) {
    expect(readProjectHubRoute({ line }).initialLine).toBeUndefined()
  }
  expect(readProjectHubRoute({ hubTab: 'config', configView: 'sources' })).toMatchObject({
    tab: 'config',
    config: 'sources',
  })
})
