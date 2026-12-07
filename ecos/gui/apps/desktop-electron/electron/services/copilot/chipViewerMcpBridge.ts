import { randomBytes } from 'node:crypto'
import { chmod, writeFile } from 'node:fs/promises'
import { createServer, type Socket } from 'node:net'
import { join } from 'node:path'
import shim from './chipViewerMcpShim.mjs?raw'
import { object, type CopilotTurn } from './copilotRuntime'
import { runVisualTool, visualTools, type CopilotViewer } from './copilotVisualActions'

export async function startChipViewerMcpBridge(
  configDir: string,
  viewer: CopilotViewer,
  turn: CopilotTurn,
) {
  turn.signal.throwIfAborted()
  const windows = process.platform === 'win32'
  const path = join(configDir, 'chip-viewer.sock')
  const token = windows ? randomBytes(32).toString('hex') : undefined
  // Keep the loopback bearer out of child process arguments and CLI diagnostics.
  const endpointFile = join(configDir, 'chip-viewer-endpoint.json')
  const script = join(configDir, 'chip-viewer-mcp.mjs')
  const stop = new AbortController()
  const signal = AbortSignal.any([turn.signal, stop.signal])
  const sockets = new Set<Socket>()
  const server = createServer((socket) => {
    sockets.add(socket)
    socket.once('close', () => sockets.delete(socket))
    socket.on('error', () => socket.destroy())
    socket.setTimeout(35_000, () => socket.destroy())
    let request = ''
    socket.setEncoding('utf8')
    socket.on('data', (chunk: string) => {
      request += chunk
      if (request.length > 65_536) return socket.destroy()
      const end = request.indexOf('\n')
      if (end < 0) return
      socket.pause()
      void dispatch(request.slice(0, end)).then(
        (result) => socket.end(JSON.stringify(result) + '\n'),
        () => socket.destroy(),
      )
    })
  })
  server.maxConnections = 8
  let closing: Promise<void> | undefined

  function close(): Promise<void> {
    return (closing ??= new Promise((resolve) => {
      stop.abort()
      turn.signal.removeEventListener('abort', onAbort)
      for (const socket of sockets) socket.destroy()
      server.close(() => resolve())
    }))
  }

  function onAbort(): void {
    void close()
  }

  async function dispatch(line: string) {
    signal.throwIfAborted()
    const request = object(JSON.parse(line))
    if (token && request.token !== token) throw new Error('Invalid Viewer bridge token.')
    if (request.method === 'tools/list') return { tools: visualTools }
    if (request.method !== 'tools/call') throw new Error('Invalid Viewer bridge method.')
    const { name, arguments: args = {} } = object(request.params)
    const { value, image, isError } = await runVisualTool(
      viewer,
      typeof name === 'string' ? name : '',
      args,
      { ...turn, signal },
    )
    return {
      content: [
        { type: 'text', text: JSON.stringify(value ?? null) },
        ...(image ? [{ type: 'image', data: image.base64, mimeType: 'image/png' }] : []),
      ],
      isError,
    }
  }

  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      const listening = () => {
        server.off('error', reject)
        server.on('error', onAbort)
        resolve()
      }
      if (windows) server.listen(0, '127.0.0.1', listening)
      else server.listen(path, listening)
    })
    turn.signal.addEventListener('abort', onAbort, { once: true })
    turn.signal.throwIfAborted()
    if (!windows) await chmod(path, 0o600)
    const address = server.address()
    const endpoint =
      typeof address === 'object' && address
        ? { port: address.port, host: '127.0.0.1', token }
        : { path }
    await writeFile(endpointFile, JSON.stringify(endpoint), { mode: 0o600, flag: 'wx' })
    // Vite embeds the source in the main bundle. Both dev and packaged Electron
    // launch the same standalone script from outside the app archive.
    await writeFile(script, shim, { mode: 0o600, flag: 'wx' })
    turn.signal.throwIfAborted()
    return {
      config: {
        command: process.execPath,
        args: [script, endpointFile],
        env: { ELECTRON_RUN_AS_NODE: '1' },
      },
      close,
    }
  } catch (error) {
    await close()
    throw error
  }
}
