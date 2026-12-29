<template>
  <div
    class="frontend-wizard-overlay fixed inset-0 z-[100] flex items-center justify-center"
    :class="isWizardMaximized ? 'p-0' : 'p-4 sm:p-6'"
  >
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="frontend-wizard-title"
      class="relative flex w-full flex-col overflow-hidden border border-(--border-color) bg-(--bg-primary) shadow-(--shadow-modal,0_20px_48px_-16px_rgba(0,0,0,0.45))"
      :class="
        isWizardMaximized
          ? 'h-full max-h-none max-w-none rounded-none'
          : 'h-[88vh] max-h-[880px] max-w-6xl rounded-xl'
      "
    >
      <div class="absolute top-4 right-6 z-20 flex gap-2">
        <button
          type="button"
          class="flex h-8 w-8 cursor-pointer items-center justify-center rounded-md border border-(--border-color) bg-(--bg-secondary) text-(--text-secondary) hover:bg-(--bg-tertiary) hover:text-(--text-primary)"
          :title="isWizardMaximized ? ui('Restore window') : ui('Maximize window')"
          :aria-label="isWizardMaximized ? ui('Restore window') : ui('Maximize window')"
          :aria-pressed="isWizardMaximized"
          @click="isWizardMaximized = !isWizardMaximized"
        >
          <i
            :class="isWizardMaximized ? 'ri-fullscreen-exit-line' : 'ri-fullscreen-line'"
            aria-hidden="true"
          ></i>
        </button>
        <button
          type="button"
          :title="ui('Close')"
          :aria-label="ui('Close')"
          class="flex h-8 w-8 cursor-pointer items-center justify-center rounded-md border border-(--border-color) bg-(--bg-secondary) text-(--text-secondary) hover:bg-(--bg-tertiary) hover:text-(--text-primary) disabled:cursor-not-allowed disabled:bg-(--bg-tertiary) disabled:text-(--text-secondary)"
          :disabled="isCreating"
          @click="requestClose"
        >
          <i class="ri-close-line text-lg" aria-hidden="true"></i>
        </button>
      </div>

      <div class="flex min-h-0 flex-1 flex-col md:flex-row">
        <aside
          class="flex w-full shrink-0 flex-col border-b border-(--border-color) bg-(--bg-secondary) p-6 md:w-72 md:border-r md:border-b-0"
        >
          <div class="mb-5 pr-20 md:pr-0">
            <h1
              id="frontend-wizard-title"
              class="text-xl font-bold text-(--text-primary)"
            >
              {{
                initialConfig?.replaceExistingWorkspace
                  ? ui('Reconfigure Workspace')
                  : ui('New Workspace')
              }}
            </h1>
            <p class="mt-1 text-sm text-(--text-secondary)">
              {{ ui('Frontend verification setup') }}
            </p>
          </div>

          <ol class="flex flex-wrap gap-x-4 gap-y-2 md:flex-col md:gap-5">
            <li v-for="step in steps" :key="step.id">
              <button
                type="button"
                class="flex items-center gap-2 rounded-md text-left text-sm font-semibold enabled:cursor-pointer enabled:hover:text-(--text-primary)"
                :class="
                  step.id <= currentStep
                    ? 'text-(--text-primary)'
                    : 'text-(--text-secondary)'
                "
                :aria-current="step.id === currentStep ? 'step' : undefined"
                :disabled="
                  step.id === currentStep ||
                  (step.id > currentStep && (step.id > highestStep || !canProceed))
                "
                @click="handleStepClick(step.id)"
              >
                <span
                  class="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border"
                  :class="
                    step.id <= currentStep
                      ? 'border-transparent bg-(--accent-action) text-(--accent-text)'
                      : 'border-(--border-color) bg-(--bg-primary) text-(--text-secondary)'
                  "
                >
                  <i
                    v-if="currentStep > step.id"
                    class="ri-check-line"
                    aria-hidden="true"
                  ></i>
                  <span v-else>{{ step.id }}</span>
                </span>
                {{ step.title }}
              </button>
            </li>
          </ol>
        </aside>

        <main class="flex min-h-0 min-w-0 flex-1 flex-col bg-(--bg-primary)">
          <div class="shrink-0 px-6 pt-4 md:pr-28 md:pl-8">
            <FrontendExperimentalBanner />
          </div>

          <div
            ref="wizardScrollRef"
            class="custom-scrollbar min-h-0 flex-1 overflow-y-auto p-6 md:p-8"
          >
            <Transition name="fade-slide" mode="out-in">
              <section
                v-if="currentStep === 1"
                key="step1"
                class="mx-auto w-full max-w-2xl"
              >
                <div class="mb-8">
                  <h2 class="text-2xl font-bold text-(--text-primary)">
                    {{ ui('Project & Workspace') }}
                  </h2>
                  <p class="mt-2 text-(--text-secondary)">
                    {{
                      lockProjectContext
                        ? ui('Create a workspace in the selected frontend project.')
                        : ui('Choose the frontend project that will own this workspace.')
                    }}
                  </p>
                </div>

                <div class="space-y-6">
                  <section
                    v-if="!standaloneWorkspace"
                    class="rounded-xl border border-(--border-color) bg-(--bg-secondary) p-5"
                  >
                    <div
                      v-if="!lockProjectContext"
                      class="mb-5 inline-flex rounded-lg border border-(--border-color) bg-(--bg-primary) p-1"
                    >
                      <button
                        type="button"
                        class="rounded-md px-4 py-2 text-sm font-semibold transition-colors"
                        :class="
                          projectContext.mode === 'select'
                            ? 'bg-(--accent-action) text-(--accent-text)'
                            : 'text-(--text-secondary) hover:text-(--text-primary)'
                        "
                        @click="setProjectMode('select')"
                      >
                        {{ ui('Select Project') }}
                      </button>
                      <button
                        type="button"
                        class="rounded-md px-4 py-2 text-sm font-semibold transition-colors"
                        :class="
                          projectContext.mode === 'create'
                            ? 'bg-(--accent-action) text-(--accent-text)'
                            : 'text-(--text-secondary) hover:text-(--text-primary)'
                        "
                        @click="setProjectMode('create')"
                      >
                        {{ ui('Create Project') }}
                      </button>
                    </div>

                    <div
                      v-if="projectManifestError"
                      class="mb-5 rounded-lg border border-(--danger-color) bg-(--danger-bg) px-4 py-3 text-sm text-(--danger-color)"
                    >
                      {{ projectManifestError }}
                    </div>

                    <div v-if="projectContext.mode === 'select'" class="space-y-5">
                      <div>
                        <label
                          class="mb-2 block text-sm font-semibold text-(--text-primary)"
                          >{{ ui('Project Root') }}
                          <span class="text-(--danger-color)">*</span></label
                        >
                        <div class="flex gap-3">
                          <input
                            :value="projectContext.project_root"
                            readonly
                            type="text"
                            :placeholder="ui('Choose an existing frontend project...')"
                            :class="[
                              'min-w-0 flex-1 rounded-lg border border-(--border-color) bg-(--bg-primary) px-3 py-2.5 text-sm text-(--text-primary) outline-none',
                              lockProjectContext ? 'cursor-default' : 'cursor-pointer',
                            ]"
                            @click="selectProjectRoot"
                          />
                          <button
                            v-if="!lockProjectContext"
                            type="button"
                            class="inline-flex shrink-0 items-center gap-2 rounded-lg border border-(--border-color) bg-(--bg-primary) px-4 py-2.5 text-sm font-semibold text-(--text-primary) transition-colors hover:bg-(--bg-secondary)"
                            @click="selectProjectRoot"
                          >
                            <i class="ri-folder-open-line"></i>
                            {{ ui('Browse') }}
                          </button>
                        </div>
                      </div>

                      <div
                        v-if="!lockProjectContext && projectHistory.length"
                        class="space-y-2"
                      >
                        <div class="flex items-center justify-between">
                          <span
                            class="text-xs font-semibold tracking-wide text-(--text-secondary) uppercase"
                            >{{ ui('Recent Frontend Projects') }}</span
                          >
                          <span class="text-[11px] text-(--text-secondary)"
                            >{{ projectHistory.length }} {{ ui('projects') }}</span
                          >
                        </div>
                        <div
                          class="custom-scrollbar max-h-36 space-y-2 overflow-y-auto pr-1"
                        >
                          <button
                            v-for="project in projectHistory"
                            :key="project.path"
                            type="button"
                            class="flex w-full cursor-pointer items-center justify-between gap-3 rounded-lg border px-3 py-2 text-left transition-colors"
                            :class="
                              normalizePath(projectContext.project_root) ===
                              normalizePath(project.path)
                                ? 'border-(--accent-color) bg-(--accent-soft)'
                                : 'border-(--border-color) bg-(--bg-secondary) hover:border-(--accent-color)'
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
                        {{ ui('Loading recent frontend projects...') }}
                      </p>
                      <p
                        v-else-if="!lockProjectContext && projectHistoryError"
                        class="text-xs text-(--text-secondary)"
                      >
                        {{ projectHistoryError }}
                      </p>
                    </div>

                    <div v-else class="space-y-5">
                      <div>
                        <label
                          class="mb-2 block text-sm font-semibold text-(--text-primary)"
                          >{{ ui('Project Parent Path') }}
                          <span class="text-(--danger-color)">*</span></label
                        >
                        <div class="flex gap-3">
                          <input
                            :value="projectParentPath"
                            readonly
                            type="text"
                            :placeholder="ui('Choose where to create the project...')"
                            class="min-w-0 flex-1 cursor-pointer rounded-lg border border-(--border-color) bg-(--bg-primary) px-3 py-2.5 text-sm text-(--text-primary) outline-none"
                            @click="selectProjectParentPath"
                          />
                          <button
                            type="button"
                            class="inline-flex shrink-0 items-center gap-2 rounded-lg border border-(--border-color) bg-(--bg-primary) px-4 py-2.5 text-sm font-semibold text-(--text-primary) transition-colors hover:bg-(--bg-secondary)"
                            @click="selectProjectParentPath"
                          >
                            <i class="ri-folder-open-line"></i>
                            {{ ui('Browse') }}
                          </button>
                        </div>
                      </div>
                    </div>

                    <div class="mt-5">
                      <label
                        class="mb-2 block text-sm font-semibold text-(--text-primary)"
                        >{{ ui('Project Name') }}
                        <span class="text-(--danger-color)">*</span></label
                      >
                      <input
                        v-model.trim="projectContext.project_name"
                        type="text"
                        :placeholder="ui('e.g. project_fe')"
                        :readonly="lockProjectContext"
                        :class="[
                          'w-full rounded-lg border bg-(--bg-primary) px-3 py-2.5 text-sm text-(--text-primary) outline-none focus:border-(--accent-color)',
                          projectNameError
                            ? 'border-(--danger-color)'
                            : 'border-(--border-color)',
                          lockProjectContext ? 'cursor-default' : '',
                        ]"
                        @input="handleProjectNameInput"
                      />
                      <p
                        v-if="projectNameError"
                        class="mt-2 text-xs text-(--danger-color)"
                      >
                        {{ projectNameError }}
                      </p>
                    </div>

                    <div
                      class="mt-5 grid gap-3 rounded-lg border border-(--border-color) bg-(--bg-primary) p-4 text-sm md:grid-cols-2"
                    >
                      <div>
                        <span
                          class="block text-xs font-semibold tracking-wide text-(--text-secondary) uppercase"
                          >{{ ui('Project Path') }}</span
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
                          >{{ ui('Project Metadata') }}</span
                        >
                        <p
                          class="mt-1 truncate font-mono text-(--text-primary)"
                          :title="projectContext.project_json_path"
                        >
                          {{ projectContext.project_json_path || '-' }}
                        </p>
                      </div>
                    </div>
                  </section>

                  <section
                    class="space-y-5 rounded-xl border border-(--border-color) bg-(--bg-secondary) p-5"
                  >
                    <div>
                      <label
                        class="mb-2 block text-sm font-semibold text-(--text-primary)"
                        >{{ ui('Workspace Name') }}
                        <span class="text-(--danger-color)">*</span></label
                      >
                      <input
                        v-model.trim="workspaceName"
                        type="text"
                        :placeholder="ui('e.g. ws_0001')"
                        :disabled="lockWorkspaceDirectory"
                        class="w-full rounded-lg border bg-(--bg-primary) px-3 py-2.5 text-sm text-(--text-primary) outline-none focus:border-(--accent-color)"
                        :class="
                          workspaceNameError
                            ? 'border-(--danger-color)'
                            : 'border-(--border-color)'
                        "
                        @input="workspaceNameTouched = true"
                      />
                      <p
                        v-if="workspaceNameError"
                        class="mt-2 text-xs text-(--danger-color)"
                      >
                        {{ workspaceNameError }}
                      </p>
                    </div>

                    <div>
                      <label
                        class="mb-2 block text-sm font-semibold text-(--text-primary)"
                        >{{ ui('Design Name') }}
                        <span class="text-(--danger-color)">*</span></label
                      >
                      <input
                        v-model.trim="config.parameters.design"
                        type="text"
                        :placeholder="ui('e.g. ysyx_00000000_soc')"
                        :readonly="
                          lockProjectContext ||
                          (projectContext.mode === 'select' &&
                            Boolean(selectedProjectManifest))
                        "
                        :class="[
                          'w-full rounded-lg border bg-(--bg-primary) px-3 py-2.5 text-sm text-(--text-primary) outline-none focus:border-(--accent-color)',
                          designNameError
                            ? 'border-(--danger-color)'
                            : 'border-(--border-color)',
                          lockProjectContext ||
                          (projectContext.mode === 'select' && selectedProjectManifest)
                            ? 'cursor-default'
                            : '',
                        ]"
                        @input="designNameTouched = true"
                      />
                      <p
                        v-if="designNameError"
                        class="mt-2 text-xs text-(--danger-color)"
                      >
                        {{ designNameError }}
                      </p>
                    </div>

                    <div>
                      <label
                        class="mb-2 block text-sm font-semibold text-(--text-primary)"
                        >{{ ui('Description') }}</label
                      >
                      <textarea
                        v-model="config.parameters.description"
                        rows="3"
                        :placeholder="ui('Briefly describe this frontend flow...')"
                        class="w-full resize-none rounded-lg border border-(--border-color) bg-(--bg-primary) px-3 py-2.5 text-sm text-(--text-primary) outline-none focus:border-(--accent-color)"
                      ></textarea>
                    </div>

                    <fieldset
                      class="space-y-3"
                      :disabled="designKindLocked || isLoadingProjectManifest"
                    >
                      <legend class="text-sm font-semibold text-(--text-primary)">
                        {{ ui('Design Type') }}
                      </legend>
                      <div class="grid gap-3 sm:grid-cols-2">
                        <label
                          v-for="option in [
                            {
                              value: 'cpu_core',
                              label: 'CPU Core',
                              detail:
                                'CPU verification with a SoC harness and simulation.',
                            },
                            {
                              value: 'generic_rtl',
                              label: 'General RTL',
                              detail: 'Static checks and optional testbench simulation.',
                            },
                          ] as const"
                          :key="option.value"
                          class="flex items-start gap-3 rounded-lg border border-(--border-color) p-3"
                        >
                          <input
                            type="radio"
                            name="frontend-design-kind"
                            :value="option.value"
                            :checked="designKind === option.value"
                            @change="setDesignKind(option.value)"
                          />
                          <span
                            ><strong class="block text-sm">{{ option.label }}</strong
                            ><span class="mt-1 block text-xs text-(--text-secondary)">{{
                              option.detail
                            }}</span></span
                          >
                        </label>
                      </div>
                      <p v-if="designKindLocked" class="text-xs text-(--text-secondary)">
                        {{
                          ui('The design type follows the existing project or workspace.')
                        }}
                      </p>
                    </fieldset>

                    <div>
                      <span
                        class="block text-xs font-semibold tracking-wide text-(--text-secondary) uppercase"
                        >{{ ui('Workspace Location') }}</span
                      >
                      <p
                        class="mt-1 truncate rounded-lg border border-(--border-color) bg-(--bg-primary) px-3 py-2.5 font-mono text-sm text-(--text-primary)"
                        :title="config.directory"
                      >
                        {{ config.directory || '-' }}
                      </p>
                      <p v-if="directoryError" class="mt-2 text-xs text-(--danger-color)">
                        {{ directoryError }}
                      </p>
                    </div>
                  </section>
                </div>
              </section>

              <section
                v-else-if="currentStep === 2"
                key="step2"
                class="mx-auto w-full max-w-3xl"
              >
                <div class="mb-8">
                  <h2 class="text-2xl font-bold text-(--text-primary)">
                    {{ isCpuCore ? ui('Verification Setup') : ui('RTL Setup') }}
                  </h2>
                  <p class="mt-2 text-(--text-secondary)">
                    {{
                      isCpuCore
                        ? ui('CPU source, harness, toolchain, and tests.')
                        : sharedRtl
                          ? ui('Choose an RTL version and configure this experiment.')
                          : ui('Select the RTL sources and their top module.')
                    }}
                  </p>
                </div>

                <FrontendRtlRevisionPicker
                  v-if="sharedRtl"
                  :key="projectContext.project_root"
                  v-model="rtlRevision"
                  :project-root="projectContext.project_root"
                  :locked="!!initialConfig?.replaceExistingWorkspace"
                />
                <GenericRtlSetup
                  v-if="!isCpuCore"
                  v-model:top-module="config.parameters.top_module"
                  v-model:clock="config.parameters.clock"
                  v-model:frequency="config.parameters.frequency_max"
                  v-model:filelist="config.filelist"
                  v-model:rtl-files="config.rtl_list"
                  v-model:import-mode="config.rtl_import_mode"
                  v-model:preserve-structure="config.rtl_preserve_structure"
                  v-model:scanning="scanning"
                  v-model:stimulus="config.parameters.testbench_stimulus"
                  v-model:reset="config.parameters.testbench_reset"
                  v-model:reference="config.parameters.testbench_reference"
                  v-model:suite="config.parameters.testbench_suite"
                  v-model:strict="config.parameters.testbench_strict"
                  v-model:overrides="config.parameters.design_parameters"
                  :issues="genericIssues"
                  :managed-sources="!!sharedRtl"
                />
                <div v-else-if="catalogLoading" class="state-panel">
                  <i class="ri-loader-4-line animate-spin"></i>
                  <span>{{ ui('Loading catalog') }}</span>
                </div>

                <div v-else-if="catalogUnavailable" class="state-panel failed">
                  <i class="ri-error-warning-line"></i>
                  <span>{{ catalogError || 'Frontend catalog is unavailable.' }}</span>
                  <button type="button" class="text-action" @click="loadCatalog">
                    {{ ui('Retry') }}
                  </button>
                </div>

                <div v-else class="space-y-8">
                  <section>
                    <div class="mb-3 flex items-center justify-between gap-3">
                      <label class="text-sm font-semibold text-(--text-primary)"
                        >CPU <span class="text-(--danger-color)">*</span></label
                      >
                      <span class="text-xs text-(--text-secondary)"
                        >{{ visibleCores.length }} {{ ui('options') }}</span
                      >
                    </div>
                    <div class="grid grid-cols-1 gap-3 md:grid-cols-2">
                      <CatalogCard
                        v-for="core in visibleCores"
                        :key="core.id"
                        :active="selectedCoreId === core.id"
                        :entry="core"
                        :compatibility="compatibilityFor(core.id, selectedSocHarnessId)"
                        icon="ri-cpu-line"
                        @select="selectCore(core.id)"
                      />
                    </div>
                  </section>

                  <section v-if="selectedCoreId === CUSTOM_FILELIST_ID" class="group">
                    <label
                      for="cpu-top-module"
                      class="mb-2 block text-sm font-semibold text-(--text-primary) transition-colors group-focus-within:text-(--text-primary)"
                    >
                      {{ ui('CPU Top Module') }}
                      <span class="text-(--danger-color)">*</span>
                    </label>
                    <input
                      id="cpu-top-module"
                      v-model.trim="config.parameters.cpu_top_module"
                      type="text"
                      autocomplete="off"
                      spellcheck="false"
                      :placeholder="ui('e.g. ysyx_00000000')"
                      :aria-invalid="Boolean(cpuTopModuleError)"
                      :class="[
                        'w-full rounded-xl border bg-(--bg-secondary) px-4 py-3.5 font-mono text-(--text-primary) transition-colors placeholder:text-(--text-secondary) focus:bg-(--bg-primary) focus:outline-none',
                        cpuTopModuleError
                          ? 'border-(--danger-color) focus:border-(--danger-color)'
                          : 'border-(--border-color) focus:border-(--accent-color)',
                      ]"
                    />
                    <p
                      v-if="cpuTopModuleError"
                      class="mt-2 flex items-center gap-1 text-xs text-(--danger-color)"
                    >
                      <i class="ri-error-warning-fill"></i> {{ cpuTopModuleError }}
                    </p>
                    <p v-else class="mt-2 text-xs text-(--text-secondary)">
                      {{
                        ui(
                          'This must match the module declaration in the selected CPU sources.',
                        )
                      }}
                    </p>
                  </section>

                  <section
                    v-if="selectedCore?.requires_filelist !== false"
                    class="cpu-source-setup"
                  >
                    <div
                      class="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between"
                    >
                      <div>
                        <label class="text-sm font-semibold text-(--text-primary)"
                          >{{ ui('CPU Design Files') }}
                          <span class="text-(--danger-color)">*</span></label
                        >
                        <p class="mt-1 text-xs text-(--text-secondary)">
                          {{
                            ui(
                              'Provide an existing filelist or select the RTL files directly.',
                            )
                          }}
                        </p>
                      </div>
                      <div
                        class="cpu-source-mode"
                        :aria-label="ui('CPU design file input method')"
                      >
                        <button
                          type="button"
                          :class="{ active: cpuSourceMode === 'filelist' }"
                          @click="selectCpuSourceMode('filelist')"
                        >
                          <i class="ri-file-list-3-line"></i>
                          <span>{{ ui('Use filelist') }}</span>
                        </button>
                        <button
                          type="button"
                          :class="{ active: cpuSourceMode === 'files' }"
                          @click="selectCpuSourceMode('files')"
                        >
                          <i class="ri-folder-open-line"></i>
                          <span>{{ ui('Select RTL files') }}</span>
                        </button>
                      </div>
                    </div>

                    <div v-if="cpuSourceMode === 'filelist'" class="mt-5">
                      <PathPicker
                        :label="ui('CPU Source Filelist')"
                        required
                        icon="ri-file-list-3-line"
                        :model-value="config.parameters.cpu_filelist"
                        @browse="selectCpuFilelist"
                      />
                    </div>

                    <div v-else class="cpu-source-browser">
                      <div class="cpu-source-actions">
                        <div class="cpu-source-icon">
                          <i class="ri-folder-code-line"></i>
                        </div>
                        <div>
                          <strong>{{ ui('Choose CPU RTL sources') }}</strong>
                          <p>
                            {{
                              ui(
                                'Open a source folder and select the Verilog, SystemVerilog, and header files that make up your CPU.',
                              )
                            }}
                          </p>
                        </div>
                        <button
                          type="button"
                          class="cpu-source-primary-action"
                          @click="selectCpuRtlFiles"
                        >
                          <i class="ri-folder-open-line"></i>
                          {{
                            selectedCpuRtlFiles.length
                              ? ui('Add files')
                              : ui('Choose files')
                          }}
                        </button>
                        <button
                          v-if="selectedCpuRtlFiles.length"
                          type="button"
                          class="cpu-source-clear-action"
                          @click="clearCpuRtlFiles"
                        >
                          {{ ui('Clear selection') }}
                        </button>
                        <div class="cpu-source-summary">
                          <span>{{ ui('Accepted formats') }}</span>
                          <strong>{{ ui('.v / .sv / headers') }}</strong>
                          <span>{{ ui('Selected') }}</span>
                          <strong
                            >{{ selectedCpuRtlFiles.length }} {{ ui('files') }}</strong
                          >
                        </div>
                      </div>

                      <div class="cpu-source-selection">
                        <div class="cpu-source-selection-head">
                          <div>
                            <strong>{{ ui('Selected files') }}</strong>
                            <span>{{
                              selectedCpuRtlFiles.length
                                ? ui('Ready for interface validation')
                                : ui('No RTL files selected')
                            }}</span>
                          </div>
                          <span class="cpu-source-count">{{
                            selectedCpuRtlFiles.length
                          }}</span>
                        </div>

                        <div v-if="!selectedCpuRtlFiles.length" class="cpu-source-empty">
                          <i class="ri-file-add-line"></i>
                          <span>{{
                            ui('Your selected source files will appear here.')
                          }}</span>
                        </div>
                        <div v-else class="custom-scrollbar cpu-source-file-list">
                          <div
                            v-for="file in selectedCpuRtlFiles"
                            :key="file"
                            class="cpu-source-file-row"
                          >
                            <i :class="cpuRtlFileIcon(file)"></i>
                            <div>
                              <strong :title="file">{{ cpuRtlFileName(file) }}</strong>
                              <span :title="cpuRtlFileDirectory(file)">{{
                                cpuRtlFileDirectory(file)
                              }}</span>
                            </div>
                            <button
                              type="button"
                              :title="ui('Remove file')"
                              @click="removeCpuRtlFile(file)"
                            >
                              <i class="ri-close-line"></i>
                            </button>
                          </div>
                        </div>

                        <div class="cpu-source-selection-footer">
                          <span v-if="cpuSelectionMessage" class="cpu-source-message">{{
                            cpuSelectionMessage
                          }}</span>
                          <button
                            type="button"
                            class="cpu-source-confirm"
                            :disabled="
                              !selectedCpuRtlFiles.length || cpuSelectionConfirming
                            "
                            @click="confirmCpuRtlSelection"
                          >
                            <i
                              v-if="cpuSelectionConfirming"
                              class="ri-loader-4-line animate-spin"
                            ></i>
                            <i v-else class="ri-check-line"></i>
                            {{
                              cpuSelectionConfirming
                                ? 'Validating...'
                                : ui('Confirm selection')
                            }}
                          </button>
                        </div>
                      </div>
                    </div>

                    <p
                      v-if="selectedCoreId === CUSTOM_FILELIST_ID"
                      class="mt-3 text-xs leading-relaxed text-(--text-secondary)"
                    >
                      {{ ui('The selected CPU sources must define exactly one') }}
                      <code>{{ config.parameters.cpu_top_module }}</code>
                      {{
                        ui(
                          'module with the YSYX BlackBox interface shown below. Source filenames are unrestricted.',
                        )
                      }}
                    </p>
                  </section>

                  <section>
                    <div class="mb-3 flex items-center justify-between gap-3">
                      <label class="text-sm font-semibold text-(--text-primary)"
                        >{{ ui('SoC Harness') }}
                        <span class="text-(--danger-color)">*</span></label
                      >
                      <span class="text-xs text-(--text-secondary)"
                        >{{ visibleSocHarnesses.length }} {{ ui('options') }}</span
                      >
                    </div>
                    <div class="grid grid-cols-1 gap-3 md:grid-cols-2">
                      <CatalogCard
                        v-for="soc in visibleSocHarnesses"
                        :key="soc.id"
                        :active="selectedSocHarnessId === soc.id"
                        :entry="soc"
                        :compatibility="compatibilityFor(selectedCoreId, soc.id)"
                        icon="ri-layout-grid-line"
                        @select="selectSocHarness(soc.id)"
                      />
                    </div>
                  </section>

                  <section class="grid grid-cols-1 gap-6 md:grid-cols-2">
                    <div>
                      <label
                        class="mb-3 block text-sm font-semibold text-(--text-primary)"
                        >{{ ui('Toolchain') }}</label
                      >
                      <div class="space-y-2">
                        <button
                          v-for="toolchain in visibleToolchains"
                          :key="toolchain.id"
                          type="button"
                          class="option-row"
                          :class="{ active: selectedToolchainId === toolchain.id }"
                          @click="selectToolchain(toolchain.id)"
                        >
                          <span>
                            <strong>{{ toolchain.name }}</strong>
                            <small>{{ toolchain.id }}</small>
                          </span>
                          <StatusPill :status="toolchain.status" />
                          <i
                            v-if="selectedToolchainId === toolchain.id"
                            class="ri-check-line"
                          ></i>
                        </button>
                      </div>
                    </div>

                    <div>
                      <label
                        class="mb-3 block text-sm font-semibold text-(--text-primary)"
                        >{{ ui('Test Suite') }}</label
                      >
                      <div class="space-y-2">
                        <button
                          v-for="suite in visibleTestSuites"
                          :key="suite.id"
                          type="button"
                          class="option-row"
                          :class="{ active: selectedTestSuiteId === suite.id }"
                          @click="selectTestSuite(suite.id)"
                        >
                          <span>
                            <strong>{{ suite.name }}</strong>
                            <small>{{ suite.id }}</small>
                          </span>
                          <StatusPill :status="suite.status" />
                          <i
                            v-if="selectedTestSuiteId === suite.id"
                            class="ri-check-line"
                          ></i>
                        </button>
                      </div>
                    </div>
                  </section>

                  <section
                    v-if="showCpuTopContract"
                    id="cpu-top-io-contract"
                    ref="cpuTopContractRef"
                    tabindex="-1"
                    class="cpu-top-contract"
                  >
                    <div
                      class="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between"
                    >
                      <div>
                        <div
                          class="flex items-center gap-2 text-sm font-bold text-(--text-primary)"
                        >
                          <i class="ri-code-box-line text-(--text-primary)"></i>
                          <span>{{ ui('CPU Top IO Contract') }}</span>
                        </div>
                        <p class="mt-1 text-xs text-(--text-secondary)">
                          {{
                            ui(
                              'The user CPU filelist must define this exact CPU top module interface.',
                            )
                          }}
                        </p>
                      </div>
                      <div class="grid min-w-0 grid-cols-2 gap-2 text-xs sm:grid-cols-3">
                        <div class="cpu-top-contract-metric">
                          <span>{{ ui('Module') }}</span>
                          <strong>{{ requiredCpuTopModule }}</strong>
                        </div>
                        <div class="cpu-top-contract-metric">
                          <span>{{ ui('IO Count') }}</span>
                          <strong>{{ cpuTopPortCount }} {{ ui('ports') }}</strong>
                        </div>
                        <div class="cpu-top-contract-metric col-span-2 sm:col-span-1">
                          <span>{{ ui('Match') }}</span>
                          <strong>{{ ui('Name + direction + width') }}</strong>
                        </div>
                      </div>
                    </div>

                    <div
                      v-if="showAddressContract"
                      class="mt-4 grid grid-cols-1 gap-2 text-xs sm:grid-cols-3"
                    >
                      <div class="cpu-top-contract-metric">
                        <span>{{ ui('CPU Reset PC') }}</span>
                        <strong>{{ requiredCpuResetVector || '-' }}</strong>
                      </div>
                      <div class="cpu-top-contract-metric">
                        <span>{{ ui('Program Link Base') }}</span>
                        <strong>{{ defaultProgramLinkBase || '-' }}</strong>
                      </div>
                      <div class="cpu-top-contract-metric">
                        <span>{{ ui('Boot Payload Base') }}</span>
                        <strong>{{ bootloaderPayloadLinkBase || '-' }}</strong>
                      </div>
                    </div>

                    <div
                      class="mt-4 overflow-hidden rounded-xl border border-(--border-color) bg-(--bg-primary)"
                    >
                      <div
                        class="flex items-center justify-between gap-3 border-b border-(--border-color) px-4 py-2.5"
                      >
                        <span
                          class="text-xs font-semibold tracking-wide text-(--text-secondary) uppercase"
                          >{{ requiredCpuTopModule }}.sv</span
                        >
                        <span class="text-xs font-medium text-(--text-secondary)">{{
                          ui('module and complete IO contract must match')
                        }}</span>
                      </div>
                      <pre
                        class="custom-scrollbar max-h-72 overflow-auto p-4 text-[11px] leading-relaxed text-(--text-primary)"
                      ><code>{{ cpuTopExample }}</code></pre>
                    </div>
                  </section>

                  <section class="validation-panel" :class="validationPanelClass">
                    <div class="validation-head">
                      <i :class="validationIcon"></i>
                      <div>
                        <strong>{{ validationTitle }}</strong>
                        <span>{{ validationSummary }}</span>
                      </div>
                    </div>
                    <div v-if="validationIssues.length" class="validation-issues">
                      <div
                        v-for="issue in validationIssues"
                        :key="`${issue.code}:${issue.field}:${issue.message}`"
                        class="validation-issue"
                        :class="issue.severity"
                      >
                        <i
                          :class="
                            issue.severity === 'error'
                              ? 'ri-close-circle-line'
                              : 'ri-alert-line'
                          "
                        ></i>
                        <span>{{ issue.message }}</span>
                      </div>
                    </div>
                  </section>
                </div>
              </section>

              <section v-else key="step3" class="mx-auto w-full max-w-2xl">
                <div class="mb-10 text-center">
                  <div
                    class="mx-auto mb-4 flex h-16 w-16 items-center justify-center rounded-full border"
                    :class="
                      validationOk
                        ? 'border-(--success-color) bg-(--success-bg)'
                        : 'border-(--danger-color) bg-(--danger-bg)'
                    "
                  >
                    <i
                      :class="
                        validationOk
                          ? 'ri-check-double-line text-(--success-color)'
                          : 'ri-error-warning-line text-(--danger-color)'
                      "
                      class="text-3xl"
                    ></i>
                  </div>
                  <h2 class="text-2xl font-bold text-(--text-primary)">
                    {{ ui('Review & Create') }}
                  </h2>
                  <p class="mt-2 text-(--text-secondary)">{{ validationSummary }}</p>
                </div>

                <div class="space-y-5">
                  <ReviewSection
                    :title="ui('Project details')"
                    icon="ri-folder-info-line"
                    @edit="jumpToStep(1)"
                  >
                    <ReviewItem
                      :label="ui('Project Name')"
                      :value="projectContext.project_name || '-'"
                    />
                    <ReviewItem
                      :label="ui('Project Mode')"
                      :value="
                        projectContext.mode === 'create'
                          ? 'Create Project'
                          : 'Select Project'
                      "
                    />
                    <ReviewItem
                      :label="ui('Project Root')"
                      :value="projectContext.project_root || '-'"
                      monospace
                      wide
                    />
                    <ReviewItem
                      :label="ui('Workspace Name')"
                      :value="workspaceName || '-'"
                    />
                    <ReviewItem
                      :label="ui('Design Name')"
                      :value="config.parameters.design || '-'"
                    />
                    <ReviewItem
                      :label="ui('Workspace Location')"
                      :value="config.directory || '-'"
                      monospace
                      wide
                    />
                  </ReviewSection>

                  <ReviewSection
                    v-if="isCpuCore"
                    :title="ui('Verification setup')"
                    icon="ri-file-list-3-line"
                    @edit="jumpToStep(2)"
                  >
                    <ReviewItem
                      :label="ui('CPU Source')"
                      :value="selectedCore?.name || '-'"
                    />
                    <ReviewItem
                      v-if="selectedCoreId === CUSTOM_FILELIST_ID"
                      :label="ui('CPU Top Module')"
                      :value="requiredCpuTopModule || '-'"
                      monospace
                    />
                    <ReviewItem
                      :label="ui('Core Capability')"
                      :value="
                        capabilityLabel(
                          validation?.normalized.core_capability ||
                            selectedCore?.integration_level,
                        )
                      "
                    />
                    <ReviewItem
                      :label="ui('SoC Harness')"
                      :value="selectedSocHarness?.name || '-'"
                    />
                    <ReviewItem label="Combination" :value="combinationSummary" wide />
                    <ReviewItem
                      :label="ui('Compatible Tests')"
                      :value="compatibleTestSuitesLabel"
                    />
                    <ReviewItem
                      :label="ui('Toolchain')"
                      :value="selectedToolchain?.name || '-'"
                    />
                    <ReviewItem
                      :label="ui('Test Suite')"
                      :value="selectedTestSuite?.name || '-'"
                    />
                    <ReviewItem
                      :label="ui('CPU Input Method')"
                      :value="cpuSourceMethodLabel"
                    />
                    <ReviewItem
                      :label="ui('CPU Design Files')"
                      :value="cpuSourceReviewValue"
                      monospace
                      wide
                    />
                    <ReviewItem
                      :label="ui('CPU Reset PC')"
                      :value="requiredCpuResetVector || '-'"
                      monospace
                    />
                    <ReviewItem
                      :label="ui('Program Link Base')"
                      :value="defaultProgramLinkBase || '-'"
                      monospace
                    />
                    <ReviewItem
                      :label="ui('Boot Payload Base')"
                      :value="bootloaderPayloadLinkBase || '-'"
                      monospace
                      wide
                    />
                    <ReviewItem
                      :label="ui('Default Flow')"
                      value="prepare -> review -> elab -> lint -> sim"
                      monospace
                      wide
                    />
                  </ReviewSection>

                  <ReviewSection
                    v-if="!isCpuCore"
                    :title="ui('General RTL setup')"
                    icon="ri-code-box-line"
                    @edit="jumpToStep(2)"
                  >
                    <ReviewItem
                      :label="ui('Top Module')"
                      :value="config.parameters.top_module"
                      monospace
                    />
                    <ReviewItem
                      :label="ui('Clock')"
                      :value="config.parameters.clock || 'Not specified'"
                    />
                    <ReviewItem
                      :label="ui('Frequency (MHz)')"
                      :value="String(config.parameters.frequency_max)"
                    />
                    <ReviewItem
                      v-if="sharedRtl"
                      :label="ui('RTL Version')"
                      :value="rtlRevision || ui('Working tree')"
                      monospace
                      wide
                    />
                    <ReviewItem
                      v-else-if="!config.filelist"
                      :label="ui('Import')"
                      :value="
                        (config.rtl_import_mode === 'copy' ? ui('Copy') : ui('Link')) +
                        ' · ' +
                        (config.rtl_preserve_structure
                          ? ui('Keep folders')
                          : ui('Flat folders')) +
                        ' · ' +
                        ui(
                          config.rtl_list.length === 1 ? '{0} file' : '{0} files',
                          config.rtl_list.length,
                        )
                      "
                      wide
                    />
                    <ReviewItem
                      v-if="!sharedRtl"
                      :label="ui('RTL Sources')"
                      :value="config.filelist || config.rtl_list.join(', ')"
                      wide
                      monospace
                    />
                    <ReviewItem
                      v-if="config.parameters.testbench_suite"
                      label="Verification Suite"
                      :value="config.parameters.testbench_suite"
                      wide
                      monospace
                    />
                    <template v-if="generatedStimulus">
                      <ReviewItem
                        label="Stimulus"
                        :value="config.parameters.testbench_stimulus || ''"
                      />
                      <ReviewItem
                        label="Output comparison"
                        :value="config.parameters.testbench_reference || 'off'"
                      />
                      <ReviewItem
                        v-if="config.parameters.testbench_reset"
                        label="Reset"
                        :value="config.parameters.testbench_reset"
                      />
                    </template>
                    <ReviewItem
                      v-if="config.parameters.design_parameters?.length"
                      label="Design Parameters"
                      :value="config.parameters.design_parameters.join(', ')"
                      wide
                      monospace
                    />
                    <ReviewItem
                      label="Flow"
                      :value="
                        config.parameters.testbench_suite || generatedStimulus
                          ? 'prepare → review → elab → lint → sim'
                          : 'prepare → review → elab → lint'
                      "
                      wide
                    />
                  </ReviewSection>
                  <section
                    v-if="validationIssues.length"
                    class="validation-panel"
                    :class="validationPanelClass"
                  >
                    <div class="validation-head">
                      <i :class="validationIcon"></i>
                      <div>
                        <strong>{{ validationTitle }}</strong>
                        <span>{{ validationSummary }}</span>
                      </div>
                    </div>
                    <div class="validation-issues">
                      <div
                        v-for="issue in validationIssues"
                        :key="`${issue.code}:${issue.field}:${issue.message}`"
                        class="validation-issue"
                        :class="issue.severity"
                      >
                        <i
                          :class="
                            issue.severity === 'error'
                              ? 'ri-close-circle-line'
                              : 'ri-alert-line'
                          "
                        ></i>
                        <span>{{ issue.message }}</span>
                      </div>
                    </div>
                  </section>
                </div>
              </section>
            </Transition>
          </div>

          <div
            class="flex shrink-0 items-center justify-between border-t border-(--border-color) bg-(--bg-primary) px-6 py-3 md:px-8"
          >
            <button
              v-if="currentStep > 1"
              class="flex cursor-pointer items-center gap-2 rounded-md border border-(--border-color) bg-(--bg-secondary) px-3 py-1.5 text-sm font-semibold text-(--text-primary) transition-colors hover:bg-(--bg-secondary)"
              @click="prevStep"
            >
              <i class="ri-arrow-left-line"></i>
              {{ ui('Back') }}
            </button>
            <div v-else></div>

            <div class="flex items-center gap-2">
              <button
                class="cursor-pointer rounded-md px-3 py-1.5 text-sm font-semibold text-(--text-secondary) transition-colors hover:bg-(--bg-secondary) hover:text-(--text-primary) disabled:cursor-not-allowed disabled:bg-(--bg-tertiary) disabled:text-(--text-secondary)"
                :disabled="isCreating"
                @click="requestClose"
              >
                {{ ui('Cancel') }}
              </button>

              <button
                v-if="currentStep < FINAL_STEP"
                class="flex cursor-pointer items-center gap-2 rounded-md bg-(--accent-action) px-3 py-1.5 text-sm font-semibold text-(--accent-text) hover:outline hover:outline-(--accent-color) disabled:cursor-not-allowed disabled:bg-(--bg-tertiary) disabled:text-(--text-secondary)"
                :disabled="!canProceed"
                @click="nextStep"
              >
                {{ ui('Continue') }}
                <i class="ri-arrow-right-line"></i>
              </button>

              <button
                v-else
                class="flex cursor-pointer items-center gap-2 rounded-md bg-(--accent-action) px-3 py-1.5 text-sm font-bold text-(--accent-text) hover:outline hover:outline-(--accent-color) disabled:cursor-not-allowed disabled:bg-(--bg-tertiary) disabled:text-(--text-secondary)"
                :disabled="isCreating || !canProceed"
                @click="createProject"
              >
                <i v-if="isCreating" class="ri-loader-4-line animate-spin"></i>
                <i v-else class="ri-rocket-line"></i>
                {{
                  initialConfig?.replaceExistingWorkspace
                    ? isCreating
                      ? ui('Saving Changes...')
                      : ui('Save Changes')
                    : isCreating
                      ? ui('Creating Workspace...')
                      : ui('Create Workspace')
                }}
              </button>
            </div>
          </div>
        </main>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ui } from '@/i18n/messages'

import {
  computed,
  defineComponent,
  h,
  nextTick,
  onMounted,
  onUnmounted,
  ref,
  watch,
} from 'vue'
import {
  listFrontendCatalogApi,
  validateFrontendConfigApi,
  type FrontendCatalogEntry,
  type FrontendCatalogPayload,
  type FrontendCompatibilityEntry,
  type FrontendValidationIssue,
  type FrontendValidationRequest,
  type FrontendValidationResult,
} from '@/api/frontendCatalog'
import { getDesktopApi } from '@/platform/desktop'
import FrontendExperimentalBanner from '@/components/frontend/FrontendExperimentalBanner.vue'
import { loadProjectHistory } from '@/utils/projectHistory'
import { readProjectManagementManifest } from '@/utils/projectManagementRead'
import {
  frontendDesignKindFromConfig,
  type FrontendDesignKind,
  type ProjectManifest,
} from '@ecos-studio/shared'
import GenericRtlSetup from './frontend/GenericRtlSetup.vue'
import FrontendRtlRevisionPicker from './frontend/FrontendRtlRevisionPicker.vue'
import {
  genericRtlInputIssues,
  genericRtlParameters,
} from '@/utils/frontendWorkspaceConfig'
import type { Project, WorkspaceConfig } from '../types'
import {
  formatCpuTopModule,
  isVerilogIdentifier,
  normalizeCpuPortContract,
  YSYX_BLACKBOX_CPU_PORT_CONTRACT,
} from './frontendCpuContract'

const FINAL_STEP = 3
const CUSTOM_FILELIST_ID = 'custom-filelist'
const LEGACY_STANDARD_CPU_FILELIST_ID = 'standard-cpu-filelist'
type CpuSourceMode = 'filelist' | 'files'
type ProjectMode = 'select' | 'create'
const CUSTOM_CPU_TOP_MODULE = 'cpu_top'
const CUSTOM_CPU_RESET_VECTOR = '0x20000000'
const CUSTOM_CPU_TOP_PORT_CONTRACT = YSYX_BLACKBOX_CPU_PORT_CONTRACT

interface FrontendParameters extends Record<string, unknown> {
  design: string
  description: string
  top_module: string
  testbench_stimulus?: string
  testbench_reset?: string
  testbench_reference?: string
  testbench_suite?: string
  testbench_strict?: boolean
  design_parameters?: string[]
  cpu_top_module: string
  clock: string
  frequency_max: number
  cpu_filelist: string
  soc_variant: string
  soc_harness_id: string
  frontend_core_id: string
  toolchain_id: string
  test_suite_id: string
}

interface FrontendWorkspaceConfig extends WorkspaceConfig {
  designTool: 'frontend'
  parameters: FrontendParameters
}

interface ProjectContext {
  mode: ProjectMode
  project_name: string
  project_root: string
  project_json_path: string
  project_id?: string
}

interface Emits {
  (e: 'close'): void
  (e: 'create', config: WorkspaceConfig): void
}

interface Props {
  creating?: boolean
  initialConfig?: Partial<WorkspaceConfig>
  lockProjectContext?: boolean
  lockWorkspaceDirectory?: boolean
}

const props = withDefaults(defineProps<Props>(), {
  creating: false,
  lockProjectContext: false,
  lockWorkspaceDirectory: false,
})
const emit = defineEmits<Emits>()

function createEmptyCatalog(): FrontendCatalogPayload {
  return {
    version: 1,
    defaults: {
      core_id: '',
      soc_harness_id: '',
      toolchain_id: '',
      test_suite_id: '',
    },
    cores: [],
    soc_harnesses: [],
    toolchains: [],
    test_suites: [],
    compatibility: [],
  }
}

const isWizardMaximized = ref(false)
const scanning = ref(false)
const currentStep = ref(1)
const highestStep = ref(1)
const isCreating = computed(() => props.creating)
const lockWorkspaceDirectory = computed(() =>
  Boolean(props.lockWorkspaceDirectory && props.initialConfig?.directory),
)
const standaloneWorkspace = computed(
  () =>
    lockWorkspaceDirectory.value &&
    Boolean(props.initialConfig?.replaceExistingWorkspace) &&
    !props.initialConfig?.project_context,
)
const lockProjectContext = computed(
  () => props.lockProjectContext || lockWorkspaceDirectory.value,
)
const catalogLoading = ref(false)
const catalogError = ref('')
const validationBusy = ref(false)
const validation = ref<FrontendValidationResult | null>(null)
const validationFallbackIssues = ref<FrontendValidationIssue[]>([])
const wizardScrollRef = ref<HTMLElement | null>(null)
const cpuTopContractRef = ref<HTMLElement | null>(null)
const selectedCoreId = ref(
  String(
    props.initialConfig?.parameters?.frontend_core_id ||
      props.initialConfig?.parameters?.core_id ||
      '',
  ),
)
const selectedSocHarnessId = ref(
  String(props.initialConfig?.parameters?.soc_harness_id || ''),
)
const selectedToolchainId = ref(
  String(props.initialConfig?.parameters?.toolchain_id || ''),
)
const selectedTestSuiteId = ref(
  String(props.initialConfig?.parameters?.test_suite_id || ''),
)
const cpuSourceMode = ref<CpuSourceMode>(
  props.initialConfig?.cpu_rtl_files?.length ? 'files' : 'filelist',
)
const selectedCpuRtlFiles = ref<string[]>([...(props.initialConfig?.cpu_rtl_files ?? [])])
const cpuSelectionConfirming = ref(false)
const cpuSelectionMessage = ref('')
const projectHistory = ref<Project[]>([])
const isLoadingProjectHistory = ref(false)
const projectHistoryError = ref('')
const projectManifestError = ref('')
const isLoadingProjectManifest = ref(false)
const selectedProjectManifest = ref<ProjectManifest | null>(null)
const initialProjectRoot = normalizePath(
  props.initialConfig?.project_context?.project_root ||
    parentPath(props.initialConfig?.directory || ''),
)
const projectContext = ref<ProjectContext>({
  mode: lockProjectContext.value
    ? 'select'
    : props.initialConfig?.project_context?.mode || 'select',
  project_name:
    props.initialConfig?.project_context?.project_name ||
    basenamePath(initialProjectRoot),
  project_root: initialProjectRoot,
  project_json_path:
    props.initialConfig?.project_context?.project_json_path ||
    (initialProjectRoot ? joinPath(initialProjectRoot, 'project.json') : ''),
  project_id: props.initialConfig?.project_context?.project_id,
})
const projectParentPath = ref(parentPath(initialProjectRoot))
const initialWorkspaceName = basenamePath(props.initialConfig?.directory || '')
const workspaceName = ref(initialWorkspaceName || 'ws_0001')
const workspaceNameTouched = ref(Boolean(initialWorkspaceName))
const designNameTouched = ref(
  Boolean(String(props.initialConfig?.parameters?.design || '').trim()),
)
let validationToken = 0
let cpuTopContractScrollPending = false
let projectManifestLoadGeneration = 0

const steps = computed(() => [
  { id: 1, title: ui('Project Setup') },
  { id: 2, title: isCpuCore.value ? ui('Verification Setup') : ui('RTL Setup') },
  { id: 3, title: ui('Review & Create') },
])

const catalog = ref<FrontendCatalogPayload>(createEmptyCatalog())

const config = ref<FrontendWorkspaceConfig>(
  createFrontendWorkspaceConfig(props.initialConfig),
)

const designKind = computed(() => frontendDesignKindFromConfig(config.value))
const isCpuCore = computed(() => designKind.value === 'cpu_core')
const generatedStimulus = computed(() => {
  const mode = config.value.parameters.testbench_stimulus
  return Boolean(mode && mode !== 'off')
})
const rtlRevision = ref('')
const managedProject = computed(
  () =>
    !standaloneWorkspace.value &&
    (!lockWorkspaceDirectory.value ||
      parentPath(config.value.directory) === projectContext.value.project_root),
)
const sharedRtl = computed(() => {
  if (isCpuCore.value || !managedProject.value) return null
  const base = selectedProjectManifest.value?.base_design
  if (!base?.rtl_list?.length || base.filelist) return null
  if (
    props.initialConfig?.replaceExistingWorkspace &&
    !props.initialConfig.parameters?.rtl_project_root
  )
    return null
  return base.rtl_list
})
const rtlConfig = computed(() => {
  const draft = config.value
  if (!sharedRtl.value) return draft
  return {
    ...draft,
    rtl_list: [...sharedRtl.value],
    rtl_import_mode: 'link' as const,
    filelist: '',
  }
})
const genericIssues = computed(() => genericRtlInputIssues(rtlConfig.value))
const designKindLocked = computed(() =>
  Boolean(
    props.initialConfig?.replaceExistingWorkspace ||
    selectedProjectManifest.value?.workspaces.length ||
    selectedProjectManifest.value?.base_design.frontend_design_kind ||
    selectedProjectManifest.value?.base_design.parameters?.frontend_design_kind,
  ),
)
const profileInputs = new Map<FrontendDesignKind, { top: string; clock: string }>()
function setDesignKind(kind: FrontendDesignKind) {
  if (kind === designKind.value) return
  profileInputs.set(designKind.value, {
    top: config.value.parameters.top_module,
    clock: config.value.parameters.clock,
  })
  config.value.frontend_design_kind = kind
  config.value.parameters.frontend_design_kind = kind
  const saved = profileInputs.get(kind)
  config.value.parameters.top_module =
    saved?.top ?? (kind === 'generic_rtl' ? 'top' : 'ecos_sim_top')
  config.value.parameters.clock = saved?.clock ?? (kind === 'generic_rtl' ? '' : 'clk')
  highestStep.value = currentStep.value
  syncParameters()
  if (kind === 'cpu_core' && !catalogLoading.value && !catalog.value.cores.length) {
    void loadCatalog()
  } else {
    void refreshValidation()
  }
}

function createFrontendWorkspaceConfig(
  initialConfig?: Partial<WorkspaceConfig>,
): FrontendWorkspaceConfig {
  const kind = frontendDesignKindFromConfig(initialConfig)
  const generic = kind === 'generic_rtl'
  return {
    ...initialConfig,
    directory: initialConfig?.directory ?? '',
    designTool: 'frontend',
    frontend_design_kind: kind,
    filelist:
      initialConfig?.filelist ??
      (generic ? String(initialConfig?.parameters?.input_filelist || '') : ''),
    pdk: initialConfig?.pdk ?? '',
    pdk_root: initialConfig?.pdk_root ?? '',
    parameters: {
      design: '',
      description: '',
      top_module: generic ? 'top' : 'ecos_sim_top',
      cpu_top_module: CUSTOM_CPU_TOP_MODULE,
      clock: generic ? '' : 'clk',
      frequency_max: 100,
      cpu_filelist: '',
      soc_variant: '',
      soc_harness_id: '',
      frontend_core_id: '',
      toolchain_id: '',
      test_suite_id: '',
      ...initialConfig?.parameters,
      frontend_design_kind: kind,
    },
    origin_def: initialConfig?.origin_def ?? '',
    origin_verilog: generic ? '' : (initialConfig?.origin_verilog ?? ''),
    rtl_import_mode: initialConfig?.rtl_import_mode ?? 'link',
    rtl_preserve_structure: initialConfig?.rtl_preserve_structure ?? true,
    rtl_list: [
      ...(initialConfig?.rtl_list ?? []),
      ...(generic && initialConfig?.origin_verilog && !initialConfig.filelist
        ? [initialConfig.origin_verilog]
        : []),
    ],
    project_context: initialConfig?.project_context,
  }
}

const selectedCore = computed(() =>
  normalizeCoreEntry(entryById(catalog.value.cores, selectedCoreId.value)),
)
const selectedSocHarness = computed(() =>
  entryById(catalog.value.soc_harnesses, selectedSocHarnessId.value),
)
const selectedToolchain = computed(() =>
  entryById(catalog.value.toolchains, selectedToolchainId.value),
)
const selectedTestSuite = computed(() =>
  entryById(catalog.value.test_suites, selectedTestSuiteId.value),
)
const selectedCompatibility = computed(() =>
  compatibilityFor(selectedCoreId.value, selectedSocHarnessId.value),
)
const requiresCpuInput = computed(() => selectedCore.value?.requires_filelist !== false)
const effectiveCpuFilelist = computed(() => {
  if (cpuSourceMode.value === 'files') return ''
  return (
    config.value.parameters.cpu_filelist ||
    validation.value?.normalized?.cpu_filelist ||
    stringField(selectedCore.value, 'cpu_filelist') ||
    ''
  )
})
const cpuSourceMethodLabel = computed(() => {
  if (selectedCore.value?.requires_filelist === false) return 'Built-in CPU RTL'
  return cpuSourceMode.value === 'files' ? 'Selected RTL files' : 'Existing filelist'
})
const cpuSourceReviewValue = computed(() => {
  if (selectedCore.value?.requires_filelist === false)
    return (
      stringField(selectedCore.value, 'cpu_filelist') || 'Bundled with the CPU adapter'
    )
  if (cpuSourceMode.value === 'files')
    return `${selectedCpuRtlFiles.value.length} RTL files selected`
  return effectiveCpuFilelist.value || '-'
})
const configuredCpuTopModule = computed(() =>
  config.value.parameters.cpu_top_module.trim(),
)
const requiredCpuTopModule = computed(
  () =>
    (selectedCoreId.value === CUSTOM_FILELIST_ID
      ? configuredCpuTopModule.value
      : validation.value?.normalized?.required_cpu_top_module ||
        selectedCore.value?.required_cpu_top_module) || '',
)
const requiredCpuTopPortContract = computed(() =>
  normalizeCpuPortContract(
    validation.value?.normalized?.required_cpu_top_port_contract ||
      selectedCore.value?.required_cpu_top_port_contract,
  ),
)
const showCpuTopContract = computed(
  () =>
    selectedCoreId.value === CUSTOM_FILELIST_ID &&
    Boolean(requiredCpuTopModule.value && requiredCpuTopPortContract.value.length),
)
const cpuTopExample = computed(() =>
  formatCpuTopModule(requiredCpuTopModule.value, requiredCpuTopPortContract.value),
)
const cpuTopPortCount = computed(() => requiredCpuTopPortContract.value.length)
const requiredCpuResetVector = computed(
  () =>
    validation.value?.normalized?.required_cpu_reset_vector ||
    selectedCore.value?.cpu_reset_vector ||
    validation.value?.normalized?.soc_cpu_reset_vector ||
    selectedSocHarness.value?.cpu_reset_vector ||
    '',
)
const defaultProgramLinkBase = computed(
  () =>
    validation.value?.normalized?.core_sim_program_link_base ||
    selectedCore.value?.sim_program_link_base ||
    validation.value?.normalized?.soc_default_program_link_base ||
    selectedSocHarness.value?.default_program_link_base ||
    '',
)
const bootloaderPayloadLinkBase = computed(
  () =>
    validation.value?.normalized?.soc_bootloader_payload_link_base ||
    selectedSocHarness.value?.bootloader_payload_link_base ||
    '',
)
const showAddressContract = computed(() =>
  Boolean(
    requiredCpuResetVector.value ||
    defaultProgramLinkBase.value ||
    bootloaderPayloadLinkBase.value,
  ),
)
const combinationSummary = computed(
  () =>
    validation.value?.normalized?.compatibility_summary ||
    selectedCompatibility.value?.summary ||
    validationSummary.value,
)
const compatibleTestSuitesLabel = computed(() => {
  const suites =
    validation.value?.normalized?.compatible_test_suites ||
    selectedCompatibility.value?.supported_test_suites ||
    []
  return suites.length ? suites.join(', ') : '-'
})
const visibleSocHarnesses = computed(() =>
  sortedCatalogEntries(catalog.value.soc_harnesses),
)
const visibleCores = computed(() =>
  sortedCatalogEntries(
    catalog.value.cores
      .filter((core) => core.id !== LEGACY_STANDARD_CPU_FILELIST_ID)
      .map(normalizeCoreEntry)
      .filter((core): core is FrontendCatalogEntry => Boolean(core)),
  ),
)
const visibleToolchains = computed(() => sortedCatalogEntries(catalog.value.toolchains))
const visibleTestSuites = computed(() => sortedCatalogEntries(catalog.value.test_suites))
const catalogUnavailable = computed(
  () =>
    Boolean(catalogError.value) &&
    visibleCores.value.length === 0 &&
    visibleSocHarnesses.value.length === 0,
)

const validationIssues = computed(() =>
  !isCpuCore.value
    ? genericIssues.value.map((message) => ({
        severity: 'error' as const,
        code: 'generic_rtl_input',
        field: 'rtl',
        message,
      }))
    : [
        ...(catalogError.value
          ? [
              {
                severity: catalogUnavailable.value
                  ? ('error' as const)
                  : ('warning' as const),
                code: 'catalog_load_failed',
                field: 'catalog',
                message: catalogError.value,
              },
            ]
          : []),
        ...validationFallbackIssues.value,
        ...(validation.value?.issues || []),
      ],
)
const validationOk = computed(
  () =>
    (!isCpuCore.value || Boolean(validation.value?.ok)) &&
    !validationIssues.value.some((issue) => issue.severity === 'error'),
)
const validationTitle = computed(() => {
  if (validationBusy.value) return 'Checking compatibility'
  if (validationOk.value) return 'Supported configuration'
  if (validationIssues.value.some((issue) => issue.severity === 'error'))
    return 'Unsupported configuration'
  return 'Compatibility warning'
})
const validationSummary = computed(() => {
  if (!isCpuCore.value)
    return genericIssues.value.length
      ? 'Complete the RTL inputs to continue.'
      : generatedStimulus.value
        ? 'Run static checks and simulate with generated stimulus.'
        : config.value.parameters.testbench_suite
          ? 'Run static checks and the selected verification suite.'
          : 'Run Prepare, RTL Review, Elaboration, and Lint.'
  if (validationBusy.value) return 'waiting for frontend runtime'
  if (validation.value?.summary) return validation.value.summary
  return 'Select a CPU source, SoC harness, toolchain, and test suite.'
})
const validationPanelClass = computed(() => ({
  success: validationOk.value,
  failed: validationIssues.value.some((issue) => issue.severity === 'error'),
  warning:
    !validationOk.value &&
    validationIssues.value.some((issue) => issue.severity === 'warning'),
}))
const validationIcon = computed(() => {
  if (validationBusy.value) return 'ri-loader-4-line animate-spin'
  if (validationOk.value) return 'ri-checkbox-circle-line'
  if (validationIssues.value.some((issue) => issue.severity === 'error'))
    return 'ri-close-circle-line'
  return 'ri-alert-line'
})

const CHINESE_CHAR_RE = /[\u4e00-\u9fff\u3400-\u4dbf\uf900-\ufaff]/
const HAS_SPACE_RE = /\s/

const projectNameError = computed(() =>
  validateName(projectContext.value.project_name, 'Project name'),
)

const workspaceNameError = computed(() =>
  validateName(workspaceName.value, 'Workspace name'),
)

const designNameError = computed(() => {
  const name = config.value.parameters.design || ''
  if (!name) return ''
  return validateName(name, 'Design name')
})

const directoryError = computed(() => {
  const dir = config.value.directory
  if (!dir) return ''
  if (HAS_SPACE_RE.test(dir)) return 'Save path cannot contain spaces'
  if (CHINESE_CHAR_RE.test(dir)) return 'Save path cannot contain Chinese characters'
  return ''
})

const cpuTopModuleError = computed(() => {
  if (selectedCoreId.value !== CUSTOM_FILELIST_ID) return ''
  const moduleName = configuredCpuTopModule.value
  if (!moduleName) return 'CPU top module is required'
  if (!isVerilogIdentifier(moduleName)) {
    return 'CPU top module must be a valid Verilog identifier'
  }
  return ''
})

const cpuInputReady = computed(() => {
  if (!requiresCpuInput.value) return true
  if (cpuSourceMode.value === 'files') return selectedCpuRtlFiles.value.length > 0
  return Boolean(config.value.parameters.cpu_filelist.trim())
})

const canProceed = computed(() => {
  switch (currentStep.value) {
    case 1:
      return (
        (standaloneWorkspace.value ||
          (projectContext.value.project_root.trim() !== '' &&
            projectContext.value.project_name.trim() !== '' &&
            (projectContext.value.mode === 'create' ||
              Boolean(selectedProjectManifest.value)) &&
            !projectManifestError.value &&
            !isLoadingProjectManifest.value)) &&
        workspaceName.value.trim() !== '' &&
        config.value.directory.trim() !== '' &&
        config.value.parameters.design.trim() !== '' &&
        !projectNameError.value &&
        !workspaceNameError.value &&
        !designNameError.value &&
        !directoryError.value
      )
    case 2:
    default:
      if (!isCpuCore.value) return !scanning.value && genericIssues.value.length === 0
      return (
        selectedCoreId.value !== '' &&
        selectedSocHarnessId.value !== '' &&
        selectedToolchainId.value !== '' &&
        selectedTestSuiteId.value !== '' &&
        cpuInputReady.value &&
        !cpuTopModuleError.value &&
        validationOk.value &&
        !validationBusy.value
      )
  }
})

onUnmounted(() => {
  document.removeEventListener('keydown', handleWizardKeydown)
  validationToken += 1
  projectManifestLoadGeneration += 1
})

onMounted(() => {
  document.addEventListener('keydown', handleWizardKeydown)
  syncProjectTarget()
  if (isCpuCore.value) void loadCatalog()
  if (!lockProjectContext.value) void loadProjectHistoryEntries()
  if (
    !standaloneWorkspace.value &&
    projectContext.value.mode === 'select' &&
    projectContext.value.project_root
  ) {
    void applyProjectDefaultsForProject(projectContext.value.project_root)
  }
})

watch(
  [
    () => projectContext.value.mode,
    () => projectContext.value.project_name,
    projectParentPath,
    workspaceName,
  ],
  syncProjectTarget,
)

watch(
  [
    selectedCoreId,
    selectedSocHarnessId,
    selectedToolchainId,
    selectedTestSuiteId,
    cpuSourceMode,
    selectedCpuRtlFiles,
    () => config.value.parameters.cpu_filelist,
    () => config.value.parameters.cpu_top_module,
  ],
  () => {
    syncParameters()
    void refreshValidation()
  },
)

watch(showCpuTopContract, (visible) => {
  if (visible && cpuTopContractScrollPending) {
    void scrollToCpuTopContract()
  }
})

async function loadCatalog(): Promise<void> {
  catalogLoading.value = true
  catalogError.value = ''
  validation.value = null
  validationFallbackIssues.value = []
  try {
    const response = await listFrontendCatalogApi()
    if (response.response === 'success' && response.data) {
      catalog.value = response.data
      applyCatalogDefaults(response.data)
      return
    }
    catalogError.value =
      response.message?.join(', ') || 'Failed to load frontend catalog.'
    resetCatalogSelection()
  } catch (err) {
    catalogError.value = err instanceof Error ? err.message : String(err)
    resetCatalogSelection()
  } finally {
    catalogLoading.value = false
    await refreshValidation()
  }
}

async function refreshValidation(): Promise<void> {
  const token = ++validationToken
  if (!isCpuCore.value) {
    validationBusy.value = false
    validation.value = null
    validationFallbackIssues.value = []
    return
  }
  validationFallbackIssues.value = localValidationIssues()
  validation.value = null
  if (
    !selectedCoreId.value ||
    !selectedSocHarnessId.value ||
    !selectedToolchainId.value ||
    !selectedTestSuiteId.value
  ) {
    return
  }

  validationBusy.value = true
  try {
    const response = await validateFrontendConfigApi(validationPayload())
    if (token !== validationToken) return
    if (response.data) {
      validation.value = response.data
    } else {
      validationFallbackIssues.value = [
        ...validationFallbackIssues.value,
        {
          severity: 'error',
          code: 'validation_failed',
          field: 'catalog',
          message: response.message?.join(', ') || 'Compatibility validation failed.',
        },
      ]
    }
  } catch (err) {
    if (token !== validationToken) return
    validationFallbackIssues.value = [
      ...validationFallbackIssues.value,
      {
        severity: 'error',
        code: 'validation_error',
        field: 'catalog',
        message: err instanceof Error ? err.message : String(err),
      },
    ]
  } finally {
    if (token === validationToken) validationBusy.value = false
  }
}

function applyCatalogDefaults(nextCatalog: FrontendCatalogPayload): void {
  const selectableCores = nextCatalog.cores.filter(
    (core) => core.id !== LEGACY_STANDARD_CPU_FILELIST_ID,
  )
  const configuredDefault = nextCatalog.defaults.core_id
  const defaultCore = selectableCores.some((core) => core.id === configuredDefault)
    ? configuredDefault
    : selectableCores[0]?.id || ''
  selectedCoreId.value = selectableCores.some((core) => core.id === selectedCoreId.value)
    ? selectedCoreId.value
    : defaultCore
  selectedSocHarnessId.value =
    selectedSocHarnessId.value ||
    nextCatalog.defaults.soc_harness_id ||
    nextCatalog.soc_harnesses[0]?.id ||
    ''
  selectedToolchainId.value =
    selectedToolchainId.value ||
    nextCatalog.defaults.toolchain_id ||
    nextCatalog.toolchains[0]?.id ||
    ''
  selectedTestSuiteId.value =
    selectedTestSuiteId.value ||
    nextCatalog.defaults.test_suite_id ||
    nextCatalog.test_suites[0]?.id ||
    ''
  syncParameters()
}

function resetCatalogSelection(): void {
  catalog.value = createEmptyCatalog()
  selectedCoreId.value = ''
  selectedSocHarnessId.value = ''
  selectedToolchainId.value = ''
  selectedTestSuiteId.value = ''
  syncParameters()
}

function syncParameters(): void {
  if (!isCpuCore.value) return
  config.value.parameters.frontend_core_id = selectedCoreId.value
  config.value.parameters.soc_harness_id = selectedSocHarnessId.value
  config.value.parameters.toolchain_id = selectedToolchainId.value
  config.value.parameters.test_suite_id = selectedTestSuiteId.value
  config.value.parameters.soc_variant = String(
    selectedSocHarness.value?.variant || validation.value?.normalized?.soc_variant || '',
  )
}

function validationPayload(): FrontendValidationRequest {
  const includeCpuInput = requiresCpuInput.value
  return {
    core_id: selectedCoreId.value,
    cpu_filelist:
      includeCpuInput && cpuSourceMode.value === 'filelist'
        ? config.value.parameters.cpu_filelist
        : '',
    cpu_rtl_files:
      includeCpuInput && cpuSourceMode.value === 'files' ? selectedCpuRtlFiles.value : [],
    cpu_top_module:
      selectedCoreId.value === CUSTOM_FILELIST_ID ? configuredCpuTopModule.value : '',
    soc_harness_id: selectedSocHarnessId.value,
    toolchain_id: selectedToolchainId.value,
    test_suite_id: selectedTestSuiteId.value,
  }
}

function localValidationIssues(): FrontendValidationIssue[] {
  const issues: FrontendValidationIssue[] = []
  const cpuInputMissing =
    cpuSourceMode.value === 'files'
      ? selectedCpuRtlFiles.value.length === 0
      : !config.value.parameters.cpu_filelist.trim()
  if (requiresCpuInput.value && cpuInputMissing) {
    issues.push({
      severity: 'error',
      code:
        cpuSourceMode.value === 'files'
          ? 'missing_cpu_rtl_files'
          : 'missing_cpu_filelist',
      field: cpuSourceMode.value === 'files' ? 'cpu_rtl_files' : 'cpu_filelist',
      message:
        cpuSourceMode.value === 'files'
          ? 'Select at least one CPU RTL source file.'
          : 'CPU filelist is required.',
    })
  }
  if (cpuTopModuleError.value) {
    issues.push({
      severity: 'error',
      code: configuredCpuTopModule.value
        ? 'invalid_cpu_top_module'
        : 'missing_cpu_top_module',
      field: 'cpu_top_module',
      message: cpuTopModuleError.value,
    })
  }
  return issues
}

function normalizeCoreEntry(
  entry: FrontendCatalogEntry | null,
): FrontendCatalogEntry | null {
  if (!entry || entry.id !== CUSTOM_FILELIST_ID) return entry
  return {
    ...entry,
    name: 'My CPU Top',
    description: ui(
      'Use CPU RTL sources that provide one configurable top module matching the YSYX BlackBox interface.',
    ),
    top_module: CUSTOM_CPU_TOP_MODULE,
    cpu_wrapper_top: CUSTOM_CPU_TOP_MODULE,
    required_cpu_top_module: CUSTOM_CPU_TOP_MODULE,
    required_cpu_top_port_contract: normalizeCpuPortContract(
      entry.required_cpu_top_port_contract,
    ).length
      ? entry.required_cpu_top_port_contract
      : CUSTOM_CPU_TOP_PORT_CONTRACT,
    cpu_reset_vector: stringField(entry, 'cpu_reset_vector') || CUSTOM_CPU_RESET_VECTOR,
    sim_program_link_base:
      stringField(entry, 'sim_program_link_base') || CUSTOM_CPU_RESET_VECTOR,
    supports_difftest: false,
    tags: Array.isArray(entry.tags)
      ? ['custom', 'cpu-top', 'recommended']
      : ['custom', 'cpu-top', 'recommended'],
  }
}

function entryById(
  entries: FrontendCatalogEntry[],
  id: string,
): FrontendCatalogEntry | null {
  return entries.find((entry) => entry.id === id) || null
}

function sortedCatalogEntries(entries: FrontendCatalogEntry[]): FrontendCatalogEntry[] {
  const statusOrder: Record<string, number> = {
    stable: 0,
    experimental: 1,
    planned: 2,
  }
  return [...entries].sort((left, right) => {
    const leftRank = statusOrder[String(left.status || '')] ?? 3
    const rightRank = statusOrder[String(right.status || '')] ?? 3
    if (leftRank !== rightRank) return leftRank - rightRank
    return left.name.localeCompare(right.name)
  })
}

function stringField(
  entry: FrontendCatalogEntry | null,
  field: keyof FrontendCatalogEntry,
): string {
  const value = entry?.[field]
  return typeof value === 'string' ? value : ''
}

function capabilityLabel(value: unknown): string {
  const text = String(value || '').trim()
  if (!text) return '-'
  return text.replace(/_/g, ' ').replace(/\b\w/g, (letter) => letter.toUpperCase())
}

function compatibilityFor(
  coreId: string,
  socHarnessId: string,
): FrontendCompatibilityEntry | null {
  if (!coreId || !socHarnessId) return null
  return (
    (catalog.value.compatibility || []).find(
      (item) => item.core_id === coreId && item.soc_harness_id === socHarnessId,
    ) || null
  )
}

async function loadProjectHistoryEntries(): Promise<void> {
  isLoadingProjectHistory.value = true
  projectHistoryError.value = ''
  try {
    projectHistory.value = (await loadProjectHistory()).filter(
      (project) => project.projectType === 'frontend',
    )
  } catch (error) {
    console.warn('Failed to load frontend project history.', error)
    projectHistoryError.value = 'Recent frontend projects are unavailable.'
  } finally {
    isLoadingProjectHistory.value = false
  }
}

async function applyProjectDefaultsForProject(projectRoot: string): Promise<void> {
  const generation = ++projectManifestLoadGeneration
  const root = normalizePath(projectRoot)
  selectedProjectManifest.value = null
  projectManifestError.value = ''
  if (!root) return
  isLoadingProjectManifest.value = true
  try {
    const manifest = await readProjectManagementManifest(root)
    if (generation !== projectManifestLoadGeneration) return
    if (!manifest) {
      projectManifestError.value =
        'The selected folder does not contain a project.json manifest.'
      return
    }
    if (manifest.project_type !== 'frontend') {
      projectManifestError.value =
        'Select a frontend project instead of a backend project.'
      return
    }
    selectedProjectManifest.value = manifest
    if (
      manifest.workspaces.length ||
      manifest.base_design.frontend_design_kind ||
      manifest.base_design.parameters?.frontend_design_kind
    ) {
      setDesignKind(frontendDesignKindFromConfig(manifest.base_design))
    }
    rtlRevision.value = ''
    if (sharedRtl.value) {
      const base = manifest.base_design
      const defaults = base.parameters
      const initial = props.initialConfig?.parameters
      if (props.initialConfig?.replaceExistingWorkspace) {
        rtlRevision.value = String(initial?.rtl_revision ?? '')
      } else {
        config.value.parameters.top_module = String(
          initial?.top_module ?? base.top_module ?? defaults?.top_module ?? 'top',
        )
        config.value.parameters.clock = String(
          initial?.clock ?? base.clock ?? defaults?.clock ?? '',
        )
        config.value.parameters.frequency_max = Number(
          initial?.frequency_max ??
            defaults?.frequency_max ??
            defaults?.['Frequency max [MHz]'] ??
            100,
        )
      }
    }
    projectContext.value.project_id = manifest.project_id
    projectContext.value.project_name = manifest.name
    projectContext.value.project_root = root
    projectContext.value.project_json_path = joinPath(root, 'project.json')
    config.value.parameters.design = manifest.design_name
    designNameTouched.value = true
    if (!workspaceNameTouched.value) {
      workspaceName.value = nextWorkspaceNameForProject(manifest)
    }
    syncProjectTarget()
  } catch (error) {
    if (generation !== projectManifestLoadGeneration) return
    console.warn('Failed to read frontend project manifest.', error)
    projectManifestError.value = "The selected project's project.json could not be read."
  } finally {
    if (generation === projectManifestLoadGeneration) {
      isLoadingProjectManifest.value = false
    }
  }
}

function setProjectMode(mode: ProjectMode): void {
  if (lockProjectContext.value) return
  projectContext.value.mode = mode
  projectManifestError.value = ''
  if (mode === 'create') {
    projectManifestLoadGeneration += 1
    selectedProjectManifest.value = null
    isLoadingProjectManifest.value = false
    delete projectContext.value.project_id
    if (!projectParentPath.value && projectContext.value.project_root) {
      projectParentPath.value = parentPath(projectContext.value.project_root)
    }
  } else if (projectContext.value.project_root) {
    void applyProjectDefaultsForProject(projectContext.value.project_root)
  }
  syncProjectTarget()
}

async function selectProjectFromHistory(project: Project): Promise<void> {
  if (lockProjectContext.value) return
  projectContext.value.mode = 'select'
  projectContext.value.project_root = normalizePath(project.path)
  projectContext.value.project_name = project.name || basenamePath(project.path)
  projectContext.value.project_json_path = joinPath(project.path, 'project.json')
  await applyProjectDefaultsForProject(project.path)
}

async function selectProjectRoot(): Promise<void> {
  if (lockProjectContext.value) return
  const desktopApi = getDesktopApi()
  const result = await desktopApi.dialog.pickDirectory({
    title: ui('Select Frontend Project Root'),
  })
  if (!result) return

  const root = normalizePath(result)
  projectContext.value.mode = 'select'
  projectContext.value.project_root = root
  projectContext.value.project_name = basenamePath(root)
  projectContext.value.project_json_path = joinPath(root, 'project.json')
  await applyProjectDefaultsForProject(root)
}

async function selectProjectParentPath(): Promise<void> {
  if (lockProjectContext.value) return
  const desktopApi = getDesktopApi()
  const result = await desktopApi.dialog.pickDirectory({
    title: ui('Select Frontend Project Parent Path'),
  })
  if (!result) return
  projectParentPath.value = normalizePath(result)
  syncProjectTarget()
}

function handleProjectNameInput(): void {
  if (projectContext.value.mode === 'create' && !designNameTouched.value) {
    config.value.parameters.design = projectContext.value.project_name
  }
  syncProjectTarget()
}

function syncProjectTarget(): void {
  if (projectContext.value.mode === 'create') {
    projectContext.value.project_root = projectParentPath.value
      ? joinPath(projectParentPath.value, projectContext.value.project_name)
      : ''
  }
  projectContext.value.project_json_path = projectContext.value.project_root
    ? joinPath(projectContext.value.project_root, 'project.json')
    : ''
  config.value.directory =
    lockWorkspaceDirectory.value && props.initialConfig?.directory
      ? normalizePath(props.initialConfig.directory)
      : joinPath(projectContext.value.project_root, workspaceName.value)
  config.value.project_context = standaloneWorkspace.value
    ? undefined
    : { ...projectContext.value }
}

function nextWorkspaceNameForProject(manifest: ProjectManifest): string {
  const numbers = manifest.workspaces
    .flatMap((workspace) => [
      workspace.workspace_id,
      basenamePath(workspace.workspace_path),
    ])
    .map((name) => /^ws_(\d+)$/.exec(name)?.[1])
    .filter((value): value is string => Boolean(value))
    .map(Number)
    .filter(Number.isFinite)
  return `ws_${String(Math.max(0, ...numbers) + 1).padStart(4, '0')}`
}

function validateName(name: string, label: string): string {
  if (!name) return ''
  if (HAS_SPACE_RE.test(name)) return `${label} cannot contain spaces`
  if (CHINESE_CHAR_RE.test(name)) return `${label} cannot contain Chinese characters`
  return ''
}

function normalizePath(path: string): string {
  const normalized = path.replace(/\\/g, '/')
  if (normalized.endsWith('/') && normalized.length > 1) return normalized.slice(0, -1)
  return normalized
}

function parentPath(path: string): string {
  const normalized = normalizePath(path)
  const separator = normalized.lastIndexOf('/')
  if (separator < 0) return ''
  if (separator === 0) return '/'
  return normalized.slice(0, separator)
}

function basenamePath(path: string): string {
  return normalizePath(path).split('/').filter(Boolean).pop() || ''
}

function joinPath(root: string, child: string): string {
  const normalizedRoot = normalizePath(root)
  const normalizedChild = normalizePath(child).replace(/^\/+/, '')
  if (!normalizedRoot) return normalizedChild
  if (!normalizedChild) return normalizedRoot
  if (normalizedRoot === '/') return `/${normalizedChild}`
  return `${normalizedRoot}/${normalizedChild}`
}

const selectCpuFilelist = async () => {
  const desktopApi = getDesktopApi()
  const result = await desktopApi.dialog.pickFiles({
    multiple: false,
    filters: [
      {
        name: 'Filelists',
        extensions: ['f', 'fl', 'filelist'],
      },
    ],
    title: ui('Select CPU RTL Filelist'),
  })
  const selected = result?.[0]
  if (selected) {
    cpuSourceMode.value = 'filelist'
    config.value.parameters.cpu_filelist = selected
  }
}

async function selectCpuSourceMode(mode: CpuSourceMode): Promise<void> {
  cpuSourceMode.value = mode
  cpuSelectionMessage.value = ''
  if (mode === 'files' && selectedCpuRtlFiles.value.length === 0) {
    await selectCpuRtlFiles()
  }
}

async function selectCpuRtlFiles(): Promise<void> {
  const desktopApi = getDesktopApi()
  const result = await desktopApi.dialog.pickFiles({
    multiple: true,
    filters: [
      {
        name: 'CPU RTL Sources',
        extensions: ['v', 'sv', 'vh', 'svh'],
      },
    ],
    title: ui('Select CPU RTL Files'),
  })
  if (!result?.length) return

  const merged = new Set(selectedCpuRtlFiles.value)
  for (const file of result) {
    if (file.trim()) merged.add(file)
  }
  selectedCpuRtlFiles.value = [...merged]
  cpuSelectionMessage.value = ''
}

function removeCpuRtlFile(file: string): void {
  selectedCpuRtlFiles.value = selectedCpuRtlFiles.value.filter((item) => item !== file)
  cpuSelectionMessage.value = ''
}

function clearCpuRtlFiles(): void {
  selectedCpuRtlFiles.value = []
  cpuSelectionMessage.value = ''
}

function cpuRtlFileName(file: string): string {
  return file.replace(/\\/g, '/').split('/').filter(Boolean).pop() || file
}

function cpuRtlFileDirectory(file: string): string {
  const normalized = file.replace(/\\/g, '/')
  const separator = normalized.lastIndexOf('/')
  return separator > 0 ? normalized.slice(0, separator) : 'Selected folder'
}

function cpuRtlFileIcon(file: string): string {
  const normalized = file.toLowerCase()
  if (normalized.endsWith('.vh') || normalized.endsWith('.svh')) {
    return 'ri-file-text-line text-(--warn-color)'
  }
  return normalized.endsWith('.sv')
    ? 'ri-code-s-slash-line text-(--text-primary)'
    : 'ri-file-code-line text-(--success-color)'
}

async function confirmCpuRtlSelection(): Promise<void> {
  if (!selectedCpuRtlFiles.value.length || cpuSelectionConfirming.value) return
  cpuSelectionConfirming.value = true
  cpuSelectionMessage.value = ''
  try {
    await refreshValidation()
    if (validationOk.value) {
      nextStep()
      return
    }
    cpuSelectionMessage.value =
      validationIssues.value.find((issue) => issue.severity === 'error')?.message ||
      'The selected RTL files could not be validated.'
  } finally {
    cpuSelectionConfirming.value = false
  }
}

function selectCore(id: string) {
  selectedCoreId.value = id
  if (id === CUSTOM_FILELIST_ID) {
    cpuTopContractScrollPending = true
    void scrollToCpuTopContract()
  } else {
    cpuTopContractScrollPending = false
  }
}

function selectSocHarness(id: string) {
  selectedSocHarnessId.value = id
}

function selectToolchain(id: string) {
  selectedToolchainId.value = id
}

function selectTestSuite(id: string) {
  selectedTestSuiteId.value = id
}

async function scrollToCpuTopContract(): Promise<void> {
  await nextTick()
  await new Promise<void>((resolve) =>
    requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
  )

  const target = cpuTopContractRef.value
  if (!target) return

  cpuTopContractScrollPending = false
  target.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'nearest' })
  const container = wizardScrollRef.value
  if (container) {
    const containerRect = container.getBoundingClientRect()
    const targetRect = target.getBoundingClientRect()
    container.scrollTo({
      top: Math.max(0, container.scrollTop + targetRect.top - containerRect.top - 12),
      behavior: 'smooth',
    })
    return
  }

  target.scrollIntoView({ behavior: 'smooth', block: 'start', inline: 'nearest' })
}

const nextStep = () => {
  if (currentStep.value < FINAL_STEP && canProceed.value) {
    currentStep.value++
    highestStep.value = Math.max(highestStep.value, currentStep.value)
  }
}

const prevStep = () => {
  if (currentStep.value > 1) {
    currentStep.value--
  }
}

const jumpToStep = (step: number) => {
  highestStep.value = Math.max(highestStep.value, currentStep.value)
  currentStep.value = step
}

const handleStepClick = (targetStep: number) => {
  if (targetStep === currentStep.value) return
  if (targetStep < currentStep.value) {
    jumpToStep(targetStep)
  } else if (targetStep <= highestStep.value && canProceed.value) {
    jumpToStep(targetStep)
  }
}

const createProject = () => {
  if (!canProceed.value) return
  if (!isCpuCore.value) {
    if (isCreating.value) return
    const draft = rtlConfig.value
    const parameters = genericRtlParameters(draft.parameters)
    delete parameters.rtl_project_root
    delete parameters.rtl_revision
    if (
      managedProject.value &&
      draft.project_context &&
      draft.rtl_list.length &&
      !draft.filelist &&
      (!draft.replaceExistingWorkspace || sharedRtl.value)
    ) {
      delete parameters.input_filelist
      parameters.rtl_project_root = draft.project_context.project_root
      parameters.rtl_revision = sharedRtl.value ? rtlRevision.value : ''
    }
    emit('create', {
      ...draft,
      frontend_design_kind: 'generic_rtl',
      cpu_rtl_files: [],
      origin_verilog: '',
      parameters: { ...parameters, frontend_design_kind: 'generic_rtl' },
    })
    return
  }
  if (
    isCreating.value ||
    !validationOk.value ||
    !selectedCore.value ||
    !selectedSocHarness.value
  )
    return
  syncParameters()
  const cpuParameters = Object.fromEntries(
    Object.entries(config.value.parameters).filter(
      ([key]) => !key.startsWith('testbench_') && key !== 'design_parameters',
    ),
  )
  emit('create', {
    ...config.value,
    designTool: 'frontend',
    frontend_design_kind: 'cpu_core',
    filelist: '',
    origin_verilog: '',
    cpu_rtl_files:
      requiresCpuInput.value && cpuSourceMode.value === 'files'
        ? [...selectedCpuRtlFiles.value]
        : [],
    parameters: {
      ...cpuParameters,
      cpu_top_module:
        selectedCore.value.id === CUSTOM_FILELIST_ID ? configuredCpuTopModule.value : '',
      cpu_filelist:
        requiresCpuInput.value && cpuSourceMode.value === 'filelist'
          ? config.value.parameters.cpu_filelist
          : '',
      frontend_core_id: selectedCore.value.id,
      core_id: selectedCore.value.id,
      soc_harness_id: selectedSocHarness.value.id,
      soc_variant:
        config.value.parameters.soc_variant ||
        String(selectedSocHarness.value.variant || 'soc1'),
      toolchain_id: selectedToolchainId.value,
      test_suite_id: selectedTestSuiteId.value,
      sim_program_link_base:
        validation.value?.normalized?.core_sim_program_link_base ||
        stringField(selectedCore.value, 'sim_program_link_base'),
    },
    rtl_list: [],
  })
}

const requestClose = () => {
  if (!isCreating.value) emit('close')
}

function handleWizardKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape') requestClose()
}

const CatalogCard = defineComponent({
  props: {
    active: { type: Boolean, required: true },
    entry: { type: Object as () => FrontendCatalogEntry, required: true },
    compatibility: {
      type: Object as () => FrontendCompatibilityEntry | null,
      default: null,
    },
    icon: { type: String, default: 'ri-cpu-line' },
  },
  emits: ['select'],
  setup(props, { emit }) {
    const capability = () => capabilityLabel(props.entry.integration_level)
    const hasBuiltInFilelist = () =>
      typeof props.entry.cpu_filelist === 'string' && props.entry.cpu_filelist.length > 0
    const comboClass = () => {
      if (!props.compatibility) return 'bg-(--bg-primary) text-(--text-secondary)'
      if (props.compatibility.support_level === 'supported')
        return 'bg-(--success-bg) text-(--success-color)'
      if (props.compatibility.support_level === 'experimental')
        return 'bg-(--warn-bg) text-(--warn-color)'
      return 'bg-(--danger-bg) text-(--danger-color)'
    }
    const comboLabel = () => {
      if (!props.compatibility) return ''
      if (props.compatibility.support_level === 'supported') return ui('Ready')
      if (props.compatibility.support_level === 'experimental') return 'Experimental'
      if (props.compatibility.status === 'needs_cpu_adapter') return 'Needs CPU Adapter'
      if (props.compatibility.status === 'needs_soc_adapter') return 'Needs SoC Adapter'
      return ui('Blocked')
    }
    return () =>
      h(
        'button',
        {
          class: [
            'group cursor-pointer rounded-xl border bg-(--bg-secondary) p-4 text-left transition-colors hover:bg-(--bg-secondary)',
            props.active
              ? 'border-(--accent-color) ring-1 ring-(--accent-color)'
              : 'border-(--border-color) hover:border-(--text-secondary)',
          ],
          type: 'button',
          title: props.compatibility?.summary || props.entry.description,
          onClick: () => emit('select'),
        },
        [
          h('div', { class: 'flex items-center justify-between gap-3' }, [
            h(
              'div',
              {
                class:
                  'flex h-10 w-10 items-center justify-center rounded-lg border border-(--border-color) bg-(--bg-primary)',
              },
              [
                h('i', {
                  class: `${props.icon} text-lg ${props.active ? 'text-(--text-primary)' : 'text-(--text-secondary)'}`,
                }),
              ],
            ),
            h(
              'span',
              {
                class: [
                  'rounded-full px-2 py-1 text-[10px] font-semibold uppercase',
                  props.entry.status === 'stable'
                    ? 'bg-(--success-bg) text-(--success-color)'
                    : props.entry.status === 'experimental'
                      ? 'bg-(--warn-bg) text-(--warn-color)'
                      : 'bg-(--bg-primary) text-(--text-secondary)',
                ],
              },
              String(props.entry.status || 'planned'),
            ),
          ]),
          h(
            'h3',
            { class: 'mt-4 text-sm font-bold text-(--text-primary)' },
            props.entry.name,
          ),
          h(
            'p',
            { class: 'mt-1 line-clamp-2 text-xs text-(--text-secondary)' },
            props.entry.description,
          ),
          h('div', { class: 'mt-3 flex flex-wrap gap-1' }, [
            h(
              'span',
              {
                class: [
                  'rounded px-1.5 py-0.5 text-[10px] font-semibold',
                  props.entry.integration_level === 'sim_ready'
                    ? 'bg-(--success-bg) text-(--success-color)'
                    : props.entry.integration_level === 'filelist_ready'
                      ? 'bg-(--accent-soft) text-(--text-primary)'
                      : 'bg-(--bg-primary) text-(--text-secondary)',
                ],
              },
              capability(),
            ),
            ...(hasBuiltInFilelist()
              ? [
                  h(
                    'span',
                    {
                      class:
                        'rounded bg-(--accent-soft) px-1.5 py-0.5 text-[10px] font-semibold text-(--text-primary)',
                    },
                    'Built-in filelist',
                  ),
                ]
              : []),
            ...(props.compatibility
              ? [
                  h(
                    'span',
                    {
                      class: [
                        'rounded px-1.5 py-0.5 text-[10px] font-semibold',
                        comboClass(),
                      ],
                    },
                    comboLabel(),
                  ),
                ]
              : []),
            ...(props.compatibility?.supported_test_suites?.length
              ? [
                  h(
                    'span',
                    {
                      class:
                        'rounded bg-(--bg-primary) px-1.5 py-0.5 text-[10px] text-(--text-secondary)',
                    },
                    props.compatibility.supported_test_suites.join('/'),
                  ),
                ]
              : []),
            ...(Array.isArray(props.entry.isa) ? props.entry.isa.slice(0, 3) : []).map(
              (isa) =>
                h(
                  'span',
                  {
                    class:
                      'rounded bg-(--bg-primary) px-1.5 py-0.5 text-[10px] text-(--text-secondary)',
                  },
                  String(isa),
                ),
            ),
          ]),
        ],
      )
  },
})

const StatusPill = defineComponent({
  props: {
    status: { type: String, default: 'planned' },
  },
  setup(props) {
    return () =>
      h(
        'span',
        {
          class: [
            'ml-auto shrink-0 rounded-full px-2 py-1 text-[10px] font-semibold uppercase',
            props.status === 'stable'
              ? 'bg-(--success-bg) text-(--success-color)'
              : props.status === 'experimental'
                ? 'bg-(--warn-bg) text-(--warn-color)'
                : 'bg-(--bg-primary) text-(--text-secondary)',
          ],
        },
        props.status || 'planned',
      )
  },
})

const PathPicker = defineComponent({
  props: {
    label: { type: String, required: true },
    modelValue: { type: String, default: '' },
    icon: { type: String, default: 'ri-file-line' },
    required: { type: Boolean, default: false },
  },
  emits: ['browse'],
  setup(props, { emit }) {
    return () =>
      h('div', { class: 'group' }, [
        h(
          'label',
          {
            class:
              'mb-2 block text-sm font-semibold text-(--text-primary) transition-colors group-focus-within:text-(--text-primary)',
          },
          [
            props.label,
            props.required ? h('span', { class: 'text-(--danger-color)' }, ' *') : null,
          ],
        ),
        h('div', { class: 'flex gap-3' }, [
          h('div', { class: 'relative min-w-0 flex-1' }, [
            h(
              'div',
              {
                class:
                  'pointer-events-none absolute inset-y-0 left-0 flex items-center pl-4',
              },
              [h('i', { class: `${props.icon} text-(--text-secondary)` })],
            ),
            h('input', {
              value: props.modelValue,
              readonly: true,
              placeholder: ui('Choose a file...'),
              class:
                'w-full cursor-pointer truncate rounded-xl border border-(--border-color) bg-(--bg-secondary) py-3 pl-10 pr-4 text-(--text-primary) transition-colors placeholder:text-(--text-secondary) focus:bg-(--bg-primary)',
              onClick: () => emit('browse'),
            }),
          ]),
          h(
            'button',
            {
              class:
                'shrink-0 cursor-pointer rounded-xl border border-(--border-color) bg-(--bg-primary) px-5 py-3 font-medium text-(--text-primary) transition-colors hover:border-(--text-secondary) hover:bg-(--bg-secondary)',
              onClick: () => emit('browse'),
            },
            'Browse',
          ),
        ]),
      ])
  },
})

const ReviewSection = defineComponent({
  props: {
    title: { type: String, required: true },
    icon: { type: String, default: 'ri-information-line' },
  },
  emits: ['edit'],
  setup(props, { slots, emit }) {
    return () =>
      h(
        'div',
        {
          class:
            'overflow-hidden rounded-2xl border border-(--border-color) bg-(--bg-secondary)',
        },
        [
          h(
            'div',
            {
              class:
                'flex items-center justify-between border-b border-(--border-color) bg-(--bg-secondary) px-6 py-4',
            },
            [
              h(
                'h3',
                { class: 'flex items-center gap-2 font-bold text-(--text-primary)' },
                [h('i', { class: `${props.icon} text-(--text-primary)` }), props.title],
              ),
              h(
                'button',
                {
                  class:
                    'cursor-pointer rounded-md px-3 py-1 text-sm font-medium text-(--text-primary) transition-colors hover:bg-(--accent-soft)',
                  onClick: () => emit('edit'),
                },
                'Edit',
              ),
            ],
          ),
          h('div', { class: 'grid grid-cols-2 gap-x-8 gap-y-6 p-6' }, slots.default?.()),
        ],
      )
  },
})

const ReviewItem = defineComponent({
  props: {
    label: { type: String, required: true },
    value: { type: String, default: '-' },
    monospace: { type: Boolean, default: false },
    wide: { type: Boolean, default: false },
  },
  setup(props) {
    return () =>
      h('div', { class: props.wide ? 'col-span-2 min-w-0' : 'min-w-0' }, [
        h(
          'span',
          {
            class:
              'text-[11px] font-semibold uppercase tracking-wider text-(--text-secondary)',
          },
          props.label,
        ),
        h(
          'p',
          {
            class: [
              'mt-1.5 truncate font-medium text-(--text-primary)',
              props.monospace
                ? 'rounded-lg border border-(--border-color) bg-(--bg-primary) p-2.5 font-mono text-sm'
                : '',
            ],
            title: props.value,
          },
          props.value,
        ),
      ])
  },
})
</script>

<style scoped>
.frontend-wizard-overlay {
  background-color: color-mix(
    in srgb,
    light-dark(var(--text-primary), var(--bg-primary)) 45%,
    transparent
  );
}

.fade-slide-enter-active,
.fade-slide-leave-active {
  transition:
    opacity 0.2s ease,
    transform 0.2s ease;
}

.fade-slide-enter-from {
  opacity: 0;
  transform: translateY(10px);
}

.fade-slide-leave-to {
  opacity: 0;
  transform: translateY(-10px);
}

.custom-scrollbar::-webkit-scrollbar {
  width: 6px;
  height: 6px;
}

.custom-scrollbar::-webkit-scrollbar-track {
  background: transparent;
}

.custom-scrollbar::-webkit-scrollbar-thumb {
  background: var(--border-color);
  border-radius: 10px;
}

.custom-scrollbar::-webkit-scrollbar-thumb:hover {
  background: var(--text-secondary);
}

.state-panel {
  display: flex;
  align-items: center;
  gap: 0.65rem;
  border: 1px solid var(--border-color);
  border-radius: 12px;
  background: var(--bg-secondary);
  color: var(--text-secondary);
  padding: 1rem;
}

.state-panel.failed {
  border-color: var(--danger-color);
  background: var(--danger-bg);
  color: var(--text-primary);
}

.state-panel .text-action {
  margin-left: auto;
  border: 1px solid var(--border-color);
  border-radius: 8px;
  background: var(--bg-primary);
  color: var(--text-primary);
  cursor: pointer;
  font-size: 0.75rem;
  font-weight: 700;
  padding: 0.35rem 0.7rem;
}

.state-panel .text-action:hover {
  border-color: var(--accent-color);
}

.option-row {
  display: flex;
  width: 100%;
  align-items: center;
  justify-content: space-between;
  gap: 1rem;
  border: 1px solid var(--border-color);
  border-radius: 12px;
  background: var(--bg-secondary);
  color: var(--text-primary);
  padding: 0.8rem 0.95rem;
  text-align: left;
  transition:
    border-color 0.18s ease,
    background-color 0.18s ease,
    box-shadow 0.18s ease;
}

.option-row:hover,
.option-row.active {
  border-color: var(--accent-color);
  background: var(--accent-soft);
}

.option-row > span:first-child {
  min-width: 0;
}

.option-row strong,
.option-row small {
  display: block;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.option-row strong {
  font-size: 0.82rem;
  font-weight: 700;
}

.option-row small {
  margin-top: 0.15rem;
  color: var(--text-secondary);
  font-size: 0.68rem;
}

.cpu-source-mode {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  min-width: min(100%, 22rem);
  overflow: hidden;
  border: 1px solid var(--border-color);
  border-radius: 10px;
  background: var(--bg-secondary);
  padding: 0.2rem;
}

.cpu-source-mode button {
  display: flex;
  min-width: 0;
  align-items: center;
  justify-content: center;
  gap: 0.45rem;
  border: 0;
  border-radius: 7px;
  background: transparent;
  color: var(--text-secondary);
  cursor: pointer;
  font-size: 0.74rem;
  font-weight: 700;
  padding: 0.55rem 0.7rem;
  transition:
    background-color 0.18s ease,
    color 0.18s ease,
    box-shadow 0.18s ease;
}

.cpu-source-mode button.active {
  background: var(--bg-primary);
  color: var(--text-primary);
}

.cpu-source-browser {
  display: grid;
  grid-template-columns: minmax(0, 0.8fr) minmax(0, 1.35fr);
  min-height: 19rem;
  margin-top: 1.25rem;
  overflow: hidden;
  border: 1px solid var(--border-color);
  border-radius: 12px;
  background: var(--bg-secondary);
}

.cpu-source-actions {
  display: flex;
  min-width: 0;
  flex-direction: column;
  align-items: flex-start;
  border-right: 1px solid var(--border-color);
  padding: 1.15rem;
}

.cpu-source-icon {
  display: flex;
  width: 2.5rem;
  height: 2.5rem;
  align-items: center;
  justify-content: center;
  border: 1px solid var(--border-color);
  border-radius: 9px;
  background: var(--accent-soft);
  color: var(--text-primary);
  font-size: 1.15rem;
}

.cpu-source-actions strong,
.cpu-source-actions p {
  display: block;
}

.cpu-source-actions > div:nth-child(2) {
  margin-top: 0.85rem;
}

.cpu-source-actions > div:nth-child(2) strong {
  color: var(--text-primary);
  font-size: 0.85rem;
}

.cpu-source-actions > div:nth-child(2) p {
  margin-top: 0.35rem;
  color: var(--text-secondary);
  font-size: 0.72rem;
  line-height: 1.5;
}

.cpu-source-primary-action,
.cpu-source-clear-action,
.cpu-source-confirm {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 0.4rem;
  border-radius: 9px;
  cursor: pointer;
  font-size: 0.74rem;
  font-weight: 700;
  transition:
    border-color 0.18s ease,
    background-color 0.18s ease,
    opacity 0.18s ease;
}

.cpu-source-primary-action {
  width: 100%;
  margin-top: 1rem;
  border: 1px solid var(--accent-color);
  background: var(--accent-action);
  color: var(--accent-text);
  padding: 0.65rem 0.8rem;
}

.cpu-source-clear-action {
  width: 100%;
  margin-top: 0.45rem;
  border: 1px solid var(--border-color);
  background: transparent;
  color: var(--text-secondary);
  padding: 0.55rem 0.8rem;
}

.cpu-source-clear-action:hover {
  border-color: var(--text-secondary);
  color: var(--text-primary);
}

.cpu-source-summary {
  display: grid;
  width: 100%;
  grid-template-columns: minmax(0, 1fr) auto;
  gap: 0.35rem 0.7rem;
  margin-top: auto;
  border-top: 1px solid var(--border-color);
  padding-top: 0.85rem;
  font-size: 0.68rem;
}

.cpu-source-summary span {
  color: var(--text-secondary);
}

.cpu-source-summary strong {
  color: var(--text-primary);
  font-family:
    ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, 'Liberation Mono', monospace;
  font-size: 0.68rem;
  text-align: right;
}

.cpu-source-selection {
  display: flex;
  min-width: 0;
  min-height: 19rem;
  flex-direction: column;
}

.cpu-source-selection-head,
.cpu-source-selection-footer {
  display: flex;
  min-height: 3.7rem;
  align-items: center;
  justify-content: space-between;
  gap: 0.8rem;
  padding: 0.8rem 1rem;
}

.cpu-source-selection-head {
  border-bottom: 1px solid var(--border-color);
}

.cpu-source-selection-head strong,
.cpu-source-selection-head span {
  display: block;
}

.cpu-source-selection-head strong {
  color: var(--text-primary);
  font-size: 0.78rem;
}

.cpu-source-selection-head div > span {
  margin-top: 0.15rem;
  color: var(--text-secondary);
  font-size: 0.66rem;
}

.cpu-source-count {
  display: flex !important;
  width: 1.75rem;
  height: 1.75rem;
  flex: 0 0 auto;
  align-items: center;
  justify-content: center;
  border-radius: 50%;
  background: var(--accent-soft);
  color: var(--text-primary) !important;
  font-size: 0.7rem;
  font-weight: 800;
}

.cpu-source-empty {
  display: flex;
  min-height: 10rem;
  flex: 1;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 0.55rem;
  color: var(--text-secondary);
  padding: 1rem;
  text-align: center;
}

.cpu-source-empty i {
  font-size: 1.55rem;
  opacity: 0.7;
}

.cpu-source-empty span {
  font-size: 0.72rem;
}

.cpu-source-file-list {
  min-height: 0;
  max-height: 13rem;
  flex: 1;
  overflow-y: auto;
  padding: 0.35rem 0;
}

.cpu-source-file-row {
  display: grid;
  grid-template-columns: 1.5rem minmax(0, 1fr) 1.75rem;
  min-height: 3rem;
  align-items: center;
  gap: 0.55rem;
  padding: 0.45rem 0.85rem;
}

.cpu-source-file-row:hover {
  background: var(--bg-primary);
}

.cpu-source-file-row > i {
  font-size: 0.95rem;
  text-align: center;
}

.cpu-source-file-row strong,
.cpu-source-file-row span {
  display: block;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.cpu-source-file-row strong {
  color: var(--text-primary);
  font-size: 0.72rem;
}

.cpu-source-file-row span {
  margin-top: 0.12rem;
  color: var(--text-secondary);
  font-size: 0.62rem;
}

.cpu-source-file-row button {
  display: flex;
  width: 1.7rem;
  height: 1.7rem;
  align-items: center;
  justify-content: center;
  border: 0;
  border-radius: 7px;
  background: transparent;
  color: var(--text-secondary);
  cursor: pointer;
}

.cpu-source-file-row button:hover {
  background: var(--danger-bg);
  color: var(--danger-color);
}

.cpu-source-selection-footer {
  margin-top: auto;
  border-top: 1px solid var(--border-color);
}

.cpu-source-message {
  min-width: 0;
  overflow: hidden;
  color: var(--danger-color);
  font-size: 0.68rem;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.cpu-source-confirm {
  flex: 0 0 auto;
  border: 1px solid var(--accent-color);
  background: var(--accent-soft);
  color: var(--text-primary);
  padding: 0.58rem 0.8rem;
}

.cpu-source-confirm:disabled {
  border-color: var(--border-color);
  background: var(--bg-tertiary);
  color: var(--text-secondary);
  cursor: not-allowed;
}

@media (max-width: 767px) {
  .cpu-source-browser {
    grid-template-columns: minmax(0, 1fr);
  }

  .cpu-source-actions {
    border-right: 0;
    border-bottom: 1px solid var(--border-color);
  }

  .cpu-source-summary {
    margin-top: 1rem;
  }
}

.cpu-top-contract {
  scroll-margin-top: 0.75rem;
  border: 1px solid var(--border-color);
  border-radius: 12px;
  background: var(--accent-soft);
  padding: 1rem;
}

.cpu-top-contract-metric {
  min-width: 0;
  border: 1px solid var(--border-color);
  border-radius: 10px;
  background: var(--bg-primary);
  padding: 0.65rem 0.75rem;
}

.cpu-top-contract-metric span,
.cpu-top-contract-metric strong {
  display: block;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.cpu-top-contract-metric span {
  color: var(--text-secondary);
  font-size: 0.68rem;
  font-weight: 700;
  text-transform: uppercase;
}

.cpu-top-contract-metric strong {
  margin-top: 0.15rem;
  color: var(--text-primary);
  font-family:
    ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, 'Liberation Mono', monospace;
  font-size: 0.78rem;
}

.validation-panel {
  border: 1px solid var(--border-color);
  border-radius: 12px;
  background: var(--bg-secondary);
  padding: 1rem;
}

.validation-panel.success {
  border-color: var(--success-color);
  background: var(--success-bg);
}

.validation-panel.warning {
  border-color: var(--warn-color);
  background: var(--warn-bg);
}

.validation-panel.failed {
  border-color: var(--danger-color);
  background: var(--danger-bg);
}

.validation-head {
  display: flex;
  align-items: flex-start;
  gap: 0.75rem;
}

.validation-head > i {
  margin-top: 0.1rem;
  color: var(--text-primary);
  font-size: 1.1rem;
}

.validation-head strong,
.validation-head span {
  display: block;
}

.validation-head strong {
  color: var(--text-primary);
  font-size: 0.9rem;
}

.validation-head span {
  margin-top: 0.15rem;
  color: var(--text-primary);
  font-size: 0.78rem;
}

.validation-issues {
  margin-top: 0.85rem;
  display: grid;
  gap: 0.45rem;
}

.validation-issue {
  display: flex;
  align-items: flex-start;
  gap: 0.45rem;
  color: var(--text-primary);
  font-size: 0.76rem;
}

.validation-issue.error i {
  color: var(--danger-color);
}

.validation-issue.warning i {
  color: var(--warn-color);
}
</style>
