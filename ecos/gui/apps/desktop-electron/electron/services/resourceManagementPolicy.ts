import type { EcosupBoundTool } from './ecosup/ecosupDiscovery'
import type {
  EcosupSuite,
  ResourceInfo,
  PdkInstallationSnapshot,
} from '@ecos-studio/shared'

export const ECOSUP_MANAGED_TOOL_SUITES = {
  ecc: 'backend',
  yosys: 'backend',
  'ecc-placeopt': 'backend',
  'kepler-formal': 'backend',
  'ecos-agent': 'agent',
  'ecc-fe': 'agent',
  slang: 'agent',
  verilator: 'agent',
  'riscv-toolchain': 'cpu-sim',
  'ecc-fe-cpu-rtl': 'cpu-sim',
  'ecc-fe-soc-ysyx-am': 'cpu-sim',
  'ecc-fe-difftest-ref': 'cpu-sim',
  'ecc-fe-examples': 'cpu-sim',
} as const satisfies Record<string, EcosupSuite>

export function ecosupSuiteForResourceId(resourceId: string): EcosupSuite | undefined {
  if (resourceId === 'pdk:ics55' || resourceId.startsWith('pdk:ics55:managed:'))
    return 'pdk'
  if (!resourceId.startsWith('tool:')) return
  const name = resourceId.slice(5)
  if (Object.hasOwn(ECOSUP_MANAGED_TOOL_SUITES, name))
    return ECOSUP_MANAGED_TOOL_SUITES[name as keyof typeof ECOSUP_MANAGED_TOOL_SUITES]
}

export function isEcosupManagedResourceId(resourceId: string): boolean {
  return ecosupSuiteForResourceId(resourceId) !== undefined
}

export function assertRegistryInstallAllowed(id: string, enabled: boolean) {
  if (enabled && isEcosupManagedResourceId(id))
    throw new Error(
      id + ' is managed by ecosup. Use ecosup setup to install or update it.',
    )
}

export function applyResourcePolicy(
  resource: ResourceInfo,
  enabled: boolean,
  activeRoot?: string,
  installation?: PdkInstallationSnapshot,
): ResourceInfo {
  const active = installation && installation.root === activeRoot
  const view = active || installation?.origin?.provider === 'ecosup'
  if (installation) {
    resource.pdk_origin = active
      ? 'ecosup-active'
      : view
        ? 'ecosup-archived'
        : installation.ownership === 'managed'
          ? 'managed'
          : 'local'
  }
  const suite = view
    ? 'pdk'
    : enabled || resource.source === 'ecosup'
      ? ecosupSuiteForResourceId(resource.id)
      : undefined
  if (!suite) return resource
  resource.provider = 'ecosup'
  resource.ecosup_suite = suite
  resource.actions = resource.actions.filter(
    (action) =>
      action === 'validate' ||
      (!view &&
        resource.active &&
        (action === 'remove_reference' || action === 'uninstall')),
  )
  if (resource.status === 'update_available') resource.status = 'installed'
  delete resource.update_kind
  delete resource.health.update_check
  return resource
}

export interface ToolInventoryEntry {
  type: 'tool'
  name: string
  version: string
  path: string
  installed_at: string
  sha256: string
  /** Hash of the ECC executable that passed the ICS55 9T capability probe. */
  ecc9tSha256?: string
  size?: number
  detected_executables: string[]
  executable: string
  active: boolean
  managed: boolean
  ecosupManaged?: boolean
}

export type EcosupBoundToolInfo = EcosupBoundTool

export interface EcosupRuntimeInfo {
  tools: Record<string, EcosupBoundToolInfo>
  pdkRoot?: string
}

export function mergeEcosupTools(
  runtime: EcosupRuntimeInfo,
  manifestTools: Record<string, ToolInventoryEntry>,
): Record<string, ToolInventoryEntry> {
  const merged: Record<string, ToolInventoryEntry> = { ...manifestTools }
  for (const [name, tool] of Object.entries(runtime.tools)) {
    merged[name] = {
      type: 'tool',
      name,
      version: tool.version,
      path: tool.path,
      installed_at: '',
      sha256: tool.sha256,
      ...(tool.size && tool.size > 0 ? { size: tool.size } : {}),
      detected_executables: tool.executable ? [tool.executable] : [],
      executable: tool.executable ?? '',
      active: true,
      managed: true,
      ecosupManaged: true,
    }
  }
  return merged
}
