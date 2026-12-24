// @vitest-environment happy-dom
import { shallowRef } from 'vue'
import { expect, it, vi } from 'vitest'
import type { WorkspaceConfig } from '@ecos-studio/shared'
import { backendWorkspaceOptions } from '@/api/workspace'
import type { DashboardFlowStep } from '@/components/workspace-dashboard/flowDashboardData'
import { buildPpaRecipes } from './ppaRecipes'
import { useWorkbenchFork } from './useWorkbenchFork'

vi.mock('@/composables/useWorkspace', () => ({
  useWorkspace: () => ({ currentProject: { value: null } }),
}))

function options(
  parameters: WorkspaceConfig['parameters'],
  step = 'timing_optimization',
) {
  return backendWorkspaceOptions(
    {
      directory: '/project/candidate',
      pdk: 'ics55',
      pdk_root: '',
      origin_def: '',
      origin_verilog: '',
      rtl_list: [],
      parameters,
      flow_config: { start_step: step, end_step: step, steps: [step] },
    },
    '/project/candidate',
  ).workspaceSpec.parameters
}

function step(id: string): DashboardFlowStep {
  return {
    id,
    path: id,
    label: id,
    status: 'succeeded',
    runtime: '',
    peakMemoryMb: 0,
    checklist: [],
    checkState: 'passed',
    thumbnail: null,
    macroPlacementSource: null,
  }
}

it('carries a hold-only recipe through the fork and the wizard specification without other changes', () => {
  const previous = step('cts')
  const source = step('timing_optimization')
  const forkFromStep = vi.fn(
    async (
      _node: DashboardFlowStep,
      _next: string,
      _parameters?: WorkspaceConfig['parameters'],
    ) => {},
  )
  const { forkRecipe } = useWorkbenchFork({
    nodes: shallowRef([previous, source]),
    forkTargets: shallowRef(new Map([[previous.id, source.id]])),
    manifest: shallowRef(null),
    readPreflight: vi.fn(),
    busy: shallowRef(false),
    openProjectHub: vi.fn(),
    report: vi.fn(),
    forkFromStep,
  })
  const [recipe] = buildPpaRecipes(
    [
      {
        key: 'timing_opt.hold_margin',
        current: 0.1,
        step: source.id,
        firstAffected: source.id,
        support: {
          schemaVersion: 1,
          catalogued: true,
          recommendable: true,
          native: 'supported',
          consumption: 'unknown',
        },
      },
    ],
    { setupWns: -0.1, drcCount: 0 },
  )
  expect(recipe.changes).toHaveLength(1)
  forkRecipe(recipe)
  const expected = recipe.changes[0].proposed
  expect(forkFromStep).toHaveBeenCalledWith(previous, source.id, {
    hold_margin: expected,
  })
  const values = forkFromStep.mock.calls[0][2]!
  expect(options(values)).toEqual({
    ...(options({}) as object),
    'timing_opt.hold_margin': expected,
  })
})

it.each(['Timing optimization', 'timing_optimization', 'Sizer'])(
  'keeps an explicit hold setting for %s',
  (step) => {
    expect(options({ hold_margin: 0.05 }, step)).toEqual({
      ...(options({}, step) as object),
      'timing_opt.hold_margin': 0.05,
    })
  },
)

it('does not send a default, a non-number, or a setting for an inactive stage', () => {
  expect(options({ hold_margin: 0 })).toMatchObject({ 'timing_opt.hold_margin': 0 })
  expect(options({ hold_margin: 0.1 }, 'routing')).toEqual(options({}, 'routing'))
  // A saved wizard draft may come from an older, untyped client.
  expect(options(JSON.parse('{"hold_margin":"0.1"}'))).toEqual(options({}))
  for (const value of [undefined, NaN, Infinity, -1]) {
    expect(options({ hold_margin: value })).toEqual(options({}))
  }
})

it('offers a trial only for a supported numeric change with a safe upstream branch', () => {
  const source = step('cts')
  const first = step('timing_optimization')
  const busy = shallowRef(false)
  const forkFromStep = vi.fn()
  const { canForkSuggestion, forkSuggestion } = useWorkbenchFork({
    nodes: shallowRef([source, first]),
    forkTargets: shallowRef(new Map([[source.id, first.id]])),
    manifest: shallowRef(null),
    readPreflight: vi.fn(),
    busy,
    openProjectHub: vi.fn(),
    report: vi.fn(),
    forkFromStep,
  })
  const change = { key: 'timing_opt.hold_margin', value: 0.05, fromStep: 'timing_opt' }
  expect(canForkSuggestion(change)).toBe(true)
  for (const invalid of [
    { ...change, key: 'unsupported' },
    { ...change, fromStep: 'cts' },
    { ...change, value: -1 },
  ]) {
    expect(canForkSuggestion(invalid)).toBe(false)
    forkSuggestion(invalid)
  }
  busy.value = true
  expect(canForkSuggestion(change)).toBe(false)
  forkSuggestion(change)
  busy.value = false
  forkSuggestion(change)
  expect(forkFromStep).toHaveBeenCalledExactlyOnceWith(source, first.id, {
    hold_margin: 0.05,
  })
})
