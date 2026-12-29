import { createRouter, createWebHashHistory } from 'vue-router'
import type { RouteRecordRaw } from 'vue-router'

// 使用 Hash 模式，因为 desktop runtime 应用使用本地文件系统
const routes: RouteRecordRaw[] = [
  {
    path: '/',
    component: () => import('../views/WelcomeView.vue'),
    children: [
      { path: '', name: 'ECOS', component: () => import('../views/ECOSView.vue') },
      { path: 'ecc', name: 'ECC', component: () => import('../views/ECCView.vue') },
      { path: 'fe', name: 'FE', component: () => import('../views/FEView.vue') },
      {
        path: 'tools',
        name: 'PluginTools',
        component: () => import('../views/PluginToolsView.vue'),
      },
      {
        path: 'area-estimate',
        name: 'AreaEstimate',
        component: () => import('../views/area/AreaEstimateView.vue'),
      },
      {
        path: 'mpc',
        name: 'MpcResources',
        component: () => import('../views/MpcResourcesView.vue'),
      },
      {
        path: 'projects',
        name: 'Projects',
        component: () => import('../views/ProjectsView.vue'),
      },
    ],
    meta: {
      title: 'ECOS-Studio',
    },
  },
  {
    path: '/workspace',
    name: 'Workspace',
    component: () => import('../views/WorkspaceViewWrapper.vue'),
    redirect: '/workspace/home',
    children: [
      // 固定的设置页面
      {
        path: 'project',
        redirect: (to) => ({ path: '/workspace/home', query: to.query }),
      },
      {
        path: 'home',
        name: 'Home',
        component: () => import('../views/WorkspaceRouteView.vue'),
      },
      {
        path: 'tech',
        name: 'TechLibrary',
        component: () => import('../views/TechLibraryView.vue'),
      },
      {
        path: 'projects',
        name: 'WorkspaceProjects',
        component: () => import('../views/ProjectsView.vue'),
      },
      {
        path: 'autopilot',
        name: 'WorkspaceAutopilot',
        component: () => import('../modules/ai/autopilot/WorkspaceAutopilotView.vue'),
      },
      {
        path: 'ai-tools',
        name: 'WorkspaceAiTools',
        component: () => import('../modules/ai/tools/WorkspaceAiToolsView.vue'),
      },
      // 动态步骤路由：匹配所有 flow 步骤
      // 路由验证放宽，允许任何步骤路径（由 flow.json 动态决定）
      {
        path: ':step',
        name: ':step',
        beforeEnter: (to) => String(to.params.step || '').toLowerCase() !== 'configure',
        component: () => import('../views/WorkspaceRouteView.vue'),
      },
    ],
    meta: {
      title: 'Workspace',
      requiresProject: true,
    },
  },
]

const router = createRouter({
  history: createWebHashHistory(),
  routes,
})

// 路由守卫：确保有项目才能进入工作区
router.beforeEach((to, _from, next) => {
  if (to.meta.requiresProject) {
    // 这里可以检查是否有打开的项目
    // 暂时先允许通过，后续可以添加验证逻辑
    next()
  } else {
    next()
  }
})

export default router
