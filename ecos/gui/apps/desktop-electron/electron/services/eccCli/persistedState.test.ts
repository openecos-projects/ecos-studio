import { mkdtemp, mkdir, rename, rm, symlink, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { readWorkspaceFlow } from './persistedState'

const roots: string[] = []

afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { force: true, recursive: true })),
  )
})

async function writeFlow(value: unknown): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'ecc-cli-flow-'))
  roots.push(root)
  await mkdir(join(root, 'home'))
  await writeFile(join(root, 'home', 'flow.json'), JSON.stringify(value))
  return root
}

describe('readWorkspaceFlow', () => {
  it('reads failures and notices from the flow ledger', async () => {
    const failure = {
      kind: 'input_error',
      code: 'step.input_missing',
      summary: 'Missing file',
      message: 'No RTL',
      facts: { file: 'rtl.v' },
    }
    const notices = [{ code: 'ignored', message: 'Ignored parameter', level: 'warning' }]
    const root = await writeFlow({
      schema_version: 1,
      steps: [{ name: 'synthesis', state: 'Failed', failure, notices }],
    })
    expect((await readWorkspaceFlow(root)).steps[0]).toMatchObject({ failure, notices })
  })
  it('retains indexed directories from the current ledger', async () => {
    const root = await writeFlow({
      schema_version: 3,
      steps: [
        {
          name: 'lec@synthesis',
          state: 'Success',
          directory: '02_lec@synthesis_kepler_formal',
        },
      ],
    })
    await expect(readWorkspaceFlow(root)).resolves.toMatchObject({
      steps: [{ directory: '02_lec@synthesis_kepler_formal' }],
    })
  })

  it.each([undefined, '..', '../outside', 'sub\\outside'])(
    'rejects invalid schema 3 directory %s',
    async (directory) => {
      const root = await writeFlow({
        schema_version: 3,
        steps: [{ name: 'sta', state: 'Success', directory }],
      })
      await expect(readWorkspaceFlow(root)).rejects.toThrow(
        'Workspace flow step is invalid',
      )
    },
  )

  it('accepts schema 1 with dynamic and unknown step IDs', async () => {
    const root = await writeFlow({
      schema_version: 1,
      steps: [
        {
          name: 'futureIpwPowerStep',
          tool: 'ipw',
          state: 'Ongoing',
          runtime: '00:00:03',
          'peak memory (mb)': 42.5,
        },
      ],
    })
    await expect(readWorkspaceFlow(root)).resolves.toEqual({
      steps: [
        {
          name: 'futureIpwPowerStep',
          peakMemory: 42.5,
          runtime: '00:00:03',
          state: 'Ongoing',
          tool: 'ipw',
        },
      ],
    })
  })

  it('accepts ECC schema 3 and ignores step metadata beyond the flow projection', async () => {
    const root = await writeFlow({
      schema_version: 3,
      steps: [
        {
          name: 'placement',
          tool: 'dreamplace',
          category: 'PNR',
          directory: '06_placement_dreamplace',
          state: 'Ongoing',
          runtime: '',
          'peak memory (mb)': 0,
          info: {},
          resource_observation: { status: 'available' },
        },
      ],
    })

    await expect(readWorkspaceFlow(root)).resolves.toEqual({
      steps: [
        {
          name: 'placement',
          directory: '06_placement_dreamplace',
          peakMemory: 0,
          runtime: '',
          state: 'Ongoing',
          tool: 'dreamplace',
        },
      ],
    })
  })

  it('retains checklist blocks that stop a required flow step', async () => {
    const root = await writeFlow({
      schema_version: 1,
      steps: [
        {
          name: 'Harden',
          state: 'Unstart',
          checklist_status: {
            status: 'blocked',
            blocked: true,
            failed_items: ['prerequisite:sta'],
          },
        },
      ],
    })
    await expect(readWorkspaceFlow(root)).resolves.toEqual({
      steps: [
        {
          checklistBlocked: true,
          checklistFailedItems: ['prerequisite:sta'],
          name: 'Harden',
          peakMemory: 0,
          runtime: '',
          state: 'Unstart',
          tool: '',
        },
      ],
    })
  })

  it('rejects missing and unsupported schema versions', async () => {
    const missing = await writeFlow({ steps: [] })
    const future = await writeFlow({ schema_version: 2, steps: [] })
    await expect(readWorkspaceFlow(missing)).rejects.toThrow('Workspace flow is invalid')
    await expect(readWorkspaceFlow(future)).rejects.toThrow('Workspace flow is invalid')
  })

  it('rejects malformed numeric facts without fixing them in the GUI', async () => {
    const root = await writeFlow({
      schema_version: 1,
      steps: [
        {
          name: 'route',
          state: 'Success',
          'peak memory (mb)': Number.NaN,
        },
      ],
    })
    await expect(readWorkspaceFlow(root)).rejects.toThrow(
      'Workspace flow step is invalid',
    )
  })

  it('retries across an atomic flow.json replacement racing the read', async () => {
    const root = await writeFlow({ schema_version: 1, steps: [] })
    const flowPath = join(root, 'home', 'flow.json')
    const replacement = JSON.stringify({
      schema_version: 1,
      steps: [{ name: 'route', state: 'Ongoing', tool: 'ecc' }],
    })
    // Simulate the ECC publish (temp file + rename) landing deterministically
    // between the initial ENOENT and the read's scheduled retry.
    vi.useFakeTimers({ toFake: ['setTimeout'] })
    try {
      await unlink(flowPath)
      const pendingRead = readWorkspaceFlow(root)
      while (vi.getTimerCount() === 0) {
        await new Promise<void>((resolve) => setImmediate(resolve))
      }
      const temporary = join(root, 'home', 'flow.json.tmp')
      await writeFile(temporary, replacement)
      await rename(temporary, flowPath)
      await vi.advanceTimersByTimeAsync(75)

      await expect(pendingRead).resolves.toEqual({
        steps: [
          { name: 'route', peakMemory: 0, runtime: '', state: 'Ongoing', tool: 'ecc' },
        ],
      })
    } finally {
      vi.useRealTimers()
    }
  })

  it('gives up with ENOENT when the flow file stays missing', async () => {
    const root = await writeFlow({ schema_version: 1, steps: [] })
    await rm(join(root, 'home', 'flow.json'))
    await expect(readWorkspaceFlow(root)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('does not follow a flow file symlink while opening it', async () => {
    const root = await writeFlow({ schema_version: 1, steps: [] })
    const outside = await writeFlow({
      schema_version: 1,
      steps: [{ name: 'outside', state: 'Success' }],
    })
    await rm(join(root, 'home', 'flow.json'))
    await symlink(join(outside, 'home', 'flow.json'), join(root, 'home', 'flow.json'))

    await expect(readWorkspaceFlow(root)).rejects.toMatchObject({ code: 'ELOOP' })
  })
})
