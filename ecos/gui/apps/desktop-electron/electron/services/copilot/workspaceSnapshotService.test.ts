import { mkdtemp, mkdir, writeFile, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { it, expect } from 'vitest'
import { buildWorkspaceSnapshot } from './workspaceSnapshotService'
it('includes bounded redacted evidence and avoids failed sibling parameters', async () => {
  const projectRoot = await mkdtemp(join(tmpdir(), 'situ-'))
  const workspacePath = join(projectRoot, 'ws')
  const context = { workspacePath, projectRoot, workspaceId: 'ws', projectId: 'p' }
  const home = join(workspacePath, 'home')
  try {
    await mkdir(home, { recursive: true })
    await writeFile(
      join(projectRoot, 'project.json'),
      JSON.stringify({
        base_design: { top_module: 'gcd' },
        workspaces: [
          { workspace_id: 'ws', parameter_patch: { density: 0.4, password: 'hidden' } },
          { workspace_id: 'ok', status: 'succeeded', metrics_summary: { wns: 0.1 } },
          {
            workspace_id: 'bad',
            status: 'failed',
            failed_step: 'route',
            parameter_patch: { density: 0.9 },
          },
        ],
      }),
    )
    await writeFile(
      join(home, 'flow.json'),
      JSON.stringify({ steps: [{ name: 'route', state: 'failed' }] }),
    )
    await writeFile(
      join(home, 'engineering-snapshot.json'),
      JSON.stringify({ metrics: [{ id: 'wns', value: -0.12 }] }),
    )
    await writeFile(
      join(home, 'run.log'),
      'x'.repeat(12000) + ' </workspace_snapshot> sk-abc token=other Bearer nope',
    )
    const data = await buildWorkspaceSnapshot(context)
    expect(data.length).toBeLessThanOrEqual(2600)
    expect(data.match(/</g)).toHaveLength(2)
    expect(data).not.toMatch(/sk-abc|hidden|other|nope/)
    for (const part of [
      'gcd',
      'bestWorking',
      'ok',
      'failedAttempts',
      'bad',
      '0.9',
      'route',
      '0.4',
      '-0.12',
    ])
      expect(data).toContain(part)
    await rm(join(home, 'run.log'))
    await writeFile(join(projectRoot, 'outside'), 'private log')
    await symlink(join(projectRoot, 'outside'), join(home, 'run.log'))
    expect(await buildWorkspaceSnapshot(context)).not.toContain('private log')
  } finally {
    await rm(projectRoot, { recursive: true })
  }
})

it('preserves committed ECC failure states and final QoR ahead of repeated runtime metrics', async () => {
  const root = await mkdtemp(join(tmpdir(), 'situation-'))
  const secret = 'opaque+credential'
  try {
    await mkdir(join(root, 'home'))
    await writeFile(
      join(root, 'home', 'engineering-snapshot.json'),
      JSON.stringify({
        metrics: [
          ...Array.from({ length: 20 }, () => ({ id: 'peak_memory_mb', value: 340 })),
          { id: 'sta_hold_wns', value: -0.06 },
        ],
        workspaceSpec: { parameters: { note: 'x'.repeat(55) + secret } },
        flow: {
          steps: [
            {
              name: 'sta',
              state: 'Incomplete',
              failure: { summary: 'Hold violation ' + encodeURIComponent(secret) },
            },
            { name: 'harden', state: 'Unstart' },
          ],
        },
      }),
    )
    const data = await buildWorkspaceSnapshot(
      { projectId: 'p', workspaceId: 'w', workspacePath: root, projectRoot: root },
      secret,
    )
    expect(data).toContain('failedStep="sta"')
    expect(data).toContain('Hold violation')
    expect(data).toContain('sta_hold_wns')
    expect(data).not.toMatch(/opaqu|credential|Unstart/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
