<script setup lang="ts">
import { onMounted, onBeforeUnmount, ref } from 'vue'
import { useThemeStore } from '@/stores/themeStore'
import { frontendSourceLanguageForPath } from '../frontendSourceLanguage'
const props = defineProps<{ path: string; text: string }>()
const host = ref<HTMLElement>()
const error = ref(false)
const theme = useThemeStore()
let dispose: (() => void) | undefined
onMounted(async () => {
  try {
    const runtime = await import('../monacoRuntime')
    if (!host.value) return
    const monaco = runtime.getMonacoRuntime(theme.themeName === 'dark' ? 'dark' : 'light')
    const editor = monaco.editor.create(host.value, {
      value: props.text,
      language: frontendSourceLanguageForPath(props.path),
      readOnly: true,
      ariaLabel: 'Project source preview',
      automaticLayout: true,
      links: false,
      minimap: { enabled: false },
      fontSize: 13,
      lineHeight: 21,
      scrollBeyondLastLine: false,
      padding: { top: 14, bottom: 12 },
      stickyScroll: { enabled: false },
    })
    dispose = () => editor.dispose()
  } catch {
    error.value = true
  }
})
onBeforeUnmount(() => dispose?.())
</script>
<template>
  <pre v-if="error" class="overflow-auto p-4 text-xs">{{ text }}</pre>
  <div v-else ref="host" class="min-h-0 min-w-0 overflow-hidden"></div>
</template>
