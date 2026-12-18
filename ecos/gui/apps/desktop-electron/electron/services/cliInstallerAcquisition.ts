import { createHash, randomUUID } from 'node:crypto'
import {
  createReadStream,
  constants as fsConstants,
  existsSync,
  lstatSync,
} from 'node:fs'
import {
  access,
  cp,
  link,
  mkdir,
  open,
  readFile,
  readlink,
  readdir,
  rename,
  rm,
  stat,
  symlink,
  unlink,
  writeFile,
} from 'node:fs/promises'
import { join } from 'node:path'
import type { CliBundleInstallRecord } from './cliInstallerArtifacts'
import {
  executableNameFor,
  readInstallRecord,
  resolveContainedSymlinkDir,
} from './cliInstallerArtifacts'
import { runSelfCheck, runVersionContractProbe, type CliSpawnLike } from './cliSelfCheck'
import { electronLogger } from './logger'

export interface AcquisitionProgressEvent {
  phase: string
  progress: number
  message: string
  error?: string | null
}

export type AcquisitionPublish = (event: AcquisitionProgressEvent) => void

export interface AcquisitionContext {
  dataDir: string
  platform: NodeJS.Platform
  expectedVersion: string
  /** Absolute path of the packaged binaries dir when embedded, else null. */
  resolvePackagedBinariesDir: () => string | null
  resourceManager: {
    downloadRegistryAssetToDirectory(request: {
      resourceId: string
      version: string
      destinationDir: string
      listener?: (event: {
        id: string
        resource_id: string
        action: 'install'
        phase: string
        progress: number
        message: string
        error: string | null
      }) => void
    }): Promise<{ version: string; sha256: string; size: number | null }>
  }
  buildRuntimeEnv: (binariesDirOverride?: string) => Promise<NodeJS.ProcessEnv>
  writeEnvFile: (
    targetDir: string,
    eccBinDir: string | null,
    libDirProbe?: string,
  ) => Promise<void>
  spawnImpl: CliSpawnLike
  selfCheckTimeoutMs: number
  now: () => Date
  publish: AcquisitionPublish
}

export async function sha256File(filePath: string): Promise<string> {
  const hash = createHash('sha256')
  const stream = createReadStream(filePath)
  await new Promise<void>((resolve, reject) => {
    stream.on('data', (chunk) => hash.update(chunk))
    stream.on('error', reject)
    stream.on('end', resolve)
  })
  return hash.digest('hex')
}

const INSTALL_LOCK_FILENAME = '.install.lock'
const INSTALL_LOCK_STALE_MS = 10 * 60 * 1000

function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException)?.code === 'EPERM'
  }
}

const CORRUPT_LOCK_GRACE_MS = 10_000

function normalizeBundleVersion(raw: string): string {
  return raw.trim().replace(/^v/i, '')
}

function matchesExpectedBundleVersion(actual: string, expected: string, allowDev = false): boolean {
  const normExpected = normalizeBundleVersion(expected)
  // P1-16: NEVER unconditionally match empty expectedVersion; only permit 'dev' in explicit non-packaged dev mode!
  if (!normExpected) return false
  if (normExpected === 'dev') return allowDev
  return normalizeBundleVersion(actual) === normExpected
}

/**
 * P1-17: Cross-process exclusive install lock preventing concurrent installers
 * from deleting each other's active staging directories.
 * Publishes lock content atomically via temp file + hard-link (NEVER exposes an empty lock file),
 * NEVER steals a live PID's lock by age, and verifies own txId before unlinking!
 */
export async function acquireInstallLock(dataDir: string): Promise<() => Promise<void>> {
  const lockPath = join(dataDir, INSTALL_LOCK_FILENAME)
  const myTxId = randomUUID()
  const payload = JSON.stringify({
    pid: process.pid,
    txId: myTxId,
    createdAt: new Date().toISOString(),
  })
  for (let attempt = 0; attempt < 2; attempt++) {
    const tmpPath = join(dataDir, `${INSTALL_LOCK_FILENAME}.${process.pid}.${myTxId}.${attempt}.tmp`)
    try {
      const handle = await open(tmpPath, 'wx', 0o600)
      try {
        await handle.writeFile(payload, 'utf8')
        await handle.sync().catch(() => undefined)
      } finally {
        await handle.close()
      }
      try {
        await link(tmpPath, lockPath)
      } finally {
        await unlink(tmpPath).catch(() => undefined)
      }
      return async () => {
        // Verify we still own this exact lock txId before unlinking (P1-17).
        try {
          const raw = await readFile(lockPath, 'utf8')
          const parsed = JSON.parse(raw) as { txId?: string }
          if (parsed.txId === myTxId) {
            await rm(lockPath, { force: true }).catch(() => undefined)
          }
        } catch {
          // Lock already gone or unreadable.
        }
      }
    } catch (error) {
      await unlink(tmpPath).catch(() => undefined)
      if ((error as NodeJS.ErrnoException)?.code !== 'EEXIST') throw error
      const existing = await readFile(lockPath, 'utf8').catch(() => '')
      let deadOwner = false
      try {
        const parsed = JSON.parse(existing) as { pid?: number; createdAt?: string }
        if (typeof parsed.pid === 'number' && Number.isInteger(parsed.pid) && parsed.pid > 0) {
          // NEVER steal a lock held by a live PID regardless of age!
          deadOwner = !isPidAlive(parsed.pid)
        } else {
          const ageMs = parsed.createdAt ? Date.now() - Date.parse(parsed.createdAt) : 0
          deadOwner = Number.isFinite(ageMs) && ageMs > INSTALL_LOCK_STALE_MS
        }
      } catch {
        // P1-17: Corrupt/empty lock file may only be reclaimed after grace period (never instantly).
        const lockStat = await stat(lockPath).catch(() => null)
        const mtimeAgeMs = lockStat ? Date.now() - lockStat.mtimeMs : 0
        deadOwner = Number.isFinite(mtimeAgeMs) && mtimeAgeMs > CORRUPT_LOCK_GRACE_MS
      }
      if (!deadOwner || attempt === 1) {
        throw new Error('Another ECC bundle installation is currently in progress')
      }
      // P1-17: Serialize stale-lock reclamation behind an exclusive `.install.reclaim.lock` mutex
      // and RE-VERIFY lockPath ownership inside that mutex so two concurrent reclaimers (A & B)
      // can NEVER let B unlink or rename A's newly acquired live lock!
      const reclaimMutexPath = join(dataDir, `${INSTALL_LOCK_FILENAME}.reclaim.lock`)
      let reclaimAcquired = false
      for (let rAttempt = 0; rAttempt < 2; rAttempt++) {
        try {
          const rHandle = await open(reclaimMutexPath, 'wx', 0o600)
          try {
            await rHandle.writeFile(
              JSON.stringify({ pid: process.pid, txId: myTxId, createdAt: new Date().toISOString() }),
              'utf8',
            )
          } finally {
            await rHandle.close()
          }
          reclaimAcquired = true
          break
        } catch (rErr) {
          if ((rErr as NodeJS.ErrnoException)?.code !== 'EEXIST') {
            throw new Error('Another ECC bundle installation is currently in progress')
          }
          const rawMutex = await readFile(reclaimMutexPath, 'utf8').catch(() => '')
          let staleMutex = false
          try {
            const parsedMutex = JSON.parse(rawMutex) as { pid?: number }
            staleMutex = typeof parsedMutex.pid === 'number' && !isPidAlive(parsedMutex.pid)
          } catch {
            const st = await stat(reclaimMutexPath).catch(() => null)
            staleMutex = Boolean(st && Date.now() - st.mtimeMs > CORRUPT_LOCK_GRACE_MS)
          }
          if (!staleMutex || rAttempt === 1) {
            throw new Error('Another ECC bundle installation is currently in progress')
          }
          await unlink(reclaimMutexPath).catch(() => undefined)
        }
      }
      if (!reclaimAcquired) {
        throw new Error('Another ECC bundle installation is currently in progress')
      }
      try {
        // Re-read lockPath INSIDE the exclusive reclaim mutex before unlinking!
        const recheckedRaw = await readFile(lockPath, 'utf8').catch(() => null)
        if (recheckedRaw !== null) {
          let stillDead = false
          try {
            const parsedAgain = JSON.parse(recheckedRaw) as { pid?: number; createdAt?: string }
            if (typeof parsedAgain.pid === 'number' && Number.isInteger(parsedAgain.pid) && parsedAgain.pid > 0) {
              stillDead = !isPidAlive(parsedAgain.pid)
            } else {
              const ageMs = parsedAgain.createdAt ? Date.now() - Date.parse(parsedAgain.createdAt) : 0
              stillDead = Number.isFinite(ageMs) && ageMs > INSTALL_LOCK_STALE_MS
            }
          } catch {
            const lockStat = await stat(lockPath).catch(() => null)
            const mtimeAgeMs = lockStat ? Date.now() - lockStat.mtimeMs : 0
            stillDead = Number.isFinite(mtimeAgeMs) && mtimeAgeMs > CORRUPT_LOCK_GRACE_MS
          }
          if (!stillDead) {
            throw new Error('Another ECC bundle installation is currently in progress')
          }
          await unlink(lockPath).catch(() => undefined)
        }
      } finally {
        await unlink(reclaimMutexPath).catch(() => undefined)
      }
    }
  }
  throw new Error('Unable to acquire ECC bundle install lock')
}

/**
 * P1-17: Startup-safe temp cleanup that acquires the cross-process install lock first
 * and skips silently if an active installation holds the lock.
 */
export async function tryCleanupTempInstallsLocked(dataDir: string): Promise<void> {
  await mkdir(dataDir, { recursive: true }).catch(() => undefined)
  let releaseLock: (() => Promise<void>) | null = null
  try {
    releaseLock = await acquireInstallLock(dataDir)
  } catch {
    // Another installer is active; NEVER touch temp directories while lock is held!
    return
  }
  try {
    await cleanupTempInstalls(dataDir)
  } finally {
    await releaseLock()
  }
}

/** Remove stale staging dirs and temp links left by crashed runs (caller must hold install lock). */
export async function cleanupTempInstalls(dataDir: string): Promise<void> {
  let entries: string[]
  try {
    entries = await readdir(dataDir)
  } catch {
    return
  }
  for (const entry of entries) {
    if (!entry.startsWith('.tmp-') && !entry.startsWith('.current-')) continue
    electronLogger.info('[cli-installer] Removing stale temp entry %s', entry)
    await rm(join(dataDir, entry), { force: true, recursive: true }).catch(
      () => undefined,
    )
  }
}

/** Atomically point `current` at `versionDirName` via rename. */
export async function switchCurrent(
  dataDir: string,
  versionDirName: string,
): Promise<void> {
  const linkPath = join(dataDir, 'current')
  const tempLink = join(dataDir, `.current-${randomUUID()}`)
  await symlink(versionDirName, tempLink)
  try {
    await rename(tempLink, linkPath)
  } catch (error) {
    await rm(tempLink, { force: true }).catch(() => undefined)
    throw error
  }
}

/**
 * Run the full install pipeline: stage the bundle (copy embedded binaries or
 * download the pinned registry asset), validate its layout, run the ECC
 * self-check, then atomically place and activate it. Returns the active
 * version directory.
 */
export async function acquireAndActivateBundle(ctx: AcquisitionContext): Promise<string> {
  await mkdir(ctx.dataDir, { recursive: true })
  // P1-17: hold cross-process lock BEFORE cleanupTempInstalls and use unique tx staging dir.
  const releaseLock = await acquireInstallLock(ctx.dataDir)
  const stagingDir = join(ctx.dataDir, `.tmp-${process.pid}-${randomUUID().slice(0, 8)}`)
  try {
    await cleanupTempInstalls(ctx.dataDir)

    ctx.publish({
      phase: 'preparing',
      progress: 0.02,
      message: 'Preparing ECC bundle install...',
    })
    await rm(stagingDir, { force: true, recursive: true })
    await mkdir(stagingDir, { recursive: true })
    let placedDir: string | null = null
    try {
      const versionDirName = await acquireBundleInto(ctx, stagingDir)
      // finalize owns staging placement; the single switchCurrent here is the
      // only activation point, and superseded directories are deleted after it.
      const { name, staleDir, placedPath } = await finalizeStagedBundle(
        ctx,
        stagingDir,
        versionDirName,
      )
      placedDir = placedPath
      await switchCurrent(ctx.dataDir, name)
      if (staleDir) {
        await rm(staleDir, { force: true, recursive: true }).catch(() => undefined)
      }
    } catch (error) {
      await rm(stagingDir, { force: true, recursive: true }).catch(() => undefined)
      // A placed-but-unactivated directory would otherwise leak on every retry.
      if (placedDir) {
        await rm(placedDir, { force: true, recursive: true }).catch(() => undefined)
      }
      throw error
    }
    const activeTarget = await readlink(join(ctx.dataDir, 'current')).catch(() => null)
    if (!activeTarget) {
      throw new Error('ECC bundle install did not produce an active version')
    }
    return join(ctx.dataDir, activeTarget)
  } finally {
    await releaseLock()
  }
}

/** Copy or download the bundle into `stagingDir` and validate its layout. */
async function acquireBundleInto(
  ctx: AcquisitionContext,
  stagingDir: string,
): Promise<string> {
  const stagingBinaries = join(stagingDir, 'binaries')

  ctx.publish({
    phase: 'copying',
    progress: 0.05,
    message: 'Copying the embedded ECC bundle...',
  })
  let sha256: string
  const packagedDir = ctx.resolvePackagedBinariesDir()
  if (packagedDir) {
    await cp(packagedDir, stagingBinaries, {
      recursive: true,
      verbatimSymlinks: true,
    })
    sha256 = await sha256File(join(packagedDir, executableNameFor(ctx.platform)))
  } else {
    ctx.publish({
      phase: 'downloading',
      progress: 0.05,
      message: 'Downloading the ECC bundle...',
    })
    const downloaded = await ctx.resourceManager.downloadRegistryAssetToDirectory({
      resourceId: 'tool:ecc',
      version: ctx.expectedVersion,
      destinationDir: stagingBinaries,
      listener: (event) => {
        // Resource-manager events are intermediate only; 'done'/'cancelled'
        // here describe the download, not the whole install, and terminal
        // events are owned by the caller.
        if (
          event.phase === 'done' ||
          event.phase === 'cancelled' ||
          event.phase === 'error'
        )
          return
        ctx.publish({
          phase: event.phase,
          progress: Math.max(event.progress, 0.05),
          message: event.message,
          error: event.error,
        })
      },
    })
    sha256 = downloaded.sha256
  }

  const eccExecutable = join(stagingBinaries, executableNameFor(ctx.platform))
  const internalDir = join(stagingBinaries, '_internal')
  await access(eccExecutable, fsConstants.X_OK).catch(() => {
    throw new Error(
      `The acquired ECC bundle is invalid: ${eccExecutable} is missing or not executable`,
    )
  })
  if (!existsSync(internalDir)) {
    throw new Error(`The acquired ECC bundle is invalid: ${internalDir} is missing`)
  }

  ctx.publish({
    phase: 'self-check',
    progress: 0.6,
    message: 'Running the ECC self-check...',
  })
  const runtimeEnv = await ctx.buildRuntimeEnv(stagingBinaries)
  const selfCheck = await runSelfCheck(
    ctx.spawnImpl,
    eccExecutable,
    runtimeEnv,
    ctx.selfCheckTimeoutMs,
  )
  // Frozen invariant #10 (FI-13): self-check failure MUST refuse activation and preserve previous active binding.
  if (!selfCheck.ok) {
    throw new Error(
      `ECC bundle self-check failed (refusing activation): ${selfCheck.detail || 'unknown self-check failure'}`,
    )
  }
  // P1-16: Wire strict 7-field ADR-D7 version contract probe + expectedVersion binding into activation path!
  const contractProbe = await runVersionContractProbe(
    ctx.spawnImpl,
    eccExecutable,
    runtimeEnv,
    ctx.selfCheckTimeoutMs,
  )
  if (!contractProbe.ok) {
    throw new Error(
      `ECC bundle version contract probe failed (refusing activation): ${contractProbe.detail}`,
    )
  }
  if (!matchesExpectedBundleVersion(contractProbe.contract.version, ctx.expectedVersion, ctx.resolvePackagedBinariesDir() === null)) {
    throw new Error(
      `ECC bundle version mismatch (refusing activation): expected ${ctx.expectedVersion}, got ${contractProbe.contract.version}`,
    )
  }
  const executableSha256 = await sha256File(eccExecutable)
  const versionDirName = `${ctx.expectedVersion}-${sha256.slice(0, 8)}`
  const record: CliBundleInstallRecord = {
    version: ctx.expectedVersion,
    sha256,
    executableSha256,
    source: packagedDir ? 'bundled' : 'downloaded',
    installedAt: ctx.now().toISOString(),
    selfCheck,
  }
  await writeFile(
    join(stagingDir, 'install.json'),
    `${JSON.stringify(record, null, 2)}\n`,
  )
  // The env file itself is written by finalizeStagedBundle once the final
  // directory name is known — the repair path activates a unique sibling
  // directory, and the env file must reference its own directory.
  return versionDirName
}

/**
 * Move a fully staged bundle into its content-addressed version directory
 * and return the name to activate plus (on repair) the superseded directory
 * to delete after activation. A valid identical install is kept (its env
 * file is refreshed); a damaged or self-check-failed one stays in place
 * while the fresh copy installs under a unique sibling name, and is deleted
 * only after the caller has switched `current` — so `current` never dangles.
 * The env file is written here against the final directory so it always
 * references its own binaries.
 */
async function finalizeStagedBundle(
  ctx: AcquisitionContext,
  stagingDir: string,
  versionDirName: string,
): Promise<{ name: string; staleDir: string | null; placedPath: string | null }> {
  const versionDir = join(ctx.dataDir, versionDirName)
  // Only treat an existing entry as a keepable install when it physically
  // resolves inside the bundle home (a symlinked version path must not
  // redirect env writes outside it).
  let entryExists = false
  try {
    lstatSync(versionDir)
    entryExists = true
  } catch {
    entryExists = false
  }
  let containedVersionDir: string | null = null
  if (entryExists) {
    containedVersionDir = resolveContainedSymlinkDir(versionDir, ctx.dataDir)
  }
  if (containedVersionDir) {
    const existing = await readInstallRecord(containedVersionDir, ctx.platform)
    // P1-16: NEVER trust recorded install.json selfCheck blindly; re-compute executable SHA-256
    // and run both live self-check + strict 7-field ADR-D7 contract probe before reusing.
    let existingHealthy = false
    if ('record' in existing && existing.record.selfCheck.ok) {
      const existingBinaries = join(containedVersionDir, 'binaries')
      const existingExe = join(existingBinaries, executableNameFor(ctx.platform))
      const executableOk = await access(existingExe, fsConstants.X_OK)
        .then(() => existsSync(join(existingBinaries, '_internal')))
        .catch(() => false)
      if (executableOk) {
        // P1-16: Require trusted persisted executableSha256 (or bundled sha256); never skip digest verification!
        const expectedExeSha =
          existing.record.executableSha256 ??
          (existing.record.source === 'bundled' ? existing.record.sha256 : null)
        const actualExeSha = await sha256File(existingExe).catch(() => null)
        const digestMatches = Boolean(expectedExeSha) && actualExeSha === expectedExeSha
        if (digestMatches) {
          const existingEnv = await ctx.buildRuntimeEnv(existingBinaries)
          const liveCheck = await runSelfCheck(
            ctx.spawnImpl,
            existingExe,
            existingEnv,
            ctx.selfCheckTimeoutMs,
          )
          if (liveCheck.ok) {
            const contractCheck = await runVersionContractProbe(
              ctx.spawnImpl,
              existingExe,
              existingEnv,
              ctx.selfCheckTimeoutMs,
            )
            existingHealthy =
              contractCheck.ok &&
              matchesExpectedBundleVersion(contractCheck.contract.version, ctx.expectedVersion, ctx.resolvePackagedBinariesDir() === null)
          }
        }
      }
    }
    if (existingHealthy) {
      await rm(stagingDir, { force: true, recursive: true })
      await ctx.writeEnvFile(versionDir, join(versionDir, 'binaries'))
      electronLogger.info(
        '[cli-installer] ECC bundle %s already installed and re-verified; keeping it',
        versionDirName,
      )
      ctx.publish({
        phase: 'switching',
        progress: 0.95,
        message: 'Activating the ECC bundle...',
      })
      return { name: versionDirName, staleDir: null, placedPath: null }
    }
    electronLogger.info(
      '[cli-installer] Replacing %s: %s',
      versionDirName,
      'record' in existing ? 'recorded self-check failed' : existing.error,
    )
    const repairedName = `${versionDirName}-${randomUUID().slice(0, 8)}`
    // The _internal probe reads the staged copy, which has identical
    // content to what the final directory will contain.
    await ctx.writeEnvFile(
      stagingDir,
      join(ctx.dataDir, repairedName, 'binaries'),
      join(stagingDir, 'binaries', '_internal'),
    )
    await rename(stagingDir, join(ctx.dataDir, repairedName))
    ctx.publish({
      phase: 'switching',
      progress: 0.95,
      message: 'Activating the repaired ECC bundle...',
    })
    return {
      name: repairedName,
      staleDir: versionDir,
      placedPath: join(ctx.dataDir, repairedName),
    }
  }
  await ctx.writeEnvFile(
    stagingDir,
    join(ctx.dataDir, versionDirName, 'binaries'),
    join(stagingDir, 'binaries', '_internal'),
  )
  await rename(stagingDir, versionDir)

  ctx.publish({
    phase: 'switching',
    progress: 0.95,
    message: 'Activating the ECC bundle...',
  })
  return {
    name: versionDirName,
    staleDir: null,
    placedPath: join(ctx.dataDir, versionDirName),
  }
}
