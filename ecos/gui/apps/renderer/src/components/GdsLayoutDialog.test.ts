// @vitest-environment happy-dom
import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import GdsLayoutDialog from './GdsLayoutDialog.vue'

const desktopMock = vi.hoisted(() => ({
  dialog: { pickFiles: vi.fn() },
  gdsViewer: {
    findStepGds: vi.fn(),
    open: vi.fn(),
  } as
    | {
        findStepGds: ReturnType<typeof vi.fn>
        open: ReturnType<typeof vi.fn>
      }
    | undefined,
}))

vi.mock('@/platform/desktop', () => ({
  getOptionalDesktopApi: () => desktopMock,
}))

vi.mock('@/i18n', () => ({
  useI18n: () => ({ locale: { value: 'en' } }),
}))

describe('GdsLayoutDialog', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('quick-opens discovered Harden GDS and lets users browse any GDS file', async () => {
    desktopMock.gdsViewer!.findStepGds.mockResolvedValue({
      gdsPath: '/proj/ws/21_harden_ecc/output/gcd_harden.gds',
      stepDirectory: '21_harden_ecc',
    })
    desktopMock.gdsViewer!.open.mockResolvedValue({
      gdsPath: '/proj/ws/21_harden_ecc/output/gcd_harden.gds',
      executable: '/usr/bin/klayout',
    })
    const showToast = vi.fn()
    const wrapper = mount(GdsLayoutDialog, {
      props: { visible: true, workspacePath: '/proj/ws', showToast },
      global: { stubs: { Dialog: { template: '<div><slot /></div>' } } },
    })
    await flushPromises()

    expect(wrapper.text()).toContain('gcd_harden.gds')
    const quickBtn = wrapper
      .findAll('button')
      .find((b) => b.text().includes('Open Harden GDS in KLayout'))!
    expect(quickBtn.attributes('disabled')).toBeUndefined()
    await quickBtn.trigger('click')
    await flushPromises()
    expect(desktopMock.gdsViewer!.open).toHaveBeenCalledWith({
      gdsPath: '/proj/ws/21_harden_ecc/output/gcd_harden.gds',
      workspacePath: '/proj/ws',
      step: 'harden',
    })
    expect(wrapper.emitted('close')).toHaveLength(1)

    desktopMock.dialog.pickFiles.mockResolvedValue(['/external/custom.gds.gz'])
    const browseBtn = wrapper
      .findAll('button')
      .find((b) => b.text().includes('Choose GDS File'))!
    await browseBtn.trigger('click')
    await flushPromises()
    expect(desktopMock.dialog.pickFiles).toHaveBeenCalledWith(
      expect.objectContaining({
        filters: [
          expect.objectContaining({
            extensions: ['gds', 'gds.gz', 'gds2', 'oas', 'oas.gz'],
          }),
        ],
      }),
    )
    expect(desktopMock.gdsViewer!.open).toHaveBeenLastCalledWith({
      gdsPath: '/external/custom.gds.gz',
    })
  })

  it('allows retry after the native picker rejects', async () => {
    desktopMock.dialog.pickFiles.mockRejectedValueOnce(Error('picker unavailable'))
    const wrapper = mount(GdsLayoutDialog, {
      props: { visible: true, workspacePath: '', showToast: vi.fn() },
      global: { stubs: { Dialog: { template: '<div><slot /></div>' } } },
    })
    const button = wrapper
      .findAll('button')
      .find((item) => item.text().includes('Choose GDS File'))!
    await button.trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('picker unavailable')
    expect(button.attributes('disabled')).toBeUndefined()
    wrapper.unmount()
  })

  it('disables quick-open Harden button when no Harden GDS exists yet', async () => {
    desktopMock.gdsViewer!.findStepGds.mockResolvedValue({
      gdsPath: null,
      stepDirectory: null,
    })
    const wrapper = mount(GdsLayoutDialog, {
      props: { visible: true, workspacePath: '/proj/ws', showToast: vi.fn() },
      global: { stubs: { Dialog: { template: '<div><slot /></div>' } } },
    })
    await flushPromises()

    const quickBtn = wrapper
      .findAll('button')
      .find((b) => b.text().includes('Open Harden GDS in KLayout'))!
    expect(quickBtn.attributes('disabled')).toBeDefined()
  })

  it('shows restart hint when desktop gdsViewer bridge is unavailable', async () => {
    const original = desktopMock.gdsViewer
    desktopMock.gdsViewer = undefined
    try {
      const wrapper = mount(GdsLayoutDialog, {
        props: { visible: true, workspacePath: '/proj/ws', showToast: vi.fn() },
        global: { stubs: { Dialog: { template: '<div><slot /></div>' } } },
      })
      await flushPromises()

      expect(wrapper.text()).toContain('Restart ECOS Studio')
      const quickBtn = wrapper
        .findAll('button')
        .find((b) => b.text().includes('Open Harden GDS in KLayout'))!
      expect(quickBtn.attributes('disabled')).toBeDefined()
    } finally {
      desktopMock.gdsViewer = original
    }
  })
})
