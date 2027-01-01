import { ECC_FLOW_STEPS, persistedStepName } from '@ecos-studio/shared'
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { vi } from 'vitest'
import type { AutopilotStartRequest, TuningStartRequest } from '@ecos-studio/shared'
import { RunnerClient, disconnectRunnerClients } from './runnerClient'
import type { RunnerSession, SessionIntent } from './runnerProtocol'
import { startRunnerServer } from './runnerServer'
import type { EccExecutionAdapter, EccOutcome, EccStep } from './eccExecutionAdapter'
import type { ExecutionOptions } from './orchestration'
import { flowOutcome } from './eccEvidence'

export const outcome: EccOutcome = {
  ok: true,
  metrics: {
    setupWns: 1,
    holdWns: 1,
    dieArea: 4000,
    frequencyMaxMhz: 150,
    drcCount: 0,
    lvsCount: 0,
    powerTotalUw: 1500,
    coreUtilization: 0.7,
    irDropMv: 10,
    stdCellUtilization: 0.6,
  },
  completed: ECC_FLOW_STEPS.filter((step) => step !== 'lec').map(persistedStepName),
  cellCount: 900,
  signoff: 'PASS',
  revision: 3,
}
export const rtl = 'module demo(input wire a, output wire b);\nassign b = a;\nendmodule\n'
export class TestRunner {
  root = mkdtempSync(join(tmpdir(), 'ai3-'))
  file = join(this.root, 'demo.v')
  paths = {
    socketPath: join(this.root, 'socket', 'runner.sock'),
    stateDir: join(this.root, 'state'),
    receiptDir: join(this.root, 'durable'),
  }
  server?: Awaited<ReturnType<typeof startRunnerServer>>
  client = new RunnerClient(this.paths.socketPath, 101)
  results = new Map<string, EccOutcome | 'running'>()
  launched: EccStep[] = []
  respond: (step: EccStep) => EccOutcome | 'running' = () => outcome
  ecc = {
    fastcheck: vi.fn<EccExecutionAdapter['fastcheck']>(
      async (files) => files[0].content === rtl,
    ),
    baseline: vi.fn(async () => outcome.metrics),
    prepare: vi.fn<EccExecutionAdapter['prepare']>(async () => {}),
    inspect: vi.fn<EccExecutionAdapter['inspect']>(
      async (s) =>
        this.results.get(s.runId) ??
        (await flowOutcome(join(s.projectRoot, s.workspaceId), s.runId, s.toStep)),
    ),
    launch: vi.fn<EccExecutionAdapter['launch']>(async (s) => {
      this.launched.push(s)
      this.results.set(s.runId, this.respond(s))
    }),
    cancel: vi.fn<EccExecutionAdapter['cancel']>(async () => {}),
    cleanup: vi.fn<EccExecutionAdapter['cleanup']>(async () => {}),
  }
  constructor() {
    writeFileSync(this.file, rtl)
  }
  async start(options: ExecutionOptions = {}) {
    this.server = await startRunnerServer({
      ...this.paths,
      pollMs: 2,
      ecc: this.ecc,
      ...options,
    })
    await this.client.connect()
  }
  async dispose() {
    disconnectRunnerClients({ kind: 'application' })
    await this.server?.close()
    rmSync(this.root, { recursive: true, force: true })
  }
  auto(overrides: Partial<AutopilotStartRequest> = {}): SessionIntent {
    const autopilot: AutopilotStartRequest = {
      projectRoot: this.root,
      workspaceId: 'main',
      goalMode: 'safe_pass',
      rtlPolicy: 'never_edit',
      config: { rtlFiles: ['demo.v'], noClock: false },
      ...overrides,
    }
    return {
      kind: 'autopilot',
      autopilot,
      projectRoot: this.root,
      sessionId: 'auto',
      workspaceId: 'main',
      idempotencyKey: 'key1',
    }
  }
  tune(overrides: Partial<TuningStartRequest> = {}): SessionIntent {
    const tuning: TuningStartRequest = {
      projectRoot: this.root,
      sourceWorkspaceId: 'main',
      targets: {
        objective: 'balanced',
        fromStep: 'synthesis',
        toStep: 'sta',
        targetFrequencyMhz: 250,
      },
      ...overrides,
    }
    return {
      kind: 'tuning',
      tuning,
      projectRoot: this.root,
      sessionId: 'tune',
      workspaceId: 'main',
      idempotencyKey: 'key2',
    }
  }
  async wait(status: RunnerSession['status'], id = 'auto') {
    await vi.waitFor(
      async () => {
        const state = (await this.client.getSnapshot(id)).status
        if (state !== status) throw Error('Expected ' + status + ', received ' + state)
      },
      { timeout: 4000, interval: 15 },
    )
    return (await this.client.getSnapshot(id)).job!
  }
  completeFlow(step: EccStep) {
    this.results.delete(step.runId)
    const home = join(this.root, step.workspaceId, 'home')
    mkdirSync(home, { recursive: true })
    writeFileSync(
      join(home, 'flow.json'),
      JSON.stringify({
        run_id: step.runId,
        steps: outcome.completed.map((name) => ({ name, state: 'success' })),
      }),
    )
  }
}
