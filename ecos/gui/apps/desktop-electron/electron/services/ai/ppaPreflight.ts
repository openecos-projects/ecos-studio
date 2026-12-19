import {
  summarizePpa,
  type TimingRunRequest,
  type PpaPreflightResult,
  type DesktopRtlFile,
} from '@ecos-studio/shared'
import { projectEnvelope, readEnvelope } from '../errorEnvelope'
import { TimingEstimateService } from '../timingEstimateService'
import type { EstimateRuntime } from '../areaEstimateService'

export type PpaPreflight = (
  request: TimingRunRequest,
  signal?: AbortSignal,
) => Promise<PpaPreflightResult>

// Draft sources have already passed the intake boundary. Stage only design units, never the testbench.
export function designFiles(files: DesktopRtlFile[]) {
  return files
    .filter((f) => /\.s?v$/i.test(f.path))
    .map(({ path, content }, i) => ({
      path: i + (path.toLowerCase().endsWith('.sv') ? '.sv' : '.v'),
      content,
    }))
}
export function createPpaPreflight(runtime: EstimateRuntime) {
  // Separate from the interactive What-If snapshot.
  const service = new TimingEstimateService({ ...runtime, timeoutMs: 10000 })
  let sequence = 0
  const assess: PpaPreflight = async (request, signal) => {
    const id = ++sequence
    signal?.throwIfAborted()
    try {
      const result = await service.run(
        id,
        { ...request, mode: 'combined', profile: 'fast-timing-v1' },
        async (path) => path,
        signal,
      )
      return { estimate: summarizePpa(result, request.targetFrequencyMhz) }
    } catch (e) {
      signal?.throwIfAborted()
      const envelope = readEnvelope(e)
      const legacy = (e as NodeJS.ErrnoException)?.code
      // Preserve the existing local ten-second deadline result.
      if (legacy === 'ECC_TIMING_ESTIMATE_TIMEOUT')
        return { error: '体检超过 10 秒，已停止。' }
      const error =
        envelope?.code === 'resource.wall_timeout'
          ? '体检超过资源时限，已停止。'
          : legacy === 'ECC_TIMING_ESTIMATE_UNSUPPORTED'
            ? '当前 ECC 不支持 timing-estimate。请更新 ECC 或设置 ECC_TIMING_ESTIMATE_BIN。'
            : '体检暂不可用，请检查 ECC、PDK、时钟和 RTL 文件。'
      return { error, ...(envelope ? { ecos_error: projectEnvelope(envelope) } : {}) }
    } finally {
      service.clearWindow(id)
    }
  }
  return Object.assign(assess, { isRunning: () => service.running })
}
