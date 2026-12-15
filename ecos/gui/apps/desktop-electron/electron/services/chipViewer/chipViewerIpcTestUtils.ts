import { Server } from 'node:net'
import { Duplex } from 'node:stream'
import { ChipViewerIpcServer, type ViewerCallbacks } from './chipViewerIpcServer'

export function createMemoryViewerServer(callbacks: ViewerCallbacks) {
  const transport = new Server()
  Object.assign(transport, {
    listen: () => {
      queueMicrotask(() => transport.emit('listening'))
      return transport
    },
    address: () => ({ address: '127.0.0.1', family: 'IPv4', port: 12345 }),
  })
  const ipc = new ChipViewerIpcServer(callbacks, transport)

  function connect(): Duplex {
    function endPeer(
      peer: Duplex,
      error: Error | null,
      callback: (error: Error | null) => void,
    ) {
      if (!peer.destroyed) peer.push(null)
      callback(error)
    }
    const client = new Duplex({
      read() {},
      write(chunk, _encoding, callback) {
        server.push(chunk)
        callback()
      },
      final(callback) {
        server.push(null)
        callback()
      },
      destroy(error, callback) {
        endPeer(server, error, callback)
      },
    })
    const server = new Duplex({
      read() {},
      write(chunk, _encoding, callback) {
        client.push(chunk)
        callback()
      },
      destroy(error, callback) {
        endPeer(client, error, callback)
      },
    })
    transport.emit('connection', server)
    return client
  }
  return { ipc, connect }
}

export function viewerHello(token: string) {
  return {
    type: 'hello',
    protocol_version: 1,
    token,
    pid: 123,
    mode: 'view',
    theme: 'dark',
    capabilities: [
      'focus_target',
      'reload_snapshot',
      'clear_snapshot_updating',
      'set_theme',
      'state_events',
    ],
  }
}
