import { describe, expect, it } from 'vitest'

import type {
  DesktopSaveFileDialogOptions,
  EccWorkspaceCreateValidationRequest,
  EccWorkspaceCreateValidationResult,
  EccWorkspacePdkConfigPersist,
  ProjectDoctorCheckResult,
  ProjectDoctorRepairResult,
  ProjectEccPdkConfigWriteRequest,
} from './index.ts'
import { desktopApiIpcChannels } from './index.ts'

describe('shared public contracts', () => {
  it('exports Save As dialog options from the package entry point', () => {
    const options = {
      defaultPath: '/exports/design_signoff_package.tar.gz',
      filters: [{ name: 'Tarball', extensions: ['tar.gz'] }],
      title: 'Export Signoff Package',
    } satisfies DesktopSaveFileDialogOptions

    expect(options.title).toBe('Export Signoff Package')
  })

  it('exports project ecc.toml PDK config contracts', () => {
    const writeRequest = {
      externalPaths: ['/pdk/macros/sram'],
      overrides: {
        lefs: ['/pdk/IP/STD_cell/lef/std.lef', '/pdk/macros/sram/sram.lef'],
        tech: '/pdk/prtech/tech.lef',
      },
      pdkName: 'ics55',
      pdkRoot: '/pdk',
      projectRoot: '/projects/gcd',
    } satisfies ProjectEccPdkConfigWriteRequest
    expect(writeRequest.projectRoot).toBe('/projects/gcd')
    expect(writeRequest.overrides.lefs).toHaveLength(2)

    const persist = {
      externalPaths: ['/pdk/macros/sram'],
    } satisfies EccWorkspacePdkConfigPersist
    expect(persist.externalPaths?.[0]).toBe('/pdk/macros/sram')
  })

  it('exports project doctor consistency contracts and IPC channels', () => {
    const check = {
      doctor: 'project',
      status: 'failed',
      projectRoot: '/projects/gcd',
      checked: 2,
      inconsistent: 1,
      findings: [
        {
          check: 'missing-directory',
          status: 'fail',
          workspace_id: 'ws_0002',
          workspace: '/projects/gcd/ws_0002',
          detail: 'workspace directory does not exist',
        },
      ],
    } satisfies ProjectDoctorCheckResult
    expect(check.findings[0]?.check).toBe('missing-directory')

    const repair = {
      doctor: 'project',
      status: 'fixed',
      projectRoot: '/projects/gcd',
      checked: 2,
      inconsistent: 1,
      fixed: 1,
      findings: [{ ...check.findings[0]!, fix: 'removed' }],
    } satisfies ProjectDoctorRepairResult
    expect(repair.findings[0]?.fix).toBe('removed')

    expect(desktopApiIpcChannels.projectManagementCheckConsistency).toBe(
      'project-management:check-consistency',
    )
    expect(desktopApiIpcChannels.projectManagementRepairConsistency).toBe(
      'project-management:repair-consistency',
    )
  })

  it('exports Workspace creation check contracts and IPC channel', () => {
    const request = {
      projectRoot: '/projects/gcd',
      targetDirectory: '/projects/gcd/ws_0002',
      workspaceBindings: { inputs: {} },
      workspaceSpec: { flow: { flowId: 'rtl2gds' } },
    } satisfies EccWorkspaceCreateValidationRequest
    const result = {
      availability: 'checked',
      issues: [
        {
          code: 'config_error',
          details: { reason: 'pdk.root is required' },
          path: 'workspace create',
          severity: 'warning',
        },
      ],
      plan: { steps: ['synthesis'] },
    } satisfies EccWorkspaceCreateValidationResult
    expect({ request, result }).toEqual({
      request: {
        projectRoot: '/projects/gcd',
        targetDirectory: '/projects/gcd/ws_0002',
        workspaceBindings: { inputs: {} },
        workspaceSpec: { flow: { flowId: 'rtl2gds' } },
      },
      result: {
        availability: 'checked',
        issues: [
          {
            code: 'config_error',
            details: { reason: 'pdk.root is required' },
            path: 'workspace create',
            severity: 'warning',
          },
        ],
        plan: { steps: ['synthesis'] },
      },
    })
    expect(desktopApiIpcChannels.workspaceCreationValidate).toBe(
      'workspace-creation-model:validate',
    )
  })
})
