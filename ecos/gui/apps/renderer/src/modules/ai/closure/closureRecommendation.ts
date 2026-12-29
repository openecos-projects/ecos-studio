import type { ClosureRecipeMetrics } from '@ecos/ai-core/closure'

export function shouldRecommendClosure(
  metrics?: ClosureRecipeMetrics,
  coreUtil?: number | null,
  overflow?: number | null,
) {
  return (
    (metrics?.setupWnsNs ?? 0) < 0 ||
    (metrics?.holdWnsNs ?? 0) < 0 ||
    (metrics?.drcCount ?? 0) > 0 ||
    (coreUtil ?? 0) >= 0.75 ||
    (overflow ?? 0) > 0
  )
}
