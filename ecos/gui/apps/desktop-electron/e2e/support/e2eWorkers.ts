import { availableParallelism } from 'node:os'

export function resolveE2EParallelConfig(
  rawWorkers?: string,
  cpuCount = availableParallelism(),
) {
  const value = rawWorkers?.trim().toLowerCase() ?? ''
  const workers =
    value === 'auto'
      ? Math.min(4, Math.max(1, Math.floor(cpuCount / 4)))
      : /^\d+$/.test(value)
        ? Number(value)
        : 0
  if (!Number.isSafeInteger(workers) || workers <= 1)
    return { fileParallelism: false as const }
  return { fileParallelism: true as const, maxWorkers: workers, pool: 'forks' as const }
}
