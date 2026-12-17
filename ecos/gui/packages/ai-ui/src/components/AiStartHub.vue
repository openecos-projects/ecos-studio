<script setup lang="ts">
import AiIcon from './AiIcon.vue'

export interface AiStartHubCard {
  id: string
  icon: InstanceType<typeof AiIcon>['$props']['name']
  badge?: string
  title: string
  description: string
  ctaLabel: string
  primary?: boolean
  disabled?: boolean
  disabledReason?: string
}

defineProps<{
  eyebrow?: string
  title?: string
  subtitle?: string
  cards: readonly AiStartHubCard[]
  secondaryAction?: { label: string; hint?: string } | null
  collapsible?: boolean
  collapsed?: boolean
}>()
defineEmits<{
  select: [cardId: string]
  secondary: []
  'update:collapsed': [value: boolean]
}>()
</script>

<template>
  <section class="ecos-ai card hub" :aria-label="title || '开始设计'">
    <header v-if="eyebrow || title || subtitle || collapsible">
      <div>
        <small v-if="eyebrow">{{ eyebrow }}</small>
        <h2 v-if="title">{{ title }}</h2>
        <p v-if="subtitle && !collapsed">{{ subtitle }}</p>
      </div>
      <button
        v-if="collapsible"
        type="button"
        :aria-expanded="!collapsed"
        @click="$emit('update:collapsed', !collapsed)"
      >
        {{ collapsed ? '展开' : '收起' }}
      </button>
    </header>
    <template v-if="!collapsed">
      <div class="choices">
        <button
          v-for="item in cards"
          :key="item.id"
          type="button"
          class="choice"
          :class="{ primary: item.primary }"
          :disabled="item.disabled"
          @click="$emit('select', item.id)"
        >
          <span class="heading"
            ><AiIcon :name="item.icon" /><strong>{{ item.title }}</strong
            ><span v-if="item.badge" class="tag">{{ item.badge }}</span></span
          >
          <span class="description">{{ item.description }}</span>
          <span v-if="item.disabled && item.disabledReason">{{
            item.disabledReason
          }}</span>
          <span v-else class="cta">{{ item.ctaLabel }} <AiIcon name="arrow" /></span>
        </button>
      </div>
      <footer v-if="secondaryAction">
        <button type="button" @click="$emit('secondary')">
          {{ secondaryAction.label }}
        </button>
        <small v-if="secondaryAction.hint">{{ secondaryAction.hint }}</small>
      </footer>
    </template>
  </section>
</template>

<style scoped src="./card.css"></style>
<style scoped>
.hub {
  padding: clamp(0.875rem, 2vw, 1.5rem);
  gap: 1rem;
}
h2 {
  font-size: 1.2rem;
  margin: 0;
}
header p,
.description {
  color: var(--ecos-ai-text-muted);
}
.choices {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 14rem), 1fr));
  gap: 0.75rem;
}
.choice {
  display: grid;
  grid-template-rows: auto 1fr auto;
  align-items: start;
  text-align: start;
  padding: 1rem;
  gap: 0.8rem;
}
.heading,
.cta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.45rem;
  font-weight: 600;
}
.heading strong {
  font-size: 1rem;
}
.tag {
  font-size: 0.72rem;
  border: 1px solid currentColor;
  border-radius: 1rem;
  padding: 0 0.45rem;
}
.cta {
  color: var(--ecos-ai-accent);
}
button:disabled .cta {
  color: inherit;
}
</style>
