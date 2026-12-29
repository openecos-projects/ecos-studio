import type { App } from 'electron'
import { appendFileSync, readdirSync } from 'node:fs'
import { electronLogger } from '../services/logger'

export interface ProcessDiagnosticsOptions {
  sessionLogPath?: string
  /** Synchronous writer used for termination paths where async logs are lost. */
  syncWrite?: (line: string) => void
  /** Optional graceful termination handler invoked on first SIGTERM/SIGINT/SIGQUIT. */
  onTerminationSignal?: (signal: NodeJS.Signals) => void
}

const TERMINATION_SIGNALS = ['SIGTERM', 'SIGINT', 'SIGQUIT'] as const

export function installProcessDiagnostics(
  app: App,
  options: ProcessDiagnosticsOptions = {},
): void {
  let fatalLatched = false
  const syncWrite =
    options.syncWrite ??
    ((line: string): void => {
      try {
        if (options.sessionLogPath) appendFileSync(options.sessionLogPath, `${line}\n`)
      } catch {
        // The logs directory may be unavailable; the crash dump still lands.
      }
    })

  // Monitor only: keep Node/Electron's default uncaught-error handling intact.
  process.on('uncaughtExceptionMonitor', (error, origin) => {
    electronLogger.error('[desktop] Uncaught %s', origin, error)
    if (!fatalLatched) {
      fatalLatched = true
      const record = JSON.stringify({
        event: 'desktop.fatal',
        origin,
        name: error instanceof Error ? error.name : 'Error',
        message:
          error instanceof Error
            ? error.message.slice(0, 500)
            : String(error).slice(0, 500),
        timestamp: new Date().toISOString(),
      })
      syncWrite(record)
    }
  })
  process.on('exit', (code) => {
    electronLogger.info('[desktop] Process exiting: code=%s', code)
  })
  for (const signal of TERMINATION_SIGNALS) {
    const onSignal = (): void => {
      const line = `[desktop] Received ${signal} at ${new Date().toISOString()}`
      electronLogger.warn(line)
      syncWrite(line)
      if (!fatalLatched) {
        fatalLatched = true
        if (options.onTerminationSignal) {
          options.onTerminationSignal(signal)
          return
        }
      }
      // Never call process.removeAllListeners(signal) — remove only THIS listener
      // so sibling graceful-shutdown listeners remain intact.
      process.off(signal, onSignal)
      if (typeof app.exit === 'function' && options.onTerminationSignal) {
        app.exit(1)
        return
      }
      process.kill(process.pid, signal)
    }
    process.on(signal, onSignal)
  }
  app.on('before-quit', () => {
    electronLogger.info('[desktop] Quit requested')
  })
  app.on('render-process-gone', (_event, contents, details) => {
    electronLogger.error(
      '[desktop] Renderer %s exited: reason=%s code=%s',
      contents.id,
      details.reason,
      details.exitCode,
    )
  })
  app.on('child-process-gone', (_event, details) => {
    electronLogger.error(
      '[desktop] Child %s exited: reason=%s code=%s',
      details.type,
      details.reason,
      details.exitCode,
    )
  })
}

/** Report native crash dumps left by a previous session so exits stay traceable. */
export function reportPreviousCrashDumps(reportsDirectory: string): void {
  let dumps: string[] = []
  try {
    dumps = readdirSync(reportsDirectory).filter((name) => name.endsWith('.dmp'))
  } catch {
    return
  }
  if (dumps.length === 0) return
  electronLogger.error(
    '[desktop] %s native crash dump(s) from a previous session: %s',
    dumps.length,
    dumps.slice(-5).join(', '),
  )
}
