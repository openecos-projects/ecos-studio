import { computed } from 'vue'
import { useI18n } from '@/i18n'

const en = {
  title: 'Local Storage & Cleanup',
  close: 'Close',
  total: 'Total local disk usage',
  projects: 'Projects',
  shared: 'Shared toolchain (protected from cleanup)',
  resources: 'Managed Tools / PDK Cache',
  refresh: 'Refresh',
  loading: 'Scanning local storage…',
  failed: 'Could not inspect local storage. Try refreshing.',
  folderFailed: 'Could not open the folder.',
  partial: 'Scan incomplete. Totals may be lower than actual usage.',
  empty: 'No local projects found.',
  noWorkspaces: 'No registered workspaces.',
  baseline: 'Baseline',
  locked: 'Locked',
  missing: 'Unavailable',
  cleanupCandidate: 'Cleanup candidate',
  openFolder: 'Open Folder',
  openProject: 'Open in Project Hub',
  safety:
    'Baseline and locked workspaces are protected. Review cleanup candidates in Project Hub before removing them.',
}

const zh: typeof en = {
  title: '本地存储与清理',
  close: '关闭',
  total: '本地磁盘总用量',
  projects: '项目',
  shared: '共享工具链（清理时保留）',
  resources: '托管工具 / PDK 缓存',
  refresh: '刷新',
  loading: '正在扫描本地存储…',
  failed: '无法检查本地存储，请刷新重试。',
  folderFailed: '无法打开文件夹。',
  partial: '扫描未完成，统计值可能低于实际用量。',
  empty: '未找到本地项目。',
  noWorkspaces: '没有已注册的工作区。',
  baseline: '基线',
  locked: '已锁定',
  missing: '不可用',
  cleanupCandidate: '可清理候选',
  openFolder: '打开文件夹',
  openProject: '在项目中心打开',
  safety: '基线和已锁定的工作区受到保护。删除前请在项目中心检查可清理的工作区。',
}

export function useStorageI18n() {
  const { locale } = useI18n()
  return computed(() => (locale.value === 'zh-CN' ? zh : en))
}
