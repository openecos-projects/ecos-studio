import { mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { CopilotStoredTurn } from '@ecos-studio/shared'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { CopilotHistoryStore } from './copilotHistoryStore'
import { CopilotHistoryRecorder } from './copilotHistoryRecorder'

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
  it.each(['structured', 'codex', 'claude', 'ecc text'])(
    'stores a redacted %s sweep result across reloads',
    async (shape) => {
      const recorder = new CopilotHistoryRecorder(
        'sweep',
        'Compare',
        turn('sweep').context,
      )
      const metrics = {
        wnsNs: -0.1,
        tnsNs: null,
        coreAreaUm2: 100,
        utilization: null,
        drcCount: 0,
        lvsClean: true,
        wirelengthUm: null,
      }
      const comparison = {
        baselineWorkspaceId: 'ws',
        baseline: { workspaceId: 'ws', status: 'succeeded', metrics },
        objectives: ['wns'],
        candidates: [
          {
            workspaceId: 'cand_one',
            status: 'succeeded',
            metrics: { ...metrics, wnsNs: 0.05 },
            paretoOptimal: true,
            dominatedBy: [],
            paramDiffs: [
              { param: 'api_key', baseline: null, candidate: 'sk-local-test-token' },
            ],
          },
        ],
        paretoFrontier: ['cand_one'],
        recommendedCandidateId: 'cand_one',
        rationale: 'Chosen for timing.',
        adoptRequiresConfirmation: true,
        extra: 'unrelated tool metadata',
      }
      const content = [{ type: 'text', text: JSON.stringify(comparison) }]
      const result = {
        structured: { structuredContent: comparison },
        codex: { structured_content: comparison },
        claude: content,
        'ecc text': { content },
      }[shape]
      for (const [id, name, ok, value] of [
        [
          'malformed',
          'ecc_sweep_compare',
          true,
          {
            ...comparison,
            baseline: { ...comparison.baseline, metrics: { ...metrics, wnsNs: 'bad' } },
          },
        ],
        [
          'error',
          'ecc_sweep_compare',
          true,
          { isError: true, structuredContent: comparison },
        ],
        ['failed', 'ecc_sweep_compare', false, result],
        ['unrelated', 'ecc_report', true, {}],
        [
          'valid',
          shape === 'claude' ? 'mcp__ecc__ecc_sweep_compare' : 'ecc_sweep_compare',
          true,
          result,
        ],
      ] as const) {
        recorder.record({ type: 'tool.call', id, name, source: 'ecc-mcp', args: {} })
        recorder.record({ type: 'tool.result', id, ok, durationMs: 1, result: value })
      }
      expect(recorder.turn.sweepComparisons).toHaveLength(1)
      recorder.turn.traces = recorder.turn.traces.slice(-1)
      await store.append(workspace, recorder.turn)
      const file = await readFile(join(dir, 'copilot-history.json'), 'utf8')
      expect(file).not.toMatch(/unrelated tool metadata|sk-local-test-token/)
      const reopened = new CopilotHistoryStore(dir)
      expect(await reopened.get(workspace)).toMatchObject([
        {
          sweepComparisons: [
            {
              baselineWorkspaceId: 'ws',
              recommendedCandidateId: 'cand_one',
              candidates: [
                {
                  metrics: { wnsNs: 0.05, tnsNs: null },
                  paramDiffs: [
                    { param: 'api_key', baseline: null, candidate: '[REDACTED]' },
                  ],
                },
              ],
            },
          ],
          traces: [
            { result: { result: { baselineWorkspaceId: 'ws', candidateCount: 1 } } },
          ],
        },
      ])
      expect(await reopened.get('/work/other')).toEqual([])
    },
  )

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
    const backups = (await readdir(dir)).filter((name) =>
      /^copilot-history\.corrupt\.\d+\.json$/.test(name),
    )
    expect(backups).toHaveLength(1)
    expect(await readFile(join(dir, backups[0]!), 'utf8')).toBe('{')
    await store.append(workspace, turn('new'))
    expect(await store.get(workspace)).toMatchObject([{ runId: 'new' }])
  })
})
it('migrates legacy records and isolates appends, clearing, and deletion', async () => {
  await store.append(workspace, turn('first'))
  const path = join(dir, 'copilot-history.json')
  const [[key, data]] = JSON.parse(await readFile(path, 'utf8'))
  await writeFile(path, JSON.stringify([[key, data.threads[0].turns]]))
  const { id } = await store.createThread(workspace, 'repair')
  await store.append(workspace, turn('second'), id)
  expect(await store.get(workspace)).toMatchObject([{ runId: 'first' }])
  expect(await store.getThread(workspace, id)).toMatchObject([{ runId: 'second' }])
  await store.clear(workspace, id)
  expect(await store.getThread(workspace, id)).toEqual([])
  expect(await store.get(workspace)).toHaveLength(1)
  await store.deleteThread(workspace, id)
  expect(await store.listThreads(workspace)).toEqual([
    { id: 'default', title: '默认对话' },
  ])
})
