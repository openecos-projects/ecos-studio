// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { rememberProjectHistoryEntry } from '@/utils/projectHistory'
import { resolveLocalProjectLaunchMode, useLocalProject } from './useLocalProject'

const { pickLocalRtl, openProject, push, runAllFlow, showToast } = vi.hoisted(() => ({
  pickLocalRtl: vi.fn(),
  openProject: vi.fn(),
  push: vi.fn(),
  runAllFlow: vi.fn(),
  showToast: vi.fn(),
}))

vi.mock('@/api/aiWorkspace', () => ({
  aiWorkspaceApi: { pickLocalRtl },
}))
vi.mock('@/utils/projectHistory', () => ({ rememberProjectHistoryEntry: vi.fn() }))
vi.mock('@/composables/useWorkspace', () => ({
  useWorkspace: () => ({ openProject, showToast }),
}))
vi.mock('vue-router', () => ({
  useRouter: () => ({ push }),
}))

describe('useLocalProject', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    openProject.mockResolvedValue(true)
    push.mockResolvedValue(undefined)
    runAllFlow.mockResolvedValue({ operationId: 'op-run', state: 'queued' })
  })

  it('normalizes legacy boolean and explicit launch modes', () => {
    expect(resolveLocalProjectLaunchMode()).toBe('workspace')
    expect(resolveLocalProjectLaunchMode(false)).toBe('workspace')
    expect(resolveLocalProjectLaunchMode(true)).toBe('autopilot')
    expect(resolveLocalProjectLaunchMode('workspace')).toBe('workspace')
    expect(resolveLocalProjectLaunchMode('autopilot')).toBe('autopilot')
    expect(resolveLocalProjectLaunchMode('run')).toBe('run')
  })

  it('opens workspace home and starts backend flow in run mode', async () => {
    const close = vi.fn()
    const local = useLocalProject(close, { runAllFlow })
    local.suggestName('gcd_top')

    await local.open({ projectPath: '/projects/gcd_top', workspaceId: 'main' }, 'run')

    expect(openProject).toHaveBeenCalledWith(
      expect.objectContaining({
        id: '/projects/gcd_top/main',
        path: '/projects/gcd_top/main',
        name: 'gcd_top · main',
      }),
      { projectContext: { projectRoot: '/projects/gcd_top', projectName: 'gcd_top' } },
    )
    expect(push).toHaveBeenCalledWith({
      path: '/workspace/home',
      query: {
        projectRoot: '/projects/gcd_top',
        workspaceId: 'main',
        projectName: 'gcd_top',
      },
    })
    expect(close).toHaveBeenCalledOnce()
    expect(runAllFlow).toHaveBeenCalledExactlyOnceWith({ rerun: false })
  })

  it('opens workspace home without running flow in workspace mode', async () => {
    const close = vi.fn()
    const local = useLocalProject(close, { runAllFlow })
    local.suggestName('_odd$top')
    expect(local.name.value).toBe('chip__odd_top')

    await local.open(
      { projectPath: '/projects/chip__odd_top', workspaceId: 'main' },
      'workspace',
    )

    expect(push).toHaveBeenCalledWith({
      path: '/workspace/home',
      query: {
        projectRoot: '/projects/chip__odd_top',
        workspaceId: 'main',
        projectName: 'chip__odd_top',
      },
    })
    expect(close).toHaveBeenCalledOnce()
    expect(runAllFlow).not.toHaveBeenCalled()
  })

  it('opens autopilot route without running direct backend flow', async () => {
    const close = vi.fn()
    const local = useLocalProject(close, { runAllFlow })
    local.suggestName('uart')

    await local.open({ projectPath: '/projects/uart', workspaceId: 'main' }, true)

    expect(push).toHaveBeenCalledWith({
      path: '/workspace/autopilot',
      query: {
        launch: '1',
        projectRoot: '/projects/uart',
        projectName: 'uart',
        workspaceId: 'main',
      },
    })
    expect(close).toHaveBeenCalledOnce()
    expect(runAllFlow).not.toHaveBeenCalled()
  })

  it('warns without interrupting launch when the history write fails', async () => {
    vi.mocked(rememberProjectHistoryEntry).mockRejectedValueOnce(Error('write failed'))
    const local = useLocalProject(vi.fn())
    await local.open({ projectPath: '/projects/alu', workspaceId: 'main' })
    expect(rememberProjectHistoryEntry).toHaveBeenCalledWith(
      expect.objectContaining({ path: '/projects/alu', name: 'alu' }),
    )
    expect(showToast).toHaveBeenCalledWith(expect.objectContaining({ severity: 'warn' }))
    expect(push).toHaveBeenCalledOnce()
  })

  it('records created project and surfaces an error if openProject returns false', async () => {
    openProject.mockResolvedValueOnce(false)
    const close = vi.fn()
    const local = useLocalProject(close, { runAllFlow })
    local.suggestName('alu')

    await local.perform(async () => {
      await local.open({ projectPath: '/projects/alu', workspaceId: 'main' }, 'run')
    })

    expect(local.created.value).toEqual({
      projectPath: '/projects/alu',
      workspaceId: 'main',
    })
    expect(local.error.value).toContain('/projects/alu/main')
    expect(rememberProjectHistoryEntry).not.toHaveBeenCalled()
    expect(close).not.toHaveBeenCalled()
    expect(runAllFlow).not.toHaveBeenCalled()
  })
})
