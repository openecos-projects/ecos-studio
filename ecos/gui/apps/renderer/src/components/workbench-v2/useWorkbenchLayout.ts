import { computed, ref, type Ref } from 'vue'
import { getStepMetadata, StepEnum } from '@/api/type'
import { joinLocalPath } from '@ecos-studio/shared'
import {
  getWorkspaceResourceIndexApi,
  resolveWorkspaceStepInfoApi,
} from '@/api/workspaceResources'
import {
  useHomeSnapshots,
  type HomeLayoutThumbnail,
} from '@/composables/useHomeSnapshots'
import { chipViewerActions } from '@/composables/useChipViewerBridge'
import { beginChipViewerOpening } from '@/composables/chipViewerOpeningStatus'
import { readProjectTextFile, resolveProjectFilePath } from '@/utils/projectFiles'
import { isUsableLayoutThumbnail } from '@/components/workspace-dashboard/layoutThumbnail'
import {
  buildChipViewerOpenRequest,
  chipViewerLoadingMessage,
} from '@/components/drawingAreaChipViewer'
import { getDesktopApi } from '@/platform/desktop'
import { findCongestionBox, findDrcBox, findDrcDisplayRecord } from './layoutCrossProbe'
import type { MacroFocusTarget } from './floorplanGeometry'
import { stepToken } from './workspaceJourney'
import { useWorkbenchI18n } from './workbenchV2I18n'

export function useWorkbenchLayout(
  path: Readonly<Ref<string | undefined>>,
  report: (error: unknown) => void,
) {
  const { layoutThumbnails } = useHomeSnapshots()
  const { label } = useWorkbenchI18n()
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
  async function openLayout(
    thumbnail = latestLayout.value,
    mode: 'view' | 'edit' = 'view',
  ) {
    if (!path.value || !thumbnail || opening.value) return
    opening.value = true
    const status = beginChipViewerOpening(chipViewerLoadingMessage(mode), thumbnail.step)
    try {
      await getDesktopApi().chipViewer.open(
        buildChipViewerOpenRequest(path.value, thumbnail.step, mode),
      )
      status.complete()
    } catch (error) {
      status.finish()
      report(error)
    } finally {
      opening.value = false
    }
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
  async function focusDrc(rule: string, layer: string) {
    if (!path.value) return
    const workspacePath = path.value
    const step = getStepMetadata(StepEnum.DRC)?.path ?? StepEnum.DRC
    try {
      const target = await findDrcViolation(step, workspacePath, rule, layer).catch(
        () => undefined,
      )
      if (path.value !== workspacePath) return
      if (!target)
        throw new Error(
          label(
            `No saved violation was found for ${rule} on ${layer}.`,
            `未找到规则 ${rule} 在 ${layer} 层的已保存违例。`,
          ),
        )
      await chipViewerActions.focusTarget({
        workspacePath,
        step,
        kind: 'drc',
        ...target,
        layer,
        name: rule,
      })
    } catch (error) {
      report(error)
    }
  }
  async function focusCongestion(step: string, map: string, direction: string) {
    const workspacePath = path.value
    if (!workspacePath) return
    try {
      const target = await findCongestionPeak(step, map, direction)
      if (path.value !== workspacePath) return
      if (!target)
        throw new Error(
          label(
            'No saved congestion coordinates are available.',
            '没有已保存的拥塞坐标。',
          ),
        )
      await chipViewerActions.focusTarget({
        workspacePath,
        step,
        kind: 'bbox',
        bbox: target.bbox,
        overlay: map === 'lut_rudy' ? 'rudy' : map,
        overlayName: target.stem,
      })
    } catch (error) {
      report(error)
    }
  }
  async function focusClockNet(clockName: string) {
    const workspacePath = path.value
    if (!workspacePath) return
    const clockStep = getStepMetadata(StepEnum.CTS)?.path ?? StepEnum.CTS
    const name = clockName.trim().replace(/^CLK_(?=.)/, '')
    const step = layouts.value.some(
      (layout) => stepToken(layout.step) === stepToken(clockStep),
    )
      ? clockStep
      : (latestLayout.value?.step ?? clockStep)
    try {
      await chipViewerActions.focusTarget({
        workspacePath,
        step,
        kind: 'net',
        name,
        highlightNet: name,
        raiseWindow: true,
      })
    } catch (error) {
      if (path.value === workspacePath) report(error)
    }
  }
  async function focusMacroInstance(target: MacroFocusTarget) {
    const workspacePath = path.value
    if (!workspacePath) return
    const step =
      macroLayout.value?.step ?? latestLayout.value?.step ?? StepEnum.MACRO_PLACEMENT
    try {
      await chipViewerActions.focusTarget({
        workspacePath,
        step,
        kind: 'instance',
        name: target.name,
        bbox: target.bbox ?? null,
        raiseWindow: true,
      })
    } catch (error) {
      if (path.value === workspacePath) report(error)
    }
  }
  return {
    layouts,
    latestLayout,
    macroLayout,
    opening,
    openLayout,
    compare,
    focusDrc,
    focusCongestion,
    focusClockNet,
    focusMacroInstance,
  }
}

async function findDrcViolation(
  step: string,
  workspacePath: string,
  rule: string,
  layer: string,
) {
  const { info } = await resolveWorkspaceStepInfoApi({ step, id: 'layout' })
  const declared =
    typeof info.geometryManifest === 'string' ? info.geometryManifest : undefined
  const output = [info.def, info.image, info.gds, info.db].find(
    (value): value is string => typeof value === 'string' && Boolean(value),
  )
  const manifestPath =
    declared ??
    (output &&
      joinLocalPath(output.replace(/[/\\][^/\\]+$/, ''), 'geometry/geometry.manifest'))
  if (!manifestPath) return
  const manifest = await readProjectTextFile(manifestPath, { projectPath: workspacePath })
  const drcPath = manifest.match(/^drc\s*=\s*(.+)$/m)?.[1].trim()
  if (!drcPath) return
  const asset = resolveProjectFilePath(
    drcPath,
    resolveProjectFilePath(manifestPath, workspacePath).replace(/[/\\][^/\\]+$/, ''),
  )
  if (asset.endsWith('.gdisplay')) {
    const id = findDrcDisplayRecord(
      await getDesktopApi().workspace.readProjectBinaryFile(asset),
      rule,
      layer,
    )
    return id === undefined ? undefined : { id: String(id) }
  }
  const bbox = findDrcBox(JSON.parse(await readProjectTextFile(asset)), rule, layer)
  return bbox ? { bbox } : undefined
}

async function findCongestionPeak(step: string, map: string, direction: string) {
  const index = await getWorkspaceResourceIndexApi()
  const resource = index.flow.steps.find(
    (entry) => stepToken(entry.name) === stepToken(step),
  )
  if (!resource) return
  const normalizedDirection =
    ['horizontal', 'vertical', 'union'].find((item) => item === direction) ?? 'union'
  const directories: Record<string, string> = {
    egr: 'egr_congestion_map',
    rudy: 'RUDY_map',
    lut_rudy: 'RUDY_map',
    density: 'density_map',
  }
  const stems: Record<string, string> = {
    egr: `egr_${normalizedDirection}_overflow`,
    rudy: `rudy_${normalizedDirection}`,
    lut_rudy: `lut_rudy_${normalizedDirection}`,
    density: 'allcell_density',
  }
  if (!Object.prototype.hasOwnProperty.call(directories, map)) return
  const directory = joinLocalPath(resource.directory, `feature/${directories[map]}`)
  const [values, layout] = await Promise.all([
    readProjectTextFile(joinLocalPath(directory, `${resource.name}_${stems[map]}.csv`)),
    readProjectTextFile(joinLocalPath(directory, 'layout.csv')),
  ])
  const bbox = findCongestionBox(values, layout)
  return bbox ? { bbox, stem: `${resource.name}_${stems[map]}` } : undefined
}
