import { describe, expect, it } from 'vitest'
import type { WorkspaceConfig } from '@ecos-studio/shared'
import { backendWorkspaceOptions } from './workspace'

function baseConfig(overrides: Partial<WorkspaceConfig> = {}): WorkspaceConfig {
  return {
    directory: '/projects/gcd/runs/baseline',
    pdk: 'ics55',
    pdk_root: '/pdks/ics55',
    parameters: { design: 'gcd', top_module: 'gcd', clock: 'clk' },
    origin_def: '',
    origin_verilog: '/projects/gcd/origin/gcd.v',
    rtl_list: ['/projects/gcd/origin/gcd.v'],
    ...overrides,
  }
}

describe('backendWorkspaceOptions ecc.toml persistence payload', () => {
  it('preserves a wizard EMIR override in the workspace parameters', () => {
    const path = '/foundry/user.tech'
    const options = backendWorkspaceOptions(
      baseConfig({ parameters: { 'emir.technology_file_path': path } }),
      '/projects/gcd/runs/baseline',
    )
    expect(options.workspaceSpec.parameters).toMatchObject({
      'emir.technology_file_path': path,
    })
  })

  it.each([
    ['synthesis', 'Harden', true],
    ['synthesis', 'emir', true],
    ['synthesis', 'sta', false],
    ['harden', 'harden', false],
  ] as const)(
    'handles a nested EMIR override for %s through %s',
    (start_step, end_step, enabled) => {
      const path = '/user/selected.tech'
      const options = backendWorkspaceOptions(
        baseConfig({
          parameters: { emir: { technology_file_path: path } },
          flow_config: { start_step, end_step, steps: [] },
        }),
        '/projects/gcd/runs/baseline',
      )
      const params = options.workspaceSpec.parameters as Record<string, unknown>
      expect(params['emir.technology_file_path']).toBe(enabled ? path : undefined)
    },
  )

  it('omits eccPdkConfig when no external paths or manual selection exist', () => {
    const options = backendWorkspaceOptions(
      baseConfig({ pdk_config_mode: 'default' }),
      '/projects/gcd/runs/baseline',
    )
    expect(options).not.toHaveProperty('eccPdkConfig')
  })

  it('carries external paths alone in default mode', () => {
    const options = backendWorkspaceOptions(
      baseConfig({
        pdk_config_mode: 'default',
        pdk_external_paths: ['/macros/sram'],
      }),
      '/projects/gcd/runs/baseline',
    )
    expect(options.eccPdkConfig).toEqual({ externalPaths: ['/macros/sram'] })
  })

  it('records the manual selection as pdk overrides with absolute paths', () => {
    const options = backendWorkspaceOptions(
      baseConfig({
        pdk_config_mode: 'manual',
        pdk_external_paths: ['/macros/sram'],
        pdk_config: {
          mode: 'manual',
          tech_lef: ['/pdks/ics55/prtech/tech.lef'],
          cell_lef: ['/pdks/ics55/IP/lef/std.lef', '/macros/sram/sram.lef'],
          liberty: ['/macros/sram/sram.lib'],
        },
      }),
      '/projects/gcd/runs/baseline',
    )
    expect(options.eccPdkConfig).toEqual({
      externalPaths: ['/macros/sram'],
      overrides: {
        tech: '/pdks/ics55/prtech/tech.lef',
        lefs: ['/pdks/ics55/IP/lef/std.lef', '/macros/sram/sram.lef'],
        libs: ['/macros/sram/sram.lib'],
      },
    })
  })

  it('binds overridden defaults as explicit files without rewriting ecc.toml overrides', () => {
    const effective = {
      tech_lef: ['/pdks/ics55/prtech/tech.lef'],
      cell_lef: ['/pdks/ics55/lef/standard.lef'],
      liberty: ['/macros/sram/sram.lib'],
    }
    const options = backendWorkspaceOptions(
      baseConfig({
        pdk_config_mode: 'default',
        pdk_effective_resources: effective,
        pdk_external_paths: ['/macros/sram'],
      }),
      '/projects/gcd/runs/baseline',
    )
    expect(options.workspaceSpec.pdk).toMatchObject({
      mode: 'manual',
      files: [
        { fileId: 'tech', role: 'tech' },
        { fileId: 'lef-1', role: 'lef' },
        { fileId: 'liberty-1', role: 'liberty' },
      ],
    })
    expect(options.workspaceBindings.pdk).toMatchObject({
      files: {
        tech: effective.tech_lef[0],
        'lef-1': effective.cell_lef[0],
        'liberty-1': effective.liberty[0],
      },
    })
    expect(options.pdkRequirement?.manualConfig).toEqual({
      techLef: effective.tech_lef[0],
      cellLefs: effective.cell_lef,
      liberty: effective.liberty,
    })
    expect(options.eccPdkConfig).toEqual({ externalPaths: ['/macros/sram'] })
  })

  it('rejects an incomplete effective resource set', () => {
    expect(() =>
      backendWorkspaceOptions(
        baseConfig({
          pdk_config_mode: 'default',
          pdk_effective_resources: {
            tech_lef: [],
            cell_lef: ['/one.lef'],
            liberty: ['/one.lib'],
          },
        }),
        '/projects/gcd/runs/baseline',
      ),
    ).toThrow('Effective PDK resources are incomplete')
  })
})
