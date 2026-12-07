import { spawn } from 'node:child_process'
import { once } from 'node:events'

export const samplePng =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aKfsAAAAASUVORK5CYII='

export type ShimCommand = { command: string; args: string[]; env?: NodeJS.ProcessEnv }

export async function runViewerShim(config: ShimCommand, input: string): Promise<string> {
  const child = spawn(config.command, config.args, {
    env: { ...process.env, ...config.env },
    stdio: ['pipe', 'pipe', 'pipe'],
    shell: false,
  })
  let stdout = ''
  let stderr = ''
  child.stdout.setEncoding('utf8').on('data', (chunk) => {
    stdout += chunk
  })
  child.stderr.setEncoding('utf8').on('data', (chunk) => {
    stderr += chunk
  })
  const closed = once(child, 'close')
  child.stdin.end(input)
  const [code] = await closed
  if (code !== 0) throw new Error(`Viewer shim exited with ${code}: ${stderr}`)
  return stdout
}

export function rpc(method: string, params?: unknown, id: number | null = 1): string {
  return JSON.stringify({
    jsonrpc: '2.0',
    method,
    params,
    ...(id === null ? {} : { id }),
  })
}
