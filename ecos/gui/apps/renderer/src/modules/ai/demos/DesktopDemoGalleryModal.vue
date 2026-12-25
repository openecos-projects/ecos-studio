<script setup lang="ts">
import { ui } from '@/i18n/messages'

import { ref } from 'vue'
import { courseLabs } from '../../../../../courseLabs'
import { BUILTIN_DEMO_TEMPLATES, type BuiltinDemoTemplate } from '@ecos/ai-core/demos'
import { AiDemoGallery } from '@ecos/ai-ui'
import { aiWorkspaceApi } from '@/api/aiWorkspace'
import DesktopAiDialog from '../DesktopAiDialog.vue'
import { activeEntry } from '../entry/desktopAiActions'
import { useLocalProject } from '../useLocalProject'

const emit = defineEmits<{ close: [] }>()
const { busy, error, target, name, created, perform, pickTarget, open } = useLocalProject(
  () => emit('close'),
)
const busyTemplateId = ref<string>()
const launchAutopilot = ref(false)

function chooseFolder() {
  return perform(async () => {
    await pickTarget()
  })
}

function create(template: BuiltinDemoTemplate, autopilot: boolean) {
  return perform(async () => {
    if (!target.value && !(await pickTarget())) return
    busyTemplateId.value = template.id
    try {
      const result = await aiWorkspaceApi.createDemoProject({
        templateId: template.id,
        targetDirectory: target.value,
        ...(name.value.trim() ? { projectName: name.value.trim() } : {}),
      })
      // The backend may have reserved a numbered sibling for the default name.
      name.value = result.projectPath.split(/[\\/]/).at(-1) ?? template.id
      launchAutopilot.value = autopilot
      await open(result, autopilot)
    } finally {
      busyTemplateId.value = undefined
    }
  })
}

function retryOpen() {
  const result = created.value
  if (result) return perform(() => open(result, launchAutopilot.value))
}
</script>

<template>
  <DesktopAiDialog
    class="demo-dialog"
    :title="ui('内置示例极速体验')"
    :busy="busy"
    :error="error"
    @close="emit('close')"
  >
    <div v-if="created" class="ai-row">
      <span data-user-content class="ai-note">{{ created.projectPath }}</span>
      <button class="ai-btn primary" :disabled="busy" @click="retryOpen">
        {{ ui('重试打开工作区') }}
      </button>
    </div>
    <template v-else>
      <div class="ai-row destination">
        <button class="ai-btn" :disabled="busy" @click="chooseFolder">
          <i class="ri-folder-open-line" />
          {{ target ? ui('更改父目录') : ui('选择父目录') }}
        </button>
        <span v-if="target" data-user-content class="ai-note">{{ target }}</span>
        <span v-else class="ai-note">{{
          ui('也可以直接选择示例，创建时再选择目录')
        }}</span>
        <label
          >{{ ui('工程目录名') }}
          <input
            v-model="name"
            class="ai-input"
            :disabled="busy"
            maxlength="80"
            :placeholder="ui('可选，默认使用示例 ID')"
          />
        </label>
      </div>
      <AiDemoGallery
        :templates="[...BUILTIN_DEMO_TEMPLATES, ...courseLabs]"
        :busy="busy"
        :busy-template-id="busyTemplateId"
        show-rtl-studio-link
        show-autopilot-action
        @launch-autopilot="create($event, true)"
        @create-workspace="create($event, false)"
        @open-rtl-studio="activeEntry = { id: 'rtl_studio' }"
      />
    </template>
  </DesktopAiDialog>
</template>

<style scoped>
.demo-dialog {
  width: min(1300px, 94vw);
}
.destination .ai-note {
  flex: 1 1 200px;
}
.destination label {
  display: flex;
  align-items: center;
  gap: 8px;
}
.demo-dialog :deep(pre) {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
</style>
