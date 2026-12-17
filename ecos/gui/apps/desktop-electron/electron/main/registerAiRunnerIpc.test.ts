import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { IpcMainInvokeEvent } from 'electron'
import {
  desktopApiIpcChannels as channels,
  desktopApiEventChannels,
} from '@ecos-studio/shared'
import { registerAiRunnerIpc } from './registerAiRunnerIpc'
import { AiRunnerService } from '../services/aiRunner/runnerService'
import { TestRunner } from '../services/aiRunner/runnerTestKit'
import { requireWindowScopeId } from '../services/windowScopeContext'
import { CopilotProfiles } from '../services/copilot/copilotProfiles'

let h: TestRunner
beforeEach(async () => {
  h = new TestRunner()
  await h.start()
})
afterEach(async () => {
  await h.dispose()
})
it('isolates windows and project roots, scopes credentials, events and active operations', async () => {
  const handlers = new Map<
    string,
    Parameters<Parameters<typeof registerAiRunnerIpc>[0]>[1]
  >()
  const profiles = new CopilotProfiles(
    { get: async () => null, set: vi.fn() },
    {
      getApiKey: vi.fn(),
      setApiKey: vi.fn(),
      clearApiKey: vi.fn(),
      hasApiKey: vi.fn(),
      encryptionAvailable: vi.fn(),
    },
  )
  const service = new AiRunnerService({
    paths: h.paths,
    profiles,
    authorize: async (root) => {
      if (root !== (requireWindowScopeId() === 1 ? h.root : '/other'))
        throw Error('Unauthorized root')
      return root
    },
  })
  registerAiRunnerIpc((channel, handler) => handlers.set(channel, handler), service)
  const send = vi.fn()
  const call = async (channel: string, input?: unknown, id = 1) =>
    handlers.get(channel)!(
      { sender: { id, send, isDestroyed: () => false } } as unknown as IpcMainInvokeEvent,
      input,
    )
  expect(await call(channels.aiRunnerGetStatus)).toMatchObject({
    socketPath: h.paths.socketPath,
    pid: process.pid,
  })
  h.respond = () => 'running'
  const input = { ...h.auto().autopilot!, idempotencyKey: 'abc' }
  await expect(
    call(channels.aiRunnerStartAutopilot, { ...input, apiKey: 'no' }),
  ).rejects.toThrow('Invalid runner input')
  await expect(
    call(channels.aiRunnerStartAutopilot, { ...input, workspaceId: '../a' }),
  ).rejects.toThrow('Invalid runner input')
  const a = (await call(channels.aiRunnerStartAutopilot, input)) as { sessionId: string }
  const ref = { sessionId: a.sessionId, projectRoot: h.root }
  expect(await call(channels.aiRunnerStartAutopilot, input)).toMatchObject(ref)
  expect(
    await call(channels.aiRunnerGetActiveOperationSummaries, { projectRoot: h.root }),
  ).toMatchObject([{ ...ref, blocksWindowClose: false }])
  expect(await call(channels.aiRunnerGetActiveOperationSummaries)).toMatchObject([
    { ...ref, blocksWindowClose: false },
  ])
  expect(await call(channels.aiRunnerGetActiveOperationSummaries, undefined, 2)).toEqual(
    [],
  )
  await expect(
    call(channels.aiRunnerOpenLayout, { ...ref, workspaceId: 'another' }),
  ).rejects.toThrow('outside session')
  await expect(
    call(channels.aiRunnerResumeWithCredentials, { ...ref, ephemeralKey: 'not-allowed' }),
  ).rejects.toThrow('original endpoint')
  for (const channel of [
    channels.aiRunnerGetAutopilot,
    channels.aiRunnerCancelSession,
    channels.aiRunnerSubscribe,
  ]) {
    await expect(call(channel, { ...ref, projectRoot: '/other' }, 2)).rejects.toThrow(
      'outside project',
    )
    await expect(call(channel, ref, 2)).rejects.toThrow('Unauthorized')
  }
  expect(await call(channels.aiRunnerListSessions, { projectRoot: '/other' }, 2)).toEqual(
    [],
  )
  await vi.waitFor(() => expect(h.launched).toHaveLength(1))
  await call(channels.aiRunnerSubscribe, { ...ref, afterSeq: 0 })
  await vi.waitFor(() =>
    expect(send).toHaveBeenCalledWith(
      desktopApiEventChannels.aiRunnerEvent,
      expect.objectContaining(ref),
    ),
  )
  await call(channels.aiRunnerUnsubscribe, ref)
  send.mockClear()
  await call(channels.aiRunnerCancelSession, ref)
  await h.wait('cancelled', ref.sessionId)
  expect(send).not.toHaveBeenCalled()
  service.clearWindow(1)
  service.clearWindow(2)
})

it('opens the registered delivery workspace in the Native Chip Viewer', async () => {
  const openLayout = vi.fn(async () => {})
  const service = new AiRunnerService({
    paths: h.paths,
    authorize: async (root) => root,
    profiles: { turn: vi.fn() },
    openLayout,
  })
  await h.client.startSession(h.auto())
  const a = (await h.wait('completed')).autopilot!
  expect(a.delivery?.workspaceId).toBe('main')
  const dir = join(h.root, 'build', 'main')
  mkdirSync(join(dir, 'home'), { recursive: true })
  writeFileSync(
    join(h.root, 'project.json'),
    JSON.stringify({
      schema_version: 1,
      project_id: 'sample',
      design_name: 'demo',
      name: 'sample',
      root_path: h.root,
      base_design: { top_module: 'demo', rtl_list: ['demo.v'], pdk: 'ics55' },
      objectives: {},
      workspaces: [
        { workspace_id: 'main', workspace_path: 'build/main', status: 'ready' },
      ],
    }),
  )
  const api = service.forWindow(1, vi.fn())
  await api.openLayout({ projectRoot: h.root, sessionId: 'auto', workspaceId: 'main' })
  expect(openLayout).toHaveBeenCalledExactlyOnceWith(dir)
  service.clearWindow(1)
})
