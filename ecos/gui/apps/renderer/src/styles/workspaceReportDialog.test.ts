import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const css = readFileSync(new URL('./workspaceReportDialog.css', import.meta.url), 'utf8')

describe('workspace report dialog stylesheet', () => {
  it.each([
    [':root', '#f7fafc', '#057a67'],
    ['.dark', '#0c1d2d', '#7ff5df'],
  ])('defines the Signoff palette for %s', (selector, surface, teal) => {
    const tokens = css.split(selector + ' {')[1]?.split('}')[0]
    expect(tokens).toContain('--report-surface-solid: ' + surface)
    expect(tokens).toContain('--report-teal: ' + teal)
    expect(tokens).toContain('--report-header-bg:')
    expect(tokens).toContain('--report-scrim:')
  })

  it('paints sticky body cells with the opaque row surface, including on hover', () => {
    expect(css).toMatch(
      /& tbody tr\s*\{\s*background: var\(--report-row-bg, var\(--report-card-bg\)\)/,
    )
    expect(css).toMatch(
      /& tbody tr:hover\s*\{\s*background: color-mix\(\s*in srgb,\s*var\(--report-cyan\) 6%,\s*var\(--report-row-bg, var\(--report-card-bg\)\)/,
    )
    expect(css).toMatch(/& tbody tr > :where\(:first-child\)\s*\{\s*background: inherit;/)
  })

  it('keeps maximized reports full height with a scrolling body', () => {
    expect(css).toMatch(
      /\.workspace-report-dialog\.p-dialog-maximized\s*\{[^}]*height: 100vh/,
    )
    expect(css).toMatch(
      /\.workspace-report-dialog\.p-dialog-maximized \.p-dialog-content\s*\{[^}]*overflow: auto/,
    )
  })
})
