import type { AiToolPolicy } from './contracts.js'

export type ToolProposalPolicy =
  | { requiresProposal: false; minPolicy: AiToolPolicy; budgetControlled?: boolean }
  | {
      requiresProposal: true
      minPolicy: AiToolPolicy
      proposalKind:
        | 'rtl_diff'
        | 'macro_placement'
        | 'candidate_adopt'
        | 'project_config'
        | 'tuning_launch'
        | 'param_apply'
      guard: 'sha256' | 'revision' | 'dry_run_and_revision' | 'confirm' | 'budget_confirm'
    }

const read = { requiresProposal: false, minPolicy: 'read-only' } as const
const candidate = { requiresProposal: false, minPolicy: 'candidate' } as const
const budget = { ...candidate, budgetControlled: true } as const
const write = { requiresProposal: true, minPolicy: 'workspace-write' } as const

// Values describe the default operation. Read-only subcommands are resolved below.
export const TOOL_PROPOSAL_POLICIES = {
  ecc_capabilities: read,
  ecc_list_projects: read,
  ecc_project_info: read,
  ecc_workspace_status: read,
  ecc_diagnose: read,
  ecc_read_report: read,
  ecc_read_log: read,
  ecc_param_list: read,
  ecc_param_diff: read,
  ecc_mpc_validate: read,
  ecc_compare_workspaces: read,
  ecc_sweep_compare: read,
  ecc_job_status: read,
  ecc_file_list: read,
  ecc_file_read: read,
  ecc_waveform_inspect: read,
  ecc_geometry_probe: read,
  ecc_pdk_inspect: read,
  ecc_geom_probe: read,
  ecc_fe_check: read,
  ecc_fastcheck: read,
  ecc_area_estimate_status: read,
  ecc_area_estimate_get: read,
  ecc_area_what_if: read,
  ecc_timing_estimate_get: read,
  ecc_timing_what_if: read,
  ecc_candidate_create: budget,
  ecc_candidate_run: budget,
  ecc_area_estimate: budget,
  ecc_timing_estimate: budget,
  ecc_sweep_create: budget,
  ecc_sim_run: budget,
  ecc_file_patch: { ...write, proposalKind: 'rtl_diff', guard: 'sha256' },
  ecc_macro_manage: { ...write, proposalKind: 'macro_placement', guard: 'revision' },
  ecc_candidate_adopt: {
    ...write,
    proposalKind: 'candidate_adopt',
    guard: 'dry_run_and_revision',
  },
  ecc_param_apply: { ...write, proposalKind: 'param_apply', guard: 'revision' },
  ecc_project_configure: { ...write, proposalKind: 'project_config', guard: 'confirm' },
  ecc_tune_session: {
    requiresProposal: true,
    minPolicy: 'candidate',
    proposalKind: 'tuning_launch',
    guard: 'budget_confirm',
  },
} as const satisfies Record<string, ToolProposalPolicy>

export function classifyToolProposalPolicy(
  toolName: string,
  args: Record<string, unknown> = {},
): ToolProposalPolicy {
  const { action } = args
  switch (toolName) {
    case 'ecc_macro_manage':
      if (action === 'show' || action === 'read' || action === 'list') return read
      break
    case 'ecc_project_configure':
      if (action === 'discover') return read
      break
    case 'ecc_candidate_adopt':
      // The MCP contract still requires write-tier access to preview adoption.
      if (args.dryRun === true)
        return { requiresProposal: false, minPolicy: 'workspace-write' }
      break
    case 'ecc_sim_run':
      if (action === 'list' || action === 'detail') return read
      break
    case 'ecc_fe_check':
      if (action === 'run') return budget
      break
    case 'ecc_tune_session':
      if (action === 'status' || action === 'list') return read
      if (action === 'cancel') return candidate
      break
  }
  if (!Object.hasOwn(TOOL_PROPOSAL_POLICIES, toolName))
    throw new Error('Unknown MCP tool: ' + toolName)
  return TOOL_PROPOSAL_POLICIES[toolName as keyof typeof TOOL_PROPOSAL_POLICIES]
}

export function mapAutoClosureWorkspacePrefix(
  prefix: string,
  policy: AiToolPolicy,
): string {
  return policy === 'candidate' && !/^(?:ecc_)?cand_/.test(prefix)
    ? 'cand_' + prefix
    : prefix
}
