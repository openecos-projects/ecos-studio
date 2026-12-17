import { afterEach, it, expect, vi } from 'vitest'
import { aiWorkspaceApi } from './aiWorkspace'

afterEach(() => vi.unstubAllGlobals())
it('passes selections unchanged to the current desktop bridge', async () => {
  const inspectLocalRtl = vi.fn().mockResolvedValue({ files: [] })
  vi.stubGlobal('window', { ecosDesktop: { aiWorkspace: { inspectLocalRtl } } })
  const request = { sourcePaths: ['/local/rtl'], runVerification: false }
  await expect(aiWorkspaceApi.inspectLocalRtl(request)).resolves.toEqual({ files: [] })
  expect(inspectLocalRtl).toHaveBeenCalledWith(request)
})
it('reports a missing desktop namespace', () => {
  vi.stubGlobal('window', { ecosDesktop: {} })
  expect(() => aiWorkspaceApi.pickLocalRtl({ kind: 'files' })).toThrow(/desktop/)
})

it('passes demo options and returns the new workspace location', async () => {
  const result = {
    projectPath: '/demo/gcd',
    workspaceId: 'ws_gcd',
    workspacePath: '/demo/gcd/ws_gcd',
  }
  const createDemoProject = vi.fn().mockResolvedValue(result)
  vi.stubGlobal('window', { ecosDesktop: { aiWorkspace: { createDemoProject } } })
  const request = { templateId: 'gcd', targetDirectory: '/demo' }
  await expect(aiWorkspaceApi.createDemoProject(request)).resolves.toEqual(result)
  expect(createDemoProject).toHaveBeenCalledWith(request)
})
