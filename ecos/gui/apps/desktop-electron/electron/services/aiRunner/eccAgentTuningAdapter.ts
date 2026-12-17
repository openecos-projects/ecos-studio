import { access } from 'node:fs/promises'
import { join } from 'node:path'
import type { ExecutionContext } from './orchestration'

// A provider must implement resume by session ID and honor cancellation.
// Merely finding the Python module does not authorize spawning its independent worker.
export interface EccAgentTuningAdapter {
  available(): Promise<boolean>
  runOrAttach(context: ExecutionContext): Promise<void>
}
export async function probeEccAgentTuning(root: string) {
  return access(join(root, 'ecc_agent', 'tools', 'tuning', 'worker.py')).then(
    () => true,
    () => false,
  )
}
