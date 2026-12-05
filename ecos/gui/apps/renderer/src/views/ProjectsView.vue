<template>
  <div class="resource-manager-view">
    <section class="project-hub projects-hub" aria-labelledby="project-manager-title">
      <header class="manager-header">
        <div class="hub-row">
          <button type="button" class="hub-page-back" @click="goBack">
            <i class="ri-arrow-left-line" aria-hidden="true" /> {{ hubT('back') }}
          </button>
          <h1 id="project-manager-title">{{ hubT('hub') }}</h1>
        </div>
      </header>

      <aside
        v-if="
          (hubRoute.returnId || hubRoute.returnPath) &&
          !(sourceGuard.dirty && sourceGuard.deepLink)
        "
        class="hub-row hub-between hub-return-banner"
      >
        <span
          >{{ hubT('editingFromWorkspace') }}
          <strong class="font-mono-tech">{{
            hubRoute.returnId || basenamePath(hubRoute.returnPath)
          }}</strong></span
        >
        <button
          class="hub-page-back"
          type="button"
          :disabled="returningToWorkspace"
          @click="returnToWorkspace"
        >
          {{ hubT('returnToWorkspace') }}
        </button>
      </aside>

      <div
        v-if="selectedProjectRuntimeIssues.length"
        class="project-maintenance-warning"
        role="status"
      >
        <i class="ri-error-warning-line" aria-hidden="true"></i>
        <span>Project runtime registry needs maintenance.</span>
      </div>

      <div
        v-if="selectedProjectMigration"
        class="project-maintenance-warning"
        role="alert"
      >
        <i class="ri-lock-line" aria-hidden="true"></i>
        <span>Legacy project is read-only: {{ selectedProjectMigration.reason }}</span>
        <button type="button" class="inline-action" @click="refreshProjectManifests">
          Retry migration
        </button>
      </div>

      <div class="manager-grid">
        <aside class="manager-sidebar" aria-label="Projects">
          <div class="project-list-panel" aria-label="Projects">
            <div class="project-list-toolbar">
              <div class="resource-search sidebar-search">
                <i class="ri-search-line"></i>
                <input
                  v-model="searchQuery"
                  type="text"
                  aria-label="Search projects or workspaces"
                  :placeholder="hubT('workspaceSearch')"
                />
              </div>
              <div class="project-list-actions">
                <button
                  type="button"
                  class="project-toolbar-action"
                  @click="importProject"
                >
                  <i class="ri-file-add-line" aria-hidden="true"></i>
                  <span>Import</span>
                </button>
                <button
                  type="button"
                  class="project-toolbar-action primary"
                  :disabled="mutationsDisabled"
                  @click="openNewProjectDialog"
                >
                  <i class="ri-add-line" aria-hidden="true"></i>
                  <span>New project</span>
                </button>
              </div>
            </div>

            <div class="project-list" aria-label="Project list">
              <article
                v-for="project in visibleProjectCards"
                :key="project.source.id"
                class="project-workspace-tree"
                :class="{
                  selected: project.model.id === selectedProjectId,
                  collapsed: !projectWorkspaceListExpanded(project.model.id),
                }"
              >
                <div class="project-tree-row-shell">
                  <button
                    v-if="project.model.workspaces.length > 0"
                    type="button"
                    class="circle-action project-collapse-toggle"
                    :aria-expanded="projectWorkspaceListExpanded(project.model.id)"
                    :aria-controls="projectWorkspaceListId(project.model.id)"
                    :aria-label="
                      projectWorkspaceListExpanded(project.model.id)
                        ? `Collapse workspaces for ${project.model.name}`
                        : `Expand workspaces for ${project.model.name}`
                    "
                    :title="
                      projectWorkspaceListExpanded(project.model.id)
                        ? 'Collapse workspaces'
                        : 'Expand workspaces'
                    "
                    @click="toggleProjectWorkspaceList(project.model.id)"
                  >
                    <i
                      :class="
                        projectWorkspaceListExpanded(project.model.id)
                          ? 'ri-arrow-down-s-line'
                          : 'ri-arrow-right-s-line'
                      "
                      aria-hidden="true"
                    ></i>
                  </button>
                  <span
                    v-else
                    class="project-tree-disclosure-spacer"
                    aria-hidden="true"
                  ></span>
                  <button
                    type="button"
                    class="resource-row project-tree-row mockup-project-row"
                    :class="{ selected: project.model.id === selectedProjectId }"
                    :aria-pressed="project.model.id === selectedProjectId"
                    @click="selectProject(project.model.id)"
                  >
                    <span class="resource-icon">
                      <i
                        :class="
                          project.model.projectType === 'frontend'
                            ? 'ri-code-s-slash-line'
                            : 'ri-layout-grid-line'
                        "
                        aria-hidden="true"
                      ></i>
                    </span>
                    <span class="resource-copy">
                      <strong>{{ project.model.name }}</strong>
                      <small>
                        {{ projectTypeLabel(project.model.projectType) }} &middot;
                        {{ workspaceCountLabel(project.model.workspaces.length) }}
                      </small>
                    </span>
                  </button>
                  <div
                    class="project-tree-actions"
                    :aria-label="`Actions for ${project.model.name}`"
                  >
                    <button
                      type="button"
                      class="row-primary-action"
                      :title="`New workspace in ${project.model.name}`"
                      :disabled="projectMutationsDisabled(project.model)"
                      :aria-label="`New workspace in ${project.model.name}`"
                      @click="createWorkspaceForProject(project.model)"
                    >
                      <i class="ri-add-line" aria-hidden="true"></i>
                    </button>
                    <button
                      type="button"
                      class="circle-action row-action-menu-trigger"
                      :aria-expanded="projectActionMenuId === project.model.id"
                      :aria-label="`More actions for ${project.model.name}`"
                      aria-haspopup="menu"
                      @click="toggleProjectActionMenu(project.model.id, $event)"
                    >
                      <i class="ri-more-2-fill" aria-hidden="true"></i>
                    </button>
                    <div
                      v-if="projectActionMenuId === project.model.id"
                      class="row-action-menu"
                      :class="{
                        'row-action-menu--above': rowActionMenuPlacement === 'above',
                      }"
                      role="group"
                      :aria-label="`More actions for ${project.model.name}`"
                    >
                      <button
                        type="button"
                        class="row-action-menu-item"
                        :disabled="projectMutationsDisabled(project.model)"
                        @click="importWorkspaceIntoProject(project.model)"
                      >
                        <i class="ri-file-add-line" aria-hidden="true"></i>
                        <span>Import workspace</span>
                      </button>
                      <button
                        v-if="project.model.projectType === 'backend'"
                        type="button"
                        class="row-action-menu-item"
                        @click="checkProjectRegistration(project.source.path)"
                      >
                        <i class="ri-shield-check-line" aria-hidden="true"></i>
                        <span>Check project</span>
                      </button>
                      <button
                        type="button"
                        class="row-action-menu-item danger"
                        @click="requestDeleteProject(project.source)"
                      >
                        <i class="ri-delete-bin-line" aria-hidden="true"></i>
                        <span>Remove project</span>
                      </button>
                    </div>
                  </div>
                </div>

                <ProjectConsistencyRepairStrip
                  v-if="inconsistentProjectRoots.has(project.source.path)"
                  :project-root="project.source.path"
                  @repaired="handleProjectConsistencyRepaired"
                />

                <div
                  v-if="
                    projectWorkspaceListExpanded(project.model.id) &&
                    project.model.workspaces.length > 0
                  "
                  :id="projectWorkspaceListId(project.model.id)"
                  class="workspace-tree-list"
                  aria-label="Project workspaces"
                >
                  <div
                    v-for="workspace in visibleProjectWorkspaces(project.model)"
                    :key="workspace.id"
                    class="workspace-tree-item"
                    :class="
                      flowStatusHintClass(
                        workspaceListFlowHint(project.source.path, workspace).state,
                      )
                    "
                    :style="workspaceDepthStyle(workspace)"
                  >
                    <div
                      class="workspace-tree-row-shell"
                      :data-project-id="project.model.id"
                      :data-workspace-id="workspace.id"
                    >
                      <button
                        type="button"
                        class="workspace-tree-row"
                        :class="{
                          selected:
                            project.model.id === selectedProjectId &&
                            workspace.id === selectedWorkspaceId,
                        }"
                        :aria-pressed="
                          project.model.id === selectedProjectId &&
                          workspace.id === selectedWorkspaceId
                        "
                        @click="selectWorkspace(project.model.id, workspace.id)"
                      >
                        <span class="workspace-tree-copy" :title="workspace.id">
                          <strong
                            >{{ workspace.id }}
                            <i
                              v-if="hub.isPinned(project.model.path, workspace.id)"
                              class="ri-lock-line"
                              :title="hubT('pinned')"
                          /></strong>
                          <small
                            >{{ workspace.startStep }} → {{ workspace.endStep }}</small
                          >
                        </span>
                        <ProjectExecutionStatus
                          v-if="
                            projectExecutionOperations(project.source.path, workspace.id)
                              .length > 0
                          "
                          :operations="
                            projectExecutionOperations(project.source.path, workspace.id)
                          "
                          :flow-hint="
                            workspaceListFlowHint(project.source.path, workspace)
                          "
                        />
                        <ProjectResultStatus
                          v-else
                          :hint="workspaceListFlowHint(project.source.path, workspace)"
                          :result-state="workspace.resultState"
                        />
                      </button>
                      <div
                        class="workspace-tree-actions"
                        :aria-label="`Actions for ${workspace.id}`"
                      >
                        <button
                          type="button"
                          class="row-primary-action"
                          :title="`Open workspace ${workspace.id}`"
                          :aria-label="`Open workspace ${workspace.id}`"
                          @click="openWorkspace(project.model, workspace)"
                        >
                          <i class="ri-arrow-right-up-line" aria-hidden="true"></i>
                        </button>
                        <button
                          type="button"
                          class="circle-action row-action-menu-trigger"
                          :aria-expanded="
                            workspaceTargetMatches(
                              workspaceActionMenuTarget,
                              project.model.id,
                              workspace.id,
                            )
                          "
                          :aria-label="`More actions for ${workspace.id}`"
                          aria-haspopup="menu"
                          @click="
                            toggleWorkspaceActionMenu(
                              project.model.id,
                              workspace.id,
                              $event,
                            )
                          "
                        >
                          <i class="ri-more-2-fill" aria-hidden="true"></i>
                        </button>
                        <div
                          v-if="
                            workspaceTargetMatches(
                              workspaceActionMenuTarget,
                              project.model.id,
                              workspace.id,
                            )
                          "
                          class="row-action-menu"
                          :class="{
                            'row-action-menu--above': rowActionMenuPlacement === 'above',
                          }"
                          role="group"
                          :aria-label="`More actions for ${workspace.id}`"
                        >
                          <button
                            v-if="project.model.projectType === 'backend'"
                            type="button"
                            class="row-action-menu-item workspace-flow-trigger"
                            @click="
                              toggleWorkspaceFlowPopover(project.model.id, workspace.id)
                            "
                          >
                            <i class="ri-git-branch-line" aria-hidden="true"></i>
                            <span>Create from output</span>
                          </button>
                          <button
                            type="button"
                            class="row-action-menu-item danger"
                            :disabled="
                              projectMutationsDisabled(project.model) ||
                              hub.isPinned(project.model.path, workspace.id)
                            "
                            :title="
                              hub.isPinned(project.model.path, workspace.id)
                                ? hubT('unlock')
                                : undefined
                            "
                            @click="
                              requestDeleteWorkspace(project.model.id, workspace.id)
                            "
                          >
                            <i class="ri-delete-bin-line" aria-hidden="true"></i>
                            <span>Delete workspace</span>
                          </button>
                        </div>
                      </div>
                    </div>

                    <div
                      v-if="
                        workspaceTargetMatches(
                          popoverWorkspaceTarget,
                          project.model.id,
                          workspace.id,
                        ) && selectedPopoverWorkspace
                      "
                      class="workspace-flow-popover workspace-flow-popover--floating"
                      :class="
                        workspacePopoverPlacementClass(project.model.id, workspace.id)
                      "
                      :style="workspacePopoverStyle"
                      role="dialog"
                      aria-label="Workspace Flow Steps"
                    >
                      <header>
                        <strong>Workspace Flow Steps</strong>
                        <small
                          >{{ selectedPopoverWorkspace.id }} ·
                          {{ selectedPopoverWorkspace.startStep }} ->
                          {{ selectedPopoverWorkspace.endStep }}</small
                        >
                      </header>
                      <p
                        v-if="popoverBranchRows.status === 'loading'"
                        class="popover-step-empty"
                      >
                        Loading step outputs…
                      </p>
                      <p
                        v-else-if="popoverBranchRows.status === 'error'"
                        class="popover-step-empty"
                      >
                        Step outputs unavailable.
                        <button
                          type="button"
                          class="popover-step-retry"
                          @click="retryWorkspaceStepOutputs"
                        >
                          Retry
                        </button>
                      </p>
                      <p
                        v-else-if="!popoverBranchRows.rows.length"
                        class="popover-step-empty"
                      >
                        No committed flow steps.
                      </p>
                      <button
                        v-for="row in popoverBranchRows.rows"
                        :key="`${selectedPopoverWorkspace.id}-${row.step}`"
                        type="button"
                        class="popover-step-row"
                        :disabled="!row.canCreateWorkspace"
                        @click.stop="
                          row.canCreateWorkspace &&
                          startWorkspaceFromPopoverStep(selectedPopoverWorkspace.id, row)
                        "
                      >
                        <span>{{ row.step }}</span>
                        <em :class="stepStatusClass(row.status)">{{ row.label }}</em>
                        <span v-if="row.canCreateWorkspace" class="popover-step-add">
                          <i class="ri-add-line"></i>
                        </span>
                      </button>
                    </div>
                  </div>
                  <button
                    v-if="workspaceListCanToggle(project.model)"
                    type="button"
                    class="list-preview-toggle workspace-list-preview-toggle"
                    :aria-expanded="workspacePreviewShowsAll(project.model.id)"
                    :aria-label="
                      workspacePreviewShowsAll(project.model.id)
                        ? `Show fewer workspaces in ${project.model.name}`
                        : `Show all ${project.model.workspaces.length} workspaces in ${project.model.name}`
                    "
                    @click="toggleWorkspacePreview(project.model.id)"
                  >
                    <i
                      :class="
                        workspacePreviewShowsAll(project.model.id)
                          ? 'ri-arrow-up-s-line'
                          : 'ri-arrow-down-s-line'
                      "
                      aria-hidden="true"
                    ></i>
                    <span>{{
                      workspacePreviewShowsAll(project.model.id)
                        ? 'Show fewer workspaces'
                        : `Show all ${project.model.workspaces.length} workspaces`
                    }}</span>
                  </button>
                </div>

                <div
                  v-else-if="projectWorkspaceListExpanded(project.model.id)"
                  class="workspace-tree-empty"
                >
                  <strong>No workspaces yet</strong>
                  <span>Create a workspace or import one into this project.</span>
                  <div class="empty-state-actions">
                    <button
                      type="button"
                      class="empty-state-action primary"
                      :disabled="projectMutationsDisabled(project.model)"
                      @click="createWorkspaceForProject(project.model)"
                    >
                      New workspace
                    </button>
                    <button
                      type="button"
                      class="empty-state-action"
                      :disabled="projectMutationsDisabled(project.model)"
                      @click="importWorkspaceIntoProject(project.model)"
                    >
                      Import workspace
                    </button>
                  </div>
                </div>
              </article>

              <div v-if="projectCards.length === 0" class="empty-state">
                <template v-if="searchQuery.trim()">
                  <i class="ri-search-line" aria-hidden="true"></i>
                  <strong>No matching projects</strong>
                  <span>Try another name, or clear the search to see all projects.</span>
                  <div class="empty-state-actions">
                    <button
                      type="button"
                      class="empty-state-action"
                      @click="searchQuery = ''"
                    >
                      Clear search
                    </button>
                  </div>
                </template>
                <template v-else>
                  <i class="ri-folder-chart-line" aria-hidden="true"></i>
                  <strong>No projects yet</strong>
                  <span
                    >Import an existing project or create a new one to get started.</span
                  >
                  <div class="empty-state-actions">
                    <button
                      type="button"
                      class="empty-state-action primary"
                      @click="importProject"
                    >
                      Import Project
                    </button>
                    <button
                      type="button"
                      class="empty-state-action"
                      :disabled="mutationsDisabled"
                      @click="openNewProjectDialog"
                    >
                      New Project
                    </button>
                  </div>
                </template>
              </div>
            </div>
            <button
              v-if="projectListCanToggle"
              type="button"
              class="list-preview-toggle project-list-preview-toggle"
              :aria-expanded="projectPreviewShowsAll"
              :aria-label="
                projectPreviewShowsAll
                  ? 'Show fewer projects'
                  : `Show all ${projectCards.length} projects`
              "
              @click="projectPreviewShowsAll = !projectPreviewShowsAll"
            >
              <i
                :class="
                  projectPreviewShowsAll ? 'ri-arrow-up-s-line' : 'ri-arrow-down-s-line'
                "
                aria-hidden="true"
              ></i>
              <span>{{
                projectPreviewShowsAll
                  ? 'Show fewer projects'
                  : `Show all ${projectCards.length} projects`
              }}</span>
            </button>
          </div>
        </aside>

        <main class="manager-table-panel">
          <template v-if="selectedProject.path">
            <header class="hub-row hub-between hub-project-title">
              <div>
                <h2>{{ selectedProject.name }}</h2>
                <p class="font-mono-tech">{{ selectedProject.path }}</p>
              </div>
              <button
                v-if="
                  hub.sweepSources.length && selectedProject.projectType === 'backend'
                "
                type="button"
                class="hub-page-back"
                :disabled="hubDisabled"
                @click="hub.openSweep"
              >
                {{ hubT('sweep') }}
              </button>
            </header>
            <nav class="hub-tabs" :aria-label="hubT('hub')">
              <button
                v-for="tab in hubTabs"
                :key="tab"
                type="button"
                :aria-pressed="hub.tab === tab"
                @click="hub.tab = tab"
              >
                {{ hubT(tab) }}
              </button>
            </nav>
            <p v-if="hub.metadataFailed" class="hub-error" role="status">
              {{ hubT('metadataError') }}
            </p>
            <aside
              v-if="sourceGuard.dirty"
              class="hub-card source-dirty-banner"
              role="status"
            >
              <p>{{ sourcesT('dirtyNotice') }}</p>
              <div class="hub-row">
                <button
                  type="button"
                  :disabled="sourceGuard.busy"
                  @click="sourceGuard.diffOpen = true"
                >
                  {{ sourcesT('compareSource') }}
                </button>
                <button
                  type="button"
                  :disabled="sourceGuard.busy"
                  @click="createSourceVerificationBranch"
                >
                  {{ sourcesT('newBranch') }}
                </button>
                <button
                  type="button"
                  :disabled="sourceGuard.refreshDisabled"
                  @click="sourceGuard.refresh"
                >
                  {{ sourcesT('refresh') }}
                </button>
                <button
                  v-if="sourceGuard.returnWorkspace"
                  type="button"
                  :disabled="returningToWorkspace || sourceGuard.busy"
                  @click="returnToWorkspace"
                >
                  {{ sourcesT('return') }}
                </button>
              </div>
            </aside>
            <WorkspaceSourceDiffModal
              v-if="sourceGuard.diffOpen && sourceGuard.workspace"
              :project-root="selectedProject.path"
              :workspace-path="sourceGuard.workspace.workspacePath"
              :workspace-label="sourceGuard.workspace.id"
              :busy="sourceGuard.busy"
              :refresh-disabled="sourceGuard.refreshDisabled"
              @close="sourceGuard.diffOpen = false"
              @create-verification-branch="createSourceVerificationBranch"
              @refresh-workspace="sourceGuard.refresh"
            />
          </template>

          <div ref="hubContent" class="hub-content">
            <template v-if="selectedProject.path">
              <ProjectSourcesPanel
                v-if="sourcesMounted"
                v-show="hub.tab === 'sources'"
                :key="selectedProject.path"
                ref="projectSourcesPanel"
                :project-root="selectedProject.path"
                :initial-file="sourceGuard.deepLink ? hubRoute.initialFile : undefined"
                :initial-line="sourceGuard.deepLink ? hubRoute.initialLine : undefined"
                :selected-workspace-path="sourceGuard.workspace?.workspacePath"
                :selected-workspace-label="sourceGuard.workspace?.id"
                :busy="sourceGuard.busy"
                @saved="sourceGuard.markUpdated"
                @open-diff="sourceGuard.diffOpen = true"
                @create-verification-branch="createSourceVerificationBranch"
                @refresh-workspace="sourceGuard.refresh"
              />
              <div v-if="hub.tab === 'overview'" class="hub-stack">
                <DesignSpecCard
                  v-if="selectedProject.projectType === 'backend'"
                  :key="selectedProject.path"
                  compact
                  hide-summary-metrics
                  show-actions
                  :targets="hub.currentMeta.specTargets"
                  :metrics="hub.metricsById.get(selectedWorkspace?.id ?? '') ?? {}"
                  :frequency-mhz="hub.projectFrequency"
                  :disabled="hubDisabled"
                  @save="hub.save({ specTargets: $event })"
                  @navigate-action="navigateSpecAction"
                />
                <WorkspaceLineageTree
                  :roots="hub.lineage"
                  :selected="selectedWorkspace?.id"
                  :fork-disabled="
                    hubDisabled || selectedProject.projectType !== 'backend'
                  "
                  @open="openHubWorkspace"
                  @fork="hub.fork"
                  @compare="hub.compare($event, selectedWorkspace?.id ?? '')"
                />
                <SweepBatchBoard
                  v-if="hub.currentMeta.sweepBatches.length"
                  :batches="hub.currentMeta.sweepBatches"
                  :project-root="selectedProject.path"
                  :current-workspace-path="currentWorkspacePath"
                  :focused-batch="
                    !hubRoute.projectRoot ||
                    normalizePath(hubRoute.projectRoot) ===
                      normalizePath(selectedProject.path)
                      ? hubRoute.sweepBatch
                      : undefined
                  "
                  :workspaces="hub.sweepWorkspaces"
                  :protected-ids="hub.protectedIds"
                  :pareto-ids="hub.paretoIds"
                  :disabled="hubDisabled"
                  @baseline="setQorBaseline({ workspaceId: $event })"
                  @compare="hub.compare"
                  @open="openHubWorkspace"
                />
              </div>
              <WorkspaceComparePanel
                v-else-if="hub.tab === 'compare'"
                :key="selectedProject.path"
                :project-root="selectedProject.path"
                :project-name="selectedProject.name"
                :analysis-workspaces="hub.analysisWorkspaces"
                :targets="hub.currentMeta.specTargets"
                :workspaces="hub.compareWorkspaces"
                :comparison="hubComparison"
                :a="hub.effectiveA"
                :b="hub.effectiveB"
                :disabled="hubDisabled || selectedProject.projectType !== 'backend'"
                :layouts="hubLayouts"
                @update:a="hub.compare($event, hub.effectiveB)"
                @update:b="hub.compare(hub.effectiveA, $event)"
                @fork="hub.fork"
                @layout-error="reportHubError"
              />
              <div v-else-if="hub.tab === 'config'" class="hub-stack">
                <section class="hub-card tech-card">
                  <h2>{{ hubT('projectConfig') }}</h2>
                  <dl class="hub-definition-list">
                    <dt>{{ hubT('pdk') }}</dt>
                    <dd>
                      {{
                        hubManifest?.base_design.pdk ||
                        hubManifest?.base_design.pdk_root ||
                        hubManifest?.base_design.pdk_requirement ||
                        '—'
                      }}
                    </dd>
                    <dt>{{ hubT('top') }}</dt>
                    <dd>{{ hubManifest?.base_design.top_module || '—' }}</dd>
                    <dt>{{ hubT('clock') }}</dt>
                    <dd>
                      {{
                        hubManifest?.base_design.sdc ||
                        hubManifest?.base_design.clock ||
                        '—'
                      }}
                    </dd>
                    <dt>{{ hubT('frequency') }}</dt>
                    <dd>
                      {{ hub.projectFrequency ? `${hub.projectFrequency} MHz` : '—' }}
                    </dd>
                  </dl>
                  <ProjectReadinessStrip
                    :design="hubManifest?.base_design"
                    :count="selectedProject.workspaces.length"
                    :frequency-mhz="hub.projectFrequency"
                    @open-sources="hub.tab = 'sources'"
                  />
                  <div v-if="selectedProject.projectType === 'backend'" class="hub-row">
                    <button
                      type="button"
                      @click="checkProjectRegistration(selectedProject.path)"
                    >
                      {{ hubT('checkProject') }}
                    </button>
                  </div>
                  <ProjectConsistencyRepairStrip
                    v-if="inconsistentProjectRoots.has(selectedProject.path)"
                    :project-root="selectedProject.path"
                    @repaired="handleProjectConsistencyRepaired"
                  />
                </section>
                <PhysicalConstraintsCard
                  v-if="
                    selectedProject.projectType === 'backend' &&
                    hubManifest &&
                    selectedWorkspace
                  "
                  :key="`${selectedProject.path}/${selectedWorkspace.id}`"
                  :manifest="hubManifest"
                  :workspace-id="selectedWorkspace.id"
                  :disabled="hubDisabled || selectedWorkspace.status === 'archived'"
                  @open-sources="hub.tab = 'sources'"
                  @fork="forkWithPhysicalConstraints"
                />
                <template v-if="selectedWorkspace">
                  <section class="hub-card tech-card">
                    <div class="hub-row hub-between">
                      <div>
                        <h2>{{ hubT('details') }}</h2>
                        <strong class="font-mono-tech">{{ selectedWorkspace.id }}</strong>
                      </div>
                      <div class="hub-row">
                        <button
                          type="button"
                          @click="openHubWorkspace(selectedWorkspace.id)"
                        >
                          {{ hubT('open') }}
                        </button>
                        <button
                          v-if="selectedProject.projectType === 'backend'"
                          type="button"
                          :disabled="
                            hubDisabled || selectedWorkspace.status === 'archived'
                          "
                          @click="hub.fork(selectedWorkspace.id)"
                        >
                          {{ hubT('fork') }}
                        </button>
                        <button
                          v-if="selectedWorkspace.status !== 'archived'"
                          type="button"
                          :disabled="hubDisabled || selectedWorkspacePinned"
                          @click="archiveHubWorkspace"
                        >
                          {{ hubT('archiveWorkspace') }}
                        </button>
                        <button
                          type="button"
                          :disabled="
                            selectedProjectMutationsDisabled || selectedWorkspacePinned
                          "
                          @click="
                            requestDeleteWorkspace(
                              selectedProject.id,
                              selectedWorkspace.id,
                            )
                          "
                        >
                          {{ hubT('deleteWorkspace') }}
                        </button>
                      </div>
                    </div>
                    <p class="hub-note font-mono-tech">
                      {{ selectedWorkspace.workspacePath }}
                    </p>
                    <p class="hub-note">
                      {{ selectedWorkspace.startStep }} →
                      {{ selectedWorkspace.endStep }} ·
                      {{ selectedWorkspace.flowStatusHint.label }}
                    </p>
                    <p v-if="selectedWorkspacePinned" class="hub-note">
                      {{ hubT('unlock') }}
                    </p>
                  </section>
                  <WorkspaceAnnotationEditor
                    :key="`${selectedProject.path}/${selectedWorkspace.id}`"
                    :annotation="
                      hub.currentMeta.workspaceAnnotations[selectedWorkspace.id]
                    "
                    :disabled="hubDisabled"
                    @save="
                      hub.save({
                        workspaceAnnotations: { [selectedWorkspace.id]: $event },
                      })
                    "
                  />
                </template>
                <p v-else class="hub-note">{{ hubT('noWorkspaces') }}</p>
              </div>
            </template>
            <details
              v-show="hub.tab === 'overview'"
              class="hub-flow-analysis"
              :open="!selectedProject.path || flowAnalysisOpen"
              @toggle="updateFlowAnalysis"
            >
              <summary v-show="selectedProject.path">{{ hubT('flowAnalysis') }}</summary>
              <div class="project-analysis-shell">
                <ProjectComparisonRefreshStatus
                  :automatic="
                    projectComparisonSession.projection.data?.refresh.automatic ??
                    'available'
                  "
                  :refreshing="
                    projectComparisonSession.projection.status === 'refreshing'
                  "
                  @refresh="projectComparisonSession.refresh()"
                />
                <ProjectBackgroundOperationPanel
                  v-if="selectedWorkspace"
                  :operation-ids="selectedWorkspaceOperationIds"
                  :workspace-path="selectedWorkspace.workspacePath"
                  @open-workspace="
                    selectedWorkspace && openWorkspace(selectedProject, selectedWorkspace)
                  "
                />
                <ProjectAnalysisPanel
                  :findings="projectComparisonSession.findings"
                  :project="selectedProject"
                  :mutations-disabled="selectedProjectMutationsDisabled"
                  :selected-analysis-tab="selectedAnalysisTab"
                  :selected-step="selectedStep"
                  :selected-workspace-id="selectedWorkspaceId"
                  :selected-issue-metric="selectedIssueMetric"
                  @select-analysis-tab="handleAnalysisTabSelection"
                  @select-step="selectStep"
                  @select-workspace="selectSelectedProjectWorkspace"
                  @select-issue-metric="selectIssueMetric"
                  @set-baseline="setQorBaseline"
                  @import-project="importProject"
                  @new-project="openNewProjectDialog"
                />
              </div>
            </details>
          </div>
        </main>
      </div>
    </section>

    <ParameterSweepModal
      v-if="hub.sweepOpen"
      :workspaces="hub.sweepSources"
      :source-id="selectedWorkspace?.id || ''"
      :occupied-ids="hub.occupiedIds"
      :busy="hub.busy"
      :error="hub.sweepError"
      @close="hub.sweepOpen = false"
      @create="hub.createSweep"
    />

    <div v-if="showNewProjectDialog" class="project-modal-scrim" role="presentation">
      <section
        ref="newProjectDialog"
        class="project-modal-dialog new-project-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="new-project-title"
        @keydown="handleModalKeydown($event, 'new-project')"
      >
        <button
          type="button"
          class="manager-close modal-close"
          aria-label="Close new project"
          @click="closeNewProjectDialog"
        >
          <i class="ri-close-line"></i>
        </button>
        <header>
          <p class="manager-eyebrow">Project root</p>
          <h2 id="new-project-title">New Project</h2>
        </header>

        <label class="form-field">
          <span>Project Name</span>
          <input
            v-model="projectRootDraft.name"
            type="text"
            placeholder="project_name"
            name="project-name"
            data-dialog-initial-focus
          />
        </label>

        <label class="form-field">
          <span>Design Name</span>
          <input
            v-model="projectRootDraft.designName"
            type="text"
            placeholder="gcd"
            name="design-name"
          />
        </label>

        <fieldset class="project-type-field">
          <legend>Project Type</legend>
          <div class="project-type-segmented">
            <button
              type="button"
              class="project-type-option"
              :aria-pressed="projectRootDraft.projectType === 'backend'"
              @click="projectRootDraft.projectType = 'backend'"
            >
              <i class="ri-layout-grid-line" aria-hidden="true"></i>
              <span>Backend</span>
            </button>
            <button
              type="button"
              class="project-type-option"
              :aria-pressed="projectRootDraft.projectType === 'frontend'"
              @click="projectRootDraft.projectType = 'frontend'"
            >
              <i class="ri-code-s-slash-line" aria-hidden="true"></i>
              <span>Frontend</span>
            </button>
          </div>
        </fieldset>

        <label class="form-field">
          <span>Project Storage Location</span>
          <div class="path-picker">
            <input
              v-model="projectRootDraft.directory"
              type="text"
              readonly
              placeholder="/path/to/project_root"
              name="project-storage-location"
              @click="selectProjectStorageLocation"
            />
            <button type="button" @click="selectProjectStorageLocation">Browse</button>
          </div>
        </label>

        <template v-if="projectRootDraft.projectType === 'backend'">
          <label class="form-field">
            <span>Managed MPC</span>
            <div class="flex items-center gap-2">
              <button
                type="button"
                class="secondary-button min-w-0 flex-1 text-left"
                data-managed-mpc-selector
                :disabled="isLoadingProjectMpcs"
                @click="openProjectMpcSelection"
              >
                <span class="truncate">
                  {{
                    selectedProjectMpcCandidate
                      ? `${selectedProjectMpcCandidate.display_name} (${selectedProjectMpcCandidate.installed_version})`
                      : 'No MPC selected'
                  }}
                </span>
              </button>
              <button
                v-if="selectedProjectMpcCandidate"
                type="button"
                class="secondary-button"
                @click="clearProjectMpcSelection"
              >
                Clear
              </button>
            </div>
          </label>
          <p v-if="isLoadingProjectMpcs" class="modal-help">Loading managed MPCs...</p>
          <p v-else-if="projectMpcLoadError" class="modal-help">
            Managed MPCs could not be loaded. You can still create this project without
            one.
          </p>
          <p v-else-if="projectMpcs.length === 0" class="modal-help">
            No eligible managed MPCs are installed.
          </p>
          <p v-if="isLoadingProjectMpcSpec" class="modal-help">
            Loading MPC design specification...
          </p>
          <p v-else-if="projectMpcSpecError" class="modal-error">
            {{ projectMpcSpecError }}
          </p>
          <template v-if="selectedProjectMpcCandidate && selectedProjectMpcDesign">
            <label v-if="projectMpcDesigns.length > 1" class="form-field">
              <span>MPC Design</span>
              <select v-model="selectedProjectMpcDesignIndex">
                <option
                  v-for="design in projectMpcDesigns"
                  :key="design.index"
                  :value="design.index"
                >
                  {{ design.designName }}
                </option>
              </select>
            </label>
            <MpcTemplatePreview :design="selectedProjectMpcDesign" />
          </template>
          <div class="form-field project-rtl-import">
            <span>Import RTL</span>
            <RtlImportStep
              :verilog="projectRtlSelection.verilog"
              :filelist="projectRtlSelection.filelist"
              show-manual-path
              manual-input-name="project-rtl-source"
              @update:selection="projectRtlSelection = $event"
            />
            <p class="modal-help">
              Required: the selected RTL files or filelist are copied into the project's
              rtl/ folder by <code>ecc rtl import</code> at creation. A managed MPC wraps
              this design in its frame template.
            </p>
          </div>
        </template>

        <p class="modal-help">Project manifest: {{ projectManifestPreview }}</p>
        <p v-if="projectRootError" class="modal-error">{{ projectRootError }}</p>

        <footer class="modal-actions">
          <button type="button" class="secondary-button" @click="closeNewProjectDialog">
            Cancel
          </button>
          <button type="button" class="primary-button" @click="createProjectFolderDraft">
            <i class="ri-check-line"></i>
            <span>Create</span>
          </button>
        </footer>
      </section>
    </div>

    <div
      v-if="showProjectMpcSelection"
      class="project-modal-scrim mpc-selection-scrim"
      role="presentation"
    >
      <section
        ref="projectMpcSelectionDialog"
        class="project-modal-dialog mpc-selection-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="project-mpc-selection-title"
        @keydown="handleModalKeydown($event, 'project-mpc-selection')"
      >
        <button
          type="button"
          class="manager-close modal-close"
          aria-label="Close managed MPC selection"
          @click="cancelProjectMpcSelection"
        >
          <i class="ri-close-line"></i>
        </button>
        <header class="mpc-selection-dialog__header">
          <div>
            <p class="manager-eyebrow">Project template</p>
            <h2 id="project-mpc-selection-title">Select Managed MPC</h2>
            <p>Choose the template that defines this backend project.</p>
          </div>
        </header>

        <div class="mpc-selection-dialog__body">
          <section
            class="mpc-selection-dialog__picker"
            aria-labelledby="mpc-picker-title"
          >
            <div class="mpc-selection-dialog__section-heading">
              <div>
                <p class="mpc-selection-dialog__label">Available templates</p>
                <h3 id="mpc-picker-title">Managed MPC</h3>
              </div>
              <span v-if="projectMpcs.length" class="mpc-selection-dialog__count">
                {{ projectMpcs.length }} installed
              </span>
            </div>

            <div v-if="isLoadingProjectMpcs" class="mpc-selection-dialog__state">
              <i class="ri-loader-4-line ri-spin" aria-hidden="true"></i>
              <span>Loading managed MPCs...</span>
            </div>
            <div
              v-else-if="projectMpcLoadError"
              class="mpc-selection-dialog__state is-error"
            >
              {{ projectMpcLoadError }}
            </div>
            <div v-else-if="projectMpcs.length === 0" class="mpc-selection-dialog__state">
              No eligible managed MPCs are installed.
            </div>
            <div v-else class="mpc-selection-dialog__options">
              <button
                v-for="mpc in projectMpcs"
                :key="mpc.resource_id"
                type="button"
                class="mpc-selection-option"
                :class="{
                  'is-selected': mpc.resource_id === projectRootDraft.mpcId,
                }"
                :data-resource-id="mpc.resource_id"
                :aria-pressed="mpc.resource_id === projectRootDraft.mpcId"
                @click="selectProjectMpcCandidate(mpc.resource_id)"
              >
                <span class="mpc-selection-option__icon" aria-hidden="true">
                  <i class="ri-layout-grid-line"></i>
                </span>
                <span class="mpc-selection-option__copy">
                  <strong>{{ mpc.display_name }}</strong>
                  <small>Version {{ mpc.installed_version }}</small>
                </span>
                <span class="mpc-selection-option__status">
                  <span v-if="mpc.resource_id === projectRootDraft.mpcId">Selected</span>
                  <i
                    v-if="mpc.resource_id === projectRootDraft.mpcId"
                    class="ri-check-line"
                    aria-hidden="true"
                  ></i>
                </span>
              </button>
            </div>
          </section>

          <div v-if="isLoadingProjectMpcSpec" class="mpc-selection-dialog__state">
            <i class="ri-loader-4-line ri-spin" aria-hidden="true"></i>
            <span>Loading MPC design specification...</span>
          </div>
          <p v-else-if="projectMpcSpecError" class="mpc-selection-dialog__state is-error">
            {{ projectMpcSpecError }}
          </p>
          <template v-else-if="selectedProjectMpcCandidate && selectedProjectMpcDesign">
            <label v-if="projectMpcDesigns.length > 1" class="form-field">
              <span>MPC Design</span>
              <select v-model="selectedProjectMpcDesignIndex">
                <option
                  v-for="design in projectMpcDesigns"
                  :key="design.index"
                  :value="design.index"
                >
                  {{ design.designName }}
                </option>
              </select>
            </label>
            <MpcTemplatePreview :design="selectedProjectMpcDesign" />
          </template>
        </div>

        <footer class="modal-actions mpc-selection-dialog__actions">
          <p v-if="projectMpcSelectionError" class="modal-error">
            {{ projectMpcSelectionError }}
          </p>
          <span v-else class="mpc-selection-dialog__hint">
            <i class="ri-information-line" aria-hidden="true"></i>
            You can change this later in the project manifest.
          </span>
          <div class="mpc-selection-dialog__action-buttons">
            <button
              type="button"
              class="secondary-button"
              @click="cancelProjectMpcSelection"
            >
              Cancel
            </button>
            <button
              type="button"
              class="primary-button"
              :disabled="
                isLoadingProjectMpcs || isLoadingProjectMpcSpec || !selectedProjectMpc
              "
              @click="confirmProjectMpcSelection"
            >
              <i class="ri-check-line"></i>
              <span>Use template</span>
            </button>
          </div>
        </footer>
      </section>
    </div>

    <div v-if="branchDraft" class="project-modal-scrim" role="presentation">
      <section
        ref="workspaceDraftDialog"
        class="project-modal-dialog branch-draft-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="branch-draft-title"
        @keydown="handleModalKeydown($event, 'workspace-draft')"
      >
        <button
          type="button"
          class="manager-close modal-close"
          aria-label="Close create workspace dialog"
          @click="closeWorkspaceDraftDialog"
        >
          <i class="ri-close-line"></i>
        </button>
        <header>
          <p class="manager-eyebrow">Workspace branch</p>
          <h2 id="branch-draft-title">Create Workspace</h2>
          <p>{{ branchDraft.sourceWorkspaceId }} / {{ branchDraft.step }} output</p>
        </header>

        <code class="modal-path">{{ branchDraft.targetWorkspacePath }}</code>

        <div class="branch-artifacts">
          <strong>Input Artifacts</strong>
          <dl>
            <div>
              <dt>Source output</dt>
              <dd>{{ branchDraft.sourceOutputPath }}</dd>
            </div>
            <div v-if="branchDraft.originDef">
              <dt>DEF</dt>
              <dd>{{ branchDraft.originDef }}</dd>
            </div>
            <div v-if="branchDraft.originVerilog">
              <dt>Verilog</dt>
              <dd>{{ branchDraft.originVerilog }}</dd>
            </div>
            <div v-if="branchDraft.originSdc">
              <dt>SDC</dt>
              <dd>{{ branchDraft.originSdc }}</dd>
            </div>
          </dl>
        </div>

        <footer class="modal-actions">
          <button
            type="button"
            class="secondary-button"
            data-dialog-initial-focus
            @click="closeWorkspaceDraftDialog"
          >
            Cancel
          </button>
          <button type="button" class="primary-button" @click="continueWorkspaceDraft">
            <i class="ri-arrow-right-line"></i>
            <span>Continue</span>
          </button>
        </footer>
      </section>
    </div>

    <div v-if="pendingDeleteWorkspaceId" class="project-modal-scrim" role="presentation">
      <section
        ref="deleteWorkspaceDialog"
        class="project-modal-dialog confirm-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="delete-workspace-title"
        @keydown="handleModalKeydown($event, 'delete-workspace')"
      >
        <button
          type="button"
          class="manager-close modal-close"
          aria-label="Close delete workspace dialog"
          @click="closeDeleteWorkspaceDialog"
        >
          <i class="ri-close-line"></i>
        </button>
        <header>
          <p class="manager-eyebrow">Confirm delete</p>
          <h2 id="delete-workspace-title">Delete Workspace</h2>
        </header>
        <p class="modal-help">
          Remove {{ pendingDeleteWorkspaceId }} from project.json. Keep workspace data is
          checked by default.
        </p>
        <label class="workspace-delete-option">
          <input
            v-model="keepWorkspaceDataOnDelete"
            type="checkbox"
            :disabled="pendingDeleteWorkspaceIsExternal"
          />
          <span>
            <strong>Keep workspace data</strong>
            <small v-if="pendingDeleteWorkspaceIsExternal">
              External workspace data cannot be deleted from Project Management. The
              manifest entry only will be removed.
            </small>
            <small v-else-if="keepWorkspaceDataOnDelete">
              Workspace folder will remain at
              {{ pendingDeleteWorkspace?.workspacePath || '-' }}.
            </small>
            <small v-else>
              Workspace folder {{ pendingDeleteWorkspace?.workspacePath || '-' }} will be
              deleted.
            </small>
          </span>
        </label>
        <p v-if="deleteWorkspaceError" class="modal-error" role="alert">
          {{ deleteWorkspaceError }}
        </p>
        <footer class="modal-actions">
          <button
            type="button"
            class="secondary-button"
            data-dialog-initial-focus
            @click="closeDeleteWorkspaceDialog"
          >
            Cancel
          </button>
          <button
            type="button"
            class="secondary-button danger"
            :disabled="selectedProjectMutationsDisabled"
            @click="confirmDeleteWorkspace"
          >
            <i class="ri-delete-bin-line"></i>
            <span>{{ deleteWorkspaceError ? 'Retry delete' : 'Delete' }}</span>
          </button>
        </footer>
      </section>
    </div>

    <div v-if="pendingDeleteProject" class="project-modal-scrim" role="presentation">
      <section
        ref="deleteProjectDialog"
        class="project-modal-dialog confirm-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="remove-project-title"
        @keydown="handleModalKeydown($event, 'delete-project')"
      >
        <button
          type="button"
          class="manager-close modal-close"
          aria-label="Close remove project dialog"
          @click="closeDeleteProjectDialog"
        >
          <i class="ri-close-line"></i>
        </button>
        <header>
          <p class="manager-eyebrow">Confirm removal</p>
          <h2 id="remove-project-title">Remove from Project Management</h2>
        </header>
        <p class="modal-help">
          Remove {{ pendingDeleteProject.name }} from this list? The project folder and
          project.json on disk will be kept. Use Import Project to add it back later.
        </p>
        <footer class="modal-actions">
          <button
            type="button"
            class="secondary-button"
            data-dialog-initial-focus
            @click="closeDeleteProjectDialog"
          >
            Cancel
          </button>
          <button
            type="button"
            class="secondary-button danger"
            :disabled="selectedProjectMutationsDisabled"
            @click="confirmDeleteProject"
          >
            <i class="ri-subtract-line"></i>
            <span>Remove</span>
          </button>
        </footer>
      </section>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import type { Project, ProjectStatus } from '../types'
import { useWorkspace } from '../composables/useWorkspace'
import {
  consumeWorkspaceManagementReturnRoute,
  requestWorkspaceWizard,
} from '@/utils/workspaceNavigation'
import DesignSpecCard from '@/components/project-hub/DesignSpecCard.vue'
import WorkspaceAnnotationEditor from '@/components/project-hub/WorkspaceAnnotationEditor.vue'
import WorkspaceLineageTree from '@/components/project-hub/WorkspaceLineageTree.vue'
import WorkspaceComparePanel from '@/components/project-hub/WorkspaceComparePanel.vue'
import ParameterSweepModal from '@/components/project-hub/ParameterSweepModal.vue'
import { useSweepQueueStore } from '@/stores/sweepQueueStore'
import SweepBatchBoard from '@/components/project-hub/SweepBatchBoard.vue'
import ProjectSourcesPanel from '@/components/project-sources/ProjectSourcesPanel.vue'
import WorkspaceSourceDiffModal from '@/components/project-sources/WorkspaceSourceDiffModal.vue'
import { useProjectSourcesI18n } from '@/components/project-sources/projectSourcesI18n'
import { useProjectSourceGuard } from '@/components/project-sources/useProjectSourceGuard'
import { workspaceParameters } from '@/components/project-hub/projectHubWorkspaces'
import ProjectReadinessStrip from '@/components/project-hub/ProjectReadinessStrip.vue'
import PhysicalConstraintsCard from '@/components/project-hub/PhysicalConstraintsCard.vue'
import type { PhysicalConstraintPatch } from '@/components/project-hub/physicalConstraints'
import { readProjectHubRoute } from '@/components/project-hub/projectHubRoute'
import { useProjectHub } from '@/components/project-hub/useProjectHub'
import { useProjectHubI18n } from '@/components/project-hub/projectHubI18n'
import type { SpecActionKind } from '@/components/project-hub/specContract'
import '@/components/project-hub/projectHub.css'
import ProjectAnalysisPanel from './project-management/ProjectAnalysisPanel.vue'
import ProjectComparisonRefreshStatus from './project-management/ProjectComparisonRefreshStatus.vue'
import ProjectExecutionStatus from './project-management/ProjectExecutionStatus.vue'
import ProjectResultStatus from './project-management/ProjectResultStatus.vue'
import ProjectBackgroundOperationPanel from './project-management/ProjectBackgroundOperationPanel.vue'
import ProjectConsistencyRepairStrip from './project-management/ProjectConsistencyRepairStrip.vue'
import MpcTemplatePreview from '@/components/MpcTemplatePreview.vue'
import RtlImportStep from '@/components/RtlImportStep.vue'
import { exclusiveDesignFilesReady } from '@/components/topModuleConfirmation'
import { previewList } from './project-management/projectListPreview'
import { resolveProjectManagementRouteFocus } from './project-management/projectRouteFocus'
import { mapWithConcurrency } from './project-management/asyncConcurrency'
import {
  readFrontendProjectWorkspaceData,
  type FrontendProjectWorkspaceData,
} from './project-management/frontendProjectWorkspaceData'
import { getDesktopApi, getOptionalDesktopApi } from '@/platform/desktop'
import { readOptionalProjectTextFile } from '@/utils/projectFiles'
import { chipViewerActions } from '@/composables/useChipViewerBridge'
import { useVisibleWorkspaceFlows } from '@/composables/useVisibleWorkspaceFlows'
import { workspaceFlowHint } from '@/utils/projectWorkspaceFlowPresentation'
import { buildWorkspaceBranchWizardRequest } from '@/utils/workspaceBranchWizardRequest'
import { listResourcesApi, readMpcSpecApi } from '@/api/plugin'
import { mutateProjectManifest } from '@/api/projectManifest'
import { readWorkspaceStepOutputsApi } from '@/api/workspace'
import { FLOW_START_DISABLED_STEPS } from '@/api/type'
import {
  type EccWorkspaceStepOutputsResult,
  type ProjectManifest,
  type ProjectManifestMpc,
  type ProjectManifestType,
} from '@ecos-studio/shared'
import {
  buildProjectManagementProject,
  createWorkspaceBranchDraft,
  isCompletedStepStatus,
  projectComparisonWorkspaceFlowStates,
  projectWorkspaceFlowStatesWithRuntime,
  type ProjectManifestMpcCandidate,
  projectMpcOptionFromResource,
  resolveProjectSelectionUpdate,
  nextWorkspaceId,
  type ProjectFlowStatusHint,
  type ProjectManagementProject,
  type ProjectStepStatus,
  type ProjectWorkspace,
  type ProjectWorkspaceFlowStatesById,
  type WorkspaceBranchDraft,
} from '@/utils/projectManagement'
import { useBackendProjectComparisonSession } from '@/stores/backendProjectComparisonSession'
import {
  isShutdownInProgress,
  useBackgroundOperationStore,
} from '@/stores/backgroundOperationStore'
import { useOptimizationEpisodeStore } from '@/stores/optimizationEpisodeStore'
import { useProjectConsistencyStore } from '@/stores/projectConsistencyStore'
import {
  createProjectManifestMpcSnapshot,
  parseMpcSpecDesigns,
  type MpcSpecDesign,
} from '@/utils/mpcSpec'
import {
  importProjectManagementWorkspace,
  listProjectManagementEntries,
  readProjectManagementManifest,
} from '@/utils/projectManagementRead'
import {
  loadProjectHistory,
  rememberProjectHistoryEntry,
  removeProjectHistoryEntry,
} from '@/utils/projectHistory'

type BranchDraft = WorkspaceBranchDraft
type ModalId =
  | 'new-project'
  | 'project-mpc-selection'
  | 'workspace-draft'
  | 'delete-workspace'
  | 'delete-project'
type ProjectCard = { source: Project; model: ProjectManagementProject }
type WorkspaceTarget = { projectId: string; workspaceId: string }

const PROJECT_PREVIEW_LIMIT = 20
const WORKSPACE_PREVIEW_LIMIT = 20
const PROJECT_MANIFEST_READ_CONCURRENCY = 2

const route = useRoute()
const router = useRouter()
const { openProject, showToast, currentProject } = useWorkspace()
const projectComparisonSession = useBackendProjectComparisonSession()
const backgroundOperations = useBackgroundOperationStore()
const optimizationEpisodes = useOptimizationEpisodeStore()
const projectConsistency = useProjectConsistencyStore()
const inconsistentProjectRoots = computed(
  () =>
    new Set(
      Object.entries(projectConsistency.reports)
        .filter(([, report]) => report.findings.length > 0)
        .map(([root]) => root),
    ),
)
const mutationsDisabled = computed(() =>
  isShutdownInProgress(backgroundOperations.shutdownStatus.state),
)

const searchQuery = ref('')
const selectedProjectId = ref<string | null>(null)
const selectedWorkspaceId = ref('')
const expandedProjectIds = ref<Set<string>>(new Set())
const workspacePreviewProjectIds = ref<Set<string>>(new Set())
const projectPreviewShowsAll = ref(false)
const selectedStep = ref<string>('DRC')
const selectedIssueMetric = ref<string | null>(null)
const selectedAnalysisTab = ref<'dashboard' | 'step'>('dashboard')
const hasOpenedStepAnalysis = ref(false)
const branchDraft = ref<BranchDraft | null>(null)
const popoverWorkspaceTarget = ref<WorkspaceTarget | null>(null)
const workspaceStepOutputs = ref<Record<string, EccWorkspaceStepOutputsResult>>({})
const workspaceStepOutputsFailed = ref<Record<string, boolean>>({})
const workspacePopoverStyle = ref<Record<string, string>>({})
let workspaceStepOutputRequestQueue = Promise.resolve()
const projectActionMenuId = ref<string | null>(null)
const workspaceActionMenuTarget = ref<WorkspaceTarget | null>(null)
const rowActionMenuPlacement = ref<'above' | 'below'>('below')
const pendingDeleteWorkspaceTarget = ref<WorkspaceTarget | null>(null)
const keepWorkspaceDataOnDelete = ref(true)
const deleteWorkspaceError = ref('')
const pendingDeleteProject = ref<Project | null>(null)
const projectHistory = ref<Project[]>([])
const projectManifests = ref<Record<string, ProjectManifest>>({})
const workspaceFlowStates = ref<Record<string, ProjectWorkspaceFlowStatesById>>({})
const frontendWorkspaceData = ref<Record<string, FrontendProjectWorkspaceData>>({})
const comparisonProjectRoot = ref<string | null>(null)
const showNewProjectDialog = ref(false)
const projectRootError = ref('')
const projectRootDraft = ref({
  name: '',
  designName: '',
  directory: '',
  projectType: 'backend' as ProjectManifestType,
  mpcId: '',
})
/** RTL sources imported into the new backend project's rtl/ folder
 * (`ecc rtl import` runs right after `ecc init`). Exclusive: either a
 * filelist or Verilog files. MPC projects still need user RTL; the MPC supplies
 * the surrounding frame template rather than replacing the design source. */
const projectRtlSelection = ref<{ verilog: string[]; filelist: string }>({
  verilog: [],
  filelist: '',
})
const projectMpcs = ref<ProjectManifestMpcCandidate[]>([])
const isLoadingProjectMpcs = ref(false)
const projectMpcLoadError = ref('')
const projectMpcDesigns = ref<MpcSpecDesign[]>([])
const selectedProjectMpcDesignIndex = ref<number | null>(null)
const isLoadingProjectMpcSpec = ref(false)
const projectMpcSpecError = ref('')
const showProjectMpcSelection = ref(false)
const projectMpcSelectionError = ref('')
const projectMpcSelectionDialog = ref<HTMLElement | null>(null)
const projectMpcSelectionBeforeOpen = ref<{
  resourceId: string
  designIndex: number | null
} | null>(null)
const newProjectDialog = ref<HTMLElement | null>(null)
const workspaceDraftDialog = ref<HTMLElement | null>(null)
const deleteWorkspaceDialog = ref<HTMLElement | null>(null)
const deleteProjectDialog = ref<HTMLElement | null>(null)
const modalFocusReturnTarget = ref<HTMLElement | null>(null)

onMounted(async () => {
  document.addEventListener('pointerdown', handleWorkspacePopoverPointerDown)
  document.addEventListener('keydown', handleWorkspacePopoverKeydown)
  window.addEventListener('resize', updateWorkspaceFlowPopoverPosition)
  window.addEventListener('scroll', updateWorkspaceFlowPopoverPosition, true)
  projectHistory.value = await loadProjectHistory()
  await refreshProjectManifests()
  const focused = await applyRouteProjectFocus()
  if (!focused && !selectedProjectId.value) {
    selectProject(projectCards.value[0]?.model.id ?? selectedProject.value.id)
  }
})

onBeforeUnmount(() => {
  unregisterSweepRefresh()
  projectComparisonSession.dispose()
  document.removeEventListener('pointerdown', handleWorkspacePopoverPointerDown)
  document.removeEventListener('keydown', handleWorkspacePopoverKeydown)
  window.removeEventListener('resize', updateWorkspaceFlowPopoverPosition)
  window.removeEventListener('scroll', updateWorkspaceFlowPopoverPosition, true)
})

watch(
  () =>
    [
      route.query.projectRoot,
      route.query.workspaceId,
      route.query.workspacePath,
      route.query.returnWs,
      route.query.returnWsPath,
    ] as const,
  () => {
    void applyRouteProjectFocus()
  },
)

watch(
  [
    selectedAnalysisTab,
    selectedWorkspaceId,
    selectedStep,
    () => projectComparisonSession.generation,
  ],
  ([tab, workspaceId, step]) => {
    if (tab === 'step' && workspaceId) {
      void projectComparisonSession.loadStepFindings(workspaceId, step)
    }
  },
)

const routeProject = ref<Project>()
const projectSources = computed<Project[]>(() => {
  const linked = routeProject.value
  return linked &&
    !projectHistory.value.some(
      ({ path }) => normalizePath(path) === normalizePath(linked.path),
    )
    ? [...projectHistory.value, linked]
    : projectHistory.value
})

const activeModal = computed<ModalId | null>(() => {
  if (showNewProjectDialog.value) return 'new-project'
  if (branchDraft.value) return 'workspace-draft'
  if (pendingDeleteWorkspaceTarget.value) return 'delete-workspace'
  if (pendingDeleteProject.value) return 'delete-project'
  return null
})

watch(activeModal, async (modal, previousModal) => {
  if (modal) {
    if (!previousModal && document.activeElement instanceof HTMLElement) {
      modalFocusReturnTarget.value = document.activeElement
    }
    await nextTick()
    focusInitialModalElement(modal)
    return
  }

  if (!previousModal) return
  await nextTick()
  const trigger = modalFocusReturnTarget.value
  modalFocusReturnTarget.value = null
  if (trigger?.isConnected) trigger.focus()
})

const projectCards = computed<ProjectCard[]>(() => {
  const query = searchQuery.value.trim().toLowerCase()
  const cards = [...projectSources.value]
    .sort(
      (left, right) =>
        new Date(right.lastOpened).getTime() - new Date(left.lastOpened).getTime(),
    )
    .map((project) => ({
      source: project,
      model: buildProjectManagementProject(
        project,
        projectManifests.value[project.path] ?? null,
        projectWorkspaceFlowStatesWithRuntime(
          projectComparisonWorkspaceFlowStates(
            projectComparisonForProject(project.path),
            workspaceFlowStates.value[project.path] ?? {},
          ),
          comparisonProjectRoot.value === project.path
            ? projectComparisonSession.execution.operations
            : [],
        ),
        project.projectType === 'frontend'
          ? null
          : projectComparisonForProject(project.path),
        frontendWorkspaceData.value[project.path]?.analysisInputs ?? {},
      ),
    }))

  if (!query) return cards
  return cards.filter((project) => projectCardMatchesSearch(project, query))
})

function projectComparisonForProject(projectRoot: string) {
  const comparison = projectComparisonSession.projection.data
  return comparisonProjectRoot.value === projectRoot ? comparison : null
}

function projectExecutionOperations(projectRoot: string, workspaceId: string) {
  if (comparisonProjectRoot.value !== projectRoot) return []
  return projectComparisonSession.execution.operations.filter(
    (operation) => operation.projectWorkspaceId === workspaceId,
  )
}

const searchShowsAll = computed(() => Boolean(searchQuery.value.trim()))
const visibleProjectCards = computed(() =>
  previewList(projectCards.value, {
    limit: PROJECT_PREVIEW_LIMIT,
    showAll: searchShowsAll.value || projectPreviewShowsAll.value,
    selectedId: selectedProjectId.value,
    getId: (project) => project.model.id,
  }),
)
const projectListCanToggle = computed(
  () => !searchShowsAll.value && projectCards.value.length > PROJECT_PREVIEW_LIMIT,
)

const visibleWorkspaceFlows = useVisibleWorkspaceFlows(() => ({
  projects: visibleProjectCards.value.flatMap((project) => {
    if (
      project.model.projectType !== 'backend' ||
      !projectWorkspaceListExpanded(project.model.id)
    )
      return []
    const workspaceIds = visibleProjectWorkspaces(project.model).map(
      (workspace) => workspace.id,
    )
    return workspaceIds.length ? [{ projectRoot: project.source.path, workspaceIds }] : []
  }),
}))

function workspaceListFlowHint(
  projectRoot: string,
  workspace: ProjectWorkspace,
): ProjectFlowStatusHint {
  if (projectManifests.value[projectRoot]?.project_type === 'frontend')
    return workspace.flowStatusHint
  if (workspace.status === 'archived') return { state: 'skipped', label: 'Archived' }
  return workspaceFlowHint(visibleWorkspaceFlows.value[projectRoot]?.[workspace.id])
}

function projectCardMatchesSearch(project: ProjectCard, query: string): boolean {
  const projectFields = [
    project.source.name,
    project.source.path,
    project.source.topModule,
    project.source.pdk,
    project.model.name,
    project.model.path,
  ]
  return (
    projectFields.some((value) => textMatchesSearch(value, query)) ||
    project.model.workspaces.some((workspace) =>
      workspaceMatchesSearch(workspace, query, project.model.path),
    )
  )
}

function workspaceMatchesSearch(
  workspace: ProjectWorkspace,
  query: string,
  projectRoot: string,
): boolean {
  return [
    workspace.id,
    workspace.name,
    workspace.workspacePath,
    workspace.sourceWorkspaceId,
    workspace.branchStep,
    workspace.startStep,
    workspace.endStep,
    workspace.flowStatusHint.label,
    ...(hub.byRoot[projectRoot]?.workspaceAnnotations[workspace.id]?.tags ?? []),
  ].some((value) => textMatchesSearch(value, query))
}

function textMatchesSearch(value: unknown, query: string): boolean {
  return typeof value === 'string' && value.toLowerCase().includes(query)
}

const selectedProject = computed<ProjectManagementProject>(() => {
  const selected = projectCards.value.find(
    (project) => project.model.id === selectedProjectId.value,
  )
  return (
    selected?.model ?? projectCards.value[0]?.model ?? buildProjectManagementProject(null)
  )
})
const selectedProjectRuntimeIssues = computed(
  () => projectManifests.value[selectedProject.value.path]?.runtime_process_issues ?? [],
)
const selectedProjectMigration = computed(
  () => projectManifests.value[selectedProject.value.path]?.project_migration ?? null,
)
const selectedProjectMutationsDisabled = computed(
  () => mutationsDisabled.value || Boolean(selectedProjectMigration.value),
)

function projectMutationsDisabled(project: ProjectManagementProject): boolean {
  return (
    mutationsDisabled.value ||
    Boolean(projectManifests.value[project.path]?.project_migration)
  )
}

const selectedWorkspace = computed<ProjectWorkspace | null>(() => {
  return (
    selectedProject.value.workspaces.find(
      (workspace) => workspace.id === selectedWorkspaceId.value,
    ) ??
    selectedProject.value.workspaces.find(
      (workspace) => workspace.id === selectedProject.value.bestWorkspaceId,
    ) ??
    selectedProject.value.workspaces[0] ??
    null
  )
})
const hubT = useProjectHubI18n()
const hubRoute = computed(() => readProjectHubRoute(route.query))
const returningToWorkspace = ref(false)
const hubTabs = ['overview', 'compare', 'sources', 'config'] as const
const hubContent = ref<HTMLElement>()
const flowAnalysisOpen = ref(false)

function updateFlowAnalysis(event: Event) {
  if (selectedProject.value.path) {
    flowAnalysisOpen.value = (event.currentTarget as HTMLDetailsElement).open
  }
}
const sourcesT = useProjectSourcesI18n()
const projectSourcesPanel = ref<InstanceType<typeof ProjectSourcesPanel>>()
const sourcesMounted = ref(false)
const hubManifest = computed(() => projectManifests.value[selectedProject.value.path])
const hubComparison = computed(() =>
  projectComparisonForProject(selectedProject.value.path),
)
const hub = reactive(
  useProjectHub({
    project: selectedProject,
    manifest: hubManifest,
    comparison: hubComparison,
    routeQuery: () => route.query,
    refresh: refreshProjectManifests,
    reportError: reportHubError,
  }),
)
const currentWorkspacePath = () => currentProject?.value?.path
const unregisterSweepRefresh = useSweepQueueStore().onBatchComplete(async (root) => {
  if (root === selectedProject.value.path) await refreshProjectManifests()
})
const sourceGuard = reactive(
  useProjectSourceGuard({
    project: selectedProject,
    selectedWorkspace,
    route: hubRoute,
    disabled: selectedProjectMutationsDisabled,
    normalizePath,
    activeWorkspacePath: () => currentProject?.value?.path ?? '',
    onError: reportHubError,
    confirmRefresh: () => window.confirm(sourcesT('confirmRefresh')),
    onRefresh: async () => {
      await refreshProjectManifests()
      showToast({ severity: 'success', summary: sourcesT('refreshed') })
    },
  }),
)
watch(
  [() => selectedProject.value.path, () => hub.tab],
  ([path, tab], [previous]) => {
    if (hubContent.value) hubContent.value.scrollTop = 0
    if (path !== previous) {
      sourcesMounted.value = false
      flowAnalysisOpen.value = false
    }
    if (path && tab === 'sources') sourcesMounted.value = true
  },
  { immediate: true },
)

async function createSourceVerificationBranch() {
  if (sourceGuard.busy || !sourceGuard.workspace) return
  sourceGuard.diffOpen = false
  await createWorkspaceForProject(selectedProject.value, sourceGuard.workspace)
}

const hubDisabled = computed(
  () => selectedProjectMutationsDisabled.value || !hub.ready || hub.saving || hub.busy,
)

async function forkWithPhysicalConstraints(patch: PhysicalConstraintPatch) {
  const source = selectedWorkspace.value
  if (hubDisabled.value || !source || source.status === 'archived') return
  const sets = Object.entries(patch).map(([key, value]) => `${key}=${value}`)
  if (sets.length) await hub.fork(source.id, sets)
}

const selectedWorkspacePinned = computed(() =>
  hub.isPinned(selectedProject.value.path, selectedWorkspace.value?.id ?? ''),
)
const hubLayouts = computed(() => {
  const viewer = getOptionalDesktopApi()?.chipViewer
  return viewer?.canCompareProjectLayouts
    ? {
        available: viewer.canCompareProjectLayouts,
        compare: async (
          request: Parameters<typeof chipViewerActions.compareLayout>[0],
        ) => {
          await chipViewerActions.compareLayout(request)
        },
      }
    : undefined
})

watch(searchQuery, (value) => {
  if (!value.trim()) return
  void mapWithConcurrency(
    projectSources.value.filter((project) => !hub.byRoot[project.path]),
    PROJECT_MANIFEST_READ_CONCURRENCY,
    async (project) => {
      await hub.loadMeta(project.path).catch(() => undefined)
    },
  )
})

function reportHubError(error: unknown) {
  showToast({
    severity: 'warn',
    summary: hubT('projectActionError'),
    detail: error instanceof Error ? error.message : String(error),
  })
}

function openHubWorkspace(id: string) {
  const project = selectedProject.value
  const workspace = project.workspaces.find((candidate) => candidate.id === id)
  if (workspace) void openWorkspace(project, workspace)
}

function navigateSpecAction(action: SpecActionKind, metric: string) {
  if (action === 'clock_tune' || action === 'area_tune') {
    hub.tab = 'config'
    return
  }
  hub.tab = 'overview'
  flowAnalysisOpen.value = true
  openStepAnalysis()
  selectStep(
    action === 'drc_inspect'
      ? 'DRC'
      : action === 'timing_tune'
        ? 'STA'
        : metric === 'ir-drop'
          ? 'EMIR'
          : 'Power Analysis',
  )
  void nextTick(() =>
    document.querySelector('.project-analysis-shell')?.scrollIntoView({ block: 'start' }),
  )
}

async function archiveHubWorkspace() {
  const project = selectedProject.value
  const workspace = selectedWorkspace.value
  if (!workspace || hubDisabled.value || hub.isPinned(project.path, workspace.id)) return
  try {
    const next = await mutateProjectManifest(project.path, {
      type: 'archive-workspace',
      workspaceId: workspace.id,
    })
    await applyProjectManifestForProject(next, project.path)
  } catch (error) {
    reportHubError(error)
  }
}

const selectedWorkspaceOperationIds = computed(() =>
  selectedWorkspace.value
    ? projectExecutionOperations(
        selectedProject.value.path,
        selectedWorkspace.value.id,
      ).map((operation) => operation.operationId)
    : [],
)

const popoverWorkspaceId = computed(() => popoverWorkspaceTarget.value?.workspaceId ?? '')
const workspaceActionMenuId = computed(
  () => workspaceActionMenuTarget.value?.workspaceId ?? null,
)
const pendingDeleteWorkspaceId = computed(
  () => pendingDeleteWorkspaceTarget.value?.workspaceId ?? null,
)

const selectedPopoverWorkspace = computed<ProjectWorkspace | null>(() => {
  const target = popoverWorkspaceTarget.value
  if (!target) return null
  return (
    workspaceTargetProject(target)?.workspaces.find(
      (workspace) => workspace.id === target.workspaceId,
    ) ?? null
  )
})

interface PopoverBranchRow {
  step: string
  nextStep: string
  status: ProjectStepStatus
  label: string
  canCreateWorkspace: boolean
  verilogPath: string | null
  defPath: string | null
}

function branchStepStatus(state: string): ProjectStepStatus {
  switch (state.trim().toLowerCase()) {
    case 'success':
      return 'success'
    case 'warning':
      return 'warning'
    case 'reused':
      return 'reused'
    case 'skipped':
      return 'skipped'
    case 'ongoing':
    case 'running':
      return 'running'
    case 'failed':
    case 'invalid':
    case 'incomplete':
      return 'failed'
    default:
      return 'unstart'
  }
}

function branchStepLabel(status: ProjectStepStatus): string {
  const map: Record<ProjectStepStatus, string> = {
    success: 'S',
    warning: 'W',
    reused: 'R',
    skipped: '-',
    unstart: 'U',
    running: '...',
    failed: '!',
  }
  return map[status]
}

function workspaceStepOutputKey(projectRoot: string, workspacePath: string): string {
  return normalizePath(projectRoot) + '\u0000' + normalizePath(workspacePath)
}

function selectedPopoverStepOutputKey(): string | null {
  const target = popoverWorkspaceTarget.value
  const project = target ? workspaceTargetProject(target) : null
  const workspace = selectedPopoverWorkspace.value
  if (!project || !workspace) return null
  return workspaceStepOutputKey(project.path, workspace.workspacePath)
}

const popoverBranchRows = computed<{
  status: 'loading' | 'error' | 'ready'
  rows: PopoverBranchRow[]
}>(() => {
  const workspace = selectedPopoverWorkspace.value
  if (!workspace) return { status: 'ready', rows: [] }
  const key = selectedPopoverStepOutputKey()
  if (!key) return { status: 'ready', rows: [] }
  if (workspaceStepOutputsFailed.value[key]) {
    return { status: 'error', rows: [] }
  }
  const result = workspaceStepOutputs.value[key]
  if (!result) return { status: 'loading', rows: [] }
  return {
    status: 'ready',
    rows: result.steps.map((entry, index) => {
      const status = branchStepStatus(entry.state)
      const verilogPath = entry.verilog?.exists ? entry.verilog.path : null
      const defPath = entry.def?.exists ? entry.def.path : null
      const nextStep =
        result.steps
          .slice(index + 1)
          .find((candidate) => !FLOW_START_DISABLED_STEPS.has(candidate.step))?.step ??
        entry.step
      return {
        step: entry.step,
        nextStep,
        status,
        label: branchStepLabel(status),
        canCreateWorkspace: isCompletedStepStatus(status) && Boolean(verilogPath),
        verilogPath,
        defPath,
      }
    }),
  }
})
const pendingDeleteWorkspace = computed<ProjectWorkspace | null>(() => {
  const target = pendingDeleteWorkspaceTarget.value
  if (!target) return null
  return (
    workspaceTargetProject(target)?.workspaces.find(
      (workspace) => workspace.id === target.workspaceId,
    ) ?? null
  )
})
const pendingDeleteWorkspaceIsExternal = computed(() => {
  const workspacePath = normalizePath(pendingDeleteWorkspace.value?.workspacePath ?? '')
  const projectRoot = normalizePath(selectedProject.value.path)
  return Boolean(
    workspacePath &&
    projectRoot &&
    workspacePath !== projectRoot &&
    !workspacePath.startsWith(`${projectRoot}/`),
  )
})

const projectManifestPreview = computed(() => {
  const root = normalizePath(projectRootDraft.value.directory.trim())
  if (!root) return '<project_root>/project.json'
  return `${root}/project.json`
})
const selectedProjectMpcCandidate = computed<ProjectManifestMpcCandidate | null>(() => {
  return (
    projectMpcs.value.find((mpc) => mpc.resource_id === projectRootDraft.value.mpcId) ??
    null
  )
})
const selectedProjectMpcDesign = computed<MpcSpecDesign | null>(() => {
  return (
    projectMpcDesigns.value.find(
      (design) => design.index === selectedProjectMpcDesignIndex.value,
    ) ?? null
  )
})
const selectedProjectMpc = computed<ProjectManifestMpc | null>(() => {
  if (projectRootDraft.value.projectType !== 'backend') return null
  const candidate = selectedProjectMpcCandidate.value
  const design = selectedProjectMpcDesign.value
  return candidate && design ? createProjectManifestMpcSnapshot(candidate, design) : null
})

let activeProjectKey: string | null = null
let pendingProjectWorkspaceTarget: WorkspaceTarget | null = null
let projectManifestRefreshQueue = Promise.resolve()
let projectMpcLoadGeneration = 0
let projectMpcSpecLoadGeneration = 0
let selectedProjectSummaryLoadGeneration = 0

watch(
  () => projectRootDraft.value.mpcId,
  (resourceId) => {
    void loadProjectMpcSpec(resourceId)
  },
)

watch(
  selectedProject,
  (project) => {
    const requestedWorkspaceId =
      pendingProjectWorkspaceTarget?.projectId === project.id
        ? pendingProjectWorkspaceTarget.workspaceId
        : undefined
    pendingProjectWorkspaceTarget = null
    const update = resolveProjectSelectionUpdate(
      activeProjectKey,
      project,
      selectedWorkspaceId.value,
      requestedWorkspaceId,
    )
    activeProjectKey = update.nextProjectKey

    if (update.mode === 'reset' && update.selection) {
      selectedWorkspaceId.value = update.selection.selectedWorkspaceId
      selectedStep.value = update.selection.selectedStep
      selectedIssueMetric.value = null
      hasOpenedStepAnalysis.value = false
      popoverWorkspaceTarget.value = null
      branchDraft.value = null
      return
    }

    if (update.mode === 'reconcile-workspace') {
      selectedWorkspaceId.value = update.nextWorkspaceId ?? ''
    }
  },
  { immediate: true },
)

watch(selectedProjectId, () => {
  void loadSelectedProjectWorkspaceData()
})

watch(projectSources, () => {
  void refreshProjectManifests()
})

function selectProject(projectId: string, requestedWorkspaceId?: string) {
  if (
    selectedProjectId.value !== projectId &&
    projectSourcesPanel.value?.canDiscard?.() === false
  )
    return
  pendingProjectWorkspaceTarget = requestedWorkspaceId
    ? { projectId, workspaceId: requestedWorkspaceId }
    : null
  selectedProjectId.value = projectId
  expandProjectWorkspaceList(projectId)
  branchDraft.value = null
  popoverWorkspaceTarget.value = null
  closeRowActionMenus()
}

function workspacePreviewShowsAll(projectId: string): boolean {
  return searchShowsAll.value || workspacePreviewProjectIds.value.has(projectId)
}

function visibleProjectWorkspaces(project: ProjectManagementProject): ProjectWorkspace[] {
  const query = searchQuery.value.trim().toLowerCase()
  const matches = query
    ? project.workspaces.filter((workspace) =>
        workspaceMatchesSearch(workspace, query, project.path),
      )
    : []
  return previewList(matches.length ? matches : project.workspaces, {
    limit: WORKSPACE_PREVIEW_LIMIT,
    showAll: workspacePreviewShowsAll(project.id),
    selectedId:
      project.id === selectedProjectId.value ? selectedWorkspaceId.value || null : null,
    getId: (workspace) => workspace.id,
  })
}

function workspaceListCanToggle(project: ProjectManagementProject): boolean {
  return !searchShowsAll.value && project.workspaces.length > WORKSPACE_PREVIEW_LIMIT
}

function toggleWorkspacePreview(projectId: string): void {
  const expanded = new Set(workspacePreviewProjectIds.value)
  if (expanded.has(projectId)) {
    expanded.delete(projectId)
  } else {
    expanded.add(projectId)
  }
  workspacePreviewProjectIds.value = expanded
}

function projectWorkspaceListExpanded(projectId: string): boolean {
  return expandedProjectIds.value.has(projectId)
}

function projectWorkspaceListId(projectId: string): string {
  return `project-workspaces-${projectId.replace(/[^a-zA-Z0-9_-]/g, '-')}`
}

function expandProjectWorkspaceList(projectId: string): void {
  if (expandedProjectIds.value.has(projectId)) return
  expandedProjectIds.value = new Set(expandedProjectIds.value).add(projectId)
}

function toggleProjectWorkspaceList(projectId: string): void {
  const expanded = new Set(expandedProjectIds.value)
  if (expanded.has(projectId)) {
    expanded.delete(projectId)
    popoverWorkspaceTarget.value = null
    branchDraft.value = null
    closeRowActionMenus()
  } else {
    expanded.add(projectId)
  }
  expandedProjectIds.value = expanded
}

function writeFailureDetail(fileName: string, error: unknown): string {
  const reason = error instanceof Error && error.message ? ` ${error.message}` : ''
  return `${fileName} could not be updated. Check project path access, then retry.${reason}`
}

function selectWorkspace(projectId: string, workspaceId: string) {
  if (selectedProjectId.value !== projectId) selectProject(projectId, workspaceId)
  if (selectedProjectId.value !== projectId) return
  selectedWorkspaceId.value = workspaceId
  selectedIssueMetric.value = null
  branchDraft.value = null
  closeRowActionMenus()
}

function selectSelectedProjectWorkspace(workspaceId: string) {
  selectWorkspace(selectedProject.value.id, workspaceId)
}

async function applyRouteProjectFocus(): Promise<boolean> {
  const projectRoot = normalizePath(queryString(route.query.projectRoot))
  if (routeProject.value && normalizePath(routeProject.value.path) !== projectRoot) {
    routeProject.value = undefined
  }
  if (
    projectRoot &&
    !projectSources.value.some(({ path }) => normalizePath(path) === projectRoot)
  ) {
    const requestRoute = route.fullPath
    const manifest = await readProjectManagementManifest(projectRoot).catch(() => null)
    if (route.fullPath !== requestRoute) return false
    if (manifest) {
      routeProject.value = projectFromManifest(manifest, projectRoot)
      projectManifests.value = {
        ...projectManifests.value,
        [routeProject.value.path]: manifest,
      }
    }
  }
  const focus = resolveProjectManagementRouteFocus({
    projectRoot: queryString(route.query.projectRoot),
    workspaceId: queryString(route.query.workspaceId) || hubRoute.value.returnId,
    workspacePath: queryString(route.query.workspacePath) || hubRoute.value.returnPath,
    projects: projectCards.value.map((project) => ({
      id: project.model.id,
      path: project.model.path,
      workspaces: project.model.workspaces.map((workspace) => ({
        id: workspace.id,
        path: workspace.workspacePath,
      })),
    })),
  })
  if (!focus) return false

  if (focus.workspaceId) {
    selectWorkspace(focus.projectId, focus.workspaceId)
  } else {
    selectProject(focus.projectId)
  }
  await nextTick()
  if (focus.workspaceId) {
    document
      .querySelector(
        `[data-project-id="${cssEscape(focus.projectId)}"][data-workspace-id="${cssEscape(focus.workspaceId)}"]`,
      )
      ?.scrollIntoView({ block: 'nearest' })
  }
  return true
}

function queryString(value: unknown): string {
  if (Array.isArray(value)) return typeof value[0] === 'string' ? value[0] : ''
  return typeof value === 'string' ? value : ''
}

function cssEscape(value: string): string {
  if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') {
    return CSS.escape(value)
  }
  return value.replace(/["\\]/g, '\\$&')
}

function selectStep(step: string) {
  selectedStep.value = step
  selectedIssueMetric.value = null
  hasOpenedStepAnalysis.value = true
  branchDraft.value = null
  closeRowActionMenus()
}

function selectIssueMetric(metric: string | null) {
  selectedIssueMetric.value = metric
}

function openStepAnalysis() {
  selectedAnalysisTab.value = 'step'
  if (!hasOpenedStepAnalysis.value) {
    selectedStep.value = selectedProject.value.flowSteps[0] ?? 'Synth'
    hasOpenedStepAnalysis.value = true
  }
}

function handleAnalysisTabSelection(tab: 'dashboard' | 'step') {
  if (tab === 'step') {
    openStepAnalysis()
    return
  }
  selectedAnalysisTab.value = tab
}

async function setQorBaseline(payload: { workspaceId: string }) {
  const project = selectedProject.value
  if (!project.path) return

  try {
    const updated = await mutateProjectManifest(project.path, {
      type: 'select-qor-baseline',
      workspaceId: payload.workspaceId,
      reason: 'Selected from Dashboard QoR Overview',
    })
    await applyProjectManifestForProject(updated, project.path)
    selectedWorkspaceId.value = payload.workspaceId
    showToast({
      severity: 'success',
      summary: 'QoR baseline updated',
      detail: `${payload.workspaceId} is now the project QoR baseline.`,
    })
  } catch (error) {
    console.warn('Failed to update QoR baseline.', error)
    showToast({
      severity: 'warn',
      summary: 'QoR baseline not updated',
      detail: writeFailureDetail('project.json', error),
    })
  }
}

const workspaceStepOutputLoadGeneration: Record<string, number> = {}

function readWorkspaceStepOutputsWithAccess(
  projectRoot: string,
  workspacePath: string,
): Promise<EccWorkspaceStepOutputsResult> {
  const request = workspaceStepOutputRequestQueue.then(async () => {
    const desktopApi = getDesktopApi()
    const normalizedProjectRoot = normalizePath(projectRoot)
    const normalizedWorkspacePath = normalizePath(workspacePath)

    await desktopApi.workspace.registerProjectRoot(normalizedWorkspacePath)
    await desktopApi.workspace.registerProjectReadRoot(normalizedProjectRoot)
    try {
      return await readWorkspaceStepOutputsApi(normalizedWorkspacePath)
    } catch (runtimeError) {
      let snapshotText: string | null
      try {
        snapshotText = await readOptionalProjectTextFile(
          'home/engineering-snapshot.json',
          { projectPath: normalizedWorkspacePath },
        )
      } catch {
        throw runtimeError
      }
      if (!snapshotText) throw runtimeError
      try {
        const snapshot = JSON.parse(snapshotText) as Record<string, unknown>
        const stepOutputs = snapshot.stepOutputs
        if (
          !stepOutputs ||
          typeof stepOutputs !== 'object' ||
          Array.isArray(stepOutputs) ||
          !Array.isArray((stepOutputs as Record<string, unknown>).steps)
        ) {
          throw runtimeError
        }
        return stepOutputs as EccWorkspaceStepOutputsResult
      } catch {
        throw runtimeError
      }
    }
  })

  workspaceStepOutputRequestQueue = request.then(
    () => undefined,
    () => undefined,
  )
  return request
}

async function loadWorkspaceStepOutputs(
  projectId: string,
  workspaceId: string,
  force = false,
) {
  const project = projectCards.value.find(
    (candidate) => candidate.model.id === projectId,
  )?.model
  if (!project) return
  const workspace = project.workspaces.find((candidate) => candidate.id === workspaceId)
  if (!workspace) return
  const key = workspaceStepOutputKey(project.path, workspace.workspacePath)
  if (
    !force &&
    (workspaceStepOutputs.value[key] || workspaceStepOutputsFailed.value[key])
  ) {
    return
  }
  const generation = (workspaceStepOutputLoadGeneration[key] ?? 0) + 1
  workspaceStepOutputLoadGeneration[key] = generation
  if (force) {
    const nextFailures = { ...workspaceStepOutputsFailed.value }
    delete nextFailures[key]
    workspaceStepOutputsFailed.value = nextFailures
  }
  try {
    const result = await readWorkspaceStepOutputsWithAccess(
      project.path,
      workspace.workspacePath,
    )
    if (workspaceStepOutputLoadGeneration[key] !== generation) return
    workspaceStepOutputs.value = { ...workspaceStepOutputs.value, [key]: result }
  } catch (error) {
    console.warn('Failed to load workspace step outputs.', error)
    if (workspaceStepOutputLoadGeneration[key] !== generation) return
    workspaceStepOutputsFailed.value = {
      ...workspaceStepOutputsFailed.value,
      [key]: true,
    }
  }
}

function retryWorkspaceStepOutputs() {
  const target = popoverWorkspaceTarget.value
  if (!target) return
  void loadWorkspaceStepOutputs(target.projectId, target.workspaceId, true)
}

function toggleWorkspaceFlowPopover(projectId: string, workspaceId: string) {
  const wasOpen = workspaceTargetMatches(
    popoverWorkspaceTarget.value,
    projectId,
    workspaceId,
  )
  selectWorkspace(projectId, workspaceId)
  selectedWorkspaceId.value = workspaceId
  branchDraft.value = null
  closeRowActionMenus()
  popoverWorkspaceTarget.value = wasOpen ? null : { projectId, workspaceId }
  if (popoverWorkspaceTarget.value) {
    void loadWorkspaceStepOutputs(projectId, workspaceId, true)
  }
  void nextTick(updateWorkspaceFlowPopoverPosition)
}

function closeWorkspaceFlowPopover() {
  popoverWorkspaceTarget.value = null
  workspacePopoverStyle.value = {}
}

function updateWorkspaceFlowPopoverPosition() {
  if (showNewProjectDialog.value || showProjectMpcSelection.value) return
  const target = popoverWorkspaceTarget.value
  if (!target) return
  const trigger = document.querySelector<HTMLElement>(
    `[data-project-id="${cssEscape(target.projectId)}"][data-workspace-id="${cssEscape(target.workspaceId)}"]`,
  )
  if (!trigger) return
  const rect = trigger.getBoundingClientRect()
  const placement = workspacePopoverPlacementClass(target.projectId, target.workspaceId)
  workspacePopoverStyle.value = {
    left: `${rect.right + 14}px`,
    top: `${Math.max(12, placement ? rect.bottom : rect.top - 44)}px`,
  }
}

function toggleProjectActionMenu(projectId: string, event: MouseEvent) {
  const wasOpen = projectActionMenuId.value === projectId
  projectActionMenuId.value = wasOpen ? null : projectId
  workspaceActionMenuTarget.value = null
  closeWorkspaceFlowPopover()
  rowActionMenuPlacement.value = wasOpen ? 'below' : rowActionMenuPlacementFor(event)
}

function toggleWorkspaceActionMenu(
  projectId: string,
  workspaceId: string,
  event: MouseEvent,
) {
  const wasOpen = workspaceTargetMatches(
    workspaceActionMenuTarget.value,
    projectId,
    workspaceId,
  )
  selectWorkspace(projectId, workspaceId)
  workspaceActionMenuTarget.value = wasOpen ? null : { projectId, workspaceId }
  projectActionMenuId.value = null
  closeWorkspaceFlowPopover()
  rowActionMenuPlacement.value = wasOpen ? 'below' : rowActionMenuPlacementFor(event)
}

function closeRowActionMenus() {
  projectActionMenuId.value = null
  workspaceActionMenuTarget.value = null
  rowActionMenuPlacement.value = 'below'
}

function rowActionMenuPlacementFor(event: MouseEvent): 'above' | 'below' {
  const trigger = event.currentTarget
  if (!(trigger instanceof HTMLElement)) return 'below'
  const scrollContainer = trigger.closest<HTMLElement>('.project-list')
  const triggerRect = trigger.getBoundingClientRect()
  const containerRect = scrollContainer?.getBoundingClientRect()
  const topBoundary = Math.max(containerRect?.top ?? 0, 0)
  const bottomBoundary = Math.min(
    containerRect?.bottom ?? window.innerHeight,
    window.innerHeight,
  )
  // shortcut: 112px covers the current menus; measure dynamically if more actions are added.
  const estimatedHeight = 112

  if (triggerRect.bottom + 6 + estimatedHeight <= bottomBoundary) return 'below'
  if (triggerRect.top - 6 - estimatedHeight >= topBoundary) return 'above'
  return 'below'
}

function modalElement(modal: ModalId): HTMLElement | null {
  return {
    'new-project': newProjectDialog.value,
    'project-mpc-selection': projectMpcSelectionDialog.value,
    'workspace-draft': workspaceDraftDialog.value,
    'delete-workspace': deleteWorkspaceDialog.value,
    'delete-project': deleteProjectDialog.value,
  }[modal]
}

function modalFocusableElements(dialog: HTMLElement): HTMLElement[] {
  return Array.from(
    dialog.querySelectorAll<HTMLElement>(
      'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
    ),
  ).filter((element) => !element.hasAttribute('hidden'))
}

function focusInitialModalElement(modal: ModalId) {
  const dialog = modalElement(modal)
  if (!dialog) return
  const initial = dialog.querySelector<HTMLElement>('[data-dialog-initial-focus]')
  ;(initial ?? modalFocusableElements(dialog)[0])?.focus()
}

function handleModalKeydown(event: KeyboardEvent, modal: ModalId) {
  if (event.key === 'Escape') {
    event.preventDefault()
    event.stopPropagation()
    closeModal(modal)
    return
  }
  if (event.key !== 'Tab') return

  const dialog = modalElement(modal)
  if (!dialog) return
  const focusable = modalFocusableElements(dialog)
  if (focusable.length === 0) {
    event.preventDefault()
    return
  }

  const first = focusable[0]
  const last = focusable[focusable.length - 1]
  if (event.shiftKey && document.activeElement === first) {
    event.preventDefault()
    last.focus()
  } else if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault()
    first.focus()
  }
}

function closeModal(modal: ModalId) {
  if (modal === 'new-project') closeNewProjectDialog()
  if (modal === 'project-mpc-selection') cancelProjectMpcSelection()
  if (modal === 'workspace-draft') closeWorkspaceDraftDialog()
  if (modal === 'delete-workspace') closeDeleteWorkspaceDialog()
  if (modal === 'delete-project') closeDeleteProjectDialog()
}

function handleWorkspacePopoverPointerDown(event: PointerEvent) {
  if (
    !popoverWorkspaceId.value &&
    !projectActionMenuId.value &&
    !workspaceActionMenuId.value
  )
    return
  const target = event.target
  if (!(target instanceof Element)) {
    closeWorkspaceFlowPopover()
    closeRowActionMenus()
    return
  }
  if (target.closest('.workspace-flow-popover')) return
  if (target.closest('.workspace-flow-trigger')) return
  if (target.closest('.row-action-menu')) return
  if (target.closest('.row-action-menu-trigger')) return
  closeWorkspaceFlowPopover()
  closeRowActionMenus()
}

function handleWorkspacePopoverKeydown(event: KeyboardEvent) {
  if (event.key !== 'Escape') return
  if (popoverWorkspaceId.value) closeWorkspaceFlowPopover()
  if (projectActionMenuId.value || workspaceActionMenuId.value) closeRowActionMenus()
}

async function startWorkspaceFromPopoverStep(workspaceId: string, row: PopoverBranchRow) {
  const target = popoverWorkspaceTarget.value
  const project = target ? workspaceTargetProject(target) : null
  const workspace = project?.workspaces.find((candidate) => candidate.id === workspaceId)
  if (
    !target ||
    !project ||
    !workspace ||
    target.projectId !== selectedProject.value.id ||
    target.workspaceId !== workspaceId
  ) {
    return
  }
  const targetWorkspaceId = await nextAvailableWorkspaceId(selectedProject.value)
  if (!targetWorkspaceId) return
  const key = workspaceStepOutputKey(project.path, workspace.workspacePath)
  const result = workspaceStepOutputs.value[key]
  const resultDirectory = result ? normalizePath(result.directory) : ''
  if (
    !result ||
    (resultDirectory !== '.' &&
      resultDirectory !== normalizePath(workspace.workspacePath))
  ) {
    showToast({
      severity: 'warn',
      summary: 'Workspace output changed',
      detail: 'Reload the workspace step outputs before creating a branch.',
    })
    return
  }
  branchDraft.value = createWorkspaceBranchDraft(
    project,
    workspaceId,
    {
      step: row.step,
      nextStep: row.nextStep,
      verilogPath: row.verilogPath,
      defPath: row.defPath,
      sdcPath: result?.sdc?.exists ? result.sdc.path : null,
    },
    targetWorkspaceId,
  )
  closeWorkspaceFlowPopover()
}

function closeWorkspaceDraftDialog() {
  branchDraft.value = null
}

async function continueWorkspaceDraft() {
  if (!branchDraft.value) return
  const draft = branchDraft.value
  requestWorkspaceWizard({
    initialConfig: buildWorkspaceBranchWizardRequest(
      selectedProject.value,
      draft,
      `Created from ${draft.sourceWorkspaceId} ${draft.step} output`,
    ),
  })
  closeWorkspaceDraftDialog()
}

async function returnToWorkspace() {
  if (returningToWorkspace.value || projectSourcesPanel.value?.canDiscard?.() === false)
    return
  const { projectRoot, returnPath, returnId } = hubRoute.value
  const project = projectCards.value.find(({ model }) =>
    projectRoot
      ? normalizePath(model.path) === normalizePath(projectRoot)
      : model.workspaces.some(({ workspacePath, id }) =>
          returnPath
            ? normalizePath(workspacePath) === normalizePath(returnPath)
            : id === returnId,
        ),
  )?.model
  const workspace = project?.workspaces.find(({ workspacePath, id }) =>
    returnPath
      ? normalizePath(workspacePath) === normalizePath(returnPath)
      : id === returnId,
  )
  if (!workspace && !returnPath) {
    reportHubError(new Error(hubT('workspaceUnavailable')))
    return
  }
  returningToWorkspace.value = true
  try {
    await openWorkspace(
      project,
      workspace ?? {
        id: returnId || basenamePath(returnPath),
        workspacePath: returnPath,
      },
      true,
    )
  } catch (error) {
    reportHubError(error)
  } finally {
    returningToWorkspace.value = false
  }
}

async function openWorkspace(
  project: ProjectManagementProject | undefined,
  workspace: Pick<ProjectWorkspace, 'id' | 'workspacePath'>,
  returning = false,
) {
  closeRowActionMenus()
  const originFullPath = normalizeProjectManagementLocation(route.fullPath)
  const originWorkspacePath = currentProject.value?.path
  const alreadyOpen =
    returning &&
    normalizePath(originWorkspacePath ?? '') === normalizePath(workspace.workspacePath)
  const success =
    alreadyOpen ||
    (await openProject(
      {
        id: workspace.workspacePath,
        name: project ? `${project.name}/${workspace.id}` : workspace.id,
        path: workspace.workspacePath,
        lastOpened: new Date(),
      },
      {
        designTool: project?.projectType,
        projectContext: project
          ? {
              projectRoot: project.path,
              projectName: project.name,
            }
          : undefined,
        shouldActivate: () =>
          normalizeProjectManagementLocation(route.fullPath) === originFullPath &&
          normalizePath(currentProject.value?.path ?? '') ===
            normalizePath(originWorkspacePath ?? ''),
      },
    ))
  if (success) {
    if (normalizeProjectManagementLocation(route.fullPath) === originFullPath) {
      const savedRoute = returning ? consumeWorkspaceManagementReturnRoute() : null
      const savedQuery =
        savedRoute && typeof savedRoute === 'object' && 'query' in savedRoute
          ? savedRoute.query
          : undefined
      const query = project
        ? workspaceRouteQuery(project, workspace.workspacePath, workspace.id)
        : {}
      await router.push({
        path: '/workspace/home',
        query:
          alreadyOpen &&
          savedQuery?.workspaceId === workspace.id &&
          savedQuery?.projectRoot === project?.path
            ? { ...savedQuery, ...query }
            : query,
      })
    } else {
      showToast({
        severity: 'info',
        summary: 'Workspace ready',
        detail: `${workspace.id} is available in Recent Workspaces.`,
        life: 5000,
      })
    }
  } else {
    showToast({
      severity: 'warn',
      summary: 'Workspace not opened',
      detail: `${workspace.workspacePath} is not available yet.`,
    })
    if (!returning && route.fullPath === originFullPath) {
      const returnRoute = consumeWorkspaceManagementReturnRoute() ?? '/workspace/home'
      await router.replace(returnRoute)
    }
  }
}

function refreshProjectManifests(): Promise<void> {
  const refresh = projectManifestRefreshQueue.then(
    refreshProjectManifestsNow,
    refreshProjectManifestsNow,
  )
  projectManifestRefreshQueue = refresh.then(
    () => undefined,
    () => undefined,
  )
  return refresh
}

async function refreshProjectManifestsNow() {
  const loadedEntries = await mapWithConcurrency(
    projectSources.value,
    PROJECT_MANIFEST_READ_CONCURRENCY,
    async (project): Promise<readonly [string, ProjectManifest] | null> => {
      try {
        const manifest = await readProjectManagementManifest(project.path)
        return manifest ? [project.path, manifest] : null
      } catch (error) {
        console.warn(`Failed to load project manifest: ${project.path}`, error)
        return null
      }
    },
  )
  const entries = loadedEntries.flatMap((entry) => (entry ? [entry] : []))

  projectManifests.value = Object.fromEntries(
    entries.map(([path, manifest]) => [path, manifest]),
  )
  workspaceFlowStates.value = Object.fromEntries(
    entries.map(([path]) => [path, workspaceFlowStates.value[path] ?? {}]),
  )
  void loadSelectedProjectWorkspaceData()
}

async function checkProjectRegistration(projectRoot: string) {
  closeRowActionMenus()
  try {
    await projectConsistency.check(projectRoot)
    showToast({
      severity: 'info',
      summary: 'Project checked',
      detail: 'The project consistency report has been refreshed.',
      life: 3000,
    })
  } catch (error) {
    showToast({
      severity: 'warn',
      summary: 'Project check failed',
      detail: error instanceof Error ? error.message : String(error),
      life: 5000,
    })
  }
}

async function handleProjectConsistencyRepaired(projectRoot: string) {
  // Repair rewrites project.json through ECC; reload it through the same
  // manifest-apply path project mutations use so the display matches the
  // directory facts again.
  try {
    const manifest = await readProjectManagementManifest(projectRoot)
    if (manifest) {
      await applyProjectManifestForProject(manifest, projectRoot)
      return
    }
  } catch (error) {
    console.warn(`Failed to reload the repaired project manifest: ${projectRoot}`, error)
  }
  await refreshProjectManifests()
}

async function loadSelectedProjectWorkspaceData() {
  const project = selectedProject.value
  const manifest = projectManifests.value[project.path]
  if (!project.path || !manifest || selectedProjectId.value !== project.id) return

  const projectId = project.id
  const loadGeneration = ++selectedProjectSummaryLoadGeneration
  try {
    if (manifest.project_type === 'frontend') {
      comparisonProjectRoot.value = null
      const data = await readFrontendProjectWorkspaceData(project.path, manifest)
      if (
        selectedProjectSummaryLoadGeneration !== loadGeneration ||
        selectedProjectId.value !== projectId ||
        projectManifests.value[project.path] !== manifest
      )
        return
      frontendWorkspaceData.value = {
        ...frontendWorkspaceData.value,
        [project.path]: data,
      }
      workspaceFlowStates.value = {
        ...workspaceFlowStates.value,
        [project.path]: data.flowStates,
      }
      return
    }
    comparisonProjectRoot.value = project.path
    await projectComparisonSession.selectProject(project.path)
    if (
      selectedProjectSummaryLoadGeneration !== loadGeneration ||
      selectedProjectId.value !== projectId ||
      projectManifests.value[project.path] !== manifest
    ) {
      return
    }
    const comparison = projectComparisonSession.projection.data
    if (
      comparison &&
      (comparison.workspaceSnapshots.status === 'ready' ||
        comparison.workspaceSnapshots.status === 'partial')
    ) {
      workspaceFlowStates.value = {
        ...workspaceFlowStates.value,
        [project.path]: comparison.workspaceSnapshots.data.flowStates,
      }
    }
  } catch (error) {
    if (
      selectedProjectSummaryLoadGeneration === loadGeneration &&
      selectedProjectId.value === projectId
    ) {
      console.warn(
        `Failed to load selected project workspace summaries: ${project.path}`,
        error,
      )
    }
  }
}

async function importProject() {
  try {
    const desktopApi = getDesktopApi()
    const directory = await desktopApi.dialog.pickDirectory({
      title: 'Select Project Folder',
    })
    if (!directory) return

    await desktopApi.workspace.registerProjectRoot(directory)
    const project = await loadProjectFromRoot(directory)
    const manifest = await readProjectManifest(project.path)
    projectHistory.value = await rememberProjectHistoryEntry(project)
    backgroundOperations.rememberProject(project.path)
    optimizationEpisodes.rememberProject(project.path)
    projectManifests.value = {
      ...projectManifests.value,
      [project.path]: manifest,
    }
    const wasSelected = selectedProjectId.value === project.id
    selectProject(project.id)
    if (wasSelected) void loadSelectedProjectWorkspaceData()
  } catch (error) {
    console.warn('Failed to import project root.', error)
    showToast({
      severity: 'warn',
      summary: 'Project not imported',
      detail: 'Select a folder that contains a valid project.json.',
    })
  }
}

async function importWorkspaceIntoProject(project: ProjectManagementProject) {
  closeRowActionMenus()
  if (!project.path) return
  try {
    const projectRoot = project.path
    const result = await importProjectManagementWorkspace(projectRoot)
    if (result.status === 'cancelled') return
    if (result.status === 'failed') {
      throw new Error(`${result.code}: ${result.message}`)
    }
    await applyProjectManifestForProject(result.manifest, projectRoot)
    selectedProjectId.value = project.id
    selectedWorkspaceId.value = result.workspaceId
    showToast(
      result.status === 'already_registered'
        ? {
            severity: 'info',
            summary: 'Workspace already registered',
            detail: `${result.workspaceId} is already part of this project.`,
          }
        : {
            severity: 'success',
            summary: 'Workspace imported',
            detail: `${result.workspaceId} was imported into this project.`,
          },
    )
  } catch (error) {
    console.warn('Failed to import workspace into project.', error)
    showToast({
      severity: 'warn',
      summary: 'Workspace not imported',
      detail: writeFailureDetail('project.json', error),
    })
  }
}

async function createWorkspaceForProject(
  project: ProjectManagementProject,
  verificationSource?: ProjectWorkspace,
) {
  closeRowActionMenus()
  if (!project.path) return
  const workspaceId = await nextAvailableWorkspaceId(project)
  if (!workspaceId) return
  if (verificationSource && selectedProject.value.path !== project.path) return
  requestWorkspaceWizard({
    initialConfig: {
      directory: joinProjectPath(project.path, workspaceId),
      designTool: project.projectType,
      lockWorkspaceDirectory: true,
      managedWorkspaceRoot: project.path,
      parameters: {
        ...(verificationSource
          ? workspaceParameters(hubManifest.value, verificationSource.id)
          : {}),
        design: project.designName,
        description: verificationSource
          ? `Verify updated project sources against ${verificationSource.id}`
          : 'Created from Project Management',
      },
      project_context: {
        mode: 'select',
        project_name: project.name,
        project_root: project.path,
        project_json_path: joinProjectPath(project.path, 'project.json'),
        project_id: project.id,
      },
    },
  })
}

function requestDeleteWorkspace(projectId: string, workspaceId: string) {
  closeRowActionMenus()
  const project = workspaceTargetProject({ projectId, workspaceId })
  if (project && hub.isPinned(project.path, workspaceId)) return
  pendingDeleteWorkspaceTarget.value = { projectId, workspaceId }
  keepWorkspaceDataOnDelete.value = true
  deleteWorkspaceError.value = ''
}

function closeDeleteWorkspaceDialog() {
  pendingDeleteWorkspaceTarget.value = null
  keepWorkspaceDataOnDelete.value = true
  deleteWorkspaceError.value = ''
}

async function confirmDeleteWorkspace() {
  const target = pendingDeleteWorkspaceTarget.value
  deleteWorkspaceError.value = ''
  const deleted = await deleteWorkspace(target, {
    keepWorkspaceData:
      pendingDeleteWorkspaceIsExternal.value || keepWorkspaceDataOnDelete.value,
  })
  if (deleted) closeDeleteWorkspaceDialog()
}

function requestDeleteProject(project: Project) {
  closeRowActionMenus()
  pendingDeleteProject.value = project
}

function closeDeleteProjectDialog() {
  pendingDeleteProject.value = null
}

async function confirmDeleteProject() {
  if (!pendingDeleteProject.value) return
  await removeProjectFromHistory(pendingDeleteProject.value)
  closeDeleteProjectDialog()
}

async function deleteWorkspace(
  target: WorkspaceTarget | null,
  options: { keepWorkspaceData?: boolean } = {},
): Promise<boolean> {
  const project = target ? workspaceTargetProject(target) : null
  if (!target || !project?.path) return false
  if (hub.isPinned(project.path, target.workspaceId)) {
    deleteWorkspaceError.value = hubT('unlock')
    return false
  }
  try {
    const updated = await mutateProjectManifest(project.path, {
      type: 'delete-workspace',
      workspaceId: target.workspaceId,
      deleteDirectory: !options.keepWorkspaceData,
    })

    try {
      await applyProjectManifestForProject(updated, project.path)
    } catch (error) {
      console.warn(
        'Workspace deletion succeeded but project cache refresh failed.',
        error,
      )
    }

    if (selectedProjectId.value === project.id) {
      if (
        selectedWorkspaceId.value === target.workspaceId ||
        !updated.workspaces.some(
          (workspace) => workspace.workspace_id === selectedWorkspaceId.value,
        )
      ) {
        selectedWorkspaceId.value = updated.workspaces[0]?.workspace_id ?? ''
      }
      branchDraft.value = null
    }
    return true
  } catch (error) {
    console.warn('Failed to delete selected workspace.', error)
    deleteWorkspaceError.value = writeFailureDetail('project.json', error)
    showToast({
      severity: 'warn',
      summary: 'Workspace not deleted',
      detail: deleteWorkspaceError.value,
    })
    return false
  }
}

async function nextAvailableWorkspaceId(
  project: ProjectManagementProject,
): Promise<string | null> {
  try {
    const occupiedWorkspaceIds = await listProjectManagementEntries(project.path)
    return nextWorkspaceId(project, occupiedWorkspaceIds)
  } catch (error) {
    console.warn('Failed to inspect existing workspace directories.', error)
    showToast({
      severity: 'warn',
      summary: 'Workspace not created',
      detail: 'The project directory could not be inspected safely.',
    })
    return null
  }
}

async function removeProjectFromHistory(project: Project) {
  projectHistory.value = await removeProjectHistoryEntry(project.path)
  backgroundOperations.forgetProject(project.path)
  optimizationEpisodes.forgetProject(project.path)
  const nextManifests = { ...projectManifests.value }
  delete nextManifests[project.path]
  projectManifests.value = nextManifests
  const nextWorkspaceFlowStates = { ...workspaceFlowStates.value }
  delete nextWorkspaceFlowStates[project.path]
  workspaceFlowStates.value = nextWorkspaceFlowStates
  if (selectedProjectId.value === project.id) {
    const nextProjectId = projectCards.value[0]?.model.id
    if (nextProjectId) {
      selectProject(nextProjectId)
    } else {
      selectedProjectId.value = null
    }
  }
}

function openNewProjectDialog() {
  closeRowActionMenus()
  projectRootError.value = ''
  projectRootDraft.value = {
    name: '',
    designName: '',
    directory: '',
    projectType: 'backend',
    mpcId: '',
  }
  projectRtlSelection.value = { verilog: [], filelist: '' }
  projectMpcs.value = []
  projectMpcLoadError.value = ''
  showProjectMpcSelection.value = false
  projectMpcSelectionError.value = ''
  projectMpcSelectionBeforeOpen.value = null
  resetProjectMpcSpec()
  showNewProjectDialog.value = true
  void loadProjectMpcs(++projectMpcLoadGeneration)
}

function closeNewProjectDialog() {
  projectMpcLoadGeneration += 1
  projectMpcSpecLoadGeneration += 1
  showNewProjectDialog.value = false
  showProjectMpcSelection.value = false
  projectMpcSelectionBeforeOpen.value = null
  projectMpcSelectionError.value = ''
  projectRootError.value = ''
  resetProjectMpcSpec()
}

function openProjectMpcSelection() {
  projectRootError.value = ''
  projectMpcSelectionError.value = ''
  projectMpcSelectionBeforeOpen.value = {
    resourceId: projectRootDraft.value.mpcId,
    designIndex: selectedProjectMpcDesignIndex.value,
  }
  showProjectMpcSelection.value = true
}

function selectProjectMpcCandidate(resourceId: string) {
  projectMpcSelectionError.value = ''
  if (projectRootDraft.value.mpcId === resourceId) return
  projectRootDraft.value.mpcId = resourceId
}

function clearProjectMpcSelection() {
  projectRootDraft.value.mpcId = ''
  resetProjectMpcSpec()
}

function confirmProjectMpcSelection() {
  if (isLoadingProjectMpcSpec.value || !selectedProjectMpc.value) {
    projectMpcSelectionError.value =
      projectMpcSpecError.value || 'Select a valid MPC design before continuing.'
    return
  }
  showProjectMpcSelection.value = false
  projectMpcSelectionBeforeOpen.value = null
}

function cancelProjectMpcSelection() {
  const previous = projectMpcSelectionBeforeOpen.value
  showProjectMpcSelection.value = false
  projectMpcSelectionBeforeOpen.value = null
  projectMpcSelectionError.value = ''
  if (!previous) return
  if (projectRootDraft.value.mpcId === previous.resourceId) {
    if (selectedProjectMpcDesignIndex.value !== previous.designIndex) {
      selectedProjectMpcDesignIndex.value = previous.designIndex
    }
    return
  }
  projectRootDraft.value.mpcId = previous.resourceId
  if (previous.resourceId) void loadProjectMpcSpec(previous.resourceId)
  else resetProjectMpcSpec()
}

async function loadProjectMpcs(generation: number): Promise<void> {
  isLoadingProjectMpcs.value = true
  try {
    const resources = await listResourcesApi()
    if (generation !== projectMpcLoadGeneration) return
    projectMpcs.value = resources.flatMap((resource) => {
      const mpc = projectMpcOptionFromResource(resource)
      return mpc ? [mpc] : []
    })
  } catch (error) {
    console.warn('Failed to load managed MPC resources.', error)
    if (generation !== projectMpcLoadGeneration) return
    projectMpcLoadError.value = 'Unable to load managed MPC resources.'
  } finally {
    if (generation === projectMpcLoadGeneration) {
      isLoadingProjectMpcs.value = false
    }
  }
}

function resetProjectMpcSpec() {
  projectMpcDesigns.value = []
  selectedProjectMpcDesignIndex.value = null
  isLoadingProjectMpcSpec.value = false
  projectMpcSpecError.value = ''
}

async function loadProjectMpcSpec(resourceId: string): Promise<void> {
  const generation = ++projectMpcSpecLoadGeneration
  resetProjectMpcSpec()
  if (!resourceId) return

  const candidate = projectMpcs.value.find((mpc) => mpc.resource_id === resourceId)
  if (!candidate) {
    projectMpcSpecError.value = 'The selected MPC is no longer available.'
    return
  }

  isLoadingProjectMpcSpec.value = true
  try {
    const result = await readMpcSpecApi(resourceId)
    if (generation !== projectMpcSpecLoadGeneration) return
    if (
      result.resource_id !== candidate.resource_id ||
      result.installed_version !== candidate.installed_version ||
      normalizePath(result.spec_path) !== normalizePath(candidate.spec_path)
    ) {
      throw new Error('The selected MPC changed while its specification was loading.')
    }
    const designs = parseMpcSpecDesigns(result.spec)
    projectMpcDesigns.value = designs
    selectedProjectMpcDesignIndex.value = designs[0].index
  } catch (error) {
    if (generation !== projectMpcSpecLoadGeneration) return
    console.warn('Failed to load MPC design specification.', error)
    projectMpcSpecError.value =
      error instanceof Error
        ? error.message
        : 'Unable to read the selected MPC specification.'
  } finally {
    if (generation === projectMpcSpecLoadGeneration) {
      isLoadingProjectMpcSpec.value = false
    }
  }
}

async function selectProjectStorageLocation() {
  projectRootError.value = ''
  try {
    const desktopApi = getDesktopApi()
    const directory = await desktopApi.dialog.pickDirectory({
      title: 'Select Project Storage Location',
    })
    if (directory) projectRootDraft.value.directory = normalizePath(directory)
  } catch {
    const manualPath =
      typeof window !== 'undefined' ? window.prompt('Project Storage Location') : null
    if (manualPath) projectRootDraft.value.directory = normalizePath(manualPath)
  }
}

async function createProjectFolderDraft() {
  const directory = normalizePath(projectRootDraft.value.directory.trim())
  if (!directory) {
    projectRootError.value = 'Project Storage Location is required.'
    return
  }

  if (
    projectRootDraft.value.projectType === 'backend' &&
    projectRootDraft.value.mpcId &&
    isLoadingProjectMpcSpec.value
  ) {
    projectRootError.value = 'Wait for the selected MPC specification to load.'
    return
  }

  if (
    projectRootDraft.value.projectType === 'backend' &&
    projectRootDraft.value.mpcId &&
    !selectedProjectMpc.value
  ) {
    projectRootError.value =
      projectMpcSpecError.value ||
      'Select a valid MPC design before creating the project.'
    return
  }

  if (projectRootDraft.value.projectType === 'backend') {
    if (
      !exclusiveDesignFilesReady(
        projectRtlSelection.value.verilog,
        projectRtlSelection.value.filelist,
      )
    ) {
      projectRootError.value =
        'Import RTL files or a filelist before creating the project.'
      return
    }
  }

  const name = projectRootDraft.value.name.trim() || basenamePath(directory) || 'project'
  const designName = projectRootDraft.value.designName.trim() || name
  const rtlImport =
    projectRootDraft.value.projectType === 'backend'
      ? projectRtlSelection.value.filelist
        ? { filelist: projectRtlSelection.value.filelist }
        : { verilog: [...projectRtlSelection.value.verilog] }
      : undefined
  let manifest: ProjectManifest
  try {
    manifest = await mutateProjectManifest(directory, {
      type: 'create',
      name,
      designName,
      projectType: projectRootDraft.value.projectType,
      mpc: selectedProjectMpc.value,
      ...(rtlImport ? { rtlImport } : {}),
    })
  } catch (error) {
    console.warn('Failed to create project.', error)
    projectRootError.value = writeFailureDetail('project.json', error)
    return
  }
  try {
    await applyProjectManifestForProject(manifest, manifest.root_path)
  } catch (error) {
    console.warn('Project created but the project cache refresh failed.', error)
  }
  selectProject(manifest.root_path)
  closeNewProjectDialog()
}

const goBack = () => {
  if (projectSourcesPanel.value?.canDiscard?.() === false) return
  const returnRoute = consumeWorkspaceManagementReturnRoute()
  if (returnRoute) {
    void router.replace(returnRoute)
    return
  }
  void router.replace(route.path.startsWith('/workspace/') ? '/workspace/home' : '/')
}

function workspaceCountLabel(count: number): string {
  return `${count} workspace${count === 1 ? '' : 's'}`
}

function projectTypeLabel(projectType: ProjectManifestType): string {
  return projectType === 'frontend' ? 'Frontend' : 'Backend'
}

function workspaceDepthStyle(workspace: ProjectWorkspace) {
  return {
    '--workspace-depth': String(workspace.depth),
  }
}

function flowStatusHintClass(state: ProjectFlowStatusHint['state']): string {
  return `flow-hint-${state}`
}

function workspacePopoverPlacementClass(projectId: string, workspaceId: string): string {
  const project = projectCards.value.find((card) => card.model.id === projectId)?.model
  if (!project) return ''
  const workspaces = visibleProjectWorkspaces(project)
  const index = workspaces.findIndex((workspace) => workspace.id === workspaceId)
  return index >= Math.ceil(workspaces.length / 2) ? 'workspace-flow-popover--above' : ''
}

function stepStatusClass(status: ProjectStepStatus): string {
  const map: Record<ProjectStepStatus, string> = {
    success: 'step-success',
    warning: 'step-warning',
    reused: 'step-reused',
    skipped: 'step-skipped',
    unstart: 'step-unstart',
    running: 'step-running',
    failed: 'step-failed',
  }
  return map[status]
}

function joinProjectPath(rootPath: string, name: string): string {
  const root = normalizePath(rootPath)
  const child = name.replace(/^\/+/, '')
  return root ? `${root}/${child}` : child
}

async function loadProjectFromRoot(projectRoot: string): Promise<Project> {
  const root = normalizePath(projectRoot)
  const manifest = await readProjectManifest(root)
  return projectFromManifest(manifest, root)
}

async function readProjectManifest(projectRoot: string): Promise<ProjectManifest> {
  const manifest = await readProjectManagementManifest(projectRoot)
  if (!manifest) throw new Error('Project manifest does not exist.')
  return manifest
}

async function applyProjectManifestForProject(
  manifest: ProjectManifest,
  projectRoot: string,
) {
  const normalizedRoot = normalizePath(manifest.root_path || projectRoot)
  projectManifests.value = {
    ...projectManifests.value,
    [projectRoot]: manifest,
    [normalizedRoot]: manifest,
  }
  projectHistory.value = await rememberProjectHistoryEntry(
    projectFromManifest(manifest, normalizedRoot),
  )
  backgroundOperations.rememberProject(normalizedRoot)
  optimizationEpisodes.rememberProject(normalizedRoot)
  if (
    selectedProjectId.value === projectRoot ||
    selectedProjectId.value === normalizedRoot
  ) {
    void loadSelectedProjectWorkspaceData()
  }
}

function workspaceRouteQuery(
  project: ProjectManagementProject,
  workspacePath?: string,
  workspaceId?: string,
) {
  return {
    projectRoot: project.path,
    projectName: project.name,
    workspaceId:
      workspaceId ||
      basenamePath(workspacePath ?? '') ||
      selectedWorkspace.value?.id ||
      '',
  }
}

function workspaceTargetMatches(
  target: WorkspaceTarget | null,
  projectId: string,
  workspaceId: string,
): boolean {
  return target?.projectId === projectId && target.workspaceId === workspaceId
}

function workspaceTargetProject(
  target: WorkspaceTarget,
): ProjectManagementProject | null {
  return (
    projectCards.value.find((project) => project.model.id === target.projectId)?.model ??
    null
  )
}

function projectFromManifest(manifest: ProjectManifest, fallbackRoot: string): Project {
  const path = normalizePath(manifest.root_path || fallbackRoot)
  return {
    id: path,
    name: manifest.name || basenamePath(path) || 'project',
    path,
    lastOpened: new Date(),
    projectType: manifest.project_type,
    pdk: manifest.base_design.pdk,
    topModule: manifest.base_design.top_module,
    status: projectStatusFromManifest(manifest),
  }
}

function projectStatusFromManifest(manifest: ProjectManifest): ProjectStatus {
  if (Object.keys(manifest.runtime_processes ?? {}).length > 0) return 'running'
  if (manifest.project_type !== 'frontend') return 'not_started'
  if (manifest.workspaces.some((workspace) => workspace.status === 'failed'))
    return 'failed'
  if (
    manifest.workspaces.length > 0 &&
    manifest.workspaces.every((workspace) =>
      ['success', 'warning'].includes(workspace.status),
    )
  )
    return manifest.workspaces.some((workspace) => workspace.status === 'warning')
      ? 'warning'
      : 'success'
  return 'not_started'
}

function normalizePath(path: string): string {
  return path.replace(/\\/g, '/').replace(/\/+$/g, '')
}

function normalizeProjectManagementLocation(fullPath: string): string {
  return fullPath.replace(/^\/workspace\/projects(?=[?#]|$)/, '/projects')
}

function basenamePath(path: string): string {
  return normalizePath(path).split('/').filter(Boolean).pop() ?? ''
}
</script>

<style scoped src="./project-management/projectsView.css"></style>

<style scoped>
.source-dirty-banner {
  border-color: var(--warn-color);
  background: color-mix(in srgb, var(--bg-secondary), var(--warn-color) 7%);
}

.source-dirty-banner p {
  margin: 0;
}
</style>
