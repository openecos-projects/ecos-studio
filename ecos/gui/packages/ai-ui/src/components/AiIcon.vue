<script setup lang="ts">
defineProps<{ name: 'shield' | 'arrow' | 'send' | 'settings' | 'spark' | 'file' }>()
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
    <path v-else-if="name === 'send'" d="M21 3 3 10l7 4 4 7 7-18ZM10 14 21 3" />
    <g v-else-if="name === 'settings'">
      <path d="M3 7h4m4 0h10M3 17h10m4 0h4" />
      <circle cx="9" cy="7" r="2" />
      <circle cx="15" cy="17" r="2" />
    </g>
    <path
      v-else-if="name === 'spark'"
      d="m10 4 2.4 7.6L20 14l-7.6 2.4L10 23l-2.4-6.6L1 14l6.6-2.4ZM19 1v6m-3-3h6"
    />
    <path v-else-if="name === 'file'" d="M5 2h9l5 5v15H5ZM14 2v6h5M9 12h6m-6 4h4" />
    <path v-else d="M5 19 19 5M6 5h13v13" />
  </svg>
</template>

<style scoped>
svg {
  flex: none;
}
</style>
