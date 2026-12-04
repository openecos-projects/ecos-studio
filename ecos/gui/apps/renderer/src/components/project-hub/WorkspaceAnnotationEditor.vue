<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { WorkspaceAnnotation } from '@ecos-studio/shared'
import { useProjectHubI18n } from './projectHubI18n'

const props = defineProps<{
  annotation?: WorkspaceAnnotation
  disabled?: boolean
  compact?: boolean
}>()
const emit = defineEmits<{ save: [annotation: WorkspaceAnnotation] }>()
const t = useProjectHubI18n()
const note = ref('')
const tag = ref('')
const editing = ref(false)
const draftTags = ref<string[]>([])
const tags = computed(() =>
  props.compact ? draftTags.value : (props.annotation?.tags ?? []),
)
watch(
  () => props.annotation,
  (value) => {
    if (!props.compact || !editing.value) note.value = value?.note ?? ''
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
  if (!tags.value.some((item) => item.toLowerCase() === value.toLowerCase()))
    setTags([...tags.value, value])
  tag.value = ''
}

function setTags(values: string[]) {
  if (props.compact) draftTags.value = values
  else update({ tags: values })
}

function edit() {
  note.value = props.annotation?.note ?? ''
  draftTags.value = [...(props.annotation?.tags ?? [])]
  tag.value = ''
  editing.value = true
}

function save() {
  if (props.compact) {
    addTag()
    update({ note: note.value, tags: draftTags.value })
    editing.value = false
  } else {
    update({ note: note.value })
  }
}
</script>

<template>
  <section
    class="hub-card tech-card"
    :class="{ 'annotation-compact': compact }"
    :aria-label="t('annotations')"
  >
    <header class="hub-row hub-between" :class="{ 'annotation-strip': compact }">
      <template v-if="compact">
        <div v-if="annotation?.tags.length" class="annotation-tags">
          <span v-for="value in annotation.tags" :key="value" class="hub-chip">
            {{ value }}
          </span>
        </div>
        <span class="annotation-preview" :title="annotation?.note">
          {{ annotation?.note?.trim() || t('addWorkspaceNote') }}
        </span>
      </template>
      <h2 v-else>{{ t('annotations') }}</h2>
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
      <button v-if="compact && !editing" type="button" :disabled="disabled" @click="edit">
        {{ t('edit') }}
      </button>
    </header>
    <template v-if="!compact || editing">
      <form class="hub-row" @submit.prevent="addTag">
        <span v-for="value in tags" :key="value" class="hub-chip">
          {{ value }}
          <button
            type="button"
            :disabled="disabled"
            :aria-label="`${t('removeTag')} ${value}`"
            @click="setTags(tags.filter((item) => item !== value))"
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
      <div :class="{ 'hub-row': compact }">
        <button
          type="button"
          :disabled="disabled || (!compact && note === (annotation?.note ?? ''))"
          @click="save"
        >
          {{ t('save') }}
        </button>
        <button v-if="compact" type="button" @click="editing = false">
          {{ t('cancel') }}
        </button>
      </div>
    </template>
  </section>
</template>

<style scoped>
.annotation-compact {
  gap: 8px;
  padding: 4px 8px;
}

.annotation-strip {
  flex-wrap: nowrap;
  gap: 6px;
}

.annotation-strip button {
  flex: none;
  min-height: 24px;
  padding-block: 0;
  font-size: 11px;
}

.annotation-tags {
  display: flex;
  flex: 0 1 auto;
  gap: 4px;
  max-width: 45%;
  overflow-x: auto;
  white-space: nowrap;
}

.annotation-preview {
  flex: 1;
  overflow: hidden;
  color: var(--text-secondary);
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
