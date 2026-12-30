import { describe, it, expect } from 'vitest'
import { edaBBoxToWorldRect } from '@/applications/editor/core/editorCoordinates'

describe('edaBBoxToWorldRect', () => {
  it('maps EDA lower-left / upper-right to Pixi top-left rect', () => {
    const dieH = 10_000
    const r = edaBBoxToWorldRect(100, 200, 150, 250, dieH)
    expect(r).toEqual({ x: 100, y: dieH - 250, w: 50, h: 50 })
  })
})
