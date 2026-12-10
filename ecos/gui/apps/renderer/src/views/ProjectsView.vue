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
        <span>{{ t('projectsViewProjectRuntimeRegistryNeedsMaintenance') }}</span>
      </div>

      <div
        v-if="selectedProjectMigration"
        class="project-maintenance-warning"
        role="alert"
      >
        <i class="ri-lock-line" aria-hidden="true"></i>
        <span
          >{{ t('projectsViewLegacyProjectIsReadOnly') }}
          {{ selectedProjectMigration.reason }}</span
        >
        <button type="button" class="inline-action" @click="refreshProjectManifests">
          {{ t('projectsViewRetryMigration') }}
        </button>
      </div>

      <div class="manager-grid">
        <aside class="manager-sidebar" :aria-label="t('shellProjects')">
          <div class="project-list-panel" :aria-label="t('shellProjects')">
            <div class="project-list-toolbar">
              <div class="resource-search sidebar-search">
                <i class="ri-search-line"></i>
                <input
                  v-model="searchQuery"
                  type="text"
                  :aria-label="t('projectsViewSearchProjectsOrWorkspaces')"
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
                  <span>{{ t('projectsViewImport') }}</span>
                </button>
                <button
                  type="button"
                  class="project-toolbar-action primary"
                  :disabled="mutationsDisabled"
                  @click="openNewProjectDialog"
                >
                  <i class="ri-add-line" aria-hidden="true"></i>
                  <span>{{ t('projectsViewNewProject') }}</span>
                </button>
              </div>
            </div>

            <div class="project-list" :aria-label="t('projectsViewProjectList')">
              <article
                v-for="project in visibleProjectCards"
                :key="project.source.id"
                class="project-workspace-tree"
                :class="{ selected: project.model.id === selectedProjectId }"
              >
                <div class="project-tree-row-shell">
                  <button
                    type="button"
                    class="project-tree-row"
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
                    :aria-label="
                      t('projectsViewActionsForName', { name: project.model.name })
                    "
                  >
                    <button
                      type="button"
                      class="circle-action row-action-menu-trigger"
                      :aria-expanded="projectActionMenuId === project.model.id"
                      :aria-label="
                        t('projectsViewMoreActionsForName', { name: project.model.name })
                      "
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
                      :aria-label="
                        t('projectsViewMoreActionsForName', { name: project.model.name })
                      "
                    >
                      <button
                        v-if="project.model.projectType === 'backend'"
                        type="button"
                        class="row-action-menu-item"
                        @click="checkProjectRegistration(project.source.path)"
                      >
                        <i class="ri-shield-check-line" aria-hidden="true"></i>
                        <span>{{ t('projectsViewCheckProject') }}</span>
                      </button>
                      <button
                        type="button"
                        class="row-action-menu-item danger"
                        @click="requestDeleteProject(project.source)"
                      >
                        <i class="ri-delete-bin-line" aria-hidden="true"></i>
                        <span>{{ t('projectsViewRemoveProject') }}</span>
                      </button>
                    </div>
                  </div>
                </div>

                <ProjectConsistencyRepairStrip
                  v-if="inconsistentProjectRoots.has(project.source.path)"
                  :project-root="project.source.path"
                  @repaired="handleProjectConsistencyRepaired"
                />
              </article>

              <div v-if="projectCards.length === 0" class="empty-state">
                <template v-if="searchQuery.trim()">
                  <i class="ri-search-line" aria-hidden="true"></i>
                  <strong>{{ t('projectsViewNoMatchingProjects') }}</strong>
                  <span>{{ t('projectsViewTryAnotherNameOrClearTheSearch') }}</span>
                  <div class="empty-state-actions">
                    <button
                      type="button"
                      class="empty-state-action"
                      @click="searchQuery = ''"
                    >
                      {{ t('projectsViewClearSearch') }}
                    </button>
                  </div>
                </template>
                <template v-else>
                  <i class="ri-folder-chart-line" aria-hidden="true"></i>
                  <strong>{{ t('projectsViewNoProjectsYet') }}</strong>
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
                  ? t('projectsViewShowFewerProjects')
                  : t('projectsViewShowAllCountProjects', { count: projectCards.length })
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
                  ? t('projectsViewShowFewerProjects')
                  : t('projectsViewShowAllCountProjects', { count: projectCards.length })
              }}</span>
            </button>
          </div>
        </aside>

        <main class="manager-table-panel">
          <template v-if="selectedProject.path">
            <header class="hub-project-title">
              <div class="hub-project-identity">
                <div class="hub-row">
                  <h2 :title="selectedProject.name">{{ selectedProject.name }}</h2>
                  <span class="hub-pill">{{
                    projectTypeLabel(selectedProject.projectType)
                  }}</span>
                  <span class="hub-pill">{{
                    workspaceCountLabel(selectedProject.workspaces.length)
                  }}</span>
                </div>
                <p class="font-mono-tech" :title="selectedProject.path">
                  {{ selectedProject.path }}
                </p>
              </div>
              <div class="hub-project-actions">
                <button
                  type="button"
                  class="project-toolbar-action primary"
                  :aria-label="
                    t('projectsViewNewWorkspaceInName', { name: selectedProject.name })
                  "
                  :title="
                    t('projectsViewNewWorkspaceInName', { name: selectedProject.name })
                  "
                  :disabled="selectedProjectMutationsDisabled"
                  @click="createWorkspaceForProject(selectedProject)"
                >
                  <i class="ri-add-line" aria-hidden="true"></i>
                  <span>{{ t('projectsViewNewWorkspace') }}</span>
                </button>
                <button
                  type="button"
                  class="project-toolbar-action"
                  :aria-label="
                    t('projectsViewImportWorkspaceIntoName', {
                      name: selectedProject.name,
                    })
                  "
                  :disabled="selectedProjectMutationsDisabled"
                  @click="importWorkspaceIntoProject(selectedProject)"
                >
                  <i class="ri-file-add-line" aria-hidden="true"></i>
                  <span>{{ t('projectsViewImportWorkspace') }}</span>
                </button>
                <button
                  v-if="
                    hub.sweepSources.length && selectedProject.projectType === 'backend'
                  "
                  type="button"
                  class="project-toolbar-action"
                  :disabled="hubDisabled"
                  @click="hub.openSweep"
                >
                  {{ hubT('sweep') }}
                </button>
              </div>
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
                <section
                  class="project-workspaces-panel"
                  aria-labelledby="project-workspaces-title"
                >
                  <header class="project-workspaces-header">
                    <h3 id="project-workspaces-title">{{ hubT('workspaces') }}</h3>
                    <span class="hub-pill tabular-nums">{{
                      selectedProject.workspaces.length
                    }}</span>
                  </header>
                  <div
                    v-if="selectedProject.workspaces.length"
                    class="workspace-tree-list"
                    :aria-label="t('projectsViewProjectWorkspaces')"
                  >
                    <div
                      v-for="workspace in visibleProjectWorkspaces(selectedProject)"
                      :key="workspace.id"
                      class="workspace-tree-item"
                    >
                      <div
                        class="workspace-tree-row-shell"
                        :class="{ selected: workspace.id === selectedWorkspaceId }"
                        :data-project-id="selectedProject.id"
                        :data-workspace-id="workspace.id"
                      >
                        <button
                          type="button"
                          class="workspace-tree-row"
                          :class="{ selected: workspace.id === selectedWorkspaceId }"
                          :aria-pressed="workspace.id === selectedWorkspaceId"
                          @click="selectWorkspace(selectedProject.id, workspace.id)"
                        >
                          <span class="workspace-tree-copy" :title="workspace.id">
                            <span class="workspace-identity">
                              <strong>{{ workspace.id }}</strong>
                              <i
                                v-if="workspaceQorById.get(workspace.id)?.isBaseline"
                                class="ri-star-fill workspace-baseline-icon"
                                :title="hubT('baseline')"
                                :aria-label="hubT('baseline')"
                                role="img"
                              ></i>
                              <i
                                v-if="hub.isPinned(selectedProject.path, workspace.id)"
                                class="ri-lock-line"
                                :title="hubT('pinned')"
                                :aria-label="hubT('pinned')"
                                role="img"
                              ></i>
                            </span>
                            <small
                              >{{ workspace.startStep }} → {{ workspace.endStep }}</small
                            >
                            <small
                              v-if="workspace.sourceWorkspaceId"
                              class="workspace-fork-origin"
                            >
                              {{ t('projectsViewFrom') }} {{ workspace.sourceWorkspaceId
                              }}<template v-if="workspace.branchStep">
                                @ {{ workspace.branchStep }}</template
                              >
                            </small>
                          </span>
                          <span
                            v-if="workspaceQorById.get(workspace.id)?.qorScore != null"
                            class="hub-pill workspace-qor tabular-nums"
                          >
                            QoR
                            {{ workspaceQorById.get(workspace.id)?.qorScore?.toFixed(1) }}
                          </span>
                          <span class="workspace-status">
                            <ProjectExecutionStatus
                              v-if="
                                projectExecutionOperations(
                                  selectedProject.path,
                                  workspace.id,
                                ).length > 0
                              "
                              :operations="
                                projectExecutionOperations(
                                  selectedProject.path,
                                  workspace.id,
                                )
                              "
                              :flow-hint="
                                workspaceListFlowHint(selectedProject.path, workspace)
                              "
                            />
                            <ProjectResultStatus
                              v-else
                              :hint="
                                workspaceListFlowHint(selectedProject.path, workspace)
                              "
                              :result-state="workspace.resultState"
                            />
                          </span>
                        </button>
                        <div
                          class="workspace-tree-actions"
                          :aria-label="
                            t('projectsViewActionsForName', { name: workspace.id })
                          "
                        >
                          <button
                            type="button"
                            class="workspace-open-action row-primary-action"
                            :title="
                              t('projectsViewOpenWorkspaceName', { name: workspace.id })
                            "
                            :aria-label="
                              t('projectsViewOpenWorkspaceName', { name: workspace.id })
                            "
                            @click="openWorkspace(selectedProject, workspace)"
                          >
                            <span>{{ hubT('openShort') }}</span>
                            <i class="ri-arrow-right-up-line" aria-hidden="true"></i>
                          </button>
                          <button
                            type="button"
                            class="circle-action row-action-menu-trigger"
                            :aria-expanded="
                              workspaceTargetMatches(
                                workspaceActionMenuTarget,
                                selectedProject.id,
                                workspace.id,
                              )
                            "
                            :aria-label="
                              t('projectsViewMoreActionsForName', { name: workspace.id })
                            "
                            aria-haspopup="menu"
                            @click="
                              toggleWorkspaceActionMenu(
                                selectedProject.id,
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
                                selectedProject.id,
                                workspace.id,
                              )
                            "
                            class="row-action-menu"
                            :style="{ maxHeight: workspaceMenuMaxHeight }"
                            :class="{
                              'row-action-menu--above':
                                rowActionMenuPlacement === 'above',
                            }"
                            role="group"
                            :aria-label="
                              t('projectsViewMoreActionsForName', { name: workspace.id })
                            "
                          >
                            <template v-if="selectedProject.projectType === 'backend'">
                              <span class="row-action-menu-section">{{
                                hubT('execution')
                              }}</span>
                              <button
                                v-for="action in workspaceMenu.execution(workspace)"
                                :key="action"
                                class="row-action-menu-item"
                                type="button"
                                :disabled="workspaceMenu.disabled(workspace, action)"
                                @click="workspaceMenu.dispatch(workspace, action)"
                              >
                                {{ hubT(action) }}
                              </button>
                              <div class="row-action-menu-divider" />
                              <span class="row-action-menu-section">{{
                                hubT('branchCompare')
                              }}</span>
                              <button
                                class="row-action-menu-item"
                                type="button"
                                :disabled="
                                  workspaceMenu.disabled(workspace, 'forkWorkspace')
                                "
                                @click="
                                  workspaceMenu.dispatch(workspace, 'forkWorkspace')
                                "
                              >
                                {{ hubT('forkWorkspace') }}
                              </button>
                            </template>
                            <button
                              v-if="selectedProject.projectType === 'backend'"
                              type="button"
                              class="row-action-menu-item workspace-flow-trigger"
                              :disabled="selectedProjectMutationsDisabled"
                              @click="
                                toggleWorkspaceFlowPopover(
                                  selectedProject.id,
                                  workspace.id,
                                )
                              "
                            >
                              <i class="ri-git-branch-line" aria-hidden="true"></i>
                              <span>{{ t('projectsViewCreateFromOutput') }}</span>
                            </button>
                            <button
                              v-if="
                                selectedProject.projectType === 'backend' &&
                                selectedWorkspaceId &&
                                selectedWorkspaceId !== workspace.id
                              "
                              type="button"
                              class="row-action-menu-item"
                              @click="compareWorkspaceWithSelected(workspace.id)"
                            >
                              <i class="ri-git-commit-line" aria-hidden="true"></i>
                              <span>{{ t('projectsViewCompareWithSelected') }}</span>
                            </button>
                            <template v-if="selectedProject.projectType === 'backend'">
                              <div class="row-action-menu-divider" />
                              <span class="row-action-menu-section">{{
                                hubT('maintenance')
                              }}</span>
                              <button
                                v-for="action in [
                                  'refreshConfig',
                                  'resetFlow',
                                  'exportSignoff',
                                  'archiveWorkspace',
                                ] as const"
                                :key="action"
                                type="button"
                                class="row-action-menu-item"
                                :disabled="workspaceMenu.disabled(workspace, action)"
                                @click="workspaceMenu.dispatch(workspace, action)"
                              >
                                {{ hubT(action) }}
                              </button>
                            </template>
                            <button
                              type="button"
                              class="row-action-menu-item danger"
                              :disabled="
                                selectedProjectMutationsDisabled ||
                                workspaceMenu.locked(workspace) ||
                                hub.isPinned(selectedProject.path, workspace.id)
                              "
                              :title="
                                hub.isPinned(selectedProject.path, workspace.id)
                                  ? hubT('unlock')
                                  : undefined
                              "
                              @click="
                                requestDeleteWorkspace(selectedProject.id, workspace.id)
                              "
                            >
                              <i class="ri-delete-bin-line" aria-hidden="true"></i>
                              <span>{{ t('projectsViewDeleteWorkspace') }}</span>
                            </button>
                          </div>
                        </div>
                      </div>

                      <div
                        v-if="
                          workspaceTargetMatches(
                            popoverWorkspaceTarget,
                            selectedProject.id,
                            workspace.id,
                          ) && selectedPopoverWorkspace
                        "
                        class="workspace-flow-popover workspace-flow-popover--floating"
                        :class="{
                          'workspace-flow-popover--above': workspacePopoverAbove,
                        }"
                        :style="workspacePopoverStyle"
                        role="dialog"
                        :aria-label="t('projectsViewWorkspaceFlowSteps')"
                      >
                        <header>
                          <strong>{{ t('projectsViewWorkspaceFlowSteps') }}</strong>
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
                          {{ t('projectsViewLoadingStepOutputs') }}
                        </p>
                        <p
                          v-else-if="popoverBranchRows.status === 'error'"
                          class="popover-step-empty"
                        >
                          {{ t('projectsViewStepOutputsUnavailable') }}
                          <button
                            type="button"
                            class="popover-step-retry"
                            @click="retryWorkspaceStepOutputs"
                          >
                            {{ t('retry') }}
                          </button>
                        </p>
                        <p
                          v-else-if="!popoverBranchRows.rows.length"
                          class="popover-step-empty"
                        >
                          {{ t('projectsViewNoCommittedFlowSteps') }}
                        </p>
                        <button
                          v-for="row in popoverBranchRows.rows"
                          :key="`${selectedPopoverWorkspace.id}-${row.step}`"
                          type="button"
                          class="popover-step-row"
                          :disabled="!row.canCreateWorkspace"
                          @click.stop="
                            row.canCreateWorkspace &&
                            startWorkspaceFromPopoverStep(
                              selectedPopoverWorkspace.id,
                              row,
                            )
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
                  </div>
                  <button
                    v-if="workspaceListCanToggle(selectedProject)"
                    type="button"
                    class="list-preview-toggle workspace-list-preview-toggle"
                    :aria-expanded="workspacePreviewShowsAll(selectedProject.id)"
                    :aria-label="
                      workspacePreviewShowsAll(selectedProject.id)
                        ? t('projectsViewShowFewerWorkspacesInName', {
                            name: selectedProject.name,
                          })
                        : t('projectsViewShowAllCountWorkspacesInName', {
                            count: selectedProject.workspaces.length,
                            name: selectedProject.name,
                          })
                    "
                    @click="toggleWorkspacePreview(selectedProject.id)"
                  >
                    <i
                      :class="
                        workspacePreviewShowsAll(selectedProject.id)
                          ? 'ri-arrow-up-s-line'
                          : 'ri-arrow-down-s-line'
                      "
                      aria-hidden="true"
                    ></i>
                    <span>{{
                      workspacePreviewShowsAll(selectedProject.id)
                        ? t('projectsViewShowFewerWorkspaces')
                        : t('projectsViewShowAllCountWorkspaces', {
                            count: selectedProject.workspaces.length,
                          })
                    }}</span>
                  </button>

                  <div
                    v-if="!selectedProject.workspaces.length"
                    class="workspace-tree-empty"
                  >
                    <strong>{{ hubT('noWorkspaces') }}</strong>
                    <div class="project-toolbar-actions">
                      <button
                        type="button"
                        class="project-toolbar-action primary"
                        :disabled="selectedProjectMutationsDisabled"
                        @click="createWorkspaceForProject(selectedProject)"
                      >
                        {{ t('projectsViewNewWorkspace') }}
                      </button>
                      <button
                        type="button"
                        class="project-toolbar-action"
                        :disabled="selectedProjectMutationsDisabled"
                        @click="importWorkspaceIntoProject(selectedProject)"
                      >
                        {{ t('projectsViewImportWorkspace') }}
                      </button>
                    </div>
                  </div>
                </section>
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
                  v-if="hasBranchingLineage"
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
              v-if="selectedProject.path"
              v-show="hub.tab === 'overview'"
              class="hub-flow-analysis"
              :open="flowAnalysisOpen"
              @toggle="updateFlowAnalysis"
            >
              <summary>{{ hubT('flowAnalysis') }}</summary>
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
            <div
              v-else-if="projectCards.length === 0 && !searchShowsAll"
              class="empty-state hub-empty-state"
            >
              <i class="ri-folder-chart-line" aria-hidden="true"></i>
              <strong>{{ t('projectsViewGetStartedWithAProject') }}</strong>
              <span>{{ t('projectsViewImportAnExistingProjectOrCreateA') }}</span>
            </div>
          </div>
        </main>
      </div>
    </section>

    <WorkspaceRunDialog
      v-if="workspaceMenu.dialog?.kind === 'runRange' && workspaceMenu.workspace"
      :workspace-id="workspaceMenu.workspace.id"
      :steps="workspaceMenu.steps"
      :disabled="workspaceMenu.disabled(workspaceMenu.workspace, 'runRange')"
      @close="workspaceMenu.dialog = undefined"
      @run="workspaceMenu.dispatch(workspaceMenu.workspace, 'runRange', $event)"
    />
    <WorkspaceForkDialog
      v-if="workspaceMenu.dialog?.kind === 'forkWorkspace' && workspaceMenu.workspace"
      :workspace-id="workspaceMenu.workspace.id"
      :steps="workspaceMenu.steps"
      :occupied-ids="selectedProject.workspaces.map(({ id }) => id)"
      :disabled="workspaceMenu.disabled(workspaceMenu.workspace, 'forkWorkspace')"
      @close="workspaceMenu.dialog = undefined"
      @fork="workspaceMenu.dispatch(workspaceMenu.workspace, 'forkWorkspace', $event)"
    />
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
          :aria-label="t('projectsViewCloseNewProject')"
          @click="closeNewProjectDialog"
        >
          <i class="ri-close-line"></i>
        </button>
        <header>
          <p class="manager-eyebrow">{{ t('projectsViewProjectRoot') }}</p>
          <h2 id="new-project-title">{{ t('projectsViewNewProjectDetail') }}</h2>
        </header>

        <label class="form-field">
          <span>{{ t('projectName') }}</span>
          <input
            v-model="projectRootDraft.name"
            type="text"
            placeholder="project_name"
            name="project-name"
            data-dialog-initial-focus
          />
        </label>

        <label class="form-field">
          <span>{{ t('designName') }}</span>
          <input
            v-model="projectRootDraft.designName"
            type="text"
            placeholder="gcd"
            name="design-name"
          />
        </label>

        <fieldset class="project-type-field">
          <legend>{{ t('projectsViewProjectType') }}</legend>
          <div class="project-type-segmented">
            <button
              type="button"
              class="project-type-option"
              :aria-pressed="projectRootDraft.projectType === 'backend'"
              @click="projectRootDraft.projectType = 'backend'"
            >
              <i class="ri-layout-grid-line" aria-hidden="true"></i>
              <span>{{ t('dashboardBackend') }}</span>
            </button>
            <button
              type="button"
              class="project-type-option"
              :aria-pressed="projectRootDraft.projectType === 'frontend'"
              @click="projectRootDraft.projectType = 'frontend'"
            >
              <i class="ri-code-s-slash-line" aria-hidden="true"></i>
              <span>{{ t('dashboardFrontend') }}</span>
            </button>
          </div>
        </fieldset>

        <label class="form-field">
          <span>{{ t('projectsViewProjectStorageLocation') }}</span>
          <div class="path-picker">
            <input
              v-model="projectRootDraft.directory"
              type="text"
              readonly
              placeholder="/path/to/project_root"
              name="project-storage-location"
              @click="selectProjectStorageLocation"
            />
            <button type="button" @click="selectProjectStorageLocation">
              {{ t('browse') }}
            </button>
          </div>
        </label>

        <template v-if="projectRootDraft.projectType === 'backend'">
          <label class="form-field">
            <span>{{ t('projectsViewManagedMPC') }}</span>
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
                      : t('projectsViewNoMPCSelected')
                  }}
                </span>
              </button>
              <button
                v-if="selectedProjectMpcCandidate"
                type="button"
                class="secondary-button"
                @click="clearProjectMpcSelection"
              >
                {{ t('clear') }}
              </button>
            </div>
          </label>
          <p v-if="isLoadingProjectMpcs" class="modal-help">
            {{ t('projectsViewLoadingManagedMPCs') }}
          </p>
          <p v-else-if="projectMpcLoadError" class="modal-help">
            {{ t('projectsViewManagedMPCsCouldNotBeLoadedYou') }}
          </p>
          <p v-else-if="projectMpcs.length === 0" class="modal-help">
            {{ t('projectsViewNoEligibleManagedMPCsAreInstalled') }}
          </p>
          <p v-if="isLoadingProjectMpcSpec" class="modal-help">
            {{ t('projectsViewLoadingMPCDesignSpecification') }}
          </p>
          <p v-else-if="projectMpcSpecError" class="modal-error">
            {{ projectMpcSpecError }}
          </p>
          <template v-if="selectedProjectMpcCandidate && selectedProjectMpcDesign">
            <label v-if="projectMpcDesigns.length > 1" class="form-field">
              <span>{{ t('projectsViewMPCDesign') }}</span>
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
            <span>{{ t('importRtl') }}</span>
            <RtlImportStep
              :verilog="projectRtlSelection.verilog"
              :filelist="projectRtlSelection.filelist"
              show-manual-path
              manual-input-name="project-rtl-source"
              @update:selection="projectRtlSelection = $event"
            />
            <p class="modal-help">
              {{ t('projectsViewRequiredTheSelectedRTLFilesOrFilelist') }}
              <code>ecc rtl import</code>
              {{ t('projectsViewAtCreationAManagedMPCWrapsThis') }}
            </p>
          </div>
        </template>

        <p class="modal-help">
          {{ t('projectsViewProjectManifest') }} {{ projectManifestPreview }}
        </p>
        <p v-if="projectRootError" class="modal-error">{{ projectRootError }}</p>

        <footer class="modal-actions">
          <button type="button" class="secondary-button" @click="closeNewProjectDialog">
            {{ t('cancel') }}
          </button>
          <button type="button" class="primary-button" @click="createProjectFolderDraft">
            <i class="ri-check-line"></i>
            <span>{{ t('projectsViewCreate') }}</span>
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
          :aria-label="t('projectsViewCloseManagedMPCSelection')"
          @click="cancelProjectMpcSelection"
        >
          <i class="ri-close-line"></i>
        </button>
        <header class="mpc-selection-dialog__header">
          <div>
            <p class="manager-eyebrow">{{ t('projectsViewProjectTemplate') }}</p>
            <h2 id="project-mpc-selection-title">
              {{ t('projectsViewSelectManagedMPC') }}
            </h2>
            <p>{{ t('projectsViewChooseTheTemplateThatDefinesThisBackend') }}</p>
          </div>
        </header>

        <div class="mpc-selection-dialog__body">
          <section
            class="mpc-selection-dialog__picker"
            aria-labelledby="mpc-picker-title"
          >
            <div class="mpc-selection-dialog__section-heading">
              <div>
                <p class="mpc-selection-dialog__label">
                  {{ t('projectsViewAvailableTemplates') }}
                </p>
                <h3 id="mpc-picker-title">{{ t('projectsViewManagedMPC') }}</h3>
              </div>
              <span v-if="projectMpcs.length" class="mpc-selection-dialog__count">
                {{ projectMpcs.length }} {{ t('projectsViewInstalled') }}
              </span>
            </div>

            <div v-if="isLoadingProjectMpcs" class="mpc-selection-dialog__state">
              <i class="ri-loader-4-line ri-spin" aria-hidden="true"></i>
              <span>{{ t('projectsViewLoadingManagedMPCs') }}</span>
            </div>
            <div
              v-else-if="projectMpcLoadError"
              class="mpc-selection-dialog__state is-error"
            >
              {{ projectMpcLoadError }}
            </div>
            <div v-else-if="projectMpcs.length === 0" class="mpc-selection-dialog__state">
              {{ t('projectsViewNoEligibleManagedMPCsAreInstalled') }}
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
                  <small>{{ t('version') }} {{ mpc.installed_version }}</small>
                </span>
                <span class="mpc-selection-option__status">
                  <span v-if="mpc.resource_id === projectRootDraft.mpcId">{{
                    t('selected')
                  }}</span>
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
            <span>{{ t('projectsViewLoadingMPCDesignSpecification') }}</span>
          </div>
          <p v-else-if="projectMpcSpecError" class="mpc-selection-dialog__state is-error">
            {{ projectMpcSpecError }}
          </p>
          <template v-else-if="selectedProjectMpcCandidate && selectedProjectMpcDesign">
            <label v-if="projectMpcDesigns.length > 1" class="form-field">
              <span>{{ t('projectsViewMPCDesign') }}</span>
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
            {{ t('projectsViewYouCanChangeThisLaterInThe') }}
          </span>
          <div class="mpc-selection-dialog__action-buttons">
            <button
              type="button"
              class="secondary-button"
              @click="cancelProjectMpcSelection"
            >
              {{ t('cancel') }}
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
              <span>{{ t('projectsViewUseTemplate') }}</span>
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
          :aria-label="t('projectsViewCloseCreateWorkspaceDialog')"
          @click="closeWorkspaceDraftDialog"
        >
          <i class="ri-close-line"></i>
        </button>
        <header>
          <p class="manager-eyebrow">{{ t('projectsViewWorkspaceBranch') }}</p>
          <h2 id="branch-draft-title">{{ t('createWorkspace') }}</h2>
          <p>
            {{ branchDraft.sourceWorkspaceId }} / {{ branchDraft.step }}
            {{ t('projectsViewOutput') }}
          </p>
        </header>

        <code class="modal-path">{{ branchDraft.targetWorkspacePath }}</code>

        <div class="branch-artifacts">
          <strong>{{ t('projectsViewInputArtifacts') }}</strong>
          <dl>
            <div>
              <dt>{{ t('projectsViewSourceOutput') }}</dt>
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
            {{ t('cancel') }}
          </button>
          <button type="button" class="primary-button" @click="continueWorkspaceDraft">
            <i class="ri-arrow-right-line"></i>
            <span>{{ t('continue') }}</span>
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
          :aria-label="t('projectsViewCloseDeleteWorkspaceDialog')"
          @click="closeDeleteWorkspaceDialog"
        >
          <i class="ri-close-line"></i>
        </button>
        <header>
          <p class="manager-eyebrow">{{ t('projectsViewConfirmDelete') }}</p>
          <h2 id="delete-workspace-title">
            {{ t('projectsViewDeleteWorkspaceDetail') }}
          </h2>
        </header>
        <p class="modal-help">
          {{ t('stepConfigRemoveItem') }} {{ pendingDeleteWorkspaceId }}
          {{ t('projectsViewFromProjectJsonKeepWorkspaceDataIs') }}
        </p>
        <label class="workspace-delete-option">
          <input
            v-model="keepWorkspaceDataOnDelete"
            type="checkbox"
            :disabled="pendingDeleteWorkspaceIsExternal"
          />
          <span>
            <strong>{{ t('projectsViewKeepWorkspaceData') }}</strong>
            <small v-if="pendingDeleteWorkspaceIsExternal">
              {{ t('projectsViewExternalWorkspaceDataCannotBeDeletedFrom') }}
            </small>
            <small v-else-if="keepWorkspaceDataOnDelete">
              {{ t('projectsViewWorkspaceFolderWillRemainAt') }}
              {{ pendingDeleteWorkspace?.workspacePath || '-' }}.
            </small>
            <small v-else>
              {{ t('projectsViewWorkspaceFolder') }}
              {{ pendingDeleteWorkspace?.workspacePath || '-' }}
              {{ t('projectsViewWillBeDeleted') }}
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
            {{ t('cancel') }}
          </button>
          <button
            type="button"
            class="secondary-button danger"
            :disabled="
              selectedProjectMutationsDisabled ||
              !pendingDeleteWorkspace ||
              workspaceMenu.locked(pendingDeleteWorkspace)
            "
            @click="confirmDeleteWorkspace"
          >
            <i class="ri-delete-bin-line" aria-hidden="true"></i>
            <span>{{
              deleteWorkspaceError ? t('projectsViewRetryDelete') : t('delete')
            }}</span>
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
          :aria-label="t('projectsViewCloseRemoveProjectDialog')"
          @click="closeDeleteProjectDialog"
        >
          <i class="ri-close-line"></i>
        </button>
        <header>
          <p class="manager-eyebrow">{{ t('projectsViewConfirmRemoval') }}</p>
          <h2 id="remove-project-title">
            {{ t('projectsViewRemoveFromProjectManagement') }}
          </h2>
        </header>
        <p class="modal-help">
          {{ t('stepConfigRemoveItem') }} {{ pendingDeleteProject.name }}
          {{ t('projectsViewFromThisListTheProjectFolderAnd') }}
        </p>
        <footer class="modal-actions">
          <button
            type="button"
            class="secondary-button"
            data-dialog-initial-focus
            @click="closeDeleteProjectDialog"
          >
            {{ t('cancel') }}
          </button>
          <button
            type="button"
            class="secondary-button danger"
            :disabled="selectedProjectMutationsDisabled"
            @click="confirmDeleteProject"
          >
            <i class="ri-subtract-line" aria-hidden="true"></i>
            <span>{{ t('stepConfigRemoveItem') }}</span>
          </button>
        </footer>
      </section>
    </div>
  </div>
</template>

<script setup lang="ts">
import { useConfirmDialog } from '@/composables/useConfirmDialog'
import { useI18n } from '@/i18n'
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
import WorkspaceForkDialog from '@/components/project-hub/WorkspaceForkDialog.vue'
import WorkspaceRunDialog from '@/components/project-hub/WorkspaceRunDialog.vue'
import { useWorkspaceMenuActions } from '@/components/project-hub/useWorkspaceMenuActions'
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

const { t } = useI18n()
const { requestConfirmation } = useConfirmDialog()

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
const workspacePopoverAbove = ref(false)
let workspaceStepOutputRequestQueue = Promise.resolve()
const projectActionMenuId = ref<string | null>(null)
const workspaceActionMenuTarget = ref<WorkspaceTarget | null>(null)
const workspaceMenuMaxHeight = ref<string>()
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

function workspaceListFlowHint(
  projectRoot: string,
  workspace: ProjectWorkspace,
): ProjectFlowStatusHint {
  if (projectManifests.value[projectRoot]?.project_type === 'frontend')
    return workspace.flowStatusHint
  if (workspace.status === 'archived')
    return { state: 'skipped', label: t('analysisStatusArchived') }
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
const hasBranchingLineage = computed(() =>
  hub.lineage.some((root) => root.children.length > 0),
)
const workspaceQorById = computed(
  () => new Map(hub.analysisWorkspaces.map((workspace) => [workspace.id, workspace])),
)
const visibleWorkspaceFlows = useVisibleWorkspaceFlows(() => {
  const project = selectedProject.value
  const workspaceIds =
    hub.tab === 'overview' && project.path && project.projectType === 'backend'
      ? visibleProjectWorkspaces(project).map(({ id }) => id)
      : []
  return {
    projects: workspaceIds.length ? [{ projectRoot: project.path, workspaceIds }] : [],
  }
})
const workspaceMenu = reactive(
  useWorkspaceMenuActions({
    project: () => selectedProject.value,
    flow: (id) => visibleWorkspaceFlows.value[selectedProject.value.path]?.[id],
    disabled: () => selectedProjectMutationsDisabled.value,
    pinned: (id) => hub.isPinned(selectedProject.value.path, id),
    close: closeRowActionMenus,
    refresh: refreshProjectManifests,
    success: (summary) => showToast({ severity: 'success', summary }),
    error: reportHubError,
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
    confirmRefresh: () =>
      requestConfirmation({
        title: sourcesT('refresh'),
        message: sourcesT('confirmRefresh'),
        confirmLabel: sourcesT('refresh'),
        cancelLabel: t('cancel'),
        tone: 'warn',
      }),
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
    closeRowActionMenus()
    closeWorkspaceFlowPopover()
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

async function selectProject(projectId: string, requestedWorkspaceId?: string) {
  if (
    selectedProjectId.value !== projectId &&
    projectSourcesPanel.value?.dirty &&
    !(await projectSourcesPanel.value.canDiscard())
  )
    return
  pendingProjectWorkspaceTarget = requestedWorkspaceId
    ? { projectId, workspaceId: requestedWorkspaceId }
    : null
  selectedProjectId.value = projectId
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

function writeFailureDetail(fileName: string, error: unknown): string {
  const reason = error instanceof Error && error.message ? ` ${error.message}` : ''
  return t('projectUpdateFailure', { fileName, reason })
}

async function selectWorkspace(projectId: string, workspaceId: string) {
  if (selectedProjectId.value !== projectId) await selectProject(projectId, workspaceId)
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
    await selectWorkspace(focus.projectId, focus.workspaceId)
  } else {
    await selectProject(focus.projectId)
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
      summary: t('projectsViewQoRBaselineUpdated'),
      detail: t('projectsViewNameIsNowTheProjectQoRBaseline', {
        name: payload.workspaceId,
      }),
    })
  } catch (error) {
    console.warn('Failed to update QoR baseline.', error)
    showToast({
      severity: 'warn',
      summary: t('projectsViewQoRBaselineNotUpdated'),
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

async function toggleWorkspaceFlowPopover(projectId: string, workspaceId: string) {
  closeRowActionMenus()
  const wasOpen = workspaceTargetMatches(
    popoverWorkspaceTarget.value,
    projectId,
    workspaceId,
  )
  await selectWorkspace(projectId, workspaceId)
  if (selectedProjectId.value !== projectId) return
  branchDraft.value = null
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
  const container = hubContent.value
  if (!target || !container) return
  const trigger = container.querySelector<HTMLElement>(
    `[data-project-id="${cssEscape(target.projectId)}"][data-workspace-id="${cssEscape(target.workspaceId)}"]`,
  )
  if (!trigger) {
    closeWorkspaceFlowPopover()
    return
  }

  const rect = trigger.getBoundingClientRect()
  const bounds = container.getBoundingClientRect()
  const gap = 8
  const top = Math.max(0, bounds.top) + gap
  const bottom = Math.min(window.innerHeight, bounds.bottom) - gap
  const left = Math.max(0, bounds.left) + gap
  const right = Math.min(window.innerWidth, bounds.right) - gap
  if (bounds.height <= 0 || right <= left) return
  if (rect.bottom <= top || rect.top >= bottom) {
    closeWorkspaceFlowPopover()
    return
  }

  const width = Math.min(336, right - left)
  const below = bottom - rect.bottom - gap
  const above = rect.top - top - gap
  workspacePopoverAbove.value = below < 456 && above > below
  workspacePopoverStyle.value = {
    width: `${width}px`,
    left: `${Math.max(left, Math.min(rect.right - width, right - width))}px`,
    top: `${workspacePopoverAbove.value ? rect.top - gap : rect.bottom + gap}px`,
    maxHeight: `${Math.max(0, Math.min(456, workspacePopoverAbove.value ? above : below))}px`,
  }
}

function toggleProjectActionMenu(projectId: string, event: MouseEvent) {
  const wasOpen = projectActionMenuId.value === projectId
  projectActionMenuId.value = wasOpen ? null : projectId
  workspaceActionMenuTarget.value = null
  closeWorkspaceFlowPopover()
  rowActionMenuPlacement.value = wasOpen
    ? 'below'
    : rowActionMenuPlacementFor(event, ['.project-list'])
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
  workspaceActionMenuTarget.value = wasOpen ? null : { projectId, workspaceId }
  projectActionMenuId.value = null
  closeWorkspaceFlowPopover()
  rowActionMenuPlacement.value = wasOpen
    ? 'below'
    : rowActionMenuPlacementFor(event, [
        '.hub-content',
        '.project-workspaces-panel',
        '.project-list',
      ])
}

function compareWorkspaceWithSelected(workspaceId: string) {
  closeRowActionMenus()
  hub.compare(workspaceId, selectedWorkspaceId.value)
}

function closeRowActionMenus() {
  projectActionMenuId.value = null
  workspaceActionMenuTarget.value = null
  rowActionMenuPlacement.value = 'below'
}

function rowActionMenuPlacementFor(
  event: MouseEvent,
  containers: string[],
): 'above' | 'below' {
  const trigger = event.currentTarget
  if (!(trigger instanceof HTMLElement)) return 'below'
  const triggerRect = trigger.getBoundingClientRect()
  const hubRoot = trigger.closest('.project-hub')
  const containerRect = containers
    .map((selector) => trigger.closest(selector) ?? hubRoot?.querySelector(selector))
    .map((container) => container?.getBoundingClientRect())
    .find((rect) => rect && rect.bottom > rect.top)
  const topBoundary = Math.max(containerRect?.top ?? 0, 0)
  const bottomBoundary = Math.min(
    containerRect?.bottom ?? window.innerHeight,
    window.innerHeight,
  )
  const below = bottomBoundary - triggerRect.bottom
  const above = triggerRect.top - topBoundary
  const workspace = Boolean(workspaceActionMenuTarget.value)
  const placement =
    below < (workspace ? Math.min(420, window.innerHeight * 0.6) : 112) && above > below
      ? 'above'
      : 'below'
  if (workspace)
    workspaceMenuMaxHeight.value =
      'min(420px, 60vh, ' +
      Math.max(0, (placement === 'above' ? above : below) - 8) +
      'px)'
  return placement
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
      summary: t('projectsViewWorkspaceOutputChanged'),
      detail: t('projectsViewReloadTheWorkspaceStepOutputsBeforeCreating'),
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
  if (
    returningToWorkspace.value ||
    (projectSourcesPanel.value?.dirty && !(await projectSourcesPanel.value.canDiscard()))
  )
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
        summary: t('projectsViewWorkspaceReady'),
        detail: t('projectsViewNameIsAvailableInRecentWorkspaces', {
          name: workspace.id,
        }),
        life: 5000,
      })
    }
  } else {
    showToast({
      severity: 'warn',
      summary: t('projectsViewWorkspaceNotOpened'),
      detail: t('projectsViewNameIsNotAvailableYet', { name: workspace.workspacePath }),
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
      summary: t('projectsViewProjectChecked'),
      detail: t('projectsViewTheProjectConsistencyReportHasBeenRefreshed'),
      life: 3000,
    })
  } catch (error) {
    showToast({
      severity: 'warn',
      summary: t('projectsViewProjectCheckFailed'),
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
      title: t('projectsViewSelectProjectFolder'),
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
      summary: t('projectsViewProjectNotImported'),
      detail: t('projectsViewSelectAFolderThatContainsAValid'),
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
            summary: t('projectsViewWorkspaceAlreadyRegistered'),
            detail: t('projectsViewNameIsAlreadyPartOfThisProject', {
              name: result.workspaceId,
            }),
          }
        : {
            severity: 'success',
            summary: t('projectsViewWorkspaceImported'),
            detail: t('projectsViewNameWasImportedIntoThisProject', {
              name: result.workspaceId,
            }),
          },
    )
  } catch (error) {
    console.warn('Failed to import workspace into project.', error)
    showToast({
      severity: 'warn',
      summary: t('projectsViewWorkspaceNotImported'),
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
        project_id: project.projectId,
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
  const workspace = project.workspaces.find((w) => w.id === target.workspaceId)
  if (
    !workspace ||
    workspaceMenu.locked(workspace) ||
    selectedProjectMutationsDisabled.value
  )
    return false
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
      summary: t('projectsViewWorkspaceNotDeleted'),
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
      summary: t('projectsViewWorkspaceNotCreated'),
      detail: t('projectsViewTheProjectDirectoryCouldNotBeInspected'),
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
      projectMpcSpecError.value || t('projectsViewSelectAValidMPCDesignBeforeContinuing')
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
    projectMpcLoadError.value = t('projectsViewUnableToLoadManagedMPCResources')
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
    projectMpcSpecError.value = t('projectsViewTheSelectedMPCIsNoLongerAvailable')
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
      throw new Error(t('projectsViewTheSelectedMPCChangedWhileItsSpecification'))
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
        : t('projectsViewUnableToReadTheSelectedMPCSpecification')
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
      title: t('projectsViewSelectProjectStorageLocation'),
    })
    if (directory) projectRootDraft.value.directory = normalizePath(directory)
  } catch {
    const manualPath =
      typeof window !== 'undefined'
        ? window.prompt(t('projectsViewProjectStorageLocation'))
        : null
    if (manualPath) projectRootDraft.value.directory = normalizePath(manualPath)
  }
}

async function createProjectFolderDraft() {
  const directory = normalizePath(projectRootDraft.value.directory.trim())
  if (!directory) {
    projectRootError.value = t('projectsViewProjectStorageLocationIsRequired')
    return
  }

  if (
    projectRootDraft.value.projectType === 'backend' &&
    projectRootDraft.value.mpcId &&
    isLoadingProjectMpcSpec.value
  ) {
    projectRootError.value = t('projectsViewWaitForTheSelectedMPCSpecificationTo')
    return
  }

  if (
    projectRootDraft.value.projectType === 'backend' &&
    projectRootDraft.value.mpcId &&
    !selectedProjectMpc.value
  ) {
    projectRootError.value =
      projectMpcSpecError.value || t('projectsViewSelectAValidMPCDesignBeforeCreating')
    return
  }

  if (projectRootDraft.value.projectType === 'backend') {
    if (
      !exclusiveDesignFilesReady(
        projectRtlSelection.value.verilog,
        projectRtlSelection.value.filelist,
      )
    ) {
      projectRootError.value = t('projectsViewImportRTLFilesOrAFilelistBefore')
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

const goBack = async () => {
  if (projectSourcesPanel.value?.dirty && !(await projectSourcesPanel.value.canDiscard()))
    return
  const returnRoute = consumeWorkspaceManagementReturnRoute()
  if (returnRoute) {
    void router.replace(returnRoute)
    return
  }
  void router.replace(route.path.startsWith('/workspace/') ? '/workspace/home' : '/')
}

function workspaceCountLabel(count: number): string {
  return t(count === 1 ? 'projectsOneWorkspace' : 'projectsWorkspaces', { count })
}

function projectTypeLabel(projectType: ProjectManifestType): string {
  return projectType === 'frontend' ? t('dashboardFrontend') : t('dashboardBackend')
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
  if (!manifest) throw new Error(t('projectsViewProjectManifestDoesNotExist'))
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
