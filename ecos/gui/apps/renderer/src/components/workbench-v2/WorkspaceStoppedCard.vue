<script setup lang="ts">
import { useWorkbenchI18n } from './workbenchV2I18n'
defineProps<{ step?: string; detail?: string }>()
const emit = defineEmits<{ resume: []; restart: []; logs: [] }>()
const { w } = useWorkbenchI18n()
</script>
<template>
  <article class="tech-card wb-card wb-stack" role="status">
    <div class="wb-row">
      <strong class="wb-warn">{{ w('stopped') }}</strong
      ><span v-if="step" class="wb-pill">{{ step }}</span>
    </div>
    <p v-if="detail" class="wb-muted">{{ detail }}</p>
    <div class="wb-row">
      <button class="wb-button wb-primary" @click="emit('resume')">
        {{ w('resume') }}
      </button>
      <button class="wb-button" @click="emit('restart')">{{ w('restart') }}</button>
      <button class="wb-button" @click="emit('logs')">{{ w('logs') }}</button>
    </div>
  </article>
</template>
