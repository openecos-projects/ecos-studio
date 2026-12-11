// @vitest-environment happy-dom
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import { buildProjectManagementProject } from '@/utils/projectManagement'
import type { ProjectManifest } from '@ecos-studio/shared'
import ProjectWorkspacesTable from './ProjectWorkspacesTable.vue'
import { buildWorkspaceLineage } from './workspaceLineage'

function makeManifest(): ProjectManifest {
  const baseWs = {
    source_workspace_id: null,
    branch_from: null,
    start_step: 'Synth',
    end_step: 'DRC',
    status: 'success' as const,
    created_at: '2026-12-01T00:00:00.000Z',
    updated_at: '2026-12-01T00:00:00.000Z',
    parameter_patch: {},
    metrics_summary: {},
    step_metrics: {},
  }
  return {
    schema_version: 1,
    project_type: 'backend',
    project_id: 'project-gcd',
    name: 'gcd',
    design_name: 'gcd',
    description: '',
    root_path: '/projects/gcd',
    created_at: '2026-12-01T00:00:00.000Z',
    updated_at: '2026-12-01T00:00:00.000Z',
    base_design: { parameters: {}, rtl_list: [] },
    objectives: { primary: 'timing', directions: {} },
    workspaces: [
      {
        ...baseWs,
        workspace_id: 'ws_base',
        name: 'ws_base',
        workspace_path: '/projects/gcd/ws_base',
      },
      {
        ...baseWs,
        workspace_id: 'ws_opt1',
        name: 'ws_opt1',
        workspace_path: '/projects/gcd/ws_opt1',
        source_workspace_id: 'ws_base',
        branch_from: { source_workspace_id: 'ws_base', source_step: 'Synth' },
      },
      {
        ...baseWs,
        workspace_id: 'ws_opt2',
        name: 'ws_opt2',
        workspace_path: '/projects/gcd/ws_opt2',
        source_workspace_id: 'ws_base',
        branch_from: { source_workspace_id: 'ws_base', source_step: 'Floor' },
      },
    ],
    best_workspace: null,
    mpc: null,
    qor_baseline: { workspace_id: 'ws_base', reason: 'initial' },
  }
}

function mountTable(openMenuWorkspaceId: string | null = null) {
  const manifest = makeManifest()
  const project = buildProjectManagementProject(
    {
      id: '/projects/gcd',
      name: 'gcd',
      path: '/projects/gcd',
      lastOpened: new Date('2026-12-01T00:00:00.000Z'),
    },
    manifest,
  )
  const lineageRoots = buildWorkspaceLineage(
    manifest.workspaces.map((w) => ({
      id: w.workspace_id,
      name: w.name,
      branchFrom: w.branch_from,
      status: 'succeeded',
    })),
    'ws_base',
    {},
  )

  return mount(ProjectWorkspacesTable, {
    props: {
      project,
      selectedWorkspaceId: 'ws_base',
      lineageRoots,
      hasBranchingLineage: true,
      baselineWorkspaceId: 'ws_base',
      mutationsDisabled: false,
      isPinned: () => false,
      workspaceTags: () => [],
      executionOperations: () => [],
      flowHint: (w) => w.flowStatusHint,
      executionActions: () => ['runFlow'],
      isActionDisabled: () => false,
      isActionLocked: () => false,
      openMenuWorkspaceId,
      popoverWorkspaceId: '',
      popoverBranchRows: { status: 'ready', rows: [] },
      popoverStyle: {},
      popoverAbove: false,
    },
  })
}

describe('ProjectWorkspacesTable', () => {
  it('caps parameter diff selection at 2 workspaces and emits compare-params', async () => {
    const wrapper = mountTable()
    const checkboxes = wrapper.findAll<HTMLInputElement>('input.ws-compare-checkbox')
    expect(checkboxes).toHaveLength(3)

    const compareBtn = wrapper.get<HTMLButtonElement>('.workspaces-compare-btn')
    expect(compareBtn.element.disabled).toBe(true)

    await checkboxes[0]!.setValue(true)
    await checkboxes[1]!.setValue(true)
    expect(compareBtn.element.disabled).toBe(false)
    expect(checkboxes[2]!.element.disabled).toBe(true)

    await compareBtn.trigger('click')
    expect(wrapper.emitted('compare-params')).toEqual([['ws_base', 'ws_opt1']])

    await checkboxes[1]!.setValue(false)
    expect(checkboxes[2]!.element.disabled).toBe(false)
    expect(compareBtn.element.disabled).toBe(true)
    wrapper.unmount()
  })

  it('switches between flat list and lineage tree views and filters by search query', async () => {
    const wrapper = mountTable()
    expect(wrapper.findAll('.ws-identity-cell.is-lineage-child')).toHaveLength(0)

    const treeBtn = wrapper
      .findAll('.workspaces-view-toggle button')
      .find((b) => b.text().includes('Lineage'))!
    await treeBtn.trigger('click')
    expect(wrapper.findAll('.ws-identity-cell.is-lineage-child')).toHaveLength(2)

    await wrapper.get('.workspaces-search input').setValue('ws_opt2')
    expect(wrapper.findAll('tbody tr')).toHaveLength(1)
    expect(wrapper.get('tbody tr').attributes('data-workspace-id')).toBe('ws_opt2')
    wrapper.unmount()
  })

  it('disables Set as Baseline for the current baseline and enables it for others', async () => {
    const baselineWrapper = mountTable('ws_base')
    const baseBtn = baselineWrapper
      .findAll('.row-action-menu-item')
      .find((b) => b.text().includes('Current Baseline'))!
    expect((baseBtn.element as HTMLButtonElement).disabled).toBe(true)
    baselineWrapper.unmount()

    const optWrapper = mountTable('ws_opt1')
    const optBtn = optWrapper
      .findAll('.row-action-menu-item')
      .find((b) => b.text().includes('Set as Baseline'))!
    expect((optBtn.element as HTMLButtonElement).disabled).toBe(false)
    await optBtn.trigger('click')
    expect(optWrapper.emitted('set-baseline')).toEqual([['ws_opt1']])
    optWrapper.unmount()
  })
})
