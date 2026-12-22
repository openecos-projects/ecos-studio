<script setup lang="ts">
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
    <ol class="simple-steps" aria-label="极简向导进度">
      <li
        class="step-pill"
        :class="{ active: activeStep === 1, done: activeStep > 1 }"
        :aria-current="activeStep === 1 ? 'step' : undefined"
      >
        <span>1</span>{{ usingProjectSource ? '复用项目 RTL 源码' : '选 RTL 源码' }}
      </li>
      <li
        class="step-pill"
        :class="{ active: activeStep === 2 }"
        :aria-current="activeStep === 2 ? 'step' : undefined"
      >
        <span>2</span>体检摘要 &amp; 一键运行后端
      </li>
    </ol>

    <section
      class="step-card"
      :aria-label="usingProjectSource ? '复用当前项目 RTL' : '选择本地 RTL'"
    >
      <div class="card-head">
        <strong>{{
          usingProjectSource ? '第 1 步 · 复用当前项目 RTL' : '第 1 步 · 选择本地 RTL'
        }}</strong>
        <span class="simple-note">{{
          usingProjectSource
            ? '默认复用当前项目已导入的 RTL 源码，无需重新选择'
            : '支持 Verilog / SystemVerilog · 自动识别顶层与时钟'
        }}</span>
      </div>
      <fieldset class="source-fieldset" :disabled="busy || projectLoading || !!created">
        <div
          v-if="usingProjectSource && projectContext"
          class="simple-row"
          data-testid="simple-project-rtl-banner"
        >
          <span class="summary-chip accent"
            >当前项目 · {{ projectContext.projectName }}</span
          >
          <span class="simple-note">
            {{
              projectLoading
                ? '正在读取当前项目配置…'
                : `${projectContext.projectRoot} · ${inspection?.files.length ?? 0} 个文件`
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
            恢复复用当前项目 RTL
          </button>
          <button
            type="button"
            class="ai-btn"
            data-testid="simple-pick-directory"
            @click="pick('directory')"
          >
            <i class="ri-folder-open-line" aria-hidden="true" />
            {{ usingProjectSource ? '改选其他本地目录（新建工程）' : '选择本地目录' }}
          </button>
          <button
            type="button"
            class="ai-btn"
            data-testid="simple-pick-files"
            @click="pick('files')"
          >
            <i class="ri-file-code-line" aria-hidden="true" />
            {{ usingProjectSource ? '改选其他 RTL 文件（新建工程）' : '选择 RTL 文件' }}
          </button>
          <span v-if="!usingProjectSource" class="simple-note">
            {{
              paths.length
                ? `${paths[0]} · ${inspection?.files.length ?? 0} 个文件`
                : '选好目录或文件后自动开始体检'
            }}
          </span>
        </div>
        <details
          v-if="(usingProjectSource || paths.length) && inspection?.files.length"
          class="file-details"
        >
          <summary>查看已扫描文件（{{ inspection.files.length }} 个）</summary>
          <div v-for="file in inspection.files" :key="file.path" class="simple-note">
            {{ file.relativePath }} {{ file.testbench ? '· 测试台，不参与综合' : '' }}
          </div>
        </details>
      </fieldset>
    </section>

    <p v-if="(busy || projectLoading) && !report" role="status" class="simple-status">
      {{
        usingProjectSource
          ? '正在读取当前项目 RTL 并自动识别结构…'
          : '正在读取本地源码并识别结构…'
      }}
    </p>

    <section v-if="report" class="step-card" aria-label="体检摘要">
      <div class="card-head">
        <strong>第 2 步 · 体检摘要</strong>
        <span class="simple-note">
          Slang / Verilator ·
          {{
            report.verification.state === 'unavailable'
              ? '工具未安装·未验证'
              : verifying
                ? '正在校验…'
                : '校验耗时取决于本机环境'
          }}
        </span>
      </div>

      <div class="summary-badges" data-testid="simple-summary-badges">
        <span class="summary-chip">{{
          usingProjectSource
            ? `项目 ${projectContext?.projectName || name || '当前项目'}`
            : `工程 ${name || '待命名'}`
        }}</span>
        <span v-if="usingProjectSource" class="summary-chip">
          工作区 {{ workspaceId || '自动编号' }}
        </span>
        <span v-if="!hasMultipleTopCandidates" class="summary-chip">
          顶层 {{ top || '待识别' }}
        </span>
        <span class="summary-chip">
          {{
            noClock
              ? '纯组合逻辑（无时钟）'
              : clock
                ? `时钟 ${clock} · ${frequency} MHz`
                : '时钟待确认'
          }}
        </span>
        <span v-if="!usingProjectSource" class="summary-chip">
          {{
            target ||
            (suggestedParent
              ? suggestedParent + '（创建时确认）'
              : '新工程将建在所选目录下')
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
          <span>顶层模块（检测到 {{ topCandidates.length }} 个候选，请确认）</span>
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
          PPA 快速评估：{{ inspection.ppa.error }} 可继续原流程。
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
          目标频率已变更，可在下方“更多选项”中点击重新体检。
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
        <strong>更多选项（已自动配置）</strong>
        <span class="simple-note">{{ advancedSummary }}</span>
      </summary>
      <fieldset class="advanced-body" :disabled="busy || !!created">
        <template v-if="usingProjectSource">
          <div class="simple-row">
            <label class="inline-field">
              <span>工作区名称</span>
              <input
                class="ai-input"
                aria-label="工作区名称"
                data-testid="simple-workspace-id"
                v-model.trim="workspaceId"
                :readonly="workspaceIdLocked"
                maxlength="80"
                placeholder="自动编号（如 ws_0001）"
              />
            </label>
            <span class="simple-note">
              将新建在当前项目目录 {{ projectContext?.projectRoot }} 下
            </span>
          </div>
        </template>
        <template v-else>
          <div class="simple-fields">
            <label class="mode-card">
              <input type="radio" value="reference" v-model="mode" />
              <span>
                <strong>原位引用本地目录</strong>
                <small class="simple-note"
                  >直接关联现有代码目录，保持与本地 Git 同步</small
                >
              </span>
            </label>
            <label class="mode-card">
              <input type="radio" value="copy" v-model="mode" />
              <span>
                <strong>复制到独立受管工程目录</strong>
                <small class="simple-note">复制一份源码到新工程，避免误改原文件</small>
              </span>
            </label>
          </div>

          <div class="simple-row">
            <label class="inline-field">
              <span>工程名</span>
              <input
                class="ai-input"
                aria-label="工程名"
                v-model.trim="name"
                maxlength="80"
                placeholder="根据顶层自动填写"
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
              选择目标目录
            </button>
            <span class="simple-note">
              {{
                target ||
                (suggestedParent
                  ? suggestedParent + '（创建时确认）'
                  : '新工程将建在所选目录下')
              }}
            </span>
          </div>
        </template>

        <div class="simple-fields">
          <label v-if="!hasMultipleTopCandidates" class="inline-field">
            <span>顶层模块</span>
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
              <span>时钟端口</span>
              <input class="ai-input" v-model="clock" list="local-clocks" />
            </label>
            <datalist id="local-clocks">
              <option v-for="port in inspection?.clockCandidates" :key="port">
                {{ port }}
              </option>
            </datalist>
            <label class="inline-field">
              <span>目标频率 (MHz)</span>
              <input class="ai-input" type="number" min="0" v-model.number="frequency" />
            </label>
          </template>
        </div>

        <div class="simple-row">
          <label class="ai-choice">
            <input type="checkbox" v-model="noClock" />无时钟（组合逻辑）
          </label>
          <label class="ai-choice">
            <input
              type="checkbox"
              v-model="mpc"
              :disabled="!top"
              @change="perform(() => inspect('contract'))"
            />检查 MPC66 v1 五端口契约
          </label>
          <label class="ai-choice">
            <input
              type="checkbox"
              v-model="ppaPreflight"
              :disabled="busy"
            />体检时运行快速 PPA 估算（可选，仅作参考）
          </label>
          <button
            v-if="inspection && top"
            type="button"
            class="ai-btn"
            :disabled="busy"
            @click="perform(() => inspect('contract'))"
          >
            重新体检
          </button>
        </div>

        <details v-if="inspection?.fastcheck?.diagnostics?.length" class="simple-note">
          <summary>工具链诊断 · {{ inspection.fastcheck.diagnostics.length }} 条</summary>
          <div v-for="(item, index) in inspection.fastcheck.diagnostics" :key="index">
            {{ item.engine }} · {{ item.path }} {{ item.line }} · {{ item.message }}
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
              ? '在当前项目下新建工作区，并立即启动 ECC 后端 RTL-to-GDS 全流程（不依赖 AI 模型）'
              : '自动创建工程与默认工作区，并立即启动 ECC 后端 RTL-to-GDS 全流程（不依赖 AI 模型）'
          "
          @click="create('run')"
        >
          <i class="ri-play-fill" aria-hidden="true" />
          {{
            created
              ? '重试打开工作区'
              : usingProjectSource
                ? '一键创建工作区并自动运行后端'
                : '一键建工程并自动运行后端'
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
          启动 AI Autopilot 自动流片<span
            v-if="!usingProjectSource && mode === 'reference' && !created"
            >（复制源码到新工程）</span
          >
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
            usingProjectSource ? '仅创建工作区，稍后手动运行' : '仅创建工程，稍后手动运行'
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
          切换到自定义完整向导
        </button>
      </div>
    </footer>
  </div>
</template>

<style scoped src="./simpleRtlIntake.css" />
