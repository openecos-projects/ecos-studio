<script setup lang="ts">
import { ref, watch } from 'vue'
import { useEcosupStore } from '@/stores/ecosupStore'
import EcosupProgress from './EcosupProgress.vue'
import { useI18n } from '@/i18n'
const { t } = useI18n()
const ecosup = useEcosupStore()
const dismissed = ref(false)
watch(
  () => ecosup.state.missing,
  () => {
    dismissed.value = false
  },
)
</script>
<template>
  <aside v-if="ecosup.state.missing && !dismissed" role="alert" class="surface-popover">
    <strong>ICS55 9T · {{ ecosup.state.missing }}</strong>
    <p>{{ ecosup.state.missingFiles?.[0] }}</p>
    <EcosupProgress
      v-if="
        ecosup.activeTask?.origin === 'missing-corner' ||
        (!ecosup.busy && ecosup.lastResult?.operation === 'add')
      "
      compact
    />
    <button
      :disabled="ecosup.busy"
      @click="ecosup.add(ecosup.state.missing, 'missing-corner')"
    >
      {{ t('ecosMissing') }}
    </button>
    <button @click="dismissed = true">{{ t('close') }}</button>
  </aside>
</template>
<style scoped>
aside {
  position: fixed;
  right: 24px;
  bottom: 44px;
  z-index: 2000;
  padding: 16px;
  border: 1px solid var(--border-subtle);
  border-radius: 10px;
  max-width: 410px;
  overflow-wrap: anywhere;
  font-size: 13px;
}
button {
  cursor: pointer;
  margin-right: 12px;
  color: var(--accent-primary, #3989dc);
}
</style>
