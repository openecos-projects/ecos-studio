import { once } from 'node:events'
import { Server, connect } from 'node:net'
import { createInterface } from 'node:readline'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ChipViewerIpcServer, MAX_IPC_LINE_BYTES } from './chipViewerIpcServer'
import { createMemoryViewerServer, viewerHello } from './chipViewerIpcTestUtils'

const cleanups: Array<() => void> = []
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup()
  vi.useRealTimers()
})

function callbacks() {
  return {
    onHello: vi.fn(),
    onEdit: vi.fn(),
    onStateChanged: vi.fn(),
    onSelectionChanged: vi.fn(),
    onResumeFlow: vi.fn(),
    onClosing: vi.fn(),
    onDisconnect: vi.fn(),
  }
}

function memoryFixture() {
  const events = callbacks()
  const { ipc, connect } = createMemoryViewerServer(events)
  cleanups.push(() => ipc.close())
  const client = () => {
    const socket = connect()
    cleanups.push(() => socket.destroy())
    return socket
  }
  return { events, ipc, client }
}

function frame(event: unknown) {
  return JSON.stringify(event) + '\n'
}

const viewerState = {
  type: 'state_changed',
  mode: 'view',
  theme: 'light',
  edit_domain: 'none',
  dirty: false,
  busy: false,
  snapshot_updating: false,
  snapshot_epoch: 1,
}

describe('Chip Viewer IPC framing and authentication', () => {
  it('rejects invalid first frames and accepts a split hello followed by state and UTF-8 selection', async () => {
    const { events, ipc, client } = memoryFixture()
    const hello = viewerHello(ipc.token)
    for (const badFrame of [
      frame(viewerState),
      frame({ ...hello, token: '0'.repeat(48) }),
      frame({ ...hello, token: 'a' }),
      frame({ ...hello, protocol_version: 2 }),
      frame({ ...hello, theme: 'invalid' }),
      frame({ ...hello, pid: 4294967296 }),
      '{invalid}\n',
    ]) {
      const socket = client()
      const ended = once(socket, 'end')
      socket.resume()
      socket.write(badFrame)
      await ended
    }
    expect(events.onHello).not.toHaveBeenCalled()
    expect(events.onDisconnect).not.toHaveBeenCalled()

    const selection = {
      type: 'selection_changed',
      shape_id: 4,
      layer_id: 2,
      layer_name: 'met1',
      instance_name: '设计',
      net_name: null,
      pin_name: null,
      bbox: [-2, 2, 23, 47],
    }
    const socket = client()
    const data = Buffer.from(frame(hello) + frame(viewerState) + frame(selection))
    const split = data.indexOf('设计') + 1
    socket.write(data.subarray(0, 10))
    socket.write(data.subarray(10, split))
    socket.write(data.subarray(split))
    await expect(ipc.ready).resolves.toBe(true)
    expect(events.onHello).toHaveBeenCalledExactlyOnceWith(hello)
    expect(events.onStateChanged).toHaveBeenCalledExactlyOnceWith(viewerState)
    expect(events.onSelectionChanged).toHaveBeenCalledExactlyOnceWith(selection)

    const unsolicited = client()
    const rejected = once(unsolicited, 'end')
    unsolicited.resume()
    await rejected
    socket.write(frame({ type: 'resume_flow', step: 'preFloorplan' }))
    await vi.waitFor(() =>
      expect(events.onResumeFlow).toHaveBeenCalledExactlyOnceWith({
        step: 'preFloorplan',
      }),
    )
    socket.write(frame({ type: 'closing' }))
    await vi.waitFor(() => expect(events.onDisconnect).toHaveBeenCalledTimes(1))
    expect(events.onClosing).toHaveBeenCalledTimes(1)
  })

  it.each([
    '{"type":"selection_changed","shape_id":9007199254740993,"layer_id":null,"layer_name":null,"instance_name":null,"net_name":null,"pin_name":null,"bbox":null}',
    '{"type":"selection_changed","shape_id":9007199254740991.1,"layer_id":null,"layer_name":null,"instance_name":null,"net_name":null,"pin_name":null,"bbox":null}',
    '{"type":"selection_changed","shape_id":1,"mask":1.5,"layer_id":null,"layer_name":null,"instance_name":null,"net_name":null,"pin_name":null,"bbox":null}',
    JSON.stringify({ ...viewerState, edit_domain: 'unknown' }),
    JSON.stringify({ ...viewerState, revision: -1 }),
    JSON.stringify({ ...viewerState, revision: null }),
    JSON.stringify({ ...viewerState, revision: '1' }),
    JSON.stringify({ ...viewerState, revision: true }),
    JSON.stringify({ ...viewerState, revision: Number.MAX_SAFE_INTEGER + 1 }),
    JSON.stringify({ ...viewerState, revision: 1 }).replace(
      '"revision":1',
      '"revision":9007199254740991.1',
    ),
    JSON.stringify(viewerState).replace(
      '"snapshot_epoch":1',
      '"snapshot_epoch":9007199254740993',
    ),
  ])('rejects invalid wire state or selection %s', async (payload) => {
    const { ipc, events, client } = memoryFixture()
    const socket = client()
    const ended = once(socket, 'end')
    socket.resume()
    socket.write(frame(viewerHello(ipc.token)))
    await expect(ipc.ready).resolves.toBe(true)
    socket.write(payload + '\n')
    await ended
    expect(events.onSelectionChanged).not.toHaveBeenCalled()
    expect(events.onStateChanged).not.toHaveBeenCalled()
    expect(ipc.connected).toBe(false)
  })

  it.each(['\n', '\r\n'])(
    'accepts an exact 4 MiB frame with delimiter %j',
    async (delimiter) => {
      const { ipc, events, client } = memoryFixture()
      const socket = client()
      socket.write(frame(viewerHello(ipc.token)))
      await expect(ipc.ready).resolves.toBe(true)
      const payload = JSON.stringify({
        ...viewerState,
        snapshot_epoch: Number.MAX_SAFE_INTEGER,
        revision: Number.MAX_SAFE_INTEGER,
      })
      socket.write(payload.padEnd(MAX_IPC_LINE_BYTES, ' '))
      if (delimiter === '\r\n') socket.write('\r')
      socket.write('\n')
      socket.write(frame(viewerState))
      expect(events.onStateChanged.mock.calls).toEqual([
        [JSON.parse(payload)],
        [viewerState],
      ])
    },
  )

  it('bounds partial lines by bytes and expires sockets before authentication', async () => {
    vi.useFakeTimers()
    const { ipc, events, client } = memoryFixture()
    const oversized = client()
    const endOfOversized = once(oversized, 'end')
    oversized.resume()
    oversized.write(Buffer.alloc(MAX_IPC_LINE_BYTES, 0x41))
    oversized.write('a')
    await endOfOversized
    const idle = client()
    const endOfIdle = once(idle, 'end')
    idle.resume()
    await vi.advanceTimersByTimeAsync(1600)
    await endOfIdle
    expect(events.onHello).not.toHaveBeenCalled()
    client().write(frame(viewerHello(ipc.token)))
    await expect(ipc.ready).resolves.toBe(true)
  })

  it('rejects malformed edit requests before sending a frame', async () => {
    const { ipc, client } = memoryFixture()
    const socket = client()
    const received = vi.fn()
    socket.on('data', received)
    socket.write(frame(viewerHello(ipc.token)))
    await ipc.ready
    const move = {
      type: 'move_shape' as const,
      expected_epoch: 1,
      expected_version: 0,
      shape_id: 1,
      instance_name: 'RAM',
      requested_bbox: [0, 0, 40, 80] as [number, number, number, number],
    }
    for (const invalid of [
      { ...move, instance_name: '' },
      { ...move, shape_id: Number.MAX_SAFE_INTEGER + 1 },
      { ...move, expected_epoch: -1 },
      { ...move, expected_version: 1.5 },
    ]) {
      await expect(ipc.sendCommand(invalid)).rejects.toThrow('Invalid native edit')
    }
    for (const x of [NaN, Infinity, 1.5, 2 ** 31, -(2 ** 31) - 1]) {
      await expect(
        ipc.sendCommand({ ...move, requested_bbox: [x, 0, 40, 80] }),
      ).rejects.toThrow('Invalid native edit')
    }
    await expect(
      ipc.sendCommand({
        type: 'discard_edits',
        expected_epoch: 1,
        expected_version: NaN,
      }),
    ).rejects.toThrow('Invalid native edit')
    expect(received).not.toHaveBeenCalled()
    expect(ipc.connected).toBe(true)
  })

  it('correlates out-of-order replies and settles command errors, timeouts, and EOF', async () => {
    const { ipc, client } = memoryFixture()
    const socket = client()
    const lines = createInterface({ input: socket })
    const outgoing: Array<{ request_id: string; type: string }> = []
    lines.on('line', (line) => outgoing.push(JSON.parse(line)))
    socket.write(frame(viewerHello(ipc.token)))
    await ipc.ready
    const first = ipc.sendCommand({ type: 'raise_window' })
    const second = ipc.sendCommand({ type: 'set_theme', theme: 'light' })
    await vi.waitFor(() => expect(outgoing).toHaveLength(2))
    expect(outgoing[0].request_id).not.toBe(outgoing[1].request_id)
    socket.write(
      frame({
        type: 'command_ack',
        request_id: outgoing[1].request_id,
        ok: false,
        error: 'rejected',
      }),
    )
    socket.write(
      frame({ type: 'command_ack', request_id: 'unknown', ok: true, error: null }),
    )
    socket.write(
      frame({
        type: 'command_ack',
        request_id: outgoing[0].request_id,
        ok: true,
        error: null,
      }),
    )
    await Promise.all([first, expect(second).rejects.toThrow('rejected')])

    vi.useFakeTimers()
    await Promise.all([
      expect(ipc.sendCommand({ type: 'raise_window' }, 5)).rejects.toThrow('timed out'),
      vi.advanceTimersByTimeAsync(5),
    ])
    vi.useRealTimers()
    const incomplete = ipc.sendCommand({ type: 'raise_window' })
    socket.end()
    await expect(incomplete).rejects.toThrow('disconnected')
    await expect(ipc.sendCommand({ type: 'raise_window' })).rejects.toThrow(
      'disconnected',
    )
  })

  it('rejects pending commands when the server is disposed', async () => {
    const { ipc, client } = memoryFixture()
    client().write(frame(viewerHello(ipc.token)))
    await ipc.ready
    const command = ipc.sendCommand({ type: 'raise_window' })
    ipc.close()
    await expect(command).rejects.toThrow('disconnected')
  })
})

it('binds live TCP to an ephemeral IPv4 loopback port and exchanges a command', async () => {
  const events = callbacks()
  const transport = new Server()
  const ipc = new ChipViewerIpcServer(events, transport)
  cleanups.push(() => ipc.close())
  const port = await ipc.listen()
  expect(port).toBeGreaterThan(0)
  expect(transport.address()).toMatchObject({ address: '127.0.0.1', port })
  expect(ipc.token).toMatch(/^[0-9a-f]{48}$/)

  const socket = connect({ host: '127.0.0.1', port })
  cleanups.push(() => socket.destroy())
  await once(socket, 'connect')
  expect(socket.remoteAddress).toBe('127.0.0.1')
  const lines = createInterface({ input: socket })
  lines.on('line', (line) => {
    const command = JSON.parse(line)
    socket.write(
      frame({
        type: 'command_ack',
        request_id: command.request_id,
        ok: true,
        error: null,
      }),
    )
  })
  socket.write(frame({ ...viewerHello(ipc.token), mode: 'edit' }))
  await expect(ipc.ready).resolves.toBe(true)
  for (const action of ['save', 'verify', 'discard'] as const) {
    const command_id = 'wire-' + action + '-1'
    const request = {
      command_id,
      action,
      edit_kind: 'wire',
      patch: { schema_version: 1, units: 'dbu', ops: [] },
    }
    const event = { type: 'edit_control', request }
    socket.write(frame(event))
    await vi.waitFor(() => expect(events.onEdit).toHaveBeenCalledWith(event))
    await expect(
      ipc.sendCommand({
        type: 'edit_control_result',
        result: { command_id, action, accepted: true },
      }),
    ).resolves.toBeUndefined()
  }
  for (const [event, reply] of [
    [
      { type: 'edit_command', command: { command_id: 8 } },
      { type: 'edit_result', result: { command_id: 8, status: 'accepted' } },
    ],
    [
      { type: 'edit_control', request: { command_id: 9, action: 'discard' } },
      { type: 'edit_control_result', result: { command_id: 9, accepted: true } },
    ],
  ] as const) {
    socket.write(frame(event))
    await vi.waitFor(() => expect(events.onEdit).toHaveBeenCalledWith(event))
    await expect(ipc.sendCommand(reply)).resolves.toBeUndefined()
  }
})
