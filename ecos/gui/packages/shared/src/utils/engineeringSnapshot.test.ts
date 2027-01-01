import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { invalidSnapshotsV7, snapshotV7 } from '../../test/engineeringSnapshotV7'
import type { EccQorSnapshotExtension } from '../contracts/eccRuntime.ts'
import { parseQorReport } from '../contracts/qorReport.ts'
import { enrichQorSnapshotExtensionWithReport } from './qorSnapshotExtension.ts'
import {
  ENGINEERING_SNAPSHOT_CHECKLIST_LIMIT,
  ENGINEERING_SNAPSHOT_MAX_BYTES,
  ENGINEERING_SNAPSHOT_SCHEMA_VERSION,
  SNAPSHOT_IDENTITY_MISMATCH,
  SNAPSHOT_REBUILD_REQUIRED,
  classifyWorkspaceOpenError,
  parseEngineeringSnapshotJson,
  validateEngineeringSnapshot,
} from './engineeringSnapshot'

// Canonical Engineering Snapshot fixtures are owned by the ECC repository
// (ADR-0005) and consumed read-only through the parent monorepo checkout:
// ecos/gui and ecc/ sit side by side, so from this file the fixture directory
// resolves to <repo>/ecc/test/formal/fixtures/snapshot. The files are never
// copied; when the ECC contract changes and the fixtures are regenerated,
// these tests fail until the GUI validator follows.
const FIXTURE_ROOT = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '../../../../../../ecc/test/formal/fixtures/snapshot',
)

function fixtureText(name: string): string {
  if (!existsSync(FIXTURE_ROOT)) {
    throw new Error(
      `ECC canonical snapshot fixtures not found at ${FIXTURE_ROOT}. ` +
        'Run these tests from the ECOS Studio monorepo with the ecc/ submodule checked out.',
    )
  }
  return readFileSync(resolve(FIXTURE_ROOT, name), 'utf8')
}

function fixtureSnapshot(): Record<string, unknown> {
  return JSON.parse(fixtureText('v6-valid.json')) as Record<string, unknown>
}

function qorSnapshotExtension(): EccQorSnapshotExtension {
  return {
    schemaVersion: 1,
    scoringEngine: 'qor-v3',
    status: 'available',
    score: 84,
    scalarStatus: 'GREEN',
    profile: 'balanced',
    qphys: {
      timing: { value: 84, state: 'PASS', featureIds: ['timing.setup'] },
    },
    feasibility: {
      status: 'PASS',
      gates: [
        {
          id: 'sta',
          stage: 'STA',
          state: 'passed',
          blocksTapeout: true,
          metrics: ['sta_setup_wns'],
          availability: null,
        },
      ],
    },
    evidence: {
      index: 80,
      state: 'HIGH',
      integrity: 1,
      coverage: 0.9,
      consistency: 1,
    },
    diagnoses: [
      {
        diagnosisId: 'timing-watch',
        state: 'WATCH',
        severity: 0.4,
        confidence: 'HIGH',
        triggerFeatures: ['timing.setup'],
        affectedDimensions: ['timing'],
        interventions: [
          {
            hypothesis: 'Review clock uncertainty',
            tier: 'TIER_1_FEASIBILITY',
            confidence: 'HIGH',
            parameterKnob: 'timing.uncertainty',
            validationProcedure: 'rerun STA',
          },
        ],
        interventionConfidence: 'HIGH',
        validationRequired: null,
      },
    ],
    inflation: {
      iPlace: 1.1,
      iRoute: 1.2,
      iTotal: 1.32,
      congestionSeverity: 0.1,
      compatibilityStatus: 'EXACT_COMPATIBLE',
    },
    power: {
      totalUw: 10,
      budgetUw: 20,
      sourceKind: 'signoff',
      corner: 'tt',
    },
    artifactIds: ['artifact-metrics'],
  }
}

describe('ECC canonical snapshot fixtures', () => {
  it('covers exactly the fixture set the ECC producer publishes', () => {
    expect(readdirSync(FIXTURE_ROOT).sort()).toEqual([
      'v6-invalid-artifact-absolute-reference.json',
      'v6-invalid-artifact-availability.json',
      'v6-invalid-artifact-parent-reference.json',
      'v6-invalid-missing-workspace-id.json',
      'v6-invalid-schema-version.json',
      'v6-valid.json',
      'v7-invalid-artifact-absolute-reference.json',
      'v7-invalid-artifact-availability.json',
      'v7-invalid-artifact-parent-reference.json',
      'v7-invalid-missing-workspace-id.json',
      'v7-invalid-schema-version.json',
      'v7-valid.json',
    ])
  })

  it('accepts the valid v6 fixture with every section ready', () => {
    const validated = parseEngineeringSnapshotJson(fixtureText('v6-valid.json'))

    expect(validated.ok).toBe(true)
    if (!validated.ok) return
    expect(validated.snapshot).toEqual({
      cause: 'workspace.created',
      parameters: { design: 'gcd', frequency_mhz: 100 },
      schemaVersion: 6,
      workspaceId: 'workspace-fixture-v6',
      workspaceRevision: 1,
    })
    for (const [name, section] of Object.entries(validated.sections)) {
      expect(section.status, `section ${name}`).toBe('ready')
    }
    expect(
      validated.sections.artifacts.status === 'ready' &&
        validated.sections.artifacts.data.length,
    ).toBeGreaterThan(0)
    expect(
      validated.sections.checklist.status === 'ready' &&
        validated.sections.checklist.data.items[0],
    ).toMatchObject({
      id: 'synthesis.netlist',
      blocked: false,
      state: 'pass',
    })
    expect(
      validated.sections.timingPreview.status === 'ready' &&
        validated.sections.timingPreview.data,
    ).toMatchObject({ issueCount: 7, issuesTruncated: true })
    expect(
      validated.sections.hotspotPreview.status === 'ready' &&
        validated.sections.hotspotPreview.data,
    ).toMatchObject({ hotspotCount: 2, hotspotsTruncated: false })
  })

  it('accepts the valid v7 fixture published by ECC with every section ready', () => {
    const validated = parseEngineeringSnapshotJson(fixtureText('v7-valid.json'))

    expect(validated.ok).toBe(true)
    if (!validated.ok) return
    expect(validated.snapshot).toMatchObject({
      cause: 'workspace.created',
      parameters: { design: 'gcd', frequency_mhz: 100 },
      schemaVersion: 7,
      workspaceId: 'workspace-fixture-v7',
      workspaceRevision: 1,
    })
    for (const [name, section] of Object.entries(validated.sections)) {
      expect(section.status, `section ${name}`).toBe('ready')
    }
    expect(
      validated.sections.artifacts.status === 'ready' &&
        validated.sections.artifacts.data.length,
    ).toBeGreaterThan(0)
    expect(
      validated.sections.checklist.status === 'ready' &&
        validated.sections.checklist.data.items[0],
    ).toMatchObject({
      id: 'sta.timing_signoff',
      blocked: true,
      state: 'failed',
    })
  })

  it('keeps backward compatibility for ECC v7-invalid-schema-version.json (schemaVersion 6)', () => {
    const validated = parseEngineeringSnapshotJson(
      fixtureText('v7-invalid-schema-version.json'),
    )
    expect(validated.ok).toBe(true)
    if (!validated.ok) return
    expect(validated.snapshot.schemaVersion).toBe(6)
  })

  it.each([
    [
      'v6-invalid-schema-version.json',
      'ENGINEERING_SNAPSHOT_SCHEMA_UNSUPPORTED',
      SNAPSHOT_REBUILD_REQUIRED,
    ],
    [
      'v6-invalid-missing-workspace-id.json',
      'ENGINEERING_SNAPSHOT_INVALID',
      SNAPSHOT_REBUILD_REQUIRED,
    ],
    [
      'v6-invalid-artifact-absolute-reference.json',
      'ENGINEERING_ARTIFACT_INVALID',
      SNAPSHOT_REBUILD_REQUIRED,
    ],
    [
      'v6-invalid-artifact-parent-reference.json',
      'ENGINEERING_ARTIFACT_INVALID',
      SNAPSHOT_REBUILD_REQUIRED,
    ],
    [
      'v6-invalid-artifact-availability.json',
      'ENGINEERING_ARTIFACT_INVALID',
      SNAPSHOT_REBUILD_REQUIRED,
    ],
    [
      'v7-invalid-missing-workspace-id.json',
      'ENGINEERING_SNAPSHOT_INVALID',
      SNAPSHOT_REBUILD_REQUIRED,
    ],
    [
      'v7-invalid-artifact-absolute-reference.json',
      'ENGINEERING_ARTIFACT_INVALID',
      SNAPSHOT_REBUILD_REQUIRED,
    ],
    [
      'v7-invalid-artifact-parent-reference.json',
      'ENGINEERING_ARTIFACT_INVALID',
      SNAPSHOT_REBUILD_REQUIRED,
    ],
    [
      'v7-invalid-artifact-availability.json',
      'ENGINEERING_ARTIFACT_INVALID',
      SNAPSHOT_REBUILD_REQUIRED,
    ],
  ])('rejects %s with a stable fail-closed issue', (name, code, recovery) => {
    expect(parseEngineeringSnapshotJson(fixtureText(name))).toEqual({
      ok: false,
      issue: expect.objectContaining({ code, recovery }),
    })
  })
})

describe('Engineering Snapshot v7 consumer', () => {
  it('parses persisted bytes and validates the workspace and artifact projection', () => {
    const bytes = new TextEncoder().encode(JSON.stringify(snapshotV7))
    const parsed = parseEngineeringSnapshotJson(bytes)
    expect(parsed).toEqual(
      validateEngineeringSnapshot(snapshotV7, snapshotV7.workspaceId),
    )
    expect(parsed).toMatchObject({
      ok: true,
      snapshot: {
        schemaVersion: 7,
        workspaceId: 'workspace-fixture-v7',
        workspaceRevision: 2,
        parameters: { design: 'gcd' },
      },
      sections: {
        artifacts: { status: 'ready', data: snapshotV7.artifacts },
        flow: { status: 'ready', data: snapshotV7.flow },
      },
    })
  })

  it.each(invalidSnapshotsV7)(
    'rejects $name with rebuild recovery',
    ({ snapshot, code }) => {
      const failure = { ok: false, issue: { code, recovery: SNAPSHOT_REBUILD_REQUIRED } }
      expect(validateEngineeringSnapshot(snapshot)).toEqual(failure)
      expect(parseEngineeringSnapshotJson(JSON.stringify(snapshot))).toEqual(failure)
    },
  )

  it('refuses an identity mismatch without offering a rebuild', () => {
    expect(validateEngineeringSnapshot(snapshotV7, 'another-workspace')).toEqual({
      ok: false,
      issue: { code: 'ENGINEERING_WORKSPACE_ID_MISMATCH' },
    })
  })
})

describe('classifyWorkspaceOpenError', () => {
  it('classifies the stable ECC open-failure codes from the error code field', () => {
    expect(
      classifyWorkspaceOpenError(
        Object.assign(new Error('invalid Engineering Snapshot'), {
          code: SNAPSHOT_REBUILD_REQUIRED,
        }),
      ),
    ).toBe(SNAPSHOT_REBUILD_REQUIRED)
    expect(
      classifyWorkspaceOpenError(
        Object.assign(new Error('Engineering Snapshot workspace identity mismatch'), {
          code: SNAPSHOT_IDENTITY_MISMATCH,
        }),
      ),
    ).toBe(SNAPSHOT_IDENTITY_MISMATCH)
  })

  it('falls back to an exact wire message match', () => {
    expect(classifyWorkspaceOpenError(new Error(SNAPSHOT_REBUILD_REQUIRED))).toBe(
      SNAPSHOT_REBUILD_REQUIRED,
    )
    expect(classifyWorkspaceOpenError(new Error(SNAPSHOT_IDENTITY_MISMATCH))).toBe(
      SNAPSHOT_IDENTITY_MISMATCH,
    )
  })

  it('never matches substrings or unrelated failures', () => {
    expect(
      classifyWorkspaceOpenError(
        new Error(`open failed: ${SNAPSHOT_REBUILD_REQUIRED} (corrupt)`),
      ),
    ).toBeNull()
    expect(classifyWorkspaceOpenError(new Error('Workspace not found'))).toBeNull()
    expect(classifyWorkspaceOpenError('snapshot_rebuild_required')).toBeNull()
    expect(classifyWorkspaceOpenError(null)).toBeNull()
    expect(classifyWorkspaceOpenError(undefined)).toBeNull()
  })
})

describe('Engineering Snapshot v6 envelope', () => {
  it('is a tolerant reader for unknown fields at every level', () => {
    const snapshot = fixtureSnapshot()
    snapshot.futureTopLevelField = { anything: true }
    const artifacts = snapshot.artifacts as Array<Record<string, unknown>>
    artifacts[0] = { ...artifacts[0], futureArtifactField: 42 }
    const checklist = snapshot.checklist as { items: Array<Record<string, unknown>> }
    checklist.items[0] = { ...checklist.items[0], futureItemField: 'x' }

    const validated = validateEngineeringSnapshot(snapshot)

    expect(validated.ok).toBe(true)
    if (!validated.ok) return
    expect(validated.sections.artifacts.status).toBe('ready')
    expect(validated.sections.checklist.status).toBe('ready')
  })

  it('ignores legacy artifact fingerprint fields instead of rejecting them', () => {
    const snapshot = fixtureSnapshot()
    const artifacts = snapshot.artifacts as Array<Record<string, unknown>>
    artifacts[0] = {
      ...artifacts[0],
      sha256: 'a'.repeat(64),
      sizeBytes: 1024,
      integrity: { mode: 'legacy' },
    }

    const validated = validateEngineeringSnapshot(snapshot)

    expect(validated.ok).toBe(true)
    expect(validated.ok && validated.sections.artifacts.status).toBe('ready')
  })

  it.each([5, ENGINEERING_SNAPSHOT_SCHEMA_VERSION + 1, 0, -1])(
    'fails closed with rebuild semantics for unsupported schemaVersion %s',
    (schemaVersion) => {
      expect(
        validateEngineeringSnapshot({ ...fixtureSnapshot(), schemaVersion }),
      ).toEqual({
        ok: false,
        issue: {
          code: 'ENGINEERING_SNAPSHOT_SCHEMA_UNSUPPORTED',
          detail: `schemaVersion ${schemaVersion}`,
          recovery: SNAPSHOT_REBUILD_REQUIRED,
        },
      })
    },
  )

  it.each([undefined, '6', 6.5, null])(
    'rejects a non-integer schemaVersion %s as invalid rather than unsupported',
    (schemaVersion) => {
      expect(
        validateEngineeringSnapshot({ ...fixtureSnapshot(), schemaVersion }),
      ).toEqual({
        ok: false,
        issue: {
          code: 'ENGINEERING_SNAPSHOT_INVALID',
          recovery: SNAPSHOT_REBUILD_REQUIRED,
        },
      })
    },
  )

  it('fails closed on workspace identity mismatch without offering a rebuild', () => {
    expect(validateEngineeringSnapshot(fixtureSnapshot(), 'workspace-other')).toEqual({
      ok: false,
      issue: { code: 'ENGINEERING_WORKSPACE_ID_MISMATCH' },
    })
  })

  it('rejects malformed containers instead of degrading them to empty sections', () => {
    for (const key of [
      'flow',
      'checklist',
      'signoffAssessment',
      'timingPreview',
      'hotspotPreview',
    ]) {
      expect(validateEngineeringSnapshot({ ...fixtureSnapshot(), [key]: [] }).ok).toBe(
        false,
      )
    }
    expect(validateEngineeringSnapshot({ ...fixtureSnapshot(), metrics: {} }).ok).toBe(
      false,
    )
    expect(validateEngineeringSnapshot({ ...fixtureSnapshot(), artifacts: {} }).ok).toBe(
      false,
    )
  })

  it('carries a valid stale predecessor through the envelope', () => {
    const snapshot = {
      ...fixtureSnapshot(),
      stalePredecessor: {
        workspaceRevision: 3,
        invalidatedStepIds: ['sta'],
      },
    }

    const validated = validateEngineeringSnapshot(snapshot)

    expect(validated.ok).toBe(true)
    expect(validated.ok && validated.snapshot.stalePredecessor).toEqual({
      workspaceRevision: 3,
      invalidatedStepIds: ['sta'],
    })
  })

  it('rejects a malformed stale predecessor', () => {
    const snapshot = {
      ...fixtureSnapshot(),
      stalePredecessor: { workspaceRevision: 0, invalidatedStepIds: ['sta'] },
    }

    expect(validateEngineeringSnapshot(snapshot)).toEqual({
      ok: false,
      issue: {
        code: 'ENGINEERING_SNAPSHOT_INVALID',
        recovery: SNAPSHOT_REBUILD_REQUIRED,
      },
    })
  })
})

describe('Engineering Snapshot v6 sections', () => {
  it('degrades a malformed metric without rejecting the snapshot', () => {
    const snapshot = fixtureSnapshot()
    snapshot.metrics = [
      ...(snapshot.metrics as unknown[]),
      { id: 'broken', display_name: 'Broken' },
    ]

    const validated = validateEngineeringSnapshot(snapshot)

    expect(validated.ok).toBe(true)
    expect(validated.ok && validated.sections.metrics).toEqual({
      status: 'unavailable',
      issues: [{ code: 'ENGINEERING_METRICS_INVALID' }],
    })
    expect(validated.ok && validated.sections.flow.status).toBe('ready')
  })

  it('degrades malformed flow, signoff, checklist, and preview payloads independently', () => {
    const cases: Array<[string, string, unknown, string]> = [
      ['flow', 'flow', { steps: [{ name: 'sta' }] }, 'ENGINEERING_FLOW_INVALID'],
      [
        'signoffAssessment',
        'signoff',
        { status: 'ready', groups: [], risks: {} },
        'ENGINEERING_SIGNOFF_INVALID',
      ],
      [
        'checklist',
        'checklist',
        { items: [{ id: 'x' }] },
        'ENGINEERING_CHECKLIST_INVALID',
      ],
      [
        'timingPreview',
        'timingPreview',
        { issues: [], issueCount: -1, issuesTruncated: false },
        'ENGINEERING_TIMING_PREVIEW_INVALID',
      ],
      [
        'hotspotPreview',
        'hotspotPreview',
        { hotspots: [{ kind: 'congestion' }], hotspotCount: 1, hotspotsTruncated: false },
        'ENGINEERING_HOTSPOT_PREVIEW_INVALID',
      ],
    ]
    for (const [key, sectionName, value, code] of cases) {
      const validated = validateEngineeringSnapshot({
        ...fixtureSnapshot(),
        [key]: value,
      })
      expect(validated.ok).toBe(true)
      if (!validated.ok) continue
      const section = validated.sections[sectionName as keyof typeof validated.sections]
      expect(section).toEqual({
        status: 'unavailable',
        issues: [{ code }],
      })
    }
  })

  it('degrades an over-limit checklist projection instead of flowing it through', () => {
    const snapshot = fixtureSnapshot()
    const item = (snapshot.checklist as { items: Array<Record<string, unknown>> })
      .items[0]!
    snapshot.checklist = {
      items: Array.from({ length: ENGINEERING_SNAPSHOT_CHECKLIST_LIMIT + 1 }, () => item),
    }

    const validated = validateEngineeringSnapshot(snapshot)

    expect(validated.ok).toBe(true)
    expect(validated.ok && validated.sections.checklist).toEqual({
      status: 'unavailable',
      issues: [{ code: 'ENGINEERING_CHECKLIST_INVALID' }],
    })
  })

  it('preserves stale files only for invalidated steps after a native edit', () => {
    const snapshot = fixtureSnapshot()
    const artifacts = snapshot.artifacts as Array<Record<string, unknown>>
    const artifact = { ...artifacts[0]!, availability: 'stale' }
    artifacts[0] = artifact
    snapshot.workspaceRevision = 2
    snapshot.stalePredecessor = {
      workspaceRevision: 1,
      invalidatedStepIds: [artifacts[0]!.stepId],
    }
    const result = validateEngineeringSnapshot(snapshot)
    expect(result.ok && result.sections.artifacts).toMatchObject({
      status: 'ready',
      data: expect.arrayContaining([expect.objectContaining(artifact)]),
    })

    for (const invalid of [
      { stepId: 'not-invalidated' },
      { stepId: '' },
      { reference: '../outside.json' },
      { reference: '/outside.json' },
      { availability: 'unknown' },
      { availability: ['available'] },
    ]) {
      artifacts[0] = { ...artifact, ...invalid }
      expect(validateEngineeringSnapshot(snapshot)).toMatchObject({
        ok: false,
        issue: { code: 'ENGINEERING_ARTIFACT_INVALID' },
      })
    }
  })

  it.each([[123], ['Place'], [['']], [[null]]])(
    'rejects malformed invalidation lists %j before normalizing artifacts',
    (invalidatedStepIds) => {
      const snapshot = fixtureSnapshot()
      snapshot.stalePredecessor = { workspaceRevision: 1, invalidatedStepIds }
      expect(validateEngineeringSnapshot(snapshot).ok).toBe(false)
    },
  )

  it('fails closed on an unsafe artifact reference even when every section is sound', () => {
    const snapshot = fixtureSnapshot()
    const artifacts = snapshot.artifacts as Array<Record<string, unknown>>
    artifacts[0] = { ...artifacts[0], reference: '../outside.json' }

    expect(validateEngineeringSnapshot(snapshot)).toEqual({
      ok: false,
      issue: {
        code: 'ENGINEERING_ARTIFACT_INVALID',
        recovery: SNAPSHOT_REBUILD_REQUIRED,
      },
    })
  })

  it('deduplicates artifact identities and keeps the later typed projection', () => {
    const snapshot = fixtureSnapshot()
    const artifacts = snapshot.artifacts as Array<Record<string, unknown>>
    const duplicate: Record<string, unknown> = { ...artifacts[0]!, kind: 'power_report' }
    artifacts.push(duplicate)

    const validated = validateEngineeringSnapshot(snapshot)
    expect(validated.ok).toBe(true)
    if (!validated.ok || validated.sections.artifacts.status !== 'ready') return
    expect(validated.sections.artifacts.data).toHaveLength(artifacts.length - 1)
    expect(
      validated.sections.artifacts.data.find(
        (artifact) => artifact.artifactId === duplicate.artifactId,
      ),
    ).toMatchObject({ kind: 'power_report' })
  })

  it('still rejects unsafe entries when an artifact identity is duplicated', () => {
    const snapshot = fixtureSnapshot()
    const artifacts = snapshot.artifacts as Array<Record<string, unknown>>
    artifacts.push({ ...artifacts[0]!, reference: '../outside.json' })

    expect(validateEngineeringSnapshot(snapshot)).toEqual({
      ok: false,
      issue: {
        code: 'ENGINEERING_ARTIFACT_INVALID',
        recovery: SNAPSHOT_REBUILD_REQUIRED,
      },
    })
  })
})

describe('QoR Snapshot extension section', () => {
  function snapshotWithExtension(
    mutate?: (extension: EccQorSnapshotExtension) => void,
  ): Record<string, unknown> {
    const snapshot = fixtureSnapshot()
    const extension = qorSnapshotExtension()
    mutate?.(extension)
    snapshot.qorSnapshotExtension = extension
    return snapshot
  }

  it('requires every base key even when an allowed optional key is present', () => {
    const { score: _score, ...partial } = qorSnapshotExtension()
    const snapshot = {
      ...fixtureSnapshot(),
      qorSnapshotExtension: { ...partial, scoringEngine: 'qor-v4', interimScore: 84.5 },
    }
    expect(validateEngineeringSnapshot(snapshot)).toMatchObject({
      ok: true,
      sections: { qorSnapshotExtension: { status: 'unavailable' } },
    })
  })

  it('preserves an unavailable V4 extension with a producer reason', () => {
    const fields = {
      scoringEngine: 'qor-v4',
      status: 'unavailable',
      reason: 'missing_report',
    }
    const snapshot = snapshotWithExtension((extension) =>
      Object.assign(extension, fields),
    )
    expect(validateEngineeringSnapshot(snapshot)).toMatchObject({
      ok: true,
      sections: { qorSnapshotExtension: { status: 'ready', data: fields } },
    })
  })

  it.each([null, 0, 84.5, 100])('preserves V4 interim score %s', (interimScore) => {
    const fields = {
      scoringEngine: 'qor-v4',
      score: null,
      scalarStatus: 'NOT_RATED',
      interimScore,
      interimStatus: 'YELLOW',
      calibrationPreset: 'default',
    }
    const snapshot = snapshotWithExtension((extension) =>
      Object.assign(extension, fields),
    )
    expect(validateEngineeringSnapshot(snapshot)).toMatchObject({
      ok: true,
      sections: {
        qorSnapshotExtension: { status: 'ready', data: fields },
      },
    })
  })

  it.each([
    { interimScore: 105 },
    { interimScore: -1 },
    { interimScore: NaN },
    { interimStatus: 'BLUE' },
    { calibrationPreset: '' },
    { scoringEngine: 'qor-v5' },
    { reason: 'available' },
    { extra: 1 },
    ...[
      { interimScore: null },
      { interimStatus: 'NOT_RATED' },
      { calibrationPreset: 'default' },
    ].map((fields) => ({ status: 'unavailable', reason: 'missing', ...fields })),
  ])('rejects invalid V4 extension fields %j', (fields) => {
    const snapshot = snapshotWithExtension((extension) =>
      Object.assign(extension, { scoringEngine: 'qor-v4' }, fields),
    )
    expect(validateEngineeringSnapshot(snapshot)).toMatchObject({
      ok: true,
      sections: {
        qorSnapshotExtension: {
          status: 'unavailable',
          issues: [{ code: 'ENGINEERING_QOR_SNAPSHOT_EXTENSION_INVALID' }],
        },
      },
    })
  })

  it('exposes a valid extension and degrades a malformed one', () => {
    const valid = validateEngineeringSnapshot(snapshotWithExtension())
    expect(valid.ok).toBe(true)
    if (!valid.ok) return
    expect(valid.sections.qorSnapshotExtension).toMatchObject({
      status: 'ready',
      data: { scoringEngine: 'qor-v3', qphys: { timing: { value: 84 } } },
    })

    const invalid = validateEngineeringSnapshot(
      snapshotWithExtension((extension) => {
        extension.qphys = [] as never
      }),
    )
    expect(invalid.ok && invalid.sections.qorSnapshotExtension).toEqual({
      status: 'unavailable',
      issues: [{ code: 'ENGINEERING_QOR_SNAPSHOT_EXTENSION_INVALID' }],
    })
  })

  it.each([
    [
      'extra top-level field',
      (extension: EccQorSnapshotExtension) => {
        ;(extension as unknown as Record<string, unknown>).unexpected = true
      },
    ],
    [
      'invalid profile',
      (extension: EccQorSnapshotExtension) => {
        extension.profile = 'legacy' as never
      },
    ],
    [
      'out-of-range score',
      (extension: EccQorSnapshotExtension) => {
        extension.score = 101
      },
    ],
    [
      'unavailable without reason',
      (extension: EccQorSnapshotExtension) => {
        extension.status = 'unavailable'
      },
    ],
    [
      'overlong text',
      (extension: EccQorSnapshotExtension) => {
        extension.diagnoses[0]!.diagnosisId = 'x'.repeat(513)
      },
    ],
  ])('rejects %s', (_name, mutate) => {
    expect(validateEngineeringSnapshot(snapshotWithExtension(mutate))).toMatchObject({
      ok: true,
      sections: {
        qorSnapshotExtension: {
          status: 'unavailable',
          issues: [{ code: 'ENGINEERING_QOR_SNAPSHOT_EXTENSION_INVALID' }],
        },
      },
    })
  })

  it('accepts additive V5 extension fields and enriches path-free fields from qor_report.json', () => {
    const base = qorSnapshotExtension()
    base.scoringEngine = 'qor-v4'
    base.score = 0
    base.scalarStatus = 'FAIL'
    base.feasibility.status = 'PHYSICAL_FAIL'
    const report = parseQorReport(
      JSON.stringify({
        schema_version: 3,
        scoring_engine: 'qor-v4',
        design: 'gcd',
        workspace: '/projects/gcd/ws',
        timestamp: '2026-12-23T00:00:00.000Z',
        profile: 'balanced',
        tclk_ns: 10,
        feasibility: {
          status: 'PHYSICAL_FAIL',
          verdict: 'TIMING_FAIL',
          failure_domain: 'timing_only',
          closure_gap: 'Setup WNS -0.25 ns',
          gates: [],
        },
        evidence: {
          index: 80,
          state: 'HIGH',
          integrity: 1,
          coverage: 0.9,
          consistency: 1,
        },
        qor_record: {
          timing: { key: 'timing', value: 45, state: 'FAIL', features: [] },
          interconnect: { key: 'interconnect', value: 85, state: 'PASS', features: [] },
          area: { key: 'area', value: 90, state: 'PASS', features: [] },
          power: { key: 'power', value: null, state: 'UNKNOWN', features: [] },
          robustness: { key: 'robustness', value: 95, state: 'PASS', features: [] },
        },
        scalar_summary: { score: 0, status: 'FAIL', profile: 'balanced', weights: {} },
        quality_potential_summary: {
          score: 76.5,
          status: 'YELLOW',
          profile: 'balanced',
          weights: {},
        },
        priors_source: {
          path: '/secret/host/priors.json',
          release_id: 'ics55-9t-r4',
          match_level: 'exact',
          active: true,
        },
        power: {
          total_uw: 10,
          budget_uw: 20,
          source_path: 'power/report.rpt',
          source_kind: 'signoff',
          corner: 'tt',
          normalized_uw_per_mhz_kgate: 8.2,
          advisory_band: 'TYPICAL',
          reference_kind: 'user_budget',
        },
        critical_path_anatomy: {
          analysis_type: 'setup',
          worst_corner: 'ss_125',
          slack_ns: -0.25,
          arrival_ns: 10.25,
          required_ns: 10.0,
          start_point: 'u_a/Q',
          end_point: 'u_b/D',
          logic_levels: 14,
          buffer_count: 3,
          cell_delay_ns: 6.5,
          net_delay_ns: 3.5,
          total_data_delay_ns: 10.0,
          cell_delay_pct: 65,
          net_delay_pct: 35,
          is_io_path: false,
          bottleneck_class: 'logic_dominated',
        },
        pre_route_early_warning: {
          triggered: true,
          severity: 'WATCH',
          reasons: ['std_ut near guard'],
          std_ut_guard: 0.7,
          congestion_limit: 0.8,
          setup_wns_period_ratio_guard: 0.15,
          recommended_action: 'Inspect density',
          rerun_from_step: 'placement',
        },
        diagnoses: [
          {
            diagnosis_id: 'timing-watch',
            state: 'WATCH',
            severity: 0.4,
            diagnosis_confidence: 'HIGH',
            trigger_features: ['timing.setup'],
            supporting_metrics: [],
            interpretation: 'timing',
            affected_dimensions: ['timing'],
            interventions: [
              {
                hypothesis: 'Review clock uncertainty',
                tier: 'TIER_1_FEASIBILITY',
                confidence: 'HIGH',
                parameter_knob: 'timing.uncertainty',
                validation_procedure: 'rerun STA',
                rerun_from_step: 'synthesis',
                param_patch: { 'synthesis.strategy': 'DELAY 6' },
              },
            ],
            intervention_confidence: 'HIGH',
            validation_required: null,
            priority_tier: 1,
            root_cause_code: 'setup.rtl_logic_depth_bound',
          },
        ],
        prescriptions: [
          {
            priority_rank: 1,
            priority_tier: 1,
            root_cause_code: 'setup.rtl_logic_depth_bound',
            title: 'Tighten synthesis delay strategy',
            summary: 'Use DELAY 6.',
            rerun_from_step: 'synthesis',
            recommended_recipe: 'timing_9t',
            param_patch: { 'synthesis.strategy': 'DELAY 6' },
            cli_command: 'ecc run --from synthesis',
            expected_impact: '+0.25 ns WNS',
            guardrails: ['Keep std_ut <= 0.70'],
            escalation: null,
            confidence: 'HIGH',
          },
        ],
        inflation: {
          i_place: 1.1,
          i_route: 1.2,
          i_total: 1.32,
          congestion_severity: 0.1,
          compatibility_status: 'EXACT_COMPATIBLE',
        },
        flow_steps: {},
        config_warnings: [],
      }),
    )!

    const enriched = enrichQorSnapshotExtensionWithReport(base, report)
    expect(enriched.feasibility.verdict).toBe('TIMING_FAIL')
    expect(enriched.feasibility.failureDomain).toBe('timing_only')
    expect(enriched.feasibility.closureGap).toBe('Setup WNS -0.25 ns')
    expect(enriched.qualityPotentialScore).toBe(76.5)
    expect(enriched.qualityPotentialStatus).toBe('YELLOW')
    expect(enriched.priorsSource).toEqual({
      releaseId: 'ics55-9t-r4',
      matchLevel: 'exact',
      active: true,
    })
    expect(JSON.stringify(enriched)).not.toContain('/secret/host/priors.json')
    expect(JSON.stringify(enriched)).not.toContain('ecc run --from synthesis')
    expect(enriched.diagnoses[0]?.rootCauseCode).toBe('setup.rtl_logic_depth_bound')
    expect(enriched.diagnoses[0]?.interventions[0]?.rerunFromStep).toBe('synthesis')
    expect(enriched.prescriptions).toHaveLength(1)

    const snapshot = fixtureSnapshot()
    snapshot.qorSnapshotExtension = enriched
    expect(validateEngineeringSnapshot(snapshot)).toMatchObject({
      ok: true,
      sections: { qorSnapshotExtension: { status: 'ready', data: enriched } },
    })
  })

  it.each([
    { qualityPotentialScore: 101 },
    { qualityPotentialStatus: 'PURPLE' },
    { priorsSource: { releaseId: null, matchLevel: 'bad', active: true } },
    {
      preRouteEarlyWarning: {
        triggered: true,
        severity: 'CRITICAL',
        reasons: [],
        stdUtGuard: 0.7,
        congestionLimit: 0.8,
        setupWnsPeriodRatioGuard: 0.15,
        recommendedAction: null,
        rerunFromStep: null,
      },
    },
    { prescriptions: [{ priorityRank: -1 }] },
  ])('rejects malformed V5 extension field %j', (fields) => {
    const snapshot = snapshotWithExtension((extension) =>
      Object.assign(extension, { scoringEngine: 'qor-v4' }, fields),
    )
    expect(validateEngineeringSnapshot(snapshot)).toMatchObject({
      ok: true,
      sections: {
        qorSnapshotExtension: {
          status: 'unavailable',
          issues: [{ code: 'ENGINEERING_QOR_SNAPSHOT_EXTENSION_INVALID' }],
        },
      },
    })
  })
})

describe('parseEngineeringSnapshotJson', () => {
  it('rejects oversized persisted input before JSON parsing with stable sizes', () => {
    expect(
      parseEngineeringSnapshotJson(new Uint8Array(ENGINEERING_SNAPSHOT_MAX_BYTES + 1)),
    ).toEqual({
      ok: false,
      issue: {
        code: 'ENGINEERING_SNAPSHOT_TOO_LARGE',
        actualSizeBytes: ENGINEERING_SNAPSHOT_MAX_BYTES + 1,
        allowedSizeBytes: ENGINEERING_SNAPSHOT_MAX_BYTES,
      },
    })
  })

  it('rejects non-object JSON as invalid', () => {
    expect(parseEngineeringSnapshotJson('[1,2,3]')).toEqual({
      ok: false,
      issue: {
        code: 'ENGINEERING_SNAPSHOT_INVALID',
        recovery: SNAPSHOT_REBUILD_REQUIRED,
      },
    })
    expect(parseEngineeringSnapshotJson('{broken json')).toEqual({
      ok: false,
      issue: {
        code: 'ENGINEERING_SNAPSHOT_INVALID',
        recovery: SNAPSHOT_REBUILD_REQUIRED,
      },
    })
  })
})
