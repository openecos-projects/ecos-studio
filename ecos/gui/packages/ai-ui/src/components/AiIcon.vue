<script setup lang="ts">
defineProps<{ name: 'shield' | 'arrow' }>()
</script>

<template>
  <svg
    aria-hidden="true"
    width="16"
    height="16"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    stroke-width="1.8"
    stroke-linecap="round"
    stroke-linejoin="round"
  >
    <path
      v-if="name === 'shield'"
      d="M12 2 3.5 6v5c0 5.5 4.5 9 8.5 11 4-2 8.5-5.5 8.5-11V6L12 2Zm-4 10 3 3 5-6"
    />
    <path v-else d="M5 19 19 5M6 5h13v13" />
  </svg>
</template>

<style scoped>
svg {
  flex: none;
}
</style>
