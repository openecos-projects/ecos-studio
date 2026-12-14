import { isAbsolute, resolve } from 'node:path'
import type {
  EngineeringAnalysisDomain,
  WorkspaceEngineeringAnalysisSnapshot,
  ReadSection,
  WorkspaceFlowSummary,
} from '@ecos-studio/shared'
import { sourceRoot } from '../studioSourcesJail'
import { stepDirectoryLookup } from './stepDirectoryLookup'
import { readTimingEnrichment, readSta } from './timingEnrichmentReader'
import { readPhysicalRouting } from './physicalRoutingReader'
import { readVerification } from './verificationReader'
import { readPowerIntegrity } from './powerIntegrityReader'
import { isRecord, fields, finite } from './values'

function validDomain(value: unknown): value is EngineeringAnalysisDomain {
  return (
    value === 'all' ||
    value === 'timing' ||
    value === 'physical' ||
    value === 'verification' ||
    value === 'power'
  )
}

export async function readEngineeringAnalysis(
  request: unknown,
  registeredRoot: string,
): Promise<WorkspaceEngineeringAnalysisSnapshot> {
  if (
    !isRecord(request) ||
    typeof request.workspacePath !== 'string' ||
    !isAbsolute(request.workspacePath) ||
    (request.domain !== undefined && !validDomain(request.domain))
  ) {
    throw new Error('Invalid engineering analysis request')
  }
  // Only probe the root already authorized by ProjectScopeService for this window.
  const workspacePath = resolve(registeredRoot)
  if (
    resolve(request.workspacePath) !== workspacePath ||
    (await sourceRoot(workspacePath)) !== workspacePath
  )
    throw new Error('Workspace is outside the active window scope')
  const lookup = await stepDirectoryLookup(workspacePath)
  const domain = request.domain ?? 'all'
  const wants = (key: EngineeringAnalysisDomain) => domain === 'all' || domain === key
  const sta = wants('timing') || wants('power') ? readSta(lookup.step('sta')) : null
  const [timing, physical, verification, power] = await Promise.all([
    sta && wants('timing') && sta.then((data) => readTimingEnrichment(lookup, data)),
    wants('physical') && readPhysicalRouting(lookup),
    wants('verification') && readVerification(lookup),
    sta && wants('power') && sta.then((data) => readPowerIntegrity(lookup, data)),
  ])
  return {
    workspacePath,
    ...(timing && { timing }),
    ...(physical && { physical }),
    ...(verification && { verification }),
    ...(power && { power }),
  }
}

/** Step Resources consumes the overview flow, even when no analysis tab is open. */
export async function enrichLecResources(
  root: string,
  flow: ReadSection<WorkspaceFlowSummary>,
) {
  if (flow.status !== 'ready' && flow.status !== 'partial') return
  const step = flow.data.steps.find(
    (s) => s.name === 'post_route_lec' || s.name === 'postRouteLec',
  )
  if (!step || !['succeeded', 'failed', 'warning'].includes(step.state)) return
  const lookup = await stepDirectoryLookup(root)
  const run = fields((await lookup.step('post_route_lec').feature()).run)
  const seconds = finite(run.runtime_seconds)
  const memory = finite(run.peak_memory_mb)
  if (seconds !== null && seconds >= 0) step.runtimeSeconds = seconds
  if (memory !== null && memory >= 0) step.peakMemoryMb = memory
}
