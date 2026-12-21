import { vi } from 'vitest'
import { flushPromises, type VueWrapper } from '@vue/test-utils'

export const projectRoot = '/work/gcd'
export const manifest = {
  root_path: projectRoot,
  name: 'GCD',
  workspaces: ['main', 'winner'].map((workspace_id) => ({
    workspace_id,
    workspace_path: projectRoot + '/build/' + workspace_id,
  })),
}
export const solution = {
  workspaceId: 'winner',
  tradeoffTag: 'min_power',
  tradeoffLabel: '节能',
  metrics: { powerTotalUw: 1000 },
  sets: [],
  goalSatisfied: true,
}
export const recommendation = {
  id: 'rec',
  title: '长路径',
  summary: '检查',
  category: 'pipeline_depth',
  evidence: ['sta'],
  studioPromptHint: '检查关键路径',
}
export const base = {
  projectRoot,
  projectId: 'gcd',
  ownerId: 'local',
  persistenceMode: 'detached_daemon',
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T01:00:00Z',
  rtlRecommendations: [recommendation],
}
export function bridge(
  sessions: unknown[],
  persistenceMode = 'detached_daemon',
  manifestDocument: unknown = manifest,
) {
  const off = vi.fn()
  const api = {
    listSessions: vi.fn(async () => sessions),
    getStatus: vi.fn(async () => ({ persistenceMode, lingerEnabled: false })),
    startAutopilot: vi.fn(),
    startTuning: vi.fn(),
    submitDecision: vi.fn(),
    resumeWithCredentials: vi.fn(),
    approveTuningRound: vi.fn(),
    hardenTuningCandidate: vi.fn(),
    openLayout: vi.fn(),
    cancelSession: vi.fn(),
    getAutopilot: vi.fn(),
    getTuning: vi.fn(),
    getActiveOperationSummaries: vi.fn(async () => []),
    onEvent: vi.fn((_listener: (event: unknown) => void) => off),
    subscribe: vi.fn(async () => 1),
    unsubscribe: vi.fn(async () => {}),
  }
  const projectManagement = {
    discoverProject: vi.fn(async () => manifestDocument),
    readManifest: vi.fn(async () => manifestDocument),
  }
  Object.defineProperty(window, 'ecosDesktop', {
    configurable: true,
    value: { aiRunner: api, projectManagement },
  })
  return { api, off }
}
export async function click(view: VueWrapper, label: string) {
  const btn = view.findAll('button').find((b) => b.text().includes(label))
  if (!btn) throw Error('Missing button ' + label)
  await btn.trigger('click')
  await flushPromises()
}
