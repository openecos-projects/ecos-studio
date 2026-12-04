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
          : 'h-[88vh] max-h-[min(900px,100%)] max-w-6xl rounded-[20px]'
      "
      :data-current-step="currentStep"
    >
      <button
        type="button"
        class="absolute top-5 right-15 z-20 flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg border border-(--border-color) bg-(--bg-secondary)/60 text-(--text-secondary) transition-colors hover:bg-(--bg-secondary) hover:text-(--text-primary)"
        :title="isWizardMaximized ? 'Restore window' : 'Maximize window'"
        :aria-label="isWizardMaximized ? 'Restore window' : 'Maximize window'"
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
        class="absolute top-5 right-5 z-20 flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg border border-(--border-color) bg-(--bg-secondary)/60 text-(--text-secondary) transition-colors hover:bg-(--bg-secondary) hover:text-(--text-primary)"
        title="Close"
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
              Build a project-scoped RTL2GDS workspace.
            </p>
            <div
              v-if="sourceContext"
              class="mt-4 rounded-lg border border-(--accent-color)/35 bg-(--accent-color)/10 p-3 text-xs"
            >
              <p class="font-bold text-(--text-primary)">Created from</p>
              <p class="mt-1 truncate text-(--text-secondary)">
                {{ sourceContext.projectName || projectContext.project_name }} /
                {{ sourceContext.workspaceName || sourceContext.workspaceId }} /
                {{ sourceContext.step }} output
              </p>
            </div>
          </div>

          <div class="grid gap-3">
            <button
              v-for="step in steps"
              :key="step.id"
              type="button"
              class="group flex w-full cursor-default items-center gap-3 rounded-lg border px-3 py-3 text-left transition-colors"
              :class="[
                currentStep === step.id
                  ? 'border-(--accent-color) bg-(--accent-color)/10 text-(--text-primary)'
                  : step.id <= highestStep
                    ? 'border-(--border-color) bg-(--bg-primary)/65 text-(--text-primary) hover:border-(--accent-color)/50'
                    : 'border-(--border-color)/70 bg-transparent text-(--text-secondary)',
              ]"
              @click="handleStepClick(step.id)"
            >
              <span
                class="flex h-8 w-8 shrink-0 items-center justify-center rounded-md border text-sm font-bold"
                :class="[
                  currentStep > step.id
                    ? 'border-(--accent-color) bg-(--accent-color) text-white'
                    : currentStep === step.id
                      ? 'border-(--accent-color) bg-(--accent-color) text-white'
                      : 'border-(--border-color) bg-(--bg-secondary)/55',
                ]"
              >
                <i v-if="currentStep > step.id" class="ri-check-line text-base"></i>
                <span v-else>{{ step.id }}</span>
              </span>
              <span class="min-w-0">
                <span class="block truncate text-sm font-semibold">{{ step.title }}</span>
                <span
                  v-if="currentStep === step.id"
                  class="mt-0.5 block text-[11px] font-semibold tracking-wide text-(--accent-color) uppercase"
                  >Active</span
                >
              </span>
            </button>
          </div>
        </aside>

        <main class="flex min-w-0 flex-1 flex-col">
          <section
            class="custom-scrollbar min-h-0 flex-1"
            :class="
              currentStep === 6
                ? 'overflow-y-auto p-4 md:p-5'
                : 'overflow-y-auto p-6 md:p-8'
            "
          >
            <div
              v-if="currentStep >= 4 && workspaceCreationModelError"
              class="mx-auto mt-8 mb-5 max-w-5xl rounded-lg border border-red-500/35 bg-red-500/10 px-4 py-3 text-sm text-red-700 dark:text-red-300"
            >
              <p role="alert">{{ workspaceCreationModelError }}</p>
              <button
                type="button"
                class="mt-2 cursor-pointer rounded-md border border-current px-3 py-1 font-semibold"
                @click="refreshWorkspaceCreationModel"
              >
                Retry
              </button>
            </div>
            <Transition name="motion-swap" mode="out-in">
              <div
                v-if="currentStep === 1"
                key="project-setup"
                class="mx-auto w-full max-w-3xl"
              >
                <header v-if="standaloneWorkspace" class="mb-7">
                  <h2 class="text-2xl font-bold text-(--text-primary)">
                    Workspace Setup
                  </h2>
                  <p class="mt-2 text-sm text-(--text-secondary)">
                    Review the standalone workspace that will be updated.
                  </p>
                </header>

                <header v-else class="mb-7">
                  <h2 class="text-2xl font-bold text-(--text-primary)">Project Setup</h2>
                  <p class="mt-2 text-sm text-(--text-secondary)">
                    {{
                      lockProjectContext
                        ? 'Create a workspace in the selected backend project.'
                        : 'Choose the project that will own this workspace, or define a project root for a new project.'
                    }}
                  </p>
                </header>

                <div
                  v-if="standaloneWorkspace"
                  class="rounded-xl border border-(--border-color) bg-(--bg-secondary)/20 p-5"
                >
                  <span
                    class="block text-xs font-semibold tracking-wide text-(--text-secondary) uppercase"
                    >Workspace Path</span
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
                      class="rounded-md px-4 py-2 text-sm font-semibold transition-colors"
                      :class="
                        projectContext.mode === 'select'
                          ? 'bg-(--accent-color) text-white'
                          : 'text-(--text-secondary) hover:text-(--text-primary)'
                      "
                      @click="setProjectMode('select')"
                    >
                      Select Project
                    </button>
                    <button
                      type="button"
                      class="rounded-md px-4 py-2 text-sm font-semibold transition-colors"
                      :class="
                        projectContext.mode === 'create'
                          ? 'bg-(--accent-color) text-white'
                          : 'text-(--text-secondary) hover:text-(--text-primary)'
                      "
                      @click="setProjectMode('create')"
                    >
                      Create Project
                    </button>
                  </div>

                  <div v-if="projectContext.mode === 'select'" class="space-y-5">
                    <div>
                      <label
                        class="mb-2 block text-sm font-semibold text-(--text-primary)"
                        >Project Root <span class="text-red-500">*</span></label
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
                          class="inline-flex shrink-0 items-center gap-2 rounded-lg border border-(--border-color) bg-(--bg-primary)/75 px-4 py-2.5 text-sm font-semibold text-(--text-primary) transition-colors hover:bg-(--bg-secondary)"
                          @click="selectProjectRoot"
                        >
                          <i class="ri-folder-open-line"></i>
                          Browse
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
                          >Recent Projects</span
                        >
                        <span class="text-[11px] text-(--text-secondary)"
                          >{{ projectHistory.length }} projects</span
                        >
                      </div>
                      <div
                        class="custom-scrollbar max-h-40 space-y-2 overflow-y-auto pr-1"
                      >
                        <button
                          v-for="project in projectHistory"
                          :key="project.path"
                          type="button"
                          class="flex w-full cursor-pointer items-center justify-between gap-3 rounded-lg border px-3 py-2 text-left transition-colors"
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
                              class="block truncate text-sm font-semibold text-(--text-primary)"
                              >{{ project.name }}</span
                            >
                            <span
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
                      Loading recent projects...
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
                        >Project Name</label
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
                        >Project Name <span class="text-red-500">*</span></label
                      >
                      <input
                        v-model="projectContext.project_name"
                        type="text"
                        placeholder="gcd_backend"
                        class="w-full rounded-lg border border-(--border-color) bg-(--bg-primary)/75 px-3 py-2.5 text-sm text-(--text-primary) outline-none focus:border-(--accent-color)"
                      />
                      <p v-if="projectNameError" class="mt-2 text-xs text-red-500">
                        {{ projectNameError }}
                      </p>
                    </div>

                    <div>
                      <label
                        class="mb-2 block text-sm font-semibold text-(--text-primary)"
                        >Project Parent Path <span class="text-red-500">*</span></label
                      >
                      <div class="flex gap-3">
                        <input
                          v-model="projectParentPath"
                          readonly
                          type="text"
                          placeholder="/projects"
                          class="min-w-0 flex-1 rounded-lg border border-(--border-color) bg-(--bg-primary)/75 px-3 py-2.5 text-sm text-(--text-primary) outline-none"
                          @click="selectProjectParentPath"
                        />
                        <button
                          type="button"
                          class="inline-flex shrink-0 items-center gap-2 rounded-lg border border-(--border-color) bg-(--bg-primary)/75 px-4 py-2.5 text-sm font-semibold text-(--text-primary) transition-colors hover:bg-(--bg-secondary)"
                          @click="selectProjectParentPath"
                        >
                          <i class="ri-folder-open-line"></i>
                          Browse
                        </button>
                      </div>
                    </div>
                  </div>

                  <div
                    class="mt-6 rounded-lg border border-(--border-color) bg-(--bg-primary)/70 p-4"
                  >
                    <div class="grid gap-3 text-sm md:grid-cols-2">
                      <div>
                        <span
                          class="block text-xs font-semibold tracking-wide text-(--text-secondary) uppercase"
                          >Project Path</span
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
                          >Project Metadata</span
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
              </div>

              <div
                v-else-if="currentStep === 2"
                key="import-rtl"
                class="mx-auto w-full max-w-5xl"
              >
                <header class="mb-7">
                  <h2 class="text-2xl font-bold text-(--text-primary)">Import RTL</h2>
                  <p class="mt-2 text-sm text-(--text-secondary)">
                    A required project phase: the selected RTL files or filelist are
                    copied into the project's rtl/ folder by the ECC CLI at creation.
                  </p>
                </header>

                <div
                  class="rounded-xl border border-(--border-color) bg-(--bg-secondary)/20 p-5"
                >
                  <RtlImportStep
                    :verilog="config.rtl_list"
                    :filelist="filelistPath"
                    :imported-source="importedDesignSource"
                    @update:selection="onPendingRtlChange"
                  />
                </div>
                <p v-if="rtlImportBlockedReason" class="mt-4 text-xs text-red-500">
                  {{ rtlImportBlockedReason }}
                </p>
              </div>

              <div
                v-else-if="currentStep === 3"
                key="basic-info"
                class="mx-auto w-full max-w-3xl"
              >
                <header class="mb-7">
                  <h2 class="text-2xl font-bold text-(--text-primary)">Basic Info</h2>
                  <p class="mt-2 text-sm text-(--text-secondary)">
                    Name the workspace and confirm where it will be created.
                  </p>
                </header>

                <div
                  class="space-y-6 rounded-xl border border-(--border-color) bg-(--bg-secondary)/20 p-5"
                >
                  <div>
                    <label class="mb-2 block text-sm font-semibold text-(--text-primary)"
                      >Workspace Name <span class="text-red-500">*</span></label
                    >
                    <input
                      v-model="workspaceName"
                      type="text"
                      placeholder="density_065_from_floorplan"
                      :disabled="lockWorkspaceDirectory"
                      class="w-full rounded-lg border px-3 py-2.5 text-sm text-(--text-primary) transition-colors outline-none"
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
                    <label class="mb-2 block text-sm font-semibold text-(--text-primary)"
                      >Description</label
                    >
                    <textarea
                      v-model="config.parameters.description"
                      rows="3"
                      placeholder="Optional workspace notes"
                      class="w-full resize-none rounded-lg border border-(--border-color) bg-(--bg-primary)/75 px-3 py-2.5 text-sm text-(--text-primary) outline-none focus:border-(--accent-color)"
                    ></textarea>
                  </div>

                  <div>
                    <label class="mb-2 block text-sm font-semibold text-(--text-primary)"
                      >Workspace Location</label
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
                        project root + Workspace Name
                      </p>
                    </div>
                    <p v-if="workspaceLocationError" class="mt-2 text-xs text-red-500">
                      {{ workspaceLocationError }}
                    </p>
                    <p
                      v-else-if="managedWorkspacePreview"
                      class="mt-2 text-xs text-(--text-secondary)"
                    >
                      Workspace will be created at {{ managedWorkspacePreview }}.
                    </p>
                  </div>
                </div>
              </div>

              <div
                v-else-if="currentStep === 4"
                key="flow-setup"
                class="mx-auto w-full max-w-5xl"
              >
                <header class="mb-7">
                  <h2 class="text-2xl font-bold text-(--text-primary)">Flow Setup</h2>
                  <p class="mt-2 text-sm text-(--text-secondary)">
                    Select a continuous harden flow range. Step order remains fixed.
                  </p>
                  <WorkspaceExecutionSettings
                    v-model="stepSubprocess"
                    :supported="supportsWorkspaceExecution"
                    :inherit="Boolean(sourceContext)"
                  />
                  <label
                    class="mt-4 flex cursor-pointer items-center gap-3 text-sm text-(--text-primary)"
                  >
                    <input
                      v-model="config.parameters.replay_enabled"
                      type="checkbox"
                      data-testid="replay-capture-toggle"
                    />
                    <span
                      >Capture Replay data
                      <span class="text-(--text-secondary)"
                        >— view layout changes after the run completes</span
                      ></span
                    >
                  </label>
                </header>

                <div
                  class="rounded-xl border border-(--border-color) bg-(--bg-secondary)/20 p-5"
                >
                  <div
                    class="mb-5 grid gap-3 rounded-lg border border-(--border-color) bg-(--bg-primary)/70 p-4 text-sm md:grid-cols-3"
                  >
                    <div>
                      <span
                        class="block text-xs font-semibold tracking-wide text-(--text-secondary) uppercase"
                        >Start Step</span
                      >
                      <select
                        v-if="canChooseFlowStartStep"
                        id="workspace-flow-start"
                        aria-label="Start Step"
                        :value="flowStartStep"
                        :disabled="
                          isLoadingWorkspaceCreationModel || flowStepOptions.length === 0
                        "
                        class="mt-1 w-full cursor-pointer rounded-lg border border-(--border-color) bg-(--bg-primary)/75 px-2.5 py-1.5 text-sm font-semibold text-(--text-primary) transition-colors outline-none focus:border-(--accent-color)"
                        @change="selectFlowStartStep"
                      >
                        <option
                          v-for="step in flowStepOptions"
                          :key="step.name"
                          :value="step.name"
                          :disabled="isFlowStepStartDisabled(step.name)"
                        >
                          {{ step.name }}
                        </option>
                      </select>
                      <p v-else class="mt-1 font-semibold text-(--text-primary)">
                        {{ flowStartStep }}
                      </p>
                    </div>
                    <div>
                      <span
                        class="block text-xs font-semibold tracking-wide text-(--text-secondary) uppercase"
                        >End Step</span
                      >
                      <p class="mt-1 font-semibold text-(--text-primary)">
                        {{ flowEndStep }}
                      </p>
                    </div>
                    <div>
                      <span
                        class="block text-xs font-semibold tracking-wide text-(--text-secondary) uppercase"
                        >Selected Steps</span
                      >
                      <p class="mt-1 font-semibold text-(--text-primary)">
                        {{ runnableFlowSteps.length }}
                      </p>
                    </div>
                  </div>

                  <div
                    v-if="supportsFlowDraft && runnableFlowSteps.length"
                    class="mb-5 text-sm"
                  >
                    <label for="workspace-lec-after" class="mr-2 font-semibold"
                      >Insert LEC after</label
                    >
                    <select
                      id="workspace-lec-after"
                      v-model="lecInsertion"
                      name="lec-after"
                      class="rounded-md border border-(--border-color) bg-(--bg-primary) px-2 py-1"
                    >
                      <option value="">Keep project setting</option>
                      <option v-for="step in runnableFlowSteps" :key="step" :value="step">
                        {{ step }}
                      </option>
                    </select>
                    <fieldset
                      v-if="declaredFlowSelection?.insertSteps?.length"
                      class="mt-3"
                    >
                      <legend class="text-xs font-semibold">
                        Keep project LEC checks
                      </legend>
                      <label
                        v-for="check in declaredFlowSelection.insertSteps"
                        :key="check"
                        class="mt-2 mr-4 inline-flex items-center gap-2"
                      >
                        <input
                          type="checkbox"
                          :checked="!removedLecChecks.has(check)"
                          @change="toggleLecRemoval(check)"
                        />
                        {{ check }}
                      </label>
                    </fieldset>
                    <label
                      for="workspace-parallel-steps"
                      class="mt-4 block font-semibold"
                    >
                      Maximum parallel flow steps
                    </label>
                    <input
                      id="workspace-parallel-steps"
                      v-model.number="maxParallelSteps"
                      type="number"
                      min="1"
                      step="1"
                      :placeholder="
                        String(declaredFlowSelection?.maxParallelSteps ?? 'ECC default')
                      "
                      class="mt-2 w-36 rounded-md border border-(--border-color) bg-(--bg-primary) px-2 py-1"
                    />
                    <p
                      v-if="validFlowConcurrency()"
                      class="mt-1 text-xs text-(--text-secondary)"
                    >
                      Applies to the project. Leave blank to keep its current limit.
                    </p>
                    <p v-else class="mt-1 text-xs text-red-600 dark:text-red-300">
                      Enter a whole number of 1 or more.
                    </p>
                  </div>

                  <p
                    v-if="sourceContext"
                    class="mb-5 rounded-lg border border-(--border-color) bg-(--bg-primary)/60 px-4 py-3 text-xs text-(--text-secondary)"
                  >
                    Cannot select steps before the source output. This workspace starts at
                    {{ sourceContext.startStep || flowStartStep }} and reuses previous
                    results from
                    {{ sourceContext.workspaceName || sourceContext.workspaceId }}.
                  </p>

                  <p
                    v-if="isLoadingWorkspaceCreationModel"
                    class="rounded-lg border border-(--border-color) bg-(--bg-primary)/60 px-4 py-3 text-xs text-(--text-secondary)"
                  >
                    Loading ECC flow steps…
                  </p>
                  <p
                    v-else-if="
                      flowStepOptions.length === 0 && !workspaceCreationModelError
                    "
                    class="rounded-lg border border-(--border-color) bg-(--bg-primary)/60 px-4 py-3 text-xs text-(--text-secondary)"
                  >
                    Flow steps are unavailable: the ECC runtime did not provide a flow
                    definition. Check the runtime logs and reopen this wizard.
                  </p>
                  <div
                    v-else-if="flowStepOptions.length"
                    class="grid gap-4 sm:grid-cols-2 xl:grid-cols-4"
                  >
                    <div
                      v-for="(step, index) in flowStepOptions"
                      :key="step.name"
                      class="relative"
                    >
                      <div
                        :data-flow-step-card="step.name"
                        class="flex h-full min-h-[104px] flex-col rounded-xl border p-4 transition-colors"
                        :class="[
                          isFlowStepLocked(step.name)
                            ? 'cursor-not-allowed border-(--border-color)/60 bg-(--bg-secondary)/25 opacity-45'
                            : isFlowStepBeforeStart(step.name)
                              ? 'cursor-not-allowed border-(--border-color)/60 bg-(--bg-secondary)/25 opacity-45'
                              : isFlowStepRunnable(step.name)
                                ? 'cursor-pointer border-(--accent-color) bg-(--accent-color)/10'
                                : 'cursor-pointer border-(--border-color) bg-(--bg-primary)/65 hover:border-(--accent-color)/45',
                          !isFlowStepLocked(step.name) &&
                          defaultSkippedFlowStepNames.has(step.name)
                            ? 'border-dashed'
                            : '',
                        ]"
                        @click="setFlowBoundary(step.name)"
                      >
                        <button
                          type="button"
                          class="flex w-full flex-1 cursor-pointer flex-col text-left disabled:cursor-not-allowed"
                          :disabled="
                            isFlowStepLocked(step.name) ||
                            isFlowStepBeforeStart(step.name)
                          "
                        >
                          <span class="mb-3 flex items-center justify-between gap-3">
                            <span class="flex min-w-0 items-center gap-2">
                              <span
                                class="flex h-6 w-6 shrink-0 items-center justify-center rounded-md border text-xs font-bold"
                                :class="
                                  isFlowStepRunnable(step.name)
                                    ? 'border-(--accent-color) bg-(--accent-color) text-white'
                                    : 'border-(--border-color) text-(--text-secondary)'
                                "
                              >
                                <span>{{ index + 1 }}</span>
                              </span>
                              <span
                                class="min-w-0 font-semibold break-words text-(--text-primary)"
                                >{{ step.name }}</span
                              >
                            </span>
                            <input
                              type="checkbox"
                              class="h-4 w-4 shrink-0 accent-(--accent-color)"
                              :checked="isFlowStepRunnable(step.name)"
                              readonly
                              @click.prevent
                            />
                          </span>
                          <span
                            class="flex-1 text-xs leading-5 text-(--text-secondary)"
                            >{{ step.description }}</span
                          >
                          <span
                            v-if="isFlowStepLocked(step.name)"
                            class="mt-2 text-[11px] font-semibold text-(--text-secondary)"
                          >
                            Reused from source
                          </span>
                          <span
                            v-else-if="isFlowStepBeforeStart(step.name)"
                            class="mt-2 text-[11px] font-semibold text-(--text-secondary)"
                          >
                            Before start
                          </span>
                          <span
                            v-else-if="skippedFlowStepNames.has(step.name)"
                            class="mt-2 text-[11px] font-semibold text-(--text-secondary)"
                          >
                            Skipped
                          </span>
                          <span
                            v-else-if="skippableFlowStepNames.has(step.name)"
                            class="mt-2 text-[11px] font-semibold text-(--text-secondary)"
                          >
                            Skippable
                          </span>
                        </button>

                        <label
                          v-if="
                            !sourceContext &&
                            !standaloneWorkspace &&
                            selectedFlowSteps.includes(step.name) &&
                            skippableFlowStepNames.has(step.name)
                          "
                          class="mt-2 flex items-center gap-2 text-xs text-(--text-secondary)"
                          @click.stop
                        >
                          <input
                            type="checkbox"
                            :name="`run-${step.name}`"
                            :checked="!skippedFlowStepNames.has(step.name)"
                            :disabled="
                              step.name === flowStartStep || step.name === flowEndStep
                            "
                            @change="
                              flowStepChoices.set(
                                step.name,
                                ($event.target as HTMLInputElement).checked,
                              )
                            "
                          />
                          Run {{ step.name }} in this project
                        </label>

                        <div
                          v-if="
                            sameFlowStepName(step.name, 'cts') &&
                            isFlowStepRunnable(step.name)
                          "
                          class="mt-4 border-t border-(--border-color)/70 pt-3"
                          @click.stop
                        >
                          <label
                            for="cts-clock-tree-visualization"
                            class="flex cursor-pointer items-center gap-2.5"
                          >
                            <input
                              id="cts-clock-tree-visualization"
                              v-model="config.parameters.clock_tree"
                              @change="editedParameterFields.add('clock_tree')"
                              type="checkbox"
                              class="h-4 w-4 shrink-0 accent-(--accent-color)"
                            />
                            <span class="text-xs font-semibold text-(--text-primary)"
                              >Clock-tree visualization</span
                            >
                          </label>
                        </div>

                        <div
                          v-if="step.name === 'sta' && isFlowStepRunnable(step.name)"
                          class="mt-4 border-t border-(--border-color)/70 pt-3"
                          @click.stop
                        >
                          <label
                            for="sta-max-parallel-corners"
                            class="block text-xs font-semibold text-(--text-primary)"
                          >
                            STA maximum parallel corners
                          </label>
                          <select
                            v-if="staParallelCornerLimit !== null"
                            id="sta-max-parallel-corners"
                            v-model.number="config.parameters.sta_max_parallel_corners"
                            @change="
                              editedParameterFields.add('sta_max_parallel_corners')
                            "
                            class="mt-2 w-full cursor-pointer rounded-md border border-(--border-color) bg-(--bg-primary)/75 px-2 py-1.5 text-xs text-(--text-primary)"
                          >
                            <option
                              v-for="count in staParallelCornerLimit"
                              :key="count"
                              :value="count"
                            >
                              {{ count }}
                            </option>
                          </select>
                          <input
                            v-else
                            id="sta-max-parallel-corners"
                            v-model.number="config.parameters.sta_max_parallel_corners"
                            type="number"
                            min="1"
                            step="1"
                            class="mt-2 w-full rounded-md border border-(--border-color) bg-(--bg-primary)/75 px-2 py-1.5 text-xs text-(--text-primary)"
                          />
                        </div>

                        <div
                          v-if="
                            step.name === 'macro_placement' &&
                            isFlowStepRunnable(step.name)
                          "
                          class="mt-4 border-t border-(--border-color)/70 pt-3"
                          @click.stop
                        >
                          <label
                            for="macro-manual-placement"
                            class="flex cursor-pointer items-center gap-2.5"
                          >
                            <input
                              id="macro-manual-placement"
                              v-model="config.parameters.manual_macro_placement"
                              @change="
                                editedParameterFields.add('manual_macro_placement')
                              "
                              type="checkbox"
                              class="h-4 w-4 shrink-0 accent-(--accent-color)"
                            />
                            <span class="text-xs font-semibold text-(--text-primary)"
                              >Manual macro placement</span
                            >
                          </label>
                        </div>
                      </div>
                      <span
                        v-if="index < flowStepOptions.length - 1 && (index + 1) % 4 !== 0"
                        class="flow-step-connector"
                        aria-hidden="true"
                      >
                        <span class="flow-step-connector-line"></span>
                        <span class="flow-step-connector-dot"></span>
                      </span>
                    </div>
                  </div>
                </div>
              </div>

              <div
                v-else-if="currentStep === 5"
                key="design-files"
                class="mx-auto w-full max-w-5xl"
              >
                <header class="mb-7">
                  <h2 class="text-2xl font-bold text-(--text-primary)">Design Files</h2>
                  <p class="mt-2 text-sm text-(--text-secondary)">
                    ECC validates the files for the selected flow entry.
                  </p>
                </header>

                <div
                  class="grid min-h-[520px] overflow-hidden rounded-xl border border-(--border-color) bg-(--bg-secondary)/20 lg:grid-cols-[240px_1fr]"
                >
                  <nav
                    class="border-b border-(--border-color) bg-(--bg-primary)/60 p-3 lg:border-r lg:border-b-0"
                  >
                    <button
                      v-for="item in designInputTypes"
                      :key="item.key"
                      type="button"
                      class="mb-2 flex w-full cursor-pointer items-center justify-between rounded-lg border px-3 py-3 text-left transition-colors"
                      :class="
                        activeDesignInputType === item.key
                          ? 'border-(--accent-color) bg-(--accent-color)/10'
                          : 'border-transparent hover:border-(--border-color) hover:bg-(--bg-secondary)/60'
                      "
                      @click="activeDesignInputType = item.key"
                    >
                      <span>
                        <span class="block text-sm font-semibold text-(--text-primary)">{{
                          item.label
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
                            Design Source
                          </h4>
                          <p class="mt-1 text-xs text-(--text-secondary)">
                            Reused from the project's imported RTL
                            {{
                              designSourceSummary?.filelistPath ? 'filelist' : 'files'
                            }}.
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
                            {{ designSourceSummary.rtlPaths.length }} RTL file{{
                              designSourceSummary.rtlPaths.length === 1 ? '' : 's'
                            }}
                          </p>
                          <p v-else class="mt-2 text-xs text-red-500">
                            No design source available — complete the Import RTL step.
                          </p>
                        </div>
                        <button
                          type="button"
                          class="shrink-0 cursor-pointer rounded-lg border border-(--border-color) px-3 py-1.5 text-xs font-semibold text-(--text-primary) transition-colors hover:bg-(--bg-secondary)/60"
                          @click="jumpToStep(2)"
                        >
                          Change in Import RTL
                        </button>
                      </div>
                    </div>

                    <div
                      class="rounded-xl border border-(--border-color) bg-(--bg-primary)/65 p-5"
                      @dragover.prevent
                      @drop.prevent="dropDesignInput"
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
                      </div>

                      <div class="flex flex-col gap-3 md:flex-row">
                        <input
                          :value="getDesignInputPath(activeDesignInputType)"
                          readonly
                          type="text"
                          :placeholder="
                            isReconfiguringWorkspace && activeDesignInputType === 'sdc'
                              ? 'Keep saved workspace timing constraints'
                              : 'No file imported'
                          "
                          class="min-w-0 flex-1 rounded-lg border border-(--border-color) bg-(--bg-secondary)/35 px-3 py-2.5 text-sm text-(--text-primary) outline-none"
                        />
                        <button
                          type="button"
                          class="inline-flex shrink-0 cursor-pointer items-center justify-center gap-2 rounded-lg bg-(--accent-color) px-5 py-2.5 text-sm font-semibold text-white transition-opacity hover:opacity-90"
                          @click="importDesignInput(activeDesignInputType)"
                        >
                          <i class="ri-upload-2-line"></i>
                          {{
                            activeDesignInputType === 'sdc'
                              ? 'Import Timing Inputs'
                              : `Import ${activeDesignInput?.label || 'File'}`
                          }}
                        </button>
                      </div>
                      <p
                        v-if="activeDesignInputType === 'sdc'"
                        class="mt-3 text-xs text-(--text-secondary)"
                      >
                        {{
                          isReconfiguringWorkspace && !sdcPath
                            ? 'Using the timing constraints saved in this workspace.'
                            : 'Optional. Choose or drop the timing template from ecc init, or another .tcl or .toml file with the five ECC timing fields.'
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
              </div>

              <div
                v-else-if="currentStep === 6"
                key="pdk-config"
                class="mx-auto flex min-h-full w-full max-w-5xl flex-col"
              >
                <header class="mb-4 shrink-0">
                  <h2 class="text-xl font-bold text-(--text-primary)">PDK Config</h2>
                  <p class="mt-1 text-xs text-(--text-secondary)">
                    {{
                      lockPdkSelection
                        ? 'This workspace keeps its saved PDK and resource selection.'
                        : 'Select an imported PDK, then use ECC defaults or customize PDK resource files.'
                    }}
                  </p>
                </header>

                <div class="grid gap-3">
                  <section
                    :inert="lockPdkSelection"
                    class="rounded-xl border border-(--border-color) bg-(--bg-secondary)/20 p-3"
                  >
                    <div class="mb-3 flex items-center justify-between gap-3">
                      <h3 class="text-sm font-bold text-(--text-primary)">
                        Process Design Kit
                      </h3>
                      <button
                        type="button"
                        class="inline-flex cursor-pointer items-center gap-1 rounded-md px-2 py-1 text-xs font-semibold text-(--accent-color) transition-colors hover:bg-(--accent-color)/10"
                        @click="handleImportPdk"
                      >
                        <i class="ri-add-line"></i>
                        Import PDK
                      </button>
                    </div>

                    <div
                      v-if="pdkOptions.length > 0"
                      class="custom-scrollbar grid max-h-[220px] gap-2 overflow-y-auto pr-1 md:grid-cols-2"
                    >
                      <div
                        v-for="pdk in pdkOptions"
                        :key="pdk.id"
                        class="group relative rounded-lg border p-3 text-left transition-colors"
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
                          :aria-pressed="selectedPdkId === pdk.id"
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
                                  pdk.source === 'managed' ? 'Resource Manager' : 'Local'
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
                                    ? 'bg-amber-500/10 text-amber-600 dark:text-amber-400'
                                    : 'bg-red-500/10 text-red-500'
                                "
                              >
                                {{
                                  pdk.readiness === 'missing'
                                    ? 'Missing'
                                    : pdk.readiness === 'invalid'
                                      ? 'Defaults invalid'
                                      : 'Unverified'
                                }}
                              </span>
                            </span>
                            <i
                              v-if="selectedPdkId === pdk.id && isPdkEligible(pdk)"
                              class="ri-checkbox-circle-fill text-xl text-green-500"
                            ></i>
                            <i
                              v-else-if="selectedPdkId === pdk.id"
                              class="ri-error-warning-fill text-xl text-red-500"
                              aria-label="Selected PDK is invalid"
                            ></i>
                          </span>
                          <span
                            class="block truncate font-mono text-xs text-(--text-secondary)"
                            :title="pdk.path"
                            >{{ pdk.path }}</span
                          >
                        </button>
                        <span
                          v-if="pdkValidationMessage(pdk)"
                          class="mt-2 block text-xs leading-5"
                          :class="
                            pdk.readiness === 'unverified'
                              ? 'text-amber-600 dark:text-amber-400'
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
                            validatingPdkId === pdk.id ? 'Checking...' : 'Re-check PDK'
                          }}
                        </button>
                        <button
                          v-if="pdk.readiness === 'missing'"
                          type="button"
                          class="mt-2 ml-4 inline-flex cursor-pointer items-center gap-1 text-xs font-semibold text-(--accent-color) hover:underline"
                          @click.stop="handleLocatePdk(pdk.id)"
                        >
                          <i class="ri-folder-open-line" aria-hidden="true"></i>
                          Locate
                        </button>
                        <button
                          v-if="pdk.source === 'imported' && selectedPdkId !== pdk.id"
                          type="button"
                          class="duration-fast absolute top-3 right-3 flex h-7 w-7 cursor-pointer items-center justify-center rounded-md text-(--text-secondary) opacity-45 transition-[color,background-color,opacity] group-hover:opacity-100 hover:bg-red-500/10 hover:text-red-500 focus-visible:opacity-100"
                          title="Remove PDK"
                          aria-label="Remove PDK"
                          @click.stop="handleRemovePdk(pdk.id)"
                        >
                          <i class="ri-delete-bin-line" aria-hidden="true"></i>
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
                      <h4 class="font-semibold text-(--text-primary)">No PDK Imported</h4>
                      <button
                        type="button"
                        class="mt-4 inline-flex cursor-pointer items-center gap-2 rounded-lg bg-(--accent-color) px-5 py-2.5 text-sm font-semibold text-white transition-opacity hover:opacity-90"
                        @click="handleImportPdk"
                      >
                        <i class="ri-folder-add-line"></i>
                        Select PDK Directory
                      </button>
                    </div>
                  </section>

                  <section
                    class="rounded-xl border border-(--border-color) bg-(--bg-secondary)/20 p-3"
                  >
                    <div class="mb-3 min-w-0 border-b border-(--border-color) pb-3">
                      <h3 class="text-sm font-bold text-(--text-primary)">PDK Path</h3>
                      <p class="mt-1 text-xs text-(--text-secondary)">
                        {{ displayedPdkName || 'No PDK selected' }}
                      </p>
                      <p
                        class="mt-1 font-mono text-xs break-all text-(--text-primary)"
                        :title="displayedPdkRoot"
                      >
                        {{ displayedPdkRoot || 'No PDK path configured.' }}
                      </p>
                      <p
                        v-if="isOverridingDeclaredProjectPdk"
                        role="status"
                        class="mt-2 text-xs text-(--text-secondary)"
                      >
                        Creating the workspace will update ecc.toml from
                        {{ projectEccPdkConfig?.pdkRoot || projectEccPdkConfig?.pdkName }}
                        to {{ displayedPdkRoot }}.
                      </p>
                      <div
                        v-if="projectPdkMismatch"
                        role="alert"
                        class="mt-2 text-xs text-amber-600"
                      >
                        The PDK in ecc.toml does not match an available installation.
                        {{
                          canOverrideDeclaredProjectPdk
                            ? 'Select an installed PDK or import the declared PDK to continue.'
                            : 'Import the declared PDK to continue.'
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
                              ? 'Importing PDK...'
                              : 'Import PDK from ecc.toml'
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
                            External PDK Paths
                          </h3>
                          <p class="mt-1 text-xs text-(--text-secondary)">
                            Import macro LEF/lib pools outside the selected PDK (recorded
                            in the project's ecc.toml). Their files join the Manual Config
                            resource picker.
                          </p>
                        </div>
                        <button
                          type="button"
                          class="shrink-0 cursor-pointer rounded-md border border-(--border-color) bg-(--bg-primary)/75 px-3 py-1.5 text-xs font-semibold text-(--text-primary) transition-colors hover:border-(--accent-color)/45"
                          :disabled="lockPdkSelection"
                          @click="handleAddExternalPdkPath"
                        >
                          <i class="ri-add-line mr-1"></i>
                          Add External Path
                        </button>
                      </div>
                      <p
                        v-if="isLoadingProjectEccPdk"
                        class="text-xs text-(--text-secondary)"
                      >
                        Loading project PDK paths...
                      </p>
                      <p
                        v-else-if="externalPdkPaths.length === 0"
                        class="rounded-lg border border-dashed border-(--border-color) px-3 py-2 text-xs text-(--text-secondary)"
                      >
                        No external PDK paths declared.
                      </p>
                      <ul v-else class="grid gap-1.5">
                        <li
                          v-for="path in externalPdkPaths"
                          :key="path"
                          class="flex items-center justify-between gap-3 rounded-lg border border-(--border-color) bg-(--bg-primary)/60 px-3 py-1.5"
                        >
                          <span
                            class="min-w-0 truncate font-mono text-xs text-(--text-primary)"
                            :title="path"
                            >{{ path }}</span
                          >
                          <button
                            type="button"
                            class="shrink-0 cursor-pointer rounded-md px-2 py-0.5 text-xs text-(--text-secondary) transition-colors hover:text-red-500"
                            title="Remove external PDK path"
                            :disabled="lockPdkSelection"
                            @click="handleRemoveExternalPdkPath(path)"
                          >
                            <i class="ri-delete-bin-line"></i>
                          </button>
                        </li>
                      </ul>
                    </section>

                    <div class="mb-3">
                      <h3 class="text-sm font-bold text-(--text-primary)">Config Mode</h3>
                      <p class="mt-1 text-xs text-(--text-secondary)">
                        Both modes require a readable PDK. Default Config uses ECC's known
                        layout; Manual Config lets you choose resource files after the PDK
                        passes validation.
                      </p>
                      <p
                        v-if="selectedPdk && !defaultConfigAvailable"
                        class="mt-2 text-xs leading-5 text-amber-600"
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
                            ? 'border-emerald-300/60 bg-emerald-500/5 text-emerald-700'
                            : 'border-amber-300/60 bg-amber-500/5 text-amber-700'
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
                        class="flex items-start gap-3 rounded-lg border p-3 text-left transition-colors"
                        :class="
                          pdkConfigMode === 'default'
                            ? 'border-(--accent-color) bg-(--accent-color)/10'
                            : defaultConfigAvailable
                              ? 'cursor-pointer border-(--border-color) bg-(--bg-primary)/65 hover:border-(--accent-color)/45'
                              : 'cursor-not-allowed border-(--border-color) bg-(--bg-primary)/40 opacity-65'
                        "
                        :disabled="lockPdkSelection || !defaultConfigAvailable"
                        :title="
                          defaultConfigAvailable
                            ? 'Use ECC defaults for this PDK'
                            : defaultConfigUnavailableReason
                        "
                        @click="pdkConfigMode = 'default'"
                      >
                        <span
                          class="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-md border"
                          :class="
                            pdkConfigMode === 'default'
                              ? 'border-(--accent-color) bg-(--accent-color) text-white'
                              : 'border-(--border-color) text-(--text-secondary)'
                          "
                        >
                          <i v-if="pdkConfigMode === 'default'" class="ri-check-line"></i>
                          <i v-else class="ri-circle-line"></i>
                        </span>
                        <span>
                          <span class="block text-sm font-bold text-(--text-primary)"
                            >Default Config</span
                          >
                          <span
                            class="mt-1 block text-xs leading-5 text-(--text-secondary)"
                            >Use ECC default PDK config for the selected PDK.</span
                          >
                        </span>
                      </button>

                      <button
                        type="button"
                        class="flex cursor-pointer items-start gap-3 rounded-lg border p-3 text-left transition-colors"
                        :class="
                          pdkConfigMode === 'manual'
                            ? 'border-(--accent-color) bg-(--accent-color)/10'
                            : 'border-(--border-color) bg-(--bg-primary)/65 hover:border-(--accent-color)/45'
                        "
                        @click="pdkConfigMode = 'manual'"
                        :disabled="lockPdkSelection"
                      >
                        <span
                          class="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-md border"
                          :class="
                            pdkConfigMode === 'manual'
                              ? 'border-(--accent-color) bg-(--accent-color) text-white'
                              : 'border-(--border-color) text-(--text-secondary)'
                          "
                        >
                          <i v-if="pdkConfigMode === 'manual'" class="ri-check-line"></i>
                          <i v-else class="ri-circle-line"></i>
                        </span>
                        <span>
                          <span class="block text-sm font-bold text-(--text-primary)"
                            >Manual Config</span
                          >
                          <span
                            class="mt-1 block text-xs leading-5 text-(--text-secondary)"
                            >Customize Tech LEF, Cell LEF, and Liberty.</span
                          >
                        </span>
                      </button>
                    </div>
                  </section>

                  <p
                    v-if="
                      pdkConfigMode === 'default' &&
                      !hasProjectPdkResourceOverrides &&
                      !selectedPdk?.defaultResources
                    "
                    class="rounded-lg border border-(--border-color) p-3 text-sm text-(--text-secondary)"
                  >
                    ECC selects the default resources for this installation.
                  </p>
                  <section
                    v-else
                    class="flex min-h-[420px] flex-col rounded-xl border border-(--border-color) bg-(--bg-secondary)/20 p-3"
                  >
                    <div class="mb-3 flex items-start justify-between gap-4">
                      <div>
                        <h3 class="text-sm font-bold text-(--text-primary)">
                          {{
                            pdkConfigMode === 'default'
                              ? 'Effective PDK Resources'
                              : 'Manual PDK Resources'
                          }}
                        </h3>
                        <p class="mt-1 text-xs text-(--text-secondary)">
                          {{
                            pdkConfigMode === 'default'
                              ? 'Files used for this workspace, including project overrides.'
                              : 'Review each resource type, then update the selection when needed.'
                          }}
                        </p>
                      </div>
                      <span
                        class="rounded-md bg-(--bg-primary)/70 px-2 py-1 text-xs text-(--text-secondary)"
                      >
                        {{ selectedPdkResourceCount }} selected
                      </span>
                    </div>
                    <p
                      v-if="
                        pdkConfigMode === 'manual' &&
                        activeManualPdkSelections.length === 0
                      "
                      class="mb-3 rounded-lg border border-amber-300/60 bg-amber-500/10 px-3 py-2 text-xs leading-5 text-amber-700"
                    >
                      <i class="ri-information-line mr-1" aria-hidden="true"></i>
                      Select files for Tech LEF, Cell LEF, and Liberty. Use the refresh
                      button in the panel to choose files from the selected PDK folder.
                    </p>

                    <div
                      class="pdk-manual-resource-shell grid min-h-0 flex-1 gap-3 overflow-hidden xl:grid-cols-[200px_minmax(0,1fr)]"
                    >
                      <aside class="pdk-resource-category-list grid content-start gap-2">
                        <button
                          v-for="item in pdkWizardSteps"
                          :key="item.key"
                          type="button"
                          class="flex cursor-pointer items-start justify-between gap-3 rounded-xl border px-3 py-3 text-left transition-colors"
                          :class="
                            activePdkWizardStep === item.key
                              ? 'border-(--accent-color) bg-(--accent-color)/10'
                              : 'border-(--border-color) bg-(--bg-primary)/65 hover:border-(--accent-color)/40'
                          "
                          @click="activePdkWizardStep = item.key"
                        >
                          <span class="min-w-0">
                            <span class="block text-sm font-bold text-(--text-primary)">{{
                              item.title
                            }}</span>
                            <span
                              class="mt-1 block text-xs leading-5 text-(--text-secondary)"
                              >{{ item.description }}</span
                            >
                          </span>
                          <span
                            class="shrink-0 rounded-md px-2 py-1 text-[11px] font-semibold"
                            :class="
                              activePdkWizardStep === item.key
                                ? 'bg-(--accent-color) text-white'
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
                            v-if="pdkConfigMode === 'manual' && !lockPdkSelection"
                            type="button"
                            class="inline-flex h-9 w-9 shrink-0 cursor-pointer items-center justify-center rounded-lg border border-(--border-color) bg-(--bg-secondary)/45 text-(--text-secondary) transition-colors hover:border-(--accent-color)/45 hover:bg-(--accent-color)/10 hover:text-(--text-primary)"
                            title="Update selection"
                            @click="
                              activePdkStep && openPdkResourcePicker(activePdkStep.key)
                            "
                          >
                            <i class="ri-refresh-line text-base"></i>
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
                                Selected Files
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
                              No file selected.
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
                </div>
              </div>

              <div
                v-else-if="currentStep === 7"
                key="spec-setting"
                class="mx-auto w-full max-w-4xl"
              >
                <header class="mb-7">
                  <h2 class="text-2xl font-bold text-(--text-primary)">Spec Setting</h2>
                  <p class="mt-2 text-sm text-(--text-secondary)">
                    These values are saved into the workspace home params.toml.
                  </p>
                </header>

                <p
                  v-if="isLoadingProjectManifest"
                  class="mb-5 text-sm text-(--text-secondary)"
                >
                  Loading project constraints...
                </p>

                <div
                  class="space-y-5 rounded-xl border border-(--border-color) bg-(--bg-secondary)/20 p-5"
                >
                  <div class="grid gap-5 md:grid-cols-2">
                    <div>
                      <label
                        class="mb-2 block text-sm font-semibold text-(--text-primary)"
                        >Design Name <span class="text-red-500">*</span></label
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
                      :allow-free-text="topModuleAllowsFreeText"
                      :candidates="topModuleCandidates"
                      :message="topModuleFieldMessage"
                      :readonly-input="topModuleIsReadOnly"
                      :suggested="topModuleSuggested"
                      @update:model-value="config.parameters.top_module = $event"
                      @pick="onTopModulePicked"
                    />
                    <div>
                      <label
                        class="mb-2 block text-sm font-semibold text-(--text-primary)"
                        >Clock Signal Name <span class="text-red-500">*</span></label
                      >
                      <input
                        v-model="config.parameters.clock"
                        :readonly="timingDefinesClock"
                        type="text"
                        placeholder="clk"
                        class="w-full rounded-lg border border-(--border-color) bg-(--bg-primary)/75 px-3 py-2.5 text-sm text-(--text-primary) outline-none focus:border-(--accent-color)"
                      />
                    </div>
                    <div>
                      <label
                        class="mb-2 block text-sm font-semibold text-(--text-primary)"
                        >Frequency max [MHz] <span class="text-red-500">*</span></label
                      >
                      <input
                        v-model.number="config.parameters.frequency_max"
                        @input="editedParameterFields.add('frequency_max')"
                        type="number"
                        min="1"
                        step="1"
                        class="w-full rounded-lg border border-(--border-color) bg-(--bg-primary)/75 px-3 py-2.5 text-sm text-(--text-primary) outline-none focus:border-(--accent-color)"
                      />
                    </div>
                    <div>
                      <label
                        class="mb-2 block text-sm font-semibold text-(--text-primary)"
                        for="workspace-max-fanout"
                        >Max Fanout <span class="text-red-500">*</span></label
                      >
                      <input
                        id="workspace-max-fanout"
                        v-model.number="config.parameters.max_fanout"
                        @input="editedParameterFields.add('max_fanout')"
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
                        Integer from {{ CTS_MAX_FANOUT_RANGE[0] }} to
                        {{ CTS_MAX_FANOUT_RANGE[1] }}.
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
                        MPC core template: {{ projectMpc.display_name }} /
                        {{ projectMpc.design.design_name }}
                      </p>
                    </div>
                    <div class="mb-4 flex items-center justify-between gap-3">
                      <h3 class="text-sm font-bold text-(--text-primary)">Die Area</h3>
                      <div
                        class="inline-flex rounded-lg border border-(--border-color) bg-(--bg-secondary)/40 p-1"
                      >
                        <button
                          type="button"
                          class="rounded-md px-3 py-1.5 text-xs font-semibold transition-colors"
                          :class="
                            dieAreaMode === 'width_height'
                              ? 'bg-(--accent-color) text-white'
                              : 'text-(--text-secondary) hover:text-(--text-primary)'
                          "
                          @click="selectDieAreaMode('width_height')"
                        >
                          Width / Height
                        </button>
                        <button
                          type="button"
                          class="rounded-md px-3 py-1.5 text-xs font-semibold transition-colors"
                          :class="
                            dieAreaMode === 'utilization_margin'
                              ? 'bg-(--accent-color) text-white'
                              : 'text-(--text-secondary) hover:text-(--text-primary)'
                          "
                          @click="selectDieAreaMode('utilization_margin')"
                        >
                          Core Utilization
                        </button>
                      </div>
                    </div>

                    <template v-if="dieAreaMode === 'width_height'">
                      <div class="grid gap-5 md:grid-cols-2">
                        <div>
                          <label
                            class="mb-2 block text-sm font-semibold text-(--text-primary)"
                            >Width</label
                          >
                          <input
                            v-model.number="config.parameters.die_width"
                            @input="editedParameterFields.add('die_width')"
                            type="number"
                            min="1"
                            step="1"
                            class="w-full rounded-lg border border-(--border-color) bg-(--bg-secondary)/35 px-3 py-2.5 text-sm text-(--text-primary) outline-none focus:border-(--accent-color)"
                          />
                        </div>
                        <div>
                          <label
                            class="mb-2 block text-sm font-semibold text-(--text-primary)"
                            >Height</label
                          >
                          <input
                            v-model.number="config.parameters.die_height"
                            @input="editedParameterFields.add('die_height')"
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
                          MPC die-area bounds: min
                          {{
                            mpcDieAreaValidation.constraint.minimumArea ??
                            'not specified'
                          }}, max
                          {{
                            mpcDieAreaValidation.constraint.maximumArea ??
                            'not specified'
                          }}.
                        </p>
                        <p v-if="mpcDieAreaValidation.area !== null">
                          Current die area: {{ mpcDieAreaValidation.area }}.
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

                    <div v-else>
                      <div>
                        <label
                          class="mb-2 block text-sm font-semibold text-(--text-primary)"
                          >Origin Core Utilization</label
                        >
                        <input
                          v-model.number="config.parameters.utilization"
                          @input="editedParameterFields.add('utilization')"
                          type="number"
                          min="0.01"
                          max="1"
                          step="0.01"
                          class="w-full rounded-lg border border-(--border-color) bg-(--bg-secondary)/35 px-3 py-2.5 text-sm text-(--text-primary) outline-none focus:border-(--accent-color)"
                        />
                      </div>
                    </div>
                    <p
                      v-if="dieAreaMode === 'utilization_margin' && projectMpc"
                      class="mt-4 text-xs text-(--text-secondary)"
                    >
                      MPC die-area bounds are checked after the flow runs for this mode.
                    </p>
                  </div>
                </div>

                <section
                  v-if="createCheckState !== 'idle'"
                  class="mt-5 space-y-3 rounded-xl border border-(--border-color) bg-(--bg-secondary)/20 p-5 text-sm"
                  data-testid="workspace-create-check"
                  role="status"
                >
                  <h3 class="font-semibold text-(--text-primary)">
                    ECC pre-creation check
                  </h3>
                  <p
                    v-if="createCheckState === 'checking'"
                    class="text-(--text-secondary)"
                  >
                    <i class="ri-loader-4-line mr-1 animate-spin" aria-hidden="true"></i>
                    Running Create's ECC commands on a temporary copy of the Project...
                  </p>
                  <p
                    v-else-if="createCheckState === 'failed'"
                    class="text-xs text-(--text-secondary)"
                  >
                    <i class="ri-information-line mr-1" aria-hidden="true"></i>
                    ECC could not check this Workspace now. Create still runs every ECC
                    check.
                  </p>
                  <p
                    v-else-if="createCheck?.availability === 'unavailable'"
                    class="text-xs text-(--text-secondary)"
                    data-testid="workspace-create-check-unavailable"
                  >
                    <i class="ri-information-line mr-1" aria-hidden="true"></i>
                    {{
                      createCheck.reason ||
                      'ECC checks this Workspace when it is created.'
                    }}
                  </p>
                  <template v-else-if="createCheck">
                    <ul v-if="createErrors.length" class="space-y-2">
                      <li
                        v-for="(issue, index) in createErrors"
                        :key="`error-${index}`"
                        class="rounded-lg border border-red-300/60 bg-red-500/5 px-3 py-2 text-xs leading-5 text-red-600"
                        data-testid="workspace-create-check-error"
                      >
                        <i class="ri-error-warning-line mr-1" aria-hidden="true"></i>
                        <span class="font-semibold">{{ issue.code }}</span>
                        <span v-if="issueReason(issue)">: {{ issueReason(issue) }}</span>
                        <span class="block text-(--text-secondary)"
                          >ecc {{ issue.path }}</span
                        >
                      </li>
                    </ul>
                    <ul v-if="createWarnings.length" class="space-y-2">
                      <li
                        v-for="(issue, index) in createWarnings"
                        :key="`warning-${index}`"
                        class="rounded-lg border border-amber-300/60 bg-amber-500/5 px-3 py-2 text-xs leading-5 text-amber-700"
                        data-testid="workspace-create-check-warning"
                      >
                        <i class="ri-alert-line mr-1" aria-hidden="true"></i>
                        <span class="font-semibold">{{ issue.code }}</span>
                        <span v-if="issueReason(issue)">: {{ issueReason(issue) }}</span>
                        <span class="block text-(--text-secondary)"
                          >ecc {{ issue.path }}</span
                        >
                      </li>
                    </ul>
                    <p
                      v-if="!createErrors.length && !createWarnings.length"
                      class="text-xs text-green-600"
                    >
                      <i class="ri-checkbox-circle-fill mr-1" aria-hidden="true"></i>
                      ECC found no problems with this Workspace.
                    </p>
                    <p
                      v-if="createCheck.plan"
                      class="text-xs text-(--text-secondary)"
                      data-testid="workspace-create-check-plan"
                    >
                      ECC steps: {{ createCheck.plan.steps.join(' → ') }}
                    </p>
                    <p class="text-xs text-(--text-secondary)">
                      Checked by running Create's ECC commands on a temporary copy of the
                      Project; the Project itself was not changed.
                    </p>
                  </template>
                </section>
              </div>
            </Transition>
          </section>

          <p
            v-if="submissionError"
            ref="submissionErrorElement"
            role="alert"
            tabindex="-1"
            class="max-h-32 overflow-auto border-t border-(--border-color) px-6 py-3 text-sm text-red-600 dark:text-red-300"
          >
            {{ submissionError }}
          </p>
          <footer
            class="flex shrink-0 items-center justify-between border-t border-(--border-color) bg-(--bg-primary) px-6 py-4 md:px-8"
          >
            <button
              v-if="currentStep > 1"
              type="button"
              class="inline-flex cursor-pointer items-center gap-2 rounded-lg border border-(--border-color) bg-(--bg-secondary)/45 px-4 py-2.5 text-sm font-semibold text-(--text-primary) transition-colors hover:bg-(--bg-secondary)"
              @click="prevStep"
            >
              <i class="ri-arrow-left-line"></i>
              Back
            </button>
            <p
              v-else-if="currentStep === 6 && !canProceed && stepFiveBlockedReason"
              class="max-w-[52%] text-xs leading-5 text-red-500"
            >
              <i class="ri-error-warning-line mr-1" aria-hidden="true"></i>
              {{ stepFiveBlockedReason }}
            </p>
            <p
              v-else-if="currentStep === 7 && topModuleReturnToDesignFiles"
              class="max-w-[52%] text-xs leading-5 text-red-500"
            >
              <i class="ri-error-warning-line mr-1" aria-hidden="true"></i>
              {{ topModuleFieldMessage }}
            </p>
            <div v-else></div>

            <div class="flex items-center gap-3">
              <button
                type="button"
                class="cursor-pointer rounded-lg px-4 py-2.5 text-sm font-semibold text-(--text-secondary) transition-colors hover:bg-(--bg-secondary)/55 hover:text-(--text-primary)"
                @click="closeWizard"
              >
                Cancel
              </button>
              <button
                v-if="currentStep === 7 && topModuleReturnToDesignFiles"
                type="button"
                class="inline-flex cursor-pointer items-center gap-2 rounded-lg bg-(--accent-color) px-5 py-2.5 text-sm font-semibold text-white transition-opacity hover:opacity-90"
                @click="jumpToStep(topModuleReturnTargetStep)"
              >
                Return to {{ startsFromSynthesis ? 'Import RTL' : 'Design Files' }}
                <i class="ri-arrow-left-line"></i>
              </button>
              <button
                v-else-if="currentStep < steps.length"
                type="button"
                class="inline-flex cursor-pointer items-center gap-2 rounded-lg bg-(--accent-color) px-5 py-2.5 text-sm font-semibold text-white transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-45"
                :disabled="!canProceed"
                :title="
                  currentStep === 6 && !canProceed ? stepFiveBlockedReason : undefined
                "
                @click="nextStep"
              >
                Continue
                <i class="ri-arrow-right-line" aria-hidden="true"></i>
              </button>
              <button
                v-else-if="currentStep === steps.length"
                type="button"
                class="inline-flex cursor-pointer items-center gap-2 rounded-lg bg-(--accent-color) px-5 py-2.5 text-sm font-bold text-white transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-45"
                :disabled="!canProceed || creationPending || createBlocked"
                @click="createWorkspace"
              >
                <i
                  v-if="creationPending"
                  class="ri-loader-4-line animate-spin"
                  aria-hidden="true"
                ></i>
                <i v-else class="ri-rocket-line" aria-hidden="true"></i>
                {{
                  creationPending
                    ? 'Creating Workspace...'
                    : isReconfiguringWorkspace
                      ? 'Rebuild Workspace'
                      : 'Create Workspace'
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
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import type { Project, WorkspaceConfig } from '../types'
import { usePdkManager } from '../composables/usePdkManager'
import { useWorkspace } from '../composables/useWorkspace'
import { useWorkspaceCreationModel } from '../composables/useWorkspaceCreationModel'
import { useWorkspaceCreateValidation } from '../composables/useWorkspaceCreateValidation'
import { getDesktopApi } from '@/platform/desktop'
import type { WorkspaceWizardInitialConfig } from '@/utils/workspaceNavigation'
import { loadProjectHistory } from '@/utils/projectHistory'
import { readProjectManagementManifest } from '@/utils/projectManagementRead'
import { validateMpcDieArea } from '@/utils/mpcWorkspace'
import { FLOW_START_DISABLED_STEPS, getStepMetadata, sameFlowStepName } from '@/api/type'
import {
  CTS_MAX_FANOUT_RANGE,
  isCtsMaxFanout,
  projectIdFromName,
  type DesktopFileDialogOptions,
  type EccPdkOverrides,
  type PdkDetectedFiles,
  type ProjectEccPdkConfigReadResult,
  type ProjectManifest,
  type ProjectManifestMpc,
} from '@ecos-studio/shared'
import PdkResourcePickerDialog from './PdkResourcePickerDialog.vue'
import WorkspaceExecutionSettings from './WorkspaceExecutionSettings.vue'
import RtlImportStep from './RtlImportStep.vue'
import TopModuleField from './TopModuleField.vue'
import {
  canSubmitTopModule,
  designInputFingerprint,
  nextTopModuleSelection,
  topModuleBlockedReason,
} from './topModuleConfirmation'
import type { HdlModuleDiscoveryResult, PdkRequirement } from '@ecos-studio/shared'
import { toDesktopBridgeData } from '@/api/desktopPayload'

interface Emits {
  (e: 'close'): void
  (e: 'create', config: WorkspaceConfig): void
  (e: 'select-frontend-project', config: WorkspaceWizardInitialConfig): void
}

interface Props {
  initialConfig?: WorkspaceWizardInitialConfig
  title?: string
  creationPending?: boolean
  creationError?: string
}
type ProjectMode = 'select' | 'create'
/** Canonical ECC flow step id. The live list is discovered from ECC, so this
 * stays `string`; persisted values are validated via normalizeFlowStepName. */
type FlowStepName = string

const NO_FLOW_STEP_NAMES: ReadonlySet<string> = new Set()
type DesignInputKey = 'def' | 'verilog' | 'sdc' | 'golden_netlist' | 'spef'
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

const emit = defineEmits<Emits>()
const props = defineProps<Props>()
const editedParameterFields = reactive(
  new Set(Object.keys(props.initialConfig?.parameters ?? {})),
)
const wizardTitle = computed(() => props.title || 'New Workspace')
const standaloneWorkspace = computed(() =>
  Boolean(props.initialConfig?.standaloneWorkspace),
)
const lockProjectContext = computed(() =>
  Boolean(props.initialConfig?.lockProjectContext && !standaloneWorkspace.value),
)

onMounted(() => {
  document.addEventListener('keydown', handleWizardKeydown)
  void refreshWorkspaceCreationModel()
  if (standaloneWorkspace.value) return
  if (!lockProjectContext.value) void loadProjectHistoryEntries()
  void applyProjectDefaultsForProject(projectContext.value.project_root)
})

onBeforeUnmount(() => {
  projectManifestLoadGeneration += 1
  document.removeEventListener('keydown', handleWizardKeydown)
})

const currentStep = ref(1)
const highestStep = ref(1)
const isWizardMaximized = ref(false)
const submissionError = computed(() => props.creationError)
const submissionErrorElement = ref<HTMLElement>()
watch(submissionError, async (error) => {
  if (!error) return
  await nextTick()
  submissionErrorElement.value?.focus()
})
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
    props.initialConfig?.flow_config?.start_step ?? 'synthesis',
    'synthesis',
  ),
})
const {
  model: workspaceCreationModel,
  isLoading: isLoadingWorkspaceCreationModel,
  loadError: workspaceCreationModelError,
  refresh: refreshWorkspaceCreationModel,
} = useWorkspaceCreationModel({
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
const designNameTouched = ref(
  String(props.initialConfig?.parameters?.design ?? '').trim() !== '',
)

function wizardFlowId(): string {
  return flowEndStep.value === 'harden'
    ? 'harden'
    : flowEndStep.value === 'sta' || flowEndStep.value === 'rcx'
      ? 'rcx'
      : 'rtl2gds'
}

function isFlowStepStartDisabled(stepName: FlowStepName) {
  return (
    isFlowStepLocked(stepName) ||
    stepName.startsWith('lec@') ||
    FLOW_START_DISABLED_STEPS.has(stepName)
  )
}

function normalizeFlowStartStep(value: unknown, fallback: FlowStepName): FlowStepName {
  const step = normalizeFlowStepName(value, fallback)
  return step.startsWith('lec@') || FLOW_START_DISABLED_STEPS.has(step) ? fallback : step
}
const flowStartStep = ref<FlowStepName>(
  normalizeFlowStartStep(
    props.initialConfig?.flow_config?.start_step ??
      props.initialConfig?.parameters?.start_step,
    'synthesis',
  ),
)
const flowEndStep = ref<FlowStepName>(
  normalizeFlowStepName(
    props.initialConfig?.flow_config?.end_step ??
      props.initialConfig?.parameters?.end_step,
    'harden',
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

const steps = [
  {
    id: 1,
    title: standaloneWorkspace.value ? 'Workspace Setup' : 'Project Setup',
  },
  { id: 2, title: 'Import RTL' },
  { id: 3, title: 'Basic Info' },
  { id: 4, title: 'Flow Setup' },
  { id: 5, title: 'Design Files' },
  { id: 6, title: 'PDK Config' },
  { id: 7, title: 'Spec Setting' },
]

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
    (id): id is string => typeof id === 'string' && id.trim() !== '',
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
    ids.filter((id): id is string => typeof id === 'string').map(wizardStepName),
  )
})

const flowStepChoices = reactive(new Map<string, boolean>())
const lecInsertion = ref('')
const removedLecChecks = reactive(new Set<string>())
const maxParallelSteps = ref<number | string>('')
const supportsFlowDraft = computed(
  () => !sourceContext.value && !standaloneWorkspace.value,
)

function toggleLecRemoval(check: string) {
  if (removedLecChecks.has(check)) removedLecChecks.delete(check)
  else removedLecChecks.add(check)
}
const declaredFlowSelection = ref<ProjectEccPdkConfigReadResult['flowSelection']>()
const defaultSkippedFlowStepNames = computed<ReadonlySet<string>>(() => {
  const ids = discoveredFlowDefinition.value?.defaultSkippedStepIds
  if (!Array.isArray(ids)) return NO_FLOW_STEP_NAMES
  return new Set(
    ids.filter((id): id is string => typeof id === 'string').map(wizardStepName),
  )
})
const skippedFlowStepNames = computed(() => {
  const skipped = new Set(
    declaredFlowSelection.value?.skipSteps ?? defaultSkippedFlowStepNames.value,
  )
  for (const [name, enabled] of flowStepChoices) {
    if (enabled) skipped.delete(name)
    else skipped.add(name)
  }
  return skipped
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
  return `${getStepMetadata(stepId)?.label ?? stepId} step.`
}

const pdkWizardSteps: PdkWizardStep[] = [
  {
    key: 'tech_lef',
    title: 'Tech LEF',
    description: 'Technology LEF files used by the flow.',
  },
  {
    key: 'cell_lef',
    title: 'Cell LEF',
    description: 'Cell LEF files selected from the PDK.',
  },
  {
    key: 'liberty',
    title: 'Liberty',
    description: 'Timing library files selected from the PDK.',
  },
]

const projectContext = ref<ProjectContext>(
  createInitialProjectContext(props.initialConfig),
)

const config = ref<WorkspaceConfig>(createInitialConfig(props.initialConfig))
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
const projectMpc = ref<ProjectManifestMpc | null>(null)
const projectPresetParameters = ref<Record<string, unknown>>({})
const staParallelCornerLimit = computed(() => {
  const range = workspaceCreationModel.value?.parameters.find(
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
    Number(config.value.parameters.sta_max_parallel_corners ?? 1) > maximum
  ) {
    config.value.parameters.sta_max_parallel_corners = maximum
  }
})
const projectManifestError = ref('')
const selectedProjectIsFrontend = ref(false)
const isLoadingProjectManifest = ref(false)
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
const lockWorkspaceDirectory = computed(() =>
  Boolean(props.initialConfig?.lockWorkspaceDirectory && props.initialConfig?.directory),
)
const lockPdkSelection = computed(() =>
  Boolean(
    lockWorkspaceDirectory.value &&
    (props.initialConfig?.replaceExistingWorkspace ||
      props.initialConfig?.reconfigureWorkspace ||
      props.title === 'Update Workspace' ||
      props.initialConfig?.pdk_root),
  ),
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
const { showToast } = useWorkspace()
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
      design: '',
      description: '',
      top_module: '',
      clock: '',
      frequency_max: 50,
      max_fanout: 32,
      clock_tree: false,
      replay_enabled: false,
      manual_macro_placement: false,
      sta_max_parallel_corners: 1,
      die_area_mode: dieAreaMode.value,
      die_width: 100,
      die_height: 100,
      utilization: 0.3,
      margin: 2,
      ...source_config?.parameters,
      ...initialConfig?.parameters,
    }),
    origin_def:
      startStep === 'synthesis' || startStep === 'pre_floorplan'
        ? ''
        : (initialConfig?.origin_def ?? source_config?.origin_def ?? ''),
    origin_verilog: initialConfig?.origin_verilog ?? source_config?.origin_verilog ?? '',
    golden_netlist: initialConfig?.golden_netlist ?? source_config?.golden_netlist,
    spef: initialConfig?.spef ?? source_config?.spef,
    rtl_list: initialConfig?.rtl_list
      ? [...initialConfig.rtl_list]
      : source_config?.rtl_list
        ? [...source_config.rtl_list]
        : [],
    filelist: initialConfig?.filelist ?? source_config?.filelist ?? filelistPath.value,
    design_input_mode: startStep === 'synthesis' ? 'rtl' : 'post_synthesis',
    sdc: initialConfig?.sdc ?? source_config?.sdc ?? sdcPath.value,
    pdk_config_mode:
      initialConfig?.pdk_config_mode ??
      source_config?.pdk_config_mode ??
      defaultPdkConfigMode.pdk_config_mode,
    flow_config: initialConfig?.flow_config ?? {
      start_step: startStep,
      end_step: endStep,
      steps: flowStepsBetween(startStep, endStep),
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
    mode: 'select',
    project_name: projectRoot ? getFileName(projectRoot) : '',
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
  max_fanout: 32,
  sta_max_parallel_corners: 1,
  die_width: 100,
  die_height: 100,
  utilization: 0.6,
  margin: 0,
}

function initialDesignInputType(startStep: FlowStepName): DesignInputKey {
  if (sameFlowStepName(startStep, 'pre_floorplan')) return 'verilog'
  if (!sameFlowStepName(startStep, 'synthesis')) return 'def'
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
  const candidate = String(value ?? '').trim()
  if (!candidate) return fallback
  return candidate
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
  if (parameters.replay_enabled === undefined) {
    parameters.replay_enabled =
      firstBoolean(
        parameters['replay.enabled'],
        isRecord(parameters.replay) ? parameters.replay.enabled : undefined,
      ) ?? false
  }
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

function flowStepsBetween(startStep: FlowStepName, endStep: FlowStepName) {
  const options = flowStepOptions.value
  const startIndex = options.findIndex((step) => step.name === startStep)
  const endIndex = options.findIndex((step) => step.name === endStep)
  const start = Math.min(startIndex, endIndex)
  const end = Math.max(startIndex, endIndex)
  return options.slice(start, end + 1).map((step) => step.name)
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
  validateName(projectContext.value.project_name, 'Project name'),
)
const workspaceNameError = computed(() =>
  validateName(workspaceName.value, 'Workspace name'),
)
const workspaceLocation = computed(() =>
  lockWorkspaceDirectory.value && props.initialConfig?.directory
    ? normalizePath(props.initialConfig.directory)
    : joinPath(projectContext.value.project_root, workspaceName.value),
)
const workspaceLocationError = computed(() => {
  if (!workspaceLocation.value) return ''
  if (HAS_SPACE_RE.test(workspaceLocation.value))
    return 'Workspace location cannot contain spaces'
  if (CHINESE_CHAR_RE.test(workspaceLocation.value))
    return 'Workspace location cannot contain Chinese characters'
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
  return flowStepOptions.value.slice(start, end + 1).map((step) => step.name)
})
const flowStepsBeforeStart = computed<ReadonlySet<string>>(() => {
  const start = flowStartIndex.value
  if (start <= 0) return NO_FLOW_STEP_NAMES
  return new Set(flowStepOptions.value.slice(0, start).map((step) => step.name))
})
const runnableFlowSteps = computed(() =>
  selectedFlowSteps.value.filter((name) => !skippedFlowStepNames.value.has(name)),
)
const flowSetupReady = computed(
  () => !isLoadingWorkspaceCreationModel.value && selectedFlowSteps.value.length > 0,
)
const startsFromSynthesis = computed(() =>
  sameFlowStepName(flowStartStep.value, 'synthesis'),
)
const startsFromPreFloorplan = computed(() =>
  sameFlowStepName(flowStartStep.value, 'pre_floorplan'),
)
const hasSelectedPdkConfig = computed(
  () =>
    isPdkEligible(selectedPdk.value) &&
    config.value.pdk.trim() !== '' &&
    config.value.pdk_root.trim() !== '',
)

const timingInputExtensions = ['tcl', 'toml']
const constraintInput: DesignInputType = {
  key: 'sdc',
  label: 'Timing Inputs',
  description: 'Timing constraints in the ECC template format.',
}

const designInputTypes = computed<DesignInputType[]>(() =>
  startsFromSynthesis.value
    ? [constraintInput]
    : [
        {
          key: 'def',
          label: 'DEF',
          description: 'Import the starting DEF file for post-synthesis flow.',
        },
        {
          key: 'verilog',
          label: 'Verilog',
          description: 'Import the synthesized Verilog netlist.',
        },
        {
          key: 'golden_netlist',
          label: 'Reference netlist',
          description: 'Reference Verilog for equivalence checking.',
        },
        {
          key: 'spef',
          label: 'SPEF',
          description: 'Extracted parasitics for timing analysis.',
        },
        constraintInput,
      ],
)

const activeDesignInput = computed(() =>
  designInputTypes.value.find((item) => item.key === activeDesignInputType.value),
)
const activePdkStep = computed(() =>
  pdkWizardSteps.find((item) => item.key === activePdkWizardStep.value),
)
const pdkOptions = computed(() => importedPdks.value)
const selectedPdk = computed(() =>
  pdkOptions.value.find((pdk) => pdk.id === selectedPdkId.value),
)
const defaultConfigAvailable = computed(
  () => selectedPdk.value?.readiness === 'ready' && selectedPdk.value.supportsEccDefaults,
)
const defaultConfigUnavailableReason = computed(() => {
  if (!selectedPdk.value) return 'Select a PDK first.'
  if (selectedPdk.value.readiness === 'missing') return 'The PDK path is unavailable.'
  if (selectedPdk.value.readiness === 'invalid') {
    return selectedPdk.value.description || 'PDK validation failed.'
  }
  if (!isPdkEligible(selectedPdk.value)) return 'This PDK is not validated.'
  if (!selectedPdk.value.supportsEccDefaults)
    return 'ECC defaults are only available for a known PDK layout.'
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
let loadedEccPdkProjectRoot = ''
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
  if (!selected) return true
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
      overrides?.tech !== undefined
        ? [resolve(overrides.tech)]
        : defaults
          ? [defaults.techLef]
          : [],
    cell_lef:
      overrides?.lefs !== undefined
        ? overrides.lefs.map(resolve)
        : [...(defaults?.cellLefs ?? [])],
    liberty:
      overrides?.libs !== undefined
        ? overrides.libs.map(resolve)
        : [...(defaults?.liberty ?? [])],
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
    label: 'PDK root',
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
  { label: 'PDK selected', ready: Boolean(selectedPdk.value) },
  { label: 'PDK eligible', ready: isPdkEligible(selectedPdk.value) },
  {
    label:
      pdkConfigMode.value === 'default'
        ? 'ECC default layout available'
        : 'Manual resources selected',
    ready:
      pdkConfigMode.value === 'default'
        ? defaultConfigAvailable.value
        : pdkWizardSteps.every((step) => pdkSelections.value[step.key].length > 0),
  },
])

const canProceed = computed(() => {
  switch (currentStep.value) {
    case 1:
      if (standaloneWorkspace.value) return true
      return (
        projectContext.value.project_root.trim() !== '' &&
        projectContext.value.project_name.trim() !== '' &&
        !isLoadingProjectManifest.value &&
        !projectManifestError.value &&
        !selectedProjectIsFrontend.value &&
        !projectNameError.value
      )
    case 2:
      return (
        rtlImportReady() && !isLoadingProjectManifest.value && !projectManifestError.value
      )
    case 3:
      return (
        workspaceName.value.trim() !== '' &&
        workspaceLocation.value.trim() !== '' &&
        !workspaceNameError.value &&
        !workspaceLocationError.value
      )
    case 4:
      return flowSetupReady.value && validFlowConcurrency()
    case 5:
      return designFilesReady()
    case 6:
      if (
        !hasSelectedPdkConfig.value ||
        projectPdkMismatch.value ||
        isLoadingProjectEccPdk.value ||
        projectEccPdkError.value
      )
        return false
      if (pdkConfigMode.value === 'default') {
        if (!selectedPdk.value?.defaultResources) return defaultConfigAvailable.value
        return pdkWizardSteps.every(
          (step) => effectiveDefaultPdkResources.value[step.key].length > 0,
        )
      }
      return (
        pdkSelections.value.tech_lef.length > 0 &&
        pdkSelections.value.cell_lef.length > 0 &&
        pdkSelections.value.liberty.length > 0
      )
    case 7:
      return specReady()
    default:
      return true
  }
})
const stepFiveBlockedReason = computed(() => {
  if (currentStep.value !== 6 || canProceed.value) return ''
  if (isLoadingProjectEccPdk.value) return 'Loading the project PDK configuration.'
  if (projectEccPdkError.value) return projectEccPdkError.value
  if (projectPdkMismatch.value) {
    return canOverrideDeclaredProjectPdk.value
      ? 'Select an installed PDK or import the PDK declared in ecc.toml.'
      : 'Import the PDK declared in ecc.toml.'
  }
  if (!selectedPdk.value) return 'Select a valid PDK first.'
  if (!isPdkEligible(selectedPdk.value)) {
    return pdkValidationMessage(selectedPdk.value)
  }
  if (pdkConfigMode.value === 'manual') {
    const missing = pdkWizardSteps
      .filter((step) => pdkSelections.value[step.key].length === 0)
      .map((step) => step.title)
    return `Select at least one file for: ${missing.join(', ')}.`
  }
  return 'Complete the PDK configuration before continuing.'
})

watch(
  projectContext,
  () => {
    if (projectContext.value.mode === 'create') {
      projectContext.value.project_root = joinPath(
        projectParentPath.value,
        projectContext.value.project_name,
      )
    }
    projectContext.value.project_json_path = projectContext.value.project_root
      ? joinPath(projectContext.value.project_root, 'project.json')
      : ''
    syncWorkspaceConfig()
  },
  { deep: true },
)

watch(managedWorkspaceRoot, syncManagedWorkspaceDirectory, { immediate: true })

watch(projectParentPath, () => {
  if (projectContext.value.mode === 'create') {
    projectContext.value.project_root = joinPath(
      projectParentPath.value,
      projectContext.value.project_name,
    )
  }
})

watch(workspaceName, (nextName) => {
  if (!designNameTouched.value) {
    config.value.parameters.design = nextName
  }
  syncWorkspaceConfig()
})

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
    config.value.rtl_list = []
    filelistPath.value = ''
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
  if (HAS_SPACE_RE.test(name)) return `${label} cannot contain spaces`
  if (CHINESE_CHAR_RE.test(name)) return `${label} cannot contain Chinese characters`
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
    projectHistoryError.value = 'Recent projects are unavailable.'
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
  isLoadingProjectManifest.value = true

  let manifest: ProjectManifest | null = null
  try {
    manifest = await readProjectManifestForProject(projectRoot)
  } catch (error) {
    if (loadGeneration !== projectManifestLoadGeneration) return
    console.warn('Failed to read project manifest for New Workspace defaults.', error)
    projectManifestError.value =
      "The selected project's project.json could not be read. Resolve it before creating a workspace."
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
  }
  projectMpc.value = manifest?.mpc ?? null
  projectPresetParameters.value =
    typeof manifest?.base_design.frequency_mhz === 'number'
      ? { 'design.frequency_mhz': manifest.base_design.frequency_mhz }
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
  setBooleanParameterDefault(
    'clock_tree',
    firstBoolean(
      parameters.clock_tree,
      isRecord(parameters.geometry) ? parameters.geometry.clock_tree : undefined,
    ),
  )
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
  if (!currentValue) {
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

function setProjectMode(mode: ProjectMode) {
  if (lockProjectContext.value) return
  projectContext.value.mode = mode
  if (mode === 'create') {
    projectManifestLoadGeneration += 1
    selectedProjectIsFrontend.value = false
    projectMpc.value = null
    projectPresetParameters.value = {}
    projectManifestError.value = ''
    isLoadingProjectManifest.value = false
    delete projectContext.value.project_id
    projectContext.value.project_root = joinPath(
      projectParentPath.value,
      projectContext.value.project_name,
    )
    syncWorkspaceConfig()
    void refreshWorkspaceCreationModel()
  }
  if (mode === 'select') {
    void applyProjectDefaultsForProject(projectContext.value.project_root)
  }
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
  const result = await getDesktopApi().dialog.pickDirectory({
    title: 'Select Project Root',
  })
  if (!result) return
  const projectRoot = normalizePath(result)
  projectContext.value.mode = 'select'
  projectContext.value.project_root = projectRoot
  projectContext.value.project_name = getFileName(projectRoot)
  projectContext.value.project_json_path = joinPath(projectRoot, 'project.json')
  await applyProjectDefaultsForProject(projectRoot)
}

async function selectProjectParentPath() {
  if (lockProjectContext.value) return
  const result = await getDesktopApi().dialog.pickDirectory({
    title: 'Select Project Parent Path',
  })
  if (!result) return
  projectParentPath.value = result
}

function isFlowStepSelected(stepName: FlowStepName) {
  return selectedFlowSteps.value.includes(stepName)
}

function isFlowStepRunnable(stepName: FlowStepName) {
  return isFlowStepSelected(stepName) && !skippedFlowStepNames.value.has(stepName)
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
  if (!canChooseFlowStartStep.value || isFlowStepLocked(stepName)) {
    target.value = flowStartStep.value
    return
  }
  applyFlowStartStep(stepName)
}

function applyFlowStartStep(stepName: FlowStepName) {
  if (stepName.startsWith('lec@') || FLOW_START_DISABLED_STEPS.has(stepName)) return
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
  } finally {
    pdksLoading = null
  }
}

async function loadAndSelectPdks() {
  hasLoadedPdks.value = true
  await loadPdks(true)
  const requirement = config.value.pdk_requirement
  if (requirement) {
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
  Object.assign(config.value.parameters, source_config.parameters ?? {})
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
      error instanceof Error ? error.message : 'Failed to import file.'
    return
  }

  if (picked?.[0]) applyDesignInput(type, picked[0])
}

function dropDesignInput(event: DragEvent) {
  const file = event.dataTransfer?.files[0]
  if (file) {
    applyDesignInput(
      activeDesignInputType.value,
      getDesktopApi().dialog.pathForDroppedFile(file),
    )
  }
}

function applyDesignInput(type: DesignInputKey, file: string) {
  designFileError.value = ''
  if (!isAllowedDesignInputPath(type, file)) {
    designFileError.value =
      type === 'sdc'
        ? 'Choose an ECC timing template (.tcl or .toml). Convert full SDC scripts to the five timing fields first.'
        : `Please select a supported ${type.toUpperCase()} file.`
    return
  }

  if (type === 'sdc') sdcPath.value = file
  if (type === 'def') config.value.origin_def = file
  if (type === 'verilog') config.value.origin_verilog = file
  if (type === 'golden_netlist' || type === 'spef') config.value[type] = file
  syncWorkspaceConfig()
}

function getDesignFileOptions(type: DesignInputKey): DesktopFileDialogOptions | null {
  const common = { multiple: false }
  switch (type) {
    case 'sdc':
      return {
        ...common,
        title: 'Select ECC Timing Inputs',
        filters: [{ name: 'ECC Timing Inputs', extensions: timingInputExtensions }],
      }
    case 'def':
      return {
        ...common,
        title: 'Select DEF File',
        filters: [{ name: 'DEF Files', extensions: ['def', 'gz'] }],
      }
    case 'verilog':
    case 'golden_netlist':
      return {
        ...common,
        title: 'Select Verilog Netlist',
        filters: [{ name: 'Verilog Files', extensions: ['v', 'sv', 'vg', 'gz'] }],
      }
    case 'spef':
      return {
        ...common,
        title: 'Select SPEF File',
        filters: [{ name: 'SPEF Files', extensions: ['spef', 'gz'] }],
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

  if (type === 'sdc') return hasExtension(path, timingInputExtensions)
  if (type === 'def') return matches(['def'])
  if (type === 'verilog' || type === 'golden_netlist') return matches(['v', 'sv', 'vg'])
  if (type === 'spef') return matches(['spef'])
  return false
}

function getDesignInputPath(type: DesignInputKey) {
  if (type === 'sdc') return sdcPath.value
  if (type === 'def') return config.value.origin_def
  if (type === 'verilog') return config.value.origin_verilog
  if (type === 'golden_netlist' || type === 'spef') return config.value[type] ?? ''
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
const mpcDesignProject = computed(() => Boolean(config.value.mpc || projectMpc.value))

function rtlImportReady() {
  return mpcDesignProject.value || effectiveSynthesisDesignInputs() !== null
}

const rtlImportBlockedReason = computed(() => {
  if (currentStep.value !== 2 || rtlImportReady()) return ''
  if (isLoadingProjectManifest.value) return 'Reading the project manifest.'
  if (projectManifestError.value) return projectManifestError.value
  return 'Select RTL files or a filelist to import into the project rtl/ folder.'
})

const topModuleReturnTargetStep = computed(() => (startsFromSynthesis.value ? 2 : 5))

function designFilesReady() {
  if (startsFromSynthesis.value) {
    return mpcDesignProject.value || effectiveSynthesisDesignInputs() !== null
  }
  // ECC checks entry inputs against the selected execution plan.
  return true
}

function pdkValidationMessage(pdk: import('../types').ImportedPdk): string {
  if (pdk.readiness === 'missing') return pdk.description || 'PDK path is unavailable.'
  if (pdk.readiness === 'invalid') {
    return pdk.description || 'Invalid PDK: required resource files are missing.'
  }
  if (pdk.readiness === 'unverified') return 'Manual PDK configuration is required.'
  return ''
}

function isPdkEligible(pdk?: import('../types').ImportedPdk): boolean {
  return (
    pdk?.readiness === 'ready' ||
    pdk?.readiness === 'unverified' ||
    pdk?.readiness === 'invalid'
  )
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
  config.value.pdk_requirement = {
    familyId: pdk.pdkId,
    version: pdk.version || null,
    manualConfig: null,
  }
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
      summary: 'PDK Check Failed',
      detail: error instanceof Error ? error.message : 'The PDK could not be checked.',
    })
  } finally {
    validatingPdkId.value = ''
  }
}

async function handleImportPdk() {
  const pdk = await doImportPdk()
  if (pdk) {
    selectPdk(pdk, { userInitiated: true })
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
  } finally {
    isImportingDeclaredPdk.value = false
  }
}

async function handleRemovePdk(id: string) {
  await removePdk(id)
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
  await locatePdk(id)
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
        summary: 'PDK Scan Failed',
        detail:
          error instanceof Error
            ? error.message
            : 'Failed to scan the current PDK folder.',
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
        summary: 'External PDK Scan Failed',
        detail:
          error instanceof Error
            ? error.message
            : `Failed to scan the external PDK folder ${path}.`,
        life: 15000,
      })
    }
  }
}

async function handleAddExternalPdkPath() {
  const directory = await getDesktopApi().dialog.pickDirectory({
    title: 'Select External PDK Directory',
  })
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
  if (!projectRoot || lockPdkSelection.value) return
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
      summary: 'External PDK Update Failed',
      detail:
        error instanceof Error
          ? error.message
          : 'Could not update the project ecc.toml external PDK paths.',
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
  if (loadedEccPdkProjectRoot !== projectRoot) {
    const initialProjectLoad = loadedEccPdkProjectRoot === ''
    userSelectedPdkOverride.value = false
    loadedEccPdkProjectRoot = projectRoot
    externalPdkPathsEdited = false
    manualPdkEdited = false
    externalPdkPaths.value = initialProjectLoad
      ? [...(props.initialConfig?.pdk_external_paths ?? [])]
      : []
    externalPdkScans.value = new Map()
  }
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
  } catch (error) {
    if (
      generation === projectEccPdkLoadGeneration &&
      projectContext.value.mode === 'select'
    ) {
      projectEccPdkError.value =
        error instanceof Error ? error.message : 'Could not load ecc.toml.'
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
  if (pdkWizardSteps.every((step) => effective[step.key].length)) {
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

function specReady() {
  if (!flowSetupReady.value || !validFlowConcurrency()) return false
  const params = config.value.parameters
  const hasCoreFields =
    String(params.design || '').trim() !== '' &&
    canSubmitTopModule(topModuleDiscovery.value, String(params.top_module || ''), {
      readOnlyCommitted: topModuleIsReadOnly.value,
    }) &&
    String(params.clock || '').trim() !== '' &&
    Number(params.frequency_max) > 0 &&
    isCtsMaxFanout(params.max_fanout) &&
    Number.isInteger(params.sta_max_parallel_corners ?? 1) &&
    Number(params.sta_max_parallel_corners ?? 1) >= 1 &&
    (staParallelCornerLimit.value === null ||
      Number(params.sta_max_parallel_corners ?? 1) <= staParallelCornerLimit.value)

  if (!hasCoreFields || projectManifestError.value || isLoadingProjectManifest.value) {
    return false
  }
  if (dieAreaMode.value === 'width_height') {
    return (
      Number(params.die_width) > 0 &&
      Number(params.die_height) > 0 &&
      !mpcDieAreaValidation.value.error
    )
  }
  return Number(params.utilization ?? params.utilitization) > 0
}

function validFlowConcurrency() {
  const value = maxParallelSteps.value
  return (
    value === '' ||
    (typeof value === 'number' && Number.isSafeInteger(value) && value >= 1)
  )
}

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
  config.value.flow_config = workspaceFlowConfig()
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
    !projectEccPdkError.value &&
    pdkWizardSteps.every(({ key }) => effectiveDefaultPdkResources.value[key].length > 0)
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
  if (props.creationPending) return
  emit('close')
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
  if (currentStep.value < steps.length && canProceed.value) {
    currentStep.value += 1
    highestStep.value = Math.max(highestStep.value, currentStep.value)
    if (currentStep.value === 6) {
      void ensurePdksLoaded()
    }
    if (currentStep.value === 7) {
      void refreshTopModuleDiscovery()
    }
  }
}

function jumpToStep(step: number) {
  currentStep.value = step
  highestStep.value = Math.max(highestStep.value, step)
  if (step === 6) {
    void ensurePdksLoaded()
  }
  if (step === 7) {
    void refreshTopModuleDiscovery()
  }
}

function handleStepClick(targetStep: number) {
  if (targetStep === currentStep.value) return
  if (targetStep < currentStep.value || targetStep <= highestStep.value) {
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
      String(config.value.parameters.top_module || '').trim()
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
    const result = await getDesktopApi().workspace.discoverHdlModules({
      ...request,
      manifestTopModule: projectManifestTopModule.value || undefined,
      sourceTopModule: sourceTop || undefined,
    })
    if (requestToken !== topModuleDiscoveryToken) return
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
      reason: error instanceof Error ? error.message : 'HDL discovery failed.',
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
  if (step === 4 && projectContext.value.mode === 'select') {
    const root = projectContext.value.project_root
    void getDesktopApi()
      .projectEccConfig.read(root)
      .then((result) => {
        if (projectContext.value.project_root === root) {
          declaredFlowSelection.value = result.flowSelection
        }
      })
      .catch(() => {})
  }
  if (step === 6) void loadProjectEccPdkConfig()
  if (step === 7) void refreshTopModuleDiscovery()
})

watch(
  () => projectContext.value.project_root,
  (root, previousRoot) => {
    if (previousRoot && previousRoot !== root) {
      editedParameterFields.clear()
      declaredFlowSelection.value = undefined
      flowStepChoices.clear()
      lecInsertion.value = ''
      removedLecChecks.clear()
      maxParallelSteps.value = ''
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
    if (currentStep.value === 6) void loadProjectEccPdkConfig()
  },
  { flush: 'sync' },
)

watch(
  () => [
    filelistPath.value,
    config.value.origin_verilog,
    config.value.rtl_list.join('|'),
    importedDesignSource.value,
    config.value.parameters.design,
  ],
  () => {
    if (currentStep.value === 7) void refreshTopModuleDiscovery()
  },
)

function workspaceFlowConfig(): WorkspaceConfig['flow_config'] {
  const ids = new Map(discoveredFlowStepIds.value?.map((id) => [wizardStepName(id), id]))
  const stepId = (name: string) => ids.get(name) ?? name
  return {
    start_step: stepId(flowStartStep.value),
    end_step: stepId(flowEndStep.value),
    steps: selectedFlowSteps.value.map(stepId),
    ...(supportsWorkspaceExecution.value && stepSubprocess.value !== undefined
      ? { step_subprocess: stepSubprocess.value }
      : {}),
    ...(sourceContext.value || standaloneWorkspace.value
      ? {}
      : {
          enable_steps: [...flowStepChoices]
            .filter(
              ([step, enabled]) => enabled && selectedFlowSteps.value.includes(step),
            )
            .map(([step]) => step),
          disable_steps: [...flowStepChoices]
            .filter(
              ([step, enabled]) =>
                !enabled &&
                selectedFlowSteps.value.includes(step) &&
                step !== flowStartStep.value &&
                step !== flowEndStep.value,
            )
            .map(([step]) => step),
          insert_steps:
            lecInsertion.value && runnableFlowSteps.value.includes(lecInsertion.value)
              ? [`lec@${lecInsertion.value}`]
              : [],
          remove_steps: [...removedLecChecks].filter(
            (check) => check !== `lec@${lecInsertion.value}`,
          ),
          ...(typeof maxParallelSteps.value === 'number'
            ? { max_parallel_steps: maxParallelSteps.value }
            : {}),
        }),
  }
}

function workspaceDraft(): WorkspaceConfig {
  return {
    ...config.value,
    parameter_override_fields: [...editedParameterFields],
    flow_config: workspaceFlowConfig(),
  }
}

const {
  blocksCreate: createBlocked,
  errors: createErrors,
  result: createCheck,
  state: createCheckState,
  warnings: createWarnings,
} = useWorkspaceCreateValidation(() =>
  currentStep.value === steps.length &&
  supportsFlowDraft.value &&
  !props.initialConfig?.replaceExistingWorkspace &&
  specReady()
    ? workspaceDraft()
    : null,
)

function issueReason(issue: { details: Record<string, unknown> }): string {
  const { path, reason } = issue.details
  return [reason, path].filter((value) => typeof value === 'string').join(' ')
}

function createWorkspace() {
  if (!specReady() || props.creationPending || createBlocked.value) return
  syncWorkspaceConfig()
  emit('create', workspaceDraft())
}

function selectDieAreaMode(mode: DieAreaMode) {
  dieAreaMode.value = mode
  editedParameterFields.add('die_area_mode')
}

watch(workspaceCreationModel, (model) => {
  if (
    editedParameterFields.has('frequency_max') ||
    props.initialConfig?.source_config?.parameters?.frequency_max !== undefined
  )
    return
  const frequency = model?.parameters.find(
    (item) => item.definition.id === 'design.frequency_mhz',
  )?.value
  if (typeof frequency === 'number' && frequency > 0) {
    config.value.parameters.frequency_max = frequency
  }
})
</script>

<style scoped>
.new-workspace-wizard-overlay {
  isolation: isolate;
}

.new-workspace-wizard-panel {
  contain: layout style paint;
}

.pdk-resource-selected-list {
  max-height: min(260px, 32vh);
  min-height: 0;
  overflow-y: auto;
  scrollbar-gutter: stable;
}

.flow-step-connector {
  pointer-events: none;
  position: absolute;
  right: -1rem;
  top: 50%;
  display: none;
  width: 1.25rem;
  height: 10px;
  transform: translateY(-50%);
  align-items: center;
  justify-content: center;
}

.flow-step-connector-line {
  width: 100%;
  height: 2px;
  border-radius: 999px;
  background: var(--accent-color);
  opacity: 0.48;
}

.flow-step-connector-dot {
  position: absolute;
  right: 0;
  width: 6px;
  height: 6px;
  border-radius: 999px;
  background: var(--accent-color);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--accent-color) 18%, transparent);
}

@media (min-width: 1280px) {
  .flow-step-connector {
    display: flex;
  }
}
</style>
