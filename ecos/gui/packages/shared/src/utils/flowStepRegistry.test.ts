import { describe, expect, it } from 'vitest'
import {
  activeFlowStepCanonicalIds,
  activeFlowStepRegistry,
  isLegacyFlowStep,
  eccFlowStepKey,
  eccCliFlowStepId,
  eccStepDirectoryKey,
  flowStepCanonicalIds,
  flowStepDefinition,
  flowStepLabel,
  flowStepRegistry,
  isLayoutFlowStep,
  isObsoleteFlowStepName,
  normalizeFlowStepName,
  projectStepStatus,
  normalizeProjectManifestFlowStep,
  parseProjectManifestFlowStep,
  sameProjectManifestFlowStep,
} from './flowStepRegistry.ts'
import { ECC_PERSISTED_STEP_NAMES } from '../contracts/eccFlowSteps.ts'

describe('flow step registry', () => {
  it('uses the Workbench cancellation diagnostics for project steps', () => {
    expect(projectStepStatus('Incomplete', { code: 'operation.cancelled' })).toBe(
      'cancelled',
    )
    expect(projectStepStatus('Failed', { summary: 'Canceled by user' })).toBe('cancelled')
    expect(projectStepStatus('Incomplete')).toBe('failed')
    expect(projectStepStatus('Canceled')).toBe('cancelled')
    expect(projectStepStatus('Reused')).toBe('reused')
  })

  it.each([
    ['placement', 'placement'],
    ['CTS', 'cts'],
    ['routing', 'routing'],
    ['legalization', 'legalization'],
    ['timing_optimization', 'timing_optimization'],
    ['diff_sizing', 'diff_sizing'],
    ['place', 'placement'],
    ['route', 'routing'],
    ['sizer', 'timing_optimization'],
    ['postRouteLec', 'post_route_lec'],
    ['lec@timing_optimization', 'lec@timing_optimization'],
  ])('resolves the CLI selector %s to %s', (input, expected) => {
    expect(eccFlowStepKey(input)).toBe(eccFlowStepKey(expected))
    expect(eccCliFlowStepId(input)).toBe(expected)
  })

  it('resolves known ECC step directory names without rewriting unknown selectors', () => {
    expect(eccStepDirectoryKey('05_placement_placeopt')).toBe('placement')
    expect(eccStepDirectoryKey('06_cts_placeopt')).toBe('cts')
    expect(eccStepDirectoryKey('07_routing_placeopt')).toBe('routing')
    expect(eccStepDirectoryKey('08_filler_ecc')).toBe('filler')
    expect(eccStepDirectoryKey('12_post_route_lec_kepler_formal')).toBe('postroutelec')
    expect(eccStepDirectoryKey('place_dreamplace')).toBe('placement')
    expect(eccStepDirectoryKey('routing_magic')).toBeNull()
    expect(eccStepDirectoryKey('01_cts')).toBeNull()
    expect(eccStepDirectoryKey('lec@synthesis')).toBeNull()
    expect(eccStepDirectoryKey('ecc')).toBeNull()
    // Global eccCliFlowStepId preserves unknown runtime-specific selectors verbatim.
    expect(eccCliFlowStepId('routing_magic')).toBe('routing_magic')
    expect(eccCliFlowStepId('01_cts')).toBe('01_cts')
  })

  it('separates historical cards from the executable steps', () => {
    expect(activeFlowStepCanonicalIds).toEqual(
      flowStepCanonicalIds.filter((id) => !isLegacyFlowStep(id)),
    )
    expect(
      activeFlowStepRegistry
        .flatMap((step) => step.eccNames)
        .filter((name) => name !== 'lec'),
    ).toHaveLength(17)
    expect(
      activeFlowStepRegistry
        .filter((step) => step.tool === 'placeopt')
        .map((step) => step.id),
    ).toEqual(['Place', 'CTS', 'Route'])
    for (const id of [
      'Legal',
      'Timing Opt',
      'sizer',
      'legalization',
      'timing_optimization',
    ])
      expect(isLegacyFlowStep(id)).toBe(true)
    expect(isLayoutFlowStep('diff_opt')).toBe(false)
  })

  it('defines every canonical step exactly once, in canonical order', () => {
    expect(flowStepRegistry.map((step) => step.id)).toEqual([...flowStepCanonicalIds])
  })

  it('mirrors the default ECC post-route sequence', () => {
    const names = flowStepRegistry.flatMap((step) => step.eccNames)
    expect(names.slice(names.indexOf('routing'))).toEqual([
      'routing',
      'filler',
      'lvs',
      'drc',
      'antenna_check',
      'post_route_lec',
      'rcx',
      'sta',
      'power_analysis',
      'emir',
      'harden',
    ])
  })

  it('gives every step a label, persisted names, and a default tool', () => {
    for (const step of flowStepRegistry) {
      expect(step.label.trim()).not.toBe('')
      expect(step.eccNames.length).toBeGreaterThan(0)
      expect(step.tool.trim()).not.toBe('')
    }
  })

  it('keeps normalized names unique across steps', () => {
    const owner = new Map<string, string>()
    for (const step of flowStepRegistry) {
      for (const name of [step.id, step.label, ...step.eccNames, ...step.aliases]) {
        const key = normalizeFlowStepName(name)
        if (!key) continue
        expect(owner.get(key) ?? step.id).toBe(step.id)
        owner.set(key, step.id)
      }
    }
  })

  it('keeps metric scopes and id prefixes unique across steps', () => {
    const scopes = new Map<string, string>()
    const prefixes = new Map<string, string>()
    for (const step of flowStepRegistry) {
      for (const scope of step.metricScopes) {
        expect(scopes.get(scope) ?? step.id).toBe(step.id)
        scopes.set(scope, step.id)
      }
      for (const prefix of step.metricIdPrefixes) {
        expect(prefixes.get(prefix) ?? step.id).toBe(step.id)
        prefixes.set(prefix, step.id)
      }
    }
  })

  it('pins the classification memberships', () => {
    const by = (
      flag: 'layout' | 'gate' | 'structural' | 'skippable' | 'flowStartDisabled',
    ) => flowStepRegistry.filter((step) => step[flag]).map((step) => step.id)
    expect(by('gate')).toEqual(['LVS', 'DRC', 'RCX', 'STA'])
    expect(by('structural')).toEqual(['Filler', 'RCX', 'Harden'])
    expect(by('skippable')).toEqual(['LEC', 'Timing Opt', 'Post-route LEC'])
    expect(by('flowStartDisabled')).toEqual(['LEC', 'Post-route LEC'])
    expect(by('layout')).toEqual([
      'Floor',
      'Place',
      'CTS',
      'Legal',
      'Timing Opt',
      'Route',
      'Filler',
      'LVS',
      'DRC',
      'RCX',
      'STA',
      'Harden',
    ])
  })

  it('pins the mirror of ECC persisted names and metric scopes', () => {
    expect(flowStepDefinition('Legal')).toMatchObject({
      eccNames: ['legalization'],
      label: 'Legalization',
      metricScopes: ['legalization'],
      tool: 'dreamplace',
    })
    expect(flowStepDefinition('Route').metricScopes).toEqual(['final_route'])
    expect(flowStepDefinition('STA').metricScopes).toEqual(['all_configured_corners'])
    expect(flowStepDefinition('RCX').metricScopes).toEqual(['signoff_rcx'])
    expect(flowStepDefinition('DRC').metricScopes).toEqual(['final_drc'])
    expect(flowStepDefinition('LVS').metricScopes).toEqual(['final_lvs'])
    expect(flowStepDefinition('Harden').metricScopes).toEqual(['final_delivery'])
    expect(flowStepDefinition('Floor').eccNames).toEqual([
      'pre_floorplan',
      'macro_placement',
      'post_floorplan',
    ])
    expect(flowStepDefinition('Place')).toMatchObject({
      eccNames: ['placement'],
      qorProducerEccNames: ['placement', 'preplace', 'diff_sizing'],
      layoutEccNames: ['placement'],
    })
    expect(flowStepDefinition('Floor').qorProducerEccNames).toEqual([
      'post_floorplan',
      'pre_floorplan',
      'macro_placement',
    ])
    expect(flowStepDefinition('LEC').tool).toBe('kepler_formal')
    expect(flowStepDefinition('Post-route LEC').tool).toBe('kepler_formal')
  })

  it('mirrors the shared golden persisted-name contract', () => {
    // ECC_PERSISTED_STEP_NAMES is pinned to fixtures/persisted_step_names.json
    // in eccFlowSteps.test.ts; every flow.json name the registry mirrors must
    // be part of that vocabulary.
    const persisted = new Set(Object.values(ECC_PERSISTED_STEP_NAMES))
    for (const step of flowStepRegistry) {
      for (const name of step.eccNames) {
        expect(persisted.has(name as never)).toBe(true)
      }
    }
  })

  it("mirrors ECC's scored-step and report-only contracts", () => {
    expect(
      flowStepRegistry.filter((step) => step.qorScored).map((step) => step.id),
    ).toEqual([
      'Synth',
      'Floor',
      'Place',
      'CTS',
      'Legal',
      'Route',
      'LVS',
      'DRC',
      'RCX',
      'STA',
      'Harden',
    ])
    expect(
      flowStepRegistry.filter((step) => step.reportOnly).map((step) => step.id),
    ).toEqual(['Antenna Check', 'Post-route LEC', 'EMIR'])
  })
})

describe('parseProjectManifestFlowStep', () => {
  it('accepts canonical ids verbatim', () => {
    for (const id of flowStepCanonicalIds) {
      expect(parseProjectManifestFlowStep(id)).toBe(id)
    }
  })

  it('resolves ECC persisted names in either era spelling', () => {
    // Current flow.json spellings.
    expect(parseProjectManifestFlowStep('synthesis')).toBe('Synth')
    expect(parseProjectManifestFlowStep('placement')).toBe('Place')
    expect(parseProjectManifestFlowStep('cts')).toBe('CTS')
    expect(parseProjectManifestFlowStep('routing')).toBe('Route')
    expect(parseProjectManifestFlowStep('timing_optimization')).toBe('Timing Opt')
    expect(parseProjectManifestFlowStep('antenna_check')).toBe('Antenna Check')
    expect(parseProjectManifestFlowStep('power_analysis')).toBe('Power Analysis')
    expect(parseProjectManifestFlowStep('post_route_lec')).toBe('Post-route LEC')
    expect(parseProjectManifestFlowStep('harden')).toBe('Harden')
    // Pre-rename spellings kept resolving (legacy ledgers and RPC stage ids).
    expect(parseProjectManifestFlowStep('Synthesis')).toBe('Synth')
    expect(parseProjectManifestFlowStep('legalization')).toBe('Legal')
    expect(parseProjectManifestFlowStep('Timing optimization')).toBe('Timing Opt')
    expect(parseProjectManifestFlowStep('powerAnalysis')).toBe('Power Analysis')
    expect(parseProjectManifestFlowStep('antennaCheck')).toBe('Antenna Check')
    expect(parseProjectManifestFlowStep('emir')).toBe('EMIR')
    expect(parseProjectManifestFlowStep('postRouteLec')).toBe('Post-route LEC')
    expect(parseProjectManifestFlowStep('preplace')).toBe('Place')
    expect(parseProjectManifestFlowStep('diff_opt')).toBe('Place')
    expect(parseProjectManifestFlowStep('diff_sizing')).toBe('Place')
    expect(parseProjectManifestFlowStep('place')).toBe('Place')
    expect(parseProjectManifestFlowStep('route')).toBe('Route')
  })

  it('resolves display labels and legacy aliases', () => {
    expect(parseProjectManifestFlowStep('Floorplan')).toBe('Floor')
    expect(parseProjectManifestFlowStep('Pre Floorplan')).toBe('Floor')
    expect(parseProjectManifestFlowStep('Macro Placement')).toBe('Floor')
    expect(parseProjectManifestFlowStep('Legalization')).toBe('Legal')
    expect(parseProjectManifestFlowStep('placement')).toBe('Place')
    expect(parseProjectManifestFlowStep('routing')).toBe('Route')
    expect(parseProjectManifestFlowStep('gds')).toBe('Harden')
    expect(parseProjectManifestFlowStep('signoff')).toBe('Harden')
    expect(parseProjectManifestFlowStep('postlec')).toBe('Post-route LEC')
    expect(parseProjectManifestFlowStep('antenna')).toBe('Antenna Check')
  })

  it('resolves normalized spellings the diverged alias tables disagreed on', () => {
    expect(parseProjectManifestFlowStep('timing opt')).toBe('Timing Opt')
    expect(parseProjectManifestFlowStep('timingoptimization')).toBe('Timing Opt')
    expect(parseProjectManifestFlowStep('post-route lec')).toBe('Post-route LEC')
    expect(parseProjectManifestFlowStep('macro')).toBe('Floor')
    expect(parseProjectManifestFlowStep('macroplace')).toBe('Floor')
  })

  it('returns null for unknown input', () => {
    expect(parseProjectManifestFlowStep('')).toBeNull()
    expect(parseProjectManifestFlowStep('unknown')).toBeNull()
  })

  it('normalizes and compares step names', () => {
    expect(normalizeProjectManifestFlowStep('legalization')).toBe('Legal')
    expect(normalizeProjectManifestFlowStep('unknown')).toBe('Synth')
    expect(sameProjectManifestFlowStep('Legal', 'legalization')).toBe(true)
    expect(sameProjectManifestFlowStep('Legal', 'route')).toBe(false)
    expect(sameProjectManifestFlowStep('unknown', 'route')).toBe(false)
  })

  it('maps labels through flowStepLabel', () => {
    expect(flowStepLabel('Legal')).toBe('Legalization')
    expect(flowStepLabel('Timing Opt')).toBe('Timing Optimization')
  })
})

describe('obsolete and layout classification', () => {
  it('detects obsolete flow steps independent of spelling', () => {
    expect(isObsoleteFlowStepName('fixfanout')).toBe(true)
    expect(isObsoleteFlowStepName('FixFanout')).toBe(true)
    expect(isObsoleteFlowStepName('fix fanout')).toBe(true)
    expect(isObsoleteFlowStepName('place')).toBe(false)
  })

  it('classifies layout steps from any spelling', () => {
    expect(isLayoutFlowStep('legalization')).toBe(true)
    expect(isLayoutFlowStep('Floorplan')).toBe(true)
    expect(isLayoutFlowStep('sta')).toBe(true)
    expect(isLayoutFlowStep('place')).toBe(true)
    expect(isLayoutFlowStep('preplace')).toBe(false)
    expect(isLayoutFlowStep('diff_sizing')).toBe(false)
    expect(isLayoutFlowStep('Synthesis')).toBe(false)
    expect(isLayoutFlowStep('powerAnalysis')).toBe(false)
    expect(isLayoutFlowStep('unknown')).toBe(false)
  })
})
