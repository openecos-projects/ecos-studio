import { execFile } from 'node:child_process'
import { once } from 'node:events'
import { promisify } from 'node:util'

export async function withExclusiveFlock<T>(
  lockPath: string,
  fn: () => Promise<T>,
): Promise<T> {
  const exited = promisify(execFile)(
    'flock',
    [
      '--no-fork',
      '--exclusive',
      '--timeout',
      '1',
      '--',
      lockPath,
      '/bin/sh',
      '-c',
      "printf 'locked\\n'; IFS= read -r _ || true",
    ],
    { timeout: 4_000 },
  )
  const { stdin, stdout } = exited.child
  stdin!.on('error', () => {})
  try {
    const [ready] = await Promise.race([
      once(stdout!, 'data'),
      exited.then(({ stdout }) => [stdout]),
    ])
    if (String(ready) !== 'locked\n')
      throw new Error('Exclusive flock did not signal readiness.')
    return await fn()
  } finally {
    stdin!.end()
    await exited
  }
}
