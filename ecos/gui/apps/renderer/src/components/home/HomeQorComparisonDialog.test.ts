// @vitest-environment happy-dom
import { mount } from '@vue/test-utils'
import { nextTick } from 'vue'
import { describe, expect, it } from 'vitest'
import { useI18n } from '@/i18n'
import { comparisonFixture } from '@/components/workbench-v2/analysis/analysisFixtures'
import { buildHomeQorDetailModel } from './qorComparisonData'
import HomeQorComparisonDialog from './HomeQorComparisonDialog.vue'
import componentSource from './HomeQorComparisonDialog.vue?raw'

describe('HomeQorComparisonDialog', () => {
  it('preserves the QoR score while labelling old actions as diagnostic references in both languages', async () => {
    const detail = buildHomeQorDetailModel(comparisonFixture())!
    detail.scoring = {
      engine: 'qor-v4',
      profile: 'balanced',
      score: detail.current.score,
      scalarStatus: 'ORANGE',
      feasibility: 'PASS',
      dimensions: [],
      gates: [],
      diagnoses: [],
      evidence: { state: 'HIGH', index: 95, coverage: 1, consistency: 1 },
      power: { totalUw: null, budgetUw: null, sourceKind: null },
      inflation: { iPlace: null, iRoute: null, iTotal: null, congestionSeverity: null },
      prescriptions: [
        {
          priorityRank: 1,
          priorityTier: 1,
          rootCauseCode: 'setup.caused_by_congestion',
          title: 'Review density',
          summary: 'Review placement density',
          rerunFromStep: 'placement',
          recommendedRecipe: null,
          paramPatch: {},
          expectedImpact: 'Check setup slack',
          guardrails: [],
          escalation: null,
          confidence: 'HIGH',
        },
      ],
    }
    const wrapper = mount(HomeQorComparisonDialog, {
      props: { detail, emptyLabel: '', visible: true },
      global: { stubs: { Dialog: { template: '<section><slot /></section>' } } },
    })
    const { setLocale } = useI18n()
    try {
      expect(wrapper.text()).toContain('72.0')
      expect(wrapper.text()).toContain('QoR diagnostic clues')
      expect(wrapper.text()).toContain('For reference only')
      expect(wrapper.text()).toContain('Engineering Analysis → Tuning Advisor')
      expect(wrapper.text()).toContain('Review density')
      setLocale('zh-CN')
      await nextTick()
      expect(wrapper.text()).toContain('72.0')
      expect(wrapper.text()).toContain('QoR 诊断线索 · 仅供参考')
      expect(wrapper.text()).toContain('工程分析 → 调参建议')
    } finally {
      setLocale('en')
      wrapper.unmount()
    }
  })
  it('fills the teleported dialog when maximized instead of keeping the compact height', () => {
    expect(componentSource).toContain('maximizable')
    expect(componentSource).toContain(
      '<!-- Dialog teleports to body; keep maximize layout rules unscoped. -->',
    )
    expect(componentSource).toContain('.qor-detail-dialog.p-dialog-maximized')
    expect(componentSource).toContain('height: 100vh')
    expect(componentSource).toContain(
      '.qor-detail-dialog.p-dialog-maximized .qor-detail-waterfall',
    )
    expect(componentSource).toContain('flex: 1 1 auto')
    expect(componentSource).toContain('height: auto !important')
    expect(componentSource).toContain('max-height: none')
  })
})
