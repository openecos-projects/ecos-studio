<template>
  <details
    class="rounded-xl border border-(--border-color) bg-(--bg-secondary)/20 p-3"
    @toggle="loadCatalog"
  >
    <summary class="cursor-pointer text-sm font-semibold">
      {{ t('mpcTemplate') }}
      <span v-if="modelValue" class="ml-2 font-normal text-(--text-secondary)">
        {{ modelValue.display_name }} / {{ modelValue.design.design_name }}
      </span>
    </summary>
    <div class="mt-3 grid gap-2">
      <p v-if="loading" class="text-xs text-(--text-secondary)">
        {{ t('loadingResources') }}
      </p>
      <label v-else class="grid gap-1 text-sm">
        {{ t('mpcPackage') }}
        <select
          v-model="resourceId"
          class="rounded-lg border border-(--border-color) bg-(--bg-primary) p-2"
          @change="selectResource(($event.target as HTMLSelectElement).value)"
        >
          <option value="">{{ t('noMpcTemplate') }}</option>
          <option
            v-for="resource in resources"
            :key="resource.resource_id"
            :value="resource.resource_id"
          >
            {{ resource.display_name }} v{{ resource.installed_version }}
          </option>
        </select>
      </label>
      <label v-if="designs.length > 1" class="grid gap-1 text-sm">
        {{ t('mpcDesign') }}
        <select
          :value="modelValue?.design.index"
          class="rounded-lg border border-(--border-color) bg-(--bg-primary) p-2"
          @change="selectDesign(Number(($event.target as HTMLSelectElement).value))"
        >
          <option
            data-user-content
            v-for="design in designs"
            :key="design.index"
            :value="design.index"
          >
            {{ design.designName }}
          </option>
        </select>
      </label>
      <p v-if="reading" class="text-xs text-(--text-secondary)">
        {{ t('loadingMpcTemplate') }}
      </p>
      <p v-if="error" role="alert" class="text-xs text-(--error-color)">{{ error }}</p>
    </div>
  </details>
  <p v-if="restoreError" role="alert" class="text-xs text-(--error-color)">
    {{ restoreError }}
  </p>
</template>

<script setup lang="ts">
import { onBeforeUnmount, ref, watch } from 'vue'
import type { ProjectManifestMpc } from '@ecos-studio/shared'
import { useI18n } from '@/i18n'
import { listResourcesApi, readMpcSpecApi } from '@/api/plugin'
import { projectMpcOptionFromResource } from '@/utils/backendProjectManagement'
import {
  createProjectManifestMpcSnapshot,
  parseMpcSpecDesigns,
  type MpcSpecDesign,
} from '@/utils/mpcSpec'

const modelValue = defineModel<ProjectManifestMpc | null>({ required: true })
const { t } = useI18n()
const resources = ref<NonNullable<ReturnType<typeof projectMpcOptionFromResource>>[]>([])
const designs = ref<MpcSpecDesign[]>([])
const resourceId = ref<string | null>(modelValue.value?.resource_id ?? '')
const loading = ref(false)
const reading = defineModel<boolean>('pending', { required: true })
const restoreError = defineModel<string>('restoreError', { required: true })
const error = ref('')
let catalogLoaded = false
let selectionGeneration = 0

async function loadCatalog(event: Event) {
  if (!(event.target as HTMLDetailsElement).open || catalogLoaded || loading.value) return
  loading.value = true
  error.value = ''
  try {
    resources.value = (await listResourcesApi()).flatMap((resource) => {
      const candidate = projectMpcOptionFromResource(resource)
      return candidate ? [candidate] : []
    })
    catalogLoaded = true
  } catch (cause) {
    error.value = t('mpcReadError', { error: String(cause) })
  } finally {
    loading.value = false
  }
}

async function selectResource(id: string, savedSelection?: ProjectManifestMpc) {
  const generation = ++selectionGeneration
  resourceId.value = id
  designs.value = []
  error.value = ''
  if (!id) restoreError.value = ''
  const resource =
    savedSelection ?? resources.value.find((item) => item.resource_id === id)
  reading.value = Boolean(resource)
  if (!savedSelection) modelValue.value = null
  if (!resource) return

  let loaded = false
  try {
    const result = await readMpcSpecApi(id)
    if (generation !== selectionGeneration) return
    if (
      result.resource_id !== resource.resource_id ||
      result.installed_version !== resource.installed_version ||
      result.spec_path.replace(/\\/g, '/') !== resource.spec_path
    ) {
      error.value = t('mpcTemplateChanged')
      return
    }
    const availableDesigns = parseMpcSpecDesigns(result.spec)
    if (savedSelection) {
      const design = availableDesigns.find(
        (item) => item.index === savedSelection.design.index,
      )
      if (
        !design ||
        design.designName !== savedSelection.design.design_name ||
        design.directory !== savedSelection.design.directory ||
        JSON.stringify(design.coreTemplate) !==
          JSON.stringify(savedSelection.core_template)
      ) {
        error.value = t('mpcTemplateChanged')
        return
      }
    }
    designs.value = availableDesigns
    if (!savedSelection) selectDesign(designs.value[0].index)
    restoreError.value = ''
    loaded = true
  } catch (cause) {
    if (generation === selectionGeneration)
      error.value = t('mpcReadError', { error: String(cause) })
  } finally {
    if (generation === selectionGeneration) {
      if (!loaded) {
        if (savedSelection) {
          restoreError.value = error.value
          error.value = ''
          modelValue.value = null
        }
        resourceId.value = savedSelection || restoreError.value ? null : ''
      }
      reading.value = false
    }
  }
}

function selectDesign(index: number) {
  const resource =
    modelValue.value?.resource_id === resourceId.value
      ? modelValue.value
      : resources.value.find((item) => item.resource_id === resourceId.value)
  const design = designs.value.find((item) => item.index === index)
  if (resource && design)
    modelValue.value = createProjectManifestMpcSnapshot(resource, design)
}

watch(
  modelValue,
  (selection) => {
    if (
      selection &&
      (resourceId.value !== selection.resource_id || !designs.value.length)
    )
      void selectResource(selection.resource_id, selection)
  },
  { immediate: true },
)

onBeforeUnmount(() => {
  selectionGeneration += 1
  reading.value = false
  restoreError.value = ''
})
</script>
