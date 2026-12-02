import type { ResourceItem } from '@/api/plugin'
import { describe, expect, it } from 'vitest'
import { buildSetupSuites } from './pluginSetupSuites'
import { resourceToRow } from './pluginToolsRows'

function installed(
  type: 'tool' | 'pdk',
  name: string,
  requires: string[] = [],
  overrides: Partial<ResourceItem> = {},
) {
  const resource: ResourceItem = {
    id: `${type}:${name}`,
    type,
    name,
    display_name: name,
    description: '',
    category: type,
    status: 'installed',
    installed_version: '1.0.0',
    available_versions: ['1.0.0'],
    active_version: '1.0.0',
    active: true,
    path: '/installed',
    managed_root: null,
    platform: null,
    size: null,
    source: 'registry',
    homepage: '',
    actions: ['uninstall'],
    health: {},
    error: null,
    requires,
    ...overrides,
  }
  return resourceToRow(resource, undefined)
}

describe('plugin setup suites', () => {
  const target = installed('pdk', 'target')
  const unrelated = installed('pdk', 'unrelated')

  it('includes the exact PDK family required by ECC', () => {
    const ecc = installed('tool', 'ecc', ['pdk:target'])
    expect(buildSetupSuites([ecc, unrelated, target])).toMatchObject({
      backend: { members: [ecc, target], unresolved: [] },
    })
  })

  it('keeps missing declared PDK families unresolved when another PDK is installed', () => {
    const ecc = installed('tool', 'ecc', ['pdk:target'])
    expect(buildSetupSuites([ecc, unrelated])).toMatchObject({
      backend: { members: [ecc], unresolved: ['pdk:target'] },
    })
  })

  it('uses an available family as a fallback only without a declared PDK requirement', () => {
    const ecc = installed('tool', 'ecc', ['tool:yosys'])
    expect(buildSetupSuites([ecc, unrelated])).toMatchObject({
      backend: { members: [ecc, unrelated], unresolved: [] },
    })
  })

  it('targets the registry install when ECC rejects an installed PDK of the required family', () => {
    const ecc = installed('tool', 'ecc', ['pdk:ics55'], {
      missing_requires: ['pdk:ics55'],
    })
    const local = installed('pdk', 'ics55', [], {
      id: 'pdk:ics55-local',
      source: 'local',
      actions: ['remove_reference'],
    })
    const registry = installed('pdk', 'ics55', [], {
      status: 'available',
      installed_version: null,
      active: false,
      path: null,
      actions: ['install'],
    })
    expect(buildSetupSuites([ecc, local, registry]).backend).toMatchObject({
      members: [ecc, registry],
      missingCount: 1,
      installable: [registry],
      unresolved: [],
    })
    expect(buildSetupSuites([ecc, local]).backend).toMatchObject({
      members: [ecc],
      missingCount: 1,
      installable: [],
      unresolved: ['pdk:ics55'],
    })
  })

  it('counts an updatable managed PDK as missing when ECC rejects its version', () => {
    const ecc = installed('tool', 'ecc', ['pdk:ics55'], {
      missing_requires: ['pdk:ics55'],
    })
    const update = installed('pdk', 'ics55', [], {
      status: 'update_available',
      available_versions: ['2.0.0'],
      actions: ['update', 'uninstall'],
    })
    expect(buildSetupSuites([ecc, update]).backend).toMatchObject({
      members: [ecc, update],
      missingCount: 1,
      installable: [update],
      unresolved: [],
    })
  })
})
