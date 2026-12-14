// @vitest-environment happy-dom
import { flushPromises, mount } from '@vue/test-utils'
import { ref } from 'vue'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useWorkspaceLifecycle } from '@/composables/useWorkspaceLifecycle'
import EccDbConfigPanel from './EccDbConfigPanel.vue'

const mocks = vi.hoisted(() => ({
  read: vi.fn(),
  write: vi.fn(),
  update: vi.fn(),
  copy: vi.fn(),
  toast: vi.fn(),
}))
const running = ref(false)
vi.mock('@/utils/projectFiles', () => ({
  readOptionalProjectTextFile: mocks.read,
  writeProjectTextFile: mocks.write,
}))
vi.mock('@/api/workspace', () => ({ updateWorkspaceConfigurationApi: mocks.update }))
vi.mock('@/composables/useWorkspace', () => ({
  useWorkspace: () => ({ showToast: mocks.toast }),
}))
vi.mock('@/composables/useFlowRunner', () => ({
  isFlowExecutionActiveForWorkspace: () => running.value,
}))
vi.mock('../workbench-v2/workbenchExport', () => ({ copyText: mocks.copy }))

const fixture = {
  INPUT: {
    tech_lef_path: 'tech.lef',
    lef_paths: ['a.lef', 'b.lef'],
    lib_path: ['a.lib'],
    sdc_path: 'a.sdc',
    verilog_path: 'top.v',
    def_path: 'a.def',
    spef_path: '',
    vcd_path: '',
  },
  LayerSettings: { routing_layer_1st: 'MET2' },
  OUTPUT: { output_dir_path: 'out' },
  extra: { keep: true },
}
const lifecycle = useWorkspaceLifecycle()
function activate(id = 'ws') {
  const scope = lifecycle.beginSession({ workspaceId: id, projectRoot: `/demo/${id}` })
  lifecycle.activateSession(scope.sessionId, { workspaceRevision: 1 })
}
beforeEach(() => {
  vi.resetAllMocks()
  running.value = false
  activate()
  mocks.read.mockResolvedValue(JSON.stringify(fixture))
  mocks.copy.mockResolvedValue(true)
  mocks.update.mockResolvedValue({ workspaceRevision: 2 })
})
afterEach(() => lifecycle.closeSession())
const all = ['db.thread_number', 'db.spef_path', 'db.vcd_path', 'route.bottom_layer']
async function render(ids = all) {
  const wrapper = mount(EccDbConfigPanel, {
    props: { catalog: ids.map((id) => ({ id })) },
  })
  await flushPromises()
  return wrapper
}

it('shows resolved paths, lists, managed badges, copy controls and the original JSON', async () => {
  const wrapper = await render()
  expect(mocks.read).toHaveBeenCalledWith('config/db_ecc.json', {
    projectPath: '/demo/ws',
  })
  expect(wrapper.get<HTMLInputElement>('[name=thread_number]').element.value).toBe('4')
  expect(wrapper.findAll('dd button')).toHaveLength(8)
  expect(wrapper.findAll('dt small')).toHaveLength(3)
  expect(wrapper.findAll('dt span').map((item) => item.text())).toEqual(['2', '1'])
  await wrapper.get('dd button').trigger('click')
  expect(mocks.copy).toHaveBeenCalledWith('tech.lef')
  expect(JSON.parse(wrapper.get('details pre').text())).toEqual(fixture)
  wrapper.unmount()
})

it('validates thread bounds, respects running locks and commits one revisioned native update', async () => {
  const wrapper = await render()
  const threads = wrapper.get('[name=thread_number]')
  for (const invalid of [0, 257, 1.5, '']) {
    await threads.setValue(invalid)
    await wrapper.get('form').trigger('submit')
  }
  await threads.setValue(256)
  await wrapper.get('[name=routing_layer_1st]').setValue('Metal2')
  await wrapper.get('[name=spef_path]').setValue('top.spef')
  await wrapper.get('[name=vcd_path]').setValue('top.vcd')
  running.value = true
  await wrapper.get('form').trigger('submit')
  expect(mocks.update).not.toHaveBeenCalled()
  running.value = false
  await wrapper.get('form').trigger('submit')
  await flushPromises()
  expect(mocks.update).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      workspaceHandle: 'ws',
      expectedWorkspaceRevision: 1,
      configuration: {
        design: {},
        pdk: {},
        parameters: {
          'db.thread_number': 256,
          'db.spef_path': 'top.spef',
          'db.vcd_path': 'top.vcd',
          'route.bottom_layer': 'Metal2',
        },
      },
    }),
  )
  expect(lifecycle.session.value.workspaceRevision).toBe(2)
  expect(mocks.write).not.toHaveBeenCalled()
  expect(mocks.read).toHaveBeenCalledTimes(2)
  wrapper.unmount()
})

it('re-reads after native saves and merges only unsupported legacy fields', async () => {
  const wrapper = await render(['route.bottom_layer'])
  const version = lifecycle.resourceVersions.value['step-config']
  const refreshed = {
    ...fixture,
    LayerSettings: { routing_layer_1st: 'MET3' },
    OUTPUT: { output_dir_path: 'new' },
  }
  mocks.read.mockResolvedValue(JSON.stringify(refreshed))
  await wrapper.get('[name=routing_layer_1st]').setValue('MET3')
  await wrapper.get('[name=thread_number]').setValue(1)
  await wrapper.get('[name=vcd_path]').setValue('active.vcd')
  await wrapper.get('form').trigger('submit')
  await flushPromises()
  expect(mocks.update.mock.calls[0]![0].configuration.parameters).toEqual({
    'route.bottom_layer': 'MET3',
  })
  expect(mocks.write).toHaveBeenCalledExactlyOnceWith(
    'config/db_ecc.json',
    expect.any(String),
    { projectPath: '/demo/ws' },
  )
  expect(JSON.parse(mocks.write.mock.calls[0]![1])).toEqual({
    ...refreshed,
    INPUT: { ...fixture.INPUT, thread_number: 1, vcd_path: 'active.vcd' },
  })
  expect(lifecycle.resourceVersions.value['step-config']).toBeGreaterThan(version)
  expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({ severity: 'warn' }))
  wrapper.unmount()
})

it('does not bypass native errors or write a legacy patch after a run starts', async () => {
  const wrapper = await render(['db.thread_number'])
  await wrapper.get('[name=thread_number]').setValue(10)
  mocks.update.mockRejectedValue(new Error('revision conflict'))
  await wrapper.get('form').trigger('submit')
  await flushPromises()
  expect(mocks.toast).toHaveBeenCalledWith(
    expect.objectContaining({ severity: 'error', detail: 'revision conflict' }),
  )
  await wrapper.get('[name=thread_number]').setValue(4)
  await wrapper.get('[name=spef_path]').setValue('new.spef')
  mocks.read.mockImplementationOnce(async () => {
    running.value = true
    return JSON.stringify(fixture)
  })
  await wrapper.get('form').trigger('submit')
  await flushPromises()
  expect(mocks.write).not.toHaveBeenCalled()
  wrapper.unmount()
})

it('recovers missing or malformed data and ignores stale workspace reads', async () => {
  mocks.read.mockResolvedValueOnce(null).mockResolvedValueOnce('{')
  const wrapper = await render()
  expect(wrapper.get('[role=alert]').text()).toContain('db_ecc.json')
  await wrapper.get('.reload').trigger('click')
  await flushPromises()
  expect(wrapper.find('fieldset').exists()).toBe(false)
  let release!: (text: string) => void
  mocks.read.mockReturnValueOnce(
    new Promise<string>((resolve) => {
      release = resolve
    }),
  )
  lifecycle.invalidate('step-config')
  await flushPromises()
  activate('next')
  await flushPromises()
  release('{"INPUT":{"thread_number":99}}')
  await flushPromises()
  expect(mocks.read).toHaveBeenLastCalledWith('config/db_ecc.json', {
    projectPath: '/demo/next',
  })
  expect(wrapper.get<HTMLInputElement>('[name=thread_number]').element.value).toBe('4')
  wrapper.unmount()
})
