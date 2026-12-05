<template>
  <div class="grid gap-3">
    <button
      v-for="step in steps"
      :key="step.id"
      type="button"
      class="group flex w-full cursor-default items-center gap-3 rounded-lg border px-3 py-3 text-left transition-colors duration-200"
      :class="[
        currentStep === step.id
          ? 'border-(--accent-color) bg-(--accent-color)/10 text-(--text-primary)'
          : step.id <= highestStep
            ? 'border-(--border-color) bg-(--bg-primary)/65 text-(--text-primary) hover:border-(--accent-color)/50'
            : 'border-(--border-color)/70 bg-transparent text-(--text-secondary)',
      ]"
      :aria-current="currentStep === step.id ? 'step' : undefined"
      :disabled="step.id > highestStep"
      @click="emit('select', step.id)"
    >
      <span
        class="flex h-8 w-8 shrink-0 items-center justify-center rounded-md border text-sm font-bold"
        :class="[
          currentStep > step.id
            ? 'border-(--accent-color) bg-(--accent-action) text-(--accent-text)'
            : currentStep === step.id
              ? 'border-(--accent-color) bg-(--accent-action) text-(--accent-text)'
              : 'border-(--border-color) bg-(--bg-secondary)/55',
        ]"
      >
        <i v-if="currentStep > step.id" class="ri-check-line text-base"></i>
        <span v-else>{{ step.id }}</span>
      </span>
      <span class="min-w-0">
        <span class="block truncate text-sm font-semibold">{{ step.title }}</span>
      </span>
    </button>
  </div>
</template>

<script setup lang="ts">
defineProps<{
  steps: readonly { id: number; title: string }[]
  currentStep: number
  highestStep: number
}>()
const emit = defineEmits<{ select: [step: number] }>()
</script>
