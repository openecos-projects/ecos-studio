import { createHash } from 'node:crypto'
import {
  mkdtemp,
  mkdir,
  readFile,
  readdir,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { DesktopAgentWorkspaceRerunContract } from '@ecos-studio/shared'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { executeWorkspaceRerun, prepareWorkspaceRerun } from './workspaceRerun'

const temporaryRoots: string[] = []

afterEach(async () => {
  await Promise.all(
    temporaryRoots.splice(0).map((path) => rm(path, { force: true, recursive: true })),
  )
})

async function writeSourceWorkspace(): Promise<{
  artifact: Buffer
  flow: string
  root: string
  source: string
}> {
  const root = await mkdtemp(join(tmpdir(), 'ecos-workspace-rerun-'))
  temporaryRoots.push(root)
  const source = join(root, 'gcd')
  const flow = JSON.stringify({
    steps: [
      { name: 'place', state: 'Success', tool: 'dreamplace' },
      { name: 'CTS', state: 'Success', tool: 'ecc' },
      { name: 'legalization', state: 'Success', tool: 'dreamplace' },
    ],
  })
  const artifact = Buffer.from('place-def')
  await mkdir(join(source, 'home'), { recursive: true })
  await mkdir(join(source, 'config'), { recursive: true })
  await mkdir(join(source, 'place_dreamplace', 'output'), { recursive: true })
  await mkdir(join(source, 'CTS_ecc', 'output'), { recursive: true })
  await mkdir(join(source, 'legalization_dreamplace', 'output'), { recursive: true })
  await writeFile(join(source, 'home', 'flow.json'), flow)
  await writeFile(join(source, 'home', 'parameters.json'), '{"Target density":0.45}\n')
  await writeFile(
    join(source, 'config', 'dreamplace_ecc.json'),
    '{"density_weight":0.01}\n',
  )
  await writeFile(
    join(source, 'place_dreamplace', 'output', 'gcd_place.def.gz'),
    artifact,
  )
  await writeFile(join(source, 'CTS_ecc', 'output', 'gcd_CTS.def.gz'), 'stale')
  await writeFile(
    join(source, 'legalization_dreamplace', 'output', 'gcd_legalization.def.gz'),
    'stale',
  )
  for (const directory of ['place_dreamplace', 'CTS_ecc', 'legalization_dreamplace']) {
    await writeFile(join(source, directory, 'subflow.json'), '{"state":"Success"}\n')
  }
  return { artifact, flow, root, source }
}

function sha256(value: string | Uint8Array): string {
  return createHash('sha256').update(value).digest('hex')
}

function contractFor(
  source: string,
  flow: string,
  artifact: Buffer,
): DesktopAgentWorkspaceRerunContract {
  return {
    design_id: 'gcd',
    end_step: 'place',
    execution_scope: 'single_step',
    parameter_patch: [{ knob_id: 'place.target_density', value: 0.55 }],
    requires_gui_review: true,
    rerun_id: 'gcd_rerun_place',
    schema_version: 'flow-agent.workspace_rerun_contract.v1',
    source_stage_artifact: 'place_dreamplace/output/gcd_place.def.gz',
    source_flow_json_sha256: sha256(flow),
    source_stage_artifact_sha256: sha256(artifact),
    source_workspace: source,
    target_step: 'place',
    target_workspace: `${source}_rerun_place`,
    step_configurations: [],
    workspace_parameters: { target_density: 0.55 },
  }
}

async function ctsRerunContract(): Promise<DesktopAgentWorkspaceRerunContract> {
  const { source, flow, artifact } = await writeSourceWorkspace()
  return {
    ...contractFor(source, flow, artifact),
    target_step: 'CTS',
    end_step: 'CTS',
    rerun_id: 'gcd_rerun_cts',
    target_workspace: `${source}_rerun_cts`,
    source_stage_artifact: 'CTS_ecc/output/gcd_CTS.def.gz',
    source_stage_artifact_sha256: sha256('stale'),
    parameter_patch: [],
    workspace_parameters: {},
  }
}

describe('prepareWorkspaceRerun', () => {
  it('accepts the supported CTS knobs and preserves their patch value types', async () => {
    const contract = await ctsRerunContract()
    contract.parameter_patch = [
      { knob_id: 'cts.skew_bound', value: 1 },
      { knob_id: 'cts.max_buf_tran', value: 0.12 },
      { knob_id: 'cts.root_input_slew', value: 0.05 },
      { knob_id: 'cts.max_sink_tran', value: 0.15 },
      { knob_id: 'cts.max_cap', value: 0.2 },
      { knob_id: 'cts.wire_width', value: 0.08 },
      { knob_id: 'cts.max_fanout', value: 200 },
      { knob_id: 'cts.routing_layer', value: [2, 4] },
      { knob_id: 'cts.buffer_type', value: ['BUF_X1', 'BUF_X2'] },
    ]

    await expect(prepareWorkspaceRerun(contract)).resolves.toEqual({
      directory: contract.target_workspace,
    })
    const persisted = JSON.parse(
      await readFile(
        join(
          contract.target_workspace,
          'home',
          'flow_agent_workspace_rerun_contract.v1.json',
        ),
        'utf8',
      ),
    )
    expect(persisted.parameter_patch).toEqual(contract.parameter_patch)
  })

  it.each([
    ['cts.wirelength_unit_um', 0.5],
    ['cts.wirelength_iterations', 4],
    ['cts.slew_steps', 4],
    ['cts.cap_steps', 4],
    ['cts.char_buf_redundancy_pct', 0.1],
    ['cts.force_branch_buffer', true],
    ['cts.htree_depth_explore_window', 2],
    ['cts.htree_topology_tolerance', 0.1],
    ['cts.enable_analytical_htree', true],
    ['cts.enable_sink_clustering', true],
  ])('rejects the retired CTS knob %s before staging', async (knob_id, value) => {
    const contract = await ctsRerunContract()
    contract.parameter_patch = [{ knob_id, value }]

    await expect(prepareWorkspaceRerun(contract)).rejects.toThrow(
      'Workspace rerun contract is invalid.',
    )
    await expect(readdir(contract.target_workspace)).rejects.toMatchObject({
      code: 'ENOENT',
    })
  })

  it.each([
    ['cts.skew_bound', -0.01],
    ['cts.skew_bound', 1.01],
    ['cts.max_fanout', 201],
    ['cts.max_fanout', 0],
    ['cts.max_fanout', 1.5],
    ['cts.wire_width', '0.08'],
    ['cts.routing_layer', ['MET2']],
    ['cts.buffer_type', [2]],
  ])('rejects %s with invalid value %j', async (knob_id, value) => {
    const contract = await ctsRerunContract()
    contract.parameter_patch = [{ knob_id, value }]

    await expect(prepareWorkspaceRerun(contract)).rejects.toThrow(
      'Workspace rerun contract is invalid.',
    )
  })

  it('creates the target workspace and persists the frozen rerun contract', async () => {
    const { artifact, flow, source } = await writeSourceWorkspace()
    const contract = contractFor(source, flow, artifact)

    await expect(prepareWorkspaceRerun(contract)).resolves.toEqual({
      directory: contract.target_workspace,
    })

    await expect(
      readFile(`${contract.target_workspace}/home/flow.json`, 'utf8'),
    ).resolves.toContain('"state": "Unstart"')
    await expect(
      readFile(
        `${contract.target_workspace}/home/flow_agent_workspace_rerun_contract.v1.json`,
        'utf8',
      ),
    ).resolves.toContain(contract.rerun_id)
    await expect(
      readFile(`${contract.target_workspace}/home/parameters.json`, 'utf8'),
    ).resolves.toContain('0.45')
  })

  it('accepts a numbered isolated rerun target', async () => {
    const { artifact, flow, source } = await writeSourceWorkspace()
    const contract = contractFor(source, flow, artifact)
    contract.target_workspace = `${contract.target_workspace}_0001`
    contract.rerun_id = 'gcd_rerun_place_0001'

    await expect(prepareWorkspaceRerun(contract)).resolves.toEqual({
      directory: contract.target_workspace,
    })
  })

  it('empties the target and downstream steps without restoring FixFanout', async () => {
    const { artifact, flow, source } = await writeSourceWorkspace()
    const contract = contractFor(source, flow, artifact)

    await prepareWorkspaceRerun(contract)

    await expect(
      readdir(`${contract.target_workspace}/place_dreamplace`),
    ).resolves.toEqual([])
    await expect(readdir(`${contract.target_workspace}/CTS_ecc`)).resolves.toEqual([])
    await expect(
      readdir(`${contract.target_workspace}/legalization_dreamplace`),
    ).resolves.toEqual([])

    const targetFlow = JSON.parse(
      await readFile(`${contract.target_workspace}/home/flow.json`, 'utf8'),
    ) as { steps: Array<{ name: string; state: string; runtime?: string }> }
    expect(targetFlow.steps).toEqual([
      { name: 'place', state: 'Unstart', tool: 'dreamplace', runtime: '' },
      { name: 'CTS', state: 'Unstart', tool: 'ecc', runtime: '' },
      { name: 'legalization', state: 'Unstart', tool: 'dreamplace', runtime: '' },
    ])
  })

  it('removes legacy home files and prunes the independent checklist', async () => {
    const { artifact, flow, source } = await writeSourceWorkspace()
    await writeFile(join(source, 'home', 'home.json'), '{legacy')
    await writeFile(join(source, 'home', 'home.json.lock'), 'locked')
    await writeFile(
      join(source, 'home', 'engineering-snapshot.json'),
      '{"schemaVersion":2,"workspaceId":"source"}',
    )
    await writeFile(
      join(source, 'home', 'pdk.json'),
      JSON.stringify({ root: `${source}/pdk` }),
    )
    await writeFile(
      join(source, 'home', 'checklist.json'),
      `${JSON.stringify(
        {
          schema_version: 3,
          kind: 'signoff_checklist',
          status: 'blocked',
          summary: { passed: 1, blocked: 2, attention: 0, unavailable: 0 },
          checklist: [
            {
              id: 'artifact.fixFanout',
              step: 'fixFanout',
              state: 'pass',
              blocked: false,
            },
            {
              id: 'quality.place',
              step: 'place',
              state: 'failed',
              blocked: true,
            },
            {
              id: 'quality.drc.clean',
              step: 'drc',
              state: 'failed',
              blocked: true,
            },
          ],
        },
        null,
        4,
      )}\n`,
    )
    const contract = contractFor(source, flow, artifact)

    await prepareWorkspaceRerun(contract)

    await expect(
      readFile(`${contract.target_workspace}/home/home.json`, 'utf8'),
    ).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(
      readFile(`${contract.target_workspace}/home/home.json.lock`, 'utf8'),
    ).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(
      readFile(`${contract.target_workspace}/home/engineering-snapshot.json`, 'utf8'),
    ).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(
      readFile(join(source, 'home', 'engineering-snapshot.json'), 'utf8'),
    ).resolves.toBe('{"schemaVersion":2,"workspaceId":"source"}')
    await expect(readFile(join(source, 'home', 'home.json'), 'utf8')).resolves.toBe(
      '{legacy',
    )
    await expect(readFile(join(source, 'home', 'home.json.lock'), 'utf8')).resolves.toBe(
      'locked',
    )
    await expect(
      readFile(`${contract.target_workspace}/home/pdk.json`, 'utf8'),
    ).resolves.toContain(`${contract.target_workspace}/pdk`)
    await expect(readFile(join(source, 'home', 'pdk.json'), 'utf8')).resolves.toContain(
      `${source}/pdk`,
    )

    const checklist = JSON.parse(
      await readFile(`${contract.target_workspace}/home/checklist.json`, 'utf8'),
    ) as {
      status: string
      summary: { passed: number; blocked: number }
      checklist: Array<{ step: string }>
    }
    expect(checklist.checklist).toEqual([])
    expect(checklist.summary).toEqual({
      passed: 0,
      blocked: 0,
      attention: 0,
      unavailable: 0,
    })
    expect(checklist.status).toBe('ready')

    const contractText = await readFile(
      `${contract.target_workspace}/home/flow_agent_workspace_rerun_contract.v1.json`,
      'utf8',
    )
    expect(contractText).toContain(source)
    expect(contractText).not.toContain(
      `"source_workspace": "${contract.target_workspace}"`,
    )
  })

  it('unlinks a legacy home symlink without touching its target', async () => {
    const { artifact, flow, root, source } = await writeSourceWorkspace()
    const outside = join(root, 'outside-legacy-home.json')
    await writeFile(outside, 'outside')
    await symlink(outside, join(source, 'home', 'home.json'))
    const contract = contractFor(source, flow, artifact)

    await prepareWorkspaceRerun(contract)

    await expect(
      readFile(`${contract.target_workspace}/home/home.json`, 'utf8'),
    ).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(readFile(outside, 'utf8')).resolves.toBe('outside')
    await expect(readFile(join(source, 'home', 'home.json'), 'utf8')).resolves.toBe(
      'outside',
    )
  })

  it('rejects a legacy home path that is not a file or symlink', async () => {
    const { artifact, flow, source } = await writeSourceWorkspace()
    await mkdir(join(source, 'home', 'home.json'))
    const contract = contractFor(source, flow, artifact)

    await expect(prepareWorkspaceRerun(contract)).rejects.toThrow(
      'legacy home file is invalid: home.json',
    )
    await expect(
      readFile(`${contract.target_workspace}/home/flow.json`, 'utf8'),
    ).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('executes the frozen contract through acknowledged ECC runtime operations', async () => {
    const { artifact, flow, source } = await writeSourceWorkspace()
    const contract = contractFor(source, flow, artifact)
    const runtime = {
      startFlowOperation: vi.fn().mockResolvedValue({ operationId: 'operation-flow' }),
      startStepOperation: vi.fn().mockResolvedValue({ operationId: 'operation-place' }),
      updateWorkspaceConfiguration: vi.fn().mockResolvedValue({ workspaceRevision: 2 }),
      updateWorkspaceStepConfiguration: vi
        .fn()
        .mockResolvedValue({ workspaceRevision: 3 }),
      waitForOperation: vi.fn().mockResolvedValue({ error: null, state: 'succeeded' }),
    }

    await executeWorkspaceRerun(contract, runtime, 'target-gui-handle', 1)

    expect(runtime.updateWorkspaceConfiguration).toHaveBeenCalledWith(
      expect.objectContaining({
        configuration: {
          design: {},
          parameters: { target_density: 0.55 },
          pdk: {},
        },
        expectedWorkspaceRevision: 1,
        workspaceHandle: 'target-gui-handle',
      }),
    )
    expect(runtime.startStepOperation).toHaveBeenCalledWith(
      expect.objectContaining({
        rerun: false,
        step: 'place',
        workspaceHandle: 'target-gui-handle',
      }),
    )
    expect(runtime.waitForOperation).toHaveBeenCalledWith({
      operationId: 'operation-place',
      workspaceHandle: 'target-gui-handle',
    })
  })

  it('does not materialize parameters while preparing the isolated workspace', async () => {
    const { artifact, flow, source } = await writeSourceWorkspace()
    const contract = contractFor(source, flow, artifact)
    contract.parameter_patch = [{ knob_id: 'place.density_weight', value: 0.1 }]
    contract.workspace_parameters = { 'place.density_weight': 0.1 }
    contract.step_configurations = []

    await prepareWorkspaceRerun(contract)

    await expect(
      readFile(`${contract.target_workspace}/config/dreamplace_ecc.json`, 'utf8'),
    ).resolves.toContain('0.01')
  })

  it('updates parameters atomically and executes every full-flow step in order', async () => {
    const { artifact, flow, source } = await writeSourceWorkspace()
    const contract = contractFor(source, flow, artifact)
    contract.end_step = 'Harden'
    contract.execution_scope = 'full_flow'
    contract.parameter_patch = [{ knob_id: 'place.density_weight', value: 0.1 }]
    contract.workspace_parameters = { 'place.density_weight': 0.1 }
    contract.step_configurations = []
    const runtime = {
      startFlowOperation: vi.fn().mockResolvedValue({ operationId: 'operation-flow' }),
      startStepOperation: vi
        .fn()
        .mockImplementation(async (request: { step: string }) => ({
          operationId: `operation-${request.step}`,
        })),
      updateWorkspaceConfiguration: vi.fn().mockResolvedValue({ workspaceRevision: 2 }),
      waitForOperation: vi.fn().mockResolvedValue({ error: null, state: 'succeeded' }),
    }

    await executeWorkspaceRerun(contract, runtime, 'target-gui-handle', 1)

    expect(runtime.updateWorkspaceConfiguration).toHaveBeenCalledWith(
      expect.objectContaining({
        configuration: {
          design: {},
          parameters: { 'place.density_weight': 0.1 },
          pdk: {},
        },
        expectedWorkspaceRevision: 1,
      }),
    )
    expect(runtime.startStepOperation).not.toHaveBeenCalled()
    expect(runtime.startFlowOperation).toHaveBeenCalledWith({
      expectedWorkspaceRevision: 2,
      idempotencyKey: expect.any(String),
      rerun: false,
      workspaceHandle: 'target-gui-handle',
    })
    expect(runtime.waitForOperation).toHaveBeenCalledWith({
      operationId: 'operation-flow',
      workspaceHandle: 'target-gui-handle',
    })
  })

  it('rejects a nonempty patch without domain updates', async () => {
    const { artifact, flow, source } = await writeSourceWorkspace()
    const contract = contractFor(source, flow, artifact)
    contract.workspace_parameters = null as never

    await expect(prepareWorkspaceRerun(contract)).rejects.toThrow(
      'Workspace rerun contract is invalid',
    )
  })

  it('rejects unsafe Step Option keys', async () => {
    const { artifact, flow, source } = await writeSourceWorkspace()
    const contract = contractFor(source, flow, artifact)
    contract.workspace_parameters = {}
    contract.step_configurations = [
      { step_id: 'place', options: JSON.parse('{"__proto__": {"polluted": true}}') },
    ]

    await expect(prepareWorkspaceRerun(contract)).rejects.toThrow(
      'Workspace rerun contract is invalid',
    )
  })

  it('fails closed before copying when the frozen source evidence is stale', async () => {
    const { artifact, flow, source } = await writeSourceWorkspace()
    const contract = contractFor(source, flow, artifact)
    contract.source_flow_json_sha256 = '0'.repeat(64)
    await expect(prepareWorkspaceRerun(contract)).rejects.toThrow('evidence is stale')
    await expect(
      readFile(`${contract.target_workspace}/home/flow.json`, 'utf8'),
    ).rejects.toMatchObject({
      code: 'ENOENT',
    })
  })

  it('rejects evidence that is not the completed target-stage artifact', async () => {
    const { artifact, flow, source } = await writeSourceWorkspace()
    const contract = contractFor(source, flow, artifact)
    contract.source_stage_artifact = 'home/flow.json'
    contract.source_stage_artifact_sha256 = sha256(flow)

    await expect(prepareWorkspaceRerun(contract)).rejects.toThrow(
      'does not match the completed stage',
    )
  })

  it('rejects a full-flow end step that is not the flow terminus', async () => {
    const { artifact, flow, source } = await writeSourceWorkspace()
    const contract = {
      ...contractFor(source, flow, artifact),
      end_step: 'CTS',
      execution_scope: 'full_flow' as const,
    }

    await expect(prepareWorkspaceRerun(contract)).rejects.toThrow(
      'full-flow end step must be the flow terminus',
    )
  })

  it('extends a short source flow to the flow terminus for full_flow', async () => {
    const { artifact, flow, source } = await writeSourceWorkspace()
    const contract = {
      ...contractFor(source, flow, artifact),
      end_step: 'Harden',
      execution_scope: 'full_flow' as const,
    }

    await prepareWorkspaceRerun(contract)

    const targetFlow = JSON.parse(
      await readFile(`${contract.target_workspace}/home/flow.json`, 'utf8'),
    ) as { steps: Array<{ name: string; state: string }> }
    expect(targetFlow.steps.map((step) => step.name)).toEqual([
      'place',
      'CTS',
      'legalization',
      'Timing optimization',
      'route',
      'filler',
      'lvs',
      'drc',
      'antennaCheck',
      'postRouteLec',
      'RCX',
      'sta',
      'powerAnalysis',
      'emir',
      'Harden',
    ])
    expect(targetFlow.steps.find((step) => step.name === 'place')?.state).toBe('Unstart')
    expect(targetFlow.steps.find((step) => step.name === 'Harden')?.state).toBe('Unstart')
  })

  it('reorders only the isolated full-flow target of a legacy workspace', async () => {
    const { artifact, flow, source } = await writeSourceWorkspace()
    const sourceFlow = JSON.parse(flow) as {
      steps: Array<{ name: string; state: string; tool: string }>
    }
    sourceFlow.steps.push(
      ...[
        'route',
        'filler',
        'RCX',
        'sta',
        'powerAnalysis',
        'lvs',
        'postRouteLec',
        'drc',
        'Harden',
      ].map((name) => ({
        name,
        state: 'Success',
        tool: name === 'postRouteLec' ? 'yosys_lec' : 'ecc',
      })),
    )
    const legacyFlow = JSON.stringify(sourceFlow)
    await writeFile(join(source, 'home', 'flow.json'), legacyFlow)
    const contract = {
      ...contractFor(source, legacyFlow, artifact),
      end_step: 'Harden',
      execution_scope: 'full_flow' as const,
    }

    await prepareWorkspaceRerun(contract)

    const targetFlow = JSON.parse(
      await readFile(join(contract.target_workspace, 'home', 'flow.json'), 'utf8'),
    ) as { steps: Array<{ name: string }> }
    const names = targetFlow.steps.map((step) => step.name)
    expect(names.slice(names.indexOf('route'))).toEqual([
      'route',
      'filler',
      'lvs',
      'drc',
      'antennaCheck',
      'postRouteLec',
      'RCX',
      'sta',
      'powerAnalysis',
      'emir',
      'Harden',
    ])
    await expect(readFile(join(source, 'home', 'flow.json'), 'utf8')).resolves.toBe(
      legacyFlow,
    )
  })

  async function writeDynamicSourceWorkspace(): Promise<{
    artifact: Buffer
    flow: string
    source: string
  }> {
    const root = await mkdtemp(join(tmpdir(), 'ecos-workspace-rerun-dynamic-'))
    temporaryRoots.push(root)
    const source = join(root, 'gcd')
    const flow = JSON.stringify({
      steps: [
        { name: 'place', state: 'Success', tool: 'dreamplace' },
        { name: 'powerGrid', state: 'Success', tool: 'ipw' },
        { name: 'CTS', state: 'Unstart', tool: 'ecc' },
      ],
    })
    const artifact = Buffer.from('power-grid-def')
    await mkdir(join(source, 'home'), { recursive: true })
    await mkdir(join(source, 'place_dreamplace', 'output'), { recursive: true })
    await mkdir(join(source, 'powerGrid_ipw', 'output'), { recursive: true })
    await mkdir(join(source, 'CTS_ecc', 'output'), { recursive: true })
    await writeFile(join(source, 'home', 'flow.json'), flow)
    await writeFile(
      join(source, 'powerGrid_ipw', 'output', 'gcd_powerGrid.def.gz'),
      artifact,
    )
    return { artifact, flow, source }
  }

  function dynamicContractFor(
    source: string,
    flow: string,
    artifact: Buffer,
  ): DesktopAgentWorkspaceRerunContract {
    return {
      design_id: 'gcd',
      end_step: 'powerGrid',
      execution_scope: 'single_step',
      parameter_patch: [],
      requires_gui_review: true,
      rerun_id: 'gcd_rerun_powergrid',
      schema_version: 'flow-agent.workspace_rerun_contract.v1',
      source_stage_artifact: 'powerGrid_ipw/output/gcd_powerGrid.def.gz',
      source_flow_json_sha256: sha256(flow),
      source_stage_artifact_sha256: sha256(artifact),
      source_workspace: source,
      target_step: 'powerGrid',
      target_workspace: `${source}_rerun_powergrid`,
      step_configurations: [],
      workspace_parameters: {},
    }
  }

  it('reruns a step whose id is unknown to the legacy flow catalog', async () => {
    const { artifact, flow, source } = await writeDynamicSourceWorkspace()
    const contract = dynamicContractFor(source, flow, artifact)

    await expect(prepareWorkspaceRerun(contract)).resolves.toEqual({
      directory: contract.target_workspace,
    })

    const targetFlow = JSON.parse(
      await readFile(`${contract.target_workspace}/home/flow.json`, 'utf8'),
    ) as { steps: Array<{ name: string; state: string; tool: string; runtime?: string }> }
    expect(targetFlow.steps).toEqual([
      { name: 'place', state: 'Success', tool: 'dreamplace' },
      { name: 'powerGrid', state: 'Unstart', tool: 'ipw', runtime: '' },
      { name: 'CTS', state: 'Unstart', tool: 'ecc', runtime: '' },
    ])
  })

  it('assigns the generic tool to dynamic steps that name no tool in flow.json', async () => {
    const { artifact, source } = await writeDynamicSourceWorkspace()
    const flowWithoutTool = JSON.stringify({
      steps: [
        { name: 'place', state: 'Success', tool: 'dreamplace' },
        { name: 'powerGrid', state: 'Success' },
        { name: 'CTS', state: 'Unstart', tool: 'ecc' },
      ],
    })
    await writeFile(join(source, 'home', 'flow.json'), flowWithoutTool)
    const contract = {
      ...dynamicContractFor(source, flowWithoutTool, artifact),
      source_stage_artifact: 'powerGrid_ecc/output/gcd_powerGrid.def.gz',
    }
    await rm(join(source, 'powerGrid_ipw'), { force: true, recursive: true })
    await mkdir(join(source, 'powerGrid_ecc', 'output'), { recursive: true })
    await writeFile(
      join(source, 'powerGrid_ecc', 'output', 'gcd_powerGrid.def.gz'),
      artifact,
    )

    await expect(prepareWorkspaceRerun(contract)).resolves.toEqual({
      directory: contract.target_workspace,
    })
    const targetFlow = JSON.parse(
      await readFile(`${contract.target_workspace}/home/flow.json`, 'utf8'),
    ) as { steps: Array<{ name: string; tool: string }> }
    expect(targetFlow.steps.find((step) => step.name === 'powerGrid')?.tool).toBe('ecc')
  })

  it('uses the dynamic flow terminus instead of a fixed end step', async () => {
    const { artifact, flow, source } = await writeDynamicSourceWorkspace()
    const accepted = {
      ...dynamicContractFor(source, flow, artifact),
      end_step: 'CTS',
      execution_scope: 'full_flow' as const,
    }

    await expect(prepareWorkspaceRerun(accepted)).resolves.toEqual({
      directory: accepted.target_workspace,
    })
    const targetFlow = JSON.parse(
      await readFile(`${accepted.target_workspace}/home/flow.json`, 'utf8'),
    ) as { steps: Array<{ name: string; state: string }> }
    expect(targetFlow.steps.map((step) => step.name)).toEqual([
      'place',
      'powerGrid',
      'CTS',
    ])
    expect(targetFlow.steps.map((step) => step.state)).toEqual([
      'Success',
      'Unstart',
      'Unstart',
    ])

    const rejected = {
      ...dynamicContractFor(source, flow, artifact),
      end_step: 'Harden',
      execution_scope: 'full_flow' as const,
      rerun_id: 'gcd_rerun_powergrid_0001',
      target_workspace: `${source}_rerun_powergrid_0001`,
    }
    await expect(prepareWorkspaceRerun(rejected)).rejects.toThrow(
      'full-flow end step must be the flow terminus (CTS)',
    )
  })

  it.each([
    [
      'targets a non-isolated directory',
      (contract: DesktopAgentWorkspaceRerunContract) => {
        contract.target_workspace = `${contract.source_workspace}_other`
      },
    ],
    [
      'duplicates a patch knob',
      (contract: DesktopAgentWorkspaceRerunContract) => {
        contract.parameter_patch.push({ knob_id: 'place.target_density', value: 0.6 })
      },
    ],
    [
      'uses an unauthorized patch knob',
      (contract: DesktopAgentWorkspaceRerunContract) => {
        contract.parameter_patch = [{ knob_id: 'place.unknown', value: 0.55 }]
      },
    ],
    [
      'uses an out-of-range patch value',
      (contract: DesktopAgentWorkspaceRerunContract) => {
        contract.parameter_patch = [{ knob_id: 'place.target_density', value: 1 }]
      },
    ],
  ])('fails closed before copying when the contract %s', async (_case, mutate) => {
    const { artifact, flow, source } = await writeSourceWorkspace()
    const contract = contractFor(source, flow, artifact)
    mutate(contract)
    await expect(prepareWorkspaceRerun(contract)).rejects.toThrow(/Workspace rerun/)
    await expect(
      readFile(`${contract.target_workspace}/home/flow.json`, 'utf8'),
    ).rejects.toMatchObject({
      code: 'ENOENT',
    })
  })

  it('rejects a source workspace whose home path escapes through a symlink', async () => {
    const { artifact, flow, root, source } = await writeSourceWorkspace()
    const contract = contractFor(source, flow, artifact)
    const outsideHome = join(root, 'outside-home')
    await mkdir(outsideHome)
    await writeFile(join(outsideHome, 'flow.json'), flow)
    await rm(join(source, 'home'), { force: true, recursive: true })
    await symlink(outsideHome, join(source, 'home'))
    await expect(prepareWorkspaceRerun(contract)).rejects.toThrow('outside')
  })
})

/**
 * A workspace written by an ECC past `feat(runtime)!: add step workers`
 * (#380): the ledger names steps with the persisted spellings and records an
 * indexed `directory` plus a `category` on every record.
 */
async function writePostRenameSourceWorkspace(): Promise<{
  artifact: Buffer
  flow: string
  root: string
  source: string
}> {
  const root = await mkdtemp(join(tmpdir(), 'ecos-workspace-rerun-post-rename-'))
  temporaryRoots.push(root)
  const source = join(root, 'gcd')
  const flow = JSON.stringify({
    schema_version: 3,
    steps: [
      {
        name: 'placement',
        tool: 'dreamplace',
        state: 'Success',
        directory: '06_placement_dreamplace',
        category: 'PNR',
      },
      {
        name: 'cts',
        tool: 'ecc',
        state: 'Success',
        directory: '08_cts_ecc',
        category: 'PNR',
      },
      {
        name: 'harden',
        tool: 'ecc',
        state: 'Unstart',
        directory: '22_harden_ecc',
        category: 'PNR',
      },
    ],
  })
  const artifact = Buffer.from('placement-def')
  await mkdir(join(source, 'home'), { recursive: true })
  await mkdir(join(source, '06_placement_dreamplace', 'output'), { recursive: true })
  await mkdir(join(source, '08_cts_ecc', 'output'), { recursive: true })
  await writeFile(join(source, 'home', 'flow.json'), flow)
  await writeFile(join(source, 'home', 'parameters.json'), '{"Target density":0.45}\n')
  await writeFile(
    join(source, '06_placement_dreamplace', 'output', 'gcd_placement.def.gz'),
    artifact,
  )
  await writeFile(join(source, '08_cts_ecc', 'output', 'gcd_cts.def.gz'), 'stale')
  return { artifact, flow, root, source }
}

function postRenameContract(options: {
  source: string
  flow: string
  artifact: Buffer
}): DesktopAgentWorkspaceRerunContract {
  return {
    design_id: 'gcd',
    end_step: 'place',
    execution_scope: 'single_step',
    parameter_patch: [{ knob_id: 'place.target_density', value: 0.55 }],
    requires_gui_review: true,
    rerun_id: 'gcd_rerun_place',
    schema_version: 'flow-agent.workspace_rerun_contract.v1',
    source_stage_artifact: '06_placement_dreamplace/output/gcd_placement.def.gz',
    source_flow_json_sha256: sha256(options.flow),
    source_stage_artifact_sha256: sha256(options.artifact),
    source_workspace: options.source,
    target_step: 'place',
    target_workspace: `${options.source}_rerun_place`,
    step_configurations: [],
    workspace_parameters: { target_density: 0.55 },
  }
}

describe('prepareWorkspaceRerun on a post-rename ledger', () => {
  it('resolves the stage artifact through the recorded directory and persisted stem', async () => {
    const { artifact, flow, source } = await writePostRenameSourceWorkspace()
    const contract = postRenameContract({ source, flow, artifact })

    await expect(prepareWorkspaceRerun(contract)).resolves.toEqual({
      directory: contract.target_workspace,
    })

    // The recorded directories are wiped; the pre-rename stems are not read.
    await expect(
      readdir(join(contract.target_workspace, '06_placement_dreamplace')),
    ).resolves.toEqual([])
    await expect(readdir(join(contract.target_workspace, '08_cts_ecc'))).resolves.toEqual(
      [],
    )
  })

  it('keeps directory and category on the prepared flow records', async () => {
    const { artifact, flow, source } = await writePostRenameSourceWorkspace()
    const contract = postRenameContract({ source, flow, artifact })

    await prepareWorkspaceRerun(contract)

    const targetFlow = JSON.parse(
      await readFile(join(contract.target_workspace, 'home', 'flow.json'), 'utf8'),
    ) as { schema_version?: number; steps: Array<Record<string, unknown>> }
    expect(targetFlow.schema_version).toBe(3)
    expect(targetFlow.steps).toEqual([
      {
        name: 'placement',
        state: 'Unstart',
        tool: 'dreamplace',
        runtime: '',
        directory: '06_placement_dreamplace',
        category: 'PNR',
      },
      {
        name: 'cts',
        state: 'Unstart',
        tool: 'ecc',
        runtime: '',
        directory: '08_cts_ecc',
        category: 'PNR',
      },
      {
        name: 'harden',
        state: 'Unstart',
        tool: 'ecc',
        runtime: '',
        directory: '22_harden_ecc',
        category: 'PNR',
      },
    ])
  })

  it('accepts the catalog end step against the persisted flow terminus', async () => {
    const { artifact, flow, source } = await writePostRenameSourceWorkspace()
    const contract = {
      ...postRenameContract({ source, flow, artifact }),
      execution_scope: 'full_flow' as const,
      end_step: 'Harden' as const,
      parameter_patch: [],
      workspace_parameters: {},
    }

    await expect(prepareWorkspaceRerun(contract)).resolves.toEqual({
      directory: contract.target_workspace,
    })
  })

  it('rejects the pre-rename stem for the same completed stage', async () => {
    const { artifact, flow, source } = await writePostRenameSourceWorkspace()
    const contract = postRenameContract({ source, flow, artifact })
    contract.source_stage_artifact = 'place_dreamplace/output/gcd_place.def.gz'
    contract.source_stage_artifact_sha256 = sha256('stale')

    await expect(prepareWorkspaceRerun(contract)).rejects.toThrow(
      'does not match the completed stage',
    )
    await expect(
      readFile(join(contract.target_workspace, 'home', 'flow.json'), 'utf8'),
    ).rejects.toMatchObject({ code: 'ENOENT' })
  })
})
