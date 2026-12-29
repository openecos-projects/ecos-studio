import type { ExecutionContext } from './orchestration'

// Only ecos-ai-runner may register a resumable, cancellable desktop provider.
export interface EccAgentTuningAdapter {
  available(): Promise<boolean>
  runOrAttach(context: ExecutionContext): Promise<void>
}
