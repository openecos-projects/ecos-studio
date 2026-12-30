import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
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
        const paths = workspaceLockPaths(workspace)
        const events: string[] = []
        const read = vi.fn(async () => {
          events.push('reader-entered')
          return 'read'
        })
        const settled = vi.fn()
        let reader: Promise<string> | undefined
        try {
          await withExclusiveFlock(paths[lock], async () => {
            reader = withWorkspaceConfigurationReadLock(workspace, read, {
              timeoutSeconds: 2,
            })
            void reader.then(settled, settled)
            if (lock === 'configurationLock') {
              await vi.waitFor(async () => {
                const probe = spawn('flock', [
                  '--exclusive',
                  '--nonblock',
                  '--',
                  paths.workspaceLock,
                  'true',
                ])
                const [code] = (await once(probe, 'close')) as [number | null]
                expect(code).toBe(1)
              })
            } else {
              const probe = spawn('flock', [
                '--shared',
                '--nonblock',
                '--',
                paths.workspaceLock,
                'true',
              ])
              const [code] = (await once(probe, 'close')) as [number | null]
              expect(code).toBe(1)
            }
            expect(settled).not.toHaveBeenCalled()
            expect(read).not.toHaveBeenCalled()
            events.push('writer-releasing')
          })
          await expect(reader).resolves.toBe('read')
          expect(events).toEqual(['writer-releasing', 'reader-entered'])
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
              await vi.waitFor(() => {
                expect(() => process.kill(holderPid!, 0)).toThrow(/ESRCH/)
              })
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
