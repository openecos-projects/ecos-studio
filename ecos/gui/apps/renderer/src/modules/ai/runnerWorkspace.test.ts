// @vitest-environment happy-dom
import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useBackgroundOperationStore } from '@/stores/backgroundOperationStore'
import { rememberProjectHistoryEntry } from '@/utils/projectHistory'
import { useRunnerWorkspace } from './runnerWorkspace'

const { openProject, push, readManifest, currentProject, currentRoute } = vi.hoisted(
  () => ({
    openProject: vi.fn(),
    push: vi.fn(),
    readManifest: vi.fn(),
    currentProject: { value: null as { path: string } | null },
    currentRoute: { value: { path: '/', fullPath: '/' } },
  }),
)

vi.mock('@/composables/useWorkspace', () => ({
  useWorkspace: () => ({ currentProject, openProject }),
}))
vi.mock('@/utils/projectManagementRead', () => ({
  readProjectManagementManifest: readManifest,
}))
vi.mock('@/utils/projectHistory', () => ({
  rememberProjectHistoryEntry: vi.fn(),
}))
vi.mock('vue-router', () => ({
  useRouter: () => ({ push, currentRoute }),
}))

const sampleManifest = {
  schema_version: 1,
  project_type: 'backend',
  project_id: 'proj_gcd',
  name: 'GCD AI',
  design_name: 'gcd',
  description: '',
  root_path: '/projects/gcd',
  created_at: '2026-12-22T00:00:00.000Z',
  updated_at: '2026-12-22T00:00:00.000Z',
  base_design: { pdk: 'ics55', top_module: 'gcd_top', parameters: {} },
  objectives: { primary: 'timing', directions: {} },
  workspaces: [
    {
      workspace_id: 'cand_auto_1',
      name: 'cand_auto_1',
      workspace_path: '/projects/gcd/cand_auto_1',
      status: 'active',
    },
  ],
  mpc: null,
  best_workspace: null,
  qor_baseline: null,
}

describe('useRunnerWorkspace', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    setActivePinia(createPinia())
    currentProject.value = null
    currentRoute.value = { path: '/', fullPath: '/' }
    openProject.mockResolvedValue(true)
    push.mockResolvedValue(undefined)
    readManifest.mockResolvedValue(sampleManifest)
    vi.mocked(rememberProjectHistoryEntry).mockResolvedValue([])
  })

  it('opens the AI runner workspace, remembers the project with metadata, and un-hides background tasks', async () => {
    const background = useBackgroundOperationStore()
    background.forgetProject('/projects/gcd')
    const rememberSpy = vi.spyOn(background, 'rememberProject')

    const openRunner = useRunnerWorkspace()
    await openRunner('/projects/gcd', 'cand_auto_1', { session: 'ap-1' }, true)

    expect(openProject).toHaveBeenCalledWith(
      expect.objectContaining({
        path: '/projects/gcd/cand_auto_1',
        name: 'cand_auto_1',
      }),
      expect.objectContaining({
        projectContext: { projectRoot: '/projects/gcd', projectName: 'GCD AI' },
      }),
    )
    expect(rememberProjectHistoryEntry).toHaveBeenCalledWith(
      expect.objectContaining({
        id: '/projects/gcd',
        path: '/projects/gcd',
        name: 'GCD AI',
        projectType: 'backend',
        pdk: 'ics55',
        topModule: 'gcd_top',
      }),
    )
    expect(rememberSpy).toHaveBeenCalledWith('/projects/gcd')
    expect(push).toHaveBeenCalledWith({
      path: '/workspace/autopilot',
      query: {
        projectRoot: '/projects/gcd',
        projectName: 'GCD AI',
        workspaceId: 'cand_auto_1',
        session: 'ap-1',
      },
    })
  })

  it('still remembers the project and navigates when history persistence fails or workspace is already open', async () => {
    currentProject.value = { path: '/projects/gcd/cand_auto_1' }
    vi.mocked(rememberProjectHistoryEntry).mockRejectedValueOnce(new Error('disk error'))
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})

    const openRunner = useRunnerWorkspace()
    await openRunner('/projects/gcd', 'cand_auto_1', { tuning: 'tune-1' }, 'tuning')

    expect(openProject).not.toHaveBeenCalled()
    expect(rememberProjectHistoryEntry).toHaveBeenCalledOnce()
    expect(push).toHaveBeenCalledWith({
      path: '/workspace/ai-tools',
      query: {
        projectRoot: '/projects/gcd',
        projectName: 'GCD AI',
        workspaceId: 'cand_auto_1',
        tuning: 'tune-1',
      },
    })
    warnSpy.mockRestore()
  })
})
