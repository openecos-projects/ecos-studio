import type { PpaRtlAttributionRecommendation } from '@ecos-studio/shared'

export function structuralAdvice(reason: string): PpaRtlAttributionRecommendation {
  return {
    id: 'rtl-structure',
    readOnly: true,
    category: 'fanout_or_structure',
    title: '评估 RTL 结构',
    summary: '后端参数调整受限，请复核关键路径和高扇出网络。',
    evidence: [reason],
    suggestedAction: '检查组合逻辑深度，评估流水线与驱动复制。',
    studioPromptHint: '分析关键路径与高扇出网络，保持接口行为一致。',
  }
}
