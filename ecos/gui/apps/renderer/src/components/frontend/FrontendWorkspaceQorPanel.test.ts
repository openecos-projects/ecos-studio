// @vitest-environment happy-dom
import { useI18n } from '@/i18n'
import { mount } from '@vue/test-utils'
import { createPinia } from 'pinia'
import { describe, expect, it, beforeEach, afterEach } from 'vitest'
import FrontendWorkspaceQorPanel from './FrontendWorkspaceQorPanel.vue'
import { useCopilotStore } from '@/stores/copilotStore'
import {
  parseFrontendStepQorArtifacts,
  type FrontendStepQorAnalysis,
} from '@/utils/frontendQor'

beforeEach(() => useI18n().setLocale('zh-CN'))
afterEach(() => useI18n().setLocale('en'))

describe('FrontendWorkspaceQorPanel', () => {
  it('renders input snapshot metadata when a valid QoR result has no score', () => {
    const fingerprint = 'a'.repeat(64)
    const qor: FrontendStepQorAnalysis = {
      ...parseFrontendStepQorArtifacts(null),
      status: 'pass',
      analysisStatus: 'valid',
      available: true,
      comparisonFingerprint: 'comparison',
      inputFingerprint: fingerprint,
      score: null,
      metrics: [],
      gates: [],
      hotspots: [],
    }

    const wrapper = mount(FrontendWorkspaceQorPanel, {
      props: { qor, stepLabel: 'Prepare' },
    })

    expect(wrapper.findComponent({ name: 'FrontendQorScoreBreakdown' }).exists()).toBe(
      false,
    )
    expect(wrapper.text()).toContain('输入快照')
    expect(wrapper.text()).toContain('已跟踪')
    expect(wrapper.find('code').text()).toBe(fingerprint)
  })

  it('shows coverage and clockless badges, emits source jumps, and seeds case diagnostics', async () => {
    const pinia = createPinia()
    const store = useCopilotStore(pinia)
    const qor = parseFrontendStepQorArtifacts(null, {
      handoff: { design: { clock_port_source: 'none' } },
      coverage: {
        status: 'ok',
        by_ownership: { design: { line: { covered: 9, total: 12 } } },
      },
      cases: [{ name: 'reset_timeout', ok: false }],
      review: {
        issues: [
          {
            severity: 'warning',
            category: 'timing',
            detail: 'Long mux chain',
            source: 'rtl/mux.sv',
            line: 12,
          },
        ],
      },
    })
    const wrapper = mount(FrontendWorkspaceQorPanel, {
      global: { plugins: [pinia] },
      props: { qor, stepLabel: 'Simulation' },
    })

    expect(wrapper.text()).toContain('行覆盖率 75%')
    expect(wrapper.get('[title="no_clock"]').text()).toBe('无时钟')
    const sourceLink = wrapper.get('.workspace-qor__source')
    expect(sourceLink.text()).toBe('rtl/mux.sv:12')
    await sourceLink.trigger('click')
    expect(wrapper.emitted('jump-to-source')).toEqual([
      [{ file: 'rtl/mux.sv', line: 12 }],
    ])

    const [finding, failedCase] = wrapper.findAll('.diagnostic-button')
    expect(finding!.text()).toBe('交给 Copilot 诊断')
    await finding!.trigger('click')
    expect(store.open).toBe(true)
    expect(store.draft).toContain('rtl/mux.sv:12')
    await failedCase!.trigger('click')
    expect(store.draft).toContain('reset_timeout')
    expect(store.draft).toContain('行覆盖率 75%')
    expect(store.turns).toEqual([])
  })
})
