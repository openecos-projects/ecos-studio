<template>
  <div v-if="items.length" class="stage-group">
    <slot />
    <button
      type="button"
      :aria-expanded="expanded"
      :aria-label="ui(expanded ? 'Collapse {0}' : 'Expand {0}', stage.label)"
      :aria-controls="'sections-' + stage.path"
      @click="toggle"
    >
      <i
        :class="expanded ? 'ri-arrow-down-s-line' : 'ri-arrow-right-s-line'"
        aria-hidden="true"
      />
    </button>
    <div v-show="expanded" :id="'sections-' + stage.path" class="stage-sections">
      <router-link
        v-for="[id, label] in items"
        :key="id"
        :to="sectionLink(stage.path, route.query, id)"
        :class="{ selected: active && route.query.feSection === id }"
        :aria-current-value="active && route.query.feSection === id ? 'page' : 'false'"
        :aria-label="ui(label)"
        :data-section="id"
      >
        <span>{{ ui(label) }}</span>
        <small v-if="active && badges?.[id]" :class="badges[id].tone">{{
          runtimeText(badges[id].label)
        }}</small>
        <i v-else aria-hidden="true" class="ri-arrow-right-s-line" />
      </router-link>
    </div>
  </div>
  <slot v-else />
</template>

<script setup lang="ts">
import { ui, runtimeText } from '@/i18n/messages'
import { computed, inject, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { sectionBadgesKey, sectionLink, stageSections } from './frontendSections'

const props = defineProps<{
  stage: { label: string; path: string }
  active: boolean
  failed: boolean
}>()
const route = useRoute()
const router = useRouter()
const items = computed(() => stageSections(props.stage.path))
const badges = inject(sectionBadgesKey, null)
const expanded = ref(false)
watch(
  () => props.active,
  (active) => {
    expanded.value = active || props.failed
  },
  { immediate: true },
)
watch(
  () => props.failed,
  (failed) => {
    if (failed) expanded.value = true
  },
)
watch(
  () => route.query.feSection,
  () => {
    if (props.active) expanded.value = true
  },
)
function toggle() {
  if (!props.active && !expanded.value) {
    void router.push(sectionLink(props.stage.path, route.query))
    return
  }
  expanded.value = !expanded.value
}
</script>

<style scoped>
.stage-group {
  position: relative;
}
button {
  display: grid;
  place-items: center;
  position: absolute;
  right: 3px;
  top: 8px;
  width: 27px;
  height: 30px;
  border-radius: 6px;
  color: var(--text-secondary);
  cursor: pointer;
}
button:hover,
.stage-sections a:hover {
  background: var(--hover-bg);
  color: var(--text-primary);
}
button:focus-visible,
.stage-sections a:focus-visible {
  outline: 2px solid var(--accent-ink);
  outline-offset: -2px;
}
.stage-sections {
  margin-left: 22px;
  border-left: 1px solid var(--border-color);
  padding: 3px 0 3px 9px;
}
.stage-sections a {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 1px 6px;
  color: var(--text-secondary);
  font-size: 12px;
  padding: 4px 7px 4px 10px;
  min-height: 28px;
  border-radius: 6px;
}
.stage-sections a::before {
  content: '';
  position: absolute;
  left: -10px;
  height: 1px;
  width: 10px;
  background: var(--border-color);
}
.stage-sections a.selected {
  background: var(--accent-soft);
  color: var(--accent-ink);
  box-shadow: inset 2px 0 var(--accent-color);
  font-weight: 600;
}
small {
  margin-left: auto;
  font-size: 11px;
  text-align: right;
  font-variant-numeric: tabular-nums;
}
.muted {
  color: var(--text-secondary);
}
.good {
  color: var(--success-color);
}
.bad {
  color: var(--danger-color);
}
.warn {
  color: var(--warn-color);
}
</style>
