import {
  eccFlowStepKey,
  type ChipViewerEditDomain,
  type ChipViewerOpenRequest,
} from '@ecos-studio/shared'

export function resolveChipViewerEditDomain(
  step: string,
  mode?: ChipViewerOpenRequest['mode'],
): ChipViewerEditDomain {
  if (mode === 'replay') return 'none'
  switch (eccFlowStepKey(step)) {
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
