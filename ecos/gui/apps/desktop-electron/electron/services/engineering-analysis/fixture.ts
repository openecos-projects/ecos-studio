import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import type { EngineeringAnalysisDomain } from '@ecos-studio/shared'
import type { TestContext } from 'vitest'
import { readEngineeringAnalysis } from './engineeringAnalysisService'

export async function fixture({ onTestFinished }: TestContext) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'engineering-analysis-')))
  const workspacePath = join(root, 'workspace')
  await mkdir(workspacePath)
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  async function put(relative: string, value: unknown) {
    const path = join(workspacePath, relative)
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, typeof value === 'string' ? value : JSON.stringify(value))
    return path
  }
  return {
    workspacePath,
    put,
    read: (domain?: EngineeringAnalysisDomain) =>
      readEngineeringAnalysis({ workspacePath, domain }, workspacePath),
  }
}
