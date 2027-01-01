import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ref } from 'vue'
import type { DashboardFlowStep } from '@/components/workspace-dashboard/flowDashboardData'
import { consumeWorkspaceWizardRequest } from '@/utils/workspaceNavigation'
import { nextForkTargets, useStepForkAction } from './useStepForkAction'

const { getIndex, discover, listEntries, readOutputs, showToast } = vi.hoisted(() => ({
  getIndex: vi.fn(),
  discover: vi.fn(),
  listEntries: vi.fn(),
  readOutputs: vi.fn(),
  showToast: vi.fn(),
}))
const currentProject = ref({ path: '/projects/demo/ws_0001' })
const workspaceSession = ref({ sessionId: 'first' })
vi.mock('./useWorkspace', () => ({
  useWorkspace: () => ({ currentProject, workspaceSession, showToast }),
}))
vi.mock('@/api/workspaceResources', () => ({ getWorkspaceResourceIndexApi: getIndex }))
vi.mock('@/api/workspace', () => ({ readWorkspaceStepOutputsApi: readOutputs }))
vi.mock('@/utils/projectManagementRead', () => ({
  discoverProjectForWorkspace: discover,
  listProjectManagementEntries: listEntries,
}))

const directory = '/projects/demo/ws_0001'
const step: DashboardFlowStep = {
  id: 'place',
  path: 'place',
  label: 'Place',
  status: 'succeeded',
  runtime: '',
  peakMemoryMb: null,
  checklist: [],
  checkState: 'passed',
  thumbnail: null,
  macroPlacementSource: null,
}
const output = (extension: string) => ({
  path: `${directory}/place/output/demo.${extension}`,
  exists: true,
})
function index(resources: Record<string, unknown> = {}, name = 'place') {
  return {
    root: directory,
    flow: { steps: [{ name, resources: { output: resources } }] },
  }
}

describe('fork from step', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    consumeWorkspaceWizardRequest()
    workspaceSession.value.sessionId = 'first'
    getIndex.mockResolvedValue(index({ def: output('def'), verilog: output('v') }))
    discover.mockResolvedValue({
      name: 'Demo',
      project_id: 'demo',
      design_name: 'gcd',
      root_path: '/projects/demo',
      base_design: { sdc: 'rtl/design.sdc' },
      workspaces: [{ workspace_id: 'ws_0001', workspace_path: directory }],
    })
    readOutputs.mockResolvedValue({ sdc: output('sdc') })
    listEntries.mockResolvedValue(['ws_0001', 'ws_0002'])
  })

  it.each([
    'preplace',
    'diff_opt',
    'diff_sizing',
    'legalization',
    'timing_optimization',
    'lec@diff_opt',
  ])('blocks historical forks involving %s', async (id) => {
    const retired = { ...step, id }
    expect(nextForkTargets([step, retired, { ...step, id: 'cts' }]).size).toBe(0)
    const { forkFromStep } = useStepForkAction()
    await forkFromStep(retired, 'cts')
    await forkFromStep(step, id)
    expect(getIndex).not.toHaveBeenCalled()
  })

  it('selects the next valid runtime stage and excludes terminal or inserted steps', () => {
    const steps = [
      { ...step, id: 'synthesis', path: 'synthesis' },
      { ...step, id: 'lec@synthesis', path: 'lec@synthesis' },
      { ...step, id: 'pre_floorplan', path: 'pre_floorplan' },
      step,
      ...['postRouteLec', 'route', 'Harden', 'Signoff'].map((id) => ({
        ...step,
        id,
        path: id,
      })),
    ]
    expect([...nextForkTargets(steps)]).toEqual([
      ['route', 'Harden'],
      ['place', 'route'],
      ['pre_floorplan', 'place'],
      ['synthesis', 'pre_floorplan'],
    ])
    expect(nextForkTargets([step]).size).toBe(0)
  })

  it('opens the registered project wizard with real output, SDC, and an unused target directory', async () => {
    await useStepForkAction().forkFromStep(step, 'route')
    expect(consumeWorkspaceWizardRequest()?.initialConfig).toMatchObject({
      directory: '/projects/demo/ws_0003',
      lockWorkspaceDirectory: true,
      origin_def: output('def').path,
      origin_verilog: output('v').path,
      sdc: output('sdc').path,
      project_context: { project_id: 'demo', project_root: '/projects/demo' },
      source_context: { workspaceId: 'ws_0001', outputType: 'def', startStep: 'route' },
      parameters: { design: 'gcd', start_step: 'route', end_step: 'Harden' },
    })
    expect(showToast).not.toHaveBeenCalled()
  })

  it('warns when outputs or project registration are unavailable', async () => {
    const { forkFromStep } = useStepForkAction()
    getIndex.mockResolvedValueOnce(index())
    await forkFromStep(step, 'route')
    expect(showToast).toHaveBeenLastCalledWith(
      expect.objectContaining({ detail: expect.stringContaining('DEF and Verilog') }),
    )
    discover.mockResolvedValueOnce(null)
    await forkFromStep(step, 'route')
    expect(showToast).toHaveBeenLastCalledWith(
      expect.objectContaining({ detail: expect.stringContaining('not registered') }),
    )
    expect(consumeWorkspaceWizardRequest()).toBeNull()
  })

  it('preserves exact floorplan source and successor IDs and both physical inputs', async () => {
    getIndex.mockResolvedValueOnce(
      index({ def: output('def'), verilog: output('v') }, 'preFloorplan'),
    )
    await useStepForkAction().forkFromStep(
      { ...step, id: 'preFloorplan', path: 'preFloorplan' },
      'macroPlacement',
    )
    expect(consumeWorkspaceWizardRequest()?.initialConfig).toMatchObject({
      origin_def: output('def').path,
      origin_verilog: output('v').path,
      source_context: { step: 'preFloorplan', startStep: 'macroPlacement' },
      parameters: { start_step: 'macroPlacement' },
    })
  })

  it('ignores inserted or unregistered successor step IDs', async () => {
    await useStepForkAction().forkFromStep(step, 'lec@synthesis')
    await useStepForkAction().forkFromStep(step, 'CustomPhysicalEntry')
    expect(consumeWorkspaceWizardRequest()).toBeNull()
    expect(getIndex).not.toHaveBeenCalled()
  })

  it('forks a pinned ECC synthesis ledger past lec@synthesis into pre_floorplan with netlist only', async () => {
    const synthStep: DashboardFlowStep = {
      ...step,
      id: 'synthesis',
      path: 'synthesis',
      label: 'Synthesis',
    }
    const ledger: DashboardFlowStep[] = [
      synthStep,
      { ...step, id: 'lec@synthesis', path: 'lec@synthesis', label: 'LEC' },
      { ...step, id: 'pre_floorplan', path: 'pre_floorplan', label: 'Pre Floorplan' },
    ]
    const nextStep = nextForkTargets(ledger).get('synthesis')
    expect(nextStep).toBe('pre_floorplan')
    getIndex.mockResolvedValueOnce(index({ verilog: output('v') }, 'synthesis'))
    await useStepForkAction().forkFromStep(synthStep, nextStep!)
    expect(consumeWorkspaceWizardRequest()?.initialConfig).toMatchObject({
      origin_verilog: output('v').path,
      source_context: {
        step: 'synthesis',
        outputType: 'verilog',
        startStep: 'pre_floorplan',
      },
      parameters: { start_step: 'pre_floorplan', end_step: 'Harden' },
    })
    expect(showToast).not.toHaveBeenCalled()
  })

  it.each([
    ['macroPlacement', { verilog: output('v') }, 'DEF'],
    ['macro_placement', { verilog: output('v') }, 'DEF'],
    ['route', { def: output('def') }, 'Verilog'],
    ['preFloorplan', { def: output('def') }, 'Verilog'],
    ['pre_floorplan', { def: output('def') }, 'Verilog'],
  ])('requires the correct artifacts for %s', async (next, resources, missing) => {
    getIndex.mockResolvedValueOnce(index(resources))
    await useStepForkAction().forkFromStep(step, next)
    expect(showToast).toHaveBeenCalledWith(
      expect.objectContaining({
        detail: `This step is missing readable output required by the next step: ${missing}.`,
      }),
    )
    expect(consumeWorkspaceWizardRequest()).toBeNull()
  })

  it.each(['preFloorplan', 'pre_floorplan', 'Floorplan'])(
    'accepts netlist-only input for %s',
    async (next) => {
      getIndex.mockResolvedValueOnce(index({ verilog: output('v') }))
      await useStepForkAction().forkFromStep(step, next)
      expect(consumeWorkspaceWizardRequest()?.initialConfig).toMatchObject({
        origin_verilog: output('v').path,
        source_context: { outputType: 'verilog', startStep: next },
      })
    },
  )

  it('resolves committed relative SDC paths from the source workspace', async () => {
    readOutputs.mockResolvedValueOnce({
      directory: '.',
      sdc: { path: 'constraints/design.sdc', exists: true },
    })
    await useStepForkAction().forkFromStep(step, 'route')
    expect(consumeWorkspaceWizardRequest()?.initialConfig?.sdc).toBe(
      `${directory}/constraints/design.sdc`,
    )
  })

  it('resolves fallback manifest SDC paths from the project root', async () => {
    readOutputs.mockResolvedValueOnce({ directory: '.', sdc: null })
    await useStepForkAction().forkFromStep(step, 'route')
    expect(consumeWorkspaceWizardRequest()?.initialConfig?.sdc).toBe(
      '/projects/demo/rtl/design.sdc',
    )
  })

  it('ignores an output result after the workspace switches', async () => {
    const task = useStepForkAction().forkFromStep(step, 'route')
    workspaceSession.value.sessionId = 'second'
    await task
    expect(consumeWorkspaceWizardRequest()).toBeNull()
    expect(listEntries).not.toHaveBeenCalled()
  })
})
