<template>
  <div
    class="relative flex h-full w-full flex-col items-center overflow-y-auto text-(--text-primary)"
  >
    <div
      class="relative z-10 my-auto flex w-full max-w-4xl shrink-0 flex-col items-center px-5 py-8 sm:px-8"
    >
      <!-- Logo + Title -->
      <div class="mb-6 flex items-center justify-center">
        <div class="relative">
          <div
            class="absolute -inset-4 rounded-full bg-(--accent-color)/10 blur-xl"
          ></div>
          <i class="ri-cpu-line relative text-6xl text-(--accent-color)"></i>
        </div>
        <div class="ml-5 flex flex-col">
          <h1 class="text-4xl font-bold tracking-tight text-(--text-primary)">
            ECOS Studio
          </h1>
        </div>
      </div>

      <!-- Design Tools -->
      <div class="mb-6 w-full max-w-2xl">
        <h3
          class="mb-3 px-1 text-xs font-semibold tracking-wider text-(--text-secondary) uppercase"
        >
          Design Tools
        </h3>
        <div class="grid grid-cols-2 gap-4">
          <!-- Frontend Design -->
          <button
            @click="navigateToFE"
            class="group flex cursor-pointer flex-col items-center justify-center rounded-xl border border-(--border-color) bg-(--bg-secondary) py-8 transition-all duration-200 hover:scale-[1.02] hover:border-(--accent-color) hover:shadow-(--accent-color)/5 hover:shadow-lg"
          >
            <div
              class="mb-3 flex h-12 w-12 items-center justify-center rounded-xl bg-(--bg-primary)"
            >
              <i
                class="ri-code-s-slash-line text-2xl text-(--text-secondary) transition-colors group-hover:text-(--accent-color)"
              ></i>
            </div>
            <span class="mb-1 text-sm font-medium text-(--text-primary)"
              >Frontend Design</span
            >
            <span class="text-xs text-(--text-secondary)"
              >RTL / Verilog / SystemVerilog</span
            >
          </button>
          <!-- Backend Design -->
          <button
            @click="navigateToECC"
            class="group flex cursor-pointer flex-col items-center justify-center rounded-xl border border-(--border-color) bg-(--bg-secondary) py-8 transition-all duration-200 hover:scale-[1.02] hover:border-(--accent-color) hover:shadow-(--accent-color)/5 hover:shadow-lg"
          >
            <div
              class="mb-3 flex h-12 w-12 items-center justify-center rounded-xl bg-(--bg-primary) transition-colors group-hover:bg-(--accent-color)/10"
            >
              <i
                class="ri-cpu-line text-2xl text-(--text-secondary) transition-colors group-hover:text-(--accent-color)"
              ></i>
            </div>
            <span class="mb-1 text-sm font-medium text-(--text-primary)"
              >Backend Design</span
            >
            <span class="text-xs text-(--text-secondary)">Synthesis → P&R → GDS</span>
          </button>
        </div>
      </div>

      <div class="mb-6 grid w-full max-w-2xl gap-3">
        <section
          aria-labelledby="environment-readiness-heading"
          class="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-lg border border-(--border-color) bg-(--bg-secondary) px-4 py-3"
        >
          <div>
            <h2 id="environment-readiness-heading" class="text-sm font-semibold">
              Environment readiness
            </h2>
            <p
              class="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-xs text-(--text-secondary)"
            >
              <span v-if="pluginStore.error">Resource status unavailable</span>
              <template v-else-if="resourcesReady || pluginStore.resources.length">
                <span>{{ resourceCounts.installed }} installed</span>
                <span>{{ resourceCounts.missing }} missing</span>
                <span>{{ resourceCounts.updates }} with updates</span>
                <span v-if="resourceCounts.attention">
                  {{ resourceCounts.attention }} need attention
                </span>
              </template>
              <span v-else>Checking resources…</span>
            </p>
          </div>
          <button
            type="button"
            class="home-link flex items-center gap-2 rounded-md border border-(--border-color) px-3 py-2 text-xs font-medium"
            @click="navigateToTools"
          >
            <i class="ri-tools-line" aria-hidden="true"></i>
            Resource Manager
            <i class="ri-arrow-right-s-line" aria-hidden="true"></i>
          </button>
        </section>

        <button
          type="button"
          @click="navigateToMpcResources"
          class="home-link flex w-full items-center gap-3 rounded-lg border border-(--border-color) bg-(--bg-secondary) px-4 py-3 text-left"
        >
          <i
            class="ri-layout-grid-line text-lg text-(--accent-color)"
            aria-hidden="true"
          ></i>
          <span class="min-w-0 flex-1">
            <span class="block text-sm font-medium">MPC Resources</span>
            <span class="block text-xs text-(--text-secondary)"
              >Templates and core constraints</span
            >
          </span>
          <i
            class="ri-arrow-right-s-line text-lg text-(--text-secondary)"
            aria-hidden="true"
          ></i>
        </button>
      </div>

      <section
        v-if="recentWorkspaces.length"
        aria-labelledby="recent-workspaces-heading"
        class="mb-6 w-full max-w-2xl"
      >
        <h2 id="recent-workspaces-heading" class="mb-2 px-1 text-sm font-semibold">
          Recent projects and workspaces
        </h2>
        <ul
          class="divide-y divide-(--border-color) overflow-hidden rounded-lg border border-(--border-color) bg-(--bg-secondary)"
        >
          <li v-for="project in recentWorkspaces" :key="project.id">
            <button
              type="button"
              class="home-link flex w-full items-center gap-3 px-4 py-2 text-left"
              :title="project.path"
              :disabled="openingWorkspace || project.workspaceRecognized === false"
              @click="openRecentWorkspace(project)"
            >
              <i class="ri-folder-line text-(--accent-color)" aria-hidden="true"></i>
              <span class="min-w-0 flex-1 truncate text-sm font-medium">{{
                project.name
              }}</span>
              <span class="text-xs text-(--text-secondary)">
                {{
                  project.workspaceRecognized === false
                    ? 'Unavailable'
                    : project.designTool === 'frontend'
                      ? 'Frontend'
                      : 'Backend'
                }}
              </span>
              <i
                v-if="project.workspaceRecognized !== false"
                class="ri-arrow-right-s-line text-(--text-secondary)"
                aria-hidden="true"
              ></i>
            </button>
          </li>
        </ul>
      </section>

      <!-- ECC command line tools: install, reinstall, and uninstall -->
      <CliInstallerCard class="mb-6 w-full max-w-2xl" />

      <!-- Project Management entry -->
      <button
        @click="navigateToProjects"
        class="project-management-entry group flex cursor-pointer items-center gap-3 rounded-xl border border-dashed border-(--border-color) px-6 py-3 text-(--text-secondary) transition-all duration-200 hover:border-(--accent-color) hover:text-(--accent-color)"
      >
        <i
          class="ri-folder-settings-line text-lg transition-colors group-hover:text-(--accent-color)"
        ></i>
        <span class="text-sm font-medium">Project Management</span>
        <i
          class="ri-arrow-right-s-line text-lg transition-transform group-hover:translate-x-0.5"
        ></i>
      </button>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import CliInstallerCard from '@/components/CliInstallerCard.vue'
import { useWorkspace } from '@/composables/useWorkspace'
import { usePluginStore } from '@/stores/pluginStore'
import type { Project } from '@/types'
import {
  resolveProjectRouteContextForWorkspace,
  workspaceRouteQueryFromProjectContext,
} from '@/utils/projectManifestRegistration'

const router = useRouter()
const pluginStore = usePluginStore()
const { currentProject, recentProjects, openProject } = useWorkspace()
const resourcesReady = ref(false)
const openingWorkspace = ref(false)

const recentWorkspaces = computed(() => recentProjects.value.slice(0, 3))
const resourceCounts = computed(() => {
  const counts = { installed: 0, missing: 0, updates: 0, attention: 0 }
  for (const { status } of pluginStore.resources) {
    if (status === 'installed') counts.installed += 1
    else if (status === 'available' || status === 'missing') counts.missing += 1
    else if (status === 'update_available') counts.updates += 1
    else if (status === 'invalid' || status === 'error') counts.attention += 1
  }
  return counts
})

onMounted(async () => {
  await pluginStore.fetchTools({ silent: true })
  resourcesReady.value = true
})

const navigateToECC = () => router.push('/ecc')
const navigateToFE = () => router.push('/fe')
const navigateToProjects = () => router.push('/projects')
const navigateToTools = () => router.push('/tools')
const navigateToMpcResources = () => router.push('/mpc')

async function openRecentWorkspace(project: Project): Promise<void> {
  if (openingWorkspace.value) return
  openingWorkspace.value = true
  try {
    if (!(await openProject(project))) return
    if (project.designTool === 'frontend') {
      await router.push('/workspace')
      return
    }
    const workspacePath = currentProject.value?.path ?? project.path
    const projectContext = await resolveProjectRouteContextForWorkspace(workspacePath)
    await router.push({
      path: '/workspace/home',
      query: workspaceRouteQueryFromProjectContext(workspacePath, projectContext),
    })
  } finally {
    openingWorkspace.value = false
  }
}
</script>

<style scoped>
.home-link:enabled {
  cursor: pointer;
}

.home-link:enabled:hover {
  background: color-mix(in srgb, var(--accent-color) 8%, var(--bg-secondary));
}

.home-link:focus-visible {
  outline: 2px solid var(--accent-color);
  outline-offset: -2px;
}
</style>
