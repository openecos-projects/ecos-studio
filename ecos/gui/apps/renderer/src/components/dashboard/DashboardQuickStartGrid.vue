<script setup lang="ts">
import { useI18n } from '@/i18n'

const emit = defineEmits<{ navigate: [path: string]; 'new-backend': [] }>()
const { t } = useI18n()
const cards = [
  {
    path: '/ecc',
    name: 'shellBackend',
    detail: 'dashboardBackendDetail',
    icon: 'ri-cpu-line',
  },
  {
    path: '/fe',
    name: 'shellFrontend',
    detail: 'dashboardFrontendDetail',
    icon: 'ri-code-s-slash-line',
  },
  {
    path: '/mpc',
    name: 'shellMpcResources',
    detail: 'dashboardMpcDetail',
    icon: 'ri-layout-grid-line',
  },
] as const
</script>

<template>
  <section class="quick-start-grid" :aria-label="t('dashboardQuickStart')">
    <article
      v-for="{ path, name, detail, icon } in cards"
      :key="path"
      class="tech-card quick-start-card"
    >
      <button type="button" class="quick-start-link" @click="emit('navigate', path)">
        <i :class="icon" aria-hidden="true" />
        <span class="quick-start-label">
          <strong>{{ t(name) }}</strong>
          <small>{{ t(detail) }}</small>
        </span>
        <i class="ri-arrow-right-up-line quick-start-arrow" aria-hidden="true" />
      </button>
      <button
        v-if="path === '/ecc'"
        type="button"
        class="quick-start-create"
        @click="emit('new-backend')"
      >
        <i class="ri-add-line" aria-hidden="true" />{{ t('shellNewBackend') }}
      </button>
    </article>
  </section>
</template>

<style scoped>
.quick-start-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 210px), 1fr));
  gap: 10px;
}

.quick-start-card {
  min-width: 0;
  border-radius: 8px;
}
.quick-start-card:hover {
  border-color: var(--border-strong);
  box-shadow: var(--glow-accent);
}

.quick-start-link {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  padding: 12px;
  text-align: start;
  cursor: pointer;
}

.quick-start-link > i:first-child {
  display: grid;
  flex: 0 0 33px;
  place-items: center;
  height: 33px;
  border-radius: 6px;
  background: var(--accent-soft);
  color: var(--accent-color);
  font-size: 17px;
}

.quick-start-arrow {
  margin-left: auto;
  color: var(--text-secondary);
}
.quick-start-label {
  min-width: 0;
}
.quick-start-label strong,
.quick-start-label small {
  display: block;
}
.quick-start-label strong {
  font-size: 13px;
}
.quick-start-label small {
  color: var(--text-secondary);
  font-size: 11px;
}

.quick-start-create {
  display: flex;
  align-items: center;
  gap: 5px;
  margin: -4px 12px 9px 55px;
  color: var(--accent-color);
  cursor: pointer;
  font-size: 11px;
}

.quick-start-create:hover {
  text-decoration: underline;
}
</style>
