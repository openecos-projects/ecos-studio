import { describe, expect, it, vi } from 'vitest'

import type { ResourceItem } from '@/api/plugin'
import {
  compactResourceMessage,
  formatResourceSize,
  formatResourceSizeMb,
  formatResourceVersion,
  isEdaToolRow,
  primaryActionForRow,
  resourceToRow,
  removalActionForRow,
  rowActionForStatus,
  createPrimaryActionTask,
  canImportLocalResource,
} from './pluginToolsRows'

function resource(overrides: Partial<ResourceItem>): ResourceItem {
  return {
    id: 'pdk:ics55',
    type: 'pdk',
    name: 'ics55',
    display_name: 'ICSPROUT 55nm PDK',
    description: 'Integrated Circuit Systems 55nm PDK',
    category: 'pdk',
    status: 'available',
    installed_version: null,
    available_versions: ['2.0.0'],
    active_version: null,
    active: false,
    path: null,
    managed_root: '/home/user/.local/share/ecos-studio/pdks',
    platform: 'all-platform',
    size: 432000000,
    source: 'registry',
    homepage: '',
    actions: ['install'],
    health: {},
    error: null,
    ...overrides,
  }
}

describe('pluginToolsRows', () => {
  it('maps standalone Verilator into EDA tools with Lint and Sim flow tags', () => {
    const row = resourceToRow(
      resource({
        id: 'tool:verilator',
        type: 'tool',
        name: 'verilator',
        display_name: 'Verilator',
        description: 'Pinned Verilator 5.050 SystemVerilog simulator',
        category: 'simulation',
        available_versions: ['5.050'],
        size: 6413405,
      }),
      undefined,
    )

    expect(row).toMatchObject({
      id: 'tool:verilator',
      icon: 'V',
      version: 'v5.050',
      flowTags: ['Lint', 'Sim'],
      isFrontendTool: true,
    })
    expect(isEdaToolRow(row)).toBe(true)
  })

  it('does not prefix the latest resource version with v', () => {
    expect(formatResourceVersion('latest')).toBe('latest')
    expect(formatResourceVersion('vlatest')).toBe('latest')
    expect(formatResourceVersion('5.050')).toBe('v5.050')

    const row = resourceToRow(
      resource({
        id: 'tool:surfer',
        type: 'tool',
        name: 'surfer',
        display_name: 'Surfer',
        available_versions: ['latest'],
      }),
      undefined,
    )

    expect(row.version).toBe('latest')
  })

  it('distinguishes ICS55 data identifiers and pinned commits from release numbers', () => {
    const commit = '5'.repeat(40)
    for (const [version, label] of [
      ['ics55-v2', 'ics55-v2'],
      [commit, commit],
      ['v2-2026.10.28-r1', 'v2-2026.10.28-r1'],
      ['2.0.0', 'v2.0.0'],
      ['2', 'v2'],
    ] as const) {
      const row = resourceToRow(
        resource({ status: 'installed', installed_version: version }),
        undefined,
      )
      expect(row.version).toBe(label)
    }
  })

  it('maps an available registry PDK to an installable row', () => {
    const row = resourceToRow(resource({}), undefined)

    expect(row).toMatchObject({
      id: 'pdk:ics55',
      type: 'pdk',
      name: 'ICSPROUT 55nm PDK',
      version: 'v2.0.0',
      sizeLabel: '411.99 MB',
      statusKind: 'available',
      statusText: 'Available',
    })
  })

  it('maps an MPC source project without treating it as an EDA tool', () => {
    const row = resourceToRow(
      resource({
        id: 'mpc:mpc-frame',
        type: 'mpc',
        name: 'mpc-frame',
        display_name: 'MPC Frame',
        description: 'Multi-project chip frame template.',
        category: 'mpc',
        managed_root: '/home/user/.local/share/ecos-studio/mpcs',
        platform: 'all-platform',
        size: 470085,
      }),
      undefined,
    )

    expect(row).toMatchObject({
      id: 'mpc:mpc-frame',
      type: 'mpc',
      icon: 'MPC',
      accent: '#3f7cac',
      statusKind: 'available',
      sizeLabel: '0.45 MB',
    })
    expect(canImportLocalResource(row)).toBe(false)
  })

  it('maps active managed PDK to installed row', () => {
    const row = resourceToRow(
      resource({
        status: 'installed',
        installed_version: '2.0.0',
        active_version: '2.0.0',
        active: true,
        path: '/tmp/pdks/ics55/2.0.0',
        actions: ['validate', 'uninstall'],
        health: { managed: true },
      }),
      undefined,
    )

    expect(row.statusKind).toBe('installed')
    expect(row.statusText).toBe('Active')
    expect(row.version).toBe('v2.0.0')
  })

  it('maps progress to installing state', () => {
    const row = resourceToRow(resource({ status: 'installing' }), {
      resourceId: 'pdk:ics55',
      resourceName: 'ics55',
      tool: 'ics55',
      phase: 'downloading',
      progress: 0.5,
      message:
        'Downloading ICsprout 55nm PDK package 3/7: ICsprout55_SC9T_BASIC_HVT_liberty_nldm.tar.bz2 (39.1 MB / 77.0 MB)...',
    })

    expect(row.statusKind).toBe('installing')
    expect(row.statusText).toBe('Downloading')
    expect(row).not.toHaveProperty('statusIcon')
    expect(row.progressPercent).toBe(50)
    expect(row.progressMessage).toBe(
      'Downloading ICsprout 55nm PDK package 3/7: ICsprout55_SC9T_BASIC_HVT_liberty_nldm.tar.bz2 (39.1 MB / 77.0 MB)...',
    )
  })

  it('exposes no progress message when no install is running', () => {
    const row = resourceToRow(resource({}), undefined)

    expect(row.progressPercent).toBeNull()
    expect(row.progressMessage).toBeNull()
  })

  it('maps post-install progress to initializing state', () => {
    const row = resourceToRow(resource({ status: 'installing' }), {
      resourceId: 'pdk:ics55',
      resourceName: 'ics55',
      tool: 'ics55',
      phase: 'post_install',
      progress: 0,
      message: 'Running PDK post-install steps...',
    })

    expect(row.statusKind).toBe('installing')
    expect(row.statusText).toBe('Post-install')
    expect(row).not.toHaveProperty('statusIcon')
  })

  it('keeps backend error details compact in visible row copy', () => {
    const error =
      'Failed to download https://github.com/openecos-projects/icsprout55-pdk/archive/refs/tags/v2-2026.10.28.tar.gz: fetch failed (UND_ERR_CONNECT_TIMEOUT: Connect Timeout)'
    const row = resourceToRow(
      resource({
        status: 'error',
        description: '',
        path: null,
        error,
      }),
      undefined,
    )

    expect(row.statusKind).toBe('error')
    expect(row.statusText).toBe('Error')
    expect(row.description).toBe('Connection timeout')
    expect(row.description).not.toContain('https://')
    expect(row.description).not.toContain('UND_ERR')
    expect(row.descriptionTitle).toBe(error)
    expect(row.statusTitle).toBe(error)
  })

  it('prefers compact error summaries over registry descriptions on failed rows', () => {
    const error =
      'Failed to download https://github.com/openecos-projects/icsprout55-pdk/archive/refs/tags/v2-2026.10.28.tar.gz: fetch failed (UND_ERR_CONNECT_TIMEOUT: Connect Timeout)'
    const row = resourceToRow(
      resource({
        status: 'error',
        description: 'Integrated Circuit Systems 55nm PDK',
        path: null,
        error,
      }),
      undefined,
    )

    expect(row.description).toBe('Connection timeout')
    expect(row.descriptionTitle).toBe(error)
  })

  it('compacts verbose resource messages for visible alerts', () => {
    expect(
      compactResourceMessage(
        'Failed to download https://github.com/openecos-projects/icsprout55-pdk/archive/refs/tags/v2-2026.10.28.tar.gz: fetch failed (UND_ERR_CONNECT_TIMEOUT: Connect Timeout)',
      ),
    ).toBe('Connection timeout')
    expect(
      compactResourceMessage(
        'Failed to download https://example.invalid/archive.tar.gz: fetch failed',
      ),
    ).toBe('Download failed')
    expect(compactResourceMessage('Checksum mismatch')).toBe('Checksum mismatch')
  })

  it('formats resource sizes from bytes', () => {
    expect(formatResourceSize(null)).toEqual({ sizeLabel: '-', sizeMb: 0 })
    expect(formatResourceSize(432000000)).toEqual({
      sizeLabel: '411.99 MB',
      sizeMb: 411.9873046875,
    })
    expect(formatResourceSize(300 * 1024)).toEqual({
      sizeLabel: '0.29 MB',
      sizeMb: 0.29296875,
    })
    expect(formatResourceSize(2 * 1024 * 1024 * 1024)).toEqual({
      sizeLabel: '2.00 GB',
      sizeMb: 2048,
    })
    expect(formatResourceSizeMb(0)).toBe('0.00 MB')
    expect(formatResourceSizeMb(0.125)).toBe('0.13 MB')
    expect(formatResourceSizeMb(2048)).toBe('2.00 GB')
  })

  it('chooses actions from resource action list', () => {
    expect(
      rowActionForStatus(resource({ status: 'available', actions: ['install'] })),
    ).toBe('install')
    expect(
      rowActionForStatus(resource({ status: 'update_available', actions: ['update'] })),
    ).toBe('update')
    expect(
      rowActionForStatus(resource({ status: 'installed', actions: ['uninstall'] })),
    ).toBe('uninstall')
    expect(
      rowActionForStatus(
        resource({ status: 'installed', actions: ['remove_reference'] }),
      ),
    ).toBe('remove_reference')
    expect(rowActionForStatus(resource({ status: 'installing', actions: [] }))).toBe(
      'cancel',
    )
    expect(
      rowActionForStatus(resource({ status: 'uninstalling', actions: ['uninstall'] })),
    ).toBe('none')
    expect(
      rowActionForStatus(resource({ status: 'removing', actions: ['remove_reference'] })),
    ).toBe('none')
  })

  it('identifies rows with primary download actions', () => {
    expect(
      primaryActionForRow(
        resourceToRow(resource({ status: 'available', actions: ['install'] }), undefined),
      ),
    ).toBe('install')
    expect(
      primaryActionForRow(
        resourceToRow(
          resource({ status: 'update_available', actions: ['update'] }),
          undefined,
        ),
      ),
    ).toBe('update')
    expect(
      primaryActionForRow(
        resourceToRow(
          resource({
            status: 'installed',
            source: 'local',
            actions: ['validate', 'remove_reference'],
          }),
          undefined,
        ),
      ),
    ).toBeNull()
  })

  it('maps local unmanaged tools with install action to replace rows', async () => {
    const installResource = vi.fn(async () => undefined)
    const updateResource = vi.fn(async () => undefined)
    const row = resourceToRow(
      resource({
        id: 'tool:yosys',
        type: 'tool',
        name: 'yosys',
        display_name: 'Yosys',
        description: 'RTL synthesis',
        category: 'synthesis',
        status: 'installed',
        installed_version: '0.66+154',
        available_versions: ['2026-05-13'],
        active_version: '0.66+154',
        active: true,
        path: '/tmp/oss-cad-suite',
        managed_root: '/home/user/.local/share/ecos-studio/tools',
        source: 'local',
        actions: ['install', 'remove_reference'],
        health: { managed: false },
      }),
      undefined,
    )

    expect(row.statusKind).toBe('installed')
    expect(row.statusText).toBe('Local')
    expect(rowActionForStatus(row.resource)).toBe('replace')
    expect(primaryActionForRow(row)).toBe('replace')
    expect(removalActionForRow(row)).toBe('remove_reference')

    await createPrimaryActionTask(row, { installResource, updateResource })

    expect(installResource).toHaveBeenCalledWith('tool:yosys')
    expect(updateResource).not.toHaveBeenCalled()
  })

  it('maps local unmanaged tools without install action to removable local rows', () => {
    const row = resourceToRow(
      resource({
        id: 'tool:yosys',
        type: 'tool',
        name: 'yosys',
        display_name: 'Yosys',
        description: 'RTL synthesis',
        category: 'synthesis',
        status: 'installed',
        installed_version: '0.66+154',
        available_versions: ['2026-05-13'],
        active_version: '0.66+154',
        active: true,
        path: '/tmp/oss-cad-suite',
        managed_root: '/home/user/.local/share/ecos-studio/tools',
        source: 'local',
        actions: ['remove_reference'],
        health: { managed: false },
      }),
      undefined,
    )

    expect(row.statusText).toBe('Local')
    expect(rowActionForStatus(row.resource)).toBe('remove_reference')
    expect(primaryActionForRow(row)).toBeNull()
    expect(removalActionForRow(row)).toBe('remove_reference')
  })

  it('maps local unmanaged tools with unknown versions to local rows', () => {
    const row = resourceToRow(
      resource({
        id: 'tool:yosys',
        type: 'tool',
        name: 'yosys',
        display_name: 'Yosys',
        description: 'RTL synthesis',
        category: 'synthesis',
        status: 'installed',
        installed_version: null,
        available_versions: ['2026-05-13'],
        active_version: null,
        active: true,
        path: '/tmp/oss-cad-suite',
        managed_root: '/home/user/.local/share/ecos-studio/tools',
        source: 'local',
        actions: ['install', 'remove_reference'],
        health: { managed: false },
      }),
      undefined,
    )

    expect(row.version).toBe('Local')
    expect(row.statusText).toBe('Local')
  })

  it('allows local import for tool and PDK rows that are not currently mutating', () => {
    expect(
      canImportLocalResource(
        resourceToRow(
          resource({
            id: 'tool:yosys',
            type: 'tool',
            status: 'available',
            actions: ['install'],
          }),
          undefined,
        ),
      ),
    ).toBe(true)
    expect(
      canImportLocalResource(
        resourceToRow(
          resource({
            id: 'pdk:ics55',
            type: 'pdk',
            status: 'available',
            actions: ['install'],
          }),
          undefined,
        ),
      ),
    ).toBe(true)
    expect(
      canImportLocalResource(
        resourceToRow(
          resource({
            id: 'tool:yosys',
            type: 'tool',
            status: 'installing',
            actions: [],
          }),
          undefined,
        ),
      ),
    ).toBe(false)
    expect(
      canImportLocalResource(
        resourceToRow(
          resource({
            id: 'tool:yosys',
            type: 'tool',
            status: 'uninstalling',
            actions: [],
          }),
          undefined,
        ),
      ),
    ).toBe(false)
  })

  it('describes a newer published version as an update', () => {
    const row = resourceToRow(
      resource({
        status: 'update_available',
        installed_version: '2.0.0',
        update_kind: 'version',
        actions: ['update'],
      }),
      undefined,
    )

    expect(row.statusKind).toBe('update')
    expect(row.statusText).toBe('Update available')
  })

  it('describes a same-version republish as republished', () => {
    const row = resourceToRow(
      resource({
        status: 'update_available',
        installed_version: '2.0.0',
        update_kind: 'rebuild',
        actions: ['update'],
      }),
      undefined,
    )

    expect(row.statusKind).toBe('update')
    expect(row.statusText).toBe('Republished')
  })

  it('defaults an unknown update kind to the generic update text', () => {
    const row = resourceToRow(
      resource({
        status: 'update_available',
        installed_version: '2.0.0',
        actions: ['update'],
      }),
      undefined,
    )

    expect(row.statusKind).toBe('update')
    expect(row.statusText).toBe('Update available')
  })

  it('surfaces a checksum hint on installed rows without altering their status', () => {
    const row = resourceToRow(
      resource({
        status: 'installed',
        installed_version: '2.0.0',
        checksum_missing: true,
        actions: ['uninstall'],
      }),
      undefined,
    )

    expect(row.statusKind).toBe('installed')
    expect(row.statusText).toBe('Installed')
    expect(row.checksumHint).toBe('Checksum missing — reinstall recommended')
  })

  it('yields the checksum hint to the update badge while an update is pending', () => {
    const row = resourceToRow(
      resource({
        status: 'update_available',
        installed_version: '2.0.0',
        checksum_missing: true,
        actions: ['update'],
      }),
      undefined,
    )

    expect(row.statusKind).toBe('update')
    expect(row.checksumHint).toBeNull()
  })

  it('hides the checksum hint while the resource is mutating or intact', () => {
    const installing = resourceToRow(
      resource({ status: 'installing', checksum_missing: true, actions: ['cancel'] }),
      undefined,
    )
    expect(installing.checksumHint).toBeNull()

    const intact = resourceToRow(
      resource({
        status: 'installed',
        installed_version: '2.0.0',
        actions: ['uninstall'],
      }),
      undefined,
    )
    expect(intact.checksumHint).toBeNull()
  })

  it('exposes a last-checked footnote from the update check health record', () => {
    const row = resourceToRow(
      resource({
        status: 'installed',
        installed_version: '2.0.0',
        health: {
          update_check: {
            checked_at: '2020-01-01T00:00:00Z',
            stale: true,
            commit: 'abcdef1234567890',
          },
        },
      }),
      undefined,
    )

    expect(row.updateCheckLabel).toMatch(/^Last checked \d+ days ago/)
    expect(row.updateCheckLabel).toContain('may be outdated')
    expect(row.updateCheckLabel).toContain('abcdef12')
  })

  it('omits the last-checked footnote without an update check record', () => {
    const row = resourceToRow(
      resource({ status: 'installed', installed_version: '2.0.0' }),
      undefined,
    )

    expect(row.updateCheckLabel).toBeNull()
  })
})
