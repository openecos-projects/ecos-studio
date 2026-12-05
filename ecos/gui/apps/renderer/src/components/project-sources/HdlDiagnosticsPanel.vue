<script setup lang="ts">
import { computed, ref, shallowRef, watch } from 'vue'
import type { ProjectSourceFileEntry } from '@ecos-studio/shared'
import { studioSourcesApi } from '@/api/studioSources'
import { useI18n } from '@/i18n'
import { readProjectManagementManifest } from '@/utils/projectManagementRead'
import {
  analyzeProjectSources,
  isHdlCheckSource,
  type HdlDiagnostic,
} from './hdlDiagnostics'

const props = defineProps<{
  projectRoot: string
  files: readonly ProjectSourceFileEntry[]
  listing: boolean
  partialListing: boolean
  saveRevision: number
}>()
const emit = defineEmits<{ jump: [file: string, line: number] }>()
const { locale } = useI18n()
const text = (en: string, zh: string) => (locale.value === 'zh-CN' ? zh : en)
const expanded = ref(false)
const scanRevision = ref(0)
const loading = ref(false)
const partial = ref(false)
const result = shallowRef<ReturnType<typeof analyzeProjectSources>>()
const MAX_FILES = 96
const MAX_FILE_BYTES = 512 * 1024
const MAX_BYTES = 4 * 1024 * 1024
const BATCH_SIZE = 8
const MAX_VISIBLE_DIAGNOSTICS = 100

watch(
  () => props.saveRevision,
  () => {
    scanRevision.value++
  },
)
watch(
  () => props.projectRoot,
  () => {
    expanded.value = false
    scanRevision.value = 0
  },
)
watch(
  [
    scanRevision,
    () => props.projectRoot,
    () => props.files,
    () => props.listing,
    () => props.partialListing,
  ],
  async ([revision, root, files, listing, partialListing], _, onCleanup) => {
    let current = true
    onCleanup(() => {
      current = false
    })
    result.value = undefined
    partial.value = false
    loading.value = revision > 0 && !!root
    if (!loading.value || listing) return

    let incomplete = partialListing
    let incompleteRtl = partialListing
    let budget = MAX_BYTES
    const candidates = files.filter(isHdlCheckSource)
    const selected: ProjectSourceFileEntry[] = []
    for (const file of candidates) {
      if (
        file.sizeBytes <= MAX_FILE_BYTES &&
        file.sizeBytes <= budget &&
        selected.length < MAX_FILES
      ) {
        budget -= file.sizeBytes
        selected.push(file)
      } else {
        incomplete = true
        incompleteRtl ||= file.category === 'rtl'
      }
    }
    const manifest = readProjectManagementManifest(root).catch(() => null)
    const inputs: Parameters<typeof analyzeProjectSources>[0] = []
    let remaining = MAX_BYTES
    for (let i = 0; i < selected.length && current; i += BATCH_SIZE) {
      const batch = await Promise.all(
        selected.slice(i, i + BATCH_SIZE).map(async ({ relativePath, category }) => {
          const file = await studioSourcesApi
            .readFile(root, relativePath)
            .catch(() => null)
          return { file, relativePath, category }
        }),
      )
      for (const { file, relativePath, category } of batch) {
        if (file && file.sizeBytes <= MAX_FILE_BYTES && file.sizeBytes <= remaining) {
          remaining -= file.sizeBytes
          inputs.push({ relativePath, category, content: file.content })
        } else {
          incomplete = true
          incompleteRtl ||= category === 'rtl'
        }
      }
    }
    const project = await manifest
    if (!current) return
    result.value = analyzeProjectSources(inputs, {
      topModule: incompleteRtl ? undefined : project?.base_design.top_module,
    })
    partial.value = incomplete
    loading.value = false
  },
)

const diagnostics = computed(() => result.value?.diagnostics ?? [])
const errors = computed(
  () => diagnostics.value.filter(({ severity }) => severity === 'error').length,
)
const status = computed(() => {
  if (loading.value) return text('Checking…', '正在检查…')
  if (!result.value) return ''
  if (diagnostics.value.length) {
    const warnings = diagnostics.value.length - errors.value
    return text(
      errors.value + ' errors, ' + warnings + ' warnings',
      errors.value + ' 个错误，' + warnings + ' 个警告',
    )
  }
  const modules = result.value.modules.length
  return text(
    modules + ' modules · ' + (partial.value ? 'Partial' : 'Clean'),
    modules + ' 个模块 · ' + (partial.value ? '部分检查' : '无问题'),
  )
})

function toggle() {
  expanded.value = !expanded.value
  if (expanded.value) scanRevision.value++
}

function message(diagnostic: HdlDiagnostic) {
  return text(diagnostic.messageEn, diagnostic.messageZh)
}
</script>

<template>
  <div class="hdl-check">
    <button
      type="button"
      class="hdl-check-toggle"
      :aria-expanded="expanded"
      @click="toggle"
    >
      {{ text('HDL Check', 'HDL 检查') }}{{ status ? ': ' + status : '' }}
    </button>
    <div v-if="expanded" class="hdl-check-details" :aria-busy="loading">
      <p v-if="loading || !diagnostics.length" role="status">
        {{
          loading
            ? text('Checking saved project files…', '正在检查已保存的项目文件…')
            : text('No diagnostics in scanned files.', '已检查的文件中没有诊断结果。')
        }}
      </p>
      <ul v-else>
        <li
          v-for="(diagnostic, index) in diagnostics.slice(0, MAX_VISIBLE_DIAGNOSTICS)"
          :key="index"
        >
          <button
            type="button"
            class="hdl-diagnostic"
            @click="emit('jump', diagnostic.file, diagnostic.line)"
          >
            <span :class="diagnostic.severity">{{
              diagnostic.severity === 'error'
                ? text('Error', '错误')
                : text('Warning', '警告')
            }}</span>
            <code>{{ diagnostic.file }}:{{ diagnostic.line }}</code>
            <span>{{ message(diagnostic) }}</span>
          </button>
        </li>
      </ul>
      <p v-if="partial || diagnostics.length > MAX_VISIBLE_DIAGNOSTICS" role="status">
        {{
          text(
            'Some files or results are outside the check limits.',
            '部分文件或结果超出检查范围。',
          )
        }}
      </p>
    </div>
  </div>
</template>

<style scoped>
.hdl-check {
  border-bottom: 1px solid var(--border-subtle);
  font-size: 0.8rem;
}

.hdl-check .hdl-check-toggle,
.hdl-check .hdl-diagnostic {
  border: 0;
  border-radius: 0;
  background: transparent;
  text-align: left;
}

.hdl-check-toggle {
  padding: 0.4rem 0.75rem;
}

.hdl-check-details {
  max-height: 11rem;
  overflow: auto;
}

.hdl-check-details ul {
  margin: 0;
  padding: 0;
  list-style: none;
}

.hdl-check-details p {
  margin: 0.4rem 0.75rem;
  color: var(--text-secondary);
}

.hdl-check .hdl-diagnostic {
  display: flex;
  flex-wrap: wrap;
  gap: 0.25rem 0.6rem;
  width: 100%;
  padding: 0.3rem 0.75rem;
  overflow-wrap: anywhere;
}

.hdl-check :is(.hdl-check-toggle, .hdl-diagnostic):hover {
  background: var(--accent-soft);
}

.hdl-diagnostic .error {
  color: var(--danger-color);
}

.hdl-diagnostic .warning {
  color: var(--warning-color);
}
</style>
