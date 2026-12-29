<script setup lang="ts">
import { ui } from '@/i18n/messages'

import { computed, nextTick, onUnmounted, ref } from 'vue'
import { normalizeLocalPath } from '@ecos-studio/shared'
import { useAskCopilot } from '@/composables/useAskCopilot'
import { useWorkspace } from '@/composables/useWorkspace'
import AreaReport from './AreaReport.vue'
import PpaSummaryView from './PpaSummaryView.vue'
import TimingResults from './TimingResults.vue'
import { comparePpa, optimizationPrompt } from './quickPpa'
import { useRtlAssessment } from './useRtlAssessment'
const {
  modes,
  mode,
  selectMode,
  profile,
  congestion,
  topPaths,
  sdc,
  directory,
  timing,
  selectedScenario,
  util,
  activeWorkspace,
  projectEntry,
  resolvedProjectRoot,
  targetWorkspace,
  projectName,
  workspace,
  isActiveTarget,
  canApplyToActiveWorkspace,
  canApplyToProjectDefaults,
  projectSavedCoreUtil,
  useProject,
  ppaRuns,
  rtl,
  files,
  top,
  clock,
  noClock,
  target,
  targetCoreUtil,
  freq,
  pins,
  aspect,
  macro,
  width,
  height,
  count,
  estimate,
  busy,
  loading,
  updating,
  saving,
  error,
  partialSynthesis,
  revision,
  hasFloorplan,
  saveError,
  locked,
  reset,
  cancel,
  pickDirectory,
  clearFiles,
  pickFiles,
  submit,
  project,
  apply,
  applyToProject,
  applyToWorkspace,
  createWorkspaceWithRecommendation,
} = useRtlAssessment()
const { askCopilot } = useAskCopilot()
const { openProject } = useWorkspace()
const openingCopilotWorkspace = ref(false)
let unmounted = false
onUnmounted(() => {
  unmounted = true
})
const current = computed(() => ppaRuns.value?.[0])
const latest = computed(() => current.value?.estimate)
const previous = computed(() => ppaRuns.value?.[1])
const deltas = computed(() =>
  latest.value && previous.value ? comparePpa(latest.value, previous.value.estimate) : [],
)
const conditionsChanged = computed(
  () =>
    latest.value &&
    previous.value &&
    (latest.value.profile !== previous.value.estimate.profile ||
      latest.value.target !== previous.value.estimate.target ||
      current.value?.targetProfile !== previous.value.targetProfile),
)
const canAskCopilot = computed(() =>
  Boolean(latest.value && (isActiveTarget.value || targetWorkspace.value)),
)
const askCopilotTitle = computed(() =>
  !loading.value && !canAskCopilot.value
    ? ui('请先新建并打开工作区后使用 AI 分析')
    : undefined,
)

async function askAboutLatest() {
  if (!latest.value || openingCopilotWorkspace.value) return
  const prompt = optimizationPrompt(latest.value)
  if (isActiveTarget.value && workspace.value) {
    askCopilot({
      prompt,
      workspacePath: activeWorkspace.value ?? workspace.value,
    })
    return
  }
  const targetWs = targetWorkspace.value
  if (!targetWs) return
  if (
    activeWorkspace.value &&
    normalizeLocalPath(activeWorkspace.value) === normalizeLocalPath(targetWs.path)
  ) {
    askCopilot({
      prompt,
      workspacePath: activeWorkspace.value,
    })
    return
  }
  if (typeof openProject !== 'function') return
  const previousActive = activeWorkspace.value
  openingCopilotWorkspace.value = true
  try {
    const projectContext = resolvedProjectRoot.value
      ? {
          projectRoot: resolvedProjectRoot.value,
          projectName: projectName.value ?? '',
        }
      : undefined
    const opened = await openProject(
      {
        id: targetWs.path,
        path: targetWs.path,
        name: `${projectName.value || targetWs.id} · ${targetWs.id}`,
        lastOpened: new Date(),
      },
      projectContext ? { projectContext } : {},
    )
    if (!opened || unmounted) return
    await nextTick()
    if (unmounted) return
    const workspacePath =
      activeWorkspace.value &&
      (normalizeLocalPath(activeWorkspace.value) === normalizeLocalPath(targetWs.path) ||
        activeWorkspace.value !== previousActive)
        ? activeWorkspace.value
        : targetWs.path
    askCopilot({
      prompt,
      workspacePath,
    })
  } finally {
    openingCopilotWorkspace.value = false
  }
}
</script>
<template>
  <div>
    <main class="planner stack">
      <header class="toolbar between">
        <div>
          <small>{{ ui('② 快速面积 / 时序评估 · ICS55 9T') }}</small>
          <h1>{{ ui('RTL 快速评估') }}</h1>
        </div>
        <div class="toolbar">
          <RouterLink
            v-if="projectEntry"
            class="workspace-return"
            :to="{
              path: '/projects',
              query: {
                projectRoot: projectEntry.projectRoot,
                ...(projectEntry.workspaceId
                  ? { workspaceId: projectEntry.workspaceId }
                  : {}),
              },
            }"
          >
            {{ ui('← 返回项目管理') }}
          </RouterLink>
          <RouterLink
            v-else-if="activeWorkspace"
            class="workspace-return"
            to="/workspace/home"
          >
            {{ ui('← 返回工作区') }}
          </RouterLink>
          <div class="modes">
            <button
              type="button"
              :aria-pressed="useProject"
              :disabled="!workspace || locked"
              @click="useProject = true"
            >
              {{ ui('当前项目') }}
            </button>
            <button
              type="button"
              :aria-pressed="!useProject"
              :disabled="locked"
              @click="useProject = false"
            >
              {{ ui('独立 RTL 快速试算') }}
            </button>
          </div>
        </div>
      </header>
      <section
        v-if="latest"
        class="panel ppa-history"
        :aria-label="ui('工作区快速评估记录')"
      >
        <div class="toolbar">
          <details v-if="!timing">
            <summary>{{ ui('上次快速评估摘要') }}</summary>
            <PpaSummaryView :estimate="latest" />
          </details>
          <span
            v-if="!loading && revision != null && current?.revision !== revision"
            class="warning"
          >
            {{ ui('历史结果 · 工作区配置已变更，请重新评估。') }}
          </span>
          <button v-if="!timing" type="submit" form="rtl-assessment" :disabled="locked">
            {{ ui('重新评估') }}
          </button>
          <button
            type="button"
            data-testid="area-ask-copilot-latest"
            :disabled="locked || !canAskCopilot || openingCopilotWorkspace"
            :title="askCopilotTitle"
            @click="askAboutLatest"
          >
            {{ ui('让 AI 分析并优化关键路径') }}
          </button>
        </div>
        <div v-if="previous" class="toolbar">
          <b>{{ ui('RTL Before → After') }}</b>
          <span
            v-for="item in deltas"
            :key="item.label"
            :class="{ low: item.better, warning: item.better === false }"
          >
            {{ item.label }} {{ item.value }}
          </span>
          <span v-if="conditionsChanged">{{
            ui('两次评估条件不同，差值仅供参考。')
          }}</span>
        </div>
      </section>
      <div class="cards" role="group" :aria-label="ui('评估模式')">
        <button
          v-for="(label, key) in modes"
          :key="key"
          type="button"
          class="mode"
          :disabled="locked"
          :aria-pressed="mode === key"
          @click="selectMode(key)"
        >
          {{ label }}
        </button>
      </div>
      <form id="rtl-assessment" class="panel input-grid" @submit.prevent="submit">
        <div v-if="!useProject" class="stack">
          <div class="toolbar between">
            <b>{{ ui('RTL 源码') }}{{ directory ? '' : ' ' + ui('· 合计 ≤ 2 MiB') }}</b
            ><button type="button" :disabled="locked" @click="pickFiles">
              {{ ui('选择 .v / .sv 文件') }}
            </button>
            <button type="button" :disabled="locked" @click="pickDirectory">
              {{ ui('选择本地目录') }}
            </button>
          </div>
          <div v-if="directory" class="toolbar">
            <span data-user-content>{{ directory }}</span
            ><button type="button" :disabled="locked" @click="clearFiles">
              {{ ui('清空') }}
            </button>
          </div>
          <div v-if="files.length" class="toolbar">
            <span data-user-content
              >{{ files.map((f) => f.path).join(' · ')
              }}{{ ui('（编辑首个文件）') }}</span
            ><button type="button" :disabled="locked" @click="clearFiles">
              {{ ui('清空') }}
            </button>
          </div>
          <textarea
            v-if="!directory"
            v-model="rtl"
            required
            :disabled="locked"
            spellcheck="false"
            :placeholder="ui('粘贴 Verilog 或 SystemVerilog 模块…')"
            :aria-label="ui('RTL 编辑器')"
            @input="reset"
          />
        </div>
        <div v-else class="stack">
          <small>{{ ui('PROJECT / RTL') }}</small>
          <h2 data-user-content>{{ projectName }}</h2>
          <span v-if="resolvedProjectRoot" data-user-content
            >{{ ui('项目目录') }} {{ resolvedProjectRoot }}</span
          >
          <span v-if="workspace && workspace !== resolvedProjectRoot" data-user-content>{{
            workspace
          }}</span>
          <p>
            {{
              ui(
                '使用当前项目 RTL 和已绑定的宏库在临时目录只读综合，不会新建或改动工作区。',
              )
            }}
          </p>
        </div>
        <fieldset :disabled="locked">
          <template v-if="mode !== 'area'">
            <label
              >{{ ui('时序策略')
              }}<select v-model="profile" :aria-label="ui('时序策略')" @change="reset">
                <option value="fast-timing-v1">
                  {{ ui('fast-timing-v1 (DELAY 1 · 快速)') }}
                </option>
                <option value="timing-opt-v1">
                  {{ ui('timing-opt-v1 (DELAY 4 · 摸底极限)') }}
                </option>
              </select></label
            >
            <label
              >{{ ui('关键路径 Top N')
              }}<input
                v-model.number="topPaths"
                type="number"
                min="1"
                max="100"
                required
                @input="reset"
            /></label>
          </template>
          <label
            >{{ ui('目标模板')
            }}<select v-model="target" @change="project">
              <option value="mpc-frame">MPC-Frame（≤ 1.0 mm²）</option>
              <option value="mpw">MPW（≥ 1.0 × 1.0 mm）</option>
              <option value="free">{{ ui('自由评估') }}</option>
            </select></label
          >
          <label v-if="target === 'free' && mode !== 'timing'"
            >{{ ui('配置参考 core_util (%)')
            }}<input
              type="number"
              min="1"
              max="100"
              step="any"
              v-model.number="targetCoreUtil"
              :placeholder="ui('可选')"
              @change="project"
          /></label>
          <label v-if="mode !== 'timing'"
            >{{ ui('用户 IO 数')
            }}<input
              v-model.number="pins"
              type="number"
              min="0"
              :placeholder="ui('未映射')"
              @input="project"
          /></label>
          <label
            >{{ ui('顶层模块')
            }}<input v-model.trim="top" :placeholder="ui('自动识别')" @input="reset"
          /></label>
          <label
            >{{ ui('时钟端口')
            }}<input
              v-model.trim="clock"
              :disabled="noClock"
              :placeholder="ui('自动识别')"
              @input="reset"
          /></label>
          <label
            >{{ ui('主频 MHz')
            }}<input
              v-model.number="freq"
              type="number"
              min="0.001"
              step="any"
              :placeholder="ui('默认预算')"
              @input="project"
          /></label>
          <label v-if="mode !== 'timing'"
            >{{ ui('宽高比 W/H')
            }}<input
              v-model.number="aspect"
              type="number"
              required
              min=".25"
              max="4"
              step=".01"
              @input="project"
          /></label>
          <label
            ><input v-model="noClock" type="checkbox" @change="reset" />
            {{ ui('无时钟设计') }}</label
          >
          <label v-if="mode !== 'area'" class="sdc"
            >{{ ui('SDC 约束（可选，优先于主频和时钟参数，仅使用可信来源）') }}
            <textarea
              v-model="sdc"
              :aria-label="ui('SDC 约束')"
              maxlength="262144"
              placeholder="create_clock -period 10 [get_ports clk]"
              spellcheck="false"
              @input="reset"
            />
          </label>
          <button class="primary" type="submit">
            {{
              busy
                ? ui('正在综合…')
                : estimate || timing
                  ? ui('重新综合校验')
                  : useProject
                    ? ui('当前项目一键预估')
                    : ui('开始综合预估')
            }}
          </button>
        </fieldset>
      </form>
      <div v-if="busy" class="toolbar" role="status">
        <progress /> {{ ui('本地 ECC 正在综合') }}
        <button @click="cancel">{{ ui('取消') }}</button>
      </div>
      <p v-if="error" class="warning" role="alert">{{ error }}</p>
      <section
        v-if="partialSynthesis.length"
        class="panel"
        :aria-label="ui('综合实测统计')"
      >
        <p class="warning" role="status">
          {{
            ui(
              'Post-Synth STA 超时，已保留综合实测统计。缺少完整快照，无法进行时序分析或参数推演。',
            )
          }}
        </p>
        <div class="cards">
          <strong v-for="fact in partialSynthesis" :key="fact">{{ fact }}</strong>
        </div>
      </section>
      <TimingResults
        v-if="timing"
        :record="timing"
        v-model:frequency="freq"
        v-model:congestion="congestion"
        :busy="locked"
        :stale="updating || !!error"
        @project="project"
        @synthesize="submit"
      />
      <AreaReport
        v-if="estimate"
        v-model:selected-scenario="selectedScenario"
        :estimate="estimate"
        :saving="saving"
        :stale="updating || !!error"
      >
        <template #controls="{ label }">
          <fieldset class="cards" :disabled="saving">
            <label
              >{{ label }} {{ ui('目标利用率') }} {{ util }}%<input
                v-model.number="util"
                type="range"
                min="25"
                max="95"
            /></label>
            <label
              >{{ ui('宽高比') }} {{ aspect
              }}<input
                v-model.number="aspect"
                type="range"
                min=".25"
                max="4"
                step=".05"
                @input="project"
            /></label>
            <label v-if="!timing"
              >{{ ui('目标频率') }} {{ freq }} MHz<input
                v-model.number="freq"
                type="range"
                min="1"
                :max="Math.max(1000, estimate.measurement.clocks.assumedFrequencyMhz)"
                @input="project"
            /></label>
          </fieldset>
          <div class="toolbar">
            <label
              ><input
                v-model="macro"
                :disabled="saving"
                type="checkbox"
                @change="project"
              />
              {{ ui('添加假设硬宏') }}</label
            >
            <template v-if="macro">
              <label
                >{{ ui('宽 µm')
                }}<input v-model.number="width" type="number" min="1" @input="project"
              /></label>
              <label
                >{{ ui('高 µm')
                }}<input v-model.number="height" type="number" min="1" @input="project"
              /></label>
              <label
                >{{ ui('数量')
                }}<input v-model.number="count" type="number" min="1" @input="project"
              /></label>
            </template>
            <span v-if="updating">{{ ui('更新投影中…') }}</span>
          </div>
          <aside v-if="estimate.physicalEstimate.requiresResynthesisForVerification">
            {{ ui('固定综合快照投影 · 需重新综合确认') }}
            <span v-if="macro">{{ ui('请在项目绑定真实硬宏后再验证。') }}</span>
          </aside>
        </template>
        <template #apply="{ label }">
          <div v-if="useProject" class="toolbar">
            <template v-if="!projectEntry || isActiveTarget">
              <button
                type="button"
                class="primary"
                data-testid="area-apply-active-workspace"
                :disabled="
                  locked ||
                  updating ||
                  !!error ||
                  !canApplyToActiveWorkspace ||
                  timing?.timingAnalysis.requiresResynthesisForVerification ||
                  estimate.physicalEstimate.requiresResynthesisForVerification
                "
                @click="apply"
              >
                {{
                  saving
                    ? ui('应用中…')
                    : `应用${selectedScenario === 'recommended' ? ui('推荐') : label} core_util 并返回工作区`
                }}
              </button>
              <button
                v-if="canApplyToProjectDefaults"
                type="button"
                data-testid="area-apply-project-default"
                :disabled="
                  locked ||
                  updating ||
                  !!error ||
                  timing?.timingAnalysis.requiresResynthesisForVerification ||
                  estimate.physicalEstimate.requiresResynthesisForVerification
                "
                @click="applyToProject"
              >
                {{ ui('同时写回项目默认配置') }}
              </button>
              <span v-if="!hasFloorplan">{{
                ui('当前流程没有 Floorplan 步骤，无法应用 core_util。')
              }}</span>
              <span v-else-if="revision == null">{{
                ui('请重新打开工作区以获取版本信息。')
              }}</span>
            </template>
            <template v-else>
              <button
                v-if="canApplyToProjectDefaults"
                type="button"
                class="primary"
                data-testid="area-apply-project-default"
                :disabled="
                  locked ||
                  updating ||
                  !!error ||
                  timing?.timingAnalysis.requiresResynthesisForVerification ||
                  estimate.physicalEstimate.requiresResynthesisForVerification
                "
                @click="applyToProject"
              >
                {{
                  saving
                    ? ui('应用中…')
                    : `写回项目默认配置（${selectedScenario === 'recommended' ? ui('推荐') : label} core_util）`
                }}
              </button>
              <button
                v-if="targetWorkspace"
                type="button"
                data-testid="area-apply-target-workspace"
                :disabled="
                  locked ||
                  updating ||
                  !!error ||
                  timing?.timingAnalysis.requiresResynthesisForVerification ||
                  estimate.physicalEstimate.requiresResynthesisForVerification
                "
                @click="applyToWorkspace"
              >
                {{ ui('应用到工作区') }} {{ targetWorkspace.id }} {{ ui('并打开') }}
              </button>
              <button
                v-else
                type="button"
                data-testid="area-create-workspace-with-util"
                :disabled="
                  locked ||
                  updating ||
                  !!error ||
                  timing?.timingAnalysis.requiresResynthesisForVerification ||
                  estimate.physicalEstimate.requiresResynthesisForVerification
                "
                @click="createWorkspaceWithRecommendation"
              >
                {{ ui('使用推荐参数新建工作区') }}
              </button>
            </template>
            <span v-if="projectSavedCoreUtil != null" role="status">
              {{ ui('已写回项目默认 floorplan.core_util =') }}
              {{ projectSavedCoreUtil }}{{ ui('（后续新建工作区自动继承）。') }}
            </span>
            <span v-if="saveError" class="warning" role="alert">{{ saveError }}</span>
          </div>
        </template>
      </AreaReport>
    </main>
  </div>
</template>
<style scoped src="./area.css"></style>
<style scoped>
.workspace-return {
  padding: 7px 10px;
  border: 1px solid var(--border-color);
  border-radius: 6px;
  background: var(--bg-secondary);
  font-weight: 600;
  text-decoration: none;
}
.ppa-history {
  display: grid;
  gap: 8px;
  padding: 10px 14px;
}
.ppa-history summary {
  cursor: pointer;
  font-weight: 600;
}
</style>
