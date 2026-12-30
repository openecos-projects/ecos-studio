import { gzipSync } from 'node:zlib'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  readOptionalProjectTextFileChunk,
  readOptionalProjectTextFileTail,
  readProjectTextFile,
  resolveProjectFilePath,
  writeProjectTextFile,
} from './projectFiles'

const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window')

function setWindow(value: unknown) {
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value,
    writable: true,
  })
}

function restoreWindow() {
  if (originalWindow) {
    Object.defineProperty(globalThis, 'window', originalWindow)
    return
  }

  delete (globalThis as { window?: unknown }).window
}

describe('projectFiles', () => {
  afterEach(() => {
    restoreWindow()
    vi.restoreAllMocks()
  })

  it('resolves relative project file paths through the project root', () => {
    expect(resolveProjectFilePath('home/flow.json', '/workspace/demo')).toBe(
      '/workspace/demo/home/flow.json',
    )
    expect(
      resolveProjectFilePath('/workspace/demo/home/flow.json', '/workspace/demo'),
    ).toBe('/workspace/demo/home/flow.json')
  })

  it('delegates text reads and writes through the desktop bridge', async () => {
    const readProjectText = vi.fn().mockResolvedValue('{"steps":[]}')
    const readOptionalProjectTextTail = vi.fn().mockResolvedValue({
      content: 'tail',
      truncated: true,
      sizeBytes: 4096,
    })
    const readOptionalProjectTextChunk = vi.fn().mockResolvedValue({
      content: 'complete log',
      eof: true,
      nextOffsetBytes: 12,
      sizeBytes: 12,
    })
    const writeProjectText = vi.fn().mockResolvedValue(undefined)

    setWindow({
      ecosDesktop: {
        workspace: {
          readProjectTextFile: readProjectText,
          readOptionalProjectTextFileTail: readOptionalProjectTextTail,
          readOptionalProjectTextFileChunk: readOptionalProjectTextChunk,
          writeProjectTextFile: writeProjectText,
        },
      },
    })

    await expect(
      readProjectTextFile('home/flow.json', { projectPath: '/workspace/demo' }),
    ).resolves.toBe('{"steps":[]}')
    await expect(
      readOptionalProjectTextFileTail('logs/run.log', 64, {
        projectPath: '/workspace/demo',
      }),
    ).resolves.toEqual({
      content: 'tail',
      truncated: true,
      sizeBytes: 4096,
    })
    await expect(
      readOptionalProjectTextFileChunk('logs/run.log', 0, 262144, {
        projectPath: '/workspace/demo',
      }),
    ).resolves.toMatchObject({
      content: 'complete log',
      eof: true,
    })
    await expect(
      writeProjectTextFile('home/parameters.json', '{"PDK":"ics55"}', {
        projectPath: '/workspace/demo',
      }),
    ).resolves.toBeUndefined()

    expect(readProjectText).toHaveBeenCalledWith('/workspace/demo/home/flow.json')
    expect(readOptionalProjectTextTail).toHaveBeenCalledWith(
      '/workspace/demo/logs/run.log',
      64,
    )
    expect(readOptionalProjectTextChunk).toHaveBeenCalledWith(
      '/workspace/demo/logs/run.log',
      0,
      262144,
    )
    expect(writeProjectText).toHaveBeenCalledWith(
      '/workspace/demo/home/parameters.json',
      '{"PDK":"ics55"}',
    )
  })

  it('decompresses gzip project text files before returning content', async () => {
    const payload = '{"schema":"ecc.view.v1","kind":"sites","data":[]}'
    const readProjectBinary = vi
      .fn()
      .mockResolvedValue(Uint8Array.from(gzipSync(Buffer.from(payload, 'utf8'))))
    const readProjectText = vi.fn()

    setWindow({
      ecosDesktop: {
        workspace: {
          readProjectTextFile: readProjectText,
          readProjectBinaryFile: readProjectBinary,
        },
      },
    })

    await expect(
      readProjectTextFile('gcd_view/tech/sites.json.gz', {
        projectPath: '/workspace/demo',
      }),
    ).resolves.toBe(payload)

    expect(readProjectBinary).toHaveBeenCalledWith(
      '/workspace/demo/gcd_view/tech/sites.json.gz',
    )
    expect(readProjectText).not.toHaveBeenCalled()
  })
})
