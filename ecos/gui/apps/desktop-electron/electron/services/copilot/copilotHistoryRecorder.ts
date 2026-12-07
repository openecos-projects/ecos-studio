import {
  sweepComparisonFromTrace,
  type CopilotStoredTurn,
  type CopilotStreamEvent,
  type CopilotStreamPayload,
  type CopilotWindowContext,
} from '@ecos-studio/shared'

export class CopilotHistoryRecorder {
  readonly turn: CopilotStoredTurn

  constructor(runId: string, prompt: string, context: CopilotWindowContext) {
    this.turn = {
      runId,
      prompt,
      context,
      text: '',
      traces: [],
      actions: [],
      captures: [],
      candidates: [],
      state: 'completed',
    }
  }

  record(payload: CopilotStreamPayload): void {
    const turn = this.turn
    const event = { ...payload, runId: turn.runId } as CopilotStreamEvent
    switch (event.type) {
      case 'text.delta':
        turn.text += event.text
        break
      case 'tool.call':
        if (turn.traces.length < 128) {
          turn.traces.push({ call: { ...event, args: bounded(event.args) } })
        }
        break
      case 'tool.result': {
        const trace = turn.traces.find((item) => item.call.id === event.id)
        if (trace && !trace.result) {
          const comparison = sweepComparisonFromTrace({ call: trace.call, result: event })
          if (comparison) (turn.sweepComparisons ??= []).push(comparison)
          trace.result = {
            ...event,
            result: comparison
              ? {
                  baselineWorkspaceId: comparison.baselineWorkspaceId,
                  candidateCount: comparison.candidates.length,
                }
              : bounded(event.result),
          }
        }
        break
      }
      case 'visual.action':
        if (turn.actions.length < 128) turn.actions.push(event.action)
        break
      case 'visual.capture': {
        const { id, step, outputPath, width, height, byteLength } = event.capture
        if (turn.captures.length < 128)
          turn.captures.push({ id, step, outputPath, width, height, byteLength })
        break
      }
      case 'candidate.summary':
        if (turn.candidates.length < 32)
          turn.candidates.push({
            ...event.candidate,
            diffPreview: bounded(event.candidate.diffPreview),
          })
        break
      case 'turn.error':
        turn.state = 'error'
        turn.error = event.message
        break
    }
  }
}

function bounded(value: unknown): unknown {
  const json = JSON.stringify(value)
  return json && json.length > 16_384 ? `${json.slice(0, 16_384)}…` : value
}
