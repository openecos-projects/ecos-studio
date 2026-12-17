// @vitest-environment happy-dom

import { ics55V2Corners } from '../../../fixtures/ics55V2Corners'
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

  async function loadStepReports(
    name: string,
    files: Record<string, string>,
    parameters = {},
  ) {
    const path = '/projects/gcd/ws_001'
    const directory = '17_custom'
    const prefix = path + '/' + directory + '/'
    currentProject.value = { path, designTool: 'backend' }
    mockReadOptionalProjectTextFile.mockImplementation(async (file: string) => {
      if (file === path + '/home/parameters.json') return JSON.stringify(parameters)
      if (file === path + '/home/flow.json') {
        return JSON.stringify({ steps: [{ name, directory, state: 'Success' }] })
      }
      return file.startsWith(prefix) ? (files[file.slice(prefix.length)] ?? null) : null
    })
    const report = mountReportExport({ currentProject, showToast })
    report.openDesignReportExport('text')
    await vi.waitFor(() => expect(report.loading.value).toBe(false))
    expect(report.error.value).toBe('')
    const reads = mockReadOptionalProjectTextFile.mock.calls
      .map(([file]) => file as string)
      .filter((file) => file.startsWith(prefix))
      .map((file) => file.slice(prefix.length))
    return { data: report.reportData.value, reads }
  }

  const legacyQor = 'data/sta/timing_reporter/qor_summary.rpt'
  const legacyPower = 'data/sta/power_reporter/power.rpt'
  const legacyFiles = {
    [legacyQor]: 'Summary -9 -10 1 100 0 0 0',
    [legacyPower]: 'Total Dynamic Power = 9 mW',
  }

  it('prefers post-synthesis reports and reads each only once', async () => {
    const qor = 'report/post_synthesis/qor_summary.rpt'
    const power = 'report/post_synthesis/power.rpt'
    const { data, reads } = await loadStepReports('synthesis', {
      ...legacyFiles,
      [qor]: 'Summary -0.2 -1 2 100 0 0 0',
      [power]: 'Total Dynamic Power = 2 mW',
    })
    expect(data?.timing.setupWnsNs).toBe(-0.2)
    expect(data?.multiCornerTiming).toContainEqual(
      expect.objectContaining({ corner: 'post_synthesis', setupWnsNs: -0.2 }),
    )
    expect(reads.filter((file) => file.startsWith('data/'))).toEqual([])
    expect(reads.filter((file) => file === qor)).toHaveLength(1)
    expect(reads.filter((file) => file === power)).toHaveLength(1)
  })

  const powerPaths = [
    'report/power_analysis.rpt',
    'report/powerAnalysis.rpt',
    'data/pw/power_reporter/power.rpt',
    legacyPower,
  ]
  it.each(powerPaths)('uses %s in power report priority order', async (file) => {
    const index = powerPaths.indexOf(file)
    const files = Object.fromEntries(
      powerPaths
        .slice(index)
        .map((path, i) => [path, 'Total Dynamic Power = ' + (i + 3) + ' mW']),
    )
    const { data, reads } = await loadStepReports(
      index === 0 ? 'power_analysis' : 'PowerAnalysis',
      files,
    )
    expect(data?.power.totalPowerMw).toBe(3)
    expect(reads.filter((path) => path.endsWith('.rpt'))).toEqual(
      powerPaths.slice(0, index + 1),
    )
  })

  it('exports every ics55-v2 corner and rolls up hold failures from text reports', async () => {
    const files = Object.fromEntries(
      ics55V2Corners.map((corner, i) => [
        `report/${corner}/qor_summary.rpt`,
        i === 12 ? 'Summary 1 0 0 100 -0.5 -1 2' : 'Summary 1 0 0 100 1 0 0',
      ]),
    )
    const { data, reads } = await loadStepReports('sta', files)
    expect(data?.multiCornerTiming.map((row) => row.corner)).toEqual(
      [...ics55V2Corners].sort(),
    )
    expect(
      data?.multiCornerTiming.find((row) => row.corner === 'ML_125/RCbest'),
    ).toMatchObject({
      holdWnsNs: -0.5,
      holdTnsNs: -1,
      violatingEndpointsHold: 2,
      status: 'fail',
    })
    expect(data?.timing.holdWnsNs).toBe(-0.5)
    expect(reads.some((path) => path.endsWith('timing_paths.json'))).toBe(false)
  })

  it('uses a single highest-total power corner across nested JSON and text outputs', async () => {
    const files = Object.fromEntries(
      ics55V2Corners.map((corner, i) => [
        `feature/${corner}/power_summary.json`,
        JSON.stringify({ dynamic_uw: i * 100, leakage_uw: 50 }),
      ]),
    )
    const { data } = await loadStepReports('power_analysis', files)
    expect(data?.power).toMatchObject({
      corner: 'ML_125/RCbest',
      totalPowerMw: 1.25,
      dynamicPowerMw: 1.2,
      leakagePowerMw: 0.05,
    })
    expect(data?.multiCornerTiming).toEqual([])
    delete files['feature/WCL_m40/RCworst/power_summary.json']
    files['report/WCL_m40/RCworst/power.rpt'] =
      'Total Dynamic Power = 2000 µW\nCell Leakage Power = 0 μW'
    const report = await loadStepReports('power_analysis', files)
    expect(report.data?.power).toMatchObject({
      corner: 'WCL_m40/RCworst',
      totalPowerMw: 2,
      dynamicPowerMw: 2,
      leakagePowerMw: 0,
    })
  })

  it('respects configured and aggregate power even when another corner is higher', async () => {
    const files = {
      'feature/TYP_25/TYPICAL/power_summary.json': '{"total_uw":0}',
      'feature/ML_125/RCbest/power_summary.json': '{"total_uw":9000}',
    }
    const configured = await loadStepReports('power_analysis', files, {
      POWER_CORNER: 'TYP_25/TYPICAL',
    })
    expect(configured.data?.power).toMatchObject({
      corner: 'TYP_25/TYPICAL',
      totalPowerMw: 0,
    })
    const aggregate = await loadStepReports('power_analysis', {
      ...files,
      'feature/power_analysis.step.json':
        '{"power_summary":{"dynamic_uw":400,"leakage_uw":100}}',
    })
    expect(aggregate.data?.power).toMatchObject({ corner: null, totalPowerMw: 0.5 })
  })

  it('uses STA corner QoR without probing stale legacy or synthesis reports', async () => {
    const { data, reads } = await loadStepReports('sta', {
      ...legacyFiles,
      'report/MAX_125/Cworst/qor_summary.rpt': 'Summary -0.3 -1 1 100 0 0 0',
    })
    expect(data?.timing.setupWnsNs).toBe(-0.3)
    expect(
      reads.some((file) => file.startsWith('data/') || file.includes('post_synthesis')),
    ).toBe(false)
  })

  it('treats zero slack in a corner JSON summary as populated STA QoR', async () => {
    const { data, reads } = await loadStepReports('STA', {
      ...legacyFiles,
      'feature/TYP_25/TYPICAL/qor_summary.json': JSON.stringify({
        summary: { setup: { wns: 0, tns: 0 } },
      }),
    })
    expect(data?.timing.setupWnsNs).toBe(0)
    expect(reads).not.toContain(legacyQor)
    expect(reads).not.toContain(legacyPower)
  })

  it.each(['Synth', 'STA'])(
    'falls back to legacy %s reports without corner QoR',
    async (step) => {
      const { data, reads } = await loadStepReports(step, {
        ...legacyFiles,
        'feature/MAX_125/Cworst/timing_paths.json': '{"paths":[]}',
        'feature/MAX_125/Cworst/qor_summary.json': '{"schema_version":1,"summary":{}}',
        'report/MAX_125/Cworst/qor_summary.rpt': 'No paths found',
      })
      expect(data?.timing.setupWnsNs).toBe(-9)
      expect(data?.multiCornerTiming).toEqual([])
      expect(reads).toContain(legacyPower)
      expect(reads).toContain(legacyQor)
      if (step === 'STA') {
        expect(data?.power.totalPowerMw).toBe(9)
        expect(reads.indexOf(legacyQor)).toBeGreaterThan(
          reads.indexOf('report/default/qor_summary.rpt'),
        )
      }
    },
  )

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
