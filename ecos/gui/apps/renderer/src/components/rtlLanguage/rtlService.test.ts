import { beforeEach, expect, it, vi } from 'vitest'
import type { IndexRequest } from './rtlIndex.worker'
import { readRtlSources, RtlService } from './rtlService'
import type { RtlQuery } from './rtlTypes'

const { read, sent, terminate, fail } = vi.hoisted(() => ({
  read: vi.fn(),
  sent: vi.fn<(task: IndexRequest) => void>(),
  terminate: vi.fn(),
  fail: vi.fn<() => boolean>(),
}))

vi.mock('@/utils/projectFiles', () => ({ readOptionalProjectTextFileTail: read }))
vi.mock('./rtlIndex.worker?worker', () => ({
  default: class {
    terminate = terminate
    onmessage!: (event: { data: { id: number; answer: object } }) => void
    onerror!: (event: { message: string }) => void
    postMessage(task: IndexRequest) {
      sent(task)
      if (fail()) this.onerror({ message: 'Worker failed' })
      else this.onmessage({ data: { id: task.id, answer: { locations: [] } } })
    }
  },
}))

const sources = { paths: ['top.sv', 'child.v'], defines: ['DEBUG'] }
const request: RtlQuery = { path: 'top.sv', kind: 'definition', line: 1, column: 3 }
const state = vi.fn()
const files = new Map([
  ['top.sv', 'module top; child u1(); endmodule'],
  ['child.v', 'module child; endmodule'],
])

beforeEach(() => {
  vi.clearAllMocks()
  read.mockImplementation(async (path: string) =>
    files.has(path) ? { content: files.get(path), truncated: false } : null,
  )
})

it('reads unique RTL files within the project and never indexes truncated or denied files', async () => {
  read
    .mockRejectedValueOnce(new Error('Access denied'))
    .mockResolvedValueOnce({ content: 'tail', truncated: true })
  const result = await readRtlSources(
    ['ext.vh', 'long.svh', 'top.sv', 'top.sv', 'paths.f', 'missing.sv', 'log.txt'],
    '/project',
    () => false,
  )
  expect(read).toHaveBeenCalledTimes(4)
  expect(read).toHaveBeenCalledWith('top.sv', 4_000_000, { projectPath: '/project' })
  expect(result.partial).toBe(true)
  expect([...result.sources]).toEqual([['top.sv', files.get('top.sv')]])
})

it('sends only document changes to the worker, including discarding a draft', async () => {
  const service = new RtlService('/project', state)
  const drafts = new Map([
    ['child.v', { dirty: true, content: 'module renamed; endmodule' }],
  ])
  const edit = 'module top; renamed u1(); endmodule'
  await service.query(request, sources, drafts, edit)
  expect(sent.mock.calls[0][0]).toMatchObject({
    defines: ['DEBUG'],
    documents: [
      { path: 'top.sv', text: edit },
      { path: 'child.v', text: 'module renamed; endmodule' },
    ],
  })
  await service.query(request, sources, drafts, edit)
  expect(sent.mock.calls[1][0]).toEqual({ id: 2, request })
  drafts.clear()
  await service.query(request, sources, drafts, edit)
  expect(sent.mock.calls[2][0].updates).toEqual([
    { path: 'child.v', text: files.get('child.v') },
  ])
  expect(read).toHaveBeenCalledTimes(2)
  service.reset()
  expect(terminate).toHaveBeenCalledOnce()
  expect(service.documents).toEqual([])
})

it('ignores an outstanding read from another revision and isolates files opened from old reports', async () => {
  let finish!: (file: null) => void
  read.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve
      }),
  )
  const service = new RtlService('/project', state)
  const old = service.query(request, sources, new Map(), 'old')
  const pinned = { paths: ['revision/top.sv'], defines: [] }
  await service.query(request, pinned, new Map(), 'external')
  expect(read).toHaveBeenCalledTimes(2)
  expect(service.documents).toEqual([{ path: 'top.sv', text: 'external' }])
  finish(null)
  expect(await old).toEqual({})
  expect(sent).toHaveBeenCalledOnce()
  expect(state).toHaveBeenLastCalledWith(false, false)
})

it('reports worker failures and rebuilds from fresh sources on the next request', async () => {
  const service = new RtlService('/project', state)
  fail.mockReturnValueOnce(true)
  await expect(service.query(request, sources, new Map(), 'top')).rejects.toThrow(
    'Worker failed',
  )
  expect(terminate).toHaveBeenCalledOnce()
  expect(state).toHaveBeenLastCalledWith(false, true)
  await service.query(request, sources, new Map(), 'next')
  expect(read).toHaveBeenCalledTimes(4)
  expect(sent.mock.calls[1][0].documents).toHaveLength(2)
})
