import { basename } from 'node:path'
import {
  eccCliFlowStepId,
  eccFlowStepKey,
  eccStepDirectoryKey,
  type ChipViewerEditDomain,
  type ChipViewerOpenRequest,
} from '@ecos-studio/shared'

/**
 * Normalize both ledger step names and known ECC step directories
 * (`07_routing_placeopt`, `03_macro_placement_ecc`) for Chip Viewer sessions.
 */
export function chipViewerStepKey(step: string): string {
  return eccStepDirectoryKey(step) ?? eccFlowStepKey(step)
}

/**
 * Distinct key for concurrent launch / open-count tracking. Preserves exact
 * directory identity and distinct bare aliases (for example `route` vs
 * `routing`, or `07_route_ecc` vs `07_routing_placeopt`) when one workspace
 * contains multiple snapshots sharing a normalized step key.
 */
export function chipViewerSessionStepKey(step: string): string {
  const trimmed = step.trim().toLowerCase()
  if (eccStepDirectoryKey(step) !== null) {
    return `dir:${trimmed}`
  }
  return trimmed
}

/**
 * Compare an open viewer session's step against a requested step while keeping
 * distinct ECC step directories (`07_route_ecc` vs `07_routing_placeopt`)
 * separate instead of collapsing them onto the same session.
 */
export function chipViewerStepsMatch(
  sessionStep: string,
  requestedStep: string,
  sessionStepDirectory?: string,
): boolean {
  const sessionDirKey = eccStepDirectoryKey(sessionStep)
  const requestedDirKey = eccStepDirectoryKey(requestedStep)
  if (sessionDirKey !== null && requestedDirKey !== null) {
    return sessionStep.trim().toLowerCase() === requestedStep.trim().toLowerCase()
  }
  if (requestedDirKey !== null && sessionStepDirectory) {
    return (
      basename(sessionStepDirectory).trim().toLowerCase() ===
      requestedStep.trim().toLowerCase()
    )
  }
  return chipViewerStepKey(sessionStep) === chipViewerStepKey(requestedStep)
}

/**
 * Canonicalize a Chip Viewer step selector to the ECC CLI flow step ID
 * (`07_routing_placeopt` → `routing`, `04_post_floorplan_ecc` → `post_floorplan`)
 * while preserving unknown runtime selectors verbatim.
 */
export function chipViewerEccStepId(step: string): string {
  const directoryKey = eccStepDirectoryKey(step)
  return eccCliFlowStepId(directoryKey ?? step)
}

export function resolveChipViewerEditDomain(
  step: string,
  mode?: ChipViewerOpenRequest['mode'],
): ChipViewerEditDomain {
  if (mode === 'replay') return 'none'
  switch (chipViewerStepKey(step)) {
    case 'prefloorplan':
    case 'macroplacement':
      return 'macro'
    case 'postfloorplan':
      return 'pdn'
    case 'routing':
    case 'filler':
      return 'routing'
    default:
      return 'none'
  }
}
