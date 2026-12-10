import { mkdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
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

async function roundTripPage(pager: Locator, first: Locator) {
  const original = await first.innerText()
  await pager.getByRole('button', { name: 'Next', exact: true }).click()
  await expect.poll(() => first.innerText()).not.toBe(original)
  expect(await pager.innerText()).toMatch(/2\s*\//)
  await pager.getByRole('button', { name: 'Prev', exact: true }).click()
  await expect.poll(() => first.innerText()).toBe(original)
  expect(await pager.innerText()).toMatch(/1\s*\//)
}

let outDir: string
let ws: Awaited<ReturnType<typeof createLargeDataFixture>>
beforeAll(async () => {
  outDir = await resolveOutDir('engineering-analysis-largedata')
  ws = await createLargeDataFixture(outDir)
})

it('persists full spatial reports and 5000 corner-indexed timing paths', async () => {
  const load = async (relative: string) =>
    JSON.parse(await readFile(join(ws.workspaceDir, relative), 'utf8'))
  const flow: { steps: { name: string; directory: string; state: string }[] } =
    await load('home/flow.json')
  expect(flow.steps.every((step) => step.state === 'Success')).toBe(true)
  const dirs = Object.fromEntries(flow.steps.map((step) => [step.name, step.directory]))
  const drc = await load(join(dirs.drc, 'data/drc/violation_map.json'))
  expect(drc).toHaveLength(15000)
  expect(new Set(drc.map((v: { type: string }) => v.type)).size).toBe(30)
  const lvs = await load(join(dirs.lvs, 'data/lvs/lvs_reporter/ilvs.json'))
  expect(lvs.violations).toHaveLength(10000)
  const antenna = await load(
    join(dirs.antenna_check, 'data/mj/antenna_checker/antenna_violations.json'),
  )
  expect(antenna.violations).toHaveLength(1000)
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
    await tab('QoR Overview').waitFor()
    expect(
      await tabs
        .getByRole('button')
        .allTextContents()
        .then((labels) => labels.map((label) => label.trim())),
    ).toEqual([
      'QoR Overview',
      'Timing',
      'DRC',
      'LVS',
      'Antenna',
      'RCX · Power · EMIR',
      'Checklist',
      'Step & DB Trends',
    ])
    await tab('QoR Overview').click()
    for (const [label, value] of [
      ['Setup WNS', '-0.100 ns'],
      ['Setup TNS', '-2.550 ns'],
      ['Core utilization', '0.640 ratio'],
      ['Total power', '496 µW'],
      ['DRC violations', '15000 count'],
      ['LVS findings', '10000 count'],
      ['Instance area', '4000 um2'],
    ]) {
      await hub
        .getByRole('row')
        .filter({ has: page.getByRole('rowheader', { name: label, exact: true }) })
        .getByRole('cell', { name: value, exact: true })
        .first()
        .waitFor()
    }
    const congestion = hub.getByRole('table', { name: 'Congestion', exact: true })
    const hotspot = congestion.getByRole('row').filter({ hasText: 'egr union' })
    expect(await hotspot.innerText()).toMatch(/12\s+20/)
    await hotspot.getByRole('button', { name: 'Locate' }).waitFor()

    await switchAndMeasure(
      page,
      tab('Timing'),
      hub.locator('.timing-path-endpoints').filter({ hasText: 'u_launch_' }).first(),
      hub.locator('.timing-path-row'),
    )
    await hub.locator('.cts-table tbody tr').filter({ hasText: 'core_clk' }).waitFor()
    expect(await hub.locator('.cts-table tbody').innerText()).toMatch(
      /256.*0\.0250.*0\.4200/s,
    )
    expect(await hub.locator('.cts-kpis').innerText()).toContain('31 / 5')
    const selector = hub.locator('.timing-corner-selector select')
    const corners = await selector
      .locator('option')
      .evaluateAll((options) =>
        options.map((o) => (o as HTMLOptionElement).value).filter(Boolean),
      )
    expect(corners).toHaveLength(20)
    for (const corner of corners) {
      await selector.selectOption(corner)
      await hub.locator('.timing-path-row').filter({ hasText: corner }).first().waitFor()
      await hub.getByRole('button', { name: 'All (250)', exact: true }).waitFor()
    }

    const drcRows = hub.locator('.drc-type-list li')
    await switchAndMeasure(
      page,
      tab('DRC'),
      hub.locator('.drc-count').filter({ hasText: /^15000$/ }),
      hub.locator('tbody tr, .drc-type-list li, .drc-detail-layers li'),
    )
    await roundTripPage(hub.locator('.drc-pager'), drcRows.first())
    await drcRows.getByText('M2.W.3', { exact: true }).click()
    await hub.locator('.drc-detail-header').getByText('M2.W.3', { exact: true }).waitFor()
    await hub.getByRole('searchbox', { name: 'Filter DRC rules' }).fill('M2.W.3')
    await expect.poll(() => drcRows.count()).toBe(1)
    const inspector = hub.locator('.drc-detail-pane')
    expect(await inspector.innerText()).toContain('M2.W.3')
    expect(await inspector.locator('.drc-detail-layers').innerText()).toMatch(/M2\s+500/)
    await inspector.getByRole('button', { name: 'Locate in Chip Viewer' }).click()

    await page
      .getByText(
        'Check that the required layout and analysis data are available in this workspace.',
        { exact: true },
      )
      .waitFor()
    const records = hub.locator('.step-details-master-row')
    await switchAndMeasure(
      page,
      tab('LVS'),
      records.filter({ hasText: 'lvs_net_0' }),
      hub.locator('tbody tr'),
    )
    expect(await hub.locator('.step-details-violation-count strong').innerText()).toBe(
      '10000',
    )
    expect(await hub.locator('.step-details-summary-grid').innerText()).toMatch(
      /Net Mismatch\s+2500/i,
    )
    await roundTripPage(hub.locator('.step-details-pager'), records.first())
    const filter = hub.getByRole('searchbox', { name: 'Filter records' })
    await filter.fill('device_mismatch')
    await expect.poll(() => records.count()).toBe(25)
    const selection = records.filter({ hasText: 'lvs_net_7' }).first()
    await selection.locator('td').first().click()
    const detail = hub.locator('.step-details-detail-pane')
    expect(await detail.innerText()).toMatch(/device_mismatch/)
    expect(await detail.innerText()).toContain('lvs_net_7')
    await filter.fill('lvs_net_83')
    await expect.poll(() => records.count()).toBe(1)
    expect(await detail.innerText()).toContain('lvs_net_83')

    await tab('Antenna').click()
    await records.filter({ hasText: 'antenna_net_0' }).waitFor()
    expect(await hub.locator('.step-details-violation-count strong').innerText()).toBe(
      '1000',
    )
    // The native antenna step exposes the total inside antenna_check and sends 100 preview rows.
    await hub
      .locator('.step-details-summary-grid tr')
      .filter({ hasText: /Violation Count\s*1000/i })
      .waitFor()
    await tab('RCX · Power · EMIR').click()
    await hub.getByRole('heading', { name: /496\.0 µW/ }).waitFor()
    expect(await hub.locator('.power-bar span').count()).toBe(3)
    await hub.getByText('Two floating supply terminals', { exact: true }).waitFor()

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
    await tab('Checklist').click()
    const checklist = hub.locator('article').filter({ hasText: 'Design rule closure' })
    await checklist.getByRole('button', { name: 'Evidence' }).click()
    await checklist
      .locator('pre')
      .filter({ hasText: 'quality.drc.count' })
      .first()
      .waitFor({ state: 'attached' })
    for (const [title, state] of [
      ['EMIR technology', 'pass'],
      ['Supply coverage', 'warning'],
      ['Design rule closure', 'failed'],
    ]) {
      const article = hub.locator('article').filter({ hasText: title })
      expect((await article.innerText()).toLowerCase()).toContain(state)
    }
    await hub.getByRole('button', { name: 'Export CSV' }).click()
    await exported('checklist.csv', '15000 design rule violations remain')
    await tab('Step & DB Trends').click()
    const trend = hub
      .locator('.dbtrend-matrix tbody tr')
      .filter({ hasText: 'Instance area' })
    await trend.waitFor()
    expect(
      await trend
        .locator('.dbtrend-value')
        .allTextContents()
        .then((values) => values.map((v) => v.replaceAll(',', ''))),
    ).toEqual(
      expect.arrayContaining([
        expect.stringContaining('4000'),
        expect.stringContaining('4150'),
      ]),
    )
    await hub.getByRole('button', { name: 'Export CSV' }).click()
    await exported('database-trends.csv', 'Instance area')
    await exported('step-resources.csv', 'synthesis')
    await tab('QoR Overview').click()
    await page
      .getByText(
        'Check that the required layout and analysis data are available in this workspace.',
        { exact: true },
      )
      .waitFor({ state: 'hidden' })
    await hotspot.getByRole('button', { name: 'Locate' }).click()
    // This fixture has a spatial congestion grid and no native placement snapshot.
    const actionError = page
      .getByRole('alert')
      .filter({ hasText: 'Flow action failed' })
      .last()
    await actionError.waitFor()
    const feedback = await actionError.locator('.p-toast-detail').innerText()
    console.info('Congestion cross-probe', feedback)
    expect(feedback).toMatch(
      /Workspace step placement layout resources are missing|No saved layout data is available for placement: geometry manifest is missing/i,
    )
    expect(errors).toEqual([])
  } finally {
    await launched.close()
  }
}, 180000)
