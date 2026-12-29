<script setup lang="ts">
import { ui } from '@/i18n/messages'

import { computed, ref, inject } from 'vue'
import { AiStartHub, type AiStartHubCard } from '@ecos/ai-ui'
import { BUILTIN_DEMO_TEMPLATES } from '@ecos/ai-core/demos'
import { courseLabs } from '../../../../../courseLabs'
import { SHELL_ACTIONS_KEY } from '@/shell/shellActions'
import { openDesktopEntry, type DesktopEntry } from './desktopAiActions'

const shell = inject(SHELL_ACTIONS_KEY, null)
const demoCount = BUILTIN_DEMO_TEMPLATES.length + courseLabs.length
const cards = computed(
  () =>
    [
      {
        id: 'rtl_studio',
        icon: 'spark',
        title: ui('AI 一句话写芯片'),
        description: ui(
          'AI 生成可仿真 RTL 草案，自动执行静态检查与冒烟仿真，再进入工作区探索 55nm 物理实现。',
        ),
        ctaLabel: ui('打开 RTL Studio'),
        primary: true,
      },
      {
        id: 'local_intake',
        icon: 'file',
        title: ui('本地 RTL 自动流片'),
        description: ui('自动识别顶层与时钟，一键创建工作区并进入 ECC 后端流片。'),
        ctaLabel: ui('选择本地源码'),
      },
      {
        id: 'local_example',
        icon: 'settings',
        title: ui('内置示例极速体验'),
        description: ui(
          '内置 {0} 个 55nm 示范工程与课程实验，可离线启动流片。',
          demoCount,
        ),
        ctaLabel: ui('浏览 {0} 个示范用例', demoCount),
      },
    ] satisfies (AiStartHubCard & { id: DesktopEntry })[],
)
const key = 'ecos.desktop.startHub.collapsed'
const collapsed = ref(localStorage.getItem(key) === 'true')
function collapse(value: boolean) {
  collapsed.value = value
  localStorage.setItem(key, String(value))
}
function select(id: string) {
  const card = cards.value.find((c) => c.id === id)
  if (card) openDesktopEntry(card.id)
}
</script>
<template>
  <AiStartHub
    :title="ui('开始设计')"
    :cards="cards"
    collapsible
    :collapsed="collapsed"
    :secondary-action="{ label: ui('专家模式创建工作区') }"
    @update:collapsed="collapse"
    @select="select"
    @secondary="shell?.openNewBackendWizard()"
  />
</template>
<style scoped>
.hub {
  --accent-soft: color-mix(in srgb, var(--accent-color) 10%, var(--bg-secondary));
  --surface-solid: var(--bg-secondary);
  padding: 14px 16px;
  gap: 10px;
}
.hub :deep(.choice) {
  gap: 8px;
  padding: 13px;
  background: var(--bg-primary);
}
.hub :deep(.choice.primary) {
  background: var(--accent-soft);
}
.hub :deep(h2) {
  font-size: 16px;
  font-weight: 650;
}
.hub :deep(footer button) {
  border: 0;
  padding: 0;
  color: var(--text-secondary);
}
</style>
