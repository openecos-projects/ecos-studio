import {
  EXPECTED_ECC_BUNDLE_VERSION,
  type EcosupRequest,
  type EcosupSelection,
  type EcosupMigrationHint,
  type EcosupTaskOrigin,
  type PdkTier,
  type PdkAddition,
} from '@ecos-studio/shared'
import { installFlags } from './ecosupClient'
import type { Binding } from './ecosupDiscovery'

const tiers = ['standard', 'lite', 'full']
const additions = [...tiers, 'extra', 'ccs']
const origins: EcosupTaskOrigin[] = [
  'pdk',
  'agent',
  'copilot',
  'missing-corner',
  'suite',
  'migration',
]

function optionalId(id: unknown) {
  if (id === undefined || (typeof id === 'string' && id.length > 0 && id.length <= 256))
    return id
  throw new Error('Invalid ecosup request')
}
export function validateRequest(value: unknown): EcosupRequest {
  if (!value || typeof value !== 'object') throw new Error('Invalid ecosup request')
  const { action, tier, withAgent, withCpuSim, origin, preservePdk, taskId, planId } =
    value as Record<string, unknown>
  if (
    action === 'status' ||
    action === 'list' ||
    action === 'doctor' ||
    action === 'checkUpdates'
  )
    return { action }
  if (action === 'cancel') return { action, taskId: optionalId(taskId) }
  if (origin !== undefined && !origins.includes(origin as EcosupTaskOrigin))
    throw new Error('Invalid ecosup request')
  const source = origin as EcosupTaskOrigin | undefined
  if (action === 'add' && typeof tier === 'string' && additions.includes(tier))
    return { action, tier: tier as PdkAddition, origin: source }
  if (
    (action === 'resolve' || action === 'install') &&
    (tier === undefined || (typeof tier === 'string' && tiers.includes(tier))) &&
    (withAgent === undefined || typeof withAgent === 'boolean') &&
    (withCpuSim === undefined || typeof withCpuSim === 'boolean') &&
    (preservePdk === undefined || typeof preservePdk === 'boolean')
  )
    return {
      action,
      tier: tier as PdkTier | undefined,
      withAgent,
      withCpuSim,
      origin: source,
      preservePdk,
      planId: optionalId(planId),
    }
  throw new Error('Invalid ecosup request')
}

export function selectionOf(source?: Binding | EcosupMigrationHint): EcosupSelection {
  return {
    tier: source?.tier,
    withAgent: source?.withAgent ?? false,
    withCpuSim: source?.withCpuSim ?? false,
    eccOnly: source?.eccOnly ?? false,
    ccs: source && 'previousProfile' in source ? source.ccs : (source?.ccsList ?? []),
  }
}

export const studioFlags = [
  '--profile',
  'studio',
  '--channel',
  'alpha',
  '--version',
  'v' + EXPECTED_ECC_BUNDLE_VERSION,
]

export function installSelection(
  request: Extract<EcosupRequest, { action: 'resolve' | 'install' }>,
  source?: Binding | EcosupMigrationHint,
) {
  const previous = selectionOf(source)
  // Adding either suite to an ECC-only profile installs the backend and a PDK.
  const upgrade = previous.eccOnly && (request.withAgent || request.withCpuSim)
  const inherit =
    !upgrade &&
    !request.tier &&
    (request.preservePdk ||
      (source?.ownership && source.ownership !== 'managed') ||
      previous.eccOnly)
  const selection: EcosupSelection = {
    ...previous,
    tier: request.tier ?? previous.tier ?? (inherit ? undefined : 'standard'),
    eccOnly: !request.tier && previous.eccOnly && !upgrade,
    withAgent: request.withAgent ?? previous.withAgent,
    withCpuSim: request.withCpuSim ?? previous.withCpuSim,
  }
  const args = [
    ...studioFlags,
    ...(!inherit && selection.tier ? ['--pdk-profile', selection.tier] : []),
    ...installFlags({ ...request, ...selection }),
  ]
  return { selection, args }
}
