// @vitest-environment happy-dom
import { mount } from '@vue/test-utils'
import { createPinia } from 'pinia'
import ToastService from 'primevue/toastservice'
import { expect, it } from 'vitest'
import { createMemoryHistory, createRouter } from 'vue-router'
import type { BackendWorkspaceQorComparison } from '@/composables/useBackendWorkspaceQor'
import EngineeringAnalysisHub from './EngineeringAnalysisHub.vue'

it('shows unverified progress alongside the unrated QoR pill until ECC rates the run', async () => {
  const comparison: BackendWorkspaceQorComparison = {
    workspaceId: 'current',
    workspaceName: 'Current',
    available: true,
    score: null,
    scalarStatus: 'NOT_RATED',
    baselineWorkspaceId: null,
    baselineWorkspaceName: null,
    baselineScore: null,
    baselineScalarStatus: 'NOT_RATED',
    isBaselineWorkspace: false,
    metrics: [],
    deltas: [],
    qorSnapshotExtension: {
      schemaVersion: 1,
      scoringEngine: 'qor-v4',
      status: 'available',
      score: null,
      scalarStatus: 'NOT_RATED',
      interimScore: 84.5,
      interimStatus: 'YELLOW',
      profile: 'balanced',
      qphys: {},
      feasibility: { status: 'NOT_VERIFIED', gates: [] },
      diagnoses: [],
      artifactIds: [],
      evidence: {
        index: null,
        state: 'NOT_VERIFIED',
        integrity: null,
        coverage: null,
        consistency: null,
      },
      inflation: {
        iPlace: null,
        iRoute: null,
        iTotal: null,
        congestionSeverity: null,
        compatibilityStatus: 'UNAVAILABLE',
      },
      power: { totalUw: null, budgetUw: null, sourceKind: null, corner: null },
    },
  }
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/', component: { render: () => null } }],
  })
  const wrapper = mount(EngineeringAnalysisHub, {
    props: { tab: 'qor', comparison, findings: [], steps: [] },
    global: { plugins: [createPinia(), ToastService, router] },
  })
  expect(wrapper.get('strong.wb-pill').text()).toBe('Current · QoR —')
  expect(wrapper.findAll('.wb-pill').map((pill) => pill.text())).toContain(
    'Interim · 84.5 (unverified)',
  )
  await wrapper.setProps({
    comparison: { ...comparison, score: 91, scalarStatus: 'GREEN' },
  })
  expect(wrapper.get('strong.wb-pill').text()).toBe('Current · QoR 91')
  expect(wrapper.text()).not.toContain('unverified')
  wrapper.unmount()
})
