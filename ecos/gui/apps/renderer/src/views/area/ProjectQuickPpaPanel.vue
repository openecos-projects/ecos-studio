<script setup lang="ts">
import { ref, computed, onUnmounted } from 'vue'
import {
  summarizePpa,
  type TimingRunRequest,
  type WorkspaceConfigurationSummary,
} from '@ecos-studio/shared'
import { getDesktopApi } from '@/platform/desktop'
import { useWorkspace } from '@/composables/useWorkspace'
import { useAskCopilot } from '@/composables/useAskCopilot'
import { updateWorkspaceConfigurationApi } from '@/api/workspace'
import { comparePpa, optimizationPrompt, recentPpa, recordPpa } from './quickPpa'
import PpaSummaryView from './PpaSummaryView.vue'

const props = defineProps<{
  workspacePath: string
  projectRoot?: string
  revision?: number
  configuration?: WorkspaceConfigurationSummary | null
  floorplan: boolean
  disabled?: boolean
}>()
const { workspaceSession, invalidateWorkspaceResources } = useWorkspace()
const { askCopilot } = useAskCopilot()
const profile = ref<TimingRunRequest['profile']>('fast-timing-v1')
const key = computed(() => props.projectRoot || props.workspacePath)
const rows = computed(() => recentPpa.get(key.value) ?? [])
const current = computed(() => rows.value[0])
const latest = computed(() => current.value?.estimate)
const previous = computed(() => rows.value[1])
const running = ref(false),
  saving = ref(false),
  applied = ref(false),
  message = ref('')
const expanded = ref(true)
const locked = computed(() => running.value || saving.value || props.disabled)
const stale = computed(
  () =>
    current.value?.workspace !== props.workspacePath ||
    current.value?.revision !== props.revision,
)
let disposed = false
onUnmounted(() => {
  disposed = true
  if (running.value)
    void getDesktopApi()
      .timingEstimate?.cancel()
      .catch(() => undefined)
})
async function submit() {
  if (locked.value) return
  running.value = true
  expanded.value = true
  message.value = ''
  applied.value = false
  const { workspacePath, revision, configuration: c } = props
  const targetProfile = c?.mpcDisplayName ? 'mpc-frame' : 'free'
  const project = props.projectRoot
  try {
    const api = getDesktopApi().timingEstimate
    if (!api) throw Error('时序评估服务不可用')
    const result = await api.run({
      workspacePath,
      mode: 'combined',
      profile: profile.value,
      targetProfile,
      topModule: c?.topModule || undefined,
      clockPort: c?.clock || undefined,
      targetFrequencyMhz: c?.frequencyMaxMhz || undefined,
    })
    // A newly opened workspace may resolve its project root during synthesis.
    if (
      !disposed &&
      workspacePath === props.workspacePath &&
      (!project || project === props.projectRoot)
    )
      recordPpa(key.value, {
        estimate: summarizePpa(result),
        workspace: workspacePath,
        revision,
        targetProfile,
      })
  } catch (e) {
    message.value = String(e).includes('不支持 timing-estimate')
      ? '当前 ECC 不支持 timing-estimate。请更新 ECC 或通过 ECC_TIMING_ESTIMATE_BIN 指定支持时序评估的程序。'
      : String(e)
  } finally {
    running.value = false
  }
}
async function apply() {
  const util = latest.value?.coreUtil
  if (
    !util ||
    stale.value ||
    locked.value ||
    !props.floorplan ||
    props.revision == null ||
    applied.value
  )
    return
  saving.value = true
  const session = workspaceSession.value
  try {
    const saved = await updateWorkspaceConfigurationApi({
      commandId: crypto.randomUUID(),
      workspaceHandle: session.workspaceId,
      expectedWorkspaceRevision: props.revision,
      configuration: {
        design: {},
        pdk: {},
        parameters: { 'floorplan.core_util': Number(util.toFixed(4)) },
      },
    })
    if (disposed || workspaceSession.value !== session) return
    if (!('workspaceRevision' in saved) || typeof saved.workspaceRevision !== 'number')
      throw Error('未收到更新版本，请刷新。')
    session.workspaceRevision = saved.workspaceRevision
    invalidateWorkspaceResources('all')
    applied.value = true
    message.value = '已更新当前工作区 core_util，重新运行后生效。'
  } catch (e) {
    message.value = String(e)
  } finally {
    saving.value = false
  }
}
</script>
<template>
  <section class="quick" aria-label="项目快速面积与时序评估">
    <div class="row">
      <button class="wb-button wb-primary" :disabled="locked" @click="submit">
        {{ running ? '正在综合…' : '快速面积 + 时序评估' }}
      </button>
      <select v-model="profile" aria-label="综合策略" :disabled="locked">
        <option value="fast-timing-v1">快速综合</option>
        <option value="timing-opt-v1">时序优化综合</option>
      </select>
      <button
        class="wb-button"
        :disabled="running"
        @click="$router.push('/area-estimate')"
      >
        进入完整快速评估视图
      </button>
      <button
        v-if="latest"
        class="wb-button"
        :aria-expanded="expanded"
        @click="expanded = !expanded"
      >
        {{ expanded ? '收起结果' : '查看上次结果' }}
      </button>
      <small v-if="!latest">使用已保存的 RTL · 修改后复测可对比差值</small>
    </div>
    <span v-if="message" role="status">{{ message }}</span>
    <template v-if="latest && expanded">
      <small v-if="stale">历史结果 · 工作区或配置已变更，请重新评估。</small>
      <PpaSummaryView :estimate="latest" />
      <div v-if="previous" class="row">
        <b>RTL Before → After</b>
        <span
          v-for="item in comparePpa(latest, previous.estimate)"
          :key="item.label"
          class="delta"
          :class="{ good: item.better, bad: item.better === false }"
          >{{ item.label }} {{ item.value }}</span
        >
        <small
          v-if="
            latest.profile !== previous.estimate.profile ||
            latest.target !== previous.estimate.target ||
            current.workspace !== previous.workspace ||
            current.targetProfile !== previous.targetProfile
          "
          >两次评估条件不同，差值仅供参考。</small
        >
      </div>
      <div class="row">
        <button
          v-if="latest.coreUtil"
          class="wb-button"
          :disabled="locked || applied || stale || revision == null || !floorplan"
          @click="apply"
        >
          应用推荐 core_util · {{ latest.coreUtil.toFixed(4) }}
        </button>
        <button
          class="wb-button"
          :disabled="locked"
          @click="askCopilot({ prompt: optimizationPrompt(latest), workspacePath })"
        >
          让 AI 分析并优化关键路径
        </button>
      </div>
    </template>
  </section>
</template>
<style scoped>
.quick {
  display: grid;
  flex: none;
  gap: 8px;
  margin: 3px 0;
  padding: 3px 8px;
  background: var(--bg-secondary);
  border: 1px solid var(--border-color);
  border-radius: 8px;
  max-height: 40vh;
  overflow: auto;
}
.row {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.delta,
select {
  padding: 4px 8px;
  background: var(--bg-primary);
  border-radius: 5px;
  font-size: 12px;
  color: var(--text-primary);
}
.good {
  color: var(--success-color, #148456);
}
.bad {
  color: var(--error-color, #ce5440);
}
small {
  color: var(--text-secondary);
}
</style>
