// @vitest-environment happy-dom
import { effectScope, ref } from 'vue'
import { expect, it, vi } from 'vitest'
import { useDiagnosticActions } from './useDiagnosticActions'
import { diagnoseFailure } from './failureDiagnosis'
const { askCopilot, showToast, exportDiagnosticBundle, focusTarget } = vi.hoisted(() => ({
  askCopilot: vi.fn(),
  showToast: vi.fn(),
  exportDiagnosticBundle: vi.fn(),
  focusTarget: vi.fn(),
}))
vi.mock('@/composables/useAskCopilot', () => ({ useAskCopilot: () => ({ askCopilot }) }))
vi.mock('@/composables/useWorkspace', () => ({ useWorkspace: () => ({ showToast }) }))
vi.mock('@/platform/desktop', () => ({
  getDesktopApi: () => ({
    diagnostics: { exportDiagnosticBundle },
    chipViewer: { focusTarget },
  }),
}))
it('routes failure evidence to the workspace tools and editable agent prompt', async () => {
  const opts = {
    project: ref('/p'),
    workspace: ref('/p/a'),
    id: ref('a'),
    diagnosis: ref(
      diagnoseFailure({ message: 'Error on line 22 of rtl/test.v', step: 'synthesis' }),
    ),
    params: vi.fn(),
    analysis: vi.fn(),
    layout: vi.fn(),
    macros: vi.fn(),
    resources: vi.fn(),
    doctor: vi.fn(),
    design: vi.fn(),
    source: vi.fn(),
    createWorkspace: vi.fn(),
    report: vi.fn(),
  }
  const scope = effectScope()
  const actions = scope.run(() => useDiagnosticActions(opts))!
  const action = {
    id: 'inspect',
    tier: 'guided' as const,
    label_key: '',
    label_fallback: '',
  }
  const jump = (ui_target: string, facts?: Record<string, unknown>) =>
    actions.jump({ action: { ...action, ui_target }, step: 'lvs', facts })
  await jump('chip_viewer.coords')
  expect(opts.analysis).toHaveBeenCalledWith('lvs')
  opts.layout.mockResolvedValue(true)
  await jump('chip_viewer.coords', { x: 2, y: 3 })
  expect(focusTarget).toHaveBeenCalledWith({
    workspacePath: '/p/a',
    step: 'lvs',
    kind: 'bbox',
    bbox: [2, 3, 2, 3],
  })
  await jump('step_config', { config_key: 'place.target_density' })
  expect(opts.params).toHaveBeenCalledWith('lvs')
  expect(actions.configKey.value).toBe('place.target_density')
  await jump('source_editor', { file: 'rtl/test.v', line: 22 })
  expect(opts.source).toHaveBeenCalledWith({ file: 'rtl/test.v', line: 22 })
  await jump('resource_manager')
  expect(opts.resources).toHaveBeenCalledOnce()
  actions.ask()
  const handoff = askCopilot.mock.lastCall?.[0]
  expect(handoff.workspacePath).toBe('/p/a')
  expect(JSON.parse(handoff.prompt.slice(handoff.prompt.indexOf('{')))).toMatchObject({
    code: null,
    causeStep: 'synthesis',
    substage: null,
    facts: {},
    excerpt: expect.any(Array),
    summary: expect.any(String),
    recoveryStartStep: null,
  })
  exportDiagnosticBundle.mockResolvedValueOnce({
    exported: true,
    path: '/chosen/report.json',
  })
  await actions.bundle()
  expect(exportDiagnosticBundle).toHaveBeenCalledWith({
    projectPath: '/p',
    workspacePath: '/p/a',
    workspaceId: 'a',
  })
  expect(showToast).toHaveBeenCalledWith(
    expect.objectContaining({ detail: '/chosen/report.json' }),
  )
  scope.stop()
})
