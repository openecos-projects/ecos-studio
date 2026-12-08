import { appendFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { it, expect } from 'vitest'
import { RunTelemetryTail, latestStages } from './runTelemetry'

it('reads complete ECC records across appends, skips oversized lines and retains per-step stages', async () => {
  const root = await mkdtemp(join(tmpdir(), 'studio-telemetry-'))
  try {
    const tail = new RunTelemetryTail(root, 'run1')
    expect((await tail.read()).progress).toBeUndefined()
    const log = join(root, 'log')
    await mkdir(log)
    const file = join(log, 'run1.events.jsonl')
    const line = (step: string, event: string, data: object, message = 'running') =>
      JSON.stringify({ schema_version: 1, run_id: 'run1', event, step, message, data })
    const stage = line('drc', 'stage.updated', { name: 'spacing', state: 'Ongoing' })
    const metrics = { iteration: 101, hpwl: 18.25, overflow: 0.03, elapsed_s: 42 }
    const progress = line('place', 'step.progress', metrics, '布局')
    await writeFile(
      file,
      stage +
        '\n' +
        line('lvs', 'stage.updated', { name: 'extract', state: 'Ongoing' }) +
        '\n' +
        'x'.repeat(71000) +
        '\n' +
        progress.slice(0, -3),
    )
    const initial = await tail.read()
    expect(initial.stages.size).toBe(2)
    expect(initial.progress?.step).toBe('lvs')
    await appendFile(file, progress.slice(-3) + '\n')
    expect((await tail.read()).progress).toEqual({
      step: 'place',
      message: '布局',
      metrics,
    })
    await appendFile(
      file,
      line('place', 'step.notice', { code: 'ignored_setting' }, 'Setting ignored') +
        '\n' +
        line('drc', 'step.finished', {
          failure: { kind: 'tool_error', summary: 'failed', hint: 'Check the deck' },
        }) +
        '\n',
    )
    const final = await tail.read()
    expect(final.progress?.message).toBe('Setting ignored')
    expect(final.failure).toEqual({
      code: 'tool_error',
      message: 'failed',
      hint: 'Check the deck',
      step: 'drc',
    })
    expect(await latestStages(root, 'DRC')).toEqual([
      { name: 'spacing', state: 'Ongoing' },
    ])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
