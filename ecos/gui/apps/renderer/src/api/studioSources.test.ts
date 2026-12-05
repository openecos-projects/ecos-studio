import { afterEach, describe, expect, it, vi } from 'vitest'
import { studioSourcesApi } from './studioSources'

afterEach(() => vi.unstubAllGlobals())

describe('studioSourcesApi', () => {
  it('forwards source operations to the exposed desktop API', async () => {
    const root = '/work/design'
    const path = 'rtl/top.sv'
    const workspace = '/work/design/ws_1'
    const request = { projectRoot: root, workspacePath: workspace, stepName: 'STA' }
    const tail = {
      found: true,
      fileName: 'STA.log',
      content: 'WNS -0.12',
      truncated: false,
    }
    const sources = {
      readWorkspaceStepLog: vi.fn().mockResolvedValue(tail),
      listFiles: vi.fn().mockResolvedValue({ files: [], truncated: false }),
      readFile: vi.fn().mockResolvedValue({ relativePath: path, content: 'old' }),
      writeFile: vi.fn().mockResolvedValue({ relativePath: path }),
      searchFiles: vi.fn().mockResolvedValue({ hits: [], truncated: false }),
      diffWorkspace: vi.fn().mockResolvedValue({ files: [], hasChanges: false }),
    }
    vi.stubGlobal('window', { ecosDesktop: { studioSources: sources } })
    await expect(studioSourcesApi.listFiles(root)).resolves.toEqual({
      files: [],
      truncated: false,
    })
    await expect(studioSourcesApi.readFile(root, path)).resolves.toMatchObject({
      content: 'old',
    })
    await studioSourcesApi.writeFile(root, path, 'new')
    await studioSourcesApi.searchFiles(root, 'new')
    await studioSourcesApi.diffWorkspace(root, workspace)
    await expect(studioSourcesApi.readWorkspaceStepLog(request)).resolves.toEqual(tail)
    expect(sources.readWorkspaceStepLog).toHaveBeenCalledWith(request)
    expect(sources.listFiles).toHaveBeenCalledWith(root)
    expect(sources.readFile).toHaveBeenCalledWith(root, path)
    expect(sources.writeFile).toHaveBeenCalledWith(root, path, 'new')
    expect(sources.searchFiles).toHaveBeenCalledWith(root, 'new')
    expect(sources.diffWorkspace).toHaveBeenCalledWith(root, workspace)
  })

  it('fails clearly when the desktop source bridge is unavailable', async () => {
    vi.stubGlobal('window', undefined)
    await expect(studioSourcesApi.listFiles('/work')).rejects.toThrow('desktop')
  })
})
