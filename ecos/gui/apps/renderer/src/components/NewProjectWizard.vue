<template>
  <div
    class="new-workspace-wizard-overlay fixed inset-0 z-[100] flex items-center justify-center bg-black/45"
    :class="isWizardMaximized ? 'p-0' : 'p-4 sm:p-6'"
    @click.self="closeWizard"
  >
    <div
      class="new-workspace-wizard-panel relative flex w-full flex-col overflow-hidden border border-(--border-color) bg-(--bg-primary) shadow-[0_28px_70px_-24px_rgba(0,0,0,0.55)]"
      :class="
        isWizardMaximized
          ? 'h-full max-h-none max-w-none rounded-none'
          : 'h-[88vh] max-h-[900px] max-w-6xl rounded-[20px]'
      "
      :data-current-step="currentStep"
    >
      <button
        type="button"
        class="absolute top-5 right-15 z-20 flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg border border-(--border-color) bg-(--bg-secondary)/60 text-(--text-secondary) transition-colors duration-200 hover:bg-(--bg-secondary) hover:text-(--text-primary)"
        :title="isWizardMaximized ? t('restoreWindow') : t('maximizeWindow')"
        :aria-label="isWizardMaximized ? t('restoreWindow') : t('maximizeWindow')"
        :aria-pressed="isWizardMaximized"
        @click="isWizardMaximized = !isWizardMaximized"
      >
        <i
          :class="isWizardMaximized ? 'ri-fullscreen-exit-line' : 'ri-fullscreen-line'"
          aria-hidden="true"
        ></i>
      </button>
      <button
        @click="closeWizard"
        class="absolute top-5 right-5 z-20 flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg border border-(--border-color) bg-(--bg-secondary)/60 text-(--text-secondary) transition-colors duration-200 hover:bg-(--bg-secondary) hover:text-(--text-primary)"
        :title="t('close')"
      >
        <i class="ri-close-line text-lg"></i>
      </button>

      <div class="flex min-h-0 flex-1 flex-col md:flex-row">
        <aside
          class="flex w-full shrink-0 flex-col border-b border-(--border-color) bg-(--bg-secondary)/35 p-6 md:w-72 md:border-r md:border-b-0"
        >
          <div class="mb-7 pr-20 md:pr-0">
            <h1 class="text-2xl font-bold text-(--text-primary)">{{ wizardTitle }}</h1>
            <p class="mt-1 text-sm text-(--text-secondary)">
              {{ t('workspaceSubtitle') }}
            </p>
            <div
              v-if="canUseSimpleMode"
              class="mt-4 grid gap-1.5 rounded-xl border border-(--border-color) bg-(--bg-primary)/75 p-1.5"
              role="group"
              data-testid="wizard-mode-switcher"
              :aria-label="locale === 'zh-CN' ? '创建模式切换' : 'Creation Mode'"
            >
              <button
                type="button"
                class="flex cursor-pointer items-center gap-2 rounded-lg px-3 py-2 text-left text-xs font-semibold transition-colors duration-200"
                :class="
                  wizardMode === 'simple'
                    ? 'bg-(--accent-action) text-(--accent-text)'
                    : 'text-(--text-secondary) hover:bg-(--bg-secondary) hover:text-(--text-primary)'
                "
                :aria-pressed="wizardMode === 'simple'"
                :disabled="templateBusy || simpleIntakeBusy"
                data-testid="wizard-mode-simple"
                @click="wizardMode = 'simple'"
              >
                <i class="ri-flashlight-line shrink-0" aria-hidden="true"></i>
                <span>{{
                  locale === 'zh-CN'
                    ? '极简模式（选 RTL 一键跑后端）'
                    : 'Simple Mode (1-Click RTL)'
                }}</span>
              </button>
              <button
                type="button"
                class="flex cursor-pointer items-center gap-2 rounded-lg px-3 py-2 text-left text-xs font-semibold transition-colors duration-200"
                :class="
                  wizardMode === 'custom'
                    ? 'bg-(--accent-action) text-(--accent-text)'
                    : 'text-(--text-secondary) hover:bg-(--bg-secondary) hover:text-(--text-primary)'
                "
                :aria-pressed="wizardMode === 'custom'"
                :disabled="simpleIntakeBusy"
                data-testid="wizard-mode-custom"
                @click="wizardMode = 'custom'"
              >
                <i class="ri-sliders-horizontal-line shrink-0" aria-hidden="true"></i>
                <span>{{
                  locale === 'zh-CN'
                    ? '自定义配置（完整向导）'
                    : 'Manual Setup (Full Wizard)'
                }}</span>
              </button>
            </div>
            <div
              v-if="sourceContext"
              class="mt-4 rounded-lg border border-(--accent-color)/35 bg-(--accent-color)/10 p-3 text-xs"
            >
              <p class="font-bold text-(--text-primary)">{{ t('createdFrom') }}</p>
              <p class="mt-1 truncate text-(--text-secondary)">
                {{ sourceContext.projectName || projectContext.project_name }} /
                {{ sourceContext.workspaceName || sourceContext.workspaceId }} /
                {{
                  t('sourceStepOutput', { step: stepTitleFor(sourceContext.step ?? '') })
                }}
              </p>
            </div>
          </div>

          <WizardStepIndicator
            v-if="wizardMode === 'custom'"
            :steps="steps"
            :current-step="currentStep"
            :highest-step="highestStep"
            @select="handleStepClick"
          />
          <div
            v-else
            class="rounded-xl border border-(--border-color) bg-(--bg-primary)/60 p-4 text-xs leading-5 text-(--text-secondary)"
            data-testid="wizard-simple-sidebar-hint"
          >
            <p class="font-semibold text-(--text-primary)">
              {{
                simpleExistingProject
                  ? locale === 'zh-CN'
                    ? '复用项目 RTL → 自动体检 → 一键新建工作区'
                    : 'Reuse Project RTL → Auto-Inspect → Run'
                  : locale === 'zh-CN'
                    ? '选 RTL → 自动体检 → 一键运行'
                    : 'Pick RTL → Auto-Inspect → Run'
              }}
            </p>
            <p class="mt-2">
              {{
                simpleExistingProject
                  ? locale === 'zh-CN'
                    ? '默认复用当前项目已配置的 RTL 源码与参数，自动体检后直接新建工作区并启动 ECC 后端流程；也可改选其他本地 RTL 或切回自定义完整向导。'
                    : 'Reuses the current project RTL sources and defaults to create a new workspace and start the ECC flow immediately, or pick external RTL instead.'
                  : locale === 'zh-CN'
                    ? '自动识别顶层模块与时钟，自动创建工程和默认工作区，并立即启动 ECC 后端流程；随时可切回自定义完整向导。'
                    : 'Auto-discovers top module and clock, creates project + default workspace, and starts the ECC flow immediately.'
              }}
            </p>
          </div>
        </aside>

        <main class="flex min-w-0 flex-1 flex-col">
          <section
            v-if="wizardMode === 'simple'"
            class="custom-scrollbar min-h-0 flex-1 overflow-y-auto p-6 md:p-8"
          >
            <div class="mx-auto w-full max-w-4xl">
              <SimpleRtlIntakeForm
                show-switch-custom
                :existing-project="simpleExistingProject"
                @update:busy="simpleIntakeBusy = $event"
                @close="emit('close')"
                @switch-custom="wizardMode = 'custom'"
              />
            </div>
          </section>
          <section
            v-else
            class="custom-scrollbar min-h-0 flex-1"
            :class="
              currentStep === 2
                ? 'overflow-y-auto p-4 md:p-5'
                : 'overflow-y-auto p-6 md:p-8'
            "
          >
            <Transition name="fade-slide" mode="out-in">
              <div
                v-if="currentStep === 1"
                key="project-rtl"
                class="mx-auto w-full max-w-5xl space-y-6"
              >
                <header v-if="standaloneWorkspace" class="mb-7">
                  <h2 class="text-2xl font-bold text-(--text-primary)">
                    {{ t('workspaceSetup') }}
                  </h2>
                  <p class="mt-2 text-sm text-(--text-secondary)">
                    {{ t('standaloneUpdate') }}
                  </p>
                </header>

                <header v-else class="mb-7">
                  <h2 class="text-2xl font-bold text-(--text-primary)">
                    {{ t('projectSetup') }}
                  </h2>
                  <p class="mt-2 text-sm text-(--text-secondary)">
                    {{
                      lockProjectContext
                        ? t('selectedBackendProject')
                        : t('chooseProject')
                    }}
                  </p>
                </header>

                <div
                  v-if="standaloneWorkspace"
                  class="rounded-xl border border-(--border-color) bg-(--bg-secondary)/20 p-5"
                >
                  <span
                    class="block text-xs font-semibold tracking-wide text-(--text-secondary) uppercase"
                    >{{ t('workspacePath') }}</span
                  >
                  <p
                    class="mt-2 font-mono text-sm break-all text-(--text-primary)"
                    :title="config.directory"
                  >
                    {{ config.directory }}
                  </p>
                </div>

                <div
                  v-if="!standaloneWorkspace && projectManifestError"
                  role="alert"
                  class="mb-5 rounded-lg border border-red-500/35 bg-red-500/10 px-4 py-3 text-sm text-red-700 dark:text-red-300"
                >
                  {{ projectManifestError }}
                </div>

                <div
                  v-if="!standaloneWorkspace"
                  class="rounded-xl border border-(--border-color) bg-(--bg-secondary)/20 p-5"
                >
                  <div
                    v-if="!lockProjectContext"
                    class="mb-5 inline-flex rounded-lg border border-(--border-color) bg-(--bg-primary)/80 p-1"
                  >
                    <button
                      type="button"
                      class="rounded-md px-4 py-2 text-sm font-semibold transition-colors duration-200"
                      :class="
                        projectContext.mode === 'select'
                          ? 'bg-(--accent-action) text-(--accent-text)'
                          : 'text-(--text-secondary) hover:text-(--text-primary)'
                      "
                      :disabled="templateBusy"
                      @click="setProjectMode('select')"
                    >
                      {{ t('selectProject') }}
                    </button>
                    <button
                      type="button"
                      class="rounded-md px-4 py-2 text-sm font-semibold transition-colors duration-200"
                      :class="
                        projectContext.mode === 'create'
                          ? 'bg-(--accent-action) text-(--accent-text)'
                          : 'text-(--text-secondary) hover:text-(--text-primary)'
                      "
                      @click="setProjectMode('create')"
                    >
                      {{ t('createProject') }}
                    </button>
                  </div>

                  <div v-if="projectContext.mode === 'select'" class="space-y-5">
                    <div>
                      <label
                        class="mb-2 block text-sm font-semibold text-(--text-primary)"
                        >{{ t('projectRoot') }} <span class="text-red-500">*</span></label
                      >
                      <div class="flex gap-3">
                        <input
                          :value="projectContext.project_root"
                          readonly
                          type="text"
                          placeholder="/projects/gcd_backend"
                          :class="[
                            'min-w-0 flex-1 rounded-lg border border-(--border-color) bg-(--bg-primary)/75 px-3 py-2.5 text-sm text-(--text-primary) outline-none',
                            lockProjectContext
                              ? 'cursor-default opacity-75'
                              : 'cursor-pointer',
                          ]"
                          @click="selectProjectRoot"
                        />
                        <button
                          v-if="!lockProjectContext"
                          type="button"
                          class="inline-flex shrink-0 items-center gap-2 rounded-lg border border-(--border-color) bg-(--bg-primary)/75 px-4 py-2.5 text-sm font-semibold text-(--text-primary) transition-colors duration-200 hover:bg-(--bg-secondary)"
                          @click="selectProjectRoot"
                        >
                          <i class="ri-folder-open-line"></i>
                          {{ t('browse') }}
                        </button>
                      </div>
                    </div>

                    <div
                      v-if="!lockProjectContext && projectHistory.length > 0"
                      class="rounded-lg border border-(--border-color) bg-(--bg-primary)/55 p-3"
                    >
                      <div class="mb-3 flex items-center justify-between gap-3">
                        <span
                          class="text-xs font-semibold tracking-wide text-(--text-secondary) uppercase"
                          >{{ t('recentProjects') }}</span
                        >
                        <span class="text-[11px] text-(--text-secondary)">{{
                          t('recentProjectCount', { count: projectHistory.length })
                        }}</span>
                      </div>
                      <div
                        class="custom-scrollbar max-h-40 space-y-2 overflow-y-auto pr-1"
                      >
                        <button
                          v-for="project in projectHistory"
                          :key="project.path"
                          type="button"
                          class="flex w-full cursor-pointer items-center justify-between gap-3 rounded-lg border px-3 py-2 text-left transition-colors duration-200"
                          :class="
                            normalizePath(projectContext.project_root) ===
                            normalizePath(project.path)
                              ? 'border-(--accent-color) bg-(--accent-color)/10'
                              : 'border-(--border-color) bg-(--bg-secondary)/35 hover:border-(--accent-color)/45'
                          "
                          @click="selectProjectFromHistory(project)"
                        >
                          <span class="min-w-0">
                            <span
                              data-user-content
                              class="block truncate text-sm font-semibold text-(--text-primary)"
                              >{{ project.name }}</span
                            >
                            <span
                              data-user-content
                              class="mt-0.5 block truncate font-mono text-[11px] text-(--text-secondary)"
                              :title="project.path"
                              >{{ project.path }}</span
                            >
                          </span>
                          <i
                            class="ri-arrow-right-s-line shrink-0 text-(--text-secondary)"
                          ></i>
                        </button>
                      </div>
                    </div>
                    <p
                      v-else-if="!lockProjectContext && isLoadingProjectHistory"
                      class="text-xs text-(--text-secondary)"
                    >
                      {{ t('loadingProjects') }}
                    </p>
                    <p
                      v-else-if="!lockProjectContext && projectHistoryError"
                      class="text-xs text-(--text-secondary)"
                    >
                      {{ projectHistoryError }}
                    </p>

                    <div>
                      <label
                        class="mb-2 block text-sm font-semibold text-(--text-primary)"
                        >{{ t('projectName') }}</label
                      >
                      <input
                        v-model="projectContext.project_name"
                        type="text"
                        placeholder="gcd_backend"
                        :readonly="lockProjectContext"
                        :class="[
                          'w-full rounded-lg border border-(--border-color) bg-(--bg-primary)/75 px-3 py-2.5 text-sm text-(--text-primary) outline-none focus:border-(--accent-color)',
                          lockProjectContext ? 'cursor-default opacity-75' : '',
                        ]"
                      />
                    </div>
                  </div>

                  <div v-else class="space-y-5">
                    <div>
                      <label
                        class="mb-2 block text-sm font-semibold text-(--text-primary)"
                        >{{ t('projectName') }} <span class="text-red-500">*</span></label
                      >
                      <input
                        v-model="projectContext.project_name"
                        type="text"
                        placeholder="gcd_backend"
                        :disabled="templateBusy"
                        class="w-full rounded-lg border border-(--border-color) bg-(--bg-primary)/75 px-3 py-2.5 text-sm text-(--text-primary) outline-none focus:border-(--accent-color)"
                      />
                      <p v-if="projectNameError" class="mt-2 text-xs text-red-500">
                        {{ projectNameError }}
                      </p>
                    </div>

                    <div>
                      <label
                        class="mb-2 block text-sm font-semibold text-(--text-primary)"
                        >{{ t('projectParentPath') }}
                        <span class="text-red-500">*</span></label
                      >
                      <div class="flex gap-3">
                        <input
                          v-model="projectParentPath"
                          readonly
                          :disabled="templateBusy"
                          type="text"
                          placeholder="/projects"
                          class="min-w-0 flex-1 rounded-lg border border-(--border-color) bg-(--bg-primary)/75 px-3 py-2.5 text-sm text-(--text-primary) outline-none"
                          @click="selectProjectParentPath"
                        />
                        <button
                          type="button"
                          :disabled="templateBusy"
                          class="inline-flex shrink-0 items-center gap-2 rounded-lg border border-(--border-color) bg-(--bg-primary)/75 px-4 py-2.5 text-sm font-semibold text-(--text-primary) transition-colors duration-200 hover:bg-(--bg-secondary)"
                          @click="selectProjectParentPath"
                        >
                          <i class="ri-folder-open-line"></i>
                          {{ t('browse') }}
                        </button>
                      </div>
                    </div>
                    <DesignTemplatePicker
                      v-if="canScaffoldTemplate"
                      :busy="templateBusy"
                      :status="
                        appliedTemplateId
                          ? t('designTemplateApplied', { id: appliedTemplateId })
                          : ''
                      "
                      :error="templateError"
                      @use-template="useDesignTemplate"
                    />
                    <ProjectSpecDraftSection
                      v-model="projectSpecDraft"
                      :default-frequency-mhz="wizardDefaultSpecFrequencyMhz"
                      :disabled="templateBusy"
                    />
                  </div>

                  <div
                    class="mt-6 rounded-lg border border-(--border-color) bg-(--bg-primary)/70 p-4"
                  >
                    <div class="grid gap-3 text-sm md:grid-cols-2">
                      <div>
                        <span
                          class="block text-xs font-semibold tracking-wide text-(--text-secondary) uppercase"
                          >{{ t('projectPath') }}</span
                        >
                        <p
                          class="mt-1 truncate font-mono text-(--text-primary)"
                          :title="projectContext.project_root"
                        >
                          {{ projectContext.project_root || '-' }}
                        </p>
                      </div>
                      <div>
                        <span
                          class="block text-xs font-semibold tracking-wide text-(--text-secondary) uppercase"
                          >{{ t('projectMetadata') }}</span
                        >
                        <p
                          class="mt-1 truncate font-mono text-(--text-primary)"
                          :title="projectContext.project_json_path"
                        >
                          {{ projectContext.project_json_path || '-' }}
                        </p>
                      </div>
                    </div>
                  </div>
                </div>
                <header class="mb-7">
                  <h2 class="text-2xl font-bold text-(--text-primary)">
                    {{ t('workspaceInfo') }}
                  </h2>
                  <p class="mt-2 text-sm text-(--text-secondary)">
                    {{ t('workspaceInfoDescription') }}
                  </p>
                </header>

                <div
                  class="space-y-6 rounded-xl border border-(--border-color) bg-(--bg-secondary)/20 p-5"
                >
                  <div>
                    <label class="mb-2 block text-sm font-semibold text-(--text-primary)"
                      >{{ t('workspaceName') }} <span class="text-red-500">*</span></label
                    >
                    <input
                      v-model="workspaceName"
                      type="text"
                      placeholder="density_065_from_floorplan"
                      :disabled="lockWorkspaceDirectory"
                      class="w-full rounded-lg border px-3 py-2.5 text-sm text-(--text-primary) transition-colors duration-200 outline-none"
                      :class="
                        workspaceNameError
                          ? 'border-red-500 bg-red-500/5'
                          : lockWorkspaceDirectory
                            ? 'border-(--border-color) bg-(--bg-secondary)/45 text-(--text-secondary)'
                            : 'border-(--border-color) bg-(--bg-primary)/75 focus:border-(--accent-color)'
                      "
                      @input="workspaceNameTouched = true"
                    />
                    <p v-if="workspaceNameError" class="mt-2 text-xs text-red-500">
                      {{ workspaceNameError }}
                    </p>
                  </div>

                  <div>
                    <label
                      class="mb-2 block text-sm font-semibold text-(--text-primary)"
                      >{{ t('description') }}</label
                    >
                    <textarea
                      v-model="config.parameters.description"
                      rows="3"
                      :placeholder="t('workspaceNotes')"
                      class="w-full resize-none rounded-lg border border-(--border-color) bg-(--bg-primary)/75 px-3 py-2.5 text-sm text-(--text-primary) outline-none focus:border-(--accent-color)"
                    ></textarea>
                  </div>

                  <div>
                    <label
                      class="mb-2 block text-sm font-semibold text-(--text-primary)"
                      >{{ t('workspaceLocation') }}</label
                    >
                    <div
                      class="rounded-lg border border-(--border-color) bg-(--bg-primary)/75 px-3 py-3"
                    >
                      <p
                        class="truncate font-mono text-sm text-(--text-primary)"
                        :title="workspaceLocation"
                      >
                        {{ workspaceLocation || '-' }}
                      </p>
                      <p class="mt-2 text-xs text-(--text-secondary)">
                        {{ t('workspaceLocationRule') }}
                      </p>
                    </div>
                    <p v-if="workspaceLocationError" class="mt-2 text-xs text-red-500">
                      {{ workspaceLocationError }}
                    </p>
                    <p
                      v-else-if="managedWorkspacePreview"
                      class="mt-2 text-xs text-(--text-secondary)"
                    >
                      {{
                        t('workspaceLocationPreview', { path: managedWorkspacePreview })
                      }}
                    </p>
                  </div>
                </div>
                <label
                  v-if="canChooseFlowStartStep"
                  class="flex flex-wrap items-center gap-2 text-sm"
                >
                  <span class="font-semibold">{{ t('startingStage') }}</span>
                  <select
                    id="wizard-starting-stage"
                    :value="flowStartStep"
                    class="rounded-lg border border-(--border-color) bg-(--bg-primary) px-2.5 py-1.5"
                    @change="selectFlowStartStep"
                  >
                    <option
                      v-if="rtlEntryStage || !flowStepNames.length"
                      :value="rtlEntryStage || flowStartStep"
                    >
                      {{ t('synthesisRtl') }}
                    </option>
                    <optgroup
                      v-if="postSynthesisEntryStages.length"
                      :label="t('postSynthesisEntry')"
                    >
                      <option
                        v-for="stage in postSynthesisEntryStages"
                        :key="stage"
                        :value="stage"
                      >
                        {{ stepTitleFor(stage) }}
                      </option>
                    </optgroup>
                  </select>
                </label>
                <WorkspaceMpcSelection
                  v-if="projectContext.mode === 'create' && !standaloneWorkspace"
                  :model-value="projectMpc"
                  v-model:pending="mpcTemplatePending"
                  v-model:restore-error="mpcTemplateRestoreError"
                  @update:model-value="selectMpcTemplate"
                />
                <p v-else-if="projectMpc" class="text-sm text-(--text-secondary)">
                  {{ t('mpcTemplate') }} · {{ projectMpc.display_name }} /
                  {{ projectMpc.design.design_name }}
                </p>
                <header v-if="startsFromSynthesis" class="mb-7">
                  <h2 class="text-2xl font-bold text-(--text-primary)">
                    {{ t('importRtl') }}
                  </h2>
                  <p class="mt-2 text-sm text-(--text-secondary)">
                    {{ t('importRtlDescription') }}
                  </p>
                </header>

                <div
                  v-if="startsFromSynthesis"
                  class="rounded-xl border border-(--border-color) bg-(--bg-secondary)/20 p-5"
                >
                  <RtlImportStep
                    :verilog="config.rtl_list"
                    :filelist="filelistPath"
                    :imported-source="importedDesignSource"
                    @update:selection="onPendingRtlChange"
                  />
                </div>
                <p v-else class="text-sm text-(--text-secondary)">
                  {{
                    t(startsFromPreFloorplan ? 'netlistNextStep' : 'netlistDefNextStep')
                  }}
                </p>
                <p v-if="rtlImportBlockedReason" class="mt-4 text-xs text-red-500">
                  {{ rtlImportBlockedReason }}
                </p>
              </div>
              <div
                v-else-if="currentStep === 2"
                key="design-pdk"
                class="mx-auto w-full max-w-5xl space-y-6"
              >
                <header class="mb-7">
                  <h2 class="text-2xl font-bold text-(--text-primary)">
                    {{ t('specSettings') }}
                  </h2>
                  <p class="mt-2 text-sm text-(--text-secondary)">
                    {{ t('specSettingsDescription') }}
                  </p>
                </header>

                <p
                  v-if="isLoadingProjectManifest"
                  class="mb-5 text-sm text-(--text-secondary)"
                >
                  {{ t('loadingProjectConstraints') }}
                </p>

                <div
                  class="space-y-5 rounded-xl border border-(--border-color) bg-(--bg-secondary)/20 p-5"
                >
                  <div class="grid gap-5 md:grid-cols-2">
                    <div>
                      <label
                        class="mb-2 block text-sm font-semibold text-(--text-primary)"
                        >{{ t('designName') }} <span class="text-red-500">*</span></label
                      >
                      <input
                        v-model="config.parameters.design"
                        type="text"
                        placeholder="gcd"
                        :readonly="projectDesignName !== ''"
                        class="w-full rounded-lg border border-(--border-color) bg-(--bg-primary)/75 px-3 py-2.5 text-sm text-(--text-primary) outline-none focus:border-(--accent-color)"
                        @input="!projectDesignName && (designNameTouched = true)"
                      />
                    </div>
                    <TopModuleField
                      :model-value="
                        topModuleIsReadOnly
                          ? committedTopModule
                          : String(config.parameters.top_module ?? '')
                      "
                      :allow-free-text="!startsFromSynthesis || topModuleAllowsFreeText"
                      :required="startsFromSynthesis"
                      :candidates="topModuleCandidates"
                      :message="startsFromSynthesis ? topModuleFieldMessage : ''"
                      :readonly-input="topModuleIsReadOnly"
                      :suggested="topModuleSuggested"
                      @update:model-value="config.parameters.top_module = $event"
                      @pick="onTopModulePicked"
                    />
                    <div>
                      <label
                        class="mb-2 block text-sm font-semibold text-(--text-primary)"
                        >{{ t('clockSignalName') }}
                        <span class="text-red-500">*</span></label
                      >
                      <input
                        v-model="config.parameters.clock"
                        @input="clockNameEdited = true"
                        :readonly="timingDefinesClock"
                        :list="timingDefinesClock ? undefined : 'wizard-clock-names'"
                        type="text"
                        placeholder="clk"
                        class="w-full rounded-lg border border-(--border-color) bg-(--bg-primary)/75 px-3 py-2.5 text-sm text-(--text-primary) outline-none focus:border-(--accent-color)"
                      />
                      <datalist id="wizard-clock-names">
                        <option
                          v-for="clock in commonClockNames"
                          :key="clock"
                          :value="clock"
                        ></option>
                      </datalist>
                    </div>
                    <div>
                      <label
                        class="mb-2 block text-sm font-semibold text-(--text-primary)"
                        for="workspace-target-frequency"
                        >{{ t('targetFrequency') }}
                        <span class="text-red-500">*</span></label
                      >
                      <input
                        id="workspace-target-frequency"
                        v-model.number="config.parameters.frequency_max"
                        :readonly="timingDefinesClock"
                        :title="
                          timingDefinesClock ? t('clockFromConstraints') : undefined
                        "
                        type="number"
                        min="0"
                        step="any"
                        class="w-full rounded-lg border border-(--border-color) bg-(--bg-primary)/75 px-3 py-2.5 text-sm text-(--text-primary) outline-none focus:border-(--accent-color)"
                      />
                    </div>
                    <div>
                      <label
                        class="mb-2 block text-sm font-semibold text-(--text-primary)"
                        for="workspace-max-fanout"
                        >{{ t('maxFanout') }} <span class="text-red-500">*</span></label
                      >
                      <input
                        id="workspace-max-fanout"
                        v-model.number="config.parameters.max_fanout"
                        type="number"
                        :min="CTS_MAX_FANOUT_RANGE[0]"
                        :max="CTS_MAX_FANOUT_RANGE[1]"
                        step="1"
                        :aria-invalid="!isCtsMaxFanout(config.parameters.max_fanout)"
                        aria-describedby="workspace-max-fanout-hint"
                        class="w-full rounded-lg border border-(--border-color) bg-(--bg-primary)/75 px-3 py-2.5 text-sm text-(--text-primary) outline-none focus:border-(--accent-color)"
                      />
                      <p
                        id="workspace-max-fanout-hint"
                        class="mt-1 text-xs"
                        :class="
                          isCtsMaxFanout(config.parameters.max_fanout)
                            ? 'text-(--text-secondary)'
                            : 'text-red-500'
                        "
                      >
                        {{
                          t('maxFanoutHint', {
                            min: CTS_MAX_FANOUT_RANGE[0],
                            max: CTS_MAX_FANOUT_RANGE[1],
                          })
                        }}
                      </p>
                    </div>
                  </div>

                  <div
                    class="rounded-xl border border-(--border-color) bg-(--bg-primary)/65 p-4"
                  >
                    <div
                      v-if="projectMpc"
                      class="mb-4 rounded-lg border border-(--accent-color)/30 bg-(--accent-color)/8 px-3 py-2.5"
                    >
                      <p class="text-xs font-semibold text-(--text-primary)">
                        {{
                          t('mpcCoreTemplate', {
                            package: projectMpc.display_name,
                            design: projectMpc.design.design_name,
                          })
                        }}
                      </p>
                    </div>
                    <div class="mb-4 flex items-center justify-between gap-3">
                      <h3 class="text-sm font-bold text-(--text-primary)">
                        {{ t('dieArea') }}
                      </h3>
                      <div
                        class="inline-flex rounded-lg border border-(--border-color) bg-(--bg-secondary)/40 p-1"
                      >
                        <button
                          type="button"
                          class="rounded-md px-3 py-1.5 text-xs font-semibold transition-colors duration-200"
                          :class="
                            dieAreaMode === 'width_height'
                              ? 'bg-(--accent-action) text-(--accent-text)'
                              : 'text-(--text-secondary) hover:text-(--text-primary)'
                          "
                          @click="dieAreaMode = 'width_height'"
                        >
                          {{ t('widthHeight') }}
                        </button>
                        <button
                          type="button"
                          class="rounded-md px-3 py-1.5 text-xs font-semibold transition-colors duration-200"
                          :class="
                            dieAreaMode === 'utilization_margin'
                              ? 'bg-(--accent-action) text-(--accent-text)'
                              : 'text-(--text-secondary) hover:text-(--text-primary)'
                          "
                          @click="dieAreaMode = 'utilization_margin'"
                        >
                          {{ t('coreUtilization') }}
                        </button>
                      </div>
                    </div>

                    <template v-if="dieAreaMode === 'width_height'">
                      <div class="grid gap-5 md:grid-cols-2">
                        <div>
                          <label
                            class="mb-2 block text-sm font-semibold text-(--text-primary)"
                            >{{ t('dieWidth') }}</label
                          >
                          <input
                            v-model.number="config.parameters.die_width"
                            type="number"
                            min="1"
                            step="1"
                            class="w-full rounded-lg border border-(--border-color) bg-(--bg-secondary)/35 px-3 py-2.5 text-sm text-(--text-primary) outline-none focus:border-(--accent-color)"
                          />
                        </div>
                        <div>
                          <label
                            class="mb-2 block text-sm font-semibold text-(--text-primary)"
                            >{{ t('dieHeight') }}</label
                          >
                          <input
                            v-model.number="config.parameters.die_height"
                            type="number"
                            min="1"
                            step="1"
                            class="w-full rounded-lg border border-(--border-color) bg-(--bg-secondary)/35 px-3 py-2.5 text-sm text-(--text-primary) outline-none focus:border-(--accent-color)"
                          />
                        </div>
                      </div>

                      <div
                        v-if="dieAreaMode === 'width_height' && projectMpc"
                        class="mt-4 space-y-1 text-xs text-(--text-secondary)"
                      >
                        <p>
                          {{
                            t('mpcDieAreaBounds', {
                              min:
                                mpcDieAreaValidation.constraint.minimumArea ??
                                t('unspecifiedValue'),
                              max:
                                mpcDieAreaValidation.constraint.maximumArea ??
                                t('unspecifiedValue'),
                            })
                          }}
                        </p>
                        <p v-if="mpcDieAreaValidation.area !== null">
                          {{
                            t('mpcCurrentDieArea', { area: mpcDieAreaValidation.area })
                          }}
                        </p>
                        <p
                          v-if="mpcDieAreaValidation.error"
                          role="alert"
                          class="font-medium text-red-600 dark:text-red-300"
                        >
                          {{ mpcDieAreaValidation.error }}
                        </p>
                      </div>
                    </template>

                    <div v-else class="grid gap-5 md:grid-cols-2">
                      <div>
                        <label
                          class="mb-2 block text-sm font-semibold text-(--text-primary)"
                          >{{ t('originCoreUtilization') }}</label
                        >
                        <input
                          v-model.number="config.parameters.utilization"
                          type="number"
                          min="0.01"
                          max="1"
                          step="0.01"
                          class="w-full rounded-lg border border-(--border-color) bg-(--bg-secondary)/35 px-3 py-2.5 text-sm text-(--text-primary) outline-none focus:border-(--accent-color)"
                        />
                      </div>
                      <label class="block">
                        <span class="mb-2 block text-sm font-semibold">{{
                          t('coreMargin')
                        }}</span>
                        <input
                          v-model.number="config.parameters.margin"
                          type="number"
                          min="0"
                          step="any"
                          class="w-full rounded-lg border border-(--border-color) bg-(--bg-secondary)/35 px-3 py-2.5 text-sm text-(--text-primary) outline-none focus:border-(--accent-color)"
                        />
                      </label>
                    </div>
                    <p
                      v-if="utilizationHint"
                      class="mt-3 text-xs text-(--warn-color) dark:text-amber-300"
                      aria-live="polite"
                    >
                      {{ utilizationHint }}
                    </p>
                    <p
                      v-if="dieAreaMode === 'utilization_margin' && projectMpc"
                      class="mt-4 text-xs text-(--text-secondary)"
                    >
                      {{ t('mpcBoundsAfterRun') }}
                    </p>
                  </div>
                </div>
                <header class="mb-4 shrink-0">
                  <h2 class="text-xl font-bold text-(--text-primary)">
                    {{ t('pdkConfig') }}
                  </h2>
                  <p class="mt-1 text-xs text-(--text-secondary)">
                    {{
                      isReconfiguringWorkspace
                        ? t('keepSavedPdk')
                        : t('selectImportedPdk')
                    }}
                  </p>
                </header>

                <div class="grid gap-3">
                  <section
                    :inert="isReconfiguringWorkspace"
                    class="rounded-xl border border-(--border-color) bg-(--bg-secondary)/20 p-3"
                  >
                    <div class="mb-3 flex items-center justify-between gap-3">
                      <h3 class="text-sm font-bold text-(--text-primary)">
                        {{ t('processDesignKit') }}
                      </h3>
                      <button
                        type="button"
                        class="inline-flex cursor-pointer items-center gap-1 rounded-md px-2 py-1 text-xs font-semibold text-(--accent-color) transition-colors duration-200 hover:bg-(--accent-color)/10"
                        @click="handleImportPdk"
                      >
                        <i class="ri-add-line"></i>
                        {{ t('importPdk') }}
                      </button>
                    </div>

                    <div
                      v-if="
                        selectedPdk &&
                        selectedPdk.id === autoSelectedPdkId &&
                        pdkOptions.length === 1 &&
                        !(canOverrideDeclaredProjectPdk && projectPdkMismatch)
                      "
                      class="inline-flex max-w-full items-center gap-2 rounded-full border border-emerald-500/35 bg-emerald-500/10 px-3 py-1 text-sm"
                      :title="selectedPdk.path"
                    >
                      <i
                        class="ri-checkbox-circle-line text-emerald-600"
                        aria-hidden="true"
                      ></i>
                      <span class="truncate"
                        >{{ selectedPdk.name
                        }}{{
                          selectedPdk.version ? ` · ${selectedPdk.version}` : ''
                        }}</span
                      >
                    </div>
                    <div
                      v-else-if="pdkOptions.length > 0"
                      class="custom-scrollbar grid max-h-[220px] gap-2 overflow-y-auto pr-1 md:grid-cols-2"
                    >
                      <div
                        v-for="pdk in pdkOptions"
                        :key="pdk.id"
                        class="group relative rounded-lg border p-3 text-left transition-colors duration-200"
                        :class="
                          selectedPdkId === pdk.id
                            ? 'border-(--accent-color) bg-(--accent-color)/10'
                            : isPdkEligible(pdk)
                              ? 'cursor-pointer border-(--border-color) bg-(--bg-primary)/65 hover:border-(--accent-color)/45'
                              : 'cursor-not-allowed border-red-300/60 bg-red-500/5'
                        "
                      >
                        <button
                          type="button"
                          class="block w-full text-left"
                          :disabled="!isPdkEligible(pdk)"
                          :aria-pressed="selectedPdkId === pdk.id && !projectPdkMismatch"
                          @click="selectPdk(pdk, { userInitiated: true })"
                        >
                          <span class="mb-1 flex items-start justify-between gap-3">
                            <span>
                              <span class="block font-semibold text-(--text-primary)">{{
                                pdk.name
                              }}</span>
                              <span
                                v-if="pdk.techNode"
                                class="mt-1 inline-block rounded-md bg-(--bg-secondary) px-2 py-0.5 text-xs text-(--text-secondary)"
                                >{{ pdk.techNode }}</span
                              >
                              <span
                                class="mt-1 ml-1 inline-block rounded-md bg-(--bg-secondary) px-2 py-0.5 text-xs text-(--text-secondary)"
                                >{{
                                  pdk.source === 'managed'
                                    ? t('resourceManager')
                                    : t('local')
                                }}</span
                              >
                              <span
                                v-if="pdk.version"
                                class="mt-1 ml-1 inline-block rounded-md bg-(--bg-secondary) px-2 py-0.5 text-xs text-(--text-secondary)"
                                >{{ pdk.version }}</span
                              >
                              <span
                                v-if="pdk.readiness !== 'ready'"
                                class="mt-1 ml-1 inline-block rounded-md px-2 py-0.5 text-xs font-semibold"
                                :class="
                                  pdk.readiness === 'unverified'
                                    ? 'bg-amber-500/10 text-(--warn-color) dark:text-amber-400'
                                    : 'bg-red-500/10 text-red-500'
                                "
                              >
                                {{
                                  pdk.readiness === 'missing'
                                    ? t('missing')
                                    : pdk.readiness === 'invalid'
                                      ? t('invalid')
                                      : t('pdkUnverified')
                                }}
                              </span>
                            </span>
                            <i
                              v-if="
                                selectedPdkId === pdk.id &&
                                isPdkEligible(pdk) &&
                                !projectPdkMismatch
                              "
                              class="ri-checkbox-circle-fill text-xl text-green-500"
                            ></i>
                            <i
                              v-else-if="selectedPdkId === pdk.id && !isPdkEligible(pdk)"
                              class="ri-error-warning-fill text-xl text-red-500"
                              :aria-label="t('selectedPdkInvalid')"
                            ></i>
                          </span>
                          <span
                            data-user-content
                            class="block truncate font-mono text-xs text-(--text-secondary)"
                            :title="pdk.path"
                            >{{ pdk.path }}</span
                          >
                          <span
                            v-if="
                              canOverrideDeclaredProjectPdk &&
                              projectPdkMismatch &&
                              isPdkEligible(pdk)
                            "
                            class="mt-2 block text-xs font-semibold text-(--accent-color)"
                            >{{ t('useThisInstallation') }}</span
                          >
                        </button>
                        <span
                          v-if="pdkValidationMessage(pdk)"
                          class="mt-2 block text-xs leading-5"
                          :class="
                            pdk.readiness === 'unverified'
                              ? 'text-(--warn-color) dark:text-amber-400'
                              : 'text-red-500'
                          "
                        >
                          <i
                            :class="
                              pdk.readiness === 'unverified'
                                ? 'ri-information-line'
                                : 'ri-error-warning-line'
                            "
                            class="mr-1"
                            aria-hidden="true"
                          ></i>
                          {{ pdkValidationMessage(pdk) }}
                        </span>
                        <button
                          type="button"
                          class="mt-2 inline-flex cursor-pointer items-center gap-1 text-xs font-semibold text-(--accent-color) hover:underline disabled:cursor-wait disabled:opacity-60"
                          :disabled="validatingPdkId === pdk.id"
                          @click.stop="handleValidatePdk(pdk.id)"
                        >
                          <i
                            :class="
                              validatingPdkId === pdk.id
                                ? 'ri-loader-4-line animate-spin'
                                : 'ri-refresh-line'
                            "
                            aria-hidden="true"
                          ></i>
                          {{
                            validatingPdkId === pdk.id
                              ? t('checkingPdk')
                              : t('recheckPdk')
                          }}
                        </button>
                        <button
                          v-if="pdk.readiness === 'missing'"
                          type="button"
                          class="mt-2 ml-4 inline-flex cursor-pointer items-center gap-1 text-xs font-semibold text-(--accent-color) hover:underline"
                          @click.stop="handleLocatePdk(pdk.id)"
                        >
                          <i class="ri-folder-open-line" aria-hidden="true"></i>
                          {{ t('locatePdk') }}
                        </button>
                        <button
                          v-if="pdk.source === 'imported' && selectedPdkId !== pdk.id"
                          type="button"
                          class="absolute top-3 right-3 flex h-7 w-7 cursor-pointer items-center justify-center rounded-md text-(--text-secondary) opacity-0 transition-colors duration-200 group-hover:opacity-100 hover:bg-red-500/10 hover:text-red-500 focus-visible:opacity-100"
                          :title="t('removePdk')"
                          @click.stop="handleRemovePdk(pdk.id)"
                        >
                          <i class="ri-delete-bin-line"></i>
                        </button>
                      </div>
                    </div>

                    <div
                      v-else
                      class="rounded-lg border border-dashed border-(--border-color) bg-(--bg-primary)/55 p-8 text-center"
                    >
                      <div
                        class="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-xl bg-(--accent-color)/10 text-(--accent-color)"
                      >
                        <i class="ri-database-2-line text-2xl"></i>
                      </div>
                      <h4 class="font-semibold text-(--text-primary)">
                        {{ t('noPdk') }}
                      </h4>
                      <button
                        type="button"
                        class="mt-4 inline-flex cursor-pointer items-center gap-2 rounded-md bg-(--accent-action) px-5 py-2.5 text-sm font-semibold text-(--accent-text) hover:bg-(--accent-action-hover)"
                        @click="handleImportPdk"
                      >
                        <i class="ri-folder-add-line"></i>
                        {{ t('selectPdkDirectory') }}
                      </button>
                    </div>
                  </section>

                  <section
                    class="rounded-xl border border-(--border-color) bg-(--bg-secondary)/20 p-3"
                  >
                    <div class="mb-3 min-w-0 border-b border-(--border-color) pb-3">
                      <h3 class="text-sm font-bold text-(--text-primary)">
                        {{ t('pdkPath') }}
                      </h3>
                      <p class="mt-1 text-xs text-(--text-secondary)">
                        {{ displayedPdkName || t('noPdkSelected') }}
                      </p>
                      <p
                        class="mt-1 font-mono text-xs break-all text-(--text-primary)"
                        :title="displayedPdkRoot"
                      >
                        {{ displayedPdkRoot || t('noPdkPath') }}
                      </p>
                      <p
                        v-if="isOverridingDeclaredProjectPdk"
                        role="status"
                        class="mt-2 text-xs text-(--text-secondary)"
                      >
                        {{
                          t('pdkOverrideSummary', {
                            previous:
                              projectEccPdkConfig?.pdkRoot ||
                              projectEccPdkConfig?.pdkName ||
                              '',
                            next: displayedPdkRoot,
                          })
                        }}
                      </p>
                      <div
                        v-if="projectPdkMismatch"
                        role="alert"
                        class="mt-2 text-xs text-(--warn-color)"
                      >
                        {{ t('declaredPdkMismatch') }}
                        {{
                          canOverrideDeclaredProjectPdk
                            ? t('overrideOrImportPdk')
                            : t('importPdkToContinue')
                        }}
                        <button
                          v-if="!isReconfiguringWorkspace && declaredProjectPdkRoot"
                          type="button"
                          data-testid="import-declared-pdk-button"
                          :disabled="isImportingDeclaredPdk"
                          class="mt-1 inline-flex cursor-pointer items-center gap-1 font-semibold text-(--accent-color) hover:underline disabled:cursor-wait disabled:opacity-60"
                          @click="handleImportDeclaredProjectPdk"
                        >
                          {{
                            isImportingDeclaredPdk
                              ? t('importingPdk')
                              : t('importPdkFromConfig')
                          }}
                        </button>
                      </div>
                      <p
                        v-if="projectEccPdkError"
                        role="alert"
                        class="mt-2 text-xs text-red-500"
                      >
                        {{ projectEccPdkError }}
                      </p>
                    </div>
                    <section
                      class="mb-3 rounded-xl border border-(--border-color) bg-(--bg-secondary)/20 p-3"
                    >
                      <div class="mb-2 flex items-start justify-between gap-4">
                        <div>
                          <h3 class="text-sm font-bold text-(--text-primary)">
                            {{ t('externalPdkPaths') }}
                          </h3>
                          <p class="mt-1 text-xs text-(--text-secondary)">
                            {{ t('externalPdkPathsDescription') }}
                          </p>
                        </div>
                        <button
                          type="button"
                          class="shrink-0 cursor-pointer rounded-md border border-(--border-color) bg-(--bg-primary)/75 px-3 py-1.5 text-xs font-semibold text-(--text-primary) transition-colors duration-200 hover:border-(--accent-color)/45"
                          :disabled="isReconfiguringWorkspace"
                          @click="handleAddExternalPdkPath"
                        >
                          <i class="ri-add-line mr-1"></i>
                          {{ t('addExternalPath') }}
                        </button>
                      </div>
                      <p
                        v-if="isLoadingProjectEccPdk"
                        class="text-xs text-(--text-secondary)"
                      >
                        {{ t('loadingPdkPaths') }}
                      </p>
                      <p
                        v-else-if="externalPdkPaths.length === 0"
                        class="rounded-lg border border-dashed border-(--border-color) px-3 py-2 text-xs text-(--text-secondary)"
                      >
                        {{ t('noExternalPdk') }}
                      </p>
                      <ul v-else class="grid gap-1.5">
                        <li
                          v-for="path in externalPdkPaths"
                          :key="path"
                          class="flex items-center justify-between gap-3 rounded-lg border border-(--border-color) bg-(--bg-primary)/60 px-3 py-1.5"
                        >
                          <span
                            data-user-content
                            class="min-w-0 truncate font-mono text-xs text-(--text-primary)"
                            :title="path"
                            >{{ path }}</span
                          >
                          <button
                            type="button"
                            class="shrink-0 cursor-pointer rounded-md px-2 py-0.5 text-xs text-(--text-secondary) transition-colors duration-200 hover:text-red-500"
                            :title="t('removeExternalPdk')"
                            :disabled="isReconfiguringWorkspace"
                            @click="handleRemoveExternalPdkPath(path)"
                          >
                            <i class="ri-delete-bin-line"></i>
                          </button>
                        </li>
                      </ul>
                    </section>
                  </section>
                  <details
                    class="rounded-xl border border-(--border-color) p-3"
                    :open="pdkConfigMode === 'manual'"
                    data-testid="advanced-pdk"
                  >
                    <summary class="mb-3 cursor-pointer text-sm font-semibold">
                      {{ t('advancedPdk') }}
                    </summary>
                    <div class="mb-3">
                      <h3 class="text-sm font-bold text-(--text-primary)">
                        {{ t('configMode') }}
                      </h3>
                      <p class="mt-1 text-xs text-(--text-secondary)">
                        {{ t('configModeDescription') }}
                      </p>
                      <p
                        v-if="selectedPdk && !defaultConfigAvailable"
                        class="mt-2 text-xs leading-5 text-(--warn-color)"
                      >
                        <i class="ri-information-line mr-1" aria-hidden="true"></i>
                        {{ defaultConfigUnavailableReason }}
                      </p>
                    </div>
                    <div class="mb-3 grid gap-2 text-xs md:grid-cols-3">
                      <span
                        v-for="item in pdkRequirementItems"
                        :key="item.label"
                        class="flex items-center gap-2 rounded-lg border px-3 py-2"
                        :class="
                          item.ready
                            ? 'border-emerald-300/60 bg-emerald-500/5 text-(--success-color)'
                            : 'border-amber-300/60 bg-amber-500/5 text-(--warn-color)'
                        "
                      >
                        <i
                          :class="
                            item.ready
                              ? 'ri-checkbox-circle-fill'
                              : 'ri-error-warning-line'
                          "
                          aria-hidden="true"
                        ></i>
                        {{ item.label }}
                      </span>
                    </div>
                    <div class="grid gap-2 md:grid-cols-2">
                      <button
                        type="button"
                        class="flex items-start gap-3 rounded-lg border p-3 text-left transition-colors duration-200"
                        :class="
                          pdkConfigMode === 'default'
                            ? 'border-(--accent-color) bg-(--accent-color)/10'
                            : defaultConfigAvailable
                              ? 'cursor-pointer border-(--border-color) bg-(--bg-primary)/65 hover:border-(--accent-color)/45'
                              : 'cursor-not-allowed border-(--border-color) bg-(--bg-primary)/40 opacity-65'
                        "
                        :disabled="isReconfiguringWorkspace || !defaultConfigAvailable"
                        :title="
                          defaultConfigAvailable
                            ? t('useEccPdkDefaults')
                            : defaultConfigUnavailableReason
                        "
                        @click="pdkConfigMode = 'default'"
                      >
                        <span
                          class="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-md border"
                          :class="
                            pdkConfigMode === 'default'
                              ? 'border-(--accent-color) bg-(--accent-action) text-(--accent-text)'
                              : 'border-(--border-color) text-(--text-secondary)'
                          "
                        >
                          <i v-if="pdkConfigMode === 'default'" class="ri-check-line"></i>
                          <i v-else class="ri-circle-line"></i>
                        </span>
                        <span>
                          <span class="block text-sm font-bold text-(--text-primary)">{{
                            t('defaultConfig')
                          }}</span>
                          <span
                            class="mt-1 block text-xs leading-5 text-(--text-secondary)"
                            >{{ t('useDefaultPdk') }}</span
                          >
                        </span>
                      </button>

                      <button
                        type="button"
                        class="flex cursor-pointer items-start gap-3 rounded-lg border p-3 text-left transition-colors duration-200"
                        :class="
                          pdkConfigMode === 'manual'
                            ? 'border-(--accent-color) bg-(--accent-color)/10'
                            : 'border-(--border-color) bg-(--bg-primary)/65 hover:border-(--accent-color)/45'
                        "
                        @click="pdkConfigMode = 'manual'"
                        :disabled="isReconfiguringWorkspace"
                      >
                        <span
                          class="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-md border"
                          :class="
                            pdkConfigMode === 'manual'
                              ? 'border-(--accent-color) bg-(--accent-action) text-(--accent-text)'
                              : 'border-(--border-color) text-(--text-secondary)'
                          "
                        >
                          <i v-if="pdkConfigMode === 'manual'" class="ri-check-line"></i>
                          <i v-else class="ri-circle-line"></i>
                        </span>
                        <span>
                          <span class="block text-sm font-bold text-(--text-primary)">{{
                            t('manualConfig')
                          }}</span>
                          <span
                            class="mt-1 block text-xs leading-5 text-(--text-secondary)"
                            >{{ t('customizePdkFiles') }}</span
                          >
                        </span>
                      </button>
                    </div>

                    <section
                      class="flex min-h-[420px] flex-col rounded-xl border border-(--border-color) bg-(--bg-secondary)/20 p-3"
                    >
                      <div class="mb-3 flex items-start justify-between gap-4">
                        <div>
                          <h3 class="text-sm font-bold text-(--text-primary)">
                            {{
                              pdkConfigMode === 'default'
                                ? t('effectivePdkResources')
                                : t('manualPdkResources')
                            }}
                          </h3>
                          <p class="mt-1 text-xs text-(--text-secondary)">
                            {{
                              pdkConfigMode === 'default'
                                ? t('effectivePdkFiles')
                                : t('reviewPdkFiles')
                            }}
                          </p>
                        </div>
                        <span
                          class="rounded-md bg-(--bg-primary)/70 px-2 py-1 text-xs text-(--text-secondary)"
                        >
                          {{
                            t('pdkResourcesSelectedCount', {
                              count: selectedPdkResourceCount,
                            })
                          }}
                        </span>
                      </div>
                      <p
                        v-if="
                          pdkConfigMode === 'manual' &&
                          activeManualPdkSelections.length === 0
                        "
                        class="mb-3 rounded-lg border border-amber-300/60 bg-amber-500/10 px-3 py-2 text-xs leading-5 text-(--warn-color)"
                      >
                        <i class="ri-information-line mr-1" aria-hidden="true"></i>
                        {{ t('pdkFileInstructions') }}
                      </p>

                      <div
                        class="pdk-manual-resource-shell grid min-h-0 flex-1 gap-3 overflow-hidden xl:grid-cols-[200px_minmax(0,1fr)]"
                      >
                        <aside
                          class="pdk-resource-category-list grid content-start gap-2"
                        >
                          <button
                            v-for="item in pdkWizardSteps"
                            :key="item.key"
                            type="button"
                            class="flex cursor-pointer items-start justify-between gap-3 rounded-xl border px-3 py-3 text-left transition-colors duration-200"
                            :class="
                              activePdkWizardStep === item.key
                                ? 'border-(--accent-color) bg-(--accent-color)/10'
                                : 'border-(--border-color) bg-(--bg-primary)/65 hover:border-(--accent-color)/40'
                            "
                            @click="activePdkWizardStep = item.key"
                          >
                            <span class="min-w-0">
                              <span
                                class="block text-sm font-bold text-(--text-primary)"
                                >{{ item.title }}</span
                              >
                              <span
                                class="mt-1 block text-xs leading-5 text-(--text-secondary)"
                                >{{ item.description }}</span
                              >
                            </span>
                            <span
                              class="shrink-0 rounded-md px-2 py-1 text-[11px] font-semibold"
                              :class="
                                activePdkWizardStep === item.key
                                  ? 'bg-(--accent-action) text-(--accent-text)'
                                  : 'bg-(--bg-secondary)/60 text-(--text-secondary)'
                              "
                            >
                              {{ displayedPdkSelections[item.key].length }}
                            </span>
                          </button>
                        </aside>

                        <section
                          class="pdk-resource-detail-panel flex min-h-0 flex-col rounded-xl border border-(--border-color) bg-(--bg-primary)/65 p-3"
                        >
                          <header class="mb-3 flex items-start justify-between gap-4">
                            <div class="min-w-0">
                              <h4 class="text-sm font-bold text-(--text-primary)">
                                {{ activePdkStep?.title }}
                              </h4>
                              <p class="mt-1 text-xs leading-5 text-(--text-secondary)">
                                {{ activePdkStep?.description }}
                              </p>
                            </div>
                            <button
                              v-if="
                                pdkConfigMode === 'manual' && !isReconfiguringWorkspace
                              "
                              type="button"
                              class="inline-flex h-9 shrink-0 cursor-pointer items-center gap-2 rounded-lg border border-(--border-color) bg-(--bg-secondary)/45 px-3 text-xs font-semibold text-(--text-secondary) transition-colors duration-200 hover:border-(--accent-color)/45 hover:bg-(--accent-color)/10 hover:text-(--text-primary)"
                              :title="
                                t('selectPdkFiles', { kind: activePdkStep?.title ?? '' })
                              "
                              :aria-label="
                                t('selectPdkFiles', { kind: activePdkStep?.title ?? '' })
                              "
                              @click="
                                activePdkStep && openPdkResourcePicker(activePdkStep.key)
                              "
                            >
                              <i
                                class="ri-folder-open-line text-base"
                                aria-hidden="true"
                              ></i>
                              {{ t('selectFiles') }}
                            </button>
                          </header>

                          <div
                            class="flex min-h-0 flex-1 flex-col rounded-xl border border-(--border-color) bg-(--bg-secondary)/20 p-3"
                          >
                            <div class="mb-3 flex items-center justify-between gap-3">
                              <div>
                                <h5
                                  class="text-xs font-bold tracking-wide text-(--text-secondary) uppercase"
                                >
                                  {{ t('selectedFiles') }}
                                </h5>
                              </div>
                              <span
                                class="rounded-md bg-(--bg-primary)/75 px-2 py-1 text-[11px] font-semibold text-(--text-secondary)"
                              >
                                {{ activeManualPdkSelections.length }}
                              </span>
                            </div>

                            <div
                              class="pdk-resource-selected-list custom-scrollbar min-h-0 flex-1 space-y-2 pr-1"
                            >
                              <p
                                v-if="activeManualPdkSelections.length === 0"
                                class="rounded-lg border border-dashed border-(--border-color) px-4 py-6 text-center text-xs text-(--text-secondary)"
                              >
                                {{ t('noFileSelected') }}
                              </p>
                              <div
                                v-for="file in activeManualPdkSelections"
                                :key="file"
                                class="flex w-full items-start gap-3 rounded-lg border px-3 py-2.5 text-left"
                                :title="file"
                              >
                                <i
                                  class="ri-file-list-3-line mt-0.5 shrink-0 text-(--accent-color)"
                                ></i>
                                <span class="min-w-0">
                                  <span
                                    class="block truncate text-sm font-semibold text-(--text-primary)"
                                  >
                                    {{ displayPdkResourceName(file) }}
                                  </span>
                                  <span
                                    data-user-content
                                    class="mt-1 block font-mono text-[11px] leading-5 break-all text-(--text-secondary)"
                                  >
                                    {{ file }}
                                  </span>
                                </span>
                              </div>
                            </div>
                          </div>
                        </section>
                      </div>
                    </section>
                  </details>
                </div>
                <details
                  :open="!startsFromSynthesis"
                  data-testid="advanced-design-files"
                  class="rounded-xl border border-(--border-color) p-3"
                >
                  <summary class="mb-3 cursor-pointer text-sm font-semibold">
                    {{ t('advancedDesignFiles') }}
                  </summary>
                  <div
                    class="grid overflow-hidden rounded-xl border border-(--border-color) bg-(--bg-secondary)/20 lg:grid-cols-[240px_1fr]"
                  >
                    <nav
                      class="border-b border-(--border-color) bg-(--bg-primary)/60 p-3 lg:border-r lg:border-b-0"
                    >
                      <button
                        v-for="item in designInputTypes"
                        :key="item.key"
                        type="button"
                        class="mb-2 flex w-full cursor-pointer items-center justify-between rounded-lg border px-3 py-3 text-left transition-colors duration-200"
                        :class="
                          activeDesignInputType === item.key
                            ? 'border-(--accent-color) bg-(--accent-color)/10'
                            : 'border-transparent hover:border-(--border-color) hover:bg-(--bg-secondary)/60'
                        "
                        @click="activeDesignInputType = item.key"
                      >
                        <span>
                          <span
                            class="block text-sm font-semibold text-(--text-primary)"
                            >{{ item.label }}</span
                          >
                          <span class="mt-1 block text-xs text-(--text-secondary)">{{
                            item.required ? t('required') : t('optional')
                          }}</span>
                        </span>
                        <i
                          :class="[
                            getDesignInputStatus(item.key)
                              ? 'ri-checkbox-circle-fill text-green-500'
                              : 'ri-circle-line text-(--text-secondary)',
                          ]"
                        ></i>
                      </button>
                    </nav>

                    <div class="min-w-0 p-5">
                      <div
                        v-if="startsFromSynthesis"
                        class="mb-5 rounded-xl border border-(--border-color) bg-(--bg-primary)/65 p-4"
                      >
                        <div class="flex items-start justify-between gap-4">
                          <div class="min-w-0">
                            <h4 class="text-sm font-semibold text-(--text-primary)">
                              {{ t('designSource') }}
                            </h4>
                            <p class="mt-1 text-xs text-(--text-secondary)">
                              {{
                                t(
                                  designSourceSummary?.filelistPath
                                    ? 'reusedRtlFilelist'
                                    : 'reusedRtlFiles',
                                )
                              }}
                            </p>
                            <p
                              v-if="designSourceSummary?.filelistPath"
                              class="mt-2 truncate text-xs text-(--text-secondary)"
                            >
                              {{ designSourceSummary.filelistPath }}
                            </p>
                            <p
                              v-else-if="designSourceSummary"
                              class="mt-2 text-xs text-(--text-secondary)"
                            >
                              {{
                                t('rtlSourceCount', {
                                  count: designSourceSummary.rtlPaths.length,
                                })
                              }}
                            </p>
                            <p v-else class="mt-2 text-xs text-red-500">
                              {{ t('noDesignSource') }}
                            </p>
                          </div>
                          <button
                            type="button"
                            class="shrink-0 cursor-pointer rounded-lg border border-(--border-color) px-3 py-1.5 text-xs font-semibold text-(--text-primary) transition-colors duration-200 hover:bg-(--bg-secondary)/60"
                            @click="jumpToStep(1)"
                          >
                            {{ t('changeImportedRtl') }}
                          </button>
                        </div>
                      </div>

                      <div
                        class="rounded-xl border border-(--border-color) bg-(--bg-primary)/65 p-5"
                      >
                        <div class="mb-5 flex items-start justify-between gap-4">
                          <div>
                            <h3 class="text-lg font-bold text-(--text-primary)">
                              {{ activeDesignInput?.label }}
                            </h3>
                            <p class="mt-1 text-sm text-(--text-secondary)">
                              {{ activeDesignInput?.description }}
                            </p>
                          </div>
                          <span
                            class="rounded-md border border-(--border-color) bg-(--bg-secondary)/55 px-2 py-1 text-xs font-semibold text-(--text-secondary)"
                          >
                            {{
                              activeDesignInput?.required ? t('required') : t('optional')
                            }}
                          </span>
                        </div>

                        <div class="flex flex-col gap-3 md:flex-row">
                          <input
                            :value="getDesignInputPath(activeDesignInputType)"
                            readonly
                            type="text"
                            :placeholder="
                              isReconfiguringWorkspace && activeDesignInputType === 'sdc'
                                ? t('keepWorkspaceTiming')
                                : t('noFileImported')
                            "
                            class="min-w-0 flex-1 rounded-lg border border-(--border-color) bg-(--bg-secondary)/35 px-3 py-2.5 text-sm text-(--text-primary) outline-none"
                          />
                          <button
                            type="button"
                            class="inline-flex shrink-0 cursor-pointer items-center justify-center gap-2 rounded-md bg-(--accent-action) px-5 py-2.5 text-sm font-semibold text-(--accent-text) hover:bg-(--accent-action-hover)"
                            @click="importDesignInput(activeDesignInputType)"
                          >
                            <i class="ri-upload-2-line"></i>
                            {{
                              activeDesignInputType === 'sdc'
                                ? t('importTiming')
                                : t('importDesignFile', {
                                    kind: activeDesignInput?.label || t('genericFile'),
                                  })
                            }}
                          </button>
                        </div>
                        <p
                          v-if="activeDesignInputType === 'sdc'"
                          class="mt-3 text-xs text-(--text-secondary)"
                        >
                          {{
                            isReconfiguringWorkspace && !sdcPath
                              ? t('savedTimingDescription')
                              : t('timingTemplate')
                          }}
                        </p>
                        <pre
                          v-if="
                            activeDesignInputType === 'sdc' &&
                            !sdcPath &&
                            initialConfig?.savedPrimaryClocks
                          "
                          class="mt-2 overflow-auto text-xs"
                          >{{ initialConfig.savedPrimaryClocks.trim() }}</pre
                        >
                        <p v-if="designFileError" class="mt-3 text-xs text-red-500">
                          {{ designFileError }}
                        </p>
                      </div>
                    </div>
                  </div>
                </details>
              </div>
              <div
                v-else-if="currentStep === 3"
                key="flow-create"
                class="mx-auto w-full max-w-5xl space-y-6"
              >
                <WizardFlowScopeStep
                  v-model:flow-end-step="flowEndStep"
                  v-model:step-subprocess="stepSubprocess"
                  v-model:geometry-snapshot="config.parameters.geometry_snapshot"
                  v-model:capture-replay="config.parameters.replay_enabled"
                  v-model:clock-tree="config.parameters.clock_tree"
                  v-model:parallel-corners="config.parameters.sta_max_parallel_corners"
                  v-model:manual-macro-placement="
                    config.parameters.manual_macro_placement
                  "
                  v-model:open-step-configuration="openStepConfiguration"
                  :flow-scope="flowScope"
                  :quick-prototype-available="quickPrototypeAvailable"
                  :supports-workspace-execution="supportsWorkspaceExecution"
                  :source-context="sourceContext"
                  :can-choose-flow-start-step="canChooseFlowStartStep"
                  :flow-start-step="flowStartStep"
                  :flow-start-index="flowStartIndex"
                  :steps="flowScopeSteps"
                  :runnable-step-count="runnableFlowSteps.length"
                  :sta-parallel-corner-limit="staParallelCornerLimit"
                  :creation-summary="creationSummary"
                  :is-reconfiguring-workspace="isReconfiguringWorkspace"
                  :design-and-pdk-ready="projectAndInputsReady && designAndPdkReady"
                  @scope="selectFlowScope"
                  @start="selectFlowStartStep"
                  @boundary="setFlowBoundary"
                  @review="jumpToStep(projectAndInputsReady ? 2 : 1)"
                />
                <WizardCreateCheck
                  :create-check="createCheck"
                  :create-check-state="createCheckState"
                  :create-errors="createErrors"
                  :create-warnings="createWarnings"
                />
              </div>
            </Transition>
          </section>

          <footer
            v-if="wizardMode === 'custom'"
            class="flex shrink-0 items-center justify-between gap-4 border-t border-(--border-color) bg-(--bg-primary) px-6 py-4 md:px-8"
          >
            <div class="flex min-w-0 items-center gap-4">
              <button
                v-if="currentStep > 1"
                type="button"
                class="inline-flex shrink-0 cursor-pointer items-center gap-2 rounded-lg border border-(--border-color) bg-(--bg-secondary)/45 px-4 py-2.5 text-sm font-semibold text-(--text-primary) transition-colors duration-200 hover:bg-(--bg-secondary)"
                @click="prevStep"
              >
                <i class="ri-arrow-left-line"></i>
                {{ t('back') }}
              </button>
              <p
                v-if="currentStep === 2 && stepTwoBlockedReason"
                class="text-xs leading-5 text-(--error-color)"
                role="status"
              >
                <i class="ri-error-warning-line mr-1" aria-hidden="true"></i>
                {{ stepTwoBlockedReason }}
              </p>
            </div>

            <div class="flex shrink-0 items-center gap-3">
              <span
                v-if="currentStep === 1 && mpcTemplatePending"
                role="status"
                class="text-xs text-(--text-secondary)"
              >
                <i class="ri-loader-4-line animate-spin" aria-hidden="true"></i>
                {{ t('loadingMpcTemplate') }}
              </span>
              <button
                type="button"
                class="cursor-pointer rounded-lg px-4 py-2.5 text-sm font-semibold text-(--text-secondary) transition-colors duration-200 hover:bg-(--bg-secondary)/55 hover:text-(--text-primary)"
                @click="closeWizard"
              >
                {{ t('cancel') }}
              </button>
              <button
                v-if="
                  currentStep === 2 && topModuleReturnToDesignFiles && startsFromSynthesis
                "
                type="button"
                class="inline-flex cursor-pointer items-center gap-2 rounded-md bg-(--accent-action) px-5 py-2.5 text-sm font-semibold text-(--accent-text) hover:bg-(--accent-action-hover)"
                @click="jumpToStep(1)"
              >
                {{ t('returnToRtl') }}
                <i class="ri-arrow-left-line"></i>
              </button>
              <button
                v-else-if="currentStep < steps.length"
                type="button"
                class="inline-flex cursor-pointer items-center gap-2 rounded-md bg-(--accent-action) px-5 py-2.5 text-sm font-semibold text-(--accent-text) hover:bg-(--accent-action-hover) disabled:cursor-not-allowed disabled:opacity-45"
                :disabled="!canProceed"
                :title="
                  currentStep === 2 && !canProceed ? stepTwoBlockedReason : undefined
                "
                data-testid="workspace-wizard-continue"
                @click="nextStep"
              >
                {{ t('continue') }}
                <i class="ri-arrow-right-line"></i>
              </button>
              <button
                v-else-if="currentStep === steps.length"
                type="button"
                class="inline-flex cursor-pointer items-center gap-2 rounded-md bg-(--accent-action) px-5 py-2.5 text-sm font-bold text-(--accent-text) hover:bg-(--accent-action-hover) disabled:cursor-not-allowed disabled:opacity-45"
                :disabled="!canProceed || isCreating || createBlocked"
                :title="createBlocked ? t('eccReportedProblems') : undefined"
                data-testid="workspace-wizard-create"
                @click="createWorkspace"
              >
                <i v-if="isCreating" class="ri-loader-4-line animate-spin"></i>
                <i v-else class="ri-rocket-line"></i>
                {{
                  isReconfiguringWorkspace
                    ? t('rebuildWorkspace')
                    : isCreating
                      ? t('creatingWorkspace')
                      : projectContext.mode === 'create' && !standaloneWorkspace
                        ? t('createProject')
                        : t('createWorkspace')
                }}
              </button>
            </div>
          </footer>
        </main>
      </div>
    </div>
    <PdkResourcePickerDialog
      v-if="pdkResourcePickerOpen && activePdkStep"
      :resource-title="activePdkStep.title"
      :sources="
        pdkPickerSources.map((source) => ({
          label: source.label,
          rootPath: source.rootPath,
          files: source.classified[activePdkWizardStep],
          unavailable: source.unavailable,
        }))
      "
      :available-files="detectedPdkFiles[activePdkWizardStep]"
      :selected-files="pdkSelections[activePdkWizardStep]"
      @update:selected-files="updatePdkResourceSelection"
      @retry-source="refreshPdkResourceSource"
      @close="closePdkResourcePicker"
    />
  </div>
</template>

<script setup lang="ts">
import { stepTitleFor } from '@/i18n/steps'
import { ui } from '@/i18n/messages'

import { isNetlistOnlyFlowEntry } from '@/utils/workspaceBranchWizardRequest'
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useI18n } from '@/i18n'
import {
  commonClockNames,
  flowStepsBetween,
  initialFlowScope,
  presetFlowRange,
  workspaceUtilizationHint,
  type WorkspaceFlowScope,
} from './wizard/wizardFlowPresets'
import {
  buildWizardSummary,
  wizardCanProceed,
  workspaceSpecIssue,
} from './wizard/wizardSummary'
import type { Project, WorkspaceConfig } from '../types'
import { usePdkManager } from '../composables/usePdkManager'
import { useWorkspace } from '../composables/useWorkspace'
import { useWorkspaceCreationModel } from '../composables/useWorkspaceCreationModel'
import { useWorkspaceCreateValidation } from '../composables/useWorkspaceCreateValidation'
import { getDesktopApi } from '@/platform/desktop'
import { studioSourcesApi } from '@/api/studioSources'
import type { WorkspaceWizardInitialConfig } from '@/utils/workspaceNavigation'
import { loadProjectHistory } from '@/utils/projectHistory'
import {
  discoverProjectForWorkspace,
  readProjectManagementManifest,
} from '@/utils/projectManagementRead'
import { validateMpcDieArea } from '@/utils/mpcWorkspace'
import { activePlanStep } from '@ecos/ai-core/autopilot'
import { FLOW_START_DISABLED_STEPS, isHistoricalStep, sameFlowStepName } from '@/api/type'
import {
  CTS_MAX_FANOUT_RANGE,
  WORKSPACE_FLOW_DEFAULTS,
  isCtsMaxFanout,
  projectIdFromName,
  workspaceFlowOverrides,
  type DesignSpecTargets,
  type DesktopFileDialogOptions,
  type EccPdkOverrides,
  type PdkDetectedFiles,
  type ProjectEccPdkConfigReadResult,
  type ProjectManifest,
  type ProjectManifestMpc,
} from '@ecos-studio/shared'
import PdkResourcePickerDialog from './PdkResourcePickerDialog.vue'
import ProjectSpecDraftSection from './project-hub/ProjectSpecDraftSection.vue'
import { normalizeDesignSpecDraft } from './project-hub/projectSpecDraft'
import WizardCreateCheck from './wizard/WizardCreateCheck.vue'
import DesignTemplatePicker from './wizard/DesignTemplatePicker.vue'
import WizardFlowScopeStep from './wizard/WizardFlowScopeStep.vue'
import WizardStepIndicator from './wizard/WizardStepIndicator.vue'
import SimpleRtlIntakeForm from '@/modules/ai/intake/SimpleRtlIntakeForm.vue'
import type { SimpleIntakeExistingProject } from '@/modules/ai/intake/useLocalRtlIntake'
import RtlImportStep from './RtlImportStep.vue'
import WorkspaceMpcSelection from './WorkspaceMpcSelection.vue'
import TopModuleField from './TopModuleField.vue'
import {
  canSubmitTopModule,
  designInputFingerprint,
  nextTopModuleSelection,
  includeProjectTop,
  topModuleBlockedReason,
} from './topModuleConfirmation'
import { readProjectDesignDefaults } from './project-hub/workspaceParamsToml'
import type {
  DesignTemplateId,
  HdlModuleDiscoveryResult,
  PdkRequirement,
} from '@ecos-studio/shared'
import { toDesktopBridgeData } from '@/api/desktopPayload'

interface Emits {
  (e: 'close'): void
  (e: 'create', config: WorkspaceConfig, openStepConfig: boolean): void
  (e: 'select-frontend-project', config: WorkspaceWizardInitialConfig): void
}

interface Props {
  initialConfig?: WorkspaceWizardInitialConfig
  title?: string
  initialMode?: 'simple' | 'custom'
}
type ProjectMode = 'select' | 'create'
/** Canonical ECC flow step id. The live list is discovered from ECC, so this
 * stays `string`; persisted values are validated via normalizeFlowStepName. */
type FlowStepName = string

/**
 * Name normalization for persisted flow step values; the alias values are the
 * canonical ECC step ids. The authoritative chain itself always comes from
 * ECC discovery — no static chain copy is kept here.
 */
const FLOW_STEP_NAME_ALIASES: Record<string, FlowStepName> = {
  synth: 'Synthesis',
  synthesis: 'Synthesis',
  lec: 'lec',
  // Legacy configs persist 'Floorplan' for the whole floorplan phase; its
  // entry point in the canonical chain is preFloorplan.
  floor: 'preFloorplan',
  floorplan: 'preFloorplan',
  prefloorplan: 'preFloorplan',
  macro: 'macroPlacement',
  macroplace: 'macroPlacement',
  macroplacement: 'macroPlacement',
  postfloorplan: 'postFloorplan',
  place: 'place',
  placement: 'place',
  cts: 'CTS',
  route: 'route',
  routing: 'route',
  drc: 'drc',
  antenna: 'antennaCheck',
  antennacheck: 'antennaCheck',
  lvs: 'lvs',
  filler: 'filler',
  postlec: 'postRouteLec',
  postroutelec: 'postRouteLec',
  rcx: 'RCX',
  sta: 'sta',
  poweranalysis: 'powerAnalysis',
  emir: 'emir',
  harden: 'Harden',
}
const KNOWN_FLOW_STEP_NAMES: ReadonlySet<string> = new Set(
  Object.values(FLOW_STEP_NAME_ALIASES),
)
const NO_FLOW_STEP_NAMES: ReadonlySet<string> = new Set()
type DesignInputKey = 'rtl' | 'filelist' | 'def' | 'verilog' | 'sdc'
type PdkResourceKey = 'tech_lef' | 'cell_lef' | 'liberty'
// Canonical mode is 'utilization_margin'; the misspelled 'utilitization_margin'
// is a legacy persisted value that normalizeDieAreaMode still accepts.
type DieAreaMode = 'width_height' | 'utilization_margin'

interface ProjectContext {
  mode: ProjectMode
  project_name: string
  project_root: string
  project_json_path: string
  project_id?: string
}

interface DesignInputType {
  key: DesignInputKey
  label: string
  required: boolean
  description: string
}

interface PdkWizardStep {
  key: PdkResourceKey
  title: string
  description: string
}

interface SourceContext {
  projectName?: string
  workspaceId?: string
  workspaceName?: string
  workspacePath?: string
  step?: string
  outputPath?: string
  outputType?: string
  startStep?: string
}

const { t, locale } = useI18n()
const emit = defineEmits<Emits>()
const props = defineProps<Props>()
const wizardTitle = computed(() =>
  props.title === 'Update Workspace'
    ? t('updateWorkspace')
    : props.title === 'New Workspace' || !props.title
      ? t('newWorkspace')
      : props.title,
)
const standaloneWorkspace = computed(() =>
  Boolean(props.initialConfig?.standaloneWorkspace),
)
const lockWorkspaceDirectory = computed(() => {
  const initial = props.initialConfig
  const hubCreate =
    initial?.project_context?.mode === 'select' &&
    initial.managedWorkspaceRoot &&
    !isReconfiguringWorkspace.value &&
    !initial.source_context &&
    initial.designTool !== 'frontend'
  return Boolean(initial?.lockWorkspaceDirectory && initial.directory && !hubCreate)
})
const lockProjectContext = computed(() =>
  Boolean(
    (props.initialConfig?.lockProjectContext || lockWorkspaceDirectory.value) &&
    !standaloneWorkspace.value,
  ),
)

onMounted(() => {
  document.addEventListener('keydown', handleWizardKeydown)
  void refreshWorkspaceCreationModel()
  if (standaloneWorkspace.value) return
  if (!lockProjectContext.value) void loadProjectHistoryEntries()
  if (projectContext.value.mode === 'select') {
    void applyProjectDefaultsForProject(projectContext.value.project_root)
  }
  if (
    !projectContext.value.project_root &&
    projectContext.value.mode !== 'create' &&
    currentProject?.value?.path &&
    currentProject.value.designTool !== 'frontend'
  ) {
    void loadActiveWorkspaceProject(currentProject.value.path)
  }
})

onBeforeUnmount(() => {
  projectManifestLoadGeneration += 1
  document.removeEventListener('keydown', handleWizardKeydown)
})

const currentStep = ref(1)
const openStepConfiguration = ref(false)
const clockNameEdited = ref(false)
const highestStep = ref(1)
const isWizardMaximized = ref(false)
const isCreating = ref(false)
const topModuleDiscovery = ref<HdlModuleDiscoveryResult | null>(null)
const topModuleDiscoverySeen = ref(false)
const topModuleUserPickedOther = ref(false)
const lastTopModuleSuggested = ref('')
const lastTopModuleFingerprint = ref('')
const lastTopModuleDesignName = ref('')
let topModuleDiscoveryToken = 0
const committedTopModule = String(
  props.initialConfig?.parameters?.top_module ?? '',
).trim()
const projectManifestTopModule = ref('')
const initialDesignInputFingerprint = designInputFingerprint({
  filelist: String(
    props.initialConfig?.filelist ?? props.initialConfig?.source_config?.filelist ?? '',
  ),
  originVerilog: String(
    props.initialConfig?.origin_verilog ??
      props.initialConfig?.source_config?.origin_verilog ??
      '',
  ),
  rtlList: [
    ...(props.initialConfig?.rtl_list ?? []),
    ...(props.initialConfig?.source_config?.rtl_list ?? []),
  ].filter(Boolean),
  startsFromSynthesis: sameFlowStepName(
    props.initialConfig?.flow_config?.start_step ?? 'Synthesis',
    'synthesis',
  ),
})
const { model: workspaceCreationModel, refresh: refreshWorkspaceCreationModel } =
  useWorkspaceCreationModel({
    designTool: () => props.initialConfig?.designTool,
    flowId: () => {
      const flowId = discoveredFlowDefinition.value?.flowId
      return typeof flowId === 'string' ? flowId : 'rtl2gds'
    },
    inputMode: () => (startsFromSynthesis.value ? 'rtl' : 'postSynthesis'),
    mpc: () => projectMpc.value as Record<string, unknown> | null,
    pdk: () =>
      config.value.pdk
        ? {
            familyId: config.value.pdk,
            mode: pdkConfigMode.value,
            version: selectedPdk.value?.version ?? null,
          }
        : null,
    projectPresetParameters: () => projectPresetParameters.value,
  })
const designFileError = ref('')
const initialRtlFiles = uniquePaths([
  ...(props.initialConfig?.rtl_list ?? []),
  ...(props.initialConfig?.source_config?.rtl_list ?? []),
])
const initialFilelistPath =
  props.initialConfig?.filelist ?? props.initialConfig?.source_config?.filelist ?? ''
/**
 * Design RTL already imported in the selected project (manifest
 * base_design), displayed for reuse. The wizard only submits a pending
 * import when the user selects new sources in the Import RTL step.
 */
const importedDesignSource = ref<{ rtlList: string[]; filelist: string } | null>(null)
const initialWorkspaceNameValue = initialWorkspaceName(props.initialConfig)
const workspaceName = ref(initialWorkspaceNameValue || defaultWorkspaceName())
const workspaceNameTouched = ref(initialWorkspaceNameValue !== '')
const projectHistory = ref<Project[]>([])
const isLoadingProjectHistory = ref(false)
const projectHistoryError = ref('')
const projectParentPath = ref(parentPath(initialProjectRoot(props.initialConfig)))
const scaffoldedProjectRoot = ref('')
const appliedTemplateId = ref<DesignTemplateId>()
const templateBusy = ref(false)
const templateError = ref('')
const canScaffoldTemplate = computed(
  () =>
    projectContext.value.mode === 'create' &&
    !standaloneWorkspace.value &&
    !isReconfiguringWorkspace.value &&
    !props.initialConfig?.source_context &&
    props.initialConfig?.designTool !== 'frontend' &&
    !mpcDesignProject.value,
)
const designNameTouched = ref(
  String(
    props.initialConfig?.parameters?.design ??
      props.initialConfig?.source_config?.parameters?.design ??
      '',
  ).trim() !== '',
)

function wizardFlowId(): string {
  return flowEndStep.value === 'Harden'
    ? 'harden'
    : flowEndStep.value === 'sta' || flowEndStep.value === 'RCX'
      ? 'rcx'
      : 'rtl2gds'
}

function isFlowStepStartDisabled(stepName: FlowStepName) {
  return isFlowStepLocked(stepName) || FLOW_START_DISABLED_STEPS.has(stepName)
}

function normalizeFlowStartStep(value: unknown, fallback: FlowStepName): FlowStepName {
  const step = normalizeFlowStepName(value, fallback)
  return FLOW_START_DISABLED_STEPS.has(step) ? fallback : step
}
const flowStartStep = ref<FlowStepName>(
  normalizeFlowStartStep(
    props.initialConfig?.flow_config?.start_step ??
      props.initialConfig?.parameters?.start_step,
    'Synthesis',
  ),
)
const flowEndStep = ref<FlowStepName>(
  normalizeFlowStepName(
    props.initialConfig?.flow_config?.end_step ??
      props.initialConfig?.parameters?.end_step,
    'Harden',
  ),
)
const activeDesignInputType = ref<DesignInputKey>(
  initialDesignInputType(flowStartStep.value),
)
const pdkConfigMode = ref<'default' | 'manual'>(
  normalizePdkConfigMode(
    props.initialConfig?.pdk_config_mode ??
      props.initialConfig?.source_config?.pdk_config_mode,
  ),
)
const activePdkWizardStep = ref<PdkResourceKey>('tech_lef')
const pdkResourcePickerOpen = ref(false)
const filelistPath = ref(initialFilelistPath)
const sdcPath = ref(
  props.initialConfig?.sdc ?? props.initialConfig?.source_config?.sdc ?? '',
)
const isReconfiguringWorkspace = computed(() =>
  Boolean(
    props.initialConfig?.reconfigureWorkspace || props.title === 'Update Workspace',
  ),
)
const canUseSimpleMode = computed(
  () =>
    !standaloneWorkspace.value &&
    !lockProjectContext.value &&
    !isReconfiguringWorkspace.value &&
    !props.initialConfig?.source_context &&
    props.initialConfig?.designTool !== 'frontend',
)
const wizardMode = ref<'simple' | 'custom'>(
  props.initialMode === 'simple' && canUseSimpleMode.value ? 'simple' : 'custom',
)
const simpleIntakeBusy = ref(false)
watch(canUseSimpleMode, (allowed) => {
  if (!allowed && wizardMode.value === 'simple') wizardMode.value = 'custom'
})
const timingDefinesClock = computed(() =>
  Boolean(
    isReconfiguringWorkspace.value &&
    (sdcPath.value ||
      props.initialConfig?.savedPrimaryClocks
        ?.split('\n')
        .some((line) => line.trim() && !line.trimStart().startsWith('#'))),
  ),
)
const dieAreaMode = ref<DieAreaMode>(
  normalizeDieAreaMode(props.initialConfig?.parameters?.die_area_mode),
)

const steps = computed(() => [
  { id: 1, title: t(startsFromSynthesis.value ? 'projectAndRtl' : 'projectAndInputs') },
  { id: 2, title: t('designAndPdk') },
  { id: 3, title: t('flowAndCreate') },
])

const flowScope = ref<WorkspaceFlowScope>(
  initialFlowScope(
    flowStartStep.value,
    flowEndStep.value,
    Boolean(props.initialConfig?.source_context),
  ),
)
const flowStepNames = computed(() => flowStepOptions.value.map((step) => step.name))
const rtlEntryStage = computed(() =>
  flowStepNames.value.find((name) => sameFlowStepName(name, 'synthesis')),
)
const postSynthesisEntryStages = computed(() =>
  flowStepNames.value.filter(
    (name) => name !== rtlEntryStage.value && !isFlowStepStartDisabled(name),
  ),
)
const quickPrototypeAvailable = computed(() => Boolean(resolvePreset('quick')))

function resolvePreset(scope: 'full' | 'quick') {
  if (
    scope === 'quick' &&
    flowStepNames.value.some(
      (name) => sameFlowStepName(name, 'route') && isFlowStepLocked(name),
    )
  )
    return null
  return presetFlowRange(
    scope,
    flowStepNames.value,
    flowStartStep.value,
    isFlowStepStartDisabled,
    canChooseFlowStartStep.value,
  )
}

function selectFlowScope(scope: WorkspaceFlowScope) {
  if (scope !== 'custom') {
    const range = resolvePreset(scope)
    if (!range) return
    if (canChooseFlowStartStep.value) applyFlowStartStep(range.start)
    flowEndStep.value = range.end
  }
  flowScope.value = scope
}

const discoveredFlowDefinition = computed<Record<string, unknown> | null>(() => {
  const definitions = workspaceCreationModel.value?.discovery.flowDefinitions
  if (!Array.isArray(definitions)) return null
  // Legacy presets (harden/rcx) are ranges of the canonical rtl2gds chain, so
  // fall back to the rtl2gds definition when no exact flowId match exists.
  const definition =
    definitions.find((entry) => isRecord(entry) && entry.flowId === wizardFlowId()) ??
    definitions.find((entry) => isRecord(entry) && entry.flowId === 'rtl2gds')
  return isRecord(definition) ? definition : null
})

const discoveredFlowStepIds = computed<string[] | null>(() => {
  const definition = discoveredFlowDefinition.value
  if (!definition || !Array.isArray(definition.stepIds)) return null
  const stepIds = definition.stepIds.filter(
    (id): id is string =>
      typeof id === 'string' && id.trim() !== '' && !isHistoricalStep(id),
  )
  return stepIds.length > 0 ? stepIds : null
})

function wizardStepName(stepId: string): FlowStepName {
  return normalizeFlowStepName(stepId, stepId)
}

const skippableFlowStepNames = computed<ReadonlySet<string>>(() => {
  const ids = discoveredFlowDefinition.value?.skippableStepIds
  if (!Array.isArray(ids)) return NO_FLOW_STEP_NAMES
  return new Set(
    ids
      .filter((id): id is string => typeof id === 'string' && !isHistoricalStep(id))
      .map(wizardStepName),
  )
})

const defaultSkippedFlowStepNames = computed<ReadonlySet<string>>(() => {
  const ids = discoveredFlowDefinition.value?.defaultSkippedStepIds
  if (!Array.isArray(ids)) return NO_FLOW_STEP_NAMES
  return new Set(
    ids
      .filter((id): id is string => typeof id === 'string' && !isHistoricalStep(id))
      .map(wizardStepName),
  )
})

const flowStepOptions = computed<Array<{ name: FlowStepName; description: string }>>(
  () => {
    const stepIds = discoveredFlowStepIds.value
    if (!stepIds) return []
    return stepIds.map((id) => ({
      name: wizardStepName(id),
      description: flowStepDescription(id),
    }))
  },
)

let flowStepSourceLogged = false
watch(workspaceCreationModel, (model) => {
  if (flowStepSourceLogged || !model) return
  flowStepSourceLogged = true
  const stepIds = discoveredFlowStepIds.value
  if (stepIds) {
    console.info(
      `[NewProjectWizard] Flow steps loaded from ECC discovery (${stepIds.length} steps).`,
    )
    return
  }
  console.warn(
    '[NewProjectWizard] ECC discovery provided no usable flow definition; flow step cards are unavailable.',
  )
})

function flowStepDescription(stepId: string): string {
  return t('wizardFlowStepDescription', {
    step: stepTitleFor(stepId),
  })
}

const pdkWizardSteps = computed<PdkWizardStep[]>(() => [
  {
    key: 'tech_lef',
    title: ui('Tech LEF'),
    description: t('techLefDescription'),
  },
  {
    key: 'cell_lef',
    title: ui('Cell LEF'),
    description: t('cellLefDescription'),
  },
  {
    key: 'liberty',
    title: 'Liberty',
    description: t('libertyDescription'),
  },
])

const projectContext = ref<ProjectContext>(
  createInitialProjectContext(props.initialConfig),
)
const projectSpecDraft = ref<DesignSpecTargets | null>(null)

const initialFlowOverrides = {
  ...workspaceFlowOverrides(props.initialConfig?.source_config?.parameters),
  ...workspaceFlowOverrides(props.initialConfig?.parameters),
}
const config = ref<WorkspaceConfig>(createInitialConfig(props.initialConfig))
const wizardDefaultSpecFrequencyMhz = computed(() => {
  const raw = Number(config.value.parameters.frequency_max)
  return Number.isFinite(raw) && raw > 0 ? raw : 100
})
const stepSubprocess = ref(
  props.initialConfig?.flow_config?.step_subprocess ??
    props.initialConfig?.source_config?.flow_config?.step_subprocess ??
    (props.initialConfig?.source_context ? undefined : true),
)
const supportsWorkspaceExecution = computed(
  () => workspaceCreationModel.value?.discovery.workspaceExecutionConfig === true,
)
const projectDesignName = ref(
  String(props.initialConfig?.parameters?.design ?? '').trim(),
)
const initialMpc =
  props.initialConfig?.mpc ?? props.initialConfig?.source_config?.mpc ?? null
const projectMpc = ref<ProjectManifestMpc | null>(
  projectContext.value.mode === 'create' ? initialMpc : null,
)
const projectPresetParameters = ref<Record<string, unknown>>({})
const staParallelCornerLimit = computed(() => {
  if (!workspaceCreationModel.value) return null
  const range = workspaceCreationModel.value.parameters.find(
    (parameter) => parameter.definition.id === 'sta.max_parallel_corners',
  )?.definition.range
  const maximum = Array.isArray(range) ? range[1] : null
  return typeof maximum === 'number' && Number.isSafeInteger(maximum) && maximum >= 1
    ? maximum
    : Array.isArray(range) && maximum === null
      ? null
      : 1
})
watch(staParallelCornerLimit, (maximum) => {
  if (
    maximum !== null &&
    Number(config.value.parameters.sta_max_parallel_corners) > maximum
  ) {
    config.value.parameters.sta_max_parallel_corners = maximum
  }
})
const projectManifestError = ref('')
const selectedProjectIsFrontend = ref(false)
const isLoadingProjectManifest = ref(false)
const loadedProjectManifest = ref<ProjectManifest | null>(null)
const loadedProjectManifestRoot = ref('')
const activeWorkspaceProject = ref<ProjectManifest | null>(null)
let projectManifestLoadGeneration = 0
const mpcDieAreaValidation = computed(() =>
  validateMpcDieArea(
    projectMpc.value,
    dieAreaMode.value,
    config.value.parameters.die_width,
    config.value.parameters.die_height,
  ),
)
const sourceContext = computed<SourceContext | null>(() => {
  const context = props.initialConfig?.source_context
  if (!context?.workspaceId && !context?.workspacePath && !context?.step) return null
  return context
})
const managedWorkspaceRoot = computed(() =>
  normalizePath(props.initialConfig?.managedWorkspaceRoot ?? ''),
)
const shouldDeriveManagedDirectory = computed(() =>
  Boolean(props.initialConfig?.deriveDirectoryFromDesign && managedWorkspaceRoot.value),
)
const managedWorkspacePreview = computed(() => {
  if (!shouldDeriveManagedDirectory.value) return ''
  return deriveManagedWorkspacePath(workspaceName.value.trim() || '<workspace_name>')
})

const {
  importedPdks,
  loadPdks,
  importPdk: doImportPdk,
  importPdkByPath,
  removePdk,
  locatePdk,
  validatePdk,
} = usePdkManager()
const { currentProject, showToast } = useWorkspace()

function buildSimpleExistingProjectFromManifest(
  manifest: ProjectManifest | null,
  overrides: {
    projectRoot: string
    projectName: string
    workspaceName?: string
    workspaceNameLocked?: boolean
    loading?: boolean
  },
): SimpleIntakeExistingProject {
  const params = isRecord(manifest?.base_design.parameters)
    ? manifest.base_design.parameters
    : {}
  const topModule = manifest
    ? firstString(
        params.top_module,
        params.Top,
        params['Top Module'],
        manifest.base_design.top_module,
      )
    : ''
  const clockPort = manifest
    ? firstString(params.clock, params.Clock, manifest.base_design.clock)
    : ''
  const frequencyMhz = manifest
    ? firstNumber(
        params.frequency_max,
        params['Frequency max [MHz]'],
        params['design.frequency_mhz'],
      )
    : null
  return {
    projectRoot: overrides.projectRoot,
    projectName: manifest?.name?.trim() || overrides.projectName,
    workspaceName:
      overrides.workspaceName ||
      (manifest ? nextWorkspaceNameForProject(manifest) : undefined),
    workspaceNameLocked: overrides.workspaceNameLocked,
    topModule: topModule || undefined,
    clockPort: clockPort || undefined,
    frequencyMhz: frequencyMhz && frequencyMhz > 0 ? frequencyMhz : undefined,
    mpc: Boolean(manifest?.mpc),
    loading: overrides.loading,
  }
}

const simpleExistingProject = computed<SimpleIntakeExistingProject | null>(() => {
  if (standaloneWorkspace.value || selectedProjectIsFrontend.value) return null
  if (
    projectContext.value.mode === 'select' &&
    projectContext.value.project_root.trim()
  ) {
    const root = normalizePath(projectContext.value.project_root)
    const manifestReady =
      !isLoadingProjectManifest.value &&
      normalizePath(loadedProjectManifestRoot.value) === root
    const manifest = manifestReady ? loadedProjectManifest.value : null
    return buildSimpleExistingProjectFromManifest(manifest, {
      projectRoot: root,
      projectName: projectContext.value.project_name || getFileName(root),
      workspaceName: workspaceName.value.trim() || undefined,
      workspaceNameLocked: lockWorkspaceDirectory.value,
      loading: !manifestReady,
    })
  }
  if (
    projectContext.value.mode !== 'create' &&
    activeWorkspaceProject.value &&
    activeWorkspaceProject.value.project_type !== 'frontend'
  ) {
    const manifest = activeWorkspaceProject.value
    const root = normalizePath(manifest.root_path)
    return buildSimpleExistingProjectFromManifest(manifest, {
      projectRoot: root,
      projectName: manifest.name || getFileName(root),
    })
  }
  return null
})

async function loadActiveWorkspaceProject(workspacePath: string) {
  if (!getDesktopApi().projectManagement?.discoverProject) return
  try {
    const manifest = await discoverProjectForWorkspace(workspacePath)
    if (manifest && manifest.project_type !== 'frontend') {
      activeWorkspaceProject.value = manifest
    }
  } catch {
    // Ignore when the active workspace is standalone or project management API is unavailable.
  }
}
const selectedPdkId = ref<string>(
  props.initialConfig?.pdk_installation_id ??
    props.initialConfig?.source_config?.pdk_installation_id ??
    '',
)
const hasLoadedPdks = ref(false)
const validatingPdkId = ref('')

const pdkSelections = ref<Record<PdkResourceKey, string[]>>({
  tech_lef: [
    ...(props.initialConfig?.pdk_config?.tech_lef ??
      props.initialConfig?.source_config?.pdk_config?.tech_lef ??
      []),
  ],
  cell_lef: [
    ...(props.initialConfig?.pdk_config?.cell_lef ??
      props.initialConfig?.source_config?.pdk_config?.cell_lef ??
      []),
  ],
  liberty: [
    ...(props.initialConfig?.pdk_config?.liberty ??
      props.initialConfig?.source_config?.pdk_config?.liberty ??
      []),
  ],
})

function createInitialConfig(
  initialConfig?: WorkspaceWizardInitialConfig,
): WorkspaceConfig {
  const source_config = initialConfig?.source_config
  const startStep = flowStartStep.value
  const endStep = flowEndStep.value
  const defaultPdkConfig = {
    mode: pdkConfigMode.value,
    tech_lef: [],
    cell_lef: [],
    liberty: [],
  }
  const defaultPdkConfigMode = {
    pdk_config_mode: 'default' as const,
  }

  return {
    directory: normalizePath(
      initialConfig?.directory ??
        joinPath(projectContext.value.project_root, workspaceName.value),
    ),
    pdk: initialConfig?.pdk ?? source_config?.pdk ?? 'ics55',
    pdk_root: initialConfig?.pdk_root ?? source_config?.pdk_root ?? '',
    pdk_installation_id:
      initialConfig?.pdk_installation_id ?? source_config?.pdk_installation_id ?? '',
    pdk_requirement: initialConfig?.pdk_requirement ?? source_config?.pdk_requirement,
    parameters: normalizeInitialParameters({
      design: projectContext.value.project_name,
      description: '',
      top_module: '',
      clock: commonClockNames[0],
      frequency_max: 50,
      max_fanout: 8,
      manual_macro_placement: false,
      die_area_mode: dieAreaMode.value,
      die_width: 100,
      die_height: 100,
      utilization: 0.45,
      margin: 2,
      target_density: 0.55,
      target_overflow: 0.08,
      ...source_config?.parameters,
      ...initialConfig?.parameters,
      ...WORKSPACE_FLOW_DEFAULTS,
      ...initialFlowOverrides,
      geometry_snapshot: initialGeometrySnapshot(initialConfig) ?? true,
    }),
    origin_def:
      startStep === 'Synthesis' || startStep === 'preFloorplan'
        ? ''
        : (initialConfig?.origin_def ?? source_config?.origin_def ?? ''),
    origin_verilog: initialConfig?.origin_verilog ?? source_config?.origin_verilog ?? '',
    rtl_list: initialConfig?.rtl_list
      ? [...initialConfig.rtl_list]
      : source_config?.rtl_list
        ? [...source_config.rtl_list]
        : [],
    filelist: initialConfig?.filelist ?? source_config?.filelist ?? filelistPath.value,
    design_input_mode: startStep === 'Synthesis' ? 'rtl' : 'post_synthesis',
    sdc: initialConfig?.sdc ?? source_config?.sdc ?? sdcPath.value,
    pdk_config_mode:
      initialConfig?.pdk_config_mode ??
      source_config?.pdk_config_mode ??
      defaultPdkConfigMode.pdk_config_mode,
    flow_config: initialConfig?.flow_config ?? {
      start_step: startStep,
      end_step: endStep,
      steps: flowStepsBetween(flowStepNames.value, startStep, endStep),
    },
    pdk_config:
      initialConfig?.pdk_config ?? source_config?.pdk_config ?? defaultPdkConfig,
    pdk_json: initialConfig?.pdk_json ?? source_config?.pdk_json ?? '',
    mpc: initialConfig?.mpc ?? source_config?.mpc ?? null,
    project_context: initialConfig?.standaloneWorkspace
      ? undefined
      : (initialConfig?.project_context ?? projectContext.value),
    source_context: initialConfig?.source_context,
    source_config,
  }
}

function createInitialProjectContext(
  initialConfig?: WorkspaceWizardInitialConfig,
): ProjectContext {
  if (initialConfig?.standaloneWorkspace) {
    return {
      mode: 'select',
      project_name: '',
      project_root: '',
      project_json_path: '',
    }
  }
  const projectRoot = initialProjectRoot(initialConfig)
  return {
    mode: initialConfig?.mpc && !projectRoot ? 'create' : 'select',
    project_name:
      initialConfig?.project_context?.project_name ||
      (projectRoot ? getFileName(projectRoot) : ''),
    project_root: projectRoot,
    project_json_path: projectRoot ? joinPath(projectRoot, 'project.json') : '',
    project_id: initialConfig?.project_context?.project_id,
  }
}

function initialProjectRoot(initialConfig?: WorkspaceWizardInitialConfig) {
  if (initialConfig?.standaloneWorkspace) return ''
  if (initialConfig?.managedWorkspaceRoot) {
    return normalizePath(initialConfig.managedWorkspaceRoot)
  }
  if (initialConfig?.directory) {
    return parentPath(initialConfig.directory)
  }
  return ''
}

function initialWorkspaceName(initialConfig?: WorkspaceWizardInitialConfig) {
  if (initialConfig?.directory) {
    return getFileName(initialConfig.directory)
  }
  return String(initialConfig?.parameters?.design ?? '').trim()
}

function defaultWorkspaceName() {
  return nextWorkspaceName([])
}

function nextWorkspaceNameForProject(manifest: ProjectManifest | null) {
  return manifest
    ? nextWorkspaceName(workspaceNamesFromManifest(manifest))
    : defaultWorkspaceName()
}

function workspaceNamesFromManifest(manifest: ProjectManifest) {
  return manifest.workspaces.flatMap((workspace) => [
    workspace.workspace_id,
    getFileName(workspace.workspace_path),
  ])
}

function nextWorkspaceName(workspaceNames: string[]) {
  const numbers = workspaceNames
    .map((name) => /^ws_(\d+)$/.exec(name)?.[1])
    .filter((value): value is string => Boolean(value))
    .map(Number)
    .filter(Number.isFinite)
  const next = Math.max(0, ...numbers) + 1
  return `ws_${String(next).padStart(4, '0')}`
}

async function readProjectManifestForProject(
  projectRoot: string,
): Promise<ProjectManifest | null> {
  const root = normalizePath(projectRoot)
  if (!root) return null
  return await readProjectManagementManifest(root)
}

const SYSTEM_PARAMETER_DEFAULTS: Record<string, number> = {
  frequency_max: 50,
  max_fanout: 8,
  die_width: 100,
  die_height: 100,
  utilization: 0.45,
  margin: 2,
  target_density: 0.55,
  target_overflow: 0.08,
}

function initialDesignInputType(startStep: FlowStepName): DesignInputKey {
  const normalized = normalizeFlowStepName(startStep, startStep)
  if (normalized === 'preFloorplan') return 'verilog'
  if (normalized !== 'Synthesis') return 'def'
  // The RTL/filelist selection moved to the Import RTL step; synthesis entry
  // only offers workspace-level SDC here.
  return 'sdc'
}

function parentPath(path: string) {
  const normalized = normalizePath(path)
  const parts = normalized.split('/').filter(Boolean)
  if (parts.length <= 1) return normalized.startsWith('/') ? '/' : ''
  const parent = parts.slice(0, -1).join('/')
  return normalized.startsWith('/') ? `/${parent}` : parent
}

function normalizePath(path: string) {
  return path.replace(/\\/g, '/').replace(/\/+$/g, '')
}

function resolveProjectRelativePath(projectRoot: string, path: string): string {
  const normalized = normalizePath(path)
  if (!normalized || normalized.startsWith('/') || /^[A-Za-z]:\//.test(normalized)) {
    return normalized
  }
  const combined = normalizePath(joinPath(projectRoot, normalized))
  const parts = combined.split('/')
  const resolved: string[] = []
  for (const part of parts) {
    if (!part || part === '.') continue
    if (part === '..') {
      const hasDriveRoot = resolved.length === 1 && /^[A-Za-z]:$/.test(resolved[0])
      if (resolved.length > 0 && !hasDriveRoot) {
        resolved.pop()
      }
      continue
    }
    resolved.push(part)
  }
  return `${combined.startsWith('/') ? '/' : ''}${resolved.join('/')}`
}

function normalizeFlowStepName(value: unknown, fallback: FlowStepName): FlowStepName {
  const raw = String(value ?? '').trim()
  const candidate = isHistoricalStep(raw) ? activePlanStep(raw) : raw
  if (!candidate) return fallback
  const alias = FLOW_STEP_NAME_ALIASES[candidate.toLowerCase().replace(/[_\-\s]+/g, '')]
  if (alias) return alias
  if (KNOWN_FLOW_STEP_NAMES.has(candidate)) return candidate
  // ECC discovery is authoritative. Preserve an unrecognized persisted value
  // until the discovered chain arrives, then reset it if the chain omits it.
  return candidate
}

function geometrySnapshotValue(parameters?: Record<string, unknown>) {
  return firstBoolean(
    parameters?.geometry_snapshot,
    parameters?.['geometry.snapshot'],
    isRecord(parameters?.geometry) ? parameters.geometry.snapshot : undefined,
  )
}

function initialGeometrySnapshot(initial?: WorkspaceWizardInitialConfig) {
  return (
    geometrySnapshotValue(initial?.parameters) ??
    geometrySnapshotValue(initial?.source_config?.parameters)
  )
}

function normalizeDieAreaMode(value: unknown): DieAreaMode {
  return value === 'width_height' ? 'width_height' : 'utilization_margin'
}

/**
 * Canonicalize the legacy misspelled parameter keys that project presets,
 * reconfigure payloads, and stored wizard configs may still carry:
 * 'utilitization' -> 'utilization' and 'utilitization_margin' ->
 * 'utilization_margin'. Old spellings keep loading for at least one release
 * cycle; new payloads only carry the canonical keys.
 */
function normalizeInitialParameters(parameters: Record<string, unknown>) {
  if (parameters.utilization === undefined && parameters.utilitization !== undefined) {
    parameters.utilization = parameters.utilitization
  }
  delete parameters.utilitization
  if (parameters.manual_macro_placement === undefined) {
    parameters.manual_macro_placement =
      firstBoolean(
        parameters['macro.manual_placement'],
        isRecord(parameters.macro) ? parameters.macro.manual_placement : undefined,
      ) ?? false
  }
  if (parameters.die_area_mode !== undefined) {
    parameters.die_area_mode = normalizeDieAreaMode(parameters.die_area_mode)
  }
  return parameters
}

function normalizePdkConfigMode(value: unknown): 'default' | 'manual' {
  return value === 'manual' ? 'manual' : 'default'
}

function deriveManagedWorkspacePath(workspaceName: string) {
  return joinPath(managedWorkspaceRoot.value, workspaceName)
}

function syncManagedWorkspaceDirectory() {
  if (!shouldDeriveManagedDirectory.value) return
  projectContext.value.project_root = managedWorkspaceRoot.value
  projectContext.value.project_name =
    projectContext.value.project_name || getFileName(managedWorkspaceRoot.value)
  projectContext.value.project_json_path = joinPath(
    managedWorkspaceRoot.value,
    'project.json',
  )
  syncWorkspaceConfig()
}
const CHINESE_CHAR_RE = /[\u4e00-\u9fff\u3400-\u4dbf\uf900-\ufaff]/
const HAS_SPACE_RE = /\s/
const projectNameError = computed(() =>
  validateName(projectContext.value.project_name, t('projectName')),
)
const workspaceNameError = computed(() =>
  validateName(workspaceName.value, t('workspaceName')),
)
const workspaceLocation = computed(() =>
  lockWorkspaceDirectory.value && props.initialConfig?.directory
    ? normalizePath(props.initialConfig.directory)
    : joinPath(projectContext.value.project_root, workspaceName.value),
)
const workspaceLocationError = computed(() => {
  if (!workspaceLocation.value) return ''
  if (HAS_SPACE_RE.test(workspaceLocation.value)) return t('workspaceLocationSpaces')
  if (CHINESE_CHAR_RE.test(workspaceLocation.value)) return t('workspaceLocationChinese')
  return ''
})

const flowStartIndex = computed(() =>
  flowStepOptions.value.findIndex((step) => step.name === flowStartStep.value),
)
const flowEndIndex = computed(() =>
  flowStepOptions.value.findIndex((step) => step.name === flowEndStep.value),
)
const lockedFlowStepNames = computed(() => {
  if (!sourceContext.value?.startStep) return []
  const startStep = normalizeFlowStepName(
    sourceContext.value.startStep,
    flowStartStep.value,
  )
  const startIndex = flowStepOptions.value.findIndex((step) => step.name === startStep)
  if (startIndex <= 0) return []
  return flowStepOptions.value.slice(0, startIndex).map((step) => step.name)
})
const canChooseFlowStartStep = computed(() => !sourceContext.value)
const selectedFlowSteps = computed(() => {
  const start = flowStartIndex.value
  if (start < 0) return []
  const end = Math.max(start, flowEndIndex.value)
  return flowStepsBetween(
    flowStepNames.value,
    flowStepNames.value[start],
    flowStepNames.value[end],
  )
})
const flowScopeSteps = computed(() =>
  flowStepOptions.value.map((step) => ({
    ...step,
    startDisabled: isFlowStepStartDisabled(step.name),
    locked: isFlowStepLocked(step.name),
    beforeStart: isFlowStepBeforeStart(step.name),
    runnable: isFlowStepRunnable(step.name),
    defaultSkipped: defaultSkippedFlowStepNames.value.has(step.name),
    skippable: skippableFlowStepNames.value.has(step.name),
  })),
)
const flowStepsBeforeStart = computed<ReadonlySet<string>>(() => {
  const start = flowStartIndex.value
  if (start <= 0) return NO_FLOW_STEP_NAMES
  return new Set(flowStepOptions.value.slice(0, start).map((step) => step.name))
})
// Steps ECC will actually run for this range: the default skip policy still
// applies (GUI submits no skip_steps), so default-skipped steps are in the
// range but never execute.
const runnableFlowSteps = computed(() =>
  selectedFlowSteps.value.filter((name) => !defaultSkippedFlowStepNames.value.has(name)),
)
const startsFromSynthesis = computed(() =>
  sameFlowStepName(flowStartStep.value, 'synthesis'),
)
const startsFromPreFloorplan = computed(() => isNetlistOnlyFlowEntry(flowStartStep.value))
const hasSelectedPdkConfig = computed(
  () =>
    isPdkEligible(selectedPdk.value) &&
    config.value.pdk.trim() !== '' &&
    config.value.pdk_root.trim() !== '',
)

const designInputTypes = computed<DesignInputType[]>(() => {
  if (startsFromSynthesis.value) {
    return [
      {
        key: 'sdc',
        label: 'SDC',
        required: false,
        description: t('optionalTimingConstraints'),
      },
    ]
  }

  if (startsFromPreFloorplan.value) {
    return [
      {
        key: 'verilog',
        label: 'Verilog',
        required: true,
        description: t('floorplanNetlistInput'),
      },
      {
        key: 'sdc',
        label: 'SDC',
        required: false,
        description: t('optionalTimingConstraints'),
      },
    ]
  }

  return [
    {
      key: 'def',
      label: 'DEF',
      required: true,
      description: t('postSynthesisDefInput'),
    },
    {
      key: 'verilog',
      label: 'Verilog',
      required: true,
      description: t('synthesizedVerilogInput'),
    },
    {
      key: 'sdc',
      label: 'SDC',
      required: false,
      description: t('optionalTimingConstraints'),
    },
  ]
})

const activeDesignInput = computed(() =>
  designInputTypes.value.find((item) => item.key === activeDesignInputType.value),
)
const activePdkStep = computed(() =>
  pdkWizardSteps.value.find((item) => item.key === activePdkWizardStep.value),
)
const pdkOptions = computed(() => importedPdks.value)
const autoSelectedPdkId = ref('')
const selectedPdk = computed(() =>
  pdkOptions.value.find((pdk) => pdk.id === selectedPdkId.value),
)
const defaultConfigAvailable = computed(
  () => selectedPdk.value?.readiness === 'ready' && selectedPdk.value.supportsEccDefaults,
)
const defaultConfigUnavailableReason = computed(() => {
  if (!selectedPdk.value) return t('selectPdkFirst')
  if (selectedPdk.value.readiness === 'missing') return t('pdkPathUnavailable')
  if (selectedPdk.value.readiness === 'invalid') {
    return selectedPdk.value.description || t('pdkValidationFailed')
  }
  if (!isPdkEligible(selectedPdk.value)) return t('pdkNotValidated')
  if (!selectedPdk.value.supportsEccDefaults) return t('eccDefaultPdkLayout')
  return ''
})
const manualPdkDetectedFiles = ref<PdkDetectedFiles | null>(null)
/** External PDK directories (macro LEF/lib pools) declared for this project. */
const externalPdkPaths = ref<string[]>([
  ...(props.initialConfig?.pdk_external_paths ?? []),
])
/** Scan cache per external path; a missing entry means "not scanned yet". */
const externalPdkScans = ref<Map<string, PdkDetectedFiles | null>>(new Map())
/** Manual PDK override recorded in ecc.toml, used to pre-fill manual mode. */
const projectEccPdkOverrides = ref<EccPdkOverrides | null>(null)
const projectEccPdkConfig = ref<ProjectEccPdkConfigReadResult | null>(null)
const canonicalProjectPdkRoot = ref('')
const projectEccPdkError = ref('')
const isLoadingProjectEccPdk = ref(false)
let projectEccPdkLoadGeneration = 0
let manualPdkEdited = false
let externalPdkPathsEdited = false
const loadedEccPdkProjectRoot = ref('')
const needsProjectEccPdkConfig = computed(
  () =>
    !standaloneWorkspace.value &&
    projectContext.value.mode === 'select' &&
    loadedEccPdkProjectRoot.value !== projectContext.value.project_root,
)
const userSelectedPdkOverride = ref(false)
const isImportingDeclaredPdk = ref(false)
const declaredProjectPdkRoot = computed(() => {
  const declared = projectEccPdkConfig.value
  if (!declared?.exists || !declared.pdkRoot) return ''
  return (
    canonicalProjectPdkRoot.value ||
    resolveProjectRelativePath(projectContext.value.project_root, declared.pdkRoot)
  )
})
const declaredProjectPdkDiffers = computed(() => {
  const declared = projectEccPdkConfig.value
  if (!declared?.exists || (!declared.pdkName && !declared.pdkRoot)) return false
  const selected = selectedPdk.value
  if (!selected || !isPdkEligible(selected)) return true
  return Boolean(
    (declared.pdkName &&
      declared.pdkName.toLowerCase() !== selected.pdkId.toLowerCase()) ||
    (declared.pdkRoot && declaredProjectPdkRoot.value !== normalizePath(selected.path)),
  )
})
const canOverrideDeclaredProjectPdk = computed(
  () => !isReconfiguringWorkspace.value && !sourceContext.value,
)
const isOverridingDeclaredProjectPdk = computed(
  () =>
    canOverrideDeclaredProjectPdk.value &&
    userSelectedPdkOverride.value &&
    isPdkEligible(selectedPdk.value) &&
    declaredProjectPdkDiffers.value,
)
const projectPdkMismatch = computed(
  () => declaredProjectPdkDiffers.value && !isOverridingDeclaredProjectPdk.value,
)
const displayedPdkName = computed(
  () =>
    (!isOverridingDeclaredProjectPdk.value && projectEccPdkConfig.value?.pdkName) ||
    selectedPdk.value?.pdkId,
)
const displayedPdkRoot = computed(
  () =>
    (!isOverridingDeclaredProjectPdk.value && projectEccPdkConfig.value?.pdkRoot) ||
    getCurrentPdkRoot(),
)
const applicablePdkOverrides = computed(() =>
  declaredProjectPdkDiffers.value ? null : projectEccPdkOverrides.value,
)
const effectiveDefaultPdkResources = computed<Record<PdkResourceKey, string[]>>(() => {
  const defaults = selectedPdk.value?.defaultResources
  if (
    !defaults ||
    projectPdkMismatch.value ||
    isLoadingProjectEccPdk.value ||
    projectEccPdkError.value
  ) {
    return { tech_lef: [], cell_lef: [], liberty: [] }
  }
  const overrides = applicablePdkOverrides.value
  const root = projectEccPdkConfig.value?.pdkRoot || getCurrentPdkRoot()
  const resolve = (file: string) => resolvePdkFileIn(file, root)
  return {
    tech_lef:
      overrides?.tech !== undefined ? [resolve(overrides.tech)] : [defaults.techLef],
    cell_lef:
      overrides?.lefs !== undefined
        ? overrides.lefs.map(resolve)
        : [...defaults.cellLefs],
    liberty:
      overrides?.libs !== undefined ? overrides.libs.map(resolve) : [...defaults.liberty],
  }
})
const hasProjectPdkResourceOverrides = computed(() => {
  const overrides = applicablePdkOverrides.value
  return Boolean(
    overrides &&
    (overrides.tech !== undefined ||
      overrides.lefs !== undefined ||
      overrides.libs !== undefined),
  )
})
const displayedPdkSelections = computed(() =>
  pdkConfigMode.value === 'default'
    ? effectiveDefaultPdkResources.value
    : pdkSelections.value,
)
const selectedPdkResourceCount = computed(() =>
  Object.values(displayedPdkSelections.value).reduce(
    (count, files) => count + files.length,
    0,
  ),
)
const currentPdkDetectedFiles = computed<PdkDetectedFiles>(
  () =>
    manualPdkDetectedFiles.value ??
    selectedPdk.value?.detectedFiles ?? { directories: [], files: [] },
)
const activeManualPdkSelections = computed(
  () => displayedPdkSelections.value[activePdkWizardStep.value] ?? [],
)

interface PdkScanSource {
  label: string
  root: string
  detected: PdkDetectedFiles | null
}

/** Candidate pool = the selected PDK root plus every external macro path. */
const pdkScanSources = computed<PdkScanSource[]>(() => [
  {
    label: t('pdkRootGroup'),
    root: getCurrentPdkRoot(),
    detected: currentPdkDetectedFiles.value,
  },
  ...externalPdkPaths.value.map((path) => ({
    label: getFileName(path) || path,
    root: path,
    detected: externalPdkScans.value.get(path) ?? null,
  })),
])

const detectedPdkFiles = computed<Record<PdkResourceKey, string[]>>(() => {
  const resolvedFiles: string[] = []
  const seen = new Set<string>()
  for (const source of pdkScanSources.value) {
    if (!source.detected || !source.root) continue
    for (const file of source.detected.files) {
      const absolute = resolvePdkFileIn(file, source.root)
      if (seen.has(absolute)) continue
      seen.add(absolute)
      resolvedFiles.push(absolute)
    }
  }
  const lefFiles = resolvedFiles.filter((file) => hasExtension(file, ['lef']))
  const techLefFiles = lefFiles.filter((file) => isTechLefFile(file))
  return {
    tech_lef: techLefFiles.length > 0 ? techLefFiles : lefFiles,
    cell_lef: lefFiles.filter((file) => !techLefFiles.includes(file)),
    liberty: resolvedFiles.filter((file) => hasExtension(file, ['lib', 'liberty'])),
  }
})

/** Files per source for the resource picker, keyed like detectedPdkFiles. */
const pdkPickerSources = computed(() => {
  const classify = (files: string[]) => {
    const lefFiles = files.filter((file) => hasExtension(file, ['lef']))
    const techLefFiles = lefFiles.filter((file) => isTechLefFile(file))
    return {
      tech_lef: techLefFiles.length > 0 ? techLefFiles : lefFiles,
      cell_lef: lefFiles.filter((file) => !techLefFiles.includes(file)),
      liberty: files.filter((file) => hasExtension(file, ['lib', 'liberty'])),
    }
  }
  return pdkScanSources.value
    .filter((source) => source.root)
    .map((source) => {
      const files = (source.detected?.files ?? []).map((file) =>
        resolvePdkFileIn(file, source.root),
      )
      return {
        label: source.label,
        rootPath: source.root,
        classified: classify(files),
        unavailable:
          !source.detected &&
          externalPdkPaths.value.includes(source.root) &&
          externalPdkScans.value.has(source.root),
      }
    })
})
const pdkRequirementItems = computed(() => [
  { label: t('pdkSelected'), ready: Boolean(selectedPdk.value) },
  { label: t('pdkEligible'), ready: isPdkEligible(selectedPdk.value) },
  {
    label:
      pdkConfigMode.value === 'default'
        ? t('eccDefaultLayout')
        : t('manualPdkResourcesSelected'),
    ready:
      pdkConfigMode.value === 'default'
        ? defaultConfigAvailable.value
        : pdkWizardSteps.value.every((step) => pdkSelections.value[step.key].length > 0),
  },
])

const mpcTemplatePending = ref(false)
const mpcTemplateRestoreError = ref('')
const projectAndInputsReady = computed(
  () =>
    (standaloneWorkspace.value ||
      (projectContext.value.project_root.trim() !== '' &&
        projectContext.value.project_name.trim() !== '' &&
        !projectNameError.value &&
        !selectedProjectIsFrontend.value)) &&
    !isLoadingProjectManifest.value &&
    !templateBusy.value &&
    !mpcTemplatePending.value &&
    !mpcTemplateRestoreError.value &&
    !projectManifestError.value &&
    workspaceName.value.trim() !== '' &&
    workspaceLocation.value.trim() !== '' &&
    !workspaceNameError.value &&
    !workspaceLocationError.value &&
    (!startsFromSynthesis.value || rtlImportReady()),
)

const pdkReady = computed(() => {
  if (
    !hasSelectedPdkConfig.value ||
    projectPdkMismatch.value ||
    needsProjectEccPdkConfig.value ||
    isLoadingProjectEccPdk.value ||
    projectEccPdkError.value
  )
    return false
  if (pdkConfigMode.value === 'default') {
    return selectedPdk.value?.defaultResources
      ? pdkWizardSteps.value.every(
          (step) => effectiveDefaultPdkResources.value[step.key].length > 0,
        )
      : defaultConfigAvailable.value
  }
  return pdkWizardSteps.value.every((step) => pdkSelections.value[step.key].length > 0)
})

const designAndPdkReady = computed(
  () => designFilesReady() && pdkReady.value && specReady(),
)
const readyToCreate = computed(() =>
  wizardCanProceed(
    3,
    projectAndInputsReady.value,
    designAndPdkReady.value,
    runnableFlowSteps.value.length,
  ),
)
const canProceed = computed(() =>
  wizardCanProceed(
    currentStep.value,
    projectAndInputsReady.value,
    designAndPdkReady.value,
    runnableFlowSteps.value.length,
  ),
)
const utilizationHint = computed(() =>
  workspaceUtilizationHint(
    dieAreaMode.value,
    Number(config.value.parameters.utilization),
    Number(config.value.parameters.die_width),
    Number(config.value.parameters.die_height),
  ),
)
const effectiveTopModule = computed(() => {
  const { top_module: top, design } = config.value.parameters
  return startsFromSynthesis.value ? String(top ?? '') : firstString(top, design)
})
const creationSummary = computed(() =>
  buildWizardSummary(
    {
      project: projectContext.value.project_name,
      workspace: workspaceName.value,
      source: !startsFromSynthesis.value
        ? { kind: 'netlist', path: config.value.origin_verilog }
        : designSourceSummary.value?.filelistPath
          ? { kind: 'filelist' }
          : { kind: 'rtl', count: designSourceSummary.value?.rtlPaths.length ?? 0 },
      topModule: effectiveTopModule.value,
      clock: String(config.value.parameters.clock ?? ''),
      frequencyMhz:
        Number(config.value.parameters.frequency_max) > 0
          ? Number(config.value.parameters.frequency_max)
          : '',
      pdk: selectedPdk.value?.name || config.value.pdk,
      start: stepTitleFor(flowStartStep.value),
      end: stepTitleFor(flowEndStep.value),
    },
    t,
  ),
)

const pdkBlockedReason = computed(() => {
  if (currentStep.value !== 2 || pdkReady.value) return ''
  if (projectEccPdkError.value) return projectEccPdkError.value
  if (isLoadingProjectEccPdk.value || needsProjectEccPdkConfig.value)
    return t('loadingProjectPdk')
  if (projectPdkMismatch.value) {
    return canOverrideDeclaredProjectPdk.value
      ? t('overrideOrImportEccPdk')
      : t('importEccPdkToContinue')
  }
  if (!selectedPdk.value) return t('requirePdkSelection')
  if (!isPdkEligible(selectedPdk.value)) {
    return pdkValidationMessage(selectedPdk.value)
  }
  if (pdkConfigMode.value === 'manual') {
    const missing = pdkWizardSteps.value
      .filter((step) => pdkSelections.value[step.key].length === 0)
      .map((step) => step.title)
    return t('selectRequiredPdkFiles', { kinds: missing.join(', ') })
  }
  return t('completePdkConfig')
})

watch(
  projectContext,
  () => {
    syncNewProjectRoot()
    projectContext.value.project_json_path = projectContext.value.project_root
      ? joinPath(projectContext.value.project_root, 'project.json')
      : ''
    syncWorkspaceConfig()
  },
  { deep: true },
)

watch(managedWorkspaceRoot, syncManagedWorkspaceDirectory, { immediate: true })

watch(projectParentPath, syncNewProjectRoot)

watch(
  () => projectContext.value.project_name,
  (name) => {
    if (!designNameTouched.value) config.value.parameters.design = name
  },
)
watch(workspaceName, syncWorkspaceConfig)

// The ECC-discovered step list arrives asynchronously; keep the selected
// boundaries inside whichever list is currently active.
watch(flowStepOptions, (options) => {
  const names = options.map((step) => step.name)
  if (names.length === 0) return
  if (!names.includes(flowStartStep.value)) {
    const firstAvailable = names.find(
      (name) => !FLOW_START_DISABLED_STEPS.has(name) && !isFlowStepLocked(name),
    )
    if (firstAvailable) flowStartStep.value = firstAvailable
  }
  if (!names.includes(flowEndStep.value)) {
    flowEndStep.value = names[names.length - 1]
  }
  if (flowStartIndex.value >= 0 && flowEndIndex.value < flowStartIndex.value) {
    flowEndStep.value = flowStartStep.value
  }
  syncWorkspaceConfig()
})

watch([flowStartStep, flowEndStep], () => {
  if (flowStartIndex.value >= 0 && flowEndIndex.value < flowStartIndex.value) {
    flowEndStep.value = flowStartStep.value
  }
  if (!designInputTypes.value.some((item) => item.key === activeDesignInputType.value)) {
    activeDesignInputType.value = designInputTypes.value[0]?.key ?? 'sdc'
  }
  if (startsFromSynthesis.value) {
    config.value.origin_def = ''
    config.value.origin_verilog = ''
  } else {
    if (startsFromPreFloorplan.value) {
      config.value.origin_def = ''
    }
  }
  syncWorkspaceConfig()
  void refreshWorkspaceCreationModel()
})

watch(dieAreaMode, (mode) => {
  config.value.parameters.die_area_mode = mode
  syncWorkspaceConfig()
})

watch(pdkConfigMode, (mode) => {
  if (mode === 'manual') applyEccPdkOverridesToSelections()
  syncWorkspaceConfig()
  void refreshWorkspaceCreationModel()
})
watch(selectedPdk, (selected) => {
  if (selected && !defaultConfigAvailable.value && pdkConfigMode.value === 'default')
    pdkConfigMode.value = 'manual'
})
watch(pdkSelections, syncWorkspaceConfig, { deep: true })
watch([stepSubprocess, supportsWorkspaceExecution], syncWorkspaceConfig)

function validateName(name: string, label: string) {
  if (!name) return ''
  if (HAS_SPACE_RE.test(name)) return t('nameContainsSpaces', { name: label })
  if (CHINESE_CHAR_RE.test(name)) return t('nameContainsChinese', { name: label })
  return ''
}

function joinPath(...parts: Array<string | undefined | null>) {
  const cleaned = parts.map((part) => (part || '').trim()).filter(Boolean)
  if (cleaned.length === 0) return ''
  const [first, ...rest] = cleaned
  return [
    first.replace(/\/+$/, ''),
    ...rest.map((part) => part.replace(/^\/+|\/+$/g, '')),
  ]
    .filter(Boolean)
    .join('/')
}

function getFileName(path: string) {
  return path.split(/[\\/]/).filter(Boolean).pop() || path
}

function displayPdkResourceName(path: string): string {
  return getFileName(path)
}

function uniquePaths(paths: string[]) {
  return [...new Set(paths.filter(Boolean))]
}

function hasExtension(path: string, extensions: string[]) {
  const lower = path.toLowerCase()
  return extensions.some((extension) => lower.endsWith(`.${extension.toLowerCase()}`))
}

function isTechLefFile(path: string) {
  const lower = path.replace(/\\/g, '/').toLowerCase()
  return (
    lower.includes('/prtech/') ||
    lower.includes('/techlef/') ||
    lower.includes('/tech_lef/') ||
    lower.includes('/tlef/') ||
    /(^|[/\\])(tech|technology|tlef|.*tech.*)\.lef$/i.test(path) ||
    /tech/i.test(getFileName(path))
  )
}

function resolvePdkFileIn(file: string, root: string) {
  if (file.startsWith('/') || /^[A-Za-z]:[\\/]/.test(file)) return file
  return root ? joinPath(root, file) : file
}

function getCurrentPdkRoot() {
  return selectedPdk.value?.path || config.value.pdk_root || ''
}

async function loadProjectHistoryEntries() {
  isLoadingProjectHistory.value = true
  projectHistoryError.value = ''
  try {
    projectHistory.value = await loadProjectHistory()
  } catch (error) {
    console.warn('Failed to load project history for New Workspace wizard.', error)
    projectHistoryError.value = t('recentProjectsUnavailable')
  } finally {
    isLoadingProjectHistory.value = false
  }
}

async function applyProjectDefaultsForProject(projectRoot: string) {
  const loadGeneration = ++projectManifestLoadGeneration
  selectedProjectIsFrontend.value = false
  projectMpc.value = null
  projectPresetParameters.value = {}
  projectManifestError.value = ''
  loadedProjectManifest.value = null
  loadedProjectManifestRoot.value = ''
  isLoadingProjectManifest.value = true

  let manifest: ProjectManifest | null = null
  try {
    manifest = await readProjectManifestForProject(projectRoot)
    if (
      manifest &&
      projectContext.value.mode === 'select' &&
      manifest.project_type !== 'frontend'
    ) {
      const defaults = await readProjectDesignDefaults(projectRoot)
      const base = manifest.base_design
      const top = firstString(defaults.top, base.top_module)
      const rtl = stringArray(defaults.rtl)
      manifest = {
        ...manifest,
        base_design: {
          ...base,
          parameters: { ...base.parameters, ...defaults.flowOverrides },
          ...(top ? { top_module: top } : {}),
          ...(rtl.length && !base.rtl_list?.length ? { rtl_list: rtl } : {}),
        },
      }
    }
  } catch (error) {
    if (loadGeneration !== projectManifestLoadGeneration) return
    console.warn('Failed to read project manifest for New Workspace defaults.', error)
    projectManifestError.value = t('workspaceProjectManifestError')
    loadedProjectManifestRoot.value = normalizePath(projectRoot)
    isLoadingProjectManifest.value = false
    syncWorkspaceConfig()
    return
  }
  if (loadGeneration !== projectManifestLoadGeneration) return

  if (!lockWorkspaceDirectory.value && !workspaceNameTouched.value) {
    workspaceName.value = nextWorkspaceNameForProject(manifest)
  }
  if (manifest?.project_type === 'frontend') {
    selectedProjectIsFrontend.value = true
    loadedProjectManifest.value = manifest
    loadedProjectManifestRoot.value = normalizePath(projectRoot)
    isLoadingProjectManifest.value = false
    const initialConfig =
      initialProjectRoot(props.initialConfig) === normalizePath(projectRoot)
        ? props.initialConfig
        : undefined
    emit('select-frontend-project', {
      ...initialConfig,
      designTool: 'frontend',
      directory: workspaceLocation.value,
      parameters: {
        ...initialConfig?.parameters,
        design: initialConfig?.parameters?.design || manifest.design_name,
      },
      project_context: {
        mode: 'select',
        project_id: manifest.project_id,
        project_name: manifest.name,
        project_root: projectRoot,
        project_json_path: joinPath(projectRoot, 'project.json'),
      },
    })
    return
  }
  if (manifest) {
    await applyProjectManifestDefaults(manifest)
    if (loadGeneration !== projectManifestLoadGeneration) return
  }
  loadedProjectManifest.value = manifest
  loadedProjectManifestRoot.value = normalizePath(projectRoot)
  projectMpc.value = manifest?.mpc ?? null
  projectPresetParameters.value = isRecord(manifest?.base_design.parameters)
    ? { ...manifest.base_design.parameters }
    : {}
  isLoadingProjectManifest.value = false
  void refreshWorkspaceCreationModel()
  syncWorkspaceConfig()
}

async function applyProjectManifestDefaults(manifest: ProjectManifest) {
  projectContext.value.project_id = manifest.project_id
  projectDesignName.value =
    (lockWorkspaceDirectory.value && props.initialConfig?.parameters?.design) ||
    manifest.design_name
  config.value.parameters.design = projectDesignName.value
  designNameTouched.value = true
  const baseDesign = manifest.base_design
  const baseDesignRecord = baseDesign as ProjectManifest['base_design'] &
    Record<string, unknown>
  const parameters = isRecord(baseDesign.parameters) ? baseDesign.parameters : {}

  applyProjectFlowDefaults(baseDesignRecord, parameters)

  if (baseDesign.pdk && !hasInitialConfigValue('pdk')) {
    config.value.pdk = baseDesign.pdk
    selectedPdkId.value = baseDesign.pdk
  }
  if (baseDesign.pdk_root && !hasInitialConfigValue('pdk_root')) {
    config.value.pdk_root = baseDesign.pdk_root
  }
  if (baseDesign.pdk_requirement && !hasInitialConfigValue('pdk_requirement')) {
    config.value.pdk_requirement = baseDesign.pdk_requirement
  }

  await applyProjectDesignFileDefaults(baseDesignRecord, parameters)
  applyProjectPdkResourceDefaults(baseDesignRecord)
  applyProjectParameterDefaults(manifest, parameters)
}

function applyProjectFlowDefaults(
  baseDesign: Record<string, unknown>,
  parameters: Record<string, unknown>,
) {
  if (props.initialConfig?.flow_config || props.initialConfig?.source_context) return

  const nextStart = firstString(parameters.start_step, baseDesign.start_step)
  const nextEnd = firstString(parameters.end_step, baseDesign.end_step)
  if (nextStart) {
    flowStartStep.value = normalizeFlowStartStep(nextStart, flowStartStep.value)
  }
  if (nextEnd) {
    flowEndStep.value = normalizeFlowStepName(nextEnd, flowEndStep.value)
  }
  if (nextStart || nextEnd) flowScope.value = 'custom'
  activeDesignInputType.value = initialDesignInputType(flowStartStep.value)
}

async function projectPathExists(path: string): Promise<boolean> {
  try {
    return Boolean(await getDesktopApi().workspace.pathExists(path))
  } catch {
    return false
  }
}

async function applyProjectDesignFileDefaults(
  baseDesign: ProjectManifest['base_design'] & Record<string, unknown>,
  parameters: Record<string, unknown>,
) {
  const projectRoot = projectContext.value.project_root
  const projectFilelist = firstString(baseDesign.filelist, parameters.filelist)
  const projectRtl = Array.isArray(baseDesign.rtl_list)
    ? uniquePaths(
        baseDesign.rtl_list.map((path) => resolveProjectRelativePath(projectRoot, path)),
      )
    : []
  const resolvedFilelist = projectFilelist
    ? resolveProjectRelativePath(projectRoot, projectFilelist)
    : ''
  // `ecc init` scaffolds a placeholder rtl_list entry (rtl/<design>.v) that
  // does not exist on disk; only sources really present count as an
  // imported, reusable design source.
  const filelistUsable = resolvedFilelist
    ? await projectPathExists(resolvedFilelist)
    : false
  let anyRtlUsable = false
  for (const path of projectRtl) {
    if (await projectPathExists(path)) {
      anyRtlUsable = true
      break
    }
  }
  importedDesignSource.value =
    (filelistUsable || anyRtlUsable) && (resolvedFilelist || projectRtl.length)
      ? { rtlList: projectRtl, filelist: resolvedFilelist }
      : null

  if (startsFromSynthesis.value) {
    // The project's imported design RTL is reused by default; a preseeded
    // pending selection is cleared unless this wizard reconfigures a locked
    // workspace or the user already changed the selection.
    const selectionUntouched =
      config.value.rtl_list.length === initialRtlFiles.length &&
      initialRtlFiles.every((path) => config.value.rtl_list.includes(path)) &&
      filelistPath.value === initialFilelistPath
    if (
      importedDesignSource.value &&
      selectionUntouched &&
      !isReconfiguringWorkspace.value
    ) {
      config.value.rtl_list = []
      filelistPath.value = ''
    }
  }

  const projectSdc = firstString(baseDesign.sdc, parameters.sdc)
  if (projectSdc && !sdcPath.value && !hasInitialConfigValue('sdc')) {
    sdcPath.value = resolveProjectRelativePath(projectRoot, projectSdc)
  }

  if (
    !startsFromSynthesis.value &&
    !config.value.origin_verilog &&
    baseDesign.origin_verilog &&
    !hasInitialConfigValue('origin_verilog')
  ) {
    config.value.origin_verilog = baseDesign.origin_verilog
  }
  if (
    !startsFromSynthesis.value &&
    !startsFromPreFloorplan.value &&
    !config.value.origin_def &&
    baseDesign.origin_def &&
    !hasInitialConfigValue('origin_def')
  ) {
    config.value.origin_def = baseDesign.origin_def
  }
}

function applyProjectPdkResourceDefaults(baseDesign: Record<string, unknown>) {
  const manualConfig = config.value.pdk_requirement?.manualConfig
  if (manualConfig && !hasInitialConfigValue('pdk_config')) {
    pdkConfigMode.value = 'manual'
    pdkSelections.value = {
      tech_lef: [manualConfig.techLef],
      cell_lef: [...manualConfig.cellLefs],
      liberty: [...manualConfig.liberty],
    }
    return
  }
  const projectPdkConfig = baseDesign.pdk_config
  if (!isRecord(projectPdkConfig) || hasInitialConfigValue('pdk_config')) return

  const mode = firstString(baseDesign.pdk_config_mode, projectPdkConfig.mode)
  if (mode === 'manual' || mode === 'default') {
    pdkConfigMode.value = mode
  }
  pdkSelections.value = {
    tech_lef: stringArray(projectPdkConfig.tech_lef),
    cell_lef: stringArray(projectPdkConfig.cell_lef),
    liberty: stringArray(projectPdkConfig.liberty),
  }
}

function applyProjectParameterDefaults(
  manifest: ProjectManifest,
  parameters: Record<string, unknown>,
) {
  const manifestTop = firstString(
    parameters.top_module,
    parameters.Top,
    parameters['Top Module'],
    manifest.base_design.top_module,
  )
  projectManifestTopModule.value = manifestTop
  setStringParameterDefault('top_module', manifestTop)
  setStringParameterDefault(
    'clock',
    firstString(parameters.clock, parameters.Clock, manifest.base_design.clock),
  )
  setStringParameterDefault('design', manifest.design_name)

  setNumberParameterDefault(
    'frequency_max',
    firstNumber(parameters.frequency_max, parameters['Frequency max [MHz]']),
  )
  setNumberParameterDefault(
    'max_fanout',
    firstNumber(parameters.max_fanout, parameters['Max Fanout']),
  )
  const snapshot = geometrySnapshotValue(parameters)
  if (snapshot !== null && initialGeometrySnapshot(props.initialConfig) === null) {
    config.value.parameters.geometry_snapshot = snapshot
  }
  const flowDefaults: Record<string, unknown> = WORKSPACE_FLOW_DEFAULTS
  for (const [key, value] of Object.entries(workspaceFlowOverrides(parameters))) {
    if (
      !(key in initialFlowOverrides) &&
      config.value.parameters[key] === flowDefaults[key]
    ) {
      config.value.parameters[key] = value
    }
  }
  setBooleanParameterDefault(
    'manual_macro_placement',
    firstBoolean(
      parameters.manual_macro_placement,
      parameters['macro.manual_placement'],
      isRecord(parameters.macro) ? parameters.macro.manual_placement : undefined,
    ),
  )
  setNumberParameterDefault(
    'die_width',
    firstNumber(parameters.die_width, parameters['Die Width']),
  )
  setNumberParameterDefault(
    'die_height',
    firstNumber(parameters.die_height, parameters['Die Height']),
  )
  setNumberParameterDefault(
    'utilization',
    firstNumber(
      parameters.utilization,
      parameters.utilitization,
      parameters.core_utilization,
      parameters['Core Utilization'],
    ),
  )
  setNumberParameterDefault('margin', firstNumber(parameters.margin, parameters.Margin))

  const projectDieAreaMode = firstString(parameters.die_area_mode)
  if (
    (projectDieAreaMode === 'width_height' ||
      projectDieAreaMode === 'utilization_margin' ||
      projectDieAreaMode === 'utilitization_margin') &&
    !hasInitialParameterValue('die_area_mode')
  ) {
    dieAreaMode.value = normalizeDieAreaMode(projectDieAreaMode)
  }
}

function setStringParameterDefault(key: string, value: unknown) {
  const nextValue = firstString(value)
  if (!nextValue || hasInitialParameterValue(key)) return

  if (key === 'design') {
    if (!designNameTouched.value) {
      config.value.parameters.design = nextValue
      designNameTouched.value = true
    }
    return
  }

  const currentValue = String(config.value.parameters[key] ?? '').trim()
  if (key === 'clock' ? !clockNameEdited.value : !currentValue) {
    config.value.parameters[key] = nextValue
  }
}

function setNumberParameterDefault(key: string, value: unknown) {
  const nextValue = firstNumber(value)
  if (nextValue === null || hasInitialParameterValue(key)) return

  const currentValue = config.value.parameters[key]
  const defaultValue = SYSTEM_PARAMETER_DEFAULTS[key]
  if (
    currentValue === undefined ||
    currentValue === '' ||
    Number(currentValue) === defaultValue
  ) {
    config.value.parameters[key] = nextValue
  }
}

function setBooleanParameterDefault(key: string, value: unknown) {
  if (typeof value !== 'boolean' || hasInitialParameterValue(key)) return
  if (config.value.parameters[key] === false) {
    config.value.parameters[key] = value
  }
}

function hasInitialConfigValue(key: keyof NonNullable<WorkspaceConfig['source_config']>) {
  return (
    props.initialConfig?.[key] !== undefined ||
    props.initialConfig?.source_config?.[key] !== undefined
  )
}

function hasInitialParameterValue(key: string) {
  return (
    props.initialConfig?.parameters?.[key] !== undefined ||
    props.initialConfig?.source_config?.parameters?.[key] !== undefined
  )
}

function firstString(...values: unknown[]) {
  for (const value of values) {
    if (typeof value === 'string' && value.trim()) return value.trim()
    if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  }
  return ''
}

function firstNumber(...values: unknown[]) {
  for (const value of values) {
    if (typeof value === 'number' && Number.isFinite(value)) return value
    if (typeof value === 'string' && value.trim() !== '') {
      const parsed = Number(value)
      if (Number.isFinite(parsed)) return parsed
    }
  }
  return null
}

function firstBoolean(...values: unknown[]) {
  for (const value of values) {
    if (typeof value === 'boolean') return value
  }
  return null
}

function stringArray(value: unknown) {
  return Array.isArray(value)
    ? value.filter(
        (item): item is string => typeof item === 'string' && item.trim() !== '',
      )
    : []
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function syncNewProjectRoot() {
  const context = projectContext.value
  if (context.mode !== 'create') return
  context.project_root =
    scaffoldedProjectRoot.value ||
    (projectParentPath.value && context.project_name.trim()
      ? joinPath(projectParentPath.value, context.project_name)
      : '')
}

function setProjectMode(mode: ProjectMode) {
  if (
    lockProjectContext.value ||
    templateBusy.value ||
    projectContext.value.mode === mode
  )
    return
  projectContext.value.mode = mode
  if (mode === 'create') {
    projectManifestLoadGeneration += 1
    selectedProjectIsFrontend.value = false
    projectMpc.value = initialMpc
    projectManifestTopModule.value = ''
    projectDesignName.value = ''
    importedDesignSource.value = null
    projectPresetParameters.value = {}
    projectManifestError.value = ''
    loadedProjectManifest.value = null
    loadedProjectManifestRoot.value = ''
    isLoadingProjectManifest.value = false
    delete projectContext.value.project_id
    if (!hasInitialConfigValue('pdk_requirement')) {
      if (selectedPdk.value)
        config.value.pdk_requirement = requirementForPdk(selectedPdk.value)
      else delete config.value.pdk_requirement
    }
    syncNewProjectRoot()
    syncWorkspaceConfig()
    void refreshWorkspaceCreationModel()
  }
  if (mode === 'select') {
    projectMpc.value = null
    config.value.mpc = null
    void applyProjectDefaultsForProject(projectContext.value.project_root)
  }
}

function reportWizardError(error: unknown) {
  showToast({
    severity: 'error',
    summary: t('error'),
    detail: error instanceof Error ? error.message : String(error),
  })
}

async function selectProjectFromHistory(project: Project) {
  if (lockProjectContext.value) return
  const projectRoot = normalizePath(project.path)
  projectContext.value.mode = 'select'
  projectContext.value.project_root = projectRoot
  projectContext.value.project_name = project.name || getFileName(projectRoot)
  projectContext.value.project_json_path = joinPath(projectRoot, 'project.json')
  await applyProjectDefaultsForProject(projectRoot)
}

async function selectProjectRoot() {
  if (lockProjectContext.value) return
  const result = await browseProjectDirectory('pickProjectRoot')
  if (!result) return
  const projectRoot = normalizePath(result)
  projectContext.value.mode = 'select'
  projectContext.value.project_root = projectRoot
  projectContext.value.project_name = getFileName(projectRoot)
  projectContext.value.project_json_path = joinPath(projectRoot, 'project.json')
  await applyProjectDefaultsForProject(projectRoot)
}

async function selectProjectParentPath() {
  if (lockProjectContext.value || templateBusy.value) return
  const result = await browseProjectDirectory('pickProjectParent')
  if (!result) return
  scaffoldedProjectRoot.value = ''
  appliedTemplateId.value = undefined
  templateError.value = ''
  projectParentPath.value = result
  syncNewProjectRoot()
}

async function browseProjectDirectory(
  title: 'pickProjectRoot' | 'pickProjectParent' | 'pickExternalPdk',
) {
  try {
    return await getDesktopApi().dialog.pickDirectory({ title: t(title) })
  } catch (error) {
    reportWizardError(error)
    return null
  }
}

async function useDesignTemplate(id: DesignTemplateId) {
  if (!canScaffoldTemplate.value || templateBusy.value) return
  templateBusy.value = true
  templateError.value = ''
  try {
    const context = projectContext.value
    const targetDir =
      context.project_root || (await browseProjectDirectory('pickProjectRoot'))
    if (!targetDir || !canScaffoldTemplate.value) return
    const result = await studioSourcesApi.scaffoldTemplate(targetDir, id)
    if (!canScaffoldTemplate.value) return

    scaffoldedProjectRoot.value = normalizePath(result.targetDir)
    projectParentPath.value = parentPath(scaffoldedProjectRoot.value)
    if (!context.project_name.trim()) context.project_name = result.projectName
    syncNewProjectRoot()
    config.value.parameters.top_module = result.topModule
    config.value.parameters.frequency_max = result.frequencyMhz
    sdcPath.value = result.sdcFile
    onPendingRtlChange({ verilog: result.rtlFiles, filelist: '' })
    appliedTemplateId.value = result.templateId
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    templateError.value = t('designTemplateFailed', { message })
  } finally {
    templateBusy.value = false
  }
}

function isFlowStepSelected(stepName: FlowStepName) {
  return selectedFlowSteps.value.includes(stepName)
}

function isFlowStepRunnable(stepName: FlowStepName) {
  return isFlowStepSelected(stepName) && !defaultSkippedFlowStepNames.value.has(stepName)
}

function isFlowStepBeforeStart(stepName: FlowStepName) {
  return flowStepsBeforeStart.value.has(stepName)
}

function setFlowBoundary(stepName: FlowStepName) {
  if (isFlowStepLocked(stepName) || isFlowStepBeforeStart(stepName)) return
  const index = flowStepOptions.value.findIndex((step) => step.name === stepName)
  if (index < 0) return

  const start = flowStartIndex.value
  const end = flowEndIndex.value
  const nextEndIndex = index === end && end > start ? end - 1 : index
  const boundedEndIndex = Math.max(start, nextEndIndex)
  flowEndStep.value = flowStepOptions.value[boundedEndIndex].name
}

function selectFlowStartStep(event: Event) {
  const target = event.target as HTMLSelectElement
  const stepName = flowStepOptions.value.find((step) => step.name === target.value)?.name
  if (!stepName) {
    target.value = flowStartStep.value
    return
  }
  if (stepName === flowStartStep.value) return
  if (!canChooseFlowStartStep.value || isFlowStepStartDisabled(stepName)) {
    target.value = flowStartStep.value
    return
  }
  applyFlowStartStep(stepName)
  flowScope.value = 'custom'
}

function applyFlowStartStep(stepName: FlowStepName) {
  if (FLOW_START_DISABLED_STEPS.has(stepName)) return
  const index = flowStepOptions.value.findIndex((step) => step.name === stepName)
  if (index < 0) return

  flowStartStep.value = stepName
  if (flowEndIndex.value < index) {
    flowEndStep.value = stepName
  }
  activeDesignInputType.value = initialDesignInputType(stepName)
}

let pdksLoading: Promise<void> | null = null
async function ensurePdksLoaded() {
  if (pdksLoading) return pdksLoading
  if (hasLoadedPdks.value) return
  pdksLoading = loadAndSelectPdks()
  try {
    await pdksLoading
    hasLoadedPdks.value = true
  } finally {
    pdksLoading = null
  }
}

async function loadAndSelectPdks() {
  await loadPdks(true)
  const requirement = config.value.pdk_requirement
  const awaitingProjectId =
    projectContext.value.mode === 'create' && !projectContext.value.project_id
  if (requirement && !awaitingProjectId) {
    const projectRoot = projectContext.value.project_root || config.value.directory
    const projectId =
      projectContext.value.project_id ||
      projectIdFromName(
        projectContext.value.project_name || getFileName(projectRoot) || 'project',
      )
    // config is reactive, so the requirement is a Proxy that the desktop bridge
    // cannot structured-clone; send a plain copy instead.
    const binding = await getDesktopApi().pdkInventory.resolveBinding({
      projectId,
      projectRoot,
      requirement: toDesktopBridgeData({ requirement }).requirement as PdkRequirement,
    })
    const bound = importedPdks.value.find((pdk) => pdk.id === binding?.installationId)
    if (bound) {
      selectPdk(bound)
      return
    }
  }
  const selected = importedPdks.value.find(
    (pdk) => pdk.id === config.value.pdk_installation_id,
  )
  if (selected) {
    selectPdk(selected)
    return
  }
  if (config.value.pdk_root) {
    const configuredPdkRoot = normalizePath(config.value.pdk_root)
    const direct = importedPdks.value.find(
      (pdk) => normalizePath(pdk.path) === configuredPdkRoot,
    )
    if (direct) {
      selectPdk(direct)
      return
    }
    try {
      const scanned = await getDesktopApi().workspace.scanPdkDirectory(
        config.value.pdk_root,
      )
      const canonicalPdk = importedPdks.value.find(
        (pdk) => normalizePath(pdk.path) === normalizePath(scanned.canonicalPath),
      )
      if (canonicalPdk) {
        selectPdk(canonicalPdk)
        return
      }
    } catch {}
  }
  // Explicit project and workspace bindings take precedence over suggestions.
  if (!config.value.pdk_root && !config.value.pdk_installation_id) {
    const ready = importedPdks.value.filter(
      (pdk) =>
        pdk.readiness === 'ready' &&
        (!requirement ||
          (pdk.pdkId === requirement.familyId &&
            (!requirement.version || pdk.version === requirement.version))),
    )
    if (ready.length === 1) {
      autoSelectedPdkId.value = ready[0].id
      selectPdk(ready[0])
    }
  }
}

function isFlowStepLocked(stepName: FlowStepName) {
  return lockedFlowStepNames.value.includes(stepName)
}

function applySourceWorkspaceDefaults(initialConfig?: WorkspaceWizardInitialConfig) {
  const source_config = initialConfig?.source_config
  if (!source_config) return

  if (
    !startsFromSynthesis.value &&
    !startsFromPreFloorplan.value &&
    !config.value.origin_def &&
    source_config.origin_def
  ) {
    config.value.origin_def = source_config.origin_def
  }
  if (!config.value.origin_verilog && source_config.origin_verilog) {
    config.value.origin_verilog = source_config.origin_verilog
  }
  if (!sdcPath.value && source_config.sdc) {
    sdcPath.value = source_config.sdc
  }
  if (source_config.pdk_config) {
    pdkSelections.value = {
      tech_lef: [...(source_config.pdk_config.tech_lef ?? [])],
      cell_lef: [...(source_config.pdk_config.cell_lef ?? [])],
      liberty: [...(source_config.pdk_config.liberty ?? [])],
    }
  }
  Object.assign(config.value.parameters, source_config.parameters, initialFlowOverrides)
  config.value.parameters.geometry_snapshot =
    initialGeometrySnapshot(initialConfig) ?? config.value.parameters.geometry_snapshot
  syncWorkspaceConfig()
}

/**
 * Pending RTL selection from the Import RTL step. RTL files and a filelist
 * are mutually exclusive; the selection is imported into the project rtl/
 * folder (`ecc rtl import`) when the workspace is created.
 */
function onPendingRtlChange(selection: { verilog: string[]; filelist: string }) {
  config.value.rtl_list = [...selection.verilog]
  filelistPath.value = selection.filelist
  syncWorkspaceConfig()
}

async function importDesignInput(type: DesignInputKey) {
  designFileError.value = ''
  const fileOptions = getDesignFileOptions(type)
  if (!fileOptions) return

  let picked: string[] | null = null
  try {
    picked = await getDesktopApi().dialog.pickFiles(fileOptions)
  } catch (error) {
    designFileError.value =
      error instanceof Error ? error.message : t('designFileImportFailed')
    return
  }

  const file = picked?.[0]
  if (!file) return

  if (!isAllowedDesignInputPath(type, file)) {
    designFileError.value =
      type === 'sdc'
        ? t('unsupportedTimingFile')
        : t('unsupportedDesignFile', { kind: type.toUpperCase() })
    return
  }

  if (type === 'sdc') sdcPath.value = file
  if (type === 'def') config.value.origin_def = file
  if (type === 'verilog') config.value.origin_verilog = file
  syncWorkspaceConfig()
}

function getDesignFileOptions(type: DesignInputKey): DesktopFileDialogOptions | null {
  const common = { multiple: false }
  switch (type) {
    case 'sdc':
      return {
        ...common,
        title: t('pickTimingConstraints'),
        filters: [
          { name: t('timingConstraintsFileType'), extensions: ['toml', 'tcl', 'sdc'] },
        ],
      }
    case 'def':
      return {
        ...common,
        title: t('pickDefFile'),
        filters: [{ name: t('defFileType'), extensions: ['def', 'gz'] }],
      }
    case 'verilog':
      return {
        ...common,
        title: t('pickVerilogNetlist'),
        filters: [{ name: t('verilogFileType'), extensions: ['v', 'sv', 'vg', 'gz'] }],
      }
    default:
      return null
  }
}

function isAllowedDesignInputPath(type: DesignInputKey, path: string) {
  const lowerPath = path.toLowerCase()
  const matches = (extensions: string[]) =>
    extensions.some(
      (extension) =>
        lowerPath.endsWith(`.${extension}`) || lowerPath.endsWith(`.${extension}.gz`),
    )

  if (type === 'sdc') return matches(['toml', 'tcl', 'sdc'])
  if (type === 'def') return matches(['def'])
  if (type === 'verilog') return matches(['v', 'sv', 'vg'])
  return false
}

function getDesignInputPath(type: DesignInputKey) {
  if (type === 'sdc') return sdcPath.value
  if (type === 'def') return config.value.origin_def
  if (type === 'verilog') return config.value.origin_verilog
  return ''
}

function getDesignInputStatus(type: DesignInputKey) {
  return getDesignInputPath(type).trim() !== ''
}

/**
 * Effective synthesis design inputs: the pending Import RTL selection wins;
 * otherwise the project's imported design RTL (reuse). Null when neither
 * exists.
 */
function effectiveSynthesisDesignInputs(): {
  rtlPaths: string[]
  filelistPath: string
} | null {
  if (filelistPath.value.trim()) {
    return { rtlPaths: [], filelistPath: filelistPath.value.trim() }
  }
  if (config.value.rtl_list.length > 0) {
    return { rtlPaths: [...config.value.rtl_list], filelistPath: '' }
  }
  const imported = importedDesignSource.value
  if (!imported) return null
  if (imported.filelist) {
    return { rtlPaths: [], filelistPath: imported.filelist }
  }
  if (imported.rtlList.length) {
    return { rtlPaths: [...imported.rtlList], filelistPath: '' }
  }
  return null
}

const designSourceSummary = computed(() => effectiveSynthesisDesignInputs())

/** Import RTL is a required project phase: a pending selection or an already
 * imported project design source must exist. MPC-backed projects take their
 * design from the managed template and skip the import. */
const mpcDesignProject = computed(() => Boolean(projectMpc.value))

function selectMpcTemplate(mpc: ProjectManifestMpc | null) {
  if (!mpc && projectMpc.value) config.value.parameters.top_module = ''
  projectMpc.value = mpc
  projectManifestTopModule.value = mpc
    ? firstString(mpc.core_template?.module, mpc.design.design_name)
    : ''
  syncWorkspaceConfig()
  void refreshWorkspaceCreationModel()
}

function rtlImportReady() {
  return mpcDesignProject.value || effectiveSynthesisDesignInputs() !== null
}

const rtlImportBlockedReason = computed(() => {
  if (currentStep.value !== 1 || !startsFromSynthesis.value || rtlImportReady()) return ''
  if (isLoadingProjectManifest.value) return t('readingProjectManifest')
  if (projectManifestError.value) return projectManifestError.value
  return t('rtlSelectionRequired')
})

function designFilesReady() {
  if (startsFromSynthesis.value) {
    return mpcDesignProject.value || effectiveSynthesisDesignInputs() !== null
  }
  if (startsFromPreFloorplan.value) {
    return config.value.origin_verilog.trim() !== ''
  }
  return (
    config.value.origin_def.trim() !== '' && config.value.origin_verilog.trim() !== ''
  )
}

function pdkValidationMessage(pdk: import('../types').ImportedPdk): string {
  if (pdk.readiness === 'missing') return pdk.description || t('pdkUnavailable')
  if (pdk.readiness === 'invalid') {
    return pdk.description || t('invalidPdkMissingFiles')
  }
  if (pdk.readiness === 'unverified') return t('manualPdkRequired')
  return ''
}

function isPdkEligible(pdk?: import('../types').ImportedPdk): boolean {
  return pdk?.readiness === 'ready' || pdk?.readiness === 'unverified'
}

function requirementForPdk(pdk: import('../types').ImportedPdk): PdkRequirement {
  return { familyId: pdk.pdkId, version: pdk.version || null, manualConfig: null }
}

function selectPdk(
  pdk: import('../types').ImportedPdk,
  options?: { userInitiated?: boolean },
) {
  const previousPdkId = selectedPdkId.value
  selectedPdkId.value = pdk.id
  config.value.pdk = pdk.pdkId
  config.value.pdk_root = pdk.path
  config.value.pdk_installation_id = pdk.id
  config.value.pdk_requirement = requirementForPdk(pdk)
  manualPdkDetectedFiles.value = pdk.detectedFiles ?? null
  if (
    options?.userInitiated &&
    canOverrideDeclaredProjectPdk.value &&
    isPdkEligible(pdk)
  ) {
    userSelectedPdkOverride.value = true
  }
  if (pdk.readiness !== 'ready' || !pdk.supportsEccDefaults) {
    pdkConfigMode.value = 'manual'
  }
  if (!manualPdkEdited && !isReconfiguringWorkspace.value) {
    if (previousPdkId !== pdk.id) {
      pdkSelections.value = { tech_lef: [], cell_lef: [], liberty: [] }
    }
    applyEccPdkOverridesToSelections()
  }
  syncWorkspaceConfig()
  void refreshWorkspaceCreationModel()
}

async function handleValidatePdk(id: string): Promise<void> {
  const pdk = pdkOptions.value.find((item) => item.id === id)
  if (!pdk) return

  validatingPdkId.value = id
  try {
    await validatePdk(id)
  } catch (error) {
    showToast({
      severity: 'error',
      summary: t('pdkCheckFailed'),
      detail: error instanceof Error ? error.message : t('pdkCheckError'),
    })
  } finally {
    validatingPdkId.value = ''
  }
}

async function handleImportPdk() {
  try {
    const pdk = await doImportPdk()
    if (pdk) selectPdk(pdk, { userInitiated: true })
  } catch (error) {
    reportWizardError(error)
  }
}

async function handleImportDeclaredProjectPdk() {
  const root = declaredProjectPdkRoot.value
  if (!root || !importPdkByPath || isImportingDeclaredPdk.value) return
  const generation = projectEccPdkLoadGeneration
  isImportingDeclaredPdk.value = true
  try {
    const imported = await importPdkByPath(root)
    if (imported && generation === projectEccPdkLoadGeneration) {
      selectPdk(imported, { userInitiated: true })
    }
  } catch (error) {
    reportWizardError(error)
  } finally {
    isImportingDeclaredPdk.value = false
  }
}

async function handleRemovePdk(id: string) {
  try {
    await removePdk(id)
  } catch (error) {
    reportWizardError(error)
    return
  }
  if (selectedPdkId.value === id) {
    selectedPdkId.value = ''
    config.value.pdk = ''
    config.value.pdk_root = ''
    config.value.pdk_installation_id = ''
    manualPdkDetectedFiles.value = null
    pdkSelections.value = {
      tech_lef: [],
      cell_lef: [],
      liberty: [],
    }
  }
}

async function handleLocatePdk(id: string) {
  try {
    await locatePdk(id)
  } catch (error) {
    reportWizardError(error)
    return
  }
  const located = importedPdks.value.find((pdk) => pdk.id === id)
  if (located) selectPdk(located)
}

async function scanManualPdkResources() {
  const root = getCurrentPdkRoot()
  if (root) {
    try {
      const scanned = await getDesktopApi().workspace.scanPdkDirectory(root)
      manualPdkDetectedFiles.value = scanned.detectedFiles
    } catch (error) {
      showToast({
        severity: 'error',
        summary: t('pdkScanFailed'),
        detail: error instanceof Error ? error.message : t('pdkScanError'),
        life: 15000,
      })
    }
  }
  await scanExternalPdkPaths()
}

/** Scan every external path once; results are cached until the list changes. */
async function scanExternalPdkPaths() {
  for (const path of externalPdkPaths.value) {
    if (externalPdkScans.value.has(path)) continue
    try {
      const scanned = await getDesktopApi().workspace.scanPdkDirectory(path)
      externalPdkScans.value.set(path, scanned.detectedFiles)
    } catch (error) {
      externalPdkScans.value.set(path, null)
      showToast({
        severity: 'error',
        summary: t('externalPdkScanFailed'),
        detail:
          error instanceof Error ? error.message : t('externalPdkScanError', { path }),
        life: 15000,
      })
    }
  }
}

async function handleAddExternalPdkPath() {
  const directory = await browseProjectDirectory('pickExternalPdk')
  if (!directory) return
  if (externalPdkPaths.value.includes(directory)) return
  externalPdkPathsEdited = true
  externalPdkPaths.value = [...externalPdkPaths.value, directory]
  await scanExternalPdkPaths()
  syncWorkspaceConfig()
  void persistExternalPdkPaths(
    projectContext.value.project_root,
    externalPdkPaths.value,
    getCurrentPdkRoot(),
  )
}

function handleRemoveExternalPdkPath(path: string) {
  externalPdkPathsEdited = true
  externalPdkPaths.value = externalPdkPaths.value.filter((item) => item !== path)
  externalPdkScans.value.delete(path)
  syncWorkspaceConfig()
  void persistExternalPdkPaths(
    projectContext.value.project_root,
    externalPdkPaths.value,
    getCurrentPdkRoot(),
  )
}

/**
 * Record the current external paths in the project's ecc.toml right away.
 * Fails silently only while the project directory does not exist yet (fresh
 * projects persist through the create pipeline instead). The arguments are
 * captured by the caller so a project switch cannot redirect an in-flight
 * write to the new project.
 */
async function persistExternalPdkPaths(
  projectRoot: string,
  externalPaths: string[],
  pdkRoot: string,
) {
  if (!projectRoot || isReconfiguringWorkspace.value) return
  try {
    await getDesktopApi().projectEccConfig.write({
      projectRoot,
      externalPaths: [...externalPaths],
      ...(pdkRoot ? { pdkRoot } : {}),
    })
  } catch (error) {
    if (
      error instanceof Error &&
      error.message.startsWith('project root does not exist:')
    ) {
      return
    }
    showToast({
      severity: 'error',
      summary: t('externalPdkUpdateFailed'),
      detail: error instanceof Error ? error.message : t('externalPdkUpdateError'),
      life: 5000,
    })
  }
}

async function selectDeclaredProjectPdk(
  declared: ProjectEccPdkConfigReadResult,
  generation: number,
) {
  if (!declared.pdkName && !declared.pdkRoot) return
  let root = normalizePath(declared.pdkRoot)
  if (root && !pdkOptions.value.some((pdk) => normalizePath(pdk.path) === root)) {
    try {
      root = normalizePath(
        (await getDesktopApi().workspace.scanPdkDirectory(root)).canonicalPath,
      )
    } catch {
      // An unavailable declaration stays visible and fails the match check.
    }
  }
  if (generation !== projectEccPdkLoadGeneration) return
  canonicalProjectPdkRoot.value = root
  if (userSelectedPdkOverride.value && isPdkEligible(selectedPdk.value)) return
  const candidates = pdkOptions.value.filter(
    (pdk) =>
      (!declared.pdkName || pdk.pdkId.toLowerCase() === declared.pdkName.toLowerCase()) &&
      (!declared.pdkRoot || normalizePath(pdk.path) === root),
  )
  const matching =
    candidates.find((pdk) => pdk.id === selectedPdkId.value) ??
    (candidates.length === 1 ? candidates[0] : undefined)
  if (matching && matching.id !== selectedPdkId.value) selectPdk(matching)
}

/** Load only the current project's ecc.toml; stale project reads are discarded. */
async function loadProjectEccPdkConfig() {
  const generation = ++projectEccPdkLoadGeneration
  const projectRoot = projectContext.value.project_root
  loadedEccPdkProjectRoot.value = ''
  projectEccPdkConfig.value = null
  canonicalProjectPdkRoot.value = ''
  projectEccPdkOverrides.value = null
  projectEccPdkError.value = ''
  if (!projectRoot) {
    isLoadingProjectEccPdk.value = false
    return
  }
  isLoadingProjectEccPdk.value = true
  try {
    const result = await getDesktopApi().projectEccConfig.read(projectRoot)
    if (generation !== projectEccPdkLoadGeneration) return
    await ensurePdksLoaded()
    if (generation !== projectEccPdkLoadGeneration) return
    if (isReconfiguringWorkspace.value && props.initialConfig?.pdk_root) {
      await selectDeclaredProjectPdk(
        {
          ...result,
          pdkName: props.initialConfig.pdk ?? '',
          pdkRoot: props.initialConfig.pdk_root,
        },
        generation,
      )
      if (generation === projectEccPdkLoadGeneration)
        loadedEccPdkProjectRoot.value = projectRoot
      return
    }
    projectEccPdkConfig.value = result
    if (result.exists) {
      await selectDeclaredProjectPdk(
        {
          ...result,
          pdkRoot: resolveProjectRelativePath(projectRoot, result.pdkRoot),
        },
        generation,
      )
      if (generation !== projectEccPdkLoadGeneration) return
      if (!externalPdkPathsEdited) {
        externalPdkPaths.value = [...result.externalPaths]
        await scanExternalPdkPaths()
      }
      if (generation !== projectEccPdkLoadGeneration) return
      projectEccPdkOverrides.value = result.overrides
    }
    loadedEccPdkProjectRoot.value = projectRoot
  } catch (error) {
    if (
      generation === projectEccPdkLoadGeneration &&
      projectContext.value.mode === 'select'
    ) {
      projectEccPdkError.value =
        error instanceof Error ? error.message : t('readEccTomlFailed')
    }
  } finally {
    if (generation === projectEccPdkLoadGeneration) {
      isLoadingProjectEccPdk.value = false
      applyEccPdkOverridesToSelections()
      syncWorkspaceConfig()
    }
  }
}

function applyEccPdkOverridesToSelections() {
  const overrides = applicablePdkOverrides.value
  if (manualPdkEdited) return
  const hasSelections = (['tech_lef', 'cell_lef', 'liberty'] as PdkResourceKey[]).some(
    (key) => (pdkSelections.value[key] ?? []).length > 0,
  )
  if (hasSelections) return
  const effective = effectiveDefaultPdkResources.value
  if (pdkWizardSteps.value.every((step) => effective[step.key].length)) {
    pdkSelections.value = {
      tech_lef: [...effective.tech_lef],
      cell_lef: [...effective.cell_lef],
      liberty: [...effective.liberty],
    }
    return
  }
  if (!overrides) return
  const root = projectEccPdkConfig.value?.pdkRoot || getCurrentPdkRoot()
  const resolve = (entry: string | undefined) =>
    entry ? resolvePdkFileIn(entry, root) : ''
  const tech = overrides.tech ? [resolve(overrides.tech)] : []
  pdkSelections.value = {
    tech_lef: tech.filter(Boolean),
    cell_lef: (overrides.lefs ?? []).map(resolve).filter(Boolean),
    liberty: (overrides.libs ?? []).map(resolve).filter(Boolean),
  }
}

async function openPdkResourcePicker(type: PdkResourceKey) {
  activePdkWizardStep.value = type
  pdkResourcePickerOpen.value = true
  await scanManualPdkResources()
}

async function refreshPdkResourceSource(root: string) {
  if (externalPdkPaths.value.includes(root)) {
    externalPdkScans.value.delete(root)
    await scanExternalPdkPaths()
  } else if (root === getCurrentPdkRoot()) {
    await scanManualPdkResources()
  }
}

function closePdkResourcePicker() {
  pdkResourcePickerOpen.value = false
}

function updatePdkResourceSelection(files: string[]) {
  manualPdkEdited = true
  pdkSelections.value[activePdkWizardStep.value] = uniquePaths(files)
}

const specIssue = computed(() =>
  workspaceSpecIssue(config.value.parameters, {
    topModuleReady:
      !startsFromSynthesis.value ||
      canSubmitTopModule(
        topModuleDiscovery.value,
        String(config.value.parameters.top_module || ''),
        { readOnlyCommitted: topModuleIsReadOnly.value },
      ),
    staParallelCornerLimit: staParallelCornerLimit.value,
    dieAreaMode: dieAreaMode.value,
    mpcDieAreaError: Boolean(mpcDieAreaValidation.value.error),
  }),
)

function specReady() {
  return (
    !projectManifestError.value && !isLoadingProjectManifest.value && !specIssue.value
  )
}

const stepTwoBlockedReason = computed(() => {
  if (canProceed.value) return ''
  if (pdkBlockedReason.value) return pdkBlockedReason.value
  if (projectManifestError.value || mpcTemplateRestoreError.value)
    return projectManifestError.value || mpcTemplateRestoreError.value
  if (isLoadingProjectManifest.value) return t('readingProjectManifest')
  if (!designFilesReady()) {
    if (startsFromSynthesis.value) return t('rtlSelectionRequired')
    return !config.value.origin_verilog.trim()
      ? t('selectOriginVerilog')
      : t('selectOriginDef')
  }
  if (specIssue.value === 'selectModule' && topModuleFieldMessage.value)
    return topModuleFieldMessage.value
  if (specIssue.value === 'invalidMpcArea' && mpcDieAreaValidation.value.error)
    return mpcDieAreaValidation.value.error
  if (specIssue.value) return t(specIssue.value)
  if (templateBusy.value || mpcTemplatePending.value) return t('loadingMpcTemplate')
  if (!standaloneWorkspace.value) {
    if (selectedProjectIsFrontend.value) return t('selectBackendProject')
    if (
      !projectContext.value.project_root.trim() ||
      !projectContext.value.project_name.trim()
    )
      return t('selectWizardProject')
    if (projectNameError.value) return projectNameError.value
  }
  return (
    workspaceNameError.value ||
    workspaceLocationError.value ||
    t('enterWorkspaceLocation')
  )
})

function syncWorkspaceConfig() {
  config.value.directory = workspaceLocation.value
  config.value.filelist = filelistPath.value
  config.value.design_input_mode = startsFromSynthesis.value ? 'rtl' : 'post_synthesis'
  config.value.sdc = sdcPath.value
  config.value.pdk_config_mode = pdkConfigMode.value
  config.value.parameters.die_area_mode = dieAreaMode.value
  if (projectDesignName.value) {
    config.value.parameters.design = projectDesignName.value
  }
  config.value.flow_config = {
    start_step: flowStartStep.value,
    end_step: flowEndStep.value,
    steps: selectedFlowSteps.value,
    ...(supportsWorkspaceExecution.value && stepSubprocess.value !== undefined
      ? { step_subprocess: stepSubprocess.value }
      : {}),
  }
  config.value.pdk_config = {
    mode: pdkConfigMode.value,
    tech_lef: pdkSelections.value.tech_lef,
    cell_lef: pdkSelections.value.cell_lef,
    liberty: pdkSelections.value.liberty,
  }
  if (
    pdkConfigMode.value === 'default' &&
    selectedPdk.value?.defaultResources &&
    hasProjectPdkResourceOverrides.value &&
    !projectPdkMismatch.value &&
    !isLoadingProjectEccPdk.value &&
    !projectEccPdkError.value
  ) {
    config.value.pdk_effective_resources = {
      tech_lef: [...effectiveDefaultPdkResources.value.tech_lef],
      cell_lef: [...effectiveDefaultPdkResources.value.cell_lef],
      liberty: [...effectiveDefaultPdkResources.value.liberty],
    }
  } else {
    delete config.value.pdk_effective_resources
  }
  config.value.pdk_external_paths = [...externalPdkPaths.value]
  if (config.value.pdk_requirement) {
    config.value.pdk_requirement = {
      ...config.value.pdk_requirement,
      manualConfig:
        pdkConfigMode.value === 'manual'
          ? {
              techLef: pdkSelections.value.tech_lef[0] ?? '',
              cellLefs: [...pdkSelections.value.cell_lef],
              liberty: [...pdkSelections.value.liberty],
            }
          : null,
    }
  }
  config.value.mpc = projectMpc.value
  if (standaloneWorkspace.value) {
    delete config.value.project_context
  } else {
    config.value.project_context = {
      ...projectContext.value,
    }
  }
}

applySourceWorkspaceDefaults(props.initialConfig)

function closeWizard() {
  if (!templateBusy.value && !simpleIntakeBusy.value) emit('close')
}

function handleWizardKeydown(event: KeyboardEvent) {
  if (event.key !== 'Escape') return
  if (pdkResourcePickerOpen.value) {
    closePdkResourcePicker()
    return
  }
  closeWizard()
}

function nextStep() {
  if (currentStep.value < steps.value.length && canProceed.value) {
    jumpToStep(currentStep.value + 1)
  }
}

function jumpToStep(step: number) {
  currentStep.value = step
  highestStep.value = Math.max(highestStep.value, step)
}

function handleStepClick(targetStep: number) {
  if (targetStep === currentStep.value) return
  if (
    targetStep < currentStep.value ||
    (targetStep <= highestStep.value &&
      canProceed.value &&
      (targetStep < 3 || designAndPdkReady.value))
  ) {
    jumpToStep(targetStep)
  }
}

function prevStep() {
  if (currentStep.value > 1) {
    currentStep.value -= 1
  }
}

async function refreshTopModuleDiscovery() {
  const requestToken = ++topModuleDiscoveryToken
  if (topModuleIsReadOnly.value) {
    topModuleDiscovery.value = {
      candidates: committedTopModule ? [committedTopModule] : [],
      status: 'complete',
      suggested: committedTopModule,
    }
    config.value.parameters.top_module = committedTopModule
    return
  }
  // MPC-backed projects do not expose user HDL to the wizard until the flow
  // generates the core from the selected template. The project manifest still
  // records the authoritative top module, so use it instead of blocking the
  // Spec step on an empty HDL discovery result.
  const mpcTopModule = mpcDesignProject.value
    ? projectManifestTopModule.value ||
      String(config.value.parameters.top_module || '').trim() ||
      firstString(
        projectMpc.value?.core_template?.module,
        projectMpc.value?.design.design_name,
      )
    : ''
  if (mpcTopModule) {
    topModuleDiscovery.value = {
      candidates: [mpcTopModule],
      status: 'complete',
      suggested: mpcTopModule,
    }
    config.value.parameters.top_module = mpcTopModule
    return
  }
  const fingerprint = currentDesignInputFingerprint()
  const pathsChanged = fingerprint !== lastTopModuleFingerprint.value
  const designName = String(config.value.parameters.design || '').trim()
  const designNameChanged = designName !== lastTopModuleDesignName.value
  const effectiveInputs = startsFromSynthesis.value
    ? effectiveSynthesisDesignInputs()
    : null
  const request = effectiveInputs
    ? effectiveInputs.filelistPath
      ? { filelistPath: effectiveInputs.filelistPath, designName }
      : { rtlPaths: [...effectiveInputs.rtlPaths], designName }
    : { originVerilogPath: config.value.origin_verilog.trim(), designName }
  const sourceTop = String(
    props.initialConfig?.source_config?.parameters?.top_module ?? '',
  ).trim()
  try {
    const discovered = await getDesktopApi().workspace.discoverHdlModules({
      ...request,
      manifestTopModule: projectManifestTopModule.value || undefined,
      sourceTopModule: sourceTop || undefined,
    })
    if (requestToken !== topModuleDiscoveryToken) return
    const reuseTop =
      projectContext.value.mode === 'select' &&
      startsFromSynthesis.value &&
      importedDesignSource.value &&
      !filelistPath.value &&
      !config.value.rtl_list.length
    const result = reuseTop
      ? includeProjectTop(discovered, projectManifestTopModule.value)
      : discovered
    const nextValue = nextTopModuleSelection({
      currentValue: String(config.value.parameters.top_module || ''),
      designNameChanged,
      pathsChanged,
      previousSuggested: lastTopModuleSuggested.value,
      result,
      seenDropdown: topModuleDiscoverySeen.value,
      userPickedOther: topModuleUserPickedOther.value,
    })
    topModuleDiscovery.value = result
    lastTopModuleFingerprint.value = fingerprint
    lastTopModuleDesignName.value = designName
    lastTopModuleSuggested.value = result.suggested
    if (result.status === 'complete' && result.candidates.length > 0) {
      topModuleDiscoverySeen.value = true
    }
    if (pathsChanged) topModuleUserPickedOther.value = false
    config.value.parameters.top_module = nextValue
  } catch (error) {
    if (requestToken !== topModuleDiscoveryToken) return
    topModuleDiscovery.value = {
      candidates: [],
      reason: error instanceof Error ? error.message : t('hdlDiscoveryFailed'),
      status: 'total_read_failure',
      suggested: '',
    }
  }
}

function currentDesignInputFingerprint() {
  const effectiveInputs = startsFromSynthesis.value
    ? effectiveSynthesisDesignInputs()
    : null
  return designInputFingerprint({
    filelist: effectiveInputs?.filelistPath ?? '',
    originVerilog: config.value.origin_verilog,
    rtlList: effectiveInputs?.rtlPaths ?? [],
    startsFromSynthesis: startsFromSynthesis.value,
  })
}

function onTopModulePicked(value: string) {
  topModuleUserPickedOther.value = value !== topModuleSuggested.value
}

const topModuleIsReadOnly = computed(() => {
  if (!isReconfiguringWorkspace.value || !committedTopModule) return false
  return currentDesignInputFingerprint() === initialDesignInputFingerprint
})
const topModuleAllowsFreeText = computed(() => {
  const result = topModuleDiscovery.value
  return (
    !topModuleIsReadOnly.value &&
    (result?.status === 'incomplete' || result?.status === 'total_read_failure')
  )
})
const topModuleCandidates = computed(() => topModuleDiscovery.value?.candidates ?? [])
const topModuleSuggested = computed(() => topModuleDiscovery.value?.suggested ?? '')
const topModuleFieldMessage = computed(() =>
  topModuleIsReadOnly.value ? '' : topModuleBlockedReason(topModuleDiscovery.value),
)
const topModuleReturnToDesignFiles = computed(() => {
  const result = topModuleDiscovery.value
  if (topModuleIsReadOnly.value || !result) return false
  return (
    (result.status === 'complete' && result.candidates.length === 0) ||
    result.status === 'partial_read_failure'
  )
})

watch(currentStep, (step) => {
  if (step !== 2) return
  if (!topModuleDiscovery.value && !designSourceSummary.value)
    void refreshTopModuleDiscovery()
  void ensurePdksLoaded().catch(reportWizardError)
  if (
    !isLoadingProjectEccPdk.value &&
    loadedEccPdkProjectRoot.value !== projectContext.value.project_root
  )
    void loadProjectEccPdkConfig()
})

watch(
  [() => projectContext.value.project_root, () => projectContext.value.mode],
  ([root, mode], [previousRoot, previousMode]) => {
    if ((previousRoot && previousRoot !== root) || mode !== previousMode) {
      loadedEccPdkProjectRoot.value = ''
      userSelectedPdkOverride.value = false
      projectEccPdkLoadGeneration += 1
      projectEccPdkConfig.value = null
      projectEccPdkOverrides.value = null
      canonicalProjectPdkRoot.value = ''
      projectEccPdkError.value = ''
      isLoadingProjectEccPdk.value = false
      manualPdkEdited = false
      externalPdkPathsEdited = false
      externalPdkPaths.value = []
      externalPdkScans.value = new Map()
      pdkSelections.value = { tech_lef: [], cell_lef: [], liberty: [] }
    }
    if (currentStep.value === 2) void loadProjectEccPdkConfig()
  },
)

watch(
  [
    () => config.value.parameters.design,
    filelistPath,
    () => config.value.origin_verilog,
    () => config.value.rtl_list.join('|'),
    importedDesignSource,
    projectManifestTopModule,
    mpcDesignProject,
    currentDesignInputFingerprint,
  ],
  ([name, ...inputs], [previousName, ...previous], onCleanup) => {
    if (
      !designSourceSummary.value &&
      !config.value.origin_verilog &&
      !mpcDesignProject.value &&
      currentStep.value < 2 &&
      !topModuleDiscovery.value
    )
      return
    const onlyNameChanged =
      name !== previousName && inputs.every((value, index) => value === previous[index])
    if (!onlyNameChanged) {
      void refreshTopModuleDiscovery()
      return
    }
    const token = ++topModuleDiscoveryToken
    const timer = setTimeout(() => {
      if (token === topModuleDiscoveryToken) void refreshTopModuleDiscovery()
    }, 250)
    onCleanup(() => clearTimeout(timer))
  },
  { immediate: true },
)

/** The config Create emits; validation checks the same one. */
function createConfig(): WorkspaceConfig {
  const ids = new Map(discoveredFlowStepIds.value?.map((id) => [wizardStepName(id), id]))
  const stepId = (name: string) => ids.get(name) ?? name
  const projectSpecTargets =
    projectContext.value.mode === 'create' && !standaloneWorkspace.value
      ? normalizeDesignSpecDraft(projectSpecDraft.value)
      : null
  return {
    ...config.value,
    ...(projectSpecTargets ? { project_spec_targets: projectSpecTargets } : {}),
    ...(startsFromSynthesis.value
      ? {}
      : {
          rtl_list: [],
          filelist: '',
          parameters: {
            ...config.value.parameters,
            top_module: effectiveTopModule.value,
          },
        }),
    flow_config: {
      ...config.value.flow_config,
      start_step: stepId(flowStartStep.value),
      end_step: stepId(flowEndStep.value),
      steps: selectedFlowSteps.value.map(stepId),
    },
  }
}

// A rebuild targets the existing Workspace, which a create check would reject.
const {
  blocksCreate: createBlocked,
  errors: createErrors,
  result: createCheck,
  state: createCheckState,
  warnings: createWarnings,
} = useWorkspaceCreateValidation(() =>
  currentStep.value === steps.value.length &&
  !lockWorkspaceDirectory.value &&
  readyToCreate.value
    ? createConfig()
    : null,
)

function createWorkspace() {
  if (!readyToCreate.value || createBlocked.value) return
  syncWorkspaceConfig()
  isCreating.value = true
  try {
    emit('create', createConfig(), openStepConfiguration.value)
  } finally {
    isCreating.value = false
  }
}
</script>

<style scoped>
.new-workspace-wizard-overlay {
  isolation: isolate;
}

.new-workspace-wizard-panel {
  contain: layout style paint;
}

.fade-slide-enter-active,
.fade-slide-leave-active {
  transition:
    opacity 0.18s ease,
    transform 0.18s ease;
}

.fade-slide-enter-from {
  opacity: 0;
  transform: translateY(8px);
}

.fade-slide-leave-to {
  opacity: 0;
  transform: translateY(-8px);
}

.pdk-resource-selected-list {
  max-height: min(260px, 32vh);
  min-height: 0;
  overflow-y: auto;
  scrollbar-gutter: stable;
}
</style>
