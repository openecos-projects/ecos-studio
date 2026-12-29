import type { EcosupComponentProgress } from '@ecos-studio/shared'
import { formatBytes } from '@/utils/formatBytes'
import { useI18n } from '@/i18n'
import type { InstallProgress, ResourceAction, ResourceItem } from '@/api/plugin'
import { CHECKSUM_MISSING_HINT, updateCheckFootnote } from './pluginResourceMeta'

const { t } = useI18n()

export type ResourceType = 'tool' | 'pdk' | 'mpc'
export type StatusKind = 'available' | 'installed' | 'update' | 'installing' | 'error'
export type RowAction =
  | 'review_plan'
  | 'install'
  | 'update'
  | 'replace'
  | 'cancel'
  | 'uninstall'
  | 'remove_reference'
  | 'none'
export type PrimaryRowAction = 'install' | 'update' | 'replace'
export type RemovalRowAction = 'uninstall' | 'remove_reference'

export interface ResourceActionExecutor {
  installResource(resourceId: string): Promise<void>
  updateResource(resourceId: string): Promise<void>
}

export interface ResourceRow {
  id: string
  type: ResourceType
  name: string
  resourceName: string
  description: string
  descriptionTitle: string
  version: string
  sizeLabel: string
  sizeMb: number
  platform: string
  statusText: string
  statusTitle: string
  statusKind: StatusKind
  errorDetail: string | null
  hasDownloadError: boolean
  icon: string
  accent: string
  flowTags: string[]
  isFrontendTool: boolean
  requires: string[]
  missingRequires: string[]
  dependencyLabel: string
  checksumHint: string | null
  updateCheckLabel: string | null
  planBusy?: boolean
  progressPercent: number | null
  progressMessage: string | null
  actions: ResourceAction[]
  resource: ResourceItem
}

const toolMeta: Record<string, { icon: string; accent: string }> = {
  openroad: { icon: 'O', accent: '#79c142' },
  yosys: { icon: 'Y', accent: '#63666d' },
  slang: { icon: 'SV', accent: '#7c5fb4' },
  surfer: { icon: 'W', accent: '#2f8f83' },
  'ecc-fe-soc': { icon: 'SOC', accent: '#4f7f75' },
  'ecc-fe-cpu': { icon: 'CPU', accent: '#4f7f75' },
  'ecc-fe': { icon: 'FE', accent: '#4f7f75' },
  'riscv-toolchain': { icon: 'RV', accent: '#b35f3a' },
  riscv: { icon: 'RV', accent: '#b35f3a' },
  klayout: { icon: 'K', accent: '#d99427' },
  magic: { icon: 'M', accent: '#6b7078' },
  netgen: { icon: 'N', accent: '#607d8b' },
  verilator: { icon: 'V', accent: '#4b87c5' },
  iverilog: { icon: 'I', accent: '#4f7f75' },
}

const mpcMeta = { icon: 'MPC', accent: '#3f7cac' }

export function formatResourceSize(
  size: number | null,
  partial = false,
): {
  sizeLabel: string
  sizeMb: number
} {
  if (!size || size <= 0) return { sizeLabel: '-', sizeMb: 0 }

  const sizeMb = size / (1024 * 1024)
  return { sizeLabel: `${partial ? '≥ ' : ''}${formatResourceSizeMb(sizeMb)}`, sizeMb }
}

export function formatResourceSizeMb(sizeMb: number): string {
  if (!Number.isFinite(sizeMb) || sizeMb <= 0) return '0.00 MB'
  if (sizeMb >= 1024) return `${(sizeMb / 1024).toFixed(2)} GB`
  return `${sizeMb.toFixed(2)} MB`
}

export function formatResourceVersion(version: string): string {
  const normalized = String(version).trim()
  if (!normalized) return '-'
  if (/^v?latest$/i.test(normalized)) return 'latest'
  // A pinned commit may start with a digit, but is not a release number.
  if (/^[0-9a-f]{40}$/i.test(normalized)) return normalized
  return normalized.replace(/^v?(?=\d)/i, 'v')
}

function versionLabel(resource: ResourceItem): string {
  const version =
    resource.active_version ||
    resource.installed_version ||
    (resource.source === 'local' ? undefined : resource.available_versions[0])
  if (!version) {
    return resource.source === 'local' ? t('local') : '-'
  }
  return formatResourceVersion(version)
}

function iconFor(resource: ResourceItem): string {
  const label = resource.display_name || resource.name || '?'
  if (resource.type === 'pdk') {
    return (resource.name || label).slice(0, 5)
  }
  if (resource.type === 'mpc') {
    return mpcMeta.icon
  }

  const haystack = `${resource.name} ${resource.display_name}`.toLowerCase()
  const match = Object.entries(toolMeta).find(([key]) => haystack.includes(key))
  if (match) {
    return match[1].icon
  }
  return label.slice(0, 1).toUpperCase()
}

function accentFor(resource: ResourceItem): string {
  if (resource.type === 'pdk') {
    return resource.active ? '#4f7f75' : '#6b7078'
  }
  if (resource.type === 'mpc') {
    return mpcMeta.accent
  }

  const haystack = `${resource.name} ${resource.display_name}`.toLowerCase()
  const match = Object.entries(toolMeta).find(([key]) => haystack.includes(key))
  if (match) {
    return match[1].accent
  }
  return '#68707d'
}

export function frontendFlowTagsFor(resource: ResourceItem): string[] {
  if (resource.type !== 'tool') return []
  const haystack =
    `${resource.name} ${resource.display_name} ${resource.description}`.toLowerCase()
  const tags: string[] = []

  if (haystack.includes('yosys') || haystack.includes('oss cad')) {
    tags.push('Review', 'Yosys')
  }
  if (haystack.includes('slang')) tags.push('Elab')
  if (haystack.includes('verilator') || haystack.includes('oss cad')) {
    tags.push('Lint', 'Sim')
  }
  if (haystack.includes('riscv')) tags.push('CPU Tests', 'CoreMark')
  if (haystack.includes('surfer')) tags.push('Wave')
  if (haystack.includes('ecc-fe') || haystack.includes('frontend flow runtime')) {
    tags.push('Frontend CLI')
  }
  if (haystack.includes('soc harness')) tags.push('SoC Harness')
  if (haystack.includes('example')) tags.push('Examples')
  if (haystack.includes('cpu adapter')) tags.push('CPU Adapter')

  return [...new Set(tags)]
}

function progressPercentFor(progress: InstallProgress | undefined): number | null {
  if (!progress) return null
  return Math.max(0, Math.min(100, Math.round((progress.progress || 0) * 100)))
}

export function compactResourceMessage(
  message: string | null | undefined,
  fallback: string = t('resourceOperationFailed'),
): string {
  const text = message?.trim()
  if (!text) return fallback

  const lower = text.toLowerCase()
  const hasUrl = /https?:\/\//i.test(text)
  const isShortDisplayText =
    text.length <= 80 &&
    !hasUrl &&
    !text.includes('\n') &&
    !lower.includes('fetch failed') &&
    !lower.includes('und_err')

  if (/timeout|timed out/.test(lower)) return t('connectionTimeout')
  if (isDownloadFailure(text) || hasUrl) return t('downloadFailed')
  if (isShortDisplayText) return text
  if (lower.includes('checksum') || lower.includes('hash') || lower.includes('integrity'))
    return t('verificationFailed')
  if (lower.includes('post-install') || lower.includes('post_install'))
    return t('postInstallFailed')
  if (lower.includes('not found') || lower.includes('missing'))
    return t('resourceNotFound')
  return fallback
}

function isDownloadFailure(message: string): boolean {
  return /failed to download|download failed|fetch failed|network error|timeout|timed out|und_err|econnreset|econnrefused|enotfound|eai_again|http [45]\d\d/i.test(
    message,
  )
}

function installedStatusText(resource: ResourceItem): string {
  if (isLocalTool(resource)) {
    return t('local')
  }
  if (resource.type === 'pdk' && resource.active) {
    return t('active')
  }
  return t('installed')
}

function isLocalTool(resource: ResourceItem): boolean {
  return (
    resource.type === 'tool' &&
    resource.status === 'installed' &&
    resource.source === 'local' &&
    resource.health.managed === false
  )
}

function isReplaceableLocalTool(resource: ResourceItem): boolean {
  return isLocalTool(resource) && resource.actions.includes('install')
}

function errorStatusText(resource: ResourceItem): string {
  if (resource.status === 'missing') return t('missing')
  if (resource.status === 'invalid') return t('invalid')
  return t('error')
}

function rowDescription(resource: ResourceItem): { text: string; title: string } {
  const text = resource.description || resource.path || ''
  if (resource.error) {
    return {
      text: compactResourceMessage(resource.error),
      title: resource.error,
    }
  }
  return { text, title: text }
}

function progressStatusText(progress: InstallProgress | undefined): string {
  switch (progress?.phase) {
    case 'downloading':
      return t('downloading')
    case 'verifying':
      return t('verifying')
    case 'extracting':
      return t('extracting')
    case 'post_install':
      return t('postInstall')
    case 'uninstalling':
      return t('removing')
    case 'done':
      return t('installed')
    case 'cancelled':
      return t('cancelled')
    case 'error':
      return t('error')
    default:
      return t('installing')
  }
}

function mapStatus(
  resource: ResourceItem,
  progress: InstallProgress | undefined,
): { kind: StatusKind; text: string } {
  if (
    progress ||
    resource.status === 'installing' ||
    resource.status === 'uninstalling' ||
    resource.status === 'removing'
  ) {
    return {
      kind: 'installing',
      text: progressStatusText(progress),
    }
  }

  switch (resource.status) {
    case 'installed':
      return { kind: 'installed', text: installedStatusText(resource) }
    case 'update_available':
      return {
        kind: 'update',
        text:
          resource.update_kind === 'rebuild' ? t('republished') : t('updateAvailable'),
      }
    case 'error':
    case 'missing':
    case 'invalid':
      return { kind: 'error', text: errorStatusText(resource) }
    default:
      return { kind: 'available', text: t('available') }
  }
}

export function rowActionForStatus(resource: ResourceItem): RowAction {
  if (resource.provider === 'ecosup') {
    if (resource.status === 'available') return 'review_plan'
    if (resource.actions.includes('remove_reference')) return 'remove_reference'
    if (resource.actions.includes('uninstall')) return 'uninstall'
    return 'none'
  }
  const actions = new Set<ResourceAction>(resource.actions)

  if (resource.status === 'installing') {
    return 'cancel'
  }
  if (resource.status === 'uninstalling' || resource.status === 'removing') {
    return 'none'
  }
  if (
    (resource.status === 'update_available' || resource.status === 'error') &&
    actions.has('update')
  ) {
    return 'update'
  }
  if (isReplaceableLocalTool(resource)) {
    return 'replace'
  }
  if (
    (resource.status === 'available' || resource.status === 'error') &&
    actions.has('install')
  ) {
    return 'install'
  }
  if (actions.has('uninstall')) {
    return 'uninstall'
  }
  if (actions.has('remove_reference')) {
    return 'remove_reference'
  }

  return 'none'
}

export function primaryActionForRow(row: ResourceRow): PrimaryRowAction | null {
  const action = rowActionForStatus(row.resource)
  if (action === 'install' || action === 'update' || action === 'replace') {
    return action
  }
  return null
}

export function removalActionForRow(row: ResourceRow): RemovalRowAction | null {
  const action = rowActionForStatus(row.resource)
  if (action === 'uninstall' || action === 'remove_reference') {
    return action
  }
  if (action === 'replace' && row.resource.actions.includes('remove_reference')) {
    return 'remove_reference'
  }
  return null
}

export function canImportLocalResource(row: ResourceRow): boolean {
  return (
    row.statusKind !== 'installing' &&
    (row.type === 'pdk' ||
      (row.type === 'tool' &&
        row.resource.provider !== 'ecosup' &&
        row.resource.source !== 'ecosup'))
  )
}

function isCompilerToolchainRow(row: ResourceRow): boolean {
  if (row.type !== 'tool') return false
  const category = row.resource.category.toLowerCase()
  const haystack =
    `${row.resource.name} ${row.resource.display_name} ${row.resource.description}`.toLowerCase()
  return (
    category.includes('toolchain') ||
    category.includes('compiler') ||
    haystack.includes('gnu toolchain') ||
    haystack.includes('risc-v gnu') ||
    haystack.includes('riscv-toolchain') ||
    haystack.includes('bare-metal gcc') ||
    haystack.includes('ecc-fe') ||
    haystack.includes('frontend flow runtime')
  )
}

export function isEdaToolRow(row: ResourceRow): boolean {
  return row.type === 'tool' && !isCompilerToolchainRow(row)
}

export function createPrimaryActionTask(
  row: ResourceRow,
  executor: ResourceActionExecutor,
): Promise<void> | null {
  const action = primaryActionForRow(row)
  if (action === 'update') {
    return executor.updateResource(row.resource.id)
  }
  if (action === 'install' || action === 'replace') {
    return executor.installResource(row.resource.id)
  }
  return null
}

export async function runPrimaryAction(
  row: ResourceRow,
  executor: ResourceActionExecutor,
): Promise<void> {
  const task = createPrimaryActionTask(row, executor)
  if (!task) {
    return
  }
  await task
}

function resourceDisplayNameFromId(resourceId: string): string {
  return resourceId.replace(/^(tool|pdk):/, '')
}

function dependencyLabel(resource: ResourceItem): string {
  const requirements = resource.requires ?? []
  if (requirements.length === 0) return ''
  const missing = resource.missing_requires ?? []
  if (missing.length > 0) {
    return `Installs ${missing.length} required: ${missing
      .map(resourceDisplayNameFromId)
      .join(', ')}`
  }
  return `Requires: ${requirements.map(resourceDisplayNameFromId).join(', ')}`
}

export function resourceToRow(
  resource: ResourceItem,
  progress: InstallProgress | undefined,
  component?: EcosupComponentProgress,
  planBusy = false,
): ResourceRow {
  if (component) {
    const { status, downloadedBytes, totalBytes } = component
    const phase =
      status === 'downloading' || status === 'verifying' || status === 'extracting'
        ? t(status)
        : t('installing')
    progress = {
      resourceId: resource.id,
      resourceName: resource.name,
      tool: resource.name,
      phase: 'installing',
      progress: totalBytes ? downloadedBytes / totalBytes : 0,
      message: [
        phase,
        totalBytes && formatBytes(downloadedBytes) + ' / ' + formatBytes(totalBytes),
      ]
        .filter(Boolean)
        .join(' · '),
    }
  }
  const progressPercent = progressPercentFor(progress)
  const progressMessage = progress?.message.trim() ? progress.message.trim() : null
  const size = formatResourceSize(resource.size, resource.size_partial)
  const status = mapStatus(resource, progress)
  const description = rowDescription(resource)
  const flowTags = frontendFlowTagsFor(resource)
  // The update pill already covers remediation while an update is pending;
  // surface the checksum warning only when no update badge takes precedence.
  const checksumHint =
    resource.checksum_missing === true &&
    status.kind !== 'installing' &&
    status.kind !== 'update'
      ? CHECKSUM_MISSING_HINT
      : null
  const updateCheckLabel = updateCheckFootnote(resource.health?.update_check)

  return {
    id:
      resource.type === 'pdk' && resource.path
        ? `installation:${resource.id}`
        : resource.id,
    type: resource.type,
    name: resource.display_name || resource.name,
    resourceName: resource.name,
    description: description.text,
    descriptionTitle: description.title,
    version: versionLabel(resource),
    sizeLabel: size.sizeLabel,
    sizeMb: size.sizeMb,
    platform: resource.platform || (resource.source === 'local' ? t('local') : ''),
    statusText: status.text,
    statusTitle: status.kind === 'error' ? resource.error || '' : '',
    statusKind: status.kind,
    errorDetail: status.kind === 'error' ? resource.error : null,
    hasDownloadError:
      resource.status === 'error' &&
      resource.available_versions.length > 0 &&
      (resource.actions.includes('install') || resource.actions.includes('update')) &&
      isDownloadFailure(resource.error ?? ''),
    icon: iconFor(resource),
    accent: accentFor(resource),
    flowTags,
    isFrontendTool: flowTags.length > 0,
    requires: resource.requires ?? [],
    missingRequires: resource.missing_requires ?? [],
    dependencyLabel: dependencyLabel(resource),
    checksumHint,
    updateCheckLabel,
    planBusy,
    progressPercent,
    progressMessage,
    actions: resource.actions,
    resource,
  }
}
