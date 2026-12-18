// @vitest-environment happy-dom
import { defineComponent, h, nextTick } from 'vue';
import { mount } from '@vue/test-utils';
import { describe, expect, it, vi } from 'vitest';
import type { DiagnosticRecord } from '@ecos/error-core';
import {
  createActionHandlerRegistry,
  createEvidenceRendererRegistry,
  DiagnosticCard,
  EcosErrorBoundary,
  EvidenceList,
} from './index.js';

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
  };
}

describe('@ecos/error-ui (SPI-11, SPI-12, Error Boundary)', () => {
  it('renders unknown evidence safely via SafeEvidenceFallback without executing anything (SPI-11)', () => {
    const CustomLayout = defineComponent({
      props: { evidence: { type: Object, required: true } },
      setup(props) {
        return () => h('div', { 'data-testid': 'custom-layout' }, String(props.evidence.layer));
      },
    });

    const registry = createEvidenceRendererRegistry([['layout_marker', CustomLayout]]);
    const wrapper = mount(EvidenceList, {
      props: {
        evidence: sampleRecord().evidence,
        renderers: registry,
      },
    });

    expect(wrapper.find('[data-testid="custom-layout"]').text()).toBe('M2');
    expect(wrapper.find('[data-testid="safe-evidence-fallback"]').exists()).toBe(true);
    expect(wrapper.find('[data-testid="safe-evidence-fallback"]').text()).toContain('future_quantum_heatmap');
  });

  it('executes only registered actions and rejects unknown/malicious actions (SPI-12)', async () => {
    const handler = vi.fn();
    const actions = createActionHandlerRegistry([['export_safe_bundle', handler]]);

    const wrapper = mount(DiagnosticCard, {
      props: {
        record: sampleRecord(),
        audience: 'studio_user',
        actionHandlers: actions,
      },
    });

    expect(wrapper.find('[data-testid="tool-defect-banner"]').text()).toContain('非操作错误');

    await wrapper.find('[data-testid="action-btn-export_safe_bundle"]').trigger('click');
    expect(handler).toHaveBeenCalledTimes(1);

    // Unregistered action button is disabled and direct registry invocation refuses execution
    expect(wrapper.find('[data-testid="action-btn-unregistered_evil_cmd"]').attributes('disabled')).toBeDefined();
    const rejected = await actions.invoke(
      {
        id: 'rm -rf /',
        tier: 'guided',
        label_key: 'x',
        label_fallback: 'x',
      },
      sampleRecord(),
    );
    expect(rejected).toEqual({ executed: false, reason: 'invalid_action_id' });
  });

  it('isolates panel render exceptions inside EcosErrorBoundary and recovers on reset', async () => {
    let shouldCrash = true;
    const BoomChild = defineComponent({
      setup() {
        return () => {
          if (shouldCrash) throw new Error('Viewer panel render crash');
          return h('div', { 'data-testid': 'healthy-child' }, 'OK');
        };
      },
    });

    const wrapper = mount(EcosErrorBoundary, {
      props: { panelName: 'chip-viewer' },
      slots: { default: () => h(BoomChild) },
    });

    await nextTick();
    expect(wrapper.find('[data-testid="ecos-error-boundary"]').exists()).toBe(true);
    expect(wrapper.find('[data-testid="boundary-message"]').text()).toContain('Viewer panel render crash');

    shouldCrash = false;
    await wrapper.find('[data-testid="boundary-reset"]').trigger('click');
    expect(wrapper.find('[data-testid="healthy-child"]').text()).toBe('OK');
  });
});
