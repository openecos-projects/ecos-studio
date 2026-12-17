import { describe, expect, it, vi } from 'vitest'
import { EccCliCommandError, type EccCliProcess } from './cliProcess'
import { publishRouteSnapshot } from './layoutEdits'

const session = { projectRoot: '/tmp/project', workspaceId: 'baseline' }
const request = {
  bridgeId: 'bridge-1',
  commandId: 7,
  sourceSha256: 'a'.repeat(64),
  stagedSha256: 'b'.repeat(64),
  expectedWorkspaceRevision: 1,
  step: 'routing',
  workspaceHandle: 'ws',
}
const success = {
  exitCode: 0,
  stderr: '',
  stdout: JSON.stringify([
    { ok: true, step: 'routing', workspace_revision: 2, sha256: 'c'.repeat(64) },
  ]),
}

describe('ECCDB route publication', () => {
  it('replays the same publication exactly once if the process lost its receipt', async () => {
    const run = vi
      .fn<EccCliProcess['run']>()
      .mockResolvedValueOnce({ ...success, stdout: '[' })
      .mockResolvedValueOnce(success)
    await expect(publishRouteSnapshot({ run }, session, request)).resolves.toEqual({
      workspaceRevision: 2,
      sha256: 'c'.repeat(64),
    })
    expect(run).toHaveBeenCalledTimes(2)
    expect(run.mock.calls[0]).toEqual(run.mock.calls[1])
    expect(run.mock.calls[0]?.[0]).toEqual([
      'edit',
      'publish-routes',
      '--project',
      '/tmp/project',
      '--workspace',
      'baseline',
      '--step',
      'routing',
      '--expected-revision',
      '1',
      '--command-id',
      'bridge-1:7',
      '--no-wait',
      '--json',
    ])
    expect(JSON.parse(String(run.mock.calls[0]?.[1]?.stdin))).toEqual({
      bridge_id: 'bridge-1',
      command_id: 7,
      source_sha256: request.sourceSha256,
      staged_sha256: request.stagedSha256,
    })
  })
  it('does not retry a rejected mutation or adopt a mismatched revision', async () => {
    const run = vi
      .fn<EccCliProcess['run']>()
      .mockRejectedValueOnce(new EccCliCommandError(21, 'revision_conflict', ''))
    await expect(publishRouteSnapshot({ run }, session, request)).rejects.toThrow(
      'revision_conflict',
    )
    expect(run).toHaveBeenCalledTimes(1)
    run.mockResolvedValueOnce({
      ...success,
      stdout: success.stdout.replace('"workspace_revision":2', '"workspace_revision":8'),
    })
    await expect(publishRouteSnapshot({ run }, session, request)).rejects.toThrow(
      'Invalid ECC route publication receipt',
    )
    expect(run).toHaveBeenCalledTimes(2)
  })
})
