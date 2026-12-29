import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  configureElectronLoggerFile,
  createElectronLogger,
  electronLogger,
  flushElectronLogger,
  resetElectronLoggerFileForTest,
} from './logger'

async function createTempDirectory(prefix: string): Promise<string> {
  return await mkdtemp(join(tmpdir(), prefix))
}

function createConsoleSink() {
  return {
    debug: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
  }
}

function stripAnsi(value: string): string {
  // oxlint-disable-next-line no-control-regex -- ANSI escape sequences contain ESC.
  return value.replace(/\x1b\[[0-9;]*m/g, '')
}

function localTestDate(): Date {
  return new Date(2026, 4, 12, 16, 36, 17, 209)
}

describe('createElectronLogger', () => {
  const tempDirectories: string[] = []

  afterEach(async () => {
    resetElectronLoggerFileForTest()
    await Promise.all(
      tempDirectories
        .splice(0)
        .map((directory) => rm(directory, { force: true, recursive: true })),
    )
  })

  it('colors terminal output when color mode is auto and the stream is a TTY', () => {
    const consoleSink = createConsoleSink()
    const logger = createElectronLogger({
      consoleSink,
      env: {
        ECOS_ELECTRON_LOG_LEVEL: 'info',
        ECOS_LOG_COLOR: 'auto',
      },
      isTty: true,
      now: localTestDate,
    })

    logger.warn('[tile] Missing layout JSON: /tmp/project/route.json')

    expect(consoleSink.warn).toHaveBeenCalledWith(expect.stringContaining('\x1b['))
    expect(stripAnsi(consoleSink.warn.mock.calls[0]?.[0] ?? '')).toContain(
      '16:36:17 WARN',
    )
  })

  it('keeps terminal output plain when color is disabled or unavailable', () => {
    for (const env of [
      { ECOS_ELECTRON_LOG_LEVEL: 'info', ECOS_LOG_COLOR: 'never' },
      { ECOS_ELECTRON_LOG_LEVEL: 'info', NO_COLOR: '1' },
    ]) {
      const consoleSink = createConsoleSink()
      const logger = createElectronLogger({
        consoleSink,
        env,
        isTty: true,
        now: localTestDate,
      })

      logger.warn('[tile] Missing layout JSON: /tmp/project/route.json')

      expect(consoleSink.warn).toHaveBeenCalledWith(expect.not.stringContaining('\x1b['))
    }

    const consoleSink = createConsoleSink()
    const logger = createElectronLogger({
      consoleSink,
      env: {
        ECOS_ELECTRON_LOG_LEVEL: 'info',
        ECOS_LOG_COLOR: 'auto',
      },
      isTty: false,
      now: localTestDate,
    })

    logger.warn('[tile] Missing layout JSON: /tmp/project/route.json')

    expect(consoleSink.warn).toHaveBeenCalledWith(expect.not.stringContaining('\x1b['))
  })

  it('writes complete plain text records to the file sink', () => {
    const consoleSink = createConsoleSink()
    const fileSink = vi.fn()
    const logger = createElectronLogger({
      consoleSink,
      env: {
        ECOS_ELECTRON_LOG_LEVEL: 'error',
        ECOS_LOG_COLOR: 'always',
      },
      fileSink,
      isTty: true,
      now: () => new Date('2026-05-12T08:36:17.209Z'),
    })
    const error = new Error('missing layout')
    error.stack = 'Error: missing layout\n    at generateTiles'

    logger.debug('[tile] Preparing cache at %s', '/tmp/cache')
    logger.error('[tile] Tile generation failed', error)

    expect(consoleSink.debug).not.toHaveBeenCalled()
    expect(fileSink).toHaveBeenCalledWith(
      '2026-05-12T08:36:17.209Z DEBUG [tile] Preparing cache at /tmp/cache',
    )
    expect(fileSink).toHaveBeenCalledWith(
      expect.stringContaining(
        '2026-05-12T08:36:17.209Z ERROR [tile] Tile generation failed Error: missing layout',
      ),
    )
    expect(fileSink).toHaveBeenCalledWith(
      expect.stringContaining('Error: missing layout\n    at generateTiles'),
    )
    for (const call of fileSink.mock.calls) {
      expect(call[0]).not.toContain('\x1b[')
    }
  })

  it('logs status lines to the terminal even when the normal console level is warning', () => {
    const consoleSink = createConsoleSink()
    const logger = createElectronLogger({
      consoleSink,
      env: {},
      isTty: false,
      now: localTestDate,
    })

    logger.info('[api] Hidden by default')
    logger.status('[desktop] Logs: %s', '/tmp/ecos/main.log')

    expect(consoleSink.info).toHaveBeenCalledTimes(1)
    expect(consoleSink.info).toHaveBeenCalledWith(
      '16:36:17 INFO  [desktop] Logs: /tmp/ecos/main.log',
    )
  })

  it('keeps file logging when the terminal write fails with EIO or EPIPE', () => {
    const fileSink = vi.fn()
    const broken = Object.assign(new Error('write EIO'), { code: 'EIO' })
    const consoleSink = {
      debug: vi.fn(),
      error: vi.fn(() => {
        throw broken
      }),
      info: vi.fn(),
      warn: vi.fn(),
    }
    const logger = createElectronLogger({
      consoleSink,
      env: { ECOS_ELECTRON_LOG_LEVEL: 'error' },
      fileSink,
      isTty: true,
      now: () => new Date('2026-05-12T08:36:17.209Z'),
    })

    expect(() => logger.error('[desktop] Failed to launch main window')).not.toThrow()
    expect(fileSink).toHaveBeenCalledWith(
      '2026-05-12T08:36:17.209Z ERROR [desktop] Failed to launch main window',
    )

    const pipe = Object.assign(new Error('write EPIPE'), { code: 'EPIPE' })
    consoleSink.error.mockImplementation(() => {
      throw pipe
    })
    expect(() => logger.error('[desktop] status after hangup')).not.toThrow()
  })

  it('still throws unexpected console write failures', () => {
    const consoleSink = {
      debug: vi.fn(),
      error: vi.fn(() => {
        throw new Error('disk full')
      }),
      info: vi.fn(),
      warn: vi.fn(),
    }
    const logger = createElectronLogger({
      consoleSink,
      env: { ECOS_ELECTRON_LOG_LEVEL: 'error' },
      isTty: false,
      now: localTestDate,
    })

    expect(() => logger.error('[desktop] unexpected sink failure')).toThrow('disk full')
  })

  it('writes configured file logs to one launch session file', async () => {
    const directory = await createTempDirectory('ecos-logger-session-')
    tempDirectories.push(directory)
    const sessionFilePath = join(
      directory,
      'logs',
      'sessions',
      '20260512-223000-1234',
      'main.log',
    )
    configureElectronLoggerFile(sessionFilePath)

    electronLogger.info('[desktop] Launch message for %s', 'debugging')
    await flushElectronLogger()

    const sessionContent = await readFile(sessionFilePath, 'utf8')
    expect(sessionContent).toContain('INFO [desktop] Launch message for debugging')
  })
})
