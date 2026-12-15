import { computed, nextTick, ref, watch, type Ref } from 'vue'

export const FLOW_ZOOM = { min: 0.25, max: 1.5, step: 0.05 } as const
const FIT_PADDING = 24

export function useCenteredFlowViewport(
  viewport: Ref<HTMLElement | null>,
  graphWidth: Readonly<Ref<number>>,
  graphHeight: Readonly<Ref<number>>,
  zoom: Ref<number>,
  workspaceKey: Readonly<Ref<unknown>>,
  contentReady?: Readonly<Ref<boolean>>,
  fitPadding = FIT_PADDING,
) {
  const autoFitReady = contentReady ?? ref(false)
  const minimumZoom = ref<number>(FLOW_ZOOM.min)
  const size = ref({ width: 0, height: 0 })
  let updateVersion = 0
  let observedElement: HTMLElement | null = null
  let lastCenteredSize = { width: 0, height: 0 }
  let lastMeasuredZoom = zoom.value
  let hasAutoFitted = false
  let autoFitWorkspaceKey: unknown
  let autoFitInFlight = false
  let autoFitPending = false
  let viewportChanged = false
  let autoFitLocked = false
  const surfaceSize = computed(() => ({
    width: Math.max(size.value.width, graphWidth.value * zoom.value),
    height: Math.max(size.value.height, graphHeight.value * zoom.value),
  }))
  const canvasOffset = computed(() => ({
    x: (surfaceSize.value.width - graphWidth.value * zoom.value) / 2,
    y: (surfaceSize.value.height - graphHeight.value * zoom.value) / 2,
  }))

  async function positionCenter(element: HTMLElement, center: { x: number; y: number }) {
    const version = ++updateVersion
    await nextTick()
    if (version !== updateVersion || viewport.value !== element) return
    element.scrollLeft = Math.max(
      0,
      center.x * zoom.value + canvasOffset.value.x - size.value.width / 2,
    )
    element.scrollTop = Math.max(
      0,
      center.y * zoom.value + canvasOffset.value.y - size.value.height / 2,
    )
  }

  async function fitToViewport(): Promise<boolean> {
    autoFitLocked = false
    return fitMeasuredViewport()
  }

  function markUserZoomed(): void {
    autoFitLocked = true
    ++updateVersion
  }

  async function fitMeasuredViewport(): Promise<boolean> {
    const element = viewport.value
    if (!element) return false
    measure(element, false)
    const availableWidth = element.clientWidth - fitPadding * 2
    const availableHeight = element.clientHeight - fitPadding * 2
    if (
      availableWidth <= 0 ||
      availableHeight <= 0 ||
      graphWidth.value <= 0 ||
      graphHeight.value <= 0
    )
      return false

    const rawZoom = Math.min(
      availableWidth / graphWidth.value,
      availableHeight / graphHeight.value,
    )
    const fitSteps = Math.floor(rawZoom / FLOW_ZOOM.step + Number.EPSILON)
    const roundedFit = fitSteps > 0 ? fitSteps / (1 / FLOW_ZOOM.step) : rawZoom
    // Keep the normal minimum unless the unpadded viewport would clip the graph.
    const normalMinimumFits =
      graphWidth.value * FLOW_ZOOM.min <= size.value.width &&
      graphHeight.value * FLOW_ZOOM.min <= size.value.height
    const nextZoom = Math.min(
      FLOW_ZOOM.max,
      normalMinimumFits ? Math.max(FLOW_ZOOM.min, roundedFit) : roundedFit,
    )
    minimumZoom.value = Math.min(FLOW_ZOOM.min, nextZoom)
    zoom.value = nextZoom
    lastMeasuredZoom = nextZoom
    await nextTick()
    if (viewport.value !== element || autoFitLocked) return false
    await positionCenter(element, {
      x: graphWidth.value / 2,
      y: graphHeight.value / 2,
    })
    return true
  }

  function needsAutoFit(): boolean {
    return (
      autoFitReady.value &&
      !autoFitLocked &&
      (viewportChanged ||
        !hasAutoFitted ||
        !Object.is(autoFitWorkspaceKey, workspaceKey.value))
    )
  }

  function scheduleAutoFit(element: HTMLElement): void {
    if (!needsAutoFit()) return
    if (autoFitInFlight) {
      autoFitPending = true
      return
    }
    const key = workspaceKey.value
    autoFitInFlight = true
    viewportChanged = false
    void fitMeasuredViewport()
      .then((fitted) => {
        if (fitted && viewport.value === element && Object.is(key, workspaceKey.value)) {
          autoFitWorkspaceKey = key
          hasAutoFitted = true
        }
      })
      .finally(() => {
        autoFitInFlight = false
        if (autoFitPending) {
          autoFitPending = false
          const current = viewport.value
          if (current) scheduleAutoFit(current)
        }
      })
  }

  function measure(element: HTMLElement, reframe = true): void {
    const width = element.clientWidth
    const height = element.clientHeight
    const zoomChanged = zoom.value !== lastMeasuredZoom
    lastMeasuredZoom = zoom.value
    if (!width || !height || (width === size.value.width && height === size.value.height))
      return
    const center =
      size.value.width && size.value.height
        ? {
            x:
              (element.scrollLeft + size.value.width / 2 - canvasOffset.value.x) /
              zoom.value,
            y:
              (element.scrollTop + size.value.height / 2 - canvasOffset.value.y) /
              zoom.value,
          }
        : { x: graphWidth.value / 2, y: graphHeight.value / 2 }
    const sizeChanged = width !== size.value.width || height !== size.value.height
    size.value = { width, height }
    // Zoom owns the scroll anchor while a scale transition is settling. The
    // resize observer still records the new viewport size, but must not issue
    // a second center operation based on stale scrollbar geometry.
    if (!reframe || zoomChanged) return
    if (
      sizeChanged &&
      (width !== lastCenteredSize.width || height !== lastCenteredSize.height)
    ) {
      lastCenteredSize = { width, height }
      viewportChanged = true
      if (needsAutoFit()) scheduleAutoFit(element)
      else void positionCenter(element, center)
    }
  }

  watch(
    viewport,
    (element, _previous, onCleanup) => {
      if (element === observedElement) return
      ++updateVersion
      lastCenteredSize = { width: 0, height: 0 }
      lastMeasuredZoom = zoom.value
      if (size.value.width || size.value.height) size.value = { width: 0, height: 0 }
      observedElement = element
      if (!element) return
      const resize = () => measure(element)
      const observer =
        typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(resize)
      observer?.observe(element)
      window.addEventListener('resize', resize)
      resize()
      onCleanup(() => {
        ++updateVersion
        observedElement = null
        observer?.disconnect()
        window.removeEventListener('resize', resize)
      })
    },
    { flush: 'post', immediate: true },
  )

  watch(
    [graphWidth, graphHeight, workspaceKey, autoFitReady],
    ([, , key], [, , previousKey]) => {
      if (!Object.is(key, previousKey)) autoFitLocked = false
      const element = viewport.value
      if (element && size.value.width && size.value.height) {
        lastCenteredSize = { width: size.value.width, height: size.value.height }
        if (needsAutoFit()) scheduleAutoFit(element)
        else
          void positionCenter(element, {
            x: graphWidth.value / 2,
            y: graphHeight.value / 2,
          })
      }
    },
    { flush: 'post' },
  )

  return { surfaceSize, canvasOffset, minimumZoom, fitToViewport, markUserZoomed }
}
