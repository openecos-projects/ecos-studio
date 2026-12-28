// @vitest-environment happy-dom
import { readFileSync } from 'node:fs'
import { defineComponent, h, nextTick } from 'vue'
import { mount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'
import { decodeDiagnosticInput, type DiagnosticRecord } from '@ecos/error-core'
import {
  createActionHandlerRegistry,
  createEvidenceRendererRegistry,
  DiagnosticCard,
  EcosErrorBoundary,
  EvidenceList,
} from './index.js'

function sampleRecord(overrides: Partial<DiagnosticRecord> = {}): DiagnosticRecord {
  return {
    schema_version: 2,
    occurrence_id: 'diag_01UI00001',
    fingerprint: 'v2:0123456789abcdef0123456789abcdef',
    scope: 'step',
    category: 'tool_crash',
    code: 'tool.segfault',
    severity: 'blocker',
    confidence: 'confirmed',
    origin: 'runtime_fact',
    producer: {
      component: 'ecc',
      adapter: 'ecc_sizer',
      tool: 'sizer',
      tool_version: '0.1.0-alpha',
      rule_id: 'sizer.sigsegv',
      rule_version: 1,
      rule_maturity: 'canonical',
    },
    correlation: { step_id: 'timing_optimization', attempt_id: 'att_9' },
    outcome: {
      execution: 'crashed',
      domain: 'unknown',
      gate: 'not_evaluated',
      integrity: 'unverified',
    },
    termination_refs: ['term_att_9_inv_1'],
    relations: [],
    summary: 'Sizer terminated with SIGSEGV during hold_fix',
    facts: { signal: 11 },
    evidence: [
      {
        type: 'layout_marker',
        artifact_ref: 'step://routing/att_9/drc.json',
        generation_id: 'att_9',
        coordinate_space: 'design_dbu',
        dbu_per_micron: 1000,
        bbox: [10, 20, 30, 40],
        layer: 'M2',
        rule: 'M2.S.1',
      },
      {
        type: 'future_quantum_heatmap',
        artifact_ref: 'step://routing/att_9/heat.bin',
        hotspot_count: 5,
      },
    ],
    actions: [
      {
        id: 'export_safe_bundle',
        tier: 'guided',
        label_key: 'action.export_safe',
        label_fallback: 'Export safe report',
      },
      {
        id: 'unregistered_evil_cmd',
        tier: 'guided',
        label_key: 'action.evil',
        label_fallback: 'Run shell',
      },
    ],
    privacy_tags: {
      sensitivity: 'project',
      data_types: ['runtime'],
      allowed_purposes: ['local_diagnostics', 'platform_ops'],
      handling: ['display'],
    },
    ...overrides,
  }
}

describe('@ecos/error-ui (SPI-11, SPI-12, Error Boundary)', () => {
  it('renders a PlaceOpt tool crash with its original code and summary', () => {
    const record = sampleRecord({
      producer: {
        ...sampleRecord().producer,
        adapter: 'ecc_placeopt',
        tool: 'placeopt',
        rule_id: 'placeopt.sigsegv',
      },
      correlation: { step_id: 'routing', attempt_id: 'att_9' },
      summary: 'PlaceOpt terminated during routing',
    })
    const wrapper = mount(DiagnosticCard, { props: { record, audience: 'studio_user' } })
    expect(wrapper.get('[data-testid="diagnostic-code"]').text()).toBe(record.code)
    expect(wrapper.get('[data-testid="diagnostic-summary"]').text()).toBe(record.summary)
    expect(wrapper.get('.ecos-diagnostic-card__tool').text()).toContain('placeopt')
  })

  it('renders unknown evidence safely via SafeEvidenceFallback without executing anything (SPI-11)', () => {
    const CustomLayout = defineComponent({
      props: { evidence: { type: Object, required: true } },
      setup(props) {
        return () =>
          h('div', { 'data-testid': 'custom-layout' }, String(props.evidence.layer))
      },
    })

    const registry = createEvidenceRendererRegistry([['layout_marker', CustomLayout]])
    const wrapper = mount(EvidenceList, {
      props: {
        evidence: sampleRecord().evidence,
        renderers: registry,
      },
    })

    expect(wrapper.find('[data-testid="custom-layout"]').text()).toBe('M2')
    expect(wrapper.find('[data-testid="safe-evidence-fallback"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="safe-evidence-fallback"]').text()).toContain(
      'future_quantum_heatmap',
    )
  })

  it('executes only registered actions and rejects unknown/malicious actions (SPI-12)', async () => {
    const handler = vi.fn()
    const actions = createActionHandlerRegistry([['export_safe_bundle', handler]])

    const wrapper = mount(DiagnosticCard, {
      props: {
        record: sampleRecord(),
        audience: 'studio_user',
        actionHandlers: actions,
      },
    })

    expect(wrapper.find('[data-testid="tool-defect-banner"]').text()).toContain(
      '非操作错误',
    )

    await wrapper.find('[data-testid="action-btn-export_safe_bundle"]').trigger('click')
    expect(handler).toHaveBeenCalledTimes(1)

    // Unregistered action button is disabled and direct registry invocation refuses execution
    expect(
      wrapper
        .find('[data-testid="action-btn-unregistered_evil_cmd"]')
        .attributes('disabled'),
    ).toBeDefined()
    const rejected = await actions.invoke(
      {
        id: 'rm -rf /',
        tier: 'guided',
        label_key: 'x',
        label_fallback: 'x',
      },
      sampleRecord(),
    )
    expect(rejected).toEqual({ executed: false, reason: 'invalid_action_id' })
  })

  it('isolates panel render exceptions inside EcosErrorBoundary and recovers on reset', async () => {
    let shouldCrash = true
    const BoomChild = defineComponent({
      setup() {
        return () => {
          if (shouldCrash) throw new Error('Viewer panel render crash')
          return h('div', { 'data-testid': 'healthy-child' }, 'OK')
        }
      },
    })

    const wrapper = mount(EcosErrorBoundary, {
      props: { panelName: 'chip-viewer' },
      slots: { default: () => h(BoomChild) },
    })

    await nextTick()
    expect(wrapper.find('[data-testid="ecos-error-boundary"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="boundary-message"]').text()).toContain(
      'Viewer panel render crash',
    )

    shouldCrash = false
    await wrapper.find('[data-testid="boundary-reset"]').trigger('click')
    expect(wrapper.find('[data-testid="healthy-child"]').text()).toBe('OK')
  })

  it('renders a Stage C brand-new plugin DiagnosticRecord in both web_user and studio_user audiences with layout_marker and safe action', async () => {
    // Stage C / GPT §9.3: Prefer the REAL HTTP response body emitted by errors.test.ts when chaining end-to-end!
    const httpBodyPath = process.env.ECOS_STAGE_C_HTTP_BODY_PATH
    const rawFromEnv = process.env.ECOS_STAGE_C_DIAGNOSTIC_JSON
    let record: DiagnosticRecord
    if (httpBodyPath) {
      const httpBody = JSON.parse(readFileSync(httpBodyPath, 'utf8')) as {
        ecos_error?: { diagnostic?: { code?: string } }
        diagnostic?: unknown
      }
      expect(httpBody.ecos_error?.diagnostic?.code).toBeTruthy()
      const decoded = decodeDiagnosticInput(httpBody.diagnostic)
      expect(decoded.status).toBe('native')
      expect(decoded.record).not.toBeNull()
      record = decoded.record!
    } else if (rawFromEnv) {
      const decoded = decodeDiagnosticInput(rawFromEnv)
      expect(decoded.status).toBe('native')
      record = decoded.record!
    } else {
      record = sampleRecord({
        category: 'domain_gate',
        code: 'routing.congestion_infeasible',
        origin: 'native',
        producer: {
          component: 'ecc',
          adapter: 'demo_router',
          tool: 'demo_router',
          tool_version: '1.0.0',
          rule_id: 'demo_router.via_stack_blocked',
          rule_version: 1,
          rule_maturity: 'reviewed',
        },
        outcome: {
          execution: 'failed',
          domain: 'infeasible',
          gate: 'fail',
          integrity: 'unverified',
        },
        summary: 'Demo router via stack blocked on M3-M4',
        evidence: [
          {
            type: 'layout_marker',
            artifact_ref: 'step://demo_via_polish/att_demo_1/markers.json',
            generation_id: 'att_demo_1',
            coordinate_space: 'design_dbu',
            dbu_per_micron: 1000,
            bbox: [120500, 240000, 128000, 248500],
            layer: 'M3',
            rule: 'VIA.M3_M4.BLOCKED',
          },
        ],
        actions: [
          {
            id: 'open_step_log',
            tier: 'guided',
            label_key: 'action.open_step_log',
            label_fallback: 'Inspect demo_router step log',
            ui_target: 'open_log',
          },
        ],
      })
    }

    for (const audience of ['web_user', 'studio_user'] as const) {
      const openLog = vi.fn()
      const locateMarker = vi.fn()
      const MarkerViewer = defineComponent({
        props: { evidence: { type: Object, required: true } },
        setup(props) {
          return () =>
            h(
              'button',
              {
                'data-testid': 'locate-layout-marker',
                onClick: () => locateMarker(props.evidence),
              },
              `${String(props.evidence.layer)}:${String(props.evidence.rule)}`,
            )
        },
      })
      const wrapper = mount(DiagnosticCard, {
        props: {
          record,
          audience,
          evidenceRenderers: createEvidenceRendererRegistry([
            ['layout_marker', MarkerViewer],
          ]),
          actionHandlers: createActionHandlerRegistry([['open_step_log', openLog]]),
        },
      })

      expect(wrapper.find('[data-testid="diagnostic-code"]').text()).toBe(record.code)
      expect(wrapper.find('[data-testid="locate-layout-marker"]').text()).toContain('M3')
      await wrapper.find('[data-testid="locate-layout-marker"]').trigger('click')
      expect(locateMarker).toHaveBeenCalledTimes(1)
      await wrapper.find('[data-testid="action-btn-open_step_log"]').trigger('click')
      expect(openLog).toHaveBeenCalledTimes(1)
    }
  })
})
