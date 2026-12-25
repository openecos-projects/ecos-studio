<script setup lang="ts">
import { ui } from '@/i18n/messages'

import CopilotPpaEstimateCard from './CopilotPpaEstimateCard.vue'
import { computed } from 'vue'
import type { AiActionSuggestion } from '@ecos/ai-core'
import {
  AiActionChips,
  AiJobTrackerCard,
  AiProjectConfigCard,
  AiTuningLaunchCard,
} from '@ecos/ai-ui'
import { useCopilotStore, type CopilotTurnView } from '@/stores/copilotStore'
import { extractLogSourceLinks } from '../workbench-v2/logSourceLinks'
import { projectCard, tuningCard } from './copilotCards'
import { useCopilotActions } from './useCopilotActions'

const props = defineProps<{ turn: CopilotTurnView }>()
const store = useCopilotStore()
const { dispatch, openLog, actionError } = useCopilotActions(
  () => store.status?.activeContext.workspacePath,
)
const busy = computed(() => store.busy || store.resolvingProposal || store.clearing)
const actions = computed<AiActionSuggestion[]>(() => {
  const { turn } = props
  const suggestions = [...(turn.suggestedActions ?? [])]
  if (turn.state === 'running') return suggestions
  for (const { file, line } of extractLogSourceLinks(turn.text.slice(0, 16384)).slice(
    0,
    3,
  )) {
    suggestions.push({
      id: file + ':' + line,
      kind: 'open_file',
      filePath: file,
      line,
      label: ui('打开') + ' ' + file + ':' + line,
    })
  }
  const failed = turn.traces.find((trace) => trace.result?.ok === false)
  if (failed)
    suggestions.push({
      id: 'explain',
      kind: 'prompt',
      prompt: ui('请解释上一步工具调用失败的原因，给出安全的下一步建议。'),
      label: ui('排查调用失败'),
    })
  for (const { call } of turn.traces) {
    const args = call.args
    if (
      !args ||
      typeof args !== 'object' ||
      !('step' in args) ||
      typeof args.step !== 'string' ||
      !/^[\w@-]{1,64}$/.test(args.step)
    )
      continue
    suggestions.push({
      id: 'step',
      kind: 'jump_step',
      stepId: args.step,
      label: ui('查看步骤') + ' ' + args.step,
    })
    break
  }
  return suggestions
})
const jobs = computed(
  () =>
    props.turn.jobs
      ?.filter((j) => j.status === 'queued' || j.status === 'running')
      .map((job) => ({ ...job, canCancel: false })) ?? [],
)
</script>
<template>
  <CopilotPpaEstimateCard
    v-if="turn.ppa"
    :estimate="turn.ppa"
    :disabled="busy"
    @prompt="store.sendMessage($event)"
  />
  <div v-for="p in turn.projectConfigProposals" :key="p.id">
    <AiProjectConfigCard
      :proposal="projectCard(p)"
      :busy="busy"
      @confirm="store.confirmProjectConfigProposal(p)"
      @dismiss="store.dismissProposal(p)"
    />
    <details>
      <summary>{{ ui('完整配置') }}</summary>
      <pre>{{ JSON.stringify(p.args, null, 2) }}</pre>
    </details>
  </div>
  <div v-for="p in turn.tuningLaunchProposals" :key="p.id">
    <AiTuningLaunchCard
      :proposal="tuningCard(p)"
      :busy="busy"
      @confirm="store.confirmTuningLaunchProposal(p)"
      @dismiss="store.dismissProposal(p)"
    />
    <details>
      <summary>{{ ui('完整调优参数') }}</summary>
      <pre>{{ JSON.stringify(p.args, null, 2) }}</pre>
    </details>
  </div>
  <AiJobTrackerCard
    v-if="jobs.length"
    :jobs="jobs"
    @open-log="(id) => openLog(jobs.find((j) => j.jobId === id)?.currentStep)"
  />
  <AiActionChips
    v-if="actions.length"
    :actions="actions"
    @select="dispatch($event, turn.context?.workspacePath)"
  />
  <p v-if="actionError" role="alert">{{ actionError }}</p>
</template>
<style scoped>
details {
  padding: 5px;
  color: var(--text-secondary);
}
summary {
  cursor: pointer;
}
pre {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  max-height: 240px;
  overflow: auto;
}
</style>
