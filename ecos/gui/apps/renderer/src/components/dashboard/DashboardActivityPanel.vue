<script setup lang="ts">
import { stepTitleFor } from '@/i18n/steps'
import { useI18n } from '@/i18n'
import type { Project } from '@/types'
import type { DashboardAttentionItem, DashboardProjectAction } from './dashboardModel'

defineProps<{ attentionItems: readonly DashboardAttentionItem[]; busy?: boolean }>()
const emit = defineEmits<{
  'open-workspace': [project: Project, action: DashboardProjectAction]
  'new-backend': []
  'open-frontend': []
  'open-templates': []
}>()
const { t, locale } = useI18n()

const launchActions = [
  {
    launch: () => emit('new-backend'),
    label: 'New Backend RTL-to-GDS Workspace',
    zh: '新建后端 RTL-to-GDS 工作区',
    icon: 'ri-layout-grid-line',
  },
  {
    launch: () => emit('open-frontend'),
    label: 'Frontend RTL Design',
    zh: '前端 RTL 设计',
    icon: 'ri-code-s-slash-line',
  },
  {
    launch: () => emit('open-templates'),
    label: 'Templates & MPC Library',
    zh: '模板与 MPC 库',
    icon: 'ri-apps-2-line',
  },
] as const
</script>

<template>
  <aside class="dashboard-card dashboard-activity">
    <section aria-labelledby="dashboard-activity-heading">
      <h2 id="dashboard-activity-heading">
        {{ locale === 'zh-CN' ? '实时状态与需关注' : 'Live & Attention' }}
      </h2>
      <ul v-if="attentionItems.length" class="dashboard-activity-list">
        <li
          v-for="item in attentionItems.slice(0, 4)"
          :key="item.project.path"
          class="dashboard-activity-row"
        >
          <span
            v-if="item.kind === 'running'"
            class="shell-live-dot"
            :aria-label="t('dashboardRunning')"
            role="img"
          />
          <i
            v-else-if="item.kind === 'completed'"
            class="ri-checkbox-circle-fill"
            data-tone="completed"
            :aria-label="t('dashboardCompleted')"
            role="img"
          />
          <i
            v-else
            :class="
              item.project.status === 'warning'
                ? 'ri-error-warning-fill'
                : 'ri-close-circle-fill'
            "
            :data-tone="item.project.status === 'warning' ? 'warning' : 'error'"
            :aria-label="t('dashboardIssue')"
            role="img"
          />
          <span
            data-user-content
            class="dashboard-ellipsis dashboard-activity-name"
            :title="item.project.path"
            >{{ item.project.name }}</span
          >
          <span
            v-if="item.kind !== 'completed'"
            class="dashboard-ellipsis dashboard-activity-detail"
            :title="stepTitleFor(item.stepLabel) || undefined"
          >
            {{
              stepTitleFor(item.stepLabel) ||
              (item.kind === 'issue' ? t('dashboardIssue') : t('dashboardRunning'))
            }}
          </span>
          <button
            class="dashboard-button"
            type="button"
            :disabled="busy"
            @click="emit('open-workspace', item.project, item.action)"
          >
            {{
              item.kind === 'running'
                ? locale === 'zh-CN'
                  ? '查看'
                  : 'View'
                : t(item.kind === 'issue' ? 'dashboardDebug' : 'dashboardOpen')
            }}
          </button>
        </li>
      </ul>
      <p v-else class="dashboard-activity-empty">
        {{
          locale === 'zh-CN' ? '当前无运行中任务或异常。' : 'No active runs or failures.'
        }}
      </p>
    </section>
    <section class="dashboard-launch" aria-labelledby="dashboard-launch-heading">
      <h2 id="dashboard-launch-heading">
        {{ locale === 'zh-CN' ? '快速开始' : 'Quick Launch' }}
      </h2>
      <button
        v-for="action in launchActions"
        :key="action.icon"
        class="dashboard-launch-link"
        type="button"
        @click="action.launch"
      >
        <i :class="action.icon" aria-hidden="true" />
        <span>{{ locale === 'zh-CN' ? action.zh : action.label }}</span>
        <i class="ri-arrow-right-s-line" aria-hidden="true" />
      </button>
    </section>
  </aside>
</template>
