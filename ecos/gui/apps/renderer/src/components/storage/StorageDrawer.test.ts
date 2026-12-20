// @vitest-environment happy-dom
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { StudioStorageSnapshot } from '@ecos-studio/shared'
import { useI18n } from '@/i18n'
import { studioStorageApi } from '@/api/studioStorage'
import StorageDrawer from './StorageDrawer.vue'

vi.mock('@/api/studioStorage', () => ({
  studioStorageApi: { inspect: vi.fn(), openInFolder: vi.fn() },
}))

const snapshot: StudioStorageSnapshot = {
  scannedAt: '2026-12-05T00:00:00Z',
  totalProjectBytes: 100,
  resourceCacheBytes: 50,
  totalBytes: 150,
  truncated: false,
  projects: [
    {
      projectRoot: '/project',
      name: 'Chip',
      totalBytes: 100,
      workspaces: [
        {
          workspaceId: 'test',
          name: 'Experiment',
          path: '/project/test',
          exists: true,
          pinned: false,
          isBaseline: false,
          sizeBytes: 20,
        },
        {
          workspaceId: 'base',
          name: 'Baseline run',
          path: '/project/base',
          exists: true,
          pinned: true,
          isBaseline: true,
          sizeBytes: 80,
        },
      ],
    },
  ],
}

function openDrawer(open = true) {
  return mount(StorageDrawer, {
    props: { open, projectRoots: ['/project'] },
    global: { stubs: { teleport: true } },
  })
}

beforeEach(() => {
  vi.resetAllMocks()
  vi.mocked(studioStorageApi.inspect).mockResolvedValue(snapshot)
  vi.mocked(studioStorageApi.openInFolder).mockResolvedValue(true)
})
afterEach(() => useI18n().setLocale('en'))

describe('StorageDrawer', () => {
  it('shows sized and sorted workspaces with protection labels and routes both folder actions', async () => {
    const wrapper = openDrawer()
    await flushPromises()
    expect(studioStorageApi.inspect).toHaveBeenCalledWith(['/project'])
    expect(wrapper.get('dialog').element.open).toBe(true)
    expect(wrapper.get('.hero-value').text()).toBe('150 B')
    expect(wrapper.get('.project-share').attributes('style')).toContain('66.666')
    const workspaces = wrapper.findAll('.workspace-list li')
    expect(workspaces[0]?.text()).toContain('Baseline run')
    expect(workspaces[0]?.text()).toContain('🔒 Locked')
    expect(workspaces[1]?.text()).toContain('Cleanup candidate')
    await wrapper.get('.project-actions button').trigger('click')
    await wrapper.get('[aria-label="Open Folder · Experiment"]').trigger('click')
    expect(studioStorageApi.openInFolder).toHaveBeenNthCalledWith(1, '/project')
    expect(studioStorageApi.openInFolder).toHaveBeenNthCalledWith(2, '/project/test')
    await wrapper.findAll('.project-actions button')[1]?.trigger('click')
    expect(wrapper.emitted('open-project')).toEqual([['/project']])
    wrapper.unmount()
  })

  it('handles Escape, backdrop dismissal, reload, incomplete scans and locale changes', async () => {
    const wrapper = openDrawer(false)
    expect(studioStorageApi.inspect).not.toHaveBeenCalled()
    await wrapper.setProps({ open: true })
    await flushPromises()
    const dialog = wrapper.get('dialog')
    await dialog.trigger('cancel')
    await dialog.trigger('click')
    expect(wrapper.emitted('close')).toHaveLength(2)
    vi.mocked(studioStorageApi.inspect).mockResolvedValueOnce({
      ...snapshot,
      truncated: true,
    })
    await wrapper.get('.hero-header button').trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('Scan incomplete')
    expect(wrapper.text()).not.toContain('Cleanup candidate')
    useI18n().setLocale('zh-CN')
    await flushPromises()
    expect(wrapper.get('dialog').attributes('aria-label')).toBe('本地存储与清理')
    await wrapper.setProps({ open: false })
    expect(wrapper.get('dialog').element.open).toBe(false)
    wrapper.unmount()
  })

  it('shows scan and folder failures and allows retry', async () => {
    vi.mocked(studioStorageApi.inspect).mockRejectedValueOnce(new Error('unavailable'))
    const wrapper = openDrawer()
    await flushPromises()
    expect(wrapper.get('[role="alert"]').text()).toContain('Could not inspect')
    await wrapper.get('.hero-header button').trigger('click')
    await flushPromises()
    vi.mocked(studioStorageApi.openInFolder).mockResolvedValueOnce(false)
    await wrapper.get('.project-actions button').trigger('click')
    await flushPromises()
    expect(wrapper.get('[role="alert"]').text()).toContain('Could not open')
    wrapper.unmount()
  })
})

it('separates shared toolchain data from disposable storage', async () => {
  vi.mocked(studioStorageApi.inspect).mockResolvedValue({
    ...snapshot,
    totalBytes: 200,
    sharedDataBytes: 50,
  })
  const wrapper = openDrawer()
  await flushPromises()
  expect(wrapper.get('.storage-legend').text()).toContain(
    'Shared toolchain (protected from cleanup)',
  )
  expect(wrapper.get('.shared-share').attributes('style')).toContain('25%')
  wrapper.unmount()
})
