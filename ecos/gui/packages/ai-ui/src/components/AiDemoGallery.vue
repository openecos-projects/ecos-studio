<script setup lang="ts">
import { computed, ref } from 'vue'
import {
  BUILTIN_DEMO_TEMPLATES,
  DEMO_TEMPLATE_CATEGORIES,
  summarizeDemoTemplateSpecs,
  type BuiltinDemoTemplate,
  type DemoTemplateCategory,
  type DemoTemplateDifficulty,
} from '@ecos/ai-core/demos'
import AiDemoPreview from './AiDemoPreview.vue'
import AiIcon from './AiIcon.vue'

type GalleryTemplate = BuiltinDemoTemplate & {
  educationalGoal?: string
  expectedEndStep?: string
  skippedChecks?: readonly string[]
}
const props = withDefaults(
  defineProps<{
    templates?: readonly GalleryTemplate[]
    busy?: boolean
    busyTemplateId?: string | null
    showRtlStudioLink?: boolean
    showAutopilotAction?: boolean
  }>(),
  {
    templates: () => BUILTIN_DEMO_TEMPLATES,
    showAutopilotAction: true,
  },
)
const emit = defineEmits<{
  launchAutopilot: [template: BuiltinDemoTemplate]
  createWorkspace: [template: BuiltinDemoTemplate]
  openRtlStudio: []
}>()

const difficultyLabels: Record<DemoTemplateDifficulty, string> = {
  beginner: '入门',
  intermediate: '进阶',
  advanced: '高级',
}
const categoryLabels = new Map(
  DEMO_TEMPLATE_CATEGORIES.map(({ id, label }) => [id, label]),
)
const category = ref<'all' | DemoTemplateCategory>('all')
const visible = computed(() =>
  props.templates.filter(
    (demo) => category.value === 'all' || demo.category === category.value,
  ),
)
</script>

<template>
  <section class="ecos-ai gallery" aria-label="工程示例">
    <div class="filters" role="group" aria-label="示例分类">
      <button
        v-for="item in DEMO_TEMPLATE_CATEGORIES"
        :key="item.id"
        type="button"
        :aria-pressed="category === item.id"
        @click="category = item.id"
      >
        {{ item.label }}
      </button>
    </div>

    <div v-if="visible.length" class="projects">
      <article
        v-for="demo in visible"
        :key="demo.id"
        class="card"
        :aria-label="demo.name"
        :aria-busy="busyTemplateId === demo.id"
      >
        <header>
          <span class="pill"
            >{{ categoryLabels.get(demo.category) }} ·
            {{ difficultyLabels[demo.difficulty] }}</span
          >
          <code>{{ demo.topModule }}</code>
        </header>
        <div class="intro">
          <h3>{{ demo.name }}</h3>
          <p>{{ demo.description }}</p>
        </div>
        <div class="specs">
          <template
            v-if="demo.educationalGoal && demo.expectedEndStep && demo.skippedChecks"
          >
            <span class="pill" :title="demo.educationalGoal">课程实验</span>
            <span class="pill">目标终点 {{ demo.expectedEndStep }}</span>
            <span class="pill"
              >跳过或未覆盖 {{ demo.skippedChecks.join('、') }} · 不代表签核</span
            >
          </template>
          <span
            v-for="badge in summarizeDemoTemplateSpecs(demo)"
            :key="badge"
            class="pill"
            >{{ badge }}</span
          >
        </div>
        <AiDemoPreview :files="demo.files" />
        <footer>
          <span v-if="busyTemplateId === demo.id" role="status"
            >正在创建 {{ demo.name }}…</span
          >
          <button
            v-if="showAutopilotAction"
            type="button"
            class="primary"
            :disabled="busy || busyTemplateId === demo.id"
            @click="emit('launchAutopilot', demo)"
          >
            <AiIcon name="spark" />创建并启动 Autopilot
          </button>
          <button
            type="button"
            :disabled="busy || busyTemplateId === demo.id"
            @click="emit('createWorkspace', demo)"
          >
            创建并进入 Workspace
          </button>
        </footer>
      </article>
    </div>
    <p v-else role="status">此分类下暂无示例。</p>

    <button
      v-if="showRtlStudioLink"
      type="button"
      class="studio"
      :disabled="busy"
      @click="emit('openRtlStudio')"
    >
      想用自然语言从零生成或试用离线小模板？打开 AI RTL Studio
      <AiIcon name="arrow" />
    </button>
  </section>
</template>

<style scoped src="./card.css"></style>
<style scoped src="./status.css"></style>
<style scoped>
.gallery,
.projects {
  display: grid;
  gap: 1rem;
  grid-template-columns: minmax(0, 1fr);
}
.gallery {
  color: var(--ecos-ai-text);
}
.projects {
  grid-template-columns: repeat(auto-fill, minmax(min(100%, 24rem), 1fr));
}
.filters,
.specs {
  display: flex;
  flex-wrap: wrap;
  gap: 0.4rem;
}
.filters button {
  border-radius: 2rem;
  padding-inline: 0.85rem;
}
.filters [aria-pressed='true'],
header .pill {
  color: var(--ecos-ai-accent);
  background: var(--ecos-ai-accent-soft);
  border-color: var(--ecos-ai-accent);
}
.card {
  grid-template-rows: auto 1fr auto auto auto;
  padding: 1rem;
}
header code,
.intro p {
  color: var(--ecos-ai-text-muted);
}
header code {
  font-size: 0.78rem;
}
h3 {
  font-size: 1rem;
  margin-bottom: 0.3rem;
}
footer {
  border-top: 1px solid var(--ecos-ai-border);
  padding-top: 0.75rem;
}
footer [role='status'] {
  flex-basis: 100%;
}
footer button {
  flex: 1 1 10rem;
  justify-content: center;
}
.studio {
  justify-self: center;
  justify-content: center;
  color: var(--ecos-ai-accent);
  border-color: transparent;
  background: transparent;
}
</style>
