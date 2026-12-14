import { readdir } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { expect, it } from 'vitest'
import { fixture } from '../electron/services/engineering-analysis/fixture'
import { launchE2EApp } from './support/launch'
import { registerWorkspaceRoot } from './support/journey'

it('reads only the requested domain in the registered workspace through the built preload', async (ctx) => {
  const { workspacePath, put } = await fixture(ctx)
  await put('19_power_analysis_ecc/feature/power_analysis.step.json', {
    power_summary: { dynamic_uw: 150, leakage_uw: 50 },
  })
  const out = join(dirname(workspacePath), 'isolated-app')
  const { page, close } = await launchE2EApp(out)
  try {
    await registerWorkspaceRoot(page, workspacePath)
    const before = await readdir(workspacePath, { recursive: true })
    const read = (path: string) =>
      page.evaluate(
        (root) =>
          window.ecosDesktop.backendWorkspace.readEngineeringAnalysis({
            workspacePath: root,
            domain: 'power',
          }),
        path,
      )
    const result = await read(workspacePath)
    expect(result.power?.power.totalUw).toBe(200)
    expect(result.timing).toBeUndefined()
    await expect(read(out)).rejects.toThrow(/outside the active window scope/)
    expect(await readdir(workspacePath, { recursive: true })).toEqual(before)
  } finally {
    await close()
  }
})
