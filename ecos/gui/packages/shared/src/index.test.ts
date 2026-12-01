import { describe, expect, it } from 'vitest'

import type {
  DesktopAgentInteractionRequest,
  DesktopAgentEvent,
  DesktopAgentInterruptRequest,
  DesktopAgentInteractionAnswerRequest,
  DesktopAgentKnownProject,
  DesktopAgentPdkInstallation,
  DesktopAgentStartSessionRequest,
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

  it('exports structured Agent interactions, streaming, status, and interrupt contracts', () => {
    const event = {
      interaction: {
        interaction: {
          kind: 'choice',
          options: [{ id: 'run', label: 'Run flow' }],
          variant: 'buttons',
        },
        kind: 'choice',
        purpose: 'execution',
        requestId: 'request-1',
        schema_version: 'flow-agent.interaction_request.v1',
        status: 'pending',
        title: 'Choose an operation',
      },
      delta: 'working',
      messageId: 'message-1',
      status: 'awaiting_interaction',
      type: 'interaction',
    } satisfies DesktopAgentEvent
    const interrupt = {
      providerId: 'ecos_agent',
      sessionId: 'session-1',
    } satisfies DesktopAgentInterruptRequest

    expect('value' in event.interaction.interaction.options[0]!).toBe(false)
    expect(interrupt.sessionId).toBe('session-1')

    const knownProject = {
      name: 'gcd',
      path: '/projects/gcd',
    } satisfies DesktopAgentKnownProject
    const pdkInstallation = {
      name: 'ICS55',
      path: '/pdks/ics55',
      source: 'managed',
      version: '1.0',
    } satisfies DesktopAgentPdkInstallation
    const startSession = {
      knownProjects: [knownProject],
      mode: 'workspace',
      pdkInstallations: [pdkInstallation],
      projectRoot: '/projects/gcd',
      providerId: 'ecos_agent',
      sessionId: 'session-1',
    } satisfies DesktopAgentStartSessionRequest
    expect(startSession.projectRoot).toBe('/projects/gcd')
    expect(startSession.knownProjects?.[0]?.path).toBe('/projects/gcd')
    expect(startSession.pdkInstallations?.[0]?.source).toBe('managed')
  })

  it('exports versioned interaction requests without client execution values', () => {
    const request = {
      schema_version: 'flow-agent.interaction_request.v1',
      requestId: 'request-1',
      purpose: 'execution',
      kind: 'choice',
      title: 'Choose an operation',
      status: 'pending',
      interaction: {
        kind: 'choice',
        options: [{ id: 'option-1', label: 'Run flow' }],
        variant: 'buttons',
      },
    } satisfies DesktopAgentInteractionRequest

    expect(request.interaction.options[0]?.id).toBe('option-1')
    expect('value' in request.interaction.options[0]!).toBe(false)

    const typedAnswer = {
      kind: 'choice',
      providerId: 'ecos_agent',
      requestId: 'request-1',
      sessionId: 'session-1',
      text: 'Start creating a workspace',
    } satisfies DesktopAgentInteractionAnswerRequest
    expect(typedAnswer.text).toBe('Start creating a workspace')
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
