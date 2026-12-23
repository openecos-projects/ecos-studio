import { parseQualityAnalysisResult } from '@ecos-studio/shared'
import { getOptionalDesktopApi } from '@/platform/desktop'
import { StepEnum } from '@/api/type'
import { checklistProbe } from '@/components/layoutProbe'
import type { QualitySource } from './useQualityReport'

export function desktopQualitySource(workspacePath?: string): QualitySource {
  return {
    async read(query) {
      const api = getOptionalDesktopApi()?.backendWorkspace
      if (!api?.readQualityAnalysis) return { ok: false, error: 'unsupported' }
      if (!workspacePath) return { ok: false, error: 'unavailable' }
      const result = await api.readQualityAnalysis({ workspacePath, query })
      return parseQualityAnalysisResult(result)
    },
    async locate(target) {
      const viewer = getOptionalDesktopApi()?.chipViewer
      if (!workspacePath || !viewer?.focusTarget) throw new Error('unavailable')
      if (target.kind === 'timing') {
        const { path } = target
        // Native timing paths are scoped to a corner, even when IDs repeat.
        const id = path.corner + ':' + path.id
        await viewer.focusTarget({
          workspacePath,
          step: StepEnum.STA,
          kind: 'timing_path',
          id,
          name: id,
          highlightNet: [path.startPoint, path.endPoint].find(
            (pin) => pin && !pin.includes(':') && !pin.includes('/'),
          ),
        })
      } else if (target.kind === 'drc') {
        await viewer.focusTarget({
          workspacePath,
          step: StepEnum.DRC,
          kind: 'drc',
          id: target.rule,
          name: target.rule,
          layer: target.layer,
          bbox: null,
        })
      } else {
        const probe = checklistProbe(StepEnum.LVS)
        if (probe?.kind !== 'lvs') throw new Error('unavailable')
        await viewer.focusTarget({
          workspacePath,
          step: StepEnum.LVS,
          ...probe,
        })
      }
    },
  }
}
