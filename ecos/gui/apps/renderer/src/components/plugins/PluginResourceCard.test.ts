// @vitest-environment happy-dom
import { flushPromises, mount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'

import type { InstallProgress, ResourceItem } from '@/api/plugin'
import { resourceToRow } from '@/views/pluginToolsRows'
import PluginResourceCard from './PluginResourceCard.vue'
import cardSource from './PluginResourceCard.vue?raw'

function resource(overrides: Partial<ResourceItem>): ResourceItem {
  return {
    id: 'tool:yosys',
    type: 'tool',
    name: 'yosys',
    display_name: 'Yosys',
    description: 'Open synthesis suite for RTL design with extensive passes.',
    category: 'synthesis',
    status: 'available',
    installed_version: null,
    available_versions: ['20260827'],
    active_version: null,
    active: false,
    path: null,
    managed_root: null,
    platform: 'linux-x86_64',
    size: 64 * 1024 * 1024,
    source: 'registry',
    homepage: 'https://github.com/YosysHQ/yosys',
    actions: ['install'],
    health: {},
    error: null,
    ...overrides,
  }
}

function mountCard(overrides: Partial<ResourceItem> = {}) {
  const row = resourceToRow(resource(overrides), undefined)
  return mount(PluginResourceCard, {
    props: { row, importing: false },
  })
}

describe('PluginResourceCard', () => {
  it('renders name, meta line, full description, and flow tags', () => {
    const wrapper = mountCard()

    expect(wrapper.find('.plugin-card-title strong').text()).toBe('Yosys')
    expect(wrapper.find('.plugin-card-title small').text()).toBe(
      'v20260827 · 64.00 MB · linux-x86_64',
    )
    const description = wrapper.find('.plugin-card-description')
    expect(description.text()).toBe(
      'Open synthesis suite for RTL design with extensive passes.',
    )
    expect(description.attributes('title')).toBe(
      'Open synthesis suite for RTL design with extensive passes.',
    )
    expect(wrapper.findAll('.resource-flow-tags b').map((tag) => tag.text())).toEqual([
      'Review',
      'Yosys',
    ])
  })

  it('shows the status pill matching the row status kind', () => {
    const available = mountCard()
    expect(available.find('.status-pill').classes()).toContain('available')

    const installed = mountCard({
      status: 'installed',
      installed_version: '20260827',
      actions: ['uninstall'],
    })
    expect(installed.find('.status-pill').classes()).toContain('installed')

    const error = mountCard({ status: 'error', error: 'boom' })
    expect(error.find('.status-pill').classes()).toContain('error')
    expect(error.find('.status-pill').attributes('title')).toBe('boom')
  })

  it('shows and copies verbatim download diagnostics behind a concise summary', async () => {
    const error =
      'Failed to download https://example.com/asset.tar: HTTP 503\nCNB timed out'
    const writeText = vi.fn(async () => undefined)
    const clipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard')
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    })
    const wrapper = mountCard({ status: 'error', error })
    try {
      expect(wrapper.get('.plugin-card-description').text()).toBe('Connection timeout')
      expect(wrapper.find('pre').exists()).toBe(false)
      await wrapper
        .findAll('button')
        .find((button) => button.text() === 'Details')!
        .trigger('click')
      expect(wrapper.get('pre').element.textContent).toBe(error)
      await wrapper
        .findAll('button')
        .find((button) => button.text() === 'Copy')!
        .trigger('click')
      await flushPromises()
      expect(writeText).toHaveBeenCalledWith(error)
      expect(wrapper.text()).toContain('Copied')
    } finally {
      wrapper.unmount()
      if (clipboard) Object.defineProperty(navigator, 'clipboard', clipboard)
      else Reflect.deleteProperty(navigator, 'clipboard')
    }
    const local = mountCard({
      status: 'missing',
      source: 'local',
      error: 'Installed resource path is missing',
    })
    expect(local.text()).not.toContain('Retry with CNB')
    local.unmount()
  })

  it('offers CNB only for the selected mirrored release and labels partial sizes', async () => {
    const wrapper = mountCard({
      id: 'pdk:ics55',
      type: 'pdk',
      name: 'ics55',
      display_name: 'ICS55',
      status: 'error',
      error: 'Failed to download https://example.com/ics55.tar: HTTP 503',
      available_versions: ['2.0.0', '1.0.0'],
      available_version_sizes: { '2.0.0': 30 * 1024 ** 2, '1.0.0': 60 * 1024 ** 2 },
      partial_size_versions: ['2.0.0'],
      mirror_available_versions: ['1.0.0'],
    })
    expect(wrapper.get('.plugin-card-title small').text()).toBe('≥ 30.00 MB')
    expect(wrapper.text()).not.toContain('Retry with CNB')
    await wrapper.get('select').setValue('1.0.0')
    expect(wrapper.get('.plugin-card-title small').text()).toBe('60.00 MB')
    await wrapper
      .findAll('button')
      .find((button) => button.text() === 'Retry with CNB')!
      .trigger('click')
    expect(wrapper.emitted('retryWithCnb')).toEqual([['1.0.0']])
    wrapper.unmount()
  })

  it('offers a plain Retry for the mirrorless built-in MPC archive', async () => {
    const wrapper = mountCard({
      id: 'mpc:mpc-frame',
      type: 'mpc',
      name: 'mpc-frame',
      display_name: 'MPC Frame',
      has_mirror: false,
      status: 'error',
      error: 'Failed to download https://example.com/mpc-frame.tar: HTTP 503',
    })
    expect(wrapper.text()).not.toContain('Retry with CNB')
    await wrapper
      .findAll('button')
      .find((button) => button.text() === 'Retry')!
      .trigger('click')
    expect(wrapper.emitted('action')).toEqual([['retry']])
    wrapper.unmount()
  })

  it('emits the primary action id when its labeled button is clicked', async () => {
    const wrapper = mountCard()
    const install = wrapper
      .findAll('button')
      .find((button) => button.text() === 'Install')!

    await install.trigger('click')
    expect(wrapper.emitted('action')).toEqual([['install']])
  })

  it('shows the homepage button only when the resource declares one', async () => {
    const withHomepage = mountCard()
    const homepageButton = withHomepage.find('[data-title="Homepage"]')
    expect(homepageButton.exists()).toBe(true)
    expect(homepageButton.attributes('aria-label')).toBe('Open homepage')
    await homepageButton.trigger('click')
    expect(withHomepage.emitted('homepage')).toHaveLength(1)

    const withoutHomepage = mountCard({ homepage: '' })
    expect(withoutHomepage.find('[data-title="Homepage"]').exists()).toBe(false)
  })

  it('hides the homepage button for non-web schemes', () => {
    const fileUrl = mountCard({ homepage: 'file:///etc/passwd' })
    expect(fileUrl.find('[data-title="Homepage"]').exists()).toBe(false)

    const customScheme = mountCard({ homepage: 'ecos-internal://open' })
    expect(customScheme.find('[data-title="Homepage"]').exists()).toBe(false)
  })

  it('hides the homepage button for malformed web URLs', () => {
    const malformed = mountCard({ homepage: 'https://' })
    expect(malformed.find('[data-title="Homepage"]').exists()).toBe(false)
  })

  it('clamps long descriptions to two lines', () => {
    expect(cardSource).toContain('-webkit-line-clamp: 2')
  })

  it('shows the live backend progress message instead of the description while installing', () => {
    const progress: InstallProgress = {
      resourceId: 'tool:yosys',
      resourceName: 'yosys',
      tool: 'yosys',
      phase: 'downloading',
      progress: 0.36,
      message: 'Downloading Yosys package 3/7: pkg.tar.bz2 (39.1 MB / 77.0 MB)...',
    }
    const row = resourceToRow(resource({ status: 'installing' }), progress)
    const wrapper = mount(PluginResourceCard, {
      props: { row, importing: false },
    })

    const description = wrapper.find('.plugin-card-description')
    expect(description.text()).toBe(
      'Downloading Yosys package 3/7: pkg.tar.bz2 (39.1 MB / 77.0 MB)...',
    )
    expect(description.classes()).toContain('is-live')
    expect(description.attributes('title')).toBe(
      'Downloading Yosys package 3/7: pkg.tar.bz2 (39.1 MB / 77.0 MB)...',
    )
  })

  it('shows a subtle checksum warning on installed rows missing a recorded checksum', () => {
    const wrapper = mountCard({
      status: 'installed',
      installed_version: '20260827',
      checksum_missing: true,
      actions: ['uninstall'],
    })

    expect(wrapper.find('.resource-checksum-hint').text()).toContain(
      'Checksum missing — reinstall recommended',
    )
  })

  it('hides the checksum warning while an update badge takes precedence', () => {
    const wrapper = mountCard({
      status: 'update_available',
      installed_version: '20250101',
      checksum_missing: true,
      actions: ['update'],
    })

    expect(wrapper.find('.resource-checksum-hint').exists()).toBe(false)
    expect(wrapper.find('.status-pill').text()).toBe('Update available')
  })

  it('shows a republished pill for a same-version republish', () => {
    const wrapper = mountCard({
      status: 'update_available',
      installed_version: '20260827',
      update_kind: 'rebuild',
      actions: ['update'],
    })

    expect(wrapper.find('.status-pill').text()).toBe('Republished')
  })

  it('shows a last-checked footnote when an update check has run', () => {
    const wrapper = mountCard({
      status: 'installed',
      installed_version: '20260827',
      actions: ['uninstall'],
      health: {
        update_check: {
          checked_at: '2020-01-01T00:00:00Z',
          stale: true,
          commit: null,
        },
      },
    })

    const footnote = wrapper.find('.resource-update-check')
    expect(footnote.text()).toContain('Last checked')
    expect(footnote.text()).toContain('may be outdated')
  })

  it('omits both footnotes for a plain installed row', () => {
    const wrapper = mountCard({
      status: 'installed',
      installed_version: '20260827',
      actions: ['uninstall'],
    })

    expect(wrapper.find('.resource-checksum-hint').exists()).toBe(false)
    expect(wrapper.find('.resource-update-check').exists()).toBe(false)
  })
})
