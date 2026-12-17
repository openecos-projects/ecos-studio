import { resolve } from 'node:path'
import { startRunnerServer } from './runnerServer'
import { resolveRunnerPaths } from './runnerStorage'

function argument(name: string) {
  const index = process.argv.indexOf(name, 2)
  if (index < 0) return
  const value = process.argv[index + 1]
  if (!value || value.startsWith('--')) throw new Error(`Missing ${name} path`)
  return resolve(value)
}

async function main() {
  const socketPath = argument('--socket')
  const stateDir = argument('--state-dir')
  if (Boolean(socketPath) !== Boolean(stateDir))
    throw new Error('Provide --socket and --state-dir together')
  const paths =
    socketPath && stateDir
      ? { socketPath, stateDir, receiptDir: argument('--receipt-dir') }
      : resolveRunnerPaths()
  const server = await startRunnerServer({
    ...paths,
    persistenceMode: process.env.INVOCATION_ID ? 'systemd_user' : 'detached_daemon',
  })
  const stop = () => void server.close()
  process.once('SIGTERM', stop)
  process.once('SIGINT', stop)
}

void main().catch((error) => {
  console.error('ecos-ai-runner failed to start:', error.message)
  process.exitCode = 1
})
