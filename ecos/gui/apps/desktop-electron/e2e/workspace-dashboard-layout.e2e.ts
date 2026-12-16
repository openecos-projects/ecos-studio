import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Page } from 'playwright-core'
import { launchE2EApp, repoRoot, resolveOutDir, type E2EApp } from './support/launch'
import { prepareGcdProject } from './support/design'
import { setupBackendWorkspace } from './support/journey'
import { createMilestoneShots } from './support/screenshots'
import { selectAppearance } from './support/appearance'

async function readLayout(page: Page) {
  return page.evaluate(() => {
    const rect = (selector: string) => {
      const element = document.querySelector<HTMLElement>(selector)!
      const bounds = element.getBoundingClientRect()
      const width = selector === '.flow-scroll' ? element.clientWidth : bounds.width
      const height = selector === '.flow-scroll' ? element.clientHeight : bounds.height
      // clientWidth excludes the stable scrollbar gutters. Its origin must also
      // exclude the left gutter/border, otherwise centered content looks shifted.
      const left = bounds.left + (selector === '.flow-scroll' ? element.clientLeft : 0)
      const top = bounds.top + (selector === '.flow-scroll' ? element.clientTop : 0)
      return {
        left,
        top,
        right: left + width,
        bottom: top + height,
        width,
        height,
      }
    }
    const viewport = rect('.flow-scroll')
    return {
      flow: rect('.workspace-flow-dashboard'),
      header: rect('.workbench-header.flow-header'),
      commandRow: rect('.workbench-command-bar'),
      metricsRow: rect('.workbench-metrics'),
      tabs: rect('.workspace-tabs'),
      viewport,
      canvas: rect('.flow-canvas'),
      visibleStepCount: Array.from(
        document.querySelectorAll<HTMLElement>('.flow-step-card'),
      ).filter((card) => {
        const bounds = card.getBoundingClientRect()
        return (
          bounds.left < viewport.right &&
          bounds.right > viewport.left &&
          bounds.top < viewport.bottom &&
          bounds.bottom > viewport.top
        )
      }).length,
      overflowing: Array.from(
        document.querySelectorAll<HTMLElement>(
          '.workbench-header, .workbench-command-bar, .workbench-command-actions, .workbench-metrics, .workbench-metric-items, .flow-kpi, .workbench-header .wb-pill',
        ),
      )
        .filter(
          (element) =>
            element.scrollHeight > element.clientHeight + 1 ||
            element.scrollWidth > element.clientWidth + 1,
        )
        .map((element) => element.className),
    }
  })
}

function insideViewport(
  card: { left: number; right: number; top: number; bottom: number },
  viewport: { left: number; right: number; top: number; bottom: number },
): boolean {
  return (
    card.left >= viewport.left - 1 &&
    card.right <= viewport.right + 1 &&
    card.top >= viewport.top - 1 &&
    card.bottom <= viewport.bottom + 1
  )
}

describe('workspace dashboard layout', () => {
  let launched: E2EApp | undefined
  let workspaceDir: string
  let shot: ReturnType<typeof createMilestoneShots>

  beforeAll(async () => {
    const outDir = await resolveOutDir('workspace-dashboard-layout')
    const design = await prepareGcdProject(join(outDir, 'work'))
    launched = await launchE2EApp(outDir)
    shot = createMilestoneShots(launched.page, outDir)
    const workspace = await setupBackendWorkspace(launched.page, {
      ...design,
      pdkRoot: process.env.ECOS_E2E_PDK_ROOT ?? join(repoRoot, 'pdk/icsprout55-pdk'),
    })
    workspaceDir = workspace.workspaceDir
    await launched.page.locator('.flow-step-card').first().waitFor({ state: 'attached' })
  }, 180_000)

  afterAll(async () => {
    await launched?.close()
  })

  async function resize(width: number, height: number) {
    await launched!.app.evaluate(
      ({ BrowserWindow }, size) => {
        BrowserWindow.getAllWindows()[0]!.setSize(size.width, size.height)
      },
      { width, height },
    )
    await expect
      .poll(
        () => launched!.page.evaluate(() => [window.innerWidth, window.innerHeight]),
        // Window settles are slow on loaded CI runners; see the dashboard
        // assertions below.
        { timeout: 30000 },
      )
      .toEqual([width, height])
  }

  async function assertClearLayout() {
    await expect
      .poll(
        async () => {
          const layout = await readLayout(launched!.page)
          return {
            headerInsideDashboard: insideViewport(layout.header, layout.flow),
            commandInsideHeader: insideViewport(layout.commandRow, layout.header),
            metricsInsideHeader: insideViewport(layout.metricsRow, layout.header),
            rowsStacked: layout.commandRow.bottom <= layout.metricsRow.top + 1,
            tabsAboveViewport:
              layout.header.bottom <= layout.tabs.top + 1 &&
              layout.tabs.bottom <= layout.viewport.top + 1,
            compactHeader: layout.header.height <= (layout.flow.width >= 900 ? 110 : 160),
            generousViewport:
              insideViewport(layout.viewport, layout.flow) &&
              layout.viewport.height >= layout.flow.height * 0.65 &&
              layout.viewport.width >= layout.flow.width * 0.9,
            overflowing: layout.overflowing,
          }
        },
        // Layout settles (scrollbar gutters, subpixel reflows) can exceed the
        // 1s `expect.poll` default on a loaded CI runner; the assertions below
        // stay strict and only the settle budget is generous.
        { timeout: 30000 },
      )
      .toEqual({
        headerInsideDashboard: true,
        commandInsideHeader: true,
        metricsInsideHeader: true,
        rowsStacked: true,
        tabsAboveViewport: true,
        compactHeader: true,
        generousViewport: true,
        overflowing: [],
      })
  }

  async function assertFittedDiagram() {
    await expect
      .poll(
        async () => {
          const { canvas, viewport, visibleStepCount } = await readLayout(launched!.page)
          return {
            fits: insideViewport(canvas, viewport),
            // Allow for Chromium's stable scrollbar gutters and subpixel rounding.
            centered:
              Math.abs(
                canvas.left + canvas.width / 2 - viewport.left - viewport.width / 2,
              ) < 12 &&
              Math.abs(
                canvas.top + canvas.height / 2 - viewport.top - viewport.height / 2,
              ) < 12,
            showsSteps: visibleStepCount > 0,
          }
        },
        // The fit+center settle follows a window resize and can exceed the 1s
        // `expect.poll` default on a loaded CI runner; the end state stays
        // strict (fits, centered within 12px, steps visible).
        { timeout: 30000 },
      )
      .toEqual({ fits: true, centered: true, showsSteps: true })
  }

  it.each([
    [1440, 1000],
    [1280, 800],
    [1024, 768],
  ])(
    'keeps the two-row header clear of the DAG during zoom, pan, and fit at %s × %s',
    async (width, height) => {
      const page = launched!.page
      await resize(width, height)
      try {
        await assertClearLayout()
        await assertFittedDiagram()
      } finally {
        await shot(`dashboard-${width}x${height}`)
      }

      const header = await page.locator('.workbench-header.flow-header').elementHandle()
      const zoom = page.getByRole('slider', { name: 'Flow diagram zoom' })
      await page.getByRole('button', { name: 'Zoom to 100%' }).click()
      expect(await zoom.inputValue()).toBe('1')
      await assertClearLayout()

      // Zoom fully so the graph has scrollable room even at the largest size.
      await zoom.press('End')
      await expect.poll(() => zoom.inputValue()).toBe('1.5')
      const scroll = page.locator('.flow-scroll')
      const position = () =>
        scroll.evaluate((element) => [element.scrollLeft, element.scrollTop] as const)
      await scroll.hover()
      const beforePan = await position()
      const [left, top] = beforePan
      await page.mouse.wheel(left > 50 ? -100 : 100, top > 50 ? -100 : 100)
      await expect.poll(position).not.toEqual(beforePan)
      await assertClearLayout()
      expect((await readLayout(page)).visibleStepCount).toBeGreaterThan(0)

      await page.getByRole('button', { name: 'Fit flow diagram', exact: true }).click()
      await assertFittedDiagram()
      expect(
        await header!.evaluate(
          (element) =>
            element === document.querySelector('.workbench-header.flow-header'),
        ),
      ).toBe(true)
      if (width === 1440) await shot('dashboard-fit')
      await assertClearLayout()
    },
  )

  it('preserves card readability and clear steps in the alternate theme', async () => {
    const page = launched!.page
    await selectAppearance(page, 'Dark', 'Graphite Dark')
    await page.keyboard.press('Escape')
    expect(await page.locator('html').getAttribute('class')).toContain('dark')
    await assertClearLayout()
    await shot('dashboard-dark')
    await selectAppearance(page, 'Light', 'Studio Light')
    await page.keyboard.press('Escape')
  })

  it('refits after the Agent panel opens and preserves manual zoom when it closes', async () => {
    const page = launched!.page
    await resize(1024, 768)
    const agent = page.getByRole('button', { name: 'ECOS Agent', exact: true })
    const previous = await readLayout(page)
    await agent.click()
    try {
      await expect
        .poll(async () => {
          const { canvas, viewport } = await readLayout(page)
          return (
            viewport.width < previous.viewport.width &&
            canvas.width <= viewport.width + 1 &&
            canvas.height <= viewport.height + 1 &&
            Math.abs(
              canvas.left + canvas.width / 2 - viewport.left - viewport.width / 2,
            ) < 12 &&
            Math.abs(
              canvas.top + canvas.height / 2 - viewport.top - viewport.height / 2,
            ) < 12
          )
        })
        .toBe(true)
      await assertClearLayout()
      await shot('dashboard-with-agent')
      await page.getByRole('button', { name: 'Zoom to 100%' }).click()
    } finally {
      await agent.click()
    }
    await expect
      .poll(async () => (await readLayout(page)).viewport.width)
      .toBe(previous.viewport.width)
    expect(
      await page.getByRole('slider', { name: 'Flow diagram zoom' }).inputValue(),
    ).toBe('1')
  })
  it('opens resolved ECC DB inputs from Parameters & Recipes', async () => {
    const page = launched!.page
    await resize(1280, 800)
    await page.locator('.workspace-tabs').getByText('Parameters & Recipes').click()
    await page
      .locator('.workspace-step-config-nav')
      .getByText('ECC DB', { exact: true })
      .click()
    const threads = page.locator('.ecc-db input[name=thread_number]')
    await threads.waitFor()
    expect(await page.locator('.ecc-db dt').count()).toBe(7)
    await shot('ecc-db')
    const count = (await threads.inputValue()) === '8' ? '4' : '8'
    await threads.fill(count)
    await page.locator('.ecc-db button[type=submit]').click()
    await expect
      .poll(
        async () => {
          const text = await readFile(join(workspaceDir, 'config', 'db_ecc.json'), 'utf8')
          return JSON.parse(text).INPUT.thread_number
        },
        { timeout: 30000 },
      )
      .toBe(Number(count))
    await page.locator('.ecc-db .reload').click()
    await expect.poll(() => threads.inputValue()).toBe(count)
    await page.locator('.workspace-tabs').getByText('Flow DAG').click()
  })

  it('restores the root failure, downstream badges and notices from a CLI ledger', async () => {
    const path = join(workspaceDir, 'home', 'flow.json')
    const original = await readFile(path, 'utf8')
    const flow = JSON.parse(original)
    const [root, dependent] = flow.steps
    const summary = 'Synthesis worker received SIGKILL'
    root.state = 'Incomplete'
    root.failure = {
      kind: 'tool_crash',
      code: 'step.killed',
      confidence: 'likely',
      summary,
      message: summary,
    }
    root.notices = [
      {
        code: 'resource.parallelism',
        level: 'warning',
        message: 'Parallelism was limited',
      },
    ]
    dependent.failure = {
      kind: 'gate_blocked',
      code: 'checklist.prerequisite_blocked',
      cause_step: root.name,
      summary: 'Blocked',
      message: 'Blocked',
    }
    const page = launched!.page
    try {
      await writeFile(path, JSON.stringify(flow))
      await page.reload()
      const header = page.locator('.workbench-header')
      await header.getByRole('button', { name: /Run failed/ }).click()
      await page.locator('.step-inspector-drawer').waitFor()
      await page.locator('.step-diag-raw summary').click()
      await page
        .locator('.step-inspector-drawer')
        .getByText(summary, { exact: true })
        .waitFor()
      await page.locator('.workbench-header + .workspace-tabs').waitFor()
      const card = page.locator(`.flow-step-card[data-step="${root.name}"]`)
      expect(await card.getAttribute('data-status')).toBe('failed')
      expect(await card.getByTitle('Parallelism was limited').count()).toBe(1)
      expect(
        await page
          .locator(`.flow-step-card[data-step="${dependent.name}"]`)
          .getAttribute('aria-label'),
      ).toContain('Blocked by ' + root.name)
      await resize(1280, 800)
      await shot('persisted-failure')
      await header.locator('.workbench-more summary').click()
      await header.getByRole('button', { name: 'Run diagnosis' }).click()
      const diagnosis = page.getByRole('dialog', { name: 'Run diagnosis' })
      await diagnosis
        .getByText('The step process terminated unexpectedly with SIGKILL.', {
          exact: true,
        })
        .waitFor()
      await diagnosis
        .getByText(`Affected steps · ${dependent.name}`, { exact: true })
        .waitFor()
    } finally {
      await writeFile(path, original)
    }
  })
})
