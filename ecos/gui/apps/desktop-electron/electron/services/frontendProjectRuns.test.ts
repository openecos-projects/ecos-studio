import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { it, expect } from 'vitest'
import { frontendProjectRuns, reviewHistory } from './frontendProjectRuns'

it('distinguishes CLI projects, saved runs and direct workspaces without following links', async () => {
  const root = await mkdtemp(join(tmpdir(), 'frontend project-'))
  try {
    await writeFile(join(root, 'ecc-fe.toml'), '')
    await mkdir(join(root, '.ecc-fe', 'template'), { recursive: true })
    expect(await frontendProjectRuns(root)).toEqual([])
    const run = join(root, 'runs', 'sample')
    await mkdir(join(run, 'home'), { recursive: true })
    for (const file of ['flow', 'parameters'])
      await writeFile(join(run, 'home', file + '.json'), '{}')
    await symlink(run, join(root, 'runs', 'link'), 'dir')
    expect(await frontendProjectRuns(root)).toEqual([run])
    await mkdir(join(root, 'home'))
    expect(await frontendProjectRuns(root)).toBeNull()
    const folder = join(run, 'review.timing-123_', 'review_fe', 'report')
    await mkdir(folder, { recursive: true })
    const path = join(folder, 'selected_review.json')
    await writeFile(path, '{}')
    await mkdir(join(run, 'review.timing-other'))
    await symlink(
      join(folder, '..'),
      join(run, 'review.timing-other', 'review_fe'),
      'dir',
    )
    expect(await reviewHistory(run)).toEqual([
      { step: 'review.timing', path, modified: expect.any(Number) },
    ])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
