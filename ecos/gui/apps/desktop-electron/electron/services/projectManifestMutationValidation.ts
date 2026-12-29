import { isValidMpcSpecPath } from '@ecos-studio/shared'
import type { ProjectManifestMutation } from '@ecos-studio/shared'

export function validateProjectManifestMutation(
  mutation: unknown,
): asserts mutation is ProjectManifestMutation {
  if (!isRecord(mutation) || typeof mutation.type !== 'string') {
    throw new Error('Project manifest mutation is required')
  }

  switch (mutation.type) {
    case 'create':
      requireString(mutation.name, 'Project manifest create mutation name')
      requireString(mutation.designName, 'Project manifest create mutation designName')
      validateProjectManifestMpc(mutation.mpc)
      validateProjectManifestRtlImport(mutation.rtlImport)
      return
    case 'register-workspace': {
      const input = requireRecord(
        mutation.input,
        'Project manifest workspace registration input',
      )
      requireString(input.projectRoot, 'Project manifest workspace projectRoot')
      requireString(input.workspacePath, 'Project manifest workspace path')
      requireOptionalString(input.projectName, 'Project manifest workspace projectName')
      requireOptionalString(
        input.sourceWorkspaceId,
        'Project manifest source workspace id',
      )
      requireOptionalString(input.sourceStep, 'Project manifest source step')
      requireOptionalString(input.sourceOutputPath, 'Project manifest source output path')
      requireOptionalString(input.sourceOutputType, 'Project manifest source output type')
      requireOptionalString(input.startStep, 'Project manifest start step')
      requireOptionalString(input.endStep, 'Project manifest end step')
      if (input.config !== undefined) validateWorkspaceConfig(input.config)
      return
    }
    case 'import-workspace': {
      const input = requireRecord(
        mutation.input,
        'Project manifest workspace import input',
      )
      requireString(input.projectRoot, 'Project manifest workspace projectRoot')
      requireString(input.workspacePath, 'Project manifest workspace path')
      requireOptionalString(input.workspaceId, 'Project manifest workspace id')
      return
    }
    case 'archive-workspace':
    case 'delete-workspace':
      requireString(mutation.workspaceId, 'Project manifest workspace id')
      if (
        mutation.type === 'delete-workspace' &&
        mutation.deleteDirectory !== undefined &&
        typeof mutation.deleteDirectory !== 'boolean'
      ) {
        throw new Error(
          'Project manifest deleteDirectory must be a boolean when provided',
        )
      }
      return
    case 'select-qor-baseline':
      requireString(mutation.workspaceId, 'Project manifest QoR baseline workspace id')
      requireOptionalString(mutation.reason, 'Project manifest QoR baseline reason')
      return
    case 'record-replacement-backup': {
      const input = requireRecord(
        mutation.input,
        'Project manifest replacement backup input',
      )
      requireString(input.replacementId, 'Workspace replacement id')
      requireOptionalString(
        input.fallbackStartStep,
        'Project manifest fallback start step',
      )
      requireOptionalString(input.fallbackEndStep, 'Project manifest fallback end step')
      return
    }
    default:
      throw new Error('Unsupported project manifest mutation')
  }
}

function validateWorkspaceConfig(value: unknown): void {
  const config = requireRecord(value, 'Project manifest workspace config')
  for (const key of ['pdk', 'pdk_root', 'origin_verilog', 'origin_def']) {
    requireOptionalString(config[key], `Project manifest workspace config ${key}`)
  }
  if (
    config.rtl_list !== undefined &&
    (!Array.isArray(config.rtl_list) ||
      config.rtl_list.some((item) => typeof item !== 'string'))
  ) {
    throw new Error(
      'Project manifest workspace config rtl_list must be an array of strings',
    )
  }
  if (config.parameters !== undefined && !isRecord(config.parameters)) {
    throw new Error('Project manifest workspace config parameters must be an object')
  }
}

function validateProjectManifestRtlImport(value: unknown): void {
  if (value === undefined || value === null) return
  const rtlImport = requireRecord(value, 'Project manifest create rtlImport')
  requireOptionalString(rtlImport.filelist, 'Project manifest create rtlImport filelist')
  requireOptionalString(
    rtlImport.feHandoff,
    'Project manifest create rtlImport feHandoff',
  )
  if (
    rtlImport.verilog !== undefined &&
    rtlImport.verilog !== null &&
    (!Array.isArray(rtlImport.verilog) ||
      rtlImport.verilog.some((item) => typeof item !== 'string' || !item.trim()))
  ) {
    throw new Error(
      'Project manifest create rtlImport verilog must be an array of non-empty strings',
    )
  }
  const hasFilelist =
    typeof rtlImport.filelist === 'string' && rtlImport.filelist.trim() !== ''
  const hasFeHandoff =
    typeof rtlImport.feHandoff === 'string' && rtlImport.feHandoff.trim() !== ''
  const verilog = Array.isArray(rtlImport.verilog) ? rtlImport.verilog : []
  const sources = Number(hasFilelist) + Number(verilog.length > 0) + Number(hasFeHandoff)
  if (sources > 1) {
    throw new Error(
      'Project manifest create rtlImport must set only one of filelist, verilog or feHandoff',
    )
  }
  if (!sources) {
    throw new Error(
      'Project manifest create rtlImport must set filelist, verilog or feHandoff',
    )
  }
}

function validateProjectManifestMpc(value: unknown): void {
  if (value === undefined || value === null) return
  const mpc = requireRecord(value, 'Project manifest MPC')
  const resourceId = requireString(mpc.resource_id, 'Project manifest MPC resource_id')
  if (!resourceId.startsWith('mpc:') || resourceId.length === 4) {
    throw new Error('Project manifest MPC resource_id must be an MPC resource id')
  }
  requireString(mpc.display_name, 'Project manifest MPC display_name')
  requireString(mpc.installed_version, 'Project manifest MPC installed_version')
  const mpcPath = requireString(mpc.path, 'Project manifest MPC path')
  const specPath = requireString(mpc.spec_path, 'Project manifest MPC spec_path')
  if (!isValidMpcSpecPath(mpcPath, specPath, mpc.contract_version)) {
    throw new Error(
      'Project manifest MPC spec_path must reference the manifest for its contract_version below MPC path',
    )
  }
  for (const field of ['interface_name', 'uid', 'cell_name']) {
    requireOptionalString(mpc[field], `Project manifest MPC ${field}`)
  }
  const design = requireRecord(mpc.design, 'Project manifest MPC design')
  if (!Number.isInteger(design.index) || (design.index as number) < 0) {
    throw new Error('Project manifest MPC design index must be a non-negative integer')
  }
  requireString(design.design_name, 'Project manifest MPC design design_name')
  requireOptionalString(design.directory, 'Project manifest MPC design directory')
  requireRecord(mpc.core_template, 'Project manifest MPC core_template')
}

function requireRecord(value: unknown, name: string): Record<string, unknown> {
  if (!isRecord(value)) throw new Error(`${name} must be an object`)
  return value
}

function requireString(value: unknown, name: string): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error(`${name} must be a non-empty string`)
  }
  return value
}

function requireOptionalString(value: unknown, name: string): void {
  if (value !== undefined && typeof value !== 'string') {
    throw new Error(`${name} must be a string when provided`)
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
