function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined
}

function metric(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

export function extractClockTreeSummary(rawCtsStepJson: unknown) {
  const cts = record(record(rawCtsStepJson)?.cts)
  const timing = record(cts?.timing_quality)
  const clocks = Array.isArray(timing?.clocks)
    ? timing.clocks.flatMap((value: unknown) => {
        const clock = record(value)
        if (typeof clock?.clock !== 'string' || !clock.clock.trim()) return []
        return [
          {
            name: clock.clock,
            sinkCount: metric(clock.sink_count),
            targetSkewNs: metric(clock.target_skew_ns),
            initialSkewNs: metric(clock.initial_skew_ns),
            optimizedSkewNs: metric(clock.optimized_skew_ns),
            minLatencyNs: metric(clock.min_insertion_latency_ns),
            meanLatencyNs: metric(clock.mean_insertion_latency_ns),
            maxLatencyNs: metric(clock.max_insertion_latency_ns),
            targetMet: typeof clock.target_met === 'boolean' ? clock.target_met : null,
          },
        ]
      })
    : []
  const summary = {
    bufferCount: metric(cts?.buffer_num),
    bufferAreaUm2: metric(cts?.buffer_area),
    maxLevel: metric(cts?.max_level_of_clock_tree),
    minPathBuffers: metric(cts?.clock_path_min_buffer),
    maxPathBuffers: metric(cts?.clock_path_max_buffer),
    totalWirelength: metric(cts?.total_clock_wirelength),
    maxWirelength: metric(cts?.max_clock_wirelength),
    clockCount: metric(timing?.clock_count) ?? (clocks.length || null),
    worstSkewNs: metric(timing?.worst_optimized_skew_ns),
    worstLatencyNs: metric(timing?.worst_max_insertion_latency_ns),
    targetUnmetCount: metric(timing?.target_unmet_count),
  }
  return {
    available: Object.values(summary).some((value) => value !== null),
    summary,
    clocks,
  }
}
