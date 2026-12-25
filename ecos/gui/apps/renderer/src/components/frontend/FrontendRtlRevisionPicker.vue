<script setup lang="ts">
import { onMounted, ref } from 'vue'
import type { FrontendRtlRevision } from '@ecos-studio/shared'
import { getDesktopApi } from '@/platform/desktop'

const props = defineProps<{ projectRoot: string; locked: boolean }>()
const revision = defineModel<string>({ required: true })
const history = ref<FrontendRtlRevision[]>([])
const loading = ref(false)
const error = ref('')

async function loadHistory() {
  loading.value = true
  error.value = ''
  try {
    history.value = await getDesktopApi().workspace.frontendRtlHistory(props.projectRoot)
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    loading.value = false
  }
}

onMounted(loadHistory)
</script>

<template>
  <section class="mb-5 space-y-2 text-sm text-(--text-primary)">
    <label class="block space-y-2">
      <span class="font-semibold">RTL Version</span>
      <select
        v-model="revision"
        aria-label="RTL Version"
        :disabled="loading || locked"
        class="block w-full truncate rounded-lg border border-(--border-color) bg-(--bg-primary) px-3 py-2.5"
      >
        <option value="">Working tree · Current project sources</option>
        <option
          v-if="revision && !history.some((item) => item.id === revision)"
          :value="revision"
        >
          {{ revision }}
        </option>
        <option v-for="item in history" :key="item.id" :value="item.id" :title="item.id">
          {{ item.id.slice(0, 8) }} · {{ item.message.split('\n')[0] }}
        </option>
      </select>
    </label>
    <p class="text-xs text-(--text-secondary)">
      <template v-if="revision">
        The workspace uses a read-only copy of this commit in origin/. Edits to the
        working tree leave this copy unchanged.
      </template>
      <template v-else>
        This workspace follows the project's shared RTL files.
        <span v-if="!loading && !error && !history.length">
          Commit a version from Src to make it available here.
        </span>
      </template>
    </p>
    <p v-if="loading" role="status">Loading RTL history…</p>
    <p v-else-if="error" role="alert" class="text-(--danger-color)">
      Could not load RTL history. {{ error }}
      <button type="button" class="underline" @click="loadHistory">Retry</button>
    </p>
  </section>
</template>
