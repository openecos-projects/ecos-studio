import { readFile } from 'node:fs/promises'
import { createConnection } from 'node:net'

const { token, ...endpoint } = JSON.parse(await readFile(process.argv[2], 'utf8'))
const protocols = ['2024-11-05', '2025-03-26', '2025-06-18', '2025-11-25']
const MAX_REQUEST = 65_536
const MAX_RESPONSE = 6 * 1024 * 1024

function forward(method, params) {
  return new Promise((resolve, reject) => {
    const socket = createConnection(endpoint)
    let response = ''
    socket.setEncoding('utf8')
    socket.setTimeout(35_000, () => socket.destroy())
    socket.once('connect', () =>
      socket.write(JSON.stringify({ method, params, token }) + '\n'),
    )
    socket.once('error', reject)
    socket.once('close', () => reject(new Error('Chip Viewer bridge closed.')))
    socket.on('data', (chunk) => {
      response += chunk
      if (response.length > MAX_RESPONSE) return socket.destroy()
      if (!response.endsWith('\n')) return
      try {
        resolve(JSON.parse(response))
      } catch (error) {
        reject(error)
      } finally {
        socket.destroy()
      }
    })
  })
}

async function handle(body, framed) {
  let request
  let reply
  try {
    request = JSON.parse(body.toString('utf8'))
  } catch {
    reply = { error: { code: -32700, message: 'Parse error' } }
  }
  if (!reply) {
    if (request?.jsonrpc !== '2.0' || typeof request.method !== 'string') {
      reply = { error: { code: -32600, message: 'Invalid Request' } }
    } else if (!Object.hasOwn(request, 'id')) {
      return
    } else if (request.method === 'initialize') {
      const requested = request.params?.protocolVersion
      reply = {
        result: {
          protocolVersion: protocols.includes(requested) ? requested : protocols.at(-1),
          serverInfo: { name: 'ecos-chip-viewer-mcp', version: '1.0.0' },
          capabilities: { tools: {} },
        },
      }
    } else if (request.method === 'ping') {
      reply = { result: {} }
    } else if (['tools/list', 'tools/call'].includes(request.method)) {
      try {
        reply = { result: await forward(request.method, request.params) }
      } catch {
        reply = { error: { code: -32603, message: 'Chip Viewer bridge unavailable.' } }
      }
    } else {
      reply = { error: { code: -32601, message: 'Method not found' } }
    }
  }
  const json = JSON.stringify({ jsonrpc: '2.0', id: request?.id ?? null, ...reply })
  const output = framed
    ? `Content-Length: ${Buffer.byteLength(json)}\r\n\r\n${json}`
    : json + '\n'
  await new Promise((resolve, reject) =>
    process.stdout.write(output, (error) => (error ? reject(error) : resolve())),
  )
}

let pending = Buffer.alloc(0)
for await (const chunk of process.stdin) {
  pending = Buffer.concat([pending, chunk])
  while (pending.length) {
    const newline = pending.indexOf('\n')
    if (newline < 0) break
    const framed = /^content-length:/i.test(
      pending.subarray(0, newline).toString('ascii'),
    )
    if (framed) {
      const headerEnd = pending.indexOf('\r\n\r\n')
      if (headerEnd < 0) break
      const length = Number(
        /^content-length:\s*(\d+)\s*$/i.exec(
          pending.subarray(0, newline).toString('ascii'),
        )?.[1],
      )
      if (!Number.isSafeInteger(length) || length > MAX_REQUEST) process.exit(1)
      const start = headerEnd + 4
      if (pending.length < start + length) break
      await handle(pending.subarray(start, start + length), true)
      pending = pending.subarray(start + length)
    } else {
      if (newline > MAX_REQUEST) process.exit(1)
      if (pending.subarray(0, newline).toString().trim()) {
        await handle(pending.subarray(0, newline), false)
      }
      pending = pending.subarray(newline + 1)
    }
  }
  if (pending.length > MAX_REQUEST + 1024) process.exit(1)
}
