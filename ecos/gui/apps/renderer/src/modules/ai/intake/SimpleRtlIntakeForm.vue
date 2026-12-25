<script setup lang="ts">
import { runtimeText, ui } from '@/i18n/messages'

import { watch } from 'vue'
import { AiRtlIntakeReport } from '@ecos/ai-ui'
import PpaSummaryView from '@/views/area/PpaSummaryView.vue'
import { useLocalRtlIntake, type SimpleIntakeExistingProject } from './useLocalRtlIntake'

const props = withDefaults(
  defineProps<{
    showSwitchCustom?: boolean
    showError?: boolean
    existingProject?: SimpleIntakeExistingProject | null
  }>(),
  {
    showSwitchCustom: false,
    showError: true,
    existingProject: null,
  },
)

const emit = defineEmits<{
  close: []
  'switch-custom': []
  'update:busy': [value: boolean]
  'update:error': [value: string]
}>()

const {
  projectContext,
  usingProjectSource,
  projectLoading,
  workspaceId,
  workspaceIdLocked,
  busy,
  error,
  target,
  name,
  created,
  paths,
  mode,
  inspection,
  top,
  clock,
  noClock,
  frequency,
  mpc,
  ppaPreflight,
  verifying,
  advancedOpen,
  report,
  topCandidates,
  hasMultipleTopCandidates,
  suggestedParent,
  activeStep,
  valid,
  attentionReason,
  advancedSummary,
  perform,
  pickTarget,
  inspect,
  pick,
  useProjectRtl,
  create,
} = useLocalRtlIntake(
  () => emit('close'),
  () => props.existingProject,
)

watch(busy, (value) => emit('update:busy', value), { immediate: true })
watch(error, (value) => emit('update:error', value), { immediate: true })

function onAdvancedToggle(event: Event) {
  advancedOpen.value = (event.target as HTMLDetailsElement).open
}
</script>

<template>
  <div class="simple-intake" data-testid="simple-rtl-intake">
    <ol class="simple-steps" :aria-label="ui('极简向导进度')">
      <li
        class="step-pill"
        :class="{ active: activeStep === 1, done: activeStep > 1 }"
        :aria-current="activeStep === 1 ? 'step' : undefined"
      >
        <span>1</span
        >{{ usingProjectSource ? ui('复用项目 RTL 源码') : ui('选 RTL 源码') }}
      </li>
      <li
        class="step-pill"
        :class="{ active: activeStep === 2 }"
        :aria-current="activeStep === 2 ? 'step' : undefined"
      >
        <span>2</span>{{ ui('体检摘要 & 一键运行后端') }}
      </li>
    </ol>

    <section
      class="step-card"
      :aria-label="usingProjectSource ? ui('复用当前项目 RTL') : ui('选择本地 RTL')"
    >
      <div class="card-head">
        <strong>{{
          usingProjectSource
            ? ui('第 1 步 · 复用当前项目 RTL')
            : ui('第 1 步 · 选择本地 RTL')
        }}</strong>
        <span class="simple-note">{{
          usingProjectSource
            ? ui('默认复用当前项目已导入的 RTL 源码，无需重新选择')
            : ui('支持 Verilog / SystemVerilog · 自动识别顶层与时钟')
        }}</span>
      </div>
      <fieldset class="source-fieldset" :disabled="busy || projectLoading || !!created">
        <div
          v-if="usingProjectSource && projectContext"
          class="simple-row"
          data-testid="simple-project-rtl-banner"
        >
          <span class="summary-chip accent" data-user-content
            >{{ ui('当前项目 ·') }} {{ projectContext.projectName }}</span
          >
          <span class="simple-note" data-user-content>
            {{
              projectLoading
                ? ui('正在读取当前项目配置…')
                : ui(
                    '{0} · {1} 个文件',
                    projectContext.projectRoot,
                    inspection?.files.length ?? 0,
                  )
            }}
          </span>
        </div>
        <div class="simple-row">
          <button
            v-if="!usingProjectSource && projectContext"
            type="button"
            class="ai-btn"
            data-testid="simple-reuse-project-rtl"
            @click="useProjectRtl"
          >
            <i class="ri-arrow-go-back-line" aria-hidden="true" />
            {{ ui('恢复复用当前项目 RTL') }}
          </button>
          <button
            type="button"
            class="ai-btn"
            data-testid="simple-pick-directory"
            @click="pick('directory')"
          >
            <i class="ri-folder-open-line" aria-hidden="true" />
            {{
              usingProjectSource ? ui('改选其他本地目录（新建工程）') : ui('选择本地目录')
            }}
          </button>
          <button
            type="button"
            class="ai-btn"
            data-testid="simple-pick-files"
            @click="pick('files')"
          >
            <i class="ri-file-code-line" aria-hidden="true" />
            {{
              usingProjectSource
                ? ui('改选其他 RTL 文件（新建工程）')
                : ui('选择 RTL 文件')
            }}
          </button>
          <span v-if="!usingProjectSource" class="simple-note" data-user-content>
            {{
              paths.length
                ? ui('{0} · {1} 个文件', paths[0], inspection?.files.length ?? 0)
                : ui('选好目录或文件后自动开始体检')
            }}
          </span>
        </div>
        <details
          v-if="(usingProjectSource || paths.length) && inspection?.files.length"
          class="file-details"
        >
          <summary>
            {{ ui('查看已扫描文件（') }}{{ inspection.files.length }} {{ ui('个）') }}
          </summary>
          <div v-for="file in inspection.files" :key="file.path" class="simple-note">
            <span data-user-content>{{ file.relativePath }}</span>
            {{ file.testbench ? ui('· 测试台，不参与综合') : '' }}
          </div>
        </details>
      </fieldset>
    </section>

    <p v-if="(busy || projectLoading) && !report" role="status" class="simple-status">
      {{
        usingProjectSource
          ? ui('正在读取当前项目 RTL 并自动识别结构…')
          : ui('正在读取本地源码并识别结构…')
      }}
    </p>

    <section v-if="report" class="step-card" :aria-label="ui('体检摘要')">
      <div class="card-head">
        <strong>{{ ui('第 2 步 · 体检摘要') }}</strong>
        <span class="simple-note">
          Slang / Verilator ·
          {{
            report.verification.state === 'unavailable'
              ? ui('工具未安装·未验证')
              : verifying
                ? ui('正在校验…')
                : ui('校验耗时取决于本机环境')
          }}
        </span>
      </div>

      <div class="summary-badges" data-testid="simple-summary-badges" data-user-content>
        <span class="summary-chip">{{
          usingProjectSource
            ? ui('项目 {0}', projectContext?.projectName || name || ui('当前项目'))
            : ui('工程 {0}', name || ui('待命名'))
        }}</span>
        <span v-if="usingProjectSource" class="summary-chip">
          {{ ui('工作区') }} {{ workspaceId || ui('自动编号') }}
        </span>
        <span v-if="!hasMultipleTopCandidates" class="summary-chip">
          {{ ui('顶层') }} {{ top || ui('待识别') }}
        </span>
        <span class="summary-chip">
          {{
            noClock
              ? ui('纯组合逻辑（无时钟）')
              : clock
                ? ui('时钟 {0} · {1} MHz', clock, frequency)
                : ui('时钟待确认')
          }}
        </span>
        <span v-if="!usingProjectSource" class="summary-chip">
          {{
            target ||
            (suggestedParent
              ? suggestedParent + ui('（创建时确认）')
              : ui('新工程将建在所选目录下'))
          }}
        </span>
        <span v-if="mpc" class="summary-chip accent">MPC66 v1</span>
      </div>

      <fieldset
        v-if="hasMultipleTopCandidates"
        class="top-picker"
        :disabled="busy || !!created"
      >
        <label class="inline-field">
          <span
            >{{ ui('顶层模块（检测到') }} {{ topCandidates.length }}
            {{ ui('个候选，请确认）') }}</span
          >
          <select class="ai-input" v-model="top" @change="perform(() => inspect('top'))">
            <option v-for="item in topCandidates" :key="item" :value="item">
              {{ item }}
            </option>
          </select>
        </label>
      </fieldset>

      <AiRtlIntakeReport :report="report" :loading-verification="verifying" />

      <div v-if="ppaPreflight && inspection?.ppa" class="ppa-box">
        <p v-if="inspection.ppa.error" class="simple-note" role="status">
          {{ ui('PPA 快速评估：') }} {{ runtimeText(inspection.ppa.error) }}
          {{ ui('可继续原流程。') }}
        </p>
        <PpaSummaryView
          v-if="inspection.ppa.estimate"
          :estimate="inspection.ppa.estimate"
        />
        <p
          v-if="
            frequency &&
            inspection.ppa.estimate?.target &&
            frequency !== inspection.ppa.estimate.target
          "
          class="simple-note"
        >
          {{ ui('目标频率已变更，可在下方“更多选项”中点击重新体检。') }}
        </p>
      </div>

      <p v-if="attentionReason" class="attention-hint" role="status">
        <i class="ri-information-line" aria-hidden="true" /> {{ attentionReason }}
      </p>
    </section>

    <details
      class="simple-advanced"
      data-testid="simple-advanced-options"
      :open="advancedOpen"
      @toggle="onAdvancedToggle"
    >
      <summary>
        <strong>{{ ui('更多选项（已自动配置）') }}</strong>
        <span class="simple-note" data-user-content>{{ advancedSummary }}</span>
      </summary>
      <fieldset class="advanced-body" :disabled="busy || !!created">
        <template v-if="usingProjectSource">
          <div class="simple-row">
            <label class="inline-field">
              <span>{{ ui('工作区名称') }}</span>
              <input
                class="ai-input"
                :aria-label="ui('工作区名称')"
                data-testid="simple-workspace-id"
                v-model.trim="workspaceId"
                :readonly="workspaceIdLocked"
                maxlength="80"
                :placeholder="ui('自动编号（如 ws_0001）')"
              />
            </label>
            <span class="simple-note">
              {{ ui('将新建在当前项目目录') }} {{ projectContext?.projectRoot }}
              {{ ui('下') }}
            </span>
          </div>
        </template>
        <template v-else>
          <div class="simple-fields">
            <label class="mode-card">
              <input type="radio" value="reference" v-model="mode" />
              <span>
                <strong>{{ ui('原位引用本地目录') }}</strong>
                <small class="simple-note">{{
                  ui('直接关联现有代码目录，保持与本地 Git 同步')
                }}</small>
              </span>
            </label>
            <label class="mode-card">
              <input type="radio" value="copy" v-model="mode" />
              <span>
                <strong>{{ ui('复制到独立受管工程目录') }}</strong>
                <small class="simple-note">{{
                  ui('复制一份源码到新工程，避免误改原文件')
                }}</small>
              </span>
            </label>
          </div>

          <div class="simple-row">
            <label class="inline-field">
              <span>{{ ui('工程名') }}</span>
              <input
                class="ai-input"
                :aria-label="ui('工程名')"
                v-model.trim="name"
                maxlength="80"
                :placeholder="ui('根据顶层自动填写')"
              />
            </label>
            <button
              type="button"
              class="ai-btn"
              data-testid="simple-pick-target"
              @click="
                perform(async () => {
                  await pickTarget(suggestedParent)
                })
              "
            >
              {{ ui('选择目标目录') }}
            </button>
            <span class="simple-note">
              {{
                target ||
                (suggestedParent
                  ? suggestedParent + ui('（创建时确认）')
                  : ui('新工程将建在所选目录下'))
              }}
            </span>
          </div>
        </template>

        <div class="simple-fields">
          <label v-if="!hasMultipleTopCandidates" class="inline-field">
            <span>{{ ui('顶层模块') }}</span>
            <select
              class="ai-input"
              v-model="top"
              @change="perform(() => inspect('top'))"
            >
              <option v-for="item in topCandidates" :key="item" :value="item">
                {{ item }}
              </option>
            </select>
          </label>
          <template v-if="!noClock">
            <label class="inline-field">
              <span>{{ ui('时钟端口') }}</span>
              <input class="ai-input" v-model="clock" list="local-clocks" />
            </label>
            <datalist id="local-clocks">
              <option v-for="port in inspection?.clockCandidates" :key="port">
                {{ port }}
              </option>
            </datalist>
            <label class="inline-field">
              <span>{{ ui('目标频率 (MHz)') }}</span>
              <input class="ai-input" type="number" min="0" v-model.number="frequency" />
            </label>
          </template>
        </div>

        <div class="simple-row">
          <label class="ai-choice">
            <input type="checkbox" v-model="noClock" />{{ ui('无时钟（组合逻辑）') }}
          </label>
          <label class="ai-choice">
            <input
              type="checkbox"
              v-model="mpc"
              :disabled="!top"
              @change="perform(() => inspect('contract'))"
            />{{ ui('检查 MPC66 v1 五端口契约') }}
          </label>
          <label class="ai-choice">
            <input type="checkbox" v-model="ppaPreflight" :disabled="busy" />{{
              ui('体检时运行快速 PPA 估算（可选，仅作参考）')
            }}
          </label>
          <button
            v-if="inspection && top"
            type="button"
            class="ai-btn"
            :disabled="busy"
            @click="perform(() => inspect('contract'))"
          >
            {{ ui('重新体检') }}
          </button>
        </div>

        <details v-if="inspection?.fastcheck?.diagnostics?.length" class="simple-note">
          <summary>
            {{ ui('工具链诊断 ·') }} {{ inspection.fastcheck.diagnostics.length }}
            {{ ui('条') }}
          </summary>
          <div v-for="(item, index) in inspection.fastcheck.diagnostics" :key="index">
            {{ item.engine }} ·
            <span data-user-content>{{ item.path }} {{ item.line }}</span> ·
            {{ item.message }}
          </div>
        </details>
      </fieldset>
    </details>

    <p v-if="props.showError && error" role="alert" class="simple-error">
      {{ error }}
    </p>

    <footer class="simple-actions">
      <div class="primary-actions">
        <button
          type="button"
          class="ai-btn primary"
          data-testid="simple-create-and-run"
          :disabled="busy || projectLoading || (!valid && !created)"
          :title="
            usingProjectSource
              ? ui(
                  '在当前项目下新建工作区，并立即启动 ECC 后端 RTL-to-GDS 全流程（不依赖 AI 模型）',
                )
              : ui(
                  '自动创建工程与默认工作区，并立即启动 ECC 后端 RTL-to-GDS 全流程（不依赖 AI 模型）',
                )
          "
          @click="create('run')"
        >
          <i class="ri-play-fill" aria-hidden="true" />
          {{
            created
              ? ui('重试打开工作区')
              : usingProjectSource
                ? ui('一键创建工作区并自动运行后端')
                : ui('一键建工程并自动运行后端')
          }}
        </button>
        <button
          v-if="!created || usingProjectSource || mode === 'copy'"
          type="button"
          class="ai-btn secondary"
          data-testid="simple-create-autopilot"
          :disabled="busy || projectLoading || (!valid && !created)"
          @click="create('autopilot')"
        >
          <i class="ri-sparkling-line" aria-hidden="true" />
          {{ ui('启动 AI 托管自动流片')
          }}<span v-if="!usingProjectSource && mode === 'reference' && !created">{{
            ui('（复制源码到新工程）')
          }}</span>
        </button>
      </div>
      <div class="tertiary-actions">
        <button
          type="button"
          class="link-btn"
          data-testid="simple-create-only"
          :disabled="busy || projectLoading || (!valid && !created)"
          @click="create('workspace')"
        >
          {{
            usingProjectSource
              ? ui('仅创建工作区，稍后手动运行')
              : ui('仅创建工程，稍后手动运行')
          }}
        </button>
        <button
          v-if="props.showSwitchCustom"
          type="button"
          class="link-btn"
          data-testid="simple-switch-custom"
          :disabled="busy"
          @click="emit('switch-custom')"
        >
          {{ ui('切换到自定义完整向导') }}
        </button>
      </div>
    </footer>
  </div>
</template>

<style scoped src="./simpleRtlIntake.css" />
