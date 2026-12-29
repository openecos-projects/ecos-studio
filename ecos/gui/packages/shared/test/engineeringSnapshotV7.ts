import type { EccPersistedEngineeringSnapshot } from '../src/contracts/eccRuntime.ts'

// Studio consumer cases are independent of the ECC-owned v6 fixture directory.
// The persisted snapshot spells schema_version and workspace_id in camelCase.
const artifact = {
  artifactId: 'synthesis-metrics',
  availability: 'available',
  kind: 'qor_metrics',
  name: 'metrics.json',
  reference: '01_synthesis_yosys/reports/metrics.json',
  stepId: 'synthesis',
} as const

export const snapshotV7 = {
  schemaVersion: 7,
  workspaceId: 'workspace-fixture-v7',
  workspaceRevision: 2,
  cause: 'workspace.created',
  parameters: { design: 'gcd' },
  workspaceSpec: { design: { topModule: 'gcd', clockPort: 'clk' } },
  workspaceBindings: { inputs: { rtl: 'origin/gcd.v' } },
  flow: { steps: [{ name: 'synthesis', state: 'Success' }] },
  artifacts: [artifact],
  metrics: [],
  checklist: { items: [] },
  signoffAssessment: { status: 'ready', groups: [], risks: [] },
  timingPreview: { issues: [], issueCount: 0, issuesTruncated: false },
  hotspotPreview: { hotspots: [], hotspotCount: 0, hotspotsTruncated: false },
  stepOutputs: {
    directory: '.',
    design: 'gcd',
    sdc: { path: 'origin/design.sdc', exists: true },
    steps: [],
  },
} satisfies EccPersistedEngineeringSnapshot

export const invalidSnapshotsV7 = [
  {
    name: 'missing workspaceId',
    snapshot: { ...snapshotV7, workspaceId: undefined },
    code: 'ENGINEERING_SNAPSHOT_INVALID',
  },
  ...[
    { name: 'absolute artifact path', reference: '/outside/metrics.json' },
    { name: 'drive-qualified artifact path', reference: 'C:\\outside\\metrics.json' },
    { name: 'UNC artifact path', reference: '\\\\server\\share\\metrics.json' },
    { name: 'parent traversal', reference: 'reports/../../metrics.json' },
    { name: 'backslash traversal', reference: '..\\metrics.json' },
    { name: 'invalid artifact availability', availability: 'pending' },
    { name: 'non-string artifact availability', availability: ['available'] },
  ].map(({ name, ...invalid }) => ({
    name,
    snapshot: { ...snapshotV7, artifacts: [{ ...artifact, ...invalid }] },
    code: 'ENGINEERING_ARTIFACT_INVALID',
  })),
]
