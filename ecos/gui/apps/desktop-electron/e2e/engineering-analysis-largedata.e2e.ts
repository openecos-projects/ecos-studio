import { mkdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { gunzipSync } from 'node:zlib'
import type { Locator, Page } from 'playwright-core'
import { beforeAll, expect, it } from 'vitest'
import { openWorkspaceInUi, registerWorkspaceRoot } from './support/journey'
import { createLargeDataFixture } from './support/largeDataFixture'
import { launchE2EApp, resolveOutDir } from './support/launch'

async function switchAndMeasure(
  page: Page,
  button: Locator,
  ready: Locator,
  rows: Locator,
) {
  const tab = await button.innerText()
  const observer = await page.evaluateHandle(() => {
    let longest = 0
    const track = (entries: PerformanceEntry[]) => {
      for (const task of entries) longest = Math.max(longest, task.duration)
    }
    const observer = new PerformanceObserver((list) => track(list.getEntries()))
    observer.observe({ type: 'longtask' })
    return () => {
      track(observer.takeRecords())
      observer.disconnect()
      return longest
    }
  })
  const started = performance.now()
  await button.click({ timeout: 8000 })
  await ready.waitFor({ timeout: 8000 })
  const rendered = performance.now()
  await page.evaluate(() => performance.now())
  const response = performance.now() - rendered
  const longestTaskMs = await observer.evaluate((stop) => stop())
  await observer.dispose()
  const count = await rows.count()
  console.info(tab, {
    renderMs: Math.round(rendered - started),
    roundTripMs: Math.round(response),
    renderedRows: count,
    longestTaskMs,
  })
  expect(rendered - started).toBeLessThan(8000)
  expect(response).toBeLessThan(1000)
  expect(longestTaskMs).toBeLessThan(1500)
  expect(count).toBeGreaterThan(0)
  expect(count).toBeLessThanOrEqual(250)
}

let outDir: string
let ws: Awaited<ReturnType<typeof createLargeDataFixture>>
beforeAll(async () => {
  outDir = await resolveOutDir('engineering-analysis-largedata')
  ws = await createLargeDataFixture(outDir)
})

it('persists full spatial reports and 5000 corner-indexed timing paths', async () => {
  const load = async (relative: string) => {
    const bytes = await readFile(join(ws.workspaceDir, relative))
    const json = relative.endsWith('.gz') ? gunzipSync(bytes) : bytes
    return JSON.parse(json.toString('utf8'))
  }
  const flow: { steps: { name: string; directory: string; state: string }[] } =
    await load('home/flow.json')
  expect(flow.steps.every((step) => step.state === 'Success')).toBe(true)
  const dirs = Object.fromEntries(flow.steps.map((step) => [step.name, step.directory]))
  const drc = await load(join(dirs.drc, 'feature/drc_violations.json.gz'))
  expect(drc).toHaveLength(15000)
  expect(new Set(drc.map((v: { type: string }) => v.type)).size).toBe(30)
  for (const [step, detail, count] of [
    ['lvs', 'feature/lvs_detail.json.gz', 10000],
    ['antenna_check', 'feature/antenna_violations.json.gz', 1000],
  ] as const) {
    const preview = await load(join(dirs[step], 'feature', step + '.step.json'))
    expect(preview.detail_artifact).toBe(detail)
    expect(preview.violations).toHaveLength(100)
    const full = await load(join(dirs[step], detail))
    expect(full.violations).toHaveLength(count)
  }
  const ir = await load(join(dirs.emir, 'report/ir_drop.json'))
  expect(ir.views[0].items).toHaveLength(8)
  expect(await load(join(dirs.emir, 'output/geometry/ir/ir_drop.json'))).toEqual(ir)
  const snapshot = await load('home/engineering-snapshot.json')
  const reports: { reference: string }[] = snapshot.artifacts.filter(
    (a: { stepId: string; kind: string; availability: string }) =>
      a.stepId === 'sta' && a.kind === 'timing_paths' && a.availability === 'available',
  )
  const counts = await Promise.all(
    reports.map(async (report) => (await load(report.reference)).paths.length as number),
  )
  expect(counts).toHaveLength(20)
  expect(counts.reduce((sum, n) => sum + n, 0)).toBe(5000)
})

it('explores the completed large-data workspace through Engineering Analysis', async () => {
  const launched = await launchE2EApp(outDir)
  try {
    const { page, app } = launched
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    page.on('console', (message) => {
      if (message.type() === 'error') errors.push(message.text())
    })
    page.setDefaultTimeout(12000)
    await page
      .getByRole('button', { name: 'New Backend Workspace', exact: true })
      .waitFor()
    await registerWorkspaceRoot(page, ws.workspaceDir)
    await openWorkspaceInUi(page, ws)
    const nav = page.locator('.workspace-tabs')
    expect(
      await page
        .locator('nav,aside')
        .getByText('Floorplan & Layout', { exact: true })
        .count(),
    ).toBe(0)
    await page.getByRole('button', { name: 'Command Palette', exact: true }).click()
    const palette = page.getByRole('dialog', { name: 'Command Palette' })
    await palette.getByRole('combobox').fill('Floorplan & Layout')
    expect(
      await palette.getByRole('option', { name: /Floorplan & Layout/i }).count(),
    ).toBe(0)
    await page.keyboard.press('Escape')
    await nav.getByRole('button', { name: 'Engineering Analysis', exact: true }).click()
    const hub = page.locator('section.wb-stack[aria-label="Engineering Analysis"]')
    const tabs = hub.getByRole('navigation')
    const tab = (name: string) => tabs.getByRole('button', { name, exact: true })
    expect(await nav.locator('button').allTextContents()).toEqual([
      'Flow DAG',
      'Live Logs',
      'Engineering Analysis',
      'Parameters & Recipes',
      'Signoff',
    ])
    await tab('Overview').waitFor()
    expect(
      (await tabs.getByRole('button').allTextContents()).map((label) => label.trim()),
    ).toEqual([
      'Overview',
      'Timing & Clock',
      'Physical & Routing',
      'Verification',
      'Power & Integrity',
      'Convergence & Compute',
      'Tuning Advisor',
    ])
    await tab('Convergence & Compute').click()
    const area = hub.locator('tbody tr').filter({ hasText: 'Instance area' })
    await area.waitFor()
    expect(await hub.getByText('Cell growth vs synthesis').count()).toBe(0)
    expect(await area.locator('td[data-change]').count()).toBe(6)
    // Placement → CTS → routing are adjacent in the 17-step PlaceOpt flow, leaving three gaps.
    expect(await area.locator('td[data-change="interval"]').count()).toBe(3)
    const instances = hub.locator('tbody tr').filter({ hasText: 'Instances' })
    expect(await instances.locator('td[data-change="structural"]').innerText()).toContain(
      '+2,000',
    )
    await page.screenshot({ path: join(outDir, 'database-trends.png') })
    await hub.getByRole('checkbox', { name: 'Changes only' }).check()
    expect(await area.locator('td').count()).toBe(8)
    await hub.locator('.flow-trend-chart').first().scrollIntoViewIfNeeded()
    await page.screenshot({ path: join(outDir, 'database-changes.png') })
    await tab('Overview').click()
    await tab('Timing & Clock').locator('.status-dot.wb-bad').waitFor()
    await tab('Verification').locator('.status-dot.wb-bad').waitFor()
    expect(await hub.locator('.ea-queue').innerText()).toContain('Design rule closure')
    expect(await hub.locator('.ea-kpi').count()).toBe(6)
    for (const [width, height] of [
      [1280, 800],
      [1600, 900],
    ]) {
      await app.evaluate(
        ({ BrowserWindow }, size) => {
          BrowserWindow.getAllWindows()[0].setSize(size.width, size.height)
        },
        { width, height },
      )
      await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(width)
      expect(await tabs.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
      await page.screenshot({ path: join(outDir, 'overview-' + width + '.png') })
    }

    const paths = hub.locator('tr.ea-click').filter({ hasText: 'u_launch_' })
    await switchAndMeasure(page, tab('Timing & Clock'), paths.first(), paths)
    const corners = hub.locator('tr[aria-selected]')
    expect(await corners.count()).toBe(20)
    for (const corner of await corners.all()) {
      await corner.getByRole('button').click()
      expect(await corner.getAttribute('aria-selected')).toBe('true')
      // The reader retains the worst 100 paths per corner, split evenly between setup and hold.
      expect(await paths.count()).toBe(50)
    }
    await hub.getByRole('searchbox').fill('u_launch_12/')
    await expect.poll(() => paths.count()).toBe(1)
    await hub.getByRole('button', { name: 'CTS clock tree' }).click()
    const clock = hub.getByRole('row').filter({ hasText: 'core_clk' })
    expect(await clock.innerText()).toMatch(/256.*25 ps.*420 ps/s)

    await tab('Physical & Routing').click()
    await hub.getByText('EGR overflow', { exact: true }).waitFor()
    expect(await hub.locator('tbody').first().innerText()).toMatch(/12\s+.*20/s)

    const cell = hub.getByRole('button', { name: 'M2.W.3 · M2', exact: true })
    await switchAndMeasure(page, tab('Verification'), cell, hub.locator('tbody tr'))
    expect(await cell.innerText()).toBe('500')
    await cell.click()
    expect(await cell.getAttribute('aria-pressed')).toBe('true')
    const gates = hub.locator('button.ea-kpi')
    expect(await gates.allInnerTexts()).toEqual([
      expect.stringContaining('15,000'),
      expect.stringContaining('10,000'),
      expect.stringContaining('1,000'),
      expect.any(String),
    ])
    const records = hub.locator('tbody tr').filter({ hasText: 'lvs_net_' })
    await switchAndMeasure(page, gates.nth(1), records.first(), records)
    expect(await hub.innerText()).toContain('net_mismatch · 2,500')
    await gates.nth(2).click()
    await hub.getByText('antenna_net_0', { exact: true }).waitFor()
    expect(
      await hub.locator('tbody tr').filter({ hasText: 'antenna_net_' }).count(),
    ).toBe(100)
    await tab('Power & Integrity').click()
    expect(await hub.locator('.ea-kpi').first().innerText()).toContain('0.496 mW')

    expect(await hub.locator('.ea-kpi').nth(1).innerText()).toContain('VDD 2% · VSS 4%')
    await page.screenshot({ path: join(outDir, 'power-integrity.png') })

    // exportCsv creates a Blob download. Route Electron's native download destination into this run.
    const downloads = join(ws.projectRoot, '..', 'exports')
    await mkdir(downloads)
    await app.evaluate(({ session }, directory) => {
      session.defaultSession.on('will-download', (_event, item) => {
        const filename = item.getFilename()
        if (
          ['checklist.csv', 'database-trends.csv', 'step-resources.csv'].includes(
            filename,
          )
        )
          item.setSavePath(directory + '/' + filename)
      })
    }, downloads)
    async function exported(name: string, expected: string) {
      await expect
        .poll(() => readFile(join(downloads, name), 'utf8').catch(() => ''), {
          timeout: 8000,
        })
        .toContain(expected)
    }
    await tab('Convergence & Compute').click()
    const trend = hub.locator('tbody tr').filter({ hasText: 'Instance area' })
    await trend.waitFor()
    expect((await trend.innerText()).replaceAll(',', '')).toMatch(/4000.*4150/s)
    await hub.getByRole('button', { name: 'Export CSV' }).click()
    await exported('database-trends.csv', 'Instance area')
    await exported('step-resources.csv', 'synthesis')

    await nav.getByRole('button', { name: 'Signoff', exact: true }).click()
    const audit = page.locator('.audit')
    await audit
      .getByRole('row')
      .filter({ hasText: 'Design rule closure' })
      .getByRole('button', { name: 'Evidence' })
      .click()
    await audit
      .locator('pre')
      .filter({ hasText: 'quality.drc.count' })
      .first()
      .waitFor({ state: 'attached' })
    for (const [title, state] of [
      ['EMIR technology', 'pass'],
      ['Supply coverage', 'warning'],
      ['Design rule closure', 'failed'],
    ]) {
      const row = audit.getByRole('row').filter({ hasText: title })
      expect(await row.locator('.status').getAttribute('data-severity')).toBe(state)
    }
    await audit.getByRole('button', { name: 'Export CSV' }).click()
    await exported('checklist.csv', '15000 design rule violations remain')
    expect(await page.locator('.delivery > section').count()).toBe(2)
    await audit.getByRole('button', { name: 'Evidence', expanded: true }).click()
    const delivery = page.locator('.delivery > section')
    expect(
      await delivery.evaluateAll(
        (cards) =>
          cards[0].getBoundingClientRect().top === cards[1].getBoundingClientRect().top,
      ),
    ).toBe(true)
    await page.screenshot({ path: join(outDir, 'signoff.png') })
    await page.locator('.gate-strip').getByRole('button', { name: /DRC/ }).click()
    await cell.waitFor()
    expect(await tab('Verification').getAttribute('aria-current')).toBe('page')
    expect(errors).toEqual([])
  } finally {
    await launched.close()
  }
}, 180000)
