<template>
  <div
    class="relative flex h-full w-full flex-col items-center justify-center overflow-hidden text-(--text-primary)"
  >
    <div class="relative z-10 flex w-full max-w-4xl flex-col items-center px-8">
      <!-- Logo + Title -->
      <div class="mb-10 flex items-center justify-center">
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
      <div class="mb-8 w-full max-w-2xl">
        <h3
          class="mb-3 px-1 text-xs font-semibold tracking-wider text-(--text-secondary) uppercase"
        >
          Design Tools
        </h3>
        <div class="grid grid-cols-2 gap-4">
          <!-- Frontend Design -->
          <button
            type="button"
            @click="navigateToFE"
            class="group flex cursor-pointer flex-col items-center justify-center rounded-xl border border-(--border-color) bg-(--bg-secondary) py-8 transition-[color,background-color,border-color,transform] duration-fast ease-standard hover:-translate-y-0.5 hover:border-(--accent-color) active:translate-y-0"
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
            type="button"
            @click="navigateToECC"
            class="group flex cursor-pointer flex-col items-center justify-center rounded-xl border border-(--border-color) bg-(--bg-secondary) py-8 transition-[color,background-color,border-color,transform] duration-fast ease-standard hover:-translate-y-0.5 hover:border-(--accent-color) active:translate-y-0"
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

      <!-- Quick links -->
      <div class="mb-8 w-full max-w-2xl">
        <div class="grid grid-cols-2 gap-4">
          <div>
            <div class="space-y-2">
              <button
                @click="navigateToTools"
                class="group flex w-full cursor-pointer items-center gap-3 rounded-lg border border-(--border-color) bg-(--bg-secondary) px-4 py-3 text-left transition hover:border-(--accent-color)"
              >
                <i class="ri-tools-line text-lg text-(--accent-color)"></i>
                <span class="min-w-0 flex-1">
                  <span class="block text-sm font-medium text-(--text-primary)"
                    >Resource Manager</span
                  >
                  <span class="block truncate text-xs text-(--text-secondary)"
                    >EDA tools and PDKs</span
                  >
                </span>
                <span
                  v-if="resourceUpdateCount > 0"
                  class="motion-tabular rounded-full bg-amber-500/15 px-2 py-0.5 text-xs font-semibold text-amber-400"
                  title="Updates available"
                >
                  {{ resourceUpdateCount }}
                </span>
                <i
                  class="ri-arrow-right-s-line text-lg text-(--text-secondary) transition-colors group-hover:text-(--accent-color)"
                ></i>
              </button>

              <div
                aria-disabled="true"
                class="flex min-h-12 cursor-not-allowed items-center gap-3 rounded-lg border border-(--border-color) px-4 py-3 text-(--text-secondary) opacity-55"
              >
                <i class="ri-puzzle-line text-lg" aria-hidden="true"></i>
                <span class="flex-1 text-sm">IP Catalog</span>
                <span
                  class="rounded-full border border-(--border-color) px-2 py-0.5 text-[10px] font-medium"
                >
                  Coming soon
                </span>
              </div>
            </div>
          </div>

          <div>
            <div class="space-y-2">
              <button
                type="button"
                @click="navigateToMpcResources"
                class="group flex w-full cursor-pointer items-center gap-3 rounded-lg border border-(--border-color) bg-(--bg-secondary) px-4 py-3 text-left transition-colors hover:border-(--accent-color)"
              >
                <i class="ri-layout-grid-line text-lg text-(--accent-color)"></i>
                <span class="min-w-0 flex-1">
                  <span class="block text-sm font-medium text-(--text-primary)"
                    >MPC Resources</span
                  >
                  <span class="block truncate text-xs text-(--text-secondary)"
                    >Templates and core constraints</span
                  >
                </span>
                <i
                  class="ri-arrow-right-s-line text-lg text-(--text-secondary) transition-colors group-hover:text-(--accent-color)"
                ></i>
              </button>

              <div
                aria-disabled="true"
                class="flex min-h-12 cursor-not-allowed items-center gap-3 rounded-lg border border-(--border-color) px-4 py-3 text-(--text-secondary) opacity-55"
              >
                <i class="ri-bar-chart-box-line text-lg" aria-hidden="true"></i>
                <span class="flex-1 text-sm">Benchmarks</span>
                <span
                  class="rounded-full border border-(--border-color) px-2 py-0.5 text-[10px] font-medium"
                >
                  Coming soon
                </span>
              </div>
            </div>
          </div>
        </div>
      </div>
      <!-- ECC command line tools: install, reinstall, and uninstall -->
      <CliInstallerCard class="mb-8 w-full max-w-2xl" />

      <!-- Project Management entry -->
      <button
        @click="navigateToProjects"
        class="project-management-entry group flex cursor-pointer items-center gap-3 rounded-xl border border-dashed border-(--border-color) px-6 py-3 text-(--text-secondary) transition hover:border-(--accent-color) hover:text-(--accent-color)"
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
import { computed, onMounted } from 'vue'
import { useRouter } from 'vue-router'
import CliInstallerCard from '@/components/CliInstallerCard.vue'
import { usePluginStore } from '@/stores/pluginStore'

const router = useRouter()
const pluginStore = usePluginStore()

const resourceUpdateCount = computed(
  () =>
    pluginStore.resources.filter((resource) => resource.status === 'update_available')
      .length,
)

onMounted(() => {
  // Home is the landing view: a silent fetch registers the push subscriptions
  // (resources-changed / updates-detected) and feeds the update badge.
  void pluginStore.fetchTools({ silent: true })
})

const navigateToECC = () => router.push('/ecc')
const navigateToFE = () => router.push('/fe')
const navigateToProjects = () => router.push('/projects')
const navigateToTools = () => router.push('/tools')
const navigateToMpcResources = () => router.push('/mpc')
</script>
