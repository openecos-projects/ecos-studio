import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { AI_CONTRACT_VERSION, AI_KIT_VERSION } from '../packages/ai-core/src/contracts.ts'
import {
  DIAGNOSTIC_SCHEMA_VERSION,
  ERROR_CORE_VERSION,
  ERROR_ENVELOPE_SCHEMA_VERSION,
} from '../packages/error-core/src/contracts.ts'
import { readWorkspaceFile, workspaceFiles } from './workspace-files.mjs'

const aiSync = JSON.parse(readWorkspaceFile('packages/.ai-kit-sync.json'))
const errorSync = JSON.parse(readWorkspaceFile('packages/.error-kit-sync.json'))

// Studio owns these additions. Keep the offline estimators, measurement adapters,
// reference data and tool policy tests outside the upstream AI Kit file list.
const studioFiles = [
  'ai-core/src/__tests__/area.json',
  'ai-core/src/__tests__/timing.json',
  'ai-core/src/areaEstimator.test.ts',
  'ai-core/src/areaEstimator.ts',
  'ai-core/src/areaMeasurement.ts',
  'ai-core/src/proposalPolicy.test.ts',
  'ai-core/src/timingEstimator.test.ts',
  'ai-core/src/timingEstimator.ts',
  'ai-core/src/timingMeasurement.ts',
]

// Reconcile these patches when syncing. Replacing any file with the upstream
// bytes will remove it from the measured differences and fail this inventory.
const studioPatches = [
  'ai-core/src/agentPriors.ts', // ICS55 area estimation priors
  'ai-core/src/diagnosis.ts', // utilization overflow detection and rescue
  'ai-core/src/goldenFixtures.test.ts', // non-finite Pareto inputs
  'ai-core/src/index.ts', // area and timing exports
  'ai-core/src/ppaSolver.ts', // calibrated area estimates and Pareto filtering
  'ai-core/src/proposalPolicy.ts', // PDK inspection and estimation tools
  'ai-ui/src/components/AiDemoGallery.vue', // course lab metadata
]

describe('mirrored kit ownership', () => {
  it('keeps the published versions and schema constants in sync', () => {
    expect(ERROR_CORE_VERSION).toBe('1.0.0')
    expect(errorSync).toMatchObject({
      errorCoreVersion: ERROR_CORE_VERSION,
      envelopeSchemaVersion: ERROR_ENVELOPE_SCHEMA_VERSION,
      diagnosticSchemaVersion: DIAGNOSTIC_SCHEMA_VERSION,
    })
    expect(aiSync).toMatchObject({
      aiKitVersion: AI_KIT_VERSION,
      aiContractVersion: AI_CONTRACT_VERSION,
    })
  })

  it.each([
    ['error', errorSync, errorSync.errorCoreVersion],
    ['ai', aiSync, aiSync.aiKitVersion],
  ])('matches both %s packages to their sync manifest', (kit, manifest, version) => {
    expect(manifest.schemaVersion).toBe(1)

    const mirrored = new Map(manifest.files.map(({ path, sha256 }) => [path, sha256]))
    expect(mirrored.size).toBe(manifest.files.length)
    for (const sha256 of mirrored.values()) expect(sha256).toMatch(/^[a-f0-9]{64}$/)
    for (const name of [`${kit}-core`, `${kit}-ui`]) {
      const path = `${name}/package.json`
      expect([...mirrored.keys()]).toContain(path)
      expect(JSON.parse(readWorkspaceFile(`packages/${path}`))).toMatchObject({
        name: `@ecos/${name}`,
        version,
      })
    }

    const local = []
    const patched = []
    for (const file of workspaceFiles) {
      if (
        !file.startsWith(`packages/${kit}-core/`) &&
        !file.startsWith(`packages/${kit}-ui/`)
      )
        continue
      const path = file.slice('packages/'.length)
      if (!mirrored.has(path)) {
        local.push(path)
        continue
      }
      const text = readWorkspaceFile(file).replaceAll('\r\n', '\n')
      const hash = createHash('sha256').update(text).digest('hex')
      if (hash !== mirrored.get(path)) patched.push(path)
      mirrored.delete(path)
    }
    expect({ missing: [...mirrored.keys()], local, patched }).toEqual({
      missing: [],
      local: kit === 'ai' ? studioFiles : [],
      patched: kit === 'ai' ? studioPatches : [],
    })
  })
})

const commercialCode = /\b(?:quota|tenant|billing|factory\.internal)\./i

describe('open-core error codes', () => {
  it('keeps commercial namespaces out of packages and apps', () => {
    const violations = []
    for (const file of workspaceFiles) {
      const text = readWorkspaceFile(file)
      const match = commercialCode.exec(text)
      if (match) {
        const line = text.slice(0, match.index).split('\n').length
        violations.push(`${file}:${line} contains ${match[0]}`)
      }
    }
    expect(violations).toEqual([])
  })

  it.each([
    'quota.exceeded',
    'tenant.missing',
    'billing.denied',
    'factory.internal.failure',
  ])('detects %s in a payload', (code) =>
    expect(JSON.stringify({ code })).toMatch(commercialCode),
  )
})
