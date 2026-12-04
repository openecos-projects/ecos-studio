import { createRouter, createWebHashHistory, START_LOCATION } from 'vue-router'
import type { RouteRecordRaw } from 'vue-router'
import { hasOpenWorkspace } from '../composables/useWorkspace'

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
        path: 'configure',
        name: 'WorkspaceConfigure',
        beforeEnter: () => false,
        component: () => import('../views/WorkspaceRouteView.vue'),
      },
      // 保留旧步骤深链，将步骤作为首页选择传递。
      {
        path: ':step',
        name: ':step',
        redirect: (to) => ({
          path: '/workspace/home',
          query: { ...to.query, step: String(to.params.step) },
        }),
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

router.beforeEach((to, from) => {
  if (!to.meta.requiresProject || hasOpenWorkspace()) return true
  // App restores the current window's workspace after the first route resolves.
  if (from === START_LOCATION) return true
  return { name: 'ECC', replace: true }
})

export default router
