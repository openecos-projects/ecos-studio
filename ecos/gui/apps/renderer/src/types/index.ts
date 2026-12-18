import type {
  DesignTool,
  ManualPdkConfiguration,
  PdkReadiness,
  ProjectManifestType,
  WorkspaceConfig as SharedWorkspaceConfig,
  WorkspaceParameters as SharedWorkspaceParameters,
  WorkspaceStatus as SharedWorkspaceStatus,
  WorkspaceSummary,
} from '@ecos-studio/shared'

export interface Thumbnail {
  id: number
  label: string
  description?: string
  thumbnailUrl?: string
  imageUrl?: string
  size?: string
  dimensions?: string
  format?: string
}

export type ProjectStatus = SharedWorkspaceStatus
export type { DesignTool }

export interface Project extends Omit<WorkspaceSummary, 'lastOpened'> {
  lastOpened: Date
  projectType?: ProjectManifestType
}

// New Project Wizard Types
export type WorkspaceParameters = SharedWorkspaceParameters

export type WorkspaceConfig = SharedWorkspaceConfig & {
  updateBaseline?: { revision?: number; parameters: SharedWorkspaceConfig['parameters'] }
}

// 已导入的 PDK 信息（持久化存储）
export interface ImportedPdk {
  id: string
  name: string // 显示名称，如 "ICS55 PDK"
  path: string // PDK 根目录绝对路径
  description: string // 描述
  techNode: string // 工艺节点，如 "55nm"
  pdkId: string // 后端 pdk 标识符，如 "ics55"
  importedAt: string // ISO 日期字符串
  detectedFiles?: {
    // 扫描到的目录结构摘要
    directories: string[]
    files: string[]
  }
  source?: string
  version?: string
  readiness: PdkReadiness
  supportsEccDefaults: boolean
  defaultResources?: ManualPdkConfiguration
}

export interface DesignFile {
  id: string
  name: string
  path: string
  type: 'verilog' | 'vhdl' | 'systemverilog' | 'constraint' | 'other'
  size?: number
}

export interface WizardStep {
  id: number
  title: string
  description: string
  isCompleted: boolean
  isActive: boolean
}
