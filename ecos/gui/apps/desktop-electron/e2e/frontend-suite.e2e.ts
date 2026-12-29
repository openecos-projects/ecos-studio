import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { expect, it } from 'vitest'
import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { launchE2EApp, resolveOutDir } from './support/launch'
import { selectAppearance } from './support/appearance'

// Requires the source ECC-FE runtime, slang, Verilator and a C++ toolchain.
it.skipIf(process.env.ECOS_E2E_FRONTEND_RUNTIME !== '1')(
  'imports a General RTL suite and shows evidence for each seed',
  async () => {
    const out = await resolveOutDir('frontend-suite')
    const root = await mkdtemp(join(out, 'project-'))
    const workspace = join(root, 'counter', 'ws_0001')
    const rtl = join(root, 'counter.sv')
    const suite = join(root, 'suite.json')
    await writeFile(
      rtl,
      `module counter #(parameter WIDTH=4)
      (input logic [WIDTH-1:0] a, output logic [WIDTH-1:0] y);
      assign y = a + 1;
    endmodule\n`,
    )
    await writeFile(join(root, 'expected.svh'), '`define EXPECTED 18\n')
    await writeFile(
      join(root, 'tb.sv'),
      `\`include "expected.svh"
      module tb #(parameter WIDTH=4);
        logic [WIDTH-1:0] a,y;
        counter #(.WIDTH(WIDTH)) dut(.*);
        int seed;
        initial begin
          if (!$value$plusargs("seed=%d",seed)) $fatal(1, "no seed");
          a = 17;
          #1;
          if (WIDTH != 8 || y != \`EXPECTED) $fatal(1, "incorrect result");
          if ($test$plusargs("hang")) forever #1 a = ~a;
          if (!$test$plusargs("silent")) $display("PASS width=%0d seed=%0d",WIDTH,seed);
          $finish;
        end
      endmodule\n`,
    )
    await writeFile(
      join(root, 'bad.sv'),
      `module tb #(parameter WIDTH=4);
      import "DPI-C" function void missing_dependency(input int y);
      logic [WIDTH-1:0] a,y;
      counter #(.WIDTH(WIDTH)) dut(.*);
      initial begin
        a = 17;
        #1;
        missing_dependency(int'(y));
        $finish;
      end
    endmodule\n`,
    )
    const base = {
      top: 'tb',
      files: ['tb.sv', 'expected.svh'],
      pass_pattern: '^PASS',
      seeds: [23],
    }
    await writeFile(
      suite,
      JSON.stringify({
        cases: [
          { ...base, name: 'ok', seeds: [17, 19] },
          { ...base, name: 'hang', plusargs: ['+hang'] },
          { ...base, name: 'silent', plusargs: ['+silent'] },
          { ...base, name: 'compile', files: ['bad.sv'] },
        ],
      }),
    )
    const launched = await launchE2EApp(out, {
      adjustEnv(env) {
        env.ECOS_FE_TIMEOUT_SIM_CASE = '1'
      },
    })
    const { page, app } = launched
    try {
      page.setDefaultTimeout(15_000)
      await app.evaluate(
        ({ dialog }, paths) => {
          // Source browsing is optional. Decline the OS prompt in the isolated profile.
          dialog.showMessageBox = async (
            ...args:
              | [Electron.MessageBoxOptions]
              | [Electron.BaseWindow, Electron.MessageBoxOptions]
          ) => {
            const options = args.length === 2 ? args[1] : args[0]
            if (options.title !== 'External Frontend Sources') {
              throw new Error('Unexpected message box')
            }
            return { response: 0, checkboxChecked: false }
          }
          dialog.showOpenDialog = async () => {
            const path = paths.shift()
            if (!path) throw new Error('Unexpected file picker')
            return { canceled: false, filePaths: [path] }
          }
        },
        [root, rtl, suite],
      )
      await page.getByText('Frontend RTL Design', { exact: true }).click()
      const click = (name: string) =>
        page.locator('button').filter({ hasText: name }).click()
      await page
        .locator('main > header')
        .getByText('New Workspace', { exact: true })
        .click()
      await click('Create Project')
      await page.getByPlaceholder('Choose where to create the project...').click()
      await page.getByPlaceholder('e.g. project_fe').fill('counter')
      await page.locator('input[value="generic_rtl"]').check()
      await click('Continue')
      await page.getByPlaceholder('e.g. simple_counter').fill('counter')
      await click('Choose RTL Files')
      await click('Choose Suite')
      await page.getByPlaceholder('WIDTH=8').fill('WIDTH=8')
      await page.getByPlaceholder('WIDTH=8').blur()
      await page.screenshot({ path: join(out, 'setup.png') })
      await click('Continue')
      await click('Create Workspace')
      await page.locator('.frontend-run-button').click({ timeout: 45_000 })
      const report = join(workspace, 'sim_verilator/report/cases.json')
      await expect
        .poll(async () => JSON.parse(await readFile(report, 'utf8')).cases.length, {
          timeout: 150_000,
        })
        .toBe(5)
      await page
        .locator('nav[aria-label="Frontend flow navigation"] a[href*="/workspace/sim"]')
        .click()
      const rows = page.locator('.cases-table tbody tr')
      await expect.poll(() => rows.count(), { timeout: 30_000 }).toBe(5)
      expect(await page.locator('.sim-insight-grid').count()).toBe(0)
      const project = JSON.parse(
        await readFile(join(root, 'counter/project.json'), 'utf8'),
      )
      expect(project.workspaces[0].end_step).toBe('sim')
      interface SuiteCase {
        name: string
        status: string
        seed: number
        log: string
        compile_log: string
        failure?: { kind: string }
      }
      const readCases = async (): Promise<SuiteCase[]> =>
        JSON.parse(await readFile(report, 'utf8')).cases
      const cases = await readCases()
      expect(cases.map((c) => c.seed)).toEqual([17, 19, 23, 23, 23])
      expect(cases.map((c) => c.failure?.kind)).toEqual([
        undefined,
        undefined,
        'timeout',
        'pass_pattern_missing',
        'compile',
      ])
      expect(cases.map((c) => c.status)).toEqual([
        'passed',
        'passed',
        'timeout',
        'unverified',
        'tool_error',
      ])
      for (const [index, item] of cases.entries()) {
        const row = rows.nth(index)
        const values = await row.locator('td').allInnerTexts()
        expect(values[0]).toContain(item.name)
        expect(values[1]).toBe(item.status.toUpperCase())
        expect(values[2]).toBe(String(item.seed))
        if (item.failure) expect(values[3]).toBe(item.failure.kind)
        expect(values[4]).toContain('WIDTH=8')
      }
      expect(await page.locator('.sim-run-card code').innerText()).toBe(
        'ecc-fe run --workspace ' + workspace + ' --only sim --force',
      )
      await rows.last().click()
      await page.locator('.console-tab').filter({ hasText: 'Log' }).click()
      await page.locator('.log-select').selectOption(cases[4].compile_log)
      await expect
        .poll(() => page.locator('.console-log-panel .view-lines').innerText())
        .toContain('make:')
      await page.locator('.console-tab').filter({ hasText: 'Problems' }).click()
      const problem = page
        .locator('.problem-row')
        .filter({ hasText: 'missing_dependency' })
        .first()
      await problem.scrollIntoViewIfNeeded()
      await page.screenshot({ path: join(out, 'cases.png') })
      // This deliberately failing suite must still expose the earlier Review results.
      await page
        .locator(
          'nav[aria-label="Frontend flow navigation"] a[href*="/workspace/review"]',
        )
        .click()
      const checks = page.locator('.review-checks')
      await expect
        .poll(() => checks.locator('[data-check]').count(), { timeout: 30000 })
        .toBe(7)
      expect(
        await checks.locator('[data-check="timing"] .outcome').innerText(),
      ).toContain('Not requested')
      const runAll = page.getByRole('button', { name: 'Run all 7', exact: true })
      await expect.poll(() => runAll.isEnabled(), { timeout: 30_000 }).toBe(true)
      const setup = page.getByRole('dialog', { name: 'Review setup' })
      await checks.getByRole('button', { name: 'Configure OpenSTA timing' }).click()
      const timing = setup.locator('#review_timing')
      await timing.waitFor()
      // Verify the final focus after the dialog's own focus management runs.
      await page
        .locator('[role="dialog"].p-dialog-enter-active')
        .waitFor({ state: 'hidden' })
      await expect
        .poll(() => timing.evaluate((el) => el === document.activeElement), {
          timeout: 5_000,
        })
        .toBe(true)
      await page.screenshot({ path: join(out, 'review-timing-focus.png') })
      await setup.getByRole('button', { name: 'Cancel' }).click()
      await setup.waitFor({ state: 'hidden' })
      const settingsPath = join(workspace, 'home', 'parameters.json')
      const original = await readFile(settingsPath, 'utf8')
      await runAll.click()
      const all = setup.getByRole('button', { name: 'Save & run all 7' })
      await all.waitFor()
      expect(await all.isDisabled()).toBe(true)
      expect(await setup.locator('footer').innerText()).toContain('Liberty')
      expect(await setup.locator('footer').innerText()).toContain('SDC')
      await setup.getByRole('button', { name: 'Cancel' }).click()
      await setup.waitFor({ state: 'hidden' })
      expect(await readFile(settingsPath, 'utf8')).toBe(original)
      // Drill down without adding execution steps or changing the run scope.
      const flow = page.locator('aside[aria-label="Frontend flow overview"]')
      const progress = flow.locator('[aria-label="Frontend flow status summary"]')
      const beforeProgress = await progress.innerText()
      await flow.locator('[data-section="timing"]').click()
      await checks.locator('[data-check="timing"] .evidence').waitFor()
      expect(await checks.locator('[data-check]').count()).toBe(1)
      expect(await checks.locator('.outcome').innerText()).toBe('Not requested')
      const runTiming = page.getByRole('button', { name: 'Run Timing', exact: true })
      for (const [mode, name] of [
        ['Light', 'Studio Light'],
        ['Light', 'Blueprint Light'],
        ['Light', 'ECOS Light'],
        ['Light', 'Warm Paper'],
        ['Dark', 'Graphite Dark'],
        ['Dark', 'Midnight Slate'],
        ['Dark', 'ECOS Carbon'],
        ['Dark', 'Warm Charcoal'],
      ] as const) {
        await selectAppearance(page, mode, name)
        await page.keyboard.press('Escape')
        await page.getByRole('button', { name: 'Configure', exact: true }).click()
        const dialog = page.getByRole('dialog', { name: 'Review setup' })
        await dialog.locator('footer button.primary').waitFor()
        // Resolve the preset in Chromium so the test also handles mixed colors.
        const colors = await page.evaluate(() => {
          const sample = document.createElement('span')
          sample.style.backgroundColor = 'var(--accent-action)'
          sample.style.color = 'var(--accent-color)'
          document.body.append(sample)
          const expected = getComputedStyle(sample).backgroundColor
          const accent = getComputedStyle(sample).color
          sample.remove()
          const buttons = document.querySelectorAll(
            '.header-actions .run-btn, .frontend-run-button, [aria-label="Review setup"] footer button.primary',
          )
          return {
            expected,
            accent,
            actual: Array.from(buttons, (b) => getComputedStyle(b).backgroundColor),
          }
        })
        expect(colors.actual).toEqual(Array(3).fill(colors.expected))
        // These presets need bright text on dark surfaces, even with dark button fills.
        if (name === 'ECOS Carbon' || name === 'Warm Charcoal') {
          const selected = flow.locator('[data-section="timing"].selected')
          expect(await selected.evaluate((el) => getComputedStyle(el).color)).toBe(
            colors.accent,
          )
        }
        await dialog.getByRole('button', { name: 'Cancel', exact: true }).click()
        await dialog.waitFor({ state: 'hidden' })
      }
      await runTiming.click()
      // The fixture has no Liberty library. The single check must return its
      // own failure evidence while keeping the full Review available.
      await page.locator('.snapshot-strip').filter({ hasText: 'Single run' }).waitFor()
      expect(await checks.getByRole('alert').innerText()).toContain('Blocked by mapping')
      expect(await checks.locator('.outcome').innerText()).toBe('Skipped')
      await page.getByRole('button', { name: 'View full Review result' }).click()
      await expect
        .poll(() => checks.locator('.outcome').innerText())
        .toBe('Not requested')
      await flow.locator('[aria-controls="sections-prepare"]').click()
      await flow.locator('[data-section="inputs"]').click()
      await page
        .locator('.prepare-card .check-link')
        .filter({ hasText: 'counter.sv' })
        .first()
        .waitFor()
      expect(await page.locator('.prepare-card').count()).toBe(1)
      expect(await progress.innerText()).toBe(beforeProgress)
      await page
        .locator(
          'nav[aria-label="Frontend flow navigation"] a[href*="/workspace/review"]',
        )
        .click()
      await expect
        .poll(() => checks.locator('[data-check]').count(), { timeout: 30000 })
        .toBe(7)
      await checks.locator('[data-check="yosys_precheck"] > summary').click()
      await checks.locator('[data-check="yosys_precheck"] .report summary').click()
      await checks.locator('[data-check="yosys_precheck"] pre').waitFor()
      await page.screenshot({ path: join(out, 'review.png') })
      // Use fixed arguments, never execute shell text read from a report.
      const cli = process.env.ECOS_FE_DEV_ROOT
        ? join(process.env.ECOS_FE_DEV_ROOT, 'bin/ecc-fe')
        : 'ecc-fe'
      await expect(
        promisify(execFile)(
          cli,
          ['run', '--workspace', workspace, '--only', 'sim', '--force'],
          {
            env: { ...process.env, ECOS_FE_TIMEOUT_SIM_CASE: '1' },
            timeout: 150_000,
          },
        ),
      ).rejects.toMatchObject({ code: 1 })
      const replay = await readCases()
      expect(replay).toHaveLength(cases.length)
      for (const [index, original] of cases.entries()) {
        const current = replay[index]
        expect([
          current.name,
          current.seed,
          current.status,
          current.failure?.kind,
        ]).toEqual([
          original.name,
          original.seed,
          original.status,
          original.failure?.kind,
        ])
        expect(current.log).not.toBe(original.log)
        const marker = [
          'PASS width=8 seed=17',
          'PASS width=8 seed=19',
          'did not finish',
          'does not match',
          'missing_dependency',
        ][index]
        for (const item of [original, current]) {
          expect(await readFile(item.log, 'utf8')).toContain(marker)
        }
      }
      // Editing one Review setting must preserve the suite and all its inputs.
      const parameters = join(workspace, 'home', 'parameters.json')
      const before = JSON.parse(await readFile(parameters, 'utf8'))
      await page.getByRole('button', { name: 'Configure', exact: true }).click()
      const advisory = page.getByRole('switch', { name: 'rtl-buddy-cdc' })
      await advisory.waitFor()
      expect(await advisory.isChecked()).toBe(true)
      await advisory.click()
      await page.screenshot({ path: join(out, 'review-setup.png') })
      await page.getByRole('button', { name: 'Save', exact: true }).click()
      await advisory.waitFor({ state: 'hidden' })
      expect(JSON.parse(await readFile(parameters, 'utf8'))).toEqual({
        ...before,
        review_rtl_buddy_cdc: false,
      })
    } catch (error) {
      await page.screenshot({ path: join(out, 'failure.png') })
      console.error(await page.locator('body').innerText())
      throw error
    } finally {
      await launched.close()
    }
  },
  360_000,
)
