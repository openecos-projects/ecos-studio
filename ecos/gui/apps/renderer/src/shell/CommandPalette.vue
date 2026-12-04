<script setup lang="ts">
import { computed, ref, useId, watch } from 'vue'
import { useI18n } from '@/i18n'
import { commandGroups, rankCommands, type PaletteCommand } from './commandPaletteIndex'
import { useShellModalFocus } from './useShellModalFocus'

const props = defineProps<{ commands: readonly PaletteCommand[] }>()
const emit = defineEmits<{ close: []; select: [command: PaletteCommand] }>()
const { t } = useI18n()
const query = ref('')
const active = ref(0)
const search = ref<HTMLInputElement | null>(null)
const list = ref<HTMLElement | null>(null)
const trapTab = useShellModalFocus(search)
const id = useId()
const listId = `${id}-results`
const headingId = `${id}-title`
const groupLabels = {
  recent: 'shellGroupRecent',
  workspace: 'shellGroupWorkspace',
  navigation: 'shellGroupNavigation',
  appearance: 'shellGroupAppearance',
  tools: 'shellGroupTools',
} as const
const groups = computed(() => {
  const matches = rankCommands(props.commands, query.value)
  const ordered = query.value.trim()
    ? [...new Set(matches.map(({ group }) => group))]
    : commandGroups
  let index = 0
  return ordered
    .map((group) => ({
      group,
      options: matches
        .filter((command) => command.group === group)
        .map((command) => ({
          command,
          index: index++,
        })),
    }))
    .filter(({ options }) => options.length > 0)
})
const visibleCommands = computed(() =>
  groups.value.flatMap(({ options }) => options.map(({ command }) => command)),
)
const optionId = (index: number) => `${id}-option-${index}`

watch(visibleCommands, (commands, previous) => {
  const previousId = previous[active.value]?.id
  const next = commands.findIndex(({ id: commandId }) => commandId === previousId)
  active.value = next < 0 ? 0 : next
})
watch(query, () => {
  active.value = 0
})
watch(
  [active, query],
  () => {
    list.value
      ?.querySelector('[aria-selected="true"]')
      ?.scrollIntoView?.({ block: 'nearest' })
  },
  { flush: 'post' },
)

function onKeydown(event: KeyboardEvent): void {
  if (event.isComposing) return
  if (event.key === 'Escape') {
    event.preventDefault()
    event.stopPropagation()
    emit('close')
  } else if (event.key === 'Tab') {
    trapTab(event)
  } else if (event.target === search.value && visibleCommands.value.length) {
    const count = visibleCommands.value.length
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      active.value = (active.value + (event.key === 'ArrowDown' ? 1 : -1) + count) % count
    } else if (event.key === 'Enter') {
      event.preventDefault()
      const command = visibleCommands.value[active.value]
      if (command) emit('select', command)
    }
  }
}
</script>

<template>
  <Teleport to="body">
    <div class="shell-modal-backdrop palette-backdrop" @click.self="emit('close')">
      <section
        class="glass-popover command-palette"
        role="dialog"
        aria-modal="true"
        :aria-labelledby="headingId"
        @keydown="onKeydown"
      >
        <h2 :id="headingId" class="sr-only">{{ t('shellCommandPalette') }}</h2>
        <div class="palette-search">
          <i class="ri-search-line" aria-hidden="true" />
          <input
            ref="search"
            v-model="query"
            role="combobox"
            aria-expanded="true"
            aria-autocomplete="list"
            :aria-controls="listId"
            :aria-activedescendant="visibleCommands.length ? optionId(active) : undefined"
            :aria-label="t('shellSearchCommands')"
            :placeholder="t('shellSearchCommands')"
            autocomplete="off"
            spellcheck="false"
          />
          <button type="button" :aria-label="t('shellClose')" @click="emit('close')">
            <kbd>Esc</kbd>
          </button>
        </div>
        <div
          :id="listId"
          ref="list"
          class="palette-results"
          role="listbox"
          :aria-label="t('shellCommandResults')"
        >
          <div
            v-for="{ group, options } in groups"
            :key="group"
            role="group"
            :aria-label="t(groupLabels[group])"
          >
            <div class="palette-group-label" aria-hidden="true">
              {{ t(groupLabels[group]) }}
            </div>
            <div
              v-for="{ command, index } in options"
              :id="optionId(index)"
              :key="command.id"
              class="palette-option"
              role="option"
              :aria-selected="index === active"
              @pointermove="active = index"
              @mousedown.prevent
              @click="emit('select', command)"
            >
              <i :class="command.icon" aria-hidden="true" />
              <span class="palette-option-text">
                <span>{{ command.label }}</span>
                <small v-if="command.detail" :title="command.detail">{{
                  command.detail
                }}</small>
              </span>
              <kbd v-if="command.shortcut">{{ command.shortcut }}</kbd>
            </div>
          </div>
        </div>
        <p v-if="!visibleCommands.length" class="palette-empty" role="status">
          {{ t('shellNoCommands') }}
        </p>
      </section>
    </div>
  </Teleport>
</template>

<style scoped>
.palette-backdrop {
  align-items: flex-start;
  padding-top: 14vh;
}

.command-palette {
  width: min(100%, 600px);
  overflow: hidden;
  border-radius: 12px;
}

.palette-search {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 12px 16px;
  border-bottom: 1px solid var(--border-subtle);
  color: var(--accent-color);
}

.palette-search input {
  flex: 1;
  min-width: 0;
  outline: none;
  color: var(--text-primary);
}

.palette-search input::placeholder {
  color: var(--text-secondary);
}
.palette-search button {
  cursor: pointer;
}

.palette-results {
  max-height: min(59vh, 510px);
  overflow: auto;
}

.palette-results:not(:empty) {
  padding: 6px;
}

.palette-group-label,
.palette-empty {
  padding: 8px 12px;
  color: var(--text-secondary);
  font-size: 12px;
}

.palette-option {
  display: flex;
  align-items: center;
  gap: 12px;
  min-height: 36px;
  padding: 5px 12px;
  border: 1px solid transparent;
  border-radius: 6px;
  cursor: pointer;
  font-size: 13px;
}

.palette-option[aria-selected='true'] {
  border-color: var(--border-strong);
  background: var(--accent-soft);
}

.palette-option i {
  color: var(--accent-color);
}
.palette-option-text {
  flex: 1;
  min-width: 0;
}

.palette-option-text > * {
  display: block;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.palette-option small {
  color: var(--text-secondary);
}
.palette-empty {
  padding: 24px;
  text-align: center;
}
</style>
