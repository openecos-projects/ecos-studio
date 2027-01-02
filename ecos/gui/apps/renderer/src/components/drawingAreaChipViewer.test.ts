import { describe, expect, it } from 'vitest'
import {
  buildChipViewerOpenRequest,
  canOpenChipViewer,
  shouldShowChipViewer,
} from './drawingAreaChipViewer'

describe('drawing area chip viewer launch logic', () => {
  it('shows the chip viewer action only for desktop projects with a workspace step', () => {
    expect(
      shouldShowChipViewer({
        isDesktopRuntime: true,
        projectPath: '/work/gcd',
        step: 'Floorplan',
      }),
    ).toBe(true)

    expect(
      shouldShowChipViewer({
        isDesktopRuntime: false,
        projectPath: '/work/gcd',
        step: 'Floorplan',
      }),
    ).toBe(false)
    expect(
      shouldShowChipViewer({
        isDesktopRuntime: true,
        projectPath: null,
        step: 'Floorplan',
      }),
    ).toBe(false)
    expect(
      shouldShowChipViewer({
        isDesktopRuntime: true,
        projectPath: '/work/gcd',
        step: undefined,
      }),
    ).toBe(false)
  })

  it('blocks a duplicate launch while the viewer opens', () => {
    expect(
      canOpenChipViewer({
        chipViewerBusy: false,
        isDesktopRuntime: true,
        projectPath: '/work/gcd',
        step: 'route',
      }),
    ).toBe(true)

    expect(
      canOpenChipViewer({
        chipViewerBusy: true,
        isDesktopRuntime: true,
        projectPath: '/work/gcd',
        step: 'route',
      }),
    ).toBe(false)
  })

  it('builds desktop open requests for the unified viewer and current workspace step', () => {
    expect(buildChipViewerOpenRequest('/work/gcd', 'Floorplan')).toEqual({
      mode: 'view',
      projectPath: '/work/gcd',
      step: 'Floorplan',
    })
    expect(buildChipViewerOpenRequest('/work/gcd', 'route')).toEqual({
      mode: 'view',
      projectPath: '/work/gcd',
      step: 'route',
    })
    expect(buildChipViewerOpenRequest('/work/gcd', 'routing')).toEqual({
      mode: 'view',
      projectPath: '/work/gcd',
      step: 'routing',
    })
    expect(buildChipViewerOpenRequest('/work/gcd', 'Macro Placement')).toEqual({
      mode: 'view',
      projectPath: '/work/gcd',
      step: 'macroPlacement',
    })
  })
})
