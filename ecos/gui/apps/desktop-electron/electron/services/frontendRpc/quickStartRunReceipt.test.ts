import type { EccRuntimeOperation } from '@ecos-studio/shared'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import { reconcileQuickStartOperationReceipt } from './quickStartRunReceipt'

async function withWorkspace<T>(run: (workspace: string) => Promise<T>): Promise<T> {
  const workspace = await mkdtemp(join(tmpdir(), 'ecos-quick-start-receipt-'))
  try {
    return await run(workspace)
  } finally {
    await rm(workspace, { force: true, recursive: true })
  }
}

async function writeReceipt(workspace: string, operationId = 'op-1') {
  await writeFile(
    join(workspace, 'quick_start_run.json'),
    `${JSON.stringify(
      {
        flow: { operation_id: operationId, plan: { end_step: 'Harden' } },
        keep: 'me',
        snapshot: { workspace: { id: 'ws_0001' } },
        status: 'flow_running',
      },
      null,
      2,
    )}\n`,
  )
}

async function readReceipt(workspace: string) {
  return JSON.parse(await readFile(join(workspace, 'quick_start_run.json'), 'utf8'))
}

function operation(overrides: Partial<EccRuntimeOperation> = {}): EccRuntimeOperation {
  return {
    createdAt: 1700000000,
    currentStep: 'Harden',
    currentTool: 'ecc',
    error: null,
    kind: 'flow',
    operationId: 'op-1',
    origin: 'gui',
    rerun: false,
    result: null,
    state: 'succeeded',
    step: 'Harden',
    updatedAt: 1700000000,
    workspaceId: 'ws_0001',
    ...overrides,
  }
}

describe('reconcileQuickStartOperationReceipt', () => {
  it('serializes duplicate terminal receipts without replacing the first terminal state', async () => {
    await withWorkspace(async (workspace) => {
      await writeReceipt(workspace)

      await expect(
        Promise.all([
          reconcileQuickStartOperationReceipt(operation(), workspace),
          reconcileQuickStartOperationReceipt(
            operation({ updatedAt: 1700000001 }),
            workspace,
          ),
        ]),
      ).resolves.toEqual([true, false])
      await expect(readReceipt(workspace)).resolves.toMatchObject({
        completed_at: '2023-11-14T22:13:20.000Z',
        keep: 'me',
        status: 'flow_completed',
      })
    })
  })

  it('marks a matching terminal operation as flow_completed', async () => {
    await withWorkspace(async (workspace) => {
      await writeReceipt(workspace)

      await expect(
        reconcileQuickStartOperationReceipt(operation(), workspace),
      ).resolves.toBe(true)
      await expect(readReceipt(workspace)).resolves.toMatchObject({
        completed_at: '2023-11-14T22:13:20.000Z',
        flow: { operation_id: 'op-1', plan: { end_step: 'Harden' } },
        keep: 'me',
        status: 'flow_completed',
      })
    })
  })

  it('marks a matching failed operation as flow_failed with the ECC error message', async () => {
    await withWorkspace(async (workspace) => {
      await writeReceipt(workspace)

      await expect(
        reconcileQuickStartOperationReceipt(
          operation({
            error: { code: 'command_failed', message: 'Sizer failed' },
            state: 'failed',
            updatedAt: 1700000001,
          }),
          workspace,
        ),
      ).resolves.toBe(true)
      await expect(readReceipt(workspace)).resolves.toMatchObject({
        error: 'Sizer failed',
        failed_at: '2023-11-14T22:13:21.000Z',
        status: 'flow_failed',
      })
    })
  })

  it('marks a matching cancelled operation as flow_failed with the cancellation message', async () => {
    await withWorkspace(async (workspace) => {
      await writeReceipt(workspace)

      await expect(
        reconcileQuickStartOperationReceipt(
          operation({ state: 'cancelled', updatedAt: 1700000001 }),
          workspace,
        ),
      ).resolves.toBe(true)
      await expect(readReceipt(workspace)).resolves.toMatchObject({
        error: 'ECC operation cancelled.',
        failed_at: '2023-11-14T22:13:21.000Z',
        status: 'flow_failed',
      })
    })
  })

  it('leaves mismatched or non-terminal operations unchanged', async () => {
    await withWorkspace(async (workspace) => {
      await writeReceipt(workspace, 'op-other')
      const before = await readFile(join(workspace, 'quick_start_run.json'), 'utf8')

      await expect(
        reconcileQuickStartOperationReceipt(operation(), workspace),
      ).resolves.toBe(false)
      await expect(
        readFile(join(workspace, 'quick_start_run.json'), 'utf8'),
      ).resolves.toBe(before)

      await writeReceipt(workspace)
      await expect(
        reconcileQuickStartOperationReceipt(operation({ state: 'running' }), workspace),
      ).resolves.toBe(false)
      await expect(
        reconcileQuickStartOperationReceipt(operation({ kind: 'step' }), workspace),
      ).resolves.toBe(false)
      await expect(readReceipt(workspace)).resolves.toMatchObject({
        status: 'flow_running',
      })
    })
  })

  it('ignores missing or invalid receipts without throwing', async () => {
    await withWorkspace(async (workspace) => {
      await expect(
        reconcileQuickStartOperationReceipt(operation(), workspace),
      ).resolves.toBe(false)

      await writeFile(join(workspace, 'quick_start_run.json'), '{bad json')
      await expect(
        reconcileQuickStartOperationReceipt(operation(), workspace),
      ).resolves.toBe(false)
    })
  })
})
