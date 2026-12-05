import { useI18n } from '@/i18n'

const messages = {
  title: ['Sources & Constraints', '源文件与约束'],
  files: ['Files', '文件'],
  search: ['Search in Files', '跨文件搜索'],
  filter: ['Filter by file path', '按文件路径筛选'],
  query: ['Search source text', '搜索源文件内容'],
  rtl: ['RTL', 'RTL'],
  constraints: ['Constraints (SDC / TCL)', '约束（SDC / TCL）'],
  config: ['Config', '配置'],
  docs: ['Docs / Other', '文档 / 其他'],
  loadingFiles: ['Loading project files…', '正在加载项目文件…'],
  loadingFile: ['Opening source file…', '正在打开源文件…'],
  loadingEditor: ['Loading editor…', '正在加载编辑器…'],
  searching: ['Searching project files…', '正在搜索项目文件…'],
  noFiles: ['No matching files', '没有匹配的文件'],
  noMatches: ['No matches found', '未找到匹配项'],
  selectFile: ['Select a file to open it in the editor.', '选择文件以在编辑器中打开。'],
  partial: [
    'Some results were omitted due to scan limits or unreadable files.',
    '因扫描限制或文件无法读取，部分结果已省略。',
  ],
  modified: ['Modified', '已修改'],
  readOnly: ['Read-only', '只读'],
  save: ['Save (Ctrl+S)', '保存（Ctrl+S）'],
  reload: ['Reload', '重新加载'],
  discard: ['Discard unsaved changes to this file?', '放弃此文件中尚未保存的更改？'],
  compare: ['Compare vs Workspace', '与工作区比较'],
  compareSource: ['Compare Source Diff', '比较源文件差异'],
  diffTitle: ['Workspace Source Diff', '工作区源文件差异'],
  diffLoading: [
    'Comparing project sources with the workspace snapshot…',
    '正在比较项目源文件和工作区快照…',
  ],
  noChanges: [
    'Project sources match this workspace snapshot.',
    '项目源文件与此工作区的快照一致。',
  ],
  added: ['+ added', '+ 新增'],
  changed: ['~ modified', '~ 修改'],
  removed: ['− removed', '− 删除'],
  truncated: ['Diff preview truncated', '差异预览已截断'],
  branch: ['Keep Baseline & Create Verification Branch', '保留基线并创建验证分支'],
  newBranch: ['Keep Baseline · New Verification Branch', '保留基线 · 新建验证分支'],
  refreshInPlace: ['Refresh Workspace In-Place', '原地刷新工作区'],
  refresh: ['Refresh Workspace', '刷新工作区'],
  confirmRefresh: [
    'Refresh this workspace with the current project sources? Existing flow results may be invalidated.',
    '使用当前项目源文件刷新此工作区？现有流程结果可能失效。',
  ],
  refreshed: ['Workspace refreshed', '工作区已刷新'],
  dirtyNotice: [
    'Project sources or constraints were updated. Compare diffs or create a clean verification branch to preserve your baseline.',
    '项目源文件或约束已更新。请比较差异，或新建验证分支以保留基线。',
  ],
  return: ['Return to Workspace', '返回工作区'],
} as const

export function useProjectSourcesI18n() {
  const { locale } = useI18n()
  return (key: keyof typeof messages): string =>
    messages[key][locale.value === 'zh-CN' ? 1 : 0]
}
