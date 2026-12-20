import { EXPECTED_ECC_COMMIT } from '@ecos-studio/shared'
import { EventEmitter } from 'node:events'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { decodeDiagnosticInput, validateEcosError } from '@ecos/error-core'
import { serializeIpcError } from '../main/registerIpc'
import {
  acquireAndActivateBundle,
  acquireInstallLock,
  type AcquisitionContext,
} from './cliInstallerAcquisition'
import { parseInstallRecord } from './cliInstallerArtifacts'
import {
  parseEccVersionContract,
  runVersionContractProbe,
  type CliSpawnLike,
} from './cliSelfCheck'
import {
  configureElectronLoggerFile,
  electronLogger,
  getBufferedMemoryLogs,
  getLoggerDiskMode,
  resetElectronLoggerFileForTest,
} from './logger'
import { ChipViewerHealthStateMachine, ProcessSupervisor } from './processSupervisor'
import { MAX_SURFER_WAVEFORM_BYTES, WaveformTooLargeError } from './surferProtocolService'
import {
  getDesktopOperationContext,
  getWindowScopeId,
  runWithDesktopOperationContext,
} from './windowScopeContext'

const tempDirs: string[] = []
afterEach(() => {
  resetElectronLoggerFileForTest()
  while (tempDirs.length) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

function makeSpawn(code: number, stdout: string): CliSpawnLike {
  return (() => {
    const child = new EventEmitter()
    const out = new EventEmitter()
    const err = new EventEmitter()
    Object.assign(child, { stdout: out, stderr: err })
    queueMicrotask(() => {
      if (stdout) out.emit('data', Buffer.from(stdout))
      child.emit('close', code)
    })
    return child
  }) as unknown as CliSpawnLike
}

describe('Stage B Desktop Reliability & Security (P1-16, P1-17, ADR-D7)', () => {
  it('validates strict 7-field ADR-D7 ecc version --json contract', async () => {
    const validJson = JSON.stringify({
      schema_version: 2,
      version: '0.1.0',
      commit: EXPECTED_ECC_COMMIT,
      cli_protocol_version: 2,
      workspace_schema_version: 3,
      pdk_schema: 'ics55-v2',
      supported_pdk_profiles: ['ics55-9t-lite', 'ics55-9t-standard', 'ics55-9t-full'],
    })
    expect(parseEccVersionContract(validJson)).toMatchObject({
      schema_version: 2,
      cli_protocol_version: 2,
      workspace_schema_version: 3,
    })
    expect(
      parseEccVersionContract(
        JSON.stringify({
          schema_version: 2,
          version: '0.1.0',
          commit: EXPECTED_ECC_COMMIT,
          cli_protocol_version: 2,
          workspace_schema_version: 2,
          pdk_schema: 'ics55-v2',
          supported_pdk_profiles: ['ics55-9t-lite', 'ics55-9t-standard', 'ics55-9t-full'],
        }),
      ),
    ).toBeNull()

    const probeOk = await runVersionContractProbe(
      makeSpawn(0, validJson),
      'ecc',
      {},
      5000,
    )
    expect(probeOk.ok).toBe(true)
    const probeBad = await runVersionContractProbe(makeSpawn(0, '{}'), 'ecc', {}, 5000)
    expect(probeBad.ok).toBe(false)
  })

  it('rejects concurrent bundle installation when install lock is held by an active PID (P1-17)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ecos-lock-'))
    tempDirs.push(dir)
    const lockPath = join(dir, '.install.lock')
    writeFileSync(
      lockPath,
      JSON.stringify({
        pid: process.pid,
        txId: 'other-tx',
        createdAt: new Date().toISOString(),
      }),
    )
    const activeStaging = join(dir, '.tmp-other-active')
    mkdirSync(activeStaging, { recursive: true })

    const ctx: AcquisitionContext = {
      dataDir: dir,
      platform: 'linux',
      expectedVersion: '0.1.0',
      resolvePackagedBinariesDir: () => null,
      resourceManager: {
        downloadRegistryAssetToDirectory: vi.fn(),
      },
      buildRuntimeEnv: async () => ({}),
      writeEnvFile: async () => {},
      spawnImpl: makeSpawn(0, 'ecc 0.1.0'),
      selfCheckTimeoutMs: 5000,
      now: () => new Date(),
      publish: () => {},
    }

    await expect(acquireAndActivateBundle(ctx)).rejects.toThrow(/already|in progress/i)
    // Active staging from sibling installer must NOT be deleted when lock is held!
    expect(() => mkdirSync(activeStaging)).toThrow(/EEXIST|file already exists/i)
  })

  it('re-verifies existing version directory binary before activating and repairs if damaged (P1-16)', async () => {
    const root = mkdtempSync(join(tmpdir(), 'ecos-p116-'))
    tempDirs.push(root)
    const packaged = join(root, 'packaged')
    mkdirSync(join(packaged, '_internal'), { recursive: true })
    const packagedEcc = join(packaged, 'ecc')
    writeFileSync(packagedEcc, '#!/bin/sh\necho ecc 0.1.0\n')
    chmodSync(packagedEcc, 0o755)

    const dataDir = join(root, 'data')
    mkdirSync(dataDir, { recursive: true })

    const calls: string[] = []
    const validD7 = JSON.stringify({
      schema_version: 2,
      version: '0.1.0',
      commit: EXPECTED_ECC_COMMIT,
      cli_protocol_version: 2,
      workspace_schema_version: 3,
      pdk_schema: 'ics55-v2',
      supported_pdk_profiles: ['ics55-9t-lite', 'ics55-9t-standard', 'ics55-9t-full'],
    })
    const spawnImpl: CliSpawnLike = ((exe: string, args: readonly string[]) => {
      calls.push(exe)
      const child = new EventEmitter()
      const out = new EventEmitter()
      const err = new EventEmitter()
      Object.assign(child, { stdout: out, stderr: err })
      queueMicrotask(() => {
        // First staged install succeeds; later live check of damaged existing dir fails; repair succeeds.
        const damagedExisting = exe.includes('0.1.0-') && !exe.includes('.tmp-')
        if (damagedExisting) {
          out.emit('data', Buffer.from('broken binary'))
          child.emit('close', 127)
          return
        }
        const isVersionJson = args[0] === 'version' && args[1] === '--json'
        out.emit('data', Buffer.from(isVersionJson ? validD7 : 'ecc 0.1.0'))
        child.emit('close', 0)
      })
      return child
    }) as unknown as CliSpawnLike

    const ctx: AcquisitionContext = {
      dataDir,
      platform: 'linux',
      expectedVersion: '0.1.0',
      resolvePackagedBinariesDir: () => packaged,
      resourceManager: { downloadRegistryAssetToDirectory: vi.fn() },
      buildRuntimeEnv: async () => ({}),
      writeEnvFile: async (targetDir) => {
        writeFileSync(join(targetDir, 'env'), '# env\n')
      },
      spawnImpl,
      selfCheckTimeoutMs: 5000,
      now: () => new Date(),
      publish: () => {},
    }

    const firstActive = await acquireAndActivateBundle(ctx)
    const repairedActive = await acquireAndActivateBundle(ctx)
    // Live self-check detected damaged existing directory and activated a repaired sibling directory.
    expect(repairedActive).not.toBe(firstActive)
    expect(calls.length).toBeGreaterThanOrEqual(3)
  })

  it('degrades logger cleanly to MEMORY_ONLY ring buffer on disk write failure', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ecos-log-'))
    tempDirs.push(dir)
    const logDirAsFile = join(dir, 'occupied-dir')
    mkdirSync(logDirAsFile)
    // Configuring a directory path as log file forces writeFileSync/appendFileSync EISDIR failure.
    configureElectronLoggerFile(logDirAsFile)
    expect(getLoggerDiskMode()).toBe('MEMORY_ONLY')
    expect(() => electronLogger.error('[test] disk full fallback')).not.toThrow()
    expect(getBufferedMemoryLogs().some((l) => l.includes('disk full fallback'))).toBe(
      true,
    )
  })

  it('tracks DesktopOperationContext, ProcessSupervisor backoff, ChipViewer 5-condition gate, and Surfer 256 MiB limit', () => {
    const captured = runWithDesktopOperationContext(
      { windowId: 42, requestId: 'req-desktop-1', channel: 'app:test' },
      () => ({
        windowId: getWindowScopeId(),
        ctx: getDesktopOperationContext(),
      }),
    )
    expect(captured.windowId).toBe(42)
    expect(captured.ctx).toMatchObject({
      requestId: 'req-desktop-1',
      channel: 'app:test',
    })

    const sup = new ProcessSupervisor({
      name: 'chip-viewer',
      maxRestarts: 2,
      baseBackoffMs: 100,
    })
    sup.markStarting()
    sup.markReady()
    expect(sup.handleUnexpectedExit(1, null)).toEqual({
      shouldRestart: true,
      backoffMs: 100,
    })
    expect(sup.handleUnexpectedExit(1, null)).toEqual({
      shouldRestart: true,
      backoffMs: 200,
    })
    expect(sup.handleUnexpectedExit(1, null)).toEqual({
      shouldRestart: false,
      backoffMs: null,
    })
    expect(sup.snapshot().state).toBe('degraded')

    const viewer = new ChipViewerHealthStateMachine()
    expect(viewer.state()).toBe('disconnected')
    expect(viewer.update({ processAlive: true })).toBe('starting')
    expect(viewer.update({ ipcBound: true })).toBe('handshake_pending')
    expect(viewer.update({ handshakeOk: true })).toBe('snapshot_stale')
    expect(viewer.update({ snapshotValid: true })).toBe('starting')
    expect(viewer.update({ viewportReady: true })).toBe('ready')
    expect(viewer.update({ processAlive: false })).toBe('crashed')

    const err = new WaveformTooLargeError(MAX_SURFER_WAVEFORM_BYTES + 1)
    expect(err.statusCode).toBe(413)
    expect(err.code).toBe('WAVEFORM_FILE_TOO_LARGE')
  })

  it('preserves executableSha256 and refuses to steal a fresh empty install lock (P1-16, P1-17)', async () => {
    const parsed = parseInstallRecord({
      version: '0.1.0',
      sha256: 'a'.repeat(64),
      executableSha256: 'b'.repeat(64),
      source: 'downloaded',
      installedAt: '2026-12-19T00:00:00Z',
      selfCheck: { ok: true, detail: null },
    })
    expect(parsed?.executableSha256).toBe('b'.repeat(64))

    const dir = mkdtempSync(join(tmpdir(), 'ecos-lock-r3-'))
    tempDirs.push(dir)
    // A brand-new empty lock file MUST NOT be reclaimed before CORRUPT_LOCK_GRACE_MS.
    writeFileSync(join(dir, '.install.lock'), '')
    await expect(acquireInstallLock(dir)).rejects.toThrow(/already|in progress/i)

    // Concurrent stale-lock reclaim race check (P1-17): two callers racing on a dead-PID lock
    // MUST result in exactly ONE winner and ZERO loss of the winner's live lock!
    const raceDir = mkdtempSync(join(tmpdir(), 'ecos-lock-race-'))
    tempDirs.push(raceDir)
    writeFileSync(
      join(raceDir, '.install.lock'),
      JSON.stringify({
        pid: 999999999,
        txId: 'dead-tx',
        createdAt: new Date(0).toISOString(),
      }),
    )
    const settled = await Promise.allSettled([
      acquireInstallLock(raceDir),
      acquireInstallLock(raceDir),
    ])
    const winners = settled.filter(
      (r): r is PromiseFulfilledResult<() => Promise<void>> => r.status === 'fulfilled',
    )
    const losers = settled.filter((r) => r.status === 'rejected')
    expect(winners.length).toBe(1)
    expect(losers.length).toBe(1)
    // Winner's lock file MUST STILL exist on disk (not unlinked or renamed by loser)!
    const winnerLock = JSON.parse(
      readFileSync(join(raceDir, '.install.lock'), 'utf8'),
    ) as { pid: number }
    expect(winnerLock.pid).toBe(process.pid)
    await winners[0].value()

    // Round-6 P1-17 both-stale race: dead primary lock + dead legacy reclaim lock + dead gen=0 claim
    // MUST still yield EXACTLY ONE winner across concurrent reclaimers!
    for (let round = 0; round < 5; round++) {
      const bothStaleDir = mkdtempSync(join(tmpdir(), `ecos-lock-both-stale-${round}-`))
      tempDirs.push(bothStaleDir)
      const primaryPath = join(bothStaleDir, '.install.lock')
      writeFileSync(
        primaryPath,
        JSON.stringify({
          pid: 999999991,
          txId: `dead-primary-${round}`,
          createdAt: new Date(0).toISOString(),
        }),
      )
      const st = statSync(primaryPath)
      writeFileSync(
        join(bothStaleDir, '.install.lock.reclaim.lock'),
        JSON.stringify({ pid: 999999992, txId: `dead-legacy-${round}` }),
      )
      writeFileSync(
        join(bothStaleDir, `.install.lock.claim.${st.dev}_${st.ino}.0`),
        JSON.stringify({ pid: 999999993, txId: `dead-claim0-${round}` }),
      )
      const race3 = await Promise.allSettled([
        acquireInstallLock(bothStaleDir),
        acquireInstallLock(bothStaleDir),
        acquireInstallLock(bothStaleDir),
      ])
      const w = race3.filter(
        (r): r is PromiseFulfilledResult<() => Promise<void>> => r.status === 'fulfilled',
      )
      const l = race3.filter((r) => r.status === 'rejected')
      expect(w.length).toBe(1)
      expect(l.length).toBe(2)
      const activeLock = JSON.parse(readFileSync(primaryPath, 'utf8')) as { pid: number }
      expect(activeLock.pid).toBe(process.pid)
      await w[0].value()
    }

    // R6-15: 64 historical dead claims (gen 0..63) MUST NOT permanently exhaust reclamation!
    const exhaustedDir = mkdtempSync(join(tmpdir(), 'ecos-lock-64claims-'))
    tempDirs.push(exhaustedDir)
    const exPrimary = join(exhaustedDir, '.install.lock')
    writeFileSync(
      exPrimary,
      JSON.stringify({
        pid: 999999990,
        txId: 'dead-64',
        createdAt: new Date(0).toISOString(),
      }),
    )
    const exSt = statSync(exPrimary)
    for (let g = 0; g < 64; g++) {
      writeFileSync(
        join(exhaustedDir, `.install.lock.claim.${exSt.dev}_${exSt.ino}.${g}`),
        JSON.stringify({ pid: 999999990, txId: `dead-claim-${g}` }),
      )
    }
    const release64 = await acquireInstallLock(exhaustedDir)
    await release64()

    // R6-15: Old parseable `{}` without PID or createdAt MUST recover after CORRUPT_LOCK_GRACE_MS!
    const emptyObjDir = mkdtempSync(join(tmpdir(), 'ecos-lock-emptyobj-'))
    tempDirs.push(emptyObjDir)
    const emptyObjLock = join(emptyObjDir, '.install.lock')
    writeFileSync(emptyObjLock, '{}')
    const oldTime = new Date(Date.now() - 60_000)
    utimesSync(emptyObjLock, oldTime, oldTime)
    const releaseEmptyObj = await acquireInstallLock(emptyObjDir)
    await releaseEmptyObj()

    // R8-06: Unreadable claim entry during post-acquire cleanup MUST NOT leak the acquired lock!
    const leakDir = mkdtempSync(join(tmpdir(), 'ecos-lock-r806-'))
    tempDirs.push(leakDir)
    const leakPrimary = join(leakDir, '.install.lock')
    writeFileSync(
      leakPrimary,
      JSON.stringify({
        pid: 999999994,
        txId: 'dead-r806',
        createdAt: new Date(0).toISOString(),
      }),
    )
    const badClaimDir = join(leakDir, '.install.lock.claim.unrelated_0.0')
    mkdirSync(badClaimDir)
    await expect(acquireInstallLock(leakDir)).rejects.toThrow(/EISDIR|directory/i)
    expect(existsSync(leakPrimary)).toBe(false)
    rmSync(badClaimDir, { recursive: true, force: true })
    const releaseAfterClean = await acquireInstallLock(leakDir)
    await releaseAfterClean()

    // Stage C app-level Studio Desktop consumer verification chained from REAL Web HTTP response
    // (or direct diagnostic JSON) through REAL Electron IPC `serializeIpcError`:
    const stageCHttpPath = process.env.ECOS_STAGE_C_HTTP_BODY_PATH
    const stageCRaw = process.env.ECOS_STAGE_C_DIAGNOSTIC_JSON
    let parsedDiag: Record<string, unknown> | null = null
    if (stageCHttpPath) {
      const httpBody = JSON.parse(readFileSync(stageCHttpPath, 'utf8')) as {
        ecos_error?: unknown
        diagnostic?: Record<string, unknown>
      }
      expect(validateEcosError(httpBody.ecos_error).valid).toBe(true)
      parsedDiag = httpBody.diagnostic ?? null
    } else if (stageCRaw) {
      parsedDiag = JSON.parse(stageCRaw) as Record<string, unknown>
    }
    if (parsedDiag) {
      const bridgeErr = Object.assign(
        new Error(String(parsedDiag.summary ?? 'Plugin failed')),
        {
          code: String(parsedDiag.code ?? 'operation.compilation_failed'),
          diagnostic: parsedDiag,
        },
      )
      const ipcErrorDto = serializeIpcError(bridgeErr, 'req-stage-c-studio')
      expect(validateEcosError(ipcErrorDto.ecos_error).valid).toBe(true)
      expect(ipcErrorDto.ecos_error?.code).toBe(parsedDiag.code)
      expect(ipcErrorDto.ecos_error?.diagnostic?.code).toBe(parsedDiag.code)
      const decoded = decodeDiagnosticInput(ipcErrorDto.diagnostic)
      expect(decoded.status).toBe('native')
      expect(decoded.record).not.toBeNull()
      expect(decoded.record!.evidence.length).toBeGreaterThan(0)
      expect(decoded.record!.actions.length).toBeGreaterThan(0)
      expect(JSON.stringify(ipcErrorDto)).not.toContain('ecc_pat_')
    }
  })
})
