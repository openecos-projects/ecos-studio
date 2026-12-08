<script setup lang="ts">
const isMac = /Mac/i.test(navigator.platform)
import { ref, useId } from 'vue'
import { useI18n } from '@/i18n'
import { useShellModalFocus } from './useShellModalFocus'

const emit = defineEmits<{ close: [] }>()
const { t } = useI18n()
const headingId = useId()
const closeButton = ref<HTMLButtonElement | null>(null)
const trapTab = useShellModalFocus(closeButton)
const groups = [
  {
    title: 'shellGlobalNavigation',
    shortcuts: [
      ['shellCommandPalette', [isMac ? '⌘K' : 'Ctrl+K']],
      ['shellShortcuts', ['?']],
      ['shellToggleTerminal', [isMac ? '⌘`' : 'Ctrl+`']],
    ],
  },
  {
    title: 'shellWorkspaceLogs',
    shortcuts: [
      ['shellFlowZoom', ['+', '−']],
      ['shellFlowFit', ['0']],
      ['shellNextLogMatch', ['n']],
      ['shellPreviousLogMatch', ['Shift+N']],
    ],
  },
  {
    title: 'shellNativeViewer',
    shortcuts: [
      ['shellViewerFit', ['F']],
      ['shellViewerRuler', ['R']],
      ['shellViewerBookmarks', ['B']],
      ['shellViewerGoTo', ['G']],
      ['shellViewerCopy', ['C']],
      ['shellViewerHistory', ['[', ']']],
    ],
  },
] as const

function onKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape') {
    event.preventDefault()
    event.stopPropagation()
    emit('close')
  } else trapTab(event)
}
</script>

<template>
  <Teleport to="body">
    <div class="shell-modal-backdrop" @click.self="emit('close')">
      <section
        class="surface-popover shortcuts-dialog"
        role="dialog"
        aria-modal="true"
        :aria-labelledby="headingId"
        @keydown="onKeydown"
      >
        <header>
          <h2 :id="headingId">{{ t('shellShortcuts') }}</h2>
          <button
            ref="closeButton"
            type="button"
            :aria-label="t('shellClose')"
            @click="emit('close')"
          >
            <i class="ri-close-line" aria-hidden="true" />
          </button>
        </header>
        <section v-for="{ title, shortcuts } in groups" :key="title">
          <h3>{{ t(title) }}</h3>
          <dl>
            <div v-for="[label, keys] in shortcuts" :key="label">
              <dt>{{ t(label) }}</dt>
              <dd>
                <kbd v-for="key in keys" :key="key">{{ key }}</kbd>
              </dd>
            </div>
          </dl>
        </section>
      </section>
    </div>
  </Teleport>
</template>

<style scoped>
.shortcuts-dialog {
  width: min(100%, 510px);
  max-height: 90vh;
  overflow: auto;
  padding: 18px 22px;
  border-radius: 12px;
}

.shortcuts-dialog header,
.shortcuts-dialog dl div {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}

.shortcuts-dialog h2 {
  font-size: 17px;
  font-weight: 650;
}
.shortcuts-dialog h3 {
  margin-top: 14px;
  color: var(--text-secondary);
  font-size: 12px;
  font-weight: 650;
}
.shortcuts-dialog dl div {
  border-top: 1px solid var(--border-subtle);
  padding: 5px 0;
  font-size: 13px;
}
.shortcuts-dialog dd {
  display: flex;
  gap: 4px;
}
.shortcuts-dialog button {
  cursor: pointer;
  border-radius: 5px;
  padding: 2px 6px;
}
.shortcuts-dialog button:hover {
  background: var(--hover-bg);
}
</style>
