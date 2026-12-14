import { computed, ref, type Ref } from 'vue'
import { getWorkspaceResourceIndexApi } from '@/api/workspaceResources'
import {
  useHomeSnapshots,
  type HomeLayoutThumbnail,
} from '@/composables/useHomeSnapshots'
import { chipViewerActions } from '@/composables/useChipViewerBridge'
import { beginChipViewerOpening } from '@/composables/chipViewerOpeningStatus'
import { readProjectTextFile } from '@/utils/projectFiles'
import { isUsableLayoutThumbnail } from '@/components/workspace-dashboard/layoutThumbnail'
import {
  buildChipViewerOpenRequest,
  CHIP_VIEWER_LOADING_MESSAGE,
} from '@/components/drawingAreaChipViewer'
import { getDesktopApi } from '@/platform/desktop'
import { stepToken } from './workspaceJourney'

export function useWorkbenchLayout(
  path: Readonly<Ref<string | undefined>>,
  report: (error: unknown) => void,
) {
  const { layoutThumbnails } = useHomeSnapshots()
  const layouts = computed(() =>
    (layoutThumbnails?.value ?? []).filter(isUsableLayoutThumbnail),
  )
  const latestLayout = computed(() => layouts.value[layouts.value.length - 1])
  const macroLayout = computed(
    () =>
      layouts.value.find((entry) => stepToken(entry.step) === 'macroplacement') ??
      layouts.value.find((entry) => stepToken(entry.step) === 'prefloorplan'),
  )
  const opening = ref(false)
  async function openLayoutStep(
    step: string,
    options?: { silent?: boolean; macroEdit?: boolean },
  ): Promise<boolean> {
    if (!path.value || !step || opening.value) return false
    opening.value = true
    const status = beginChipViewerOpening(CHIP_VIEWER_LOADING_MESSAGE, step)
    try {
      await getDesktopApi().chipViewer.open({
        ...buildChipViewerOpenRequest(path.value, step),
        ...(options?.macroEdit ? ({ mode: 'edit', editDomain: 'macro' } as const) : {}),
      })
      status.complete()
      return true
    } catch (error) {
      status.finish()
      if (!options?.silent) report(error)
      return false
    } finally {
      opening.value = false
    }
  }
  async function openLayout(thumbnail = latestLayout.value) {
    if (!thumbnail) return
    await openLayoutStep(thumbnail.step)
  }
  async function compare(thumbnail: HomeLayoutThumbnail, baselineStep: string) {
    if (!path.value || !baselineStep || baselineStep === thumbnail.step) return
    try {
      await chipViewerActions.compareLayout({
        workspacePath: path.value,
        step: thumbnail.step,
        baselineStep,
      })
    } catch (error) {
      report(error)
    }
  }
  async function detectPreFloorplanMacroCount(): Promise<number | null> {
    const workspacePath = path.value
    if (!workspacePath) return null
    try {
      const index = await getWorkspaceResourceIndexApi()
      const pre = index.flow.steps.find(
        (entry) => stepToken(entry.name) === 'prefloorplan',
      )
      const dbPath = pre?.resources.feature.db?.exists
        ? pre.resources.feature.db.path
        : undefined
      if (!dbPath) return null
      const raw = await readProjectTextFile(dbPath, { projectPath: workspacePath })
      const parsed = JSON.parse(raw) as { Instances?: { macros?: { num?: unknown } } }
      const count = Number(parsed?.Instances?.macros?.num)
      return Number.isFinite(count) && count >= 0 ? count : null
    } catch {
      return null
    }
  }
  return {
    layouts,
    latestLayout,
    macroLayout,
    opening,
    openLayout,
    openLayoutStep,
    compare,
    detectPreFloorplanMacroCount,
  }
}
