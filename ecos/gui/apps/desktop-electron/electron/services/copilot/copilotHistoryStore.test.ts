import { mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { CopilotStoredTurn } from '@ecos-studio/shared'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { CopilotHistoryStore } from './copilotHistoryStore'

let dir: string
let store: CopilotHistoryStore
const workspace = '/work/ws'

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'copilot-history-'))
  store = new CopilotHistoryStore(dir)
})

afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

function turn(runId: string): CopilotStoredTurn {
  return {
    runId,
    prompt: 'Inspect sk-secret123',
    text: 'Found Bearer secret-value.',
    context: {
      workspacePath: workspace,
      projectRoot: '/work',
      workspaceId: 'ws',
      projectId: 'work',
    },
    traces: [],
    actions: [],
    candidates: [],
    state: 'completed',
    captures: [],
  }
}

describe('Copilot history store', () => {
  it('atomically writes private redacted history, preserves capture metadata and clears only the named workspace', async () => {
    const path = join(dir, 'copilot-history.json')
    const capture = {
      id: 'capture',
      step: 'route',
      outputPath: '/work/ws/route.png',
      byteLength: 11,
      dataUrl: 'data:image/png;base64,private-blob',
    }
    await Promise.all([
      store.append('/work/ws/../ws', { ...turn('a'), captures: [capture] }),
      store.append('/work/other', turn('b')),
    ])
    expect(await readdir(dir)).toEqual(['copilot-history.json'])
    if (process.platform !== 'win32') expect((await stat(path)).mode & 0o777).toBe(0o600)
    expect(await readFile(path, 'utf8')).not.toMatch(
      /sk-secret123|secret-value|dataUrl|private-blob/,
    )
    const reopened = new CopilotHistoryStore(dir)
    expect(await reopened.get(workspace)).toMatchObject([
      {
        runId: 'a',
        prompt: 'Inspect [REDACTED]',
        captures: [{ outputPath: capture.outputPath, step: 'route' }],
      },
    ])
    expect(await reopened.get('/work/other')).toMatchObject([{ runId: 'b' }])
    await reopened.clear(workspace)
    expect(await reopened.get(workspace)).toEqual([])
    expect(await reopened.get('/work/other')).toHaveLength(1)
  })

  it('keeps the most recent 40 turns and 20 workspaces in serialized writes', async () => {
    await Promise.all(
      Array.from({ length: 41 }, (_, index) =>
        store.append(workspace, turn(String(index))),
      ),
    )
    expect((await store.get(workspace)).map(({ runId }) => runId)).toEqual(
      Array.from({ length: 40 }, (_, index) => String(index + 1)),
    )
    await Promise.all(
      Array.from({ length: 20 }, (_, index) =>
        store.append(join(dir, String(index)), turn(String(index))),
      ),
    )
    expect(await store.get(workspace)).toEqual([])
    expect(await store.get(join(dir, '19'))).toHaveLength(1)
  })

  it('recovers from a truncated history file', async () => {
    await writeFile(join(dir, 'copilot-history.json'), '{')
    expect(await store.get(workspace)).toEqual([])
    await store.append(workspace, turn('new'))
    expect(await store.get(workspace)).toMatchObject([{ runId: 'new' }])
  })
})
