import { primaryActionForRow, type ResourceRow } from './pluginToolsRows'
import { isInstalledLikeRow } from './pluginManagerFilters'

const backendTools = new Set([
  'ecc',
  'openroad',
  'yosys',
  'klayout',
  'magic',
  'netgen',
  'oss-cad-suite',
  'ecc-placeopt',
  'kepler',
  'kepler-formal',
])
const frontendTags = new Set(['Yosys', 'Elab', 'Lint', 'Sim', 'Wave', 'Frontend CLI'])

function summarizeSuite(
  members: ResourceRow[],
  missingRequiredPdks: Set<ResourceRow> = new Set(),
  unresolved: string[] = [],
) {
  const missing = members.filter(
    (row) => missingRequiredPdks.has(row) || !isInstalledLikeRow(row),
  )
  const installable = missing.filter((row) => {
    const action = primaryActionForRow(row)
    return action === 'install' || (action === 'update' && missingRequiredPdks.has(row))
  })
  return {
    members,
    missing,
    installable,
    unresolved,
    missingCount: missing.length + unresolved.length,
  }
}

export function buildSetupSuites(rows: ResourceRow[]) {
  const backend = rows.filter(
    ({ resource }) =>
      resource.type === 'tool' &&
      (backendTools.has(resource.name.toLowerCase()) ||
        /^(backend|rtl2gds)$/i.test(resource.category)),
  )
  const pdks = rows.filter(
    (row) =>
      row.type === 'pdk' &&
      (isInstalledLikeRow(row) || row.resource.source === 'registry'),
  )
  const ecc = backend.find((row) => row.resourceName === 'ecc')
  const requiredPdks = new Set(ecc?.requires.filter((id) => id.startsWith('pdk:')))
  const bestPdk = (candidates: ResourceRow[]) =>
    candidates.find((row) => row.resource.active && isInstalledLikeRow(row)) ??
    candidates.find(isInstalledLikeRow) ??
    candidates[0]
  const selectedPdks: ResourceRow[] = []
  const missingRequiredPdks = new Set<ResourceRow>()
  const unresolvedRequirements: string[] = []
  for (const requirement of requiredPdks) {
    const candidates = pdks.filter((row) => requirement === `pdk:${row.resourceName}`)
    const missing = ecc?.missingRequires.includes(requirement)
    const pdk = missing
      ? (candidates.find(
          (row) =>
            row.resource.source === 'registry' && primaryActionForRow(row) === 'install',
        ) ??
        candidates.find(
          (row) =>
            row.resource.source === 'registry' && primaryActionForRow(row) === 'update',
        ))
      : bestPdk(candidates)
    if (pdk && missing) missingRequiredPdks.add(pdk)
    if (pdk) selectedPdks.push(pdk)
    else unresolvedRequirements.push(requirement)
  }
  if (requiredPdks.size === 0) {
    const preferred = pdks.filter((row) =>
      /^(ics55|icsprout55(?:-pdk)?)$/i.test(row.resourceName),
    )
    const pdk = bestPdk(preferred.length ? preferred : pdks)
    if (pdk) selectedPdks.push(pdk)
  }

  return {
    backend: summarizeSuite(
      [...backend, ...selectedPdks],
      missingRequiredPdks,
      unresolvedRequirements,
    ),
    frontend: summarizeSuite(
      rows.filter(
        (row) =>
          (row.isFrontendTool && row.flowTags.some((tag) => frontendTags.has(tag))) ||
          (row.resourceName === 'iverilog' && row.type === 'tool'),
      ),
    ),
  }
}

export const ecosupSuites = [
  { id: 'backend', title: 'ecosCore', purpose: 'ecosCorePurpose' },
  { id: 'agent', title: 'ecosAgent', purpose: 'ecosAgentPurpose' },
  { id: 'cpu-sim', title: 'ecosCpuSuite', purpose: 'ecosCpuPurpose' },
] as const
