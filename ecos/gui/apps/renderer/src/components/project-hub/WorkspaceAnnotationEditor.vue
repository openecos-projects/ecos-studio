<script setup lang="ts">
import { ref, watch } from 'vue'
import type { WorkspaceAnnotation } from '@ecos-studio/shared'
import { useProjectHubI18n } from './projectHubI18n'

const props = defineProps<{ annotation?: WorkspaceAnnotation; disabled?: boolean }>()
const emit = defineEmits<{ save: [annotation: WorkspaceAnnotation] }>()
const t = useProjectHubI18n()
const note = ref('')
const tag = ref('')
watch(
  () => props.annotation,
  (value) => {
    note.value = value?.note ?? ''
  },
  { immediate: true },
)

function update(patch: Partial<WorkspaceAnnotation>) {
  emit('save', {
    tags: [],
    note: '',
    pinned: false,
    ...props.annotation,
    ...patch,
    updatedAt: new Date().toISOString(),
  })
}

function addTag() {
  const value = tag.value.trim()
  if (!value) return
  const tags = props.annotation?.tags ?? []
  if (!tags.some((item) => item.toLowerCase() === value.toLowerCase()))
    update({ tags: [...tags, value] })
  tag.value = ''
}
</script>

<template>
  <section class="hub-card tech-card">
    <header class="hub-row hub-between">
      <h2>{{ t('annotations') }}</h2>
      <button
        type="button"
        :disabled="disabled"
        :aria-pressed="annotation?.pinned ?? false"
        @click="update({ pinned: !annotation?.pinned })"
      >
        <i
          :class="annotation?.pinned ? 'ri-lock-line' : 'ri-lock-unlock-line'"
          aria-hidden="true"
        />
        {{ t(annotation?.pinned ? 'pinned' : 'pin') }}
      </button>
    </header>
    <form class="hub-row" @submit.prevent="addTag">
      <span v-for="value in annotation?.tags" :key="value" class="hub-chip">
        {{ value }}
        <button
          type="button"
          :disabled="disabled"
          :aria-label="`${t('removeTag')} ${value}`"
          @click="
            update({ tags: annotation?.tags.filter((item) => item !== value) ?? [] })
          "
        >
          ×
        </button>
      </span>
      <input
        v-model="tag"
        :aria-label="t('tag')"
        :placeholder="t('tag')"
        maxlength="40"
        :disabled="disabled"
      />
      <button type="submit" :disabled="disabled || !tag.trim()">
        + {{ t('addTag') }}
      </button>
    </form>
    <label class="hub-field"
      ><span>{{ t('notes') }}</span
      ><textarea v-model="note" rows="3" :disabled="disabled" />
    </label>
    <button
      type="button"
      :disabled="disabled || note === (annotation?.note ?? '')"
      @click="update({ note })"
    >
      {{ t('save') }}
    </button>
  </section>
</template>
