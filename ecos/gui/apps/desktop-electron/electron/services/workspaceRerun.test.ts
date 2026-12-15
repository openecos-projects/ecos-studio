import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readdir, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import type {
  DesktopAgentWorkspaceRerunContract,
  EccWorkspaceDeriveRequest,
} from '@ecos-studio/shared'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { executeWorkspaceRerun, prepareWorkspaceRerun } from './workspaceRerun'

const placement = {
  name: 'placement',
  tool: 'dreamplace',
  state: 'Success',
  directory: '06_placement_dreamplace',
  category: 'PNR',
}
const cts = {
  name: 'cts',
  tool: 'ecc',
  state: 'Success',
  directory: '08_cts_ecc',
  category: 'PNR',
}
const harden = {
  name: 'harden',
  tool: 'ecc',
  state: 'Unstart',
  directory: '22_harden_ecc',
  category: 'PNR',
}
const placementOutput = '06_placement_dreamplace/output/gcd_placement.def.gz'
const temporaryRoots: string[] = []
const derive = vi.fn(async ({ targetDirectory }: EccWorkspaceDeriveRequest) => ({
  directory: targetDirectory,
}))

afterEach(async () => {
  derive.mockReset()
  await Promise.all(
    temporaryRoots.splice(0).map((path) => rm(path, { force: true, recursive: true })),
  )
})

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex')
}

async function sourceContract({
  targetStep = 'place',
  artifact = placementOutput,
  flow = { schema_version: 3, steps: [placement, cts, harden] },
}: {
  targetStep?: string
  artifact?: string
  flow?: unknown
} = {}): Promise<DesktopAgentWorkspaceRerunContract> {
  const root = await mkdtemp(join(tmpdir(), 'ecos-workspace-rerun-'))
  temporaryRoots.push(root)
  const source = join(root, 'gcd')
  const rerunId = 'gcd_rerun_' + targetStep.toLowerCase().replaceAll(' ', '_')
  const ledger = JSON.stringify(flow)
  await mkdir(join(source, 'home'), { recursive: true })
  await writeFile(join(source, 'home', 'flow.json'), ledger)
  await mkdir(dirname(join(source, artifact)), { recursive: true })
  await writeFile(join(source, artifact), 'output')
  return {
    schema_version: 'flow-agent.workspace_rerun_contract.v1',
    requires_gui_review: true,
    design_id: 'gcd',
    rerun_id: rerunId,
    source_workspace: source,
    target_workspace: join(root, rerunId),
    source_flow_json_sha256: sha256(ledger),
    source_stage_artifact: artifact,
    source_stage_artifact_sha256: sha256('output'),
    target_step: targetStep,
    end_step: targetStep,
    execution_scope: 'single_step',
    parameter_patch: [],
    step_configurations: [],
    workspace_parameters: {},
  }
}

function ctsRerunContract() {
  return sourceContract({
    targetStep: 'CTS',
    artifact: '08_cts_ecc/output/gcd_cts.def.gz',
  })
}

describe('workspace rerun authorization', () => {
  it('accepts the supported CTS knobs for the recorded cts step', async () => {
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

    await expect(prepareWorkspaceRerun(contract, derive)).resolves.toEqual({
      directory: contract.target_workspace,
      stepName: 'cts',
    })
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
    ['cts.skew_bound', -0.01],
    ['cts.skew_bound', 1.01],
    ['cts.max_fanout', 201],
    ['cts.max_fanout', 0],
    ['cts.max_fanout', 1.5],
    ['cts.wire_width', '0.08'],
    ['cts.routing_layer', ['MET2']],
    ['cts.buffer_type', [2]],
    ['cts.buffer_type', ['BUF_X1', 'BUF_X1']],
    ['cts.buffer_type', ['BUF_X1', '$(command)']],
    ['cts.routing_layer', [2, 2]],
  ])('rejects %s with invalid value %j', async (knob_id, value) => {
    const contract = await ctsRerunContract()
    contract.parameter_patch = [{ knob_id, value }]

    await expect(prepareWorkspaceRerun(contract, derive)).rejects.toThrow(
      /contract is invalid/,
    )
    expect(derive).not.toHaveBeenCalled()
  })

  it.each([
    { knob_id: 'place.unknown', value: 0.5 },
    { knob_id: 'cts.skew_bound', value: 0.5 },
    { knob_id: 'place.target_density', value: 1 },
    { knob_id: 'place.num_threads', value: 0 },
    { knob_id: 'place.routability_opt', value: 1 },
  ])('rejects unauthorized placement changes %j', async (patch) => {
    const contract = await sourceContract()
    contract.parameter_patch = [patch]
    await expect(prepareWorkspaceRerun(contract, derive)).rejects.toThrow(
      /contract is invalid/,
    )
    expect(derive).not.toHaveBeenCalled()
  })

  it('rejects a duplicated knob', async () => {
    const contract = await sourceContract()
    contract.parameter_patch = [0.4, 0.5].map((value) => ({
      knob_id: 'place.target_density',
      value,
    }))
    await expect(prepareWorkspaceRerun(contract, derive)).rejects.toThrow(
      /contract is invalid/,
    )
    expect(derive).not.toHaveBeenCalled()
  })

  it.each([
    { requires_gui_review: false },
    { design_id: '../gcd' },
    { rerun_id: 'wrong_id' },
    { source_stage_artifact: '../outside' },
    { workspace_parameters: undefined },
    { workspace_parameters: JSON.parse('{"nested":{"__proto__":{}}}') },
    { workspace_parameters: { 'place.target_density': '$(command)' } },
    { step_configurations: [{ step_id: 'placement', options: {} }] },
    { execution_scope: 'unknown' },
    { end_step: 'CTS' },
  ])('rejects invalid contract fields %j', async (override) => {
    const contract = await sourceContract()
    contract.parameter_patch = [{ knob_id: 'place.target_density', value: 0.55 }]
    Object.assign(contract, override)
    await expect(prepareWorkspaceRerun(contract, derive)).rejects.toThrow(
      /Workspace rerun/,
    )
    expect(derive).not.toHaveBeenCalled()
  })
})

describe('workspace rerun evidence', () => {
  it.each([undefined, null, true, 0, 1, 2, '3', 4])(
    'rejects schema %j before forking',
    async (schema_version) => {
      const contract = await sourceContract({
        flow: { schema_version, steps: [placement] },
      })
      await expect(prepareWorkspaceRerun(contract, derive)).rejects.toThrow(
        /flow is invalid/,
      )
      expect(derive).not.toHaveBeenCalled()
    },
  )

  it.each([
    { directory: placement.directory },
    { directory: 'home' },
    { directory: 'Config' },
    { directory: 'origin' },
    { directory: 'log' },
    { directory: 'defview' },
    { directory: '.agent' },
    { directory: 'a/b' },
    { directory: 'a\\b' },
    { directory: '..' },
    { directory: undefined },
    { name: 'place' },
    { name: 'other@name' },
    { name: undefined },
    { category: undefined },
    { category: 'UNKNOWN' },
    { state: 'Done' },
    { state: undefined },
    { tool: '' },
    { tool: undefined },
  ])('rejects an invalid sibling %j', async (override) => {
    const contract = await sourceContract({
      flow: { schema_version: 3, steps: [placement, { ...cts, ...override }] },
    })
    await expect(prepareWorkspaceRerun(contract, derive)).rejects.toThrow(
      /flow is invalid/,
    )
    expect(derive).not.toHaveBeenCalled()
  })

  it('requires a completed target even when an output is present', async () => {
    const contract = await sourceContract({
      flow: { schema_version: 3, steps: [{ ...placement, state: 'Incomplete' }] },
    })
    await expect(prepareWorkspaceRerun(contract, derive)).rejects.toThrow(/not completed/)
    expect(derive).not.toHaveBeenCalled()
  })

  it.each(['home/flow.json', placementOutput])(
    'detects changed bytes in %s',
    async (path) => {
      const contract = await sourceContract()
      await writeFile(join(contract.source_workspace, path), 'changed')
      await expect(prepareWorkspaceRerun(contract, derive)).rejects.toThrow(
        /evidence is stale/,
      )
      expect(derive).not.toHaveBeenCalled()
    },
  )

  it.each(['home/flow.json', placementOutput, placement.directory])(
    'rejects a symlink within the source at %s',
    async (path) => {
      const contract = await sourceContract()
      const original = join(contract.source_workspace, path)
      const alias = join(contract.source_workspace, 'elsewhere')
      await rename(original, alias)
      await symlink(alias, original)
      await expect(prepareWorkspaceRerun(contract, derive)).rejects.toThrow(/symlink/)
      expect(derive).not.toHaveBeenCalled()
    },
  )

  it.each(['home', 'home/flow.json', placementOutput, placement.directory + '/output'])(
    'rejects evidence escaping via %s',
    async (path) => {
      const contract = await sourceContract()
      const original = join(contract.source_workspace, path)
      const outside = join(dirname(contract.source_workspace), 'outside')
      await rename(original, outside)
      await symlink(outside, original)
      await expect(prepareWorkspaceRerun(contract, derive)).rejects.toThrow(/outside/)
      expect(derive).not.toHaveBeenCalled()
    },
  )

  it.each([
    'home/flow.json',
    '06_placement_dreamplace/output/gcd_place.def.gz',
    '06_placement_dreamplace/output/gcd_placement_result.json',
    '08_cts_ecc/output/gcd_cts.def.gz',
  ])('rejects unrelated placement evidence %s', async (artifact) => {
    const contract = await sourceContract()
    contract.source_stage_artifact = artifact
    await expect(prepareWorkspaceRerun(contract, derive)).rejects.toThrow(
      /does not match/,
    )
    expect(derive).not.toHaveBeenCalled()
  })

  it.each([
    ['Synthesis', 'synthesis', 'yosys', 'PNR', '.v.gz'],
    ['preplace', 'preplace', 'sizer', 'PNR', '.def.gz'],
    ['Timing optimization', 'timing_optimization', 'sizer', 'PNR', '.def.gz'],
    ['lec', 'lec', 'yosys_lec', 'CHECKER', '_result.json'],
    ['postRouteLec', 'post_route_lec', 'kepler_formal', 'CHECKER', '_result.json'],
    ['postRouteLec', 'post_route_lec', 'lec_dual', 'CHECKER', '_result.json'],
    ['Harden', 'harden', 'ecc', 'PNR', '.gds'],
  ])(
    'uses the recorded name and directory for %s with %s and %s',
    async (targetStep, name, tool, category, suffix) => {
      const step = { name, tool, category, directory: '01_recorded', state: 'Success' }
      const contract = await sourceContract({
        targetStep,
        flow: { schema_version: 3, steps: [step] },
        artifact: '01_recorded/output/gcd_' + name + suffix,
      })
      await expect(prepareWorkspaceRerun(contract, derive)).resolves.toEqual({
        directory: contract.target_workspace,
        stepName: name,
      })
      expect(derive).toHaveBeenCalledExactlyOnceWith({
        directory: contract.source_workspace,
        resetFromStep: name,
        targetDirectory: contract.target_workspace,
      })
    },
  )

  it('rejects layout evidence for LEC', async () => {
    const step = {
      name: 'lec',
      tool: 'yosys_lec',
      category: 'CHECKER',
      directory: '02_lec_yosys_lec',
      state: 'Success',
    }
    const contract = await sourceContract({
      targetStep: 'lec',
      flow: { schema_version: 3, steps: [step] },
      artifact: '02_lec_yosys_lec/output/gcd_lec.def.gz',
    })
    await expect(prepareWorkspaceRerun(contract, derive)).rejects.toThrow(
      /does not match/,
    )
    expect(derive).not.toHaveBeenCalled()
  })
})

describe('ECC workspace fork', () => {
  it('accepts a numbered isolated rerun target', async () => {
    const contract = await sourceContract()
    contract.target_workspace += '_0001'
    contract.rerun_id += '_0001'
    await expect(prepareWorkspaceRerun(contract, derive)).resolves.toEqual({
      directory: contract.target_workspace,
      stepName: 'placement',
    })
  })

  it.each(['gcd_other', 'gcd_rerun_place_002', '../gcd_rerun_place'])(
    'rejects a non-isolated target %s',
    async (target) => {
      const contract = await sourceContract()
      contract.target_workspace = join(dirname(contract.source_workspace), target)
      await expect(prepareWorkspaceRerun(contract, derive)).rejects.toThrow(/outside/)
      expect(derive).not.toHaveBeenCalled()
    },
  )

  it('rejects an occupied target, including a broken symlink', async () => {
    const contract = await sourceContract()
    await symlink(join(contract.source_workspace, 'missing'), contract.target_workspace)
    await expect(prepareWorkspaceRerun(contract, derive)).rejects.toThrow(
      /already exists/,
    )
    expect(derive).not.toHaveBeenCalled()
  })

  it('propagates an ECC failure without creating a target', async () => {
    const contract = await sourceContract()
    derive.mockRejectedValueOnce(new Error('Workspace is busy'))
    await expect(prepareWorkspaceRerun(contract, derive)).rejects.toThrow(
      'Workspace is busy',
    )
    await expect(readdir(contract.target_workspace)).rejects.toMatchObject({
      code: 'ENOENT',
    })
  })

  it('does not accept a different target from ECC', async () => {
    const contract = await sourceContract()
    derive.mockResolvedValueOnce({ directory: contract.source_workspace })
    await expect(prepareWorkspaceRerun(contract, derive)).rejects.toThrow(
      /target mismatch/,
    )
  })

  it.each([
    [[placement, cts], 'Harden'],
    [[placement, cts], 'CTS'],
    [[placement, harden, cts], 'Harden'],
    [[placement, harden], 'place'],
    [[placement, { ...harden, name: 'Harden' }], 'Harden'],
  ] as const)(
    'rejects an invalid full-flow range %j ending at %s',
    async (steps, end_step) => {
      const contract = await sourceContract({ flow: { schema_version: 3, steps } })
      contract.execution_scope = 'full_flow'
      contract.end_step = end_step
      await expect(prepareWorkspaceRerun(contract, derive)).rejects.toThrow(/terminus/)
      expect(derive).not.toHaveBeenCalled()
    },
  )
})

function rerunRuntime() {
  return {
    startFlowOperation: vi.fn().mockResolvedValue({ operationId: 'flow' }),
    startStepOperation: vi.fn().mockResolvedValue({ operationId: 'step' }),
    updateWorkspaceStepConfiguration: vi.fn().mockResolvedValue({ workspaceRevision: 2 }),
    waitForOperation: vi.fn().mockResolvedValue({ state: 'succeeded', error: null }),
  }
}

describe('rerun execution', () => {
  it('applies the confirmed parameters to the persisted step before running it', async () => {
    const contract = await sourceContract()
    contract.parameter_patch = [
      { knob_id: 'place.target_density', value: 0.55 },
      { knob_id: 'place.cell_padding_x', value: 0 },
      { knob_id: 'place.target_overflow', value: 0.16 },
      { knob_id: 'place.routability_opt', value: true },
    ]
    contract.workspace_parameters = {
      'place.target_density': 0.55,
      'place.cell_padding_x': 0,
      'place.target_overflow': 0.16,
      'place.routability_opt': 1,
    }
    const prepared = await prepareWorkspaceRerun(contract, derive)
    const runtime = rerunRuntime()
    await executeWorkspaceRerun(contract, runtime, 'target', 1, prepared)
    expect(runtime.updateWorkspaceStepConfiguration).toHaveBeenCalledWith({
      commandId: expect.any(String),
      expectedWorkspaceRevision: 1,
      parameters: {
        'place.target_density': 0.55,
        'place.cell_padding_x': 0,
        'place.stop_overflow': 0.16,
        'place.routability_opt_flag': 1,
      },
      stepId: 'placement',
      workspaceHandle: 'target',
    })
    expect(runtime.startStepOperation).toHaveBeenCalledWith({
      expectedWorkspaceRevision: 2,
      idempotencyKey: expect.any(String),
      rerun: false,
      step: 'placement',
      workspaceHandle: 'target',
    })
    expect(runtime.startFlowOperation).not.toHaveBeenCalled()
    expect(runtime.waitForOperation).toHaveBeenCalledWith({
      operationId: 'step',
      workspaceHandle: 'target',
    })
  })

  it('runs through Harden with inserted checks and no parameter changes', async () => {
    const check = {
      name: 'lec@placement',
      tool: 'kepler_formal',
      category: 'CHECKER',
      directory: '07_lec@placement_kepler_formal',
      state: 'Success',
    }
    const contract = await sourceContract({
      flow: { schema_version: 3, steps: [placement, check, harden] },
    })
    contract.execution_scope = 'full_flow'
    contract.end_step = 'Harden'
    const prepared = await prepareWorkspaceRerun(contract, derive)
    const runtime = rerunRuntime()
    await executeWorkspaceRerun(contract, runtime, 'target', 1, prepared)
    expect(runtime.updateWorkspaceStepConfiguration).not.toHaveBeenCalled()
    expect(runtime.startStepOperation).not.toHaveBeenCalled()
    expect(runtime.startFlowOperation).toHaveBeenCalledExactlyOnceWith({
      expectedWorkspaceRevision: 1,
      idempotencyKey: expect.any(String),
      rerun: false,
      workspaceHandle: 'target',
    })
    expect(runtime.waitForOperation).toHaveBeenCalledWith({
      operationId: 'flow',
      workspaceHandle: 'target',
    })
  })

  it('reports terminal ECC failures', async () => {
    const contract = await sourceContract()
    const prepared = await prepareWorkspaceRerun(contract, derive)
    const runtime = rerunRuntime()
    runtime.waitForOperation.mockResolvedValue({
      state: 'failed',
      error: { message: 'Placement failed' },
    })
    await expect(
      executeWorkspaceRerun(contract, runtime, 'target', 1, prepared),
    ).rejects.toThrow('Placement failed')
  })
})
