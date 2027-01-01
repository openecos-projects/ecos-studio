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

function options(parameters: WorkspaceConfig['parameters'], step = 'cts') {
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
  const previous = step('placement')
  const source = step('cts')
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
        key: 'cts.skew_bound',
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
    'cts.skew_bound': expected,
  })
  const values = forkFromStep.mock.calls[0][2]!
  expect(options(values)).toEqual({
    ...(options({}) as object),
    'cts.skew_bound': String(expected),
  })
})

it.each(['CTS', 'cts'])('keeps an explicit CTS skew bound for %s', (step) => {
  expect(options({ 'cts.skew_bound': 0.05 }, step)).toEqual({
    ...(options({}, step) as object),
    'cts.skew_bound': '0.05',
  })
})

it('does not send a default, a non-number, or a setting for an inactive stage', () => {
  expect(options({ hold_margin: 0.05 })).toEqual(options({}))
  expect(() => options({}, 'timing_optimization')).toThrow('read-only')
  expect(options({ 'cts.skew_bound': 0.1 }, 'routing')).toEqual(options({}, 'routing'))
  // A saved wizard draft may come from an older, untyped client.
  expect(options(JSON.parse('{"cts.skew_bound":"0.1"}'))).toEqual(options({}))
  for (const value of [undefined, NaN, Infinity, -1, 0]) {
    expect(options({ 'cts.skew_bound': value })).toEqual(options({}))
  }
})

it('offers a trial only for a supported numeric change with a safe upstream branch', () => {
  const source = step('placement')
  const first = step('cts')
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
  const change = { key: 'cts.skew_bound', value: 0.05, fromStep: 'cts' }
  expect(canForkSuggestion(change)).toBe(true)
  for (const invalid of [
    { ...change, key: 'unsupported' },
    { ...change, fromStep: 'placement' },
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
    'cts.skew_bound': 0.05,
  })
})
