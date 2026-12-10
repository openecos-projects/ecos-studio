import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { effectScope, nextTick, ref } from 'vue'
import type {
  DesktopApi,
  EccWorkspaceCreateValidationRequest,
  EccWorkspaceCreateValidationResult,
  WorkspaceConfig,
} from '@ecos-studio/shared'

const validate =
  vi.fn<
    (
      request: EccWorkspaceCreateValidationRequest,
    ) => Promise<EccWorkspaceCreateValidationResult>
  >()

vi.mock('@/platform/desktop', () => ({
  getDesktopApi: () =>
    ({ workspaceCreationModel: { validate } }) as unknown as DesktopApi,
}))
vi.mock('@/api/workspaceParameterCatalog', () => ({
  loadWorkspaceParameterDisplayIndex: async () => ({ clock_tree: 'geometry.clock_tree' }),
}))

import { backendWorkspaceOptions } from '@/api/workspace'
import { useWorkspaceCreateValidation } from './useWorkspaceCreateValidation'

function config(directory = '/projects/demo/ws_1/'): WorkspaceConfig {
  return {
    directory,
    origin_def: '',
    origin_verilog: '/rtl/top.v',
    parameters: { design: 'top', top_module: 'top', clock: 'clk', clock_tree: true },
    pdk: 'ics55',
    pdk_root: '/pdks/ics55',
    project_context: {
      mode: 'select',
      project_json_path: '/projects/demo/project.json',
      project_name: 'demo',
      project_root: '/projects/demo',
    },
    rtl_list: ['/rtl/top.v'],
  }
}

const checked = (
  issues: EccWorkspaceCreateValidationResult['issues'] = [],
): EccWorkspaceCreateValidationResult => ({ availability: 'checked', issues })
const issue = (severity: 'error' | 'warning', code: string) => ({
  code,
  details: { reason: `${code} reason` },
  path: 'workspace create',
  severity,
})

function setup(initial: WorkspaceConfig | null) {
  const source = ref<WorkspaceConfig | null>(initial)
  const scope = effectScope()
  const validation = scope.run(() =>
    useWorkspaceCreateValidation(() => source.value, { debounceMs: 100 }),
  )!
  return { scope, source, validation }
}

beforeEach(() => {
  vi.useFakeTimers()
  validate.mockReset()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('useWorkspaceCreateValidation', () => {
  it('checks the request Create would submit after the debounce', async () => {
    validate.mockResolvedValue(checked())
    const { validation } = setup(config())

    expect(validation.state.value).toBe('checking')
    expect(validate).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(100)

    const { designTool: _designTool, ...expected } = backendWorkspaceOptions(
      config(),
      '/projects/demo/ws_1',
      { clock_tree: 'geometry.clock_tree' },
    )
    expect(validate).toHaveBeenCalledWith(expected)
    expect(validation.state.value).toBe('checked')
    expect(validation.result.value).toEqual(checked())
    expect(validation.blocksCreate.value).toBe(false)
  })

  it('blocks Create on errors only', async () => {
    validate.mockResolvedValueOnce(
      checked([issue('warning', 'config_error'), issue('error', 'run_exists')]),
    )
    const { source, validation } = setup(config())
    await vi.advanceTimersByTimeAsync(100)

    expect(validation.errors.value).toEqual([issue('error', 'run_exists')])
    expect(validation.warnings.value).toEqual([issue('warning', 'config_error')])
    expect(validation.blocksCreate.value).toBe(true)

    validate.mockResolvedValueOnce(checked([issue('warning', 'config_error')]))
    source.value = config('/projects/demo/ws_2')
    await nextTick()
    expect(validation.blocksCreate.value).toBe(false)
    await vi.advanceTimersByTimeAsync(100)
    expect(validation.blocksCreate.value).toBe(false)
  })

  it('discards a result for an outdated config', async () => {
    let resolveFirst!: (value: EccWorkspaceCreateValidationResult) => void
    validate
      .mockImplementationOnce(() => new Promise((resolve) => (resolveFirst = resolve)))
      .mockResolvedValueOnce(checked())
    const { source, validation } = setup(config())
    await vi.advanceTimersByTimeAsync(100)

    source.value = config('/projects/demo/ws_2')
    await nextTick()
    resolveFirst(checked([issue('error', 'run_exists')]))
    await vi.advanceTimersByTimeAsync(100)

    expect(validate).toHaveBeenCalledTimes(2)
    expect(validation.result.value).toEqual(checked())
    expect(validation.blocksCreate.value).toBe(false)
  })

  it('checks once for edits inside the debounce window', async () => {
    validate.mockResolvedValue(checked())
    const { source } = setup(config())
    await vi.advanceTimersByTimeAsync(50)
    source.value = config('/projects/demo/ws_2')
    await nextTick()
    await vi.advanceTimersByTimeAsync(100)

    expect(validate).toHaveBeenCalledTimes(1)
    expect(validate.mock.calls[0]![0].targetDirectory).toBe('/projects/demo/ws_2')
  })

  it('does not block Create when the check fails or is unavailable', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    validate.mockRejectedValueOnce(new Error('IPC failed'))
    const { source, validation } = setup(config())
    await vi.advanceTimersByTimeAsync(100)
    expect(validation.state.value).toBe('failed')
    expect(validation.blocksCreate.value).toBe(false)

    validate.mockResolvedValueOnce({
      availability: 'unavailable',
      pendingProjectChanges: true,
      issues: [
        {
          code: 'config.invalid',
          path: 'workspace create',
          severity: 'error',
          details: { reason: 'Missing saved RTL' },
        },
      ],
    })
    source.value = config('/projects/demo/ws_2')
    await nextTick()
    await vi.advanceTimersByTimeAsync(100)
    expect(validation.state.value).toBe('checked')
    expect(validation.blocksCreate.value).toBe(false)
  })

  it('stays idle without a config and stops when its scope ends', async () => {
    validate.mockResolvedValue(checked())
    const { scope, source, validation } = setup(null)
    expect(validation.state.value).toBe('idle')

    source.value = config()
    await nextTick()
    scope.stop()
    await vi.advanceTimersByTimeAsync(100)
    expect(validate).not.toHaveBeenCalled()
  })
})
