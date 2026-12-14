import { spawn, type ChildProcess } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFile, readdir } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import type {
  DesktopAgentEvent,
  DesktopAgentInteractionRequest,
  EccWorkspaceDeriveRequest,
} from '@ecos-studio/shared'
import { afterAll, describe, expect, it, vi } from 'vitest'
import { AgentProviderProcessRuntime } from './agent/agentProviderProcessRuntime'
import { supportedAgentProviderProtocolVersion } from './agent/agentProviderPlugin'
import { EccCliRuntimeService } from './eccCli/runtimeService'
import { executeWorkspaceRerun, prepareWorkspaceRerun } from './workspaceRerun'

// Point at a disposable, completed GCD project. Keep forks registered for inspection.
// Only natural-language interpretation is fixed. The provider owns the choices and contract.
const source = process.env.ECOS_REAL_RERUN_WORKSPACE
const providerScript = `
from ecos_agent.gui.protocol import EcosAgentProtocolServer
server = EcosAgentProtocolServer()
server.provider.rerun_parameter_parser = lambda _: {
    "schema_version": "flow-agent.gui_workspace_rerun_parameter_proposal.v1",
    "parameter_patch": [{"knob_id": "place.target_density", "value": 0.32}],
    "summary": "Change placement density to 0.32.",
}
server.serve()
`

async function digestTree(root: string) {
  const hash = createHash('sha256')
  const entries = await readdir(root, { recursive: true, withFileTypes: true })
  const paths = entries
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name))
    .sort()
  for (const path of paths)
    hash.update(path.slice(root.length)).update(await readFile(path))
  return hash.digest('hex')
}

async function confirmedContract(directory: string, stage: string, fullFlow: boolean) {
  const agent = resolve(import.meta.dirname, '../../../../../agent')
  let child: ChildProcess | undefined
  const provider = new AgentProviderProcessRuntime({
    manifest: {
      providerId: 'ecos_agent',
      protocolVersion: supportedAgentProviderProtocolVersion,
      pluginRoot: agent,
      manifestPath: join(agent, 'agent-provider.json'),
      command: join(agent, '.venv/bin/python'),
      args: ['-u', '-c', providerScript],
    },
    spawn: ((...args: Parameters<typeof spawn>) => {
      child = spawn(...args)
      return child
    }) as typeof spawn,
  })
  const events: DesktopAgentEvent[] = []
  provider.onEvent((event) => events.push(event))
  try {
    const { sessionId } = await provider.startSession({ directory, mode: 'workspace' })
    const answer = async (value: string) => {
      let request: DesktopAgentInteractionRequest | undefined
      await vi.waitFor(
        () => {
          request = events.find((event) => event.interaction)?.interaction
          expect(request).toBeDefined()
        },
        { timeout: 10000 },
      )
      if (!request) throw new Error('Missing interaction')
      const { requestId, interaction } = request
      events.length = 0
      if (interaction.kind === 'form') {
        await provider.answerInteraction({
          sessionId,
          requestId,
          kind: 'form',
          values: { value },
        })
        return
      }
      if (interaction.kind === 'confirm') {
        await provider.answerInteraction({
          sessionId,
          requestId,
          kind: 'confirm',
          optionId: interaction.confirm.id,
        })
        return
      }
      const option = interaction.options.find((item) => item.label.startsWith(value))
      if (!option) throw new Error('Missing choice: ' + value)
      await provider.answerInteraction({
        sessionId,
        requestId,
        kind: 'choice',
        optionId: option.id,
      })
    }
    await answer('Rerun a specified stage')
    await answer(directory)
    await answer(stage)
    if (stage === 'place') await answer('Set target density to 0.32')
    await answer(fullFlow ? 'Rerun from' : 'Rerun only')
    await vi.waitFor(
      () => expect(events.some((event) => event.contract?.confirmation_token)).toBe(true),
      { timeout: 10000 },
    )
    expect(events.some((event) => event.workspaceRerun)).toBe(false)
    await answer('Confirm and start')
    await vi.waitFor(
      () => expect(events.some((event) => event.workspaceRerun)).toBe(true),
      { timeout: 10000 },
    )
    const contract = events.find((event) => event.workspaceRerun)?.workspaceRerun
    if (!contract) throw new Error('No confirmed rerun')
    return contract
  } finally {
    child?.kill()
  }
}

describe.skipIf(!source)('Agent rerun on a disposable GCD workspace', () => {
  const service = new EccCliRuntimeService({
    envProvider: () => ({ ...process.env, ELECTRON_RUN_AS_NODE: undefined }),
    resolveLaunch: () => ({ command: process.env.ECOS_REAL_ECC_WRAPPER! }),
    runtimeId: 'rerun-integration',
  })
  afterAll(async () => {
    await service.shutdown()
  })
  it.each([
    ['place', false],
    ['emir', true],
    ['Synthesis', true],
  ] as const)(
    'confirms, forks and runs %s',
    async (stage, fullFlow) => {
      const directory = resolve(source!)
      const original = await digestTree(directory)
      const opened = await service.openWorkspace({ directory })
      const contract = await confirmedContract(directory, stage, fullFlow)
      const derive = vi.fn((request: EccWorkspaceDeriveRequest) =>
        service.deriveWorkspace({ ...request, workspaceHandle: opened.workspaceHandle }),
      )
      await expect(
        prepareWorkspaceRerun(
          { ...contract, source_stage_artifact_sha256: '0'.repeat(64) },
          derive,
        ),
      ).rejects.toThrow('evidence is stale')
      expect(derive).not.toHaveBeenCalled()
      const prepared = await prepareWorkspaceRerun(contract, derive)
      const target = await service.openWorkspace({ directory: prepared.directory })
      expect(target.workspaceId).toEqual(contract.rerun_id)
      expect(target.workspaceRevision).toBe(1)
      expect(target.workspaceHandle).not.toBe(opened.workspaceHandle)
      const file = (path: string) => readFile(join(target.directory, path))
      const upstream = '05_preplace_sizer/output/gcd_preplace.def.gz'
      if (stage === 'Synthesis') {
        await expect(file(upstream)).rejects.toMatchObject({ code: 'ENOENT' })
      } else {
        expect(await file(upstream)).toEqual(await readFile(join(directory, upstream)))
      }
      const gds = '21_harden_ecc/output/gcd_harden.gds'
      await expect(file(gds)).rejects.toMatchObject({ code: 'ENOENT' })
      await expect(file(contract.source_stage_artifact)).rejects.toMatchObject({
        code: 'ENOENT',
      })
      await expect(file('home/qor_report.json')).rejects.toMatchObject({ code: 'ENOENT' })
      if (!fullFlow) {
        const before = await file('home/flow.json')
        await expect(
          executeWorkspaceRerun(
            contract,
            service,
            target.workspaceHandle,
            999999,
            prepared,
          ),
        ).rejects.toThrow(/revision/i)
        expect(await file('home/flow.json')).toEqual(before)
        expect(await digestTree(directory)).toBe(original)
      }
      await executeWorkspaceRerun(
        contract,
        service,
        target.workspaceHandle,
        target.workspaceRevision,
        prepared,
      )
      const ledger = JSON.parse(String(await file('home/flow.json')))
      expect(
        ledger.steps.find((step: { name: string }) => step.name === prepared.stepName)
          .state,
      ).toBe('Success')
      if (fullFlow) {
        expect(ledger.steps.map((step: { state: string }) => step.state)).toEqual(
          Array(21).fill('Success'),
        )
        expect((await file(gds)).length).toBeGreaterThan(0)
      } else {
        const config = JSON.parse(
          String(await file('06_placement_dreamplace/config/dreamplace_ecc.json')),
        )
        expect(config.target_density).toBe(0.32)
        expect(
          ledger.steps
            .slice(6)
            .every((step: { state: string }) => step.state === 'Unstart'),
        ).toBe(true)
        await expect(file(gds)).rejects.toMatchObject({ code: 'ENOENT' })
      }
      expect(await digestTree(directory)).toBe(original)
      const manifest = JSON.parse(
        await readFile(join(dirname(directory), 'project.json'), 'utf8'),
      )
      expect(manifest.workspaces).toContainEqual(
        expect.objectContaining({
          workspace_id: target.workspaceId,
          source_workspace_id: opened.workspaceId,
        }),
      )
    },
    45 * 60_000,
  )
})
