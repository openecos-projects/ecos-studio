import { mkdtemp, mkdir, rename, rm, symlink, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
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
  it('accepts schema 3 with dynamic and unknown step IDs', async () => {
    const root = await writeFlow({
      schema_version: 3,
      steps: [
        {
          name: 'futureIpwPowerStep',
          directory: '03_futureIpwPowerStep_ipw',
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
          directory: '03_futureIpwPowerStep_ipw',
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
          category: 'PNR',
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
      schema_version: 3,
      steps: [
        {
          name: 'Harden',
          directory: '21_harden_ecc',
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
          checklistStatus: 'blocked',
          checklistFailedItems: ['prerequisite:sta'],
          name: 'Harden',
          directory: '21_harden_ecc',
          peakMemory: 0,
          runtime: '',
          state: 'Unstart',
          tool: '',
        },
      ],
    })
  })

  it('reads valid topology metadata alongside step states', async () => {
    const root = await writeFlow({
      schema_version: 3,
      steps: [
        {
          name: 'filler',
          directory: '01_filler_ecc',
          tool: 'ecc',
          category: 'PNR',
          state: 'Success',
        },
        {
          name: 'rcx',
          directory: '02_rcx_ecc',
          tool: 'ecc',
          category: 'CHECKER',
          state: 'Success',
        },
        {
          name: 'sta',
          directory: '03_sta_ecc',
          tool: 'ecc',
          category: 'CHECKER',
          state: 'Ongoing',
        },
        {
          name: 'power_analysis',
          directory: '04_power_analysis_ecc',
          tool: 'ecc',
          category: 'CHECKER',
          state: 'Unstart',
        },
      ],
      topology: {
        schema_version: 1,
        steps: {
          filler: { stage: 1, design_source: null, needs: { routed: null } },
          rcx: { stage: 2, design_source: 'filler', needs: { filled: 'filler' } },
          sta: {
            stage: 3,
            design_source: 'filler',
            needs: { clock_tree: null, filled: 'filler', parasitics: 'rcx' },
          },
          power_analysis: {
            stage: 3,
            design_source: 'filler',
            needs: { clock_tree: null, filled: 'filler', parasitics: 'rcx' },
          },
        },
      },
    })

    const flow = await readWorkspaceFlow(root)
    expect(flow.topologyInvalid).toBeUndefined()
    expect(flow.topology).toEqual({
      schemaVersion: 1,
      steps: {
        filler: { stage: 1, designSource: null, needs: { routed: null } },
        rcx: { stage: 2, designSource: 'filler', needs: { filled: 'filler' } },
        sta: {
          stage: 3,
          designSource: 'filler',
          needs: { clock_tree: null, filled: 'filler', parasitics: 'rcx' },
        },
        power_analysis: {
          stage: 3,
          designSource: 'filler',
          needs: { clock_tree: null, filled: 'filler', parasitics: 'rcx' },
        },
      },
    })
  })

  it.each([
    [
      'unsupported schema version',
      {
        schema_version: 2,
        steps: {
          filler: { stage: 1, design_source: null, needs: {} },
          rcx: { stage: 2, design_source: 'filler', needs: {} },
        },
      },
    ],
    [
      'same-stage upstream reference',
      {
        schema_version: 1,
        steps: {
          filler: { stage: 1, design_source: null, needs: {} },
          rcx: { stage: 1, design_source: 'filler', needs: { filled: 'filler' } },
        },
      },
    ],
    [
      'unknown upstream reference',
      {
        schema_version: 1,
        steps: {
          filler: { stage: 1, design_source: null, needs: {} },
          rcx: { stage: 2, design_source: 'missing', needs: {} },
        },
      },
    ],
    [
      'extra orphan step key',
      {
        schema_version: 1,
        steps: {
          filler: { stage: 1, design_source: null, needs: {} },
          rcx: { stage: 2, design_source: 'filler', needs: {} },
          extra: { stage: 3, design_source: 'rcx', needs: {} },
        },
      },
    ],
  ])(
    'preserves step states and marks topology invalid on %s',
    async (_, invalidTopology) => {
      const root = await writeFlow({
        schema_version: 3,
        steps: [
          {
            name: 'filler',
            directory: '01_filler_ecc',
            tool: 'ecc',
            category: 'PNR',
            state: 'Success',
          },
          {
            name: 'rcx',
            directory: '02_rcx_ecc',
            tool: 'ecc',
            category: 'CHECKER',
            state: 'Ongoing',
          },
        ],
        topology: invalidTopology,
      })

      const flow = await readWorkspaceFlow(root)
      expect(flow.topology).toBeUndefined()
      expect(flow.topologyInvalid).toBe(true)
      expect(flow.steps.map(({ name, state }) => ({ name, state }))).toEqual([
        { name: 'filler', state: 'Success' },
        { name: 'rcx', state: 'Ongoing' },
      ])
    },
  )

  it('rejects missing and unsupported schema versions', async () => {
    const missing = await writeFlow({ steps: [] })
    const future = await writeFlow({ schema_version: 4, steps: [] })
    await expect(readWorkspaceFlow(missing)).rejects.toThrow('Workspace flow is invalid')
    await expect(readWorkspaceFlow(future)).rejects.toThrow('Workspace flow is invalid')
  })

  it('rejects malformed numeric facts without fixing them in the GUI', async () => {
    const root = await writeFlow({
      schema_version: 3,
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
    const root = await writeFlow({ schema_version: 3, steps: [] })
    const flowPath = join(root, 'home', 'flow.json')
    const replacement = JSON.stringify({
      schema_version: 3,
      steps: [
        { name: 'routing', directory: '10_routing_ecc', state: 'Ongoing', tool: 'ecc' },
      ],
    })
    // Simulate the ECC publish (temp file + rename) landing between the
    // unlink and the read's retry window.
    await unlink(flowPath)
    const publish = (async () => {
      await new Promise((resolve) => setTimeout(resolve, 30))
      const temporary = join(root, 'home', 'flow.json.tmp')
      await writeFile(temporary, replacement)
      await rename(temporary, flowPath)
    })()

    await expect(readWorkspaceFlow(root)).resolves.toEqual({
      steps: [
        {
          name: 'routing',
          directory: '10_routing_ecc',
          peakMemory: 0,
          runtime: '',
          state: 'Ongoing',
          tool: 'ecc',
        },
      ],
    })
    await publish
  })

  it('gives up with ENOENT when the flow file stays missing', async () => {
    const root = await writeFlow({ schema_version: 3, steps: [] })
    await rm(join(root, 'home', 'flow.json'))
    await expect(readWorkspaceFlow(root)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('does not follow a flow file symlink while opening it', async () => {
    const root = await writeFlow({ schema_version: 3, steps: [] })
    const outside = await writeFlow({
      schema_version: 3,
      steps: [{ name: 'outside', state: 'Success' }],
    })
    await rm(join(root, 'home', 'flow.json'))
    await symlink(join(outside, 'home', 'flow.json'), join(root, 'home', 'flow.json'))

    await expect(readWorkspaceFlow(root)).rejects.toMatchObject({ code: 'ELOOP' })
  })
})
