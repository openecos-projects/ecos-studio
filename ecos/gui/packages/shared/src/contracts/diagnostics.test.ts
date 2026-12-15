import { expect, it } from 'vitest'
import {
  parseWorkspaceRepairPayload,
  parseDiagnosticRecord,
  parsePersistedStepFailure,
  parsePersistedStepNotices,
} from './diagnostics'

const legacy = {
  kind: 'gate_blocked',
  summary: 'A gate failed',
  message: 'Review the checklist',
}
const action = {
  id: 'place',
  tier: 'guided',
  label_key: 'open_macros',
  label_fallback: 'Place macros',
  params: { snap: true },
  prefer_fork: false,
}
const details = {
  cause_step: 'macro_placement',
  blocked_steps: ['placement'],
  facts: { count: 1 },
  actions: [action],
  evidence: [{ type: 'checklist', item: 'manual' }],
}

it('reads legacy failures and validates structured fields independently', () => {
  expect(parsePersistedStepFailure(legacy)).toEqual(legacy)
  expect(
    parsePersistedStepFailure({
      ...legacy,
      ...details,
      actions: [null, action],
      evidence: [{}, ...details.evidence],
      confidence: 'guessed',
    }),
  ).toEqual({ ...legacy, ...details })
  expect(parsePersistedStepFailure({ kind: 5 })).toBeUndefined()
})
it('validates notices and numeric values', () => {
  expect(
    parsePersistedStepNotices([
      null,
      { code: 'x', message: 'Check setting', values: { bad: '0', ok: 0 } },
    ]),
  ).toEqual([{ code: 'x', message: 'Check setting', values: { ok: 0 } }])
})
it('requires v1 identifiers and vocabulary for a unified record', () => {
  const valid = {
    schema_version: 1,
    id: '1',
    scope: 'step',
    kind: 'gate',
    code: 'gate',
    summary: 'blocked',
    severity: 'blocker',
    confidence: 'confirmed',
    fingerprint: 'abc',
    ...details,
  }
  expect(parseDiagnosticRecord(valid)).toEqual(valid)
  for (const patch of [
    { scope: 'other' },
    { confidence: 'guess' },
    { severity: 'error' },
    { fingerprint: '' },
    { schema_version: 2 },
  ])
    expect(parseDiagnosticRecord({ ...valid, ...patch })).toBeUndefined()
})

import {
  parseWorkspaceCheckPayload,
  parseDryRunPayload,
  parseProjectDoctorRecords,
} from './diagnostics'
const identity = { schema_version: 1, project: '/p', workspace_id: 'ws' }
it('requires valid checks, identity, mode and diagnostics', () => {
  const payload = {
    ...identity,
    workspace: '/p/ws',
    status: 'warning',
    mode: 'deep',
    checks: [
      { id: 'pdk', category: 'pdk', step: '', status: 'warning', summary: 'Missing map' },
    ],
    diagnostics: [],
  }
  expect(parseWorkspaceCheckPayload(payload)).toMatchObject({
    availability: 'checked',
    mode: 'deep',
  })
  for (const patch of [
    { workspace: 1 },
    { mode: 'quick' },
    { diagnostics: [{}] },
    { checks: [{ ...payload.checks[0], status: 'other' }] },
  ])
    expect(parseWorkspaceCheckPayload({ ...payload, ...patch })).toBeUndefined()
})
it('validates every preview step and requires a blocker on unsuccessful previews', () => {
  const payload = {
    ...identity,
    workspace_path: '/p/ws',
    operation: 'workspace.fork',
    dry_run: true,
    ready: true,
    plan: { steps: ['a'], kept_steps: [], rerun_steps: ['a'] },
    diagnostics: [],
  }
  expect(parseDryRunPayload(payload)?.plan).toEqual(payload.plan)
  for (const patch of [
    { ready: false },
    { dry_run: false },
    { operation: 'workspace.delete' },
    { plan: { ...payload.plan, steps: [1] } },
  ])
    expect(parseDryRunPayload({ ...payload, ...patch })).toBeUndefined()
})
it('reads real doctor fix records and rejects incomplete findings', () => {
  const summary = {
    doctor: 'project',
    status: 'failed',
    checked: 3,
    inconsistent: 1,
    fixed: 0,
  }
  const item = {
    check: 'refresh-staging',
    status: 'fail',
    workspace_id: 'ws',
    workspace: '/p/staging',
    detail: 'Interrupted refresh',
    fix: 'failed',
    fix_detail: 'Run reconcile',
  }
  expect(parseProjectDoctorRecords([summary, item])?.findings).toEqual([item])
  for (const invalid of [
    [summary],
    [summary, { ...item, fix: 1 }],
    [{ ...summary, checked: -1 }, item],
    {},
  ])
    expect(parseProjectDoctorRecords(invalid)).toBeUndefined()
})

it('validates the entire versioned repair plan before exposing it', () => {
  const payload = {
    schema_version: 1,
    mode: 'dry_run',
    status: 'planned',
    action: 'set_param',
    tier: 'guided',
    project: '/p',
    workspace: '/p/a',
    fingerprint: 'abc',
    changes: [
      { target: 'place.target_density', scope: 'workspace', before: 0.7, after: 0.55 },
    ],
    warnings: [],
    invalidates_steps: ['placement'],
    verification: { blocker_resolved: true, remaining_blockers: 0, diagnostics: [] },
  }
  expect(parseWorkspaceRepairPayload(payload)).toMatchObject({
    availability: 'available',
    changes: payload.changes,
    verification: payload.verification,
  })
  for (const patch of [
    { schema_version: 2 },
    { fingerprint: null },
    { mode: 'apply' },
    { warnings: [false] },
    { changes: [{ target: 'x', scope: 'workspace', after: 0 }] },
    { verification: { ...payload.verification, diagnostics: [{}] } },
    { verification: { ...payload.verification, remaining_blockers: -1 } },
  ])
    expect(parseWorkspaceRepairPayload({ ...payload, ...patch })).toBeUndefined()
})
