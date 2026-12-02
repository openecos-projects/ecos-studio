import { spawn } from 'node:child_process'
import { mkdir, mkdtemp, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout } from 'node:timers/promises'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { withExclusiveFlock } from './workspaceReadLock.testUtils'
import {
  SHARED_FLOCK_HOLDER_COMMAND,
  workspaceLockPaths,
  withWorkspaceConfigurationReadLock,
} from './workspaceReadLock'

describe.skipIf(process.platform !== 'linux')(
  'ECC Workspace configuration read locks',
  () => {
    let root: string
    let workspace: string

    beforeEach(async () => {
      root = await mkdtemp(join(tmpdir(), 'ecc-workspace-lock-'))
      workspace = join(root, 'workspace')
      await mkdir(workspace)
    })

    afterEach(async () => {
      await rm(root, { recursive: true, force: true })
    })

    it('allows overlapping readers using a canonical Workspace directory', async () => {
      const alias = join(root, 'workspace alias')
      await symlink(workspace, alias)
      await withWorkspaceConfigurationReadLock(workspace, async () => {
        await expect(
          withWorkspaceConfigurationReadLock(alias, async (directory) => directory, {
            timeoutSeconds: 1,
          }),
        ).resolves.toBe(workspace)
      })
    })

    it.each(['workspaceLock', 'configurationLock'] as const)(
      'waits for an exclusive writer to release the %s',
      async (lock) => {
        const read = vi.fn(async () => 'read')
        let reader: Promise<string> | undefined
        try {
          await withExclusiveFlock(workspaceLockPaths(workspace)[lock], async () => {
            reader = withWorkspaceConfigurationReadLock(workspace, read, {
              timeoutSeconds: 1,
            })
            await expect(
              Promise.race([reader, setTimeout(100, 'pending')]),
            ).resolves.toBe('pending')
            expect(read).not.toHaveBeenCalled()
          })
          await expect(reader).resolves.toBe('read')
          expect(read).toHaveBeenCalledTimes(1)
        } finally {
          await reader
        }
      },
    )

    it.each(['workspaceLock', 'configurationLock'] as const)(
      'fails closed when the %s stays exclusively locked',
      async (lock) => {
        const paths = workspaceLockPaths(workspace)
        const read = vi.fn(async () => 'read')
        await withExclusiveFlock(paths[lock], async () => {
          await expect(
            withWorkspaceConfigurationReadLock(workspace, read, { timeoutSeconds: 0.1 }),
          ).rejects.toThrow('lock wait timed out')
          expect(read).not.toHaveBeenCalled()
          if (lock === 'configurationLock') {
            await withExclusiveFlock(paths.workspaceLock, async () => {})
          }
        })
      },
    )

    it.each(['workspaceLock', 'configurationLock'] as const)(
      'rejects the read when the %s holder exits unexpectedly while paused',
      async (lock) => {
        const paths = workspaceLockPaths(workspace)
        let holderPid: number | undefined
        await expect(
          withWorkspaceConfigurationReadLock(
            workspace,
            async () => {
              expect(holderPid).toBeTypeOf('number')
              process.kill(holderPid!, 'SIGKILL')
              await setTimeout(50)
              return 'unprotected-read'
            },
            {
              timeoutSeconds: 1,
              onLocksAcquired: (holders) => {
                holderPid = holders[lock].pid
              },
            },
          ),
        ).rejects.toThrow(/exited unexpectedly|did not survive through release/)
        // Both locks must be released even after an unexpected holder death.
        await withExclusiveFlock(paths.workspaceLock, async () => {})
        await withExclusiveFlock(paths.configurationLock, async () => {})
      },
    )

    it.each(['\n', 'other\n', 'release-extra\n', ''])(
      'exits nonzero without release acknowledgment for malformed holder input %j',
      async (input) => {
        const lockPath = workspaceLockPaths(workspace).configurationLock
        const child = spawn(
          'flock',
          [
            '--no-fork',
            '--shared',
            '--timeout',
            '1',
            '--',
            lockPath,
            '/bin/sh',
            '-c',
            SHARED_FLOCK_HOLDER_COMMAND,
          ],
          { shell: false, stdio: ['pipe', 'pipe', 'pipe'] },
        )
        let stdout = ''
        child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
          stdout += chunk
        })
        await vi.waitFor(() => expect(stdout).toBe('locked\n'))
        const exitCode = new Promise<number | null>((resolve) => {
          child.once('close', (code) => resolve(code))
        })
        child.stdin.end(input)
        expect(await exitCode).not.toBe(0)
        expect(stdout).toBe('locked\n')
      },
    )
  },
)
