<script setup lang="ts" generic="T extends string">
defineProps<{ modelValue: T; options: readonly { id: T; label: string }[] }>()
const emit = defineEmits<{ 'update:modelValue': [value: T] }>()
</script>
<template>
  <div class="ea-tabs">
    <button
      v-for="option in options"
      :key="option.id"
      type="button"
      :aria-pressed="modelValue === option.id"
      @click="emit('update:modelValue', option.id)"
    >
      {{ option.label }}
    </button>
  </div>
</template>
