<template>
  <div class="relative isolate flex h-full flex-col overflow-hidden bg-(--bg-primary)">
    <div
      class="welcome-grid wafer-grid-surface pointer-events-none absolute inset-0 -z-10"
      aria-hidden="true"
    />

    <router-view class="flex min-h-0 flex-1 flex-col overflow-x-hidden overflow-y-auto" />
  </div>
</template>

<style scoped>
.welcome-grid::after {
  content: '';
  position: absolute;
  inset: 0;
  background: radial-gradient(ellipse at 50% 18%, var(--accent-soft), transparent 64%);
}
</style>
