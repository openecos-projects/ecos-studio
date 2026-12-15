// @vitest-environment happy-dom

import { mount, type VueWrapper } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, ref } from 'vue'
import { useDesignReportExport } from './useDesignReportExport'

const mockGetIndex = vi.fn()
const mockReadFlow = vi.fn()
const mockReadParameters = vi.fn()
const mockReadOptionalProjectTextFile = vi.fn()
const mockRequestProjectPathAccess = vi.fn()
const mockSaveFile = vi.fn()
const mockWriteProjectTextFile = vi.fn()
const mockGetVersions = vi.fn()
const mockRuntimeSnapshot = vi.fn()

vi.mock('@/platform/desktop', () => ({
  getDesktopApi: () => ({
    app: {
      getVersions: mockGetVersions,
    },
    workspaceResources: {
      getIndex: mockGetIndex,
      readFlow: mockReadFlow,
      readParameters: mockReadParameters,
    },
    workspace: {
      readOptionalProjectTextFile: mockReadOptionalProjectTextFile,
      writeProjectTextFile: mockWriteProjectTextFile,
      requestProjectPathAccess: mockRequestProjectPathAccess,
    },
    dialog: {
      saveFile: mockSaveFile,
    },
    ecc: { runtime: { snapshot: mockRuntimeSnapshot } },
  }),
}))

describe('useDesignReportExport', () => {
  const currentProject = ref<{
    path?: string
    name?: string
    designTool?: string
  } | null>(null)
  const showToast = vi.fn()

  let host: VueWrapper | undefined

  function mountReportExport(options: Parameters<typeof useDesignReportExport>[0]) {
    let report!: ReturnType<typeof useDesignReportExport>
    host = mount(
      defineComponent({
        setup() {
          report = useDesignReportExport(options)
          return () => null
        },
      }),
    )
    return report
  }

  afterEach(() => {
    host?.unmount()
    host = undefined
    vi.restoreAllMocks()
  })

  beforeEach(() => {
    vi.clearAllMocks()
    currentProject.value = null
    mockGetVersions.mockResolvedValue({
      gui: '0.1.0-alpha.8',
      ecc: '1.4.2',
      eccTools: 'ecc-fe',
    })
    mockGetIndex.mockResolvedValue({
      design: 'gcd',
      topModule: 'gcd',
      pdk: 'ic55',
      home: {
        flowJson: { exists: true, path: 'home/flow.json' },
        parametersJson: { exists: true, path: 'home/parameters.json' },
      },
      flow: {
        steps: [
          {
            name: 'Synthesis_yosys',
            tool: 'Yosys',
            state: 'Success',
            runtime: '0:0:30',
            directory: '/projects/gcd/ws_001/Synthesis_yosys',
            resources: {
              analysis: {
                metrics: {
                  exists: true,
                  path: '/projects/gcd/ws_001/Synthesis_yosys/analysis/qor_metrics.json',
                },
              },
              feature: {
                stat: {
                  exists: true,
                  path: '/projects/gcd/ws_001/Synthesis_yosys/feature/Synthesis_stat.json',
                },
              },
            },
          },
        ],
      },
    })
    mockReadFlow.mockResolvedValue({
      design: 'gcd',
      pdk: 'ic55',
      steps: [
        {
          name: 'Synthesis_yosys',
          tool: 'Yosys',
          state: 'Success',
          runtime: '0:0:30',
          'peak memory (mb)': 120,
        },
      ],
    })
    mockReadParameters.mockResolvedValue({
      Design: 'gcd',
      PDK: 'ic55',
      CLOCK_PERIOD: 10.0,
    })
    mockRuntimeSnapshot.mockResolvedValue({
      engineeringSnapshot: {
        artifacts: [],
        cause: 'workspace.created',
        checklist: { items: [] },
        flow: { steps: [] },
        hotspotPreview: { hotspotCount: 0, hotspots: [], hotspotsTruncated: false },
        metrics: [],
        parameters: {},
        schemaVersion: 6,
        signoffAssessment: { groups: [], risks: [], status: 'ready' },
        timingPreview: { issueCount: 0, issues: [], issuesTruncated: false },
        workspaceId: 'workspace-1',
        workspaceRevision: 1,
      },
      flow: { steps: [] },
      parameters: { Design: 'gcd', PDK: 'ic55' },
    })
    mockRequestProjectPathAccess.mockImplementation(async (p: string) => p)
    mockReadOptionalProjectTextFile.mockImplementation(async (p: string) => {
      if (p.includes('qor_metrics.json')) {
        return JSON.stringify({
          schema_version: 3,
          metrics: [
            { id: 'instance_count', value: 572 },
            { id: 'die_area', value: 100000 },
          ],
        })
      }
      return null
    })
  })

  it('loads Backend configuration from ECC instead of Workspace JSON files', async () => {
    currentProject.value = {
      path: '/projects/gcd/ws_001',
      name: 'gcd_run',
      designTool: 'backend',
    }
    const composable = mountReportExport({
      currentProject,
      showToast,
      workspaceSession: ref({ state: 'active', workspaceId: 'workspace-1' }),
    })

    composable.openDesignReportExport('text')
    await vi.waitFor(() => expect(composable.loading.value).toBe(false))

    expect(mockRuntimeSnapshot).toHaveBeenCalledWith({
      workspaceHandle: 'workspace-1',
    })
    expect(mockReadFlow).not.toHaveBeenCalled()
    expect(mockReadParameters).not.toHaveBeenCalled()
    // v6 snapshots carry no inlined analysis payloads; backend workspaces scan
    // the same bounded artifact paths inside the workspace instead.
    expect(mockRequestProjectPathAccess).toHaveBeenCalled()
    const requestedPaths = mockRequestProjectPathAccess.mock.calls.map(
      ([path]) => path as string,
    )
    expect(requestedPaths.every((path) => path.startsWith('/projects/gcd/ws_001/'))).toBe(
      true,
    )
    expect(composable.reportData.value?.design.designName).toBe('gcd_run')
  })

  it('falls back to persisted workspace files when the backend runtime is inactive', async () => {
    currentProject.value = {
      path: '/projects/gcd/ws_001',
      name: 'gcd_run',
      designTool: 'backend',
    }
    mockReadOptionalProjectTextFile.mockImplementation(async (path: string) => {
      if (path.endsWith('/home/flow.json')) {
        return JSON.stringify({ steps: [{ name: 'Synthesis', state: 'Success' }] })
      }
      if (path.endsWith('/home/parameters.json')) {
        return JSON.stringify({ Design: 'gcd', CLOCK_PERIOD: 10 })
      }
      return null
    })

    const composable = mountReportExport({
      currentProject,
      showToast,
      workspaceSession: ref({ state: 'closed', workspaceId: '' }),
    })

    composable.openDesignReportExport('text')
    await vi.waitFor(() => expect(composable.loading.value).toBe(false))

    expect(composable.error.value).toBe('')
    expect(composable.reportData.value?.design.designName).toBe('gcd_run')
    expect(mockRuntimeSnapshot).not.toHaveBeenCalled()
    expect(mockReadOptionalProjectTextFile).toHaveBeenCalledWith(
      '/projects/gcd/ws_001/home/flow.json',
    )
  })

  it('falls back to persisted workspace files when the backend runtime snapshot fails', async () => {
    currentProject.value = {
      path: '/projects/gcd/ws_001',
      name: 'gcd_run',
      designTool: 'backend',
    }
    mockRuntimeSnapshot.mockRejectedValue(new Error('runtime unavailable'))
    mockReadOptionalProjectTextFile.mockImplementation(async (path: string) => {
      if (path.endsWith('/home/flow.json')) {
        return JSON.stringify({ steps: [{ name: 'Synthesis', state: 'Success' }] })
      }
      return null
    })

    const composable = mountReportExport({
      currentProject,
      showToast,
      workspaceSession: ref({ state: 'active', workspaceId: 'workspace-1' }),
    })

    composable.openDesignReportExport('text')
    await vi.waitFor(() => expect(composable.loading.value).toBe(false))

    expect(composable.error.value).toBe('')
    expect(composable.reportData.value?.design.designName).toBe('gcd_run')
    expect(mockReadOptionalProjectTextFile).toHaveBeenCalledWith(
      '/projects/gcd/ws_001/home/flow.json',
    )
  })

  it('loads workspace data and generates report content on openDesignReportExport', async () => {
    currentProject.value = {
      path: '/projects/gcd/ws_001',
      name: 'gcd_run',
      designTool: 'frontend',
    }
    const composable = mountReportExport({
      currentProject,
      showToast,
    })

    composable.openDesignReportExport('latex')
    expect(composable.dialogVisible.value).toBe(true)
    expect(composable.selectedFormat.value).toBe('latex')

    await vi.waitFor(() => expect(composable.loading.value).toBe(false))

    expect(composable.reportData.value).toBeDefined()
    expect(composable.reportData.value?.design.designName).toBe('gcd')
    expect(composable.generatedContent.value).toContain('\\begin{table}')
    expect(composable.generatedContent.value).toContain('gcd')

    composable.selectedFormat.value = 'markdown'
    expect(composable.generatedContent.value).toContain('# Design Summary Report: gcd')

    composable.selectedFormat.value = 'typst'
    expect(composable.generatedContent.value).toContain('#figure(')

    composable.selectedFormat.value = 'csv'
    expect(composable.generatedContent.value).toContain('Category,Metric,Value')

    composable.selectedFormat.value = 'text'
    expect(composable.generatedContent.value).toContain('ECOS STUDIO — DESIGN SUMMARY')
  })

  it('loads PDK metadata from its explicit project file', async () => {
    currentProject.value = {
      path: '/projects/gcd/ws_001',
      name: 'gcd_run',
      designTool: 'frontend',
    }
    mockReadOptionalProjectTextFile.mockImplementation(async (path: string) => {
      if (path.endsWith('/home/pdk.json')) {
        return JSON.stringify({
          pdk_version: 'v2.1.0',
          pdk_commit: '1234567890abcdef',
        })
      }
      return null
    })
    const composable = mountReportExport({ currentProject, showToast })

    composable.openDesignReportExport('text')
    await vi.waitFor(() => expect(composable.loading.value).toBe(false))

    expect(composable.reportData.value?.design.pdkVersion).toBe('v2.1.0')
    expect(composable.reportData.value?.design.pdkCommit).toBe('1234567890abcdef')
    expect(mockReadOptionalProjectTextFile).toHaveBeenCalledWith(
      '/projects/gcd/ws_001/home/pdk.json',
    )
  })

  it('resolves fallback analysis paths inside the active workspace', async () => {
    const workspacePath = '/projects/gcd/ws_001'
    currentProject.value = {
      path: workspacePath,
      name: 'gcd_run',
      designTool: 'frontend',
    }
    const composable = mountReportExport({ currentProject, showToast })

    composable.openDesignReportExport()
    await vi.waitFor(() => expect(composable.loading.value).toBe(false))

    const requestedPaths = mockRequestProjectPathAccess.mock.calls.map(
      ([path]) => path as string,
    )
    expect(requestedPaths).toContain(
      `${workspacePath}/sta_ecc/analysis/sta_timing_issues.json`,
    )
    expect(requestedPaths.every((path) => path.startsWith(`${workspacePath}/`))).toBe(
      true,
    )
  })

  it('resolves fallback analysis paths through the flow ledger directories', async () => {
    // A current-era ledger records step directories; the fallback must follow
    // them (and the canonical spelling) instead of any hardcoded stem.
    const workspacePath = '/projects/gcd/ws_001'
    currentProject.value = {
      path: workspacePath,
      name: 'gcd_run',
      designTool: 'frontend',
    }
    mockReadFlow.mockResolvedValue({
      design: 'gcd',
      steps: [
        {
          name: 'synthesis',
          tool: 'yosys',
          state: 'Success',
          directory: '01_synthesis_yosys',
        },
        {
          name: 'route',
          tool: 'ecc',
          state: 'Success',
          directory: '04_routing_ecc',
        },
      ],
    })
    const composable = useDesignReportExport({ currentProject, showToast })

    composable.openDesignReportExport()
    await vi.waitFor(() => expect(composable.loading.value).toBe(false))

    const requestedPaths = mockRequestProjectPathAccess.mock.calls.map(
      ([path]) => path as string,
    )
    // The route spec follows the directory its ledger record records...
    expect(requestedPaths).toContain(
      `${workspacePath}/04_routing_ecc/analysis/qor_metrics.json`,
    )
    // ...and a step without a record falls back to the canonical spelling.
    expect(requestedPaths).toContain(
      `${workspacePath}/19_sta_ecc/analysis/sta_timing_issues.json`,
    )
  })

  it('does not read a path when project access is denied', async () => {
    currentProject.value = {
      path: '/projects/gcd/ws_001',
      name: 'gcd_run',
      designTool: 'frontend',
    }
    mockRequestProjectPathAccess.mockResolvedValue(null)
    const composable = mountReportExport({ currentProject, showToast })

    composable.openDesignReportExport()
    await vi.waitFor(() => expect(composable.loading.value).toBe(false))

    expect(mockRequestProjectPathAccess).toHaveBeenCalled()
    expect(mockReadOptionalProjectTextFile).not.toHaveBeenCalled()
  })

  it('copies content to clipboard and shows success toast', async () => {
    currentProject.value = {
      path: '/projects/gcd/ws_001',
      name: 'gcd_run',
      designTool: 'frontend',
    }
    const composable = mountReportExport({
      currentProject,
      showToast,
    })

    composable.openDesignReportExport('latex')
    await vi.waitFor(() => expect(composable.loading.value).toBe(false))

    const clipboardWrite = vi
      .spyOn(navigator.clipboard, 'writeText')
      .mockResolvedValue(undefined)

    const copied = await composable.copyToClipboard()
    expect(copied).toBe(true)
    expect(clipboardWrite).toHaveBeenCalledWith(composable.generatedContent.value)
    expect(showToast).toHaveBeenCalledWith(
      expect.objectContaining({
        severity: 'success',
        summary: 'Copied to Clipboard',
      }),
    )
  })

  it('saves the current report file using dialog.saveFile and writeProjectTextFile', async () => {
    currentProject.value = {
      path: '/projects/gcd/ws_001',
      name: 'gcd_run',
      designTool: 'frontend',
    }
    const composable = mountReportExport({
      currentProject,
      showToast,
    })

    composable.openDesignReportExport('latex')
    await vi.waitFor(() => expect(composable.loading.value).toBe(false))

    mockSaveFile.mockResolvedValueOnce('/projects/gcd/exports/gcd_summary.tex')
    mockWriteProjectTextFile.mockResolvedValueOnce(undefined)

    const saved = await composable.saveCurrentReport()
    expect(saved).toBe(true)
    expect(mockSaveFile).toHaveBeenCalledWith(
      expect.objectContaining({
        title: expect.stringContaining('TEX'),
        content: composable.generatedContent.value,
      }),
    )
    expect(showToast).toHaveBeenCalledWith(
      expect.objectContaining({
        severity: 'success',
        summary: 'Report Saved',
      }),
    )
  })

  it('exports all 5 formats (.tex, .md, .typ, .csv, .txt) on exportAllFormats', async () => {
    currentProject.value = {
      path: '/projects/gcd/ws_001',
      name: 'gcd_run',
      designTool: 'frontend',
    }
    const composable = mountReportExport({
      currentProject,
      showToast,
    })

    composable.openDesignReportExport()
    await vi.waitFor(() => expect(composable.loading.value).toBe(false))

    mockWriteProjectTextFile.mockResolvedValue(undefined)

    const result = await composable.exportAllFormats()
    expect(result).toBe(true)
    expect(mockWriteProjectTextFile).toHaveBeenCalledTimes(5)
    expect(showToast).toHaveBeenCalledWith(
      expect.objectContaining({
        severity: 'success',
        summary: 'All Formats Exported',
      }),
    )
  })

  it('warns when trying to open export without an active workspace', () => {
    const composable = mountReportExport({
      currentProject,
      showToast,
    })

    composable.openDesignReportExport()
    expect(composable.dialogVisible.value).toBe(false)
    expect(showToast).toHaveBeenCalledWith(
      expect.objectContaining({
        severity: 'warn',
        summary: 'No Workspace Open',
      }),
    )
  })

  it('invalidates in-flight report data when switching workspaces directly from A to B', async () => {
    currentProject.value = {
      path: '/projects/gcd/ws_001',
      name: 'gcd_run',
      designTool: 'frontend',
    }
    const composable = mountReportExport({
      currentProject,
      showToast,
    })

    let resolveFirstFlow!: (value: Record<string, unknown>) => void
    const firstFlowPromise = new Promise<Record<string, unknown>>((resolve) => {
      resolveFirstFlow = resolve
    })

    mockReadFlow
      .mockImplementationOnce(() => firstFlowPromise)
      .mockResolvedValueOnce({
        design: 'aes',
        pdk: 'ic55',
        steps: [
          {
            name: 'Synthesis_yosys',
            tool: 'Yosys',
            state: 'Success',
            runtime: '0:0:45',
          },
        ],
      })

    mockReadParameters
      .mockResolvedValueOnce({ Design: 'gcd' })
      .mockResolvedValueOnce({ Design: 'aes' })

    mockGetIndex
      .mockResolvedValueOnce({ design: 'gcd' })
      .mockResolvedValueOnce({ design: 'aes' })

    // Open export dialog for workspace A (triggers load)
    composable.openDesignReportExport('latex')
    expect(composable.dialogVisible.value).toBe(true)
    expect(composable.loading.value).toBe(true)

    // Switch directly from workspace A to workspace B while A is still in-flight
    currentProject.value = {
      path: '/projects/aes/ws_002',
      name: 'aes_run',
      designTool: 'frontend',
    }
    await Promise.resolve()

    // Resolve the delayed in-flight read for workspace A
    resolveFirstFlow({
      design: 'gcd_stale',
      pdk: 'ic55',
      steps: [],
    })

    // Wait for the new load for workspace B to finish
    await vi.waitFor(() => expect(composable.loading.value).toBe(false))

    // Ensure reportData reflects workspace B only and did not get overwritten or mixed with A
    expect(composable.reportData.value?.design.designName).toBe('aes')
    expect(composable.reportData.value?.design.workspacePath).toBe('/projects/aes/ws_002')
  })

  it('invalidates in-flight report data when dialog is closed', async () => {
    currentProject.value = {
      path: '/projects/gcd/ws_001',
      name: 'gcd_run',
      designTool: 'frontend',
    }
    const composable = mountReportExport({
      currentProject,
      showToast,
    })

    let resolveFlow!: (value: Record<string, unknown>) => void
    const flowPromise = new Promise<Record<string, unknown>>((resolve) => {
      resolveFlow = resolve
    })
    mockReadFlow.mockImplementationOnce(() => flowPromise)

    composable.openDesignReportExport('latex')
    expect(composable.dialogVisible.value).toBe(true)
    expect(composable.loading.value).toBe(true)

    // Close the dialog while load is in flight
    composable.closeDesignReportExport()
    expect(composable.dialogVisible.value).toBe(false)
    expect(composable.reportData.value).toBeNull()

    // Resolve the delayed read
    resolveFlow({ design: 'gcd' })
    await Promise.resolve()

    // reportData remains null because generation was invalidated
    expect(composable.reportData.value).toBeNull()
  })
})
