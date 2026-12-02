import { StepEnum } from '@/api/type'
import type { MessageKey } from '@/i18n'

export interface FlowDiagnostic {
  id: string
  severity: 'warning' | 'error'
  titleKey: MessageKey
  detailKey: MessageKey
  stepLabelKey: MessageKey
  targetStep: StepEnum
}

const rules: Array<FlowDiagnostic & { pattern: RegExp }> = [
  {
    id: 'placement',
    severity: 'error',
    titleKey: 'flowDiagnosticPlacement',
    detailKey: 'flowDiagnosticPlacementDetail',
    stepLabelKey: 'flowDiagnosticPlaceStep',
    targetStep: StepEnum.PLACEMENT,
    pattern:
      /\bdensity\s+overflow\b|\bHPWL\s*[:=]\s*(?:[+-]?inf(?:inity)?|nan)\b|\bdreamplace\b[^\r\n]*(?:overflow|\bnan\b)|\b(?:placement|density)\b[^\r\n]*\bnan\b/i,
  },
  {
    id: 'emir',
    severity: 'warning',
    titleKey: 'flowDiagnosticEmir',
    detailKey: 'flowDiagnosticEmirDetail',
    stepLabelKey: 'flowDiagnosticEmirStep',
    targetStep: StepEnum.EMIR,
    pattern:
      /ics55_synthetic\.tech\b|(?:\bemir\b[^\r\n]*\btech(?:nology)?[ _-]*file\b[^\r\n]*(?:missing|not found|unavailable)|\b(?:missing|no|cannot find)\b[^\r\n]*\bemir\b[^\r\n]*\btech(?:nology)?[ _-]*file)/i,
  },
  {
    id: 'clock',
    severity: 'error',
    titleKey: 'flowDiagnosticClock',
    detailKey: 'flowDiagnosticClockDetail',
    stepLabelKey: 'flowDiagnosticFloorplanStep',
    targetStep: StepEnum.FLOORPLAN,
    pattern:
      /\bclock port\b[^\r\n]*(?:not found|missing)|\bunconstrained clocks?\b|\bsdc\b[^\r\n]*\bclock\b[^\r\n]*\b(?:error|invalid|missing)\b|\berror\b[^\r\n]*\bsdc\b[^\r\n]*\bclock\b/i,
  },
  {
    id: 'route',
    severity: 'warning',
    titleKey: 'flowDiagnosticRoute',
    detailKey: 'flowDiagnosticRouteDetail',
    stepLabelKey: 'flowDiagnosticRouteStep',
    targetStep: StepEnum.ROUTING,
    pattern: /\brouting congestion\b|\bunrouted nets?\b|\bdrc overflow\b/i,
  },
]

const countedIssues = String.raw`(?:unrouted nets?|unconstrained clocks?|drc violations?|drc overflow|routing congestion|density overflow)`
const clearIssueSummary = new RegExp(
  [
    String.raw`(?<![\w.])(?:no|zero|0+(?:\.0+)?)[ \t]+${countedIssues}\b`,
    String.raw`\b${countedIssues}[ \t]*(?:[:=][ \t]*|\bis[ \t]+)(?:none|no|zero|0+(?:\.0+)?)(?!\w|\.\d)`,
    String.raw`\b${countedIssues}[ \t]+(?:was|were|is|are)[ \t]+(?:not[ \t]+(?:detected|found|observed|present|reported)|none|absent|clear)\b`,
    String.raw`\b(?:without|not[ \t]+detecting|no[ \t]+sign[ \t]+of)[ \t]+${countedIssues}\b`,
  ].join('|'),
  'gi',
)

export function detectFlowDiagnostics(content: string): FlowDiagnostic[] {
  const issues = content
    .split(/\r?\n/)
    .map((line) => line.replace(clearIssueSummary, ''))
    .join('\n')
  return rules
    .filter(({ pattern }) => pattern.test(issues))
    .map(({ pattern: _pattern, ...hint }) => hint)
}
