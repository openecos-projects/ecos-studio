import { opendir } from 'node:fs/promises'
import { join } from 'node:path'
import { inferRtlStructure } from '@ecos/ai-core/intake'
import type {
  DesktopRtlStudioPreviewDraftRequest,
  DesktopRtlStudioPreviewDraftResult,
  DesktopRtlStudioProjectContextResult,
} from '@ecos-studio/shared'
import { checkRtlPath, sha256 } from '../rtlPatch'
import { workspaceSourceDiff } from '../studioSourcesDiff'
import {
  isExcludedSourceName,
  MAX_SOURCE_DEPTH,
  missing,
  sourcePath,
} from '../studioSourcesJail'
import { hasTestbenchModule } from './rtlStudioGuard'
import { validateFiles } from './draftFiles'
import { planProjectEccTomlSync } from './projectEccTomlSync'
import {
  assertOutsideWorkspaces,
  captureRoot,
  verifyRoot,
  displayRtlPaths,
  withProjectDirectory,
  type RootIdentity,
  expandProjectEntries,
  maxSourceBytes,
  effectiveDesign,
  projectScope,
  readOptionalText,
  isBench,
} from './projectSources'

export { assertOutsideWorkspaces } from './projectSources'

async function snapshot(project: RootIdentity, path: string, maxBytes = maxSourceBytes) {
  checkRtlPath(sourcePath(path))
  const file = await readOptionalText(project, path, maxBytes)
  return (
    file && {
      content: file.content,
      sizeBytes: file.sizeBytes,
      sha256: sha256(file.content),
    }
  )
}

export async function readProjectRtlFileOptional(
  projectRoot: string | RootIdentity,
  path: string,
  maxBytes = maxSourceBytes,
) {
  const project = await captureRoot(projectRoot)
  await assertOutsideWorkspaces(project, [path])
  return snapshot(project, path, Math.min(maxBytes, maxSourceBytes))
}

export async function loadProjectRtlContext(
  projectRoot: string | RootIdentity,
): Promise<DesktopRtlStudioProjectContextResult> {
  const project = await captureRoot(projectRoot)
  const { root } = project
  const { manifest, allowed } = await projectScope(project)
  const toml = await readOptionalText(project, 'ecc.toml')
  const design = effectiveDesign(toml?.content ?? '', manifest)
  const configured = await expandProjectEntries(project, design.rtl, allowed)
  const base = manifest.base_design
  const declared = await expandProjectEntries(
    project,
    [...(base?.rtl_list ?? []), ...(base?.filelist ? [base.filelist] : [])],
    allowed,
  )
  const candidates = new Set([...configured, ...declared])
  let remaining = 2048
  async function scan(path: string, depth: number) {
    if (
      !allowed(path) ||
      depth > MAX_SOURCE_DEPTH ||
      remaining <= 0 ||
      candidates.size >= 128
    )
      return
    await withProjectDirectory(project, join(root, path), async (dir) => {
      for await (const entry of await opendir(dir)) {
        if (--remaining < 0 || candidates.size >= 128) break
        if (
          isExcludedSourceName(entry.name) ||
          entry.name.toLowerCase() === 'config' ||
          entry.isSymbolicLink()
        )
          continue
        const child = path + '/' + entry.name
        if (!allowed(child)) continue
        if (entry.isDirectory()) await scan(sourcePath(child), depth + 1)
        else if (entry.isFile() && /\.s?vh?$/i.test(child)) candidates.add(child)
      }
    }).catch(async (e) => {
      if (!missing(e)) throw e
      await verifyRoot(project)
    })
  }
  await scan('rtl', 1)
  await scan('src', 1)
  const files: DesktopRtlStudioProjectContextResult['files'] = []
  for (const path of [...candidates].slice(0, 128)) {
    if (files.length === 64) break
    const file = await snapshot(project, path)
    if (file)
      files.push({
        path,
        sizeBytes: file.sizeBytes,
        sha256: file.sha256,
        testbench: isBench({ path, content: file.content }),
        inEccToml: configured.has(path),
      })
  }
  return {
    projectRoot: root,
    hasEccToml: !!toml,
    topModule: design.top,
    clockPort: design.clockPort,
    noClock: design.noClock ?? false,
    rtlFiles: displayRtlPaths(root, design.rtl.filter(allowed)),
    files,
  }
}

export async function loadProjectPromptSources(
  projectRoot: string | RootIdentity,
  targetFiles?: readonly string[],
) {
  const project = await captureRoot(projectRoot)
  if (
    targetFiles !== undefined &&
    (!Array.isArray(targetFiles) ||
      targetFiles.length > 6 ||
      new Set(targetFiles).size !== targetFiles.length)
  )
    throw Error('Select up to six distinct RTL files')
  const paths =
    targetFiles ??
    (await loadProjectRtlContext(project)).files
      .sort(
        (a, b) =>
          Number(a.testbench) - Number(b.testbench) ||
          Number(b.inEccToml) - Number(a.inEccToml),
      )
      .slice(0, 6)
      .map((f) => f.path)
  await assertOutsideWorkspaces(project, paths)
  let remaining = 32 * 1024
  const sources = []
  for (const [index, path] of paths.entries()) {
    const file = await snapshot(project, path)
    if (!file) throw Error('Selected RTL file is missing')
    const bytes = Buffer.from(file.content)
    const budget = Math.floor(remaining / (paths.length - index))
    // Streaming decode drops a partial multibyte character at the cut.
    const content = new TextDecoder().decode(bytes.subarray(0, budget), { stream: true })
    remaining -= Buffer.byteLength(content)
    sources.push({ path, content, testbench: isBench({ path, content: file.content }) })
  }
  return sources
}

export function buildUnifiedFileDiff(
  path: string,
  original: string | null,
  next: string,
) {
  const counts = { addedLines: 0, removedLines: 0 }
  const diff = workspaceSourceDiff(path, original ?? undefined, next, counts)
  return {
    ...counts,
    unifiedDiff: diff.unifiedDiff
      .replace(/^--- workspace\//, '--- a/')
      .replace('\n+++ project/', '\n+++ b/'),
  }
}

export async function previewDraftAgainstProject(
  input: DesktopRtlStudioPreviewDraftRequest,
  authorized?: RootIdentity,
): Promise<DesktopRtlStudioPreviewDraftResult> {
  validateFiles(input.files)
  const project = await captureRoot(authorized ?? input.projectRoot)
  await assertOutsideWorkspaces(
    project,
    input.files.map((f) => f.path),
  )
  const filePreviews: DesktopRtlStudioPreviewDraftResult['filePreviews'] = []
  const testbenchPath = input.testbenchPath ?? input.syncProjectConfig?.testbenchPath
  for (const { path, content } of input.files) {
    const original = await snapshot(project, path)
    filePreviews.push({
      path,
      kind: path === testbenchPath || hasTestbenchModule(content) ? 'testbench' : 'rtl',
      status: !original
        ? 'create'
        : original.content === content
          ? 'unchanged'
          : 'overwrite',
      isNew: !original,
      baseSha256: original?.sha256 ?? null,
      ...buildUnifiedFileDiff(path, original?.content ?? null, content),
    })
  }
  const topModule = input.syncProjectConfig
    ? input.syncProjectConfig.topModule
    : (inferRtlStructure(input.files.filter((f) => f.path !== testbenchPath))
        .recommendedTop ??
      effectiveDesign(
        (await readOptionalText(project, 'ecc.toml'))?.content ?? '',
        (await projectScope(project)).manifest,
      ).top)
  if (topModule === null && !input.syncProjectConfig) return { filePreviews }
  const plan = await planProjectEccTomlSync(project, input.files, {
    ...input.syncProjectConfig,
    topModule: topModule ?? '',
    testbenchPath,
  })
  const {
    exists,
    eccTomlSha256,
    manifestSha256,
    filelistSha256s,
    willSync,
    currentTopModule,
    nextTopModule,
    currentRtlFiles,
    nextRtlFiles,
    addedRtlFiles,
    clockPort,
    noClock,
  } = plan
  return {
    filePreviews,
    eccTomlPreview: {
      exists,
      eccTomlSha256,
      manifestSha256,
      filelistSha256s,
      willSync,
      currentTopModule,
      nextTopModule,
      currentRtlFiles: displayRtlPaths(project.root, currentRtlFiles),
      nextRtlFiles: displayRtlPaths(project.root, nextRtlFiles),
      addedRtlFiles,
      clockPort,
      noClock,
    },
  }
}
