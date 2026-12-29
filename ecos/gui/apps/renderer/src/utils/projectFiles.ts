import {
  isAbsoluteLocalPath,
  joinLocalPath,
  type DesktopProjectTextFileChunk,
  type DesktopProjectTextFileTail,
} from '@ecos-studio/shared'
import { getDesktopApi } from '@/platform/desktop'

export interface ProjectFilePathOptions {
  projectPath?: string
}

export function resolveProjectFilePath(path: string, projectPath?: string): string {
  if (!path || !projectPath || isAbsoluteLocalPath(path)) {
    return path
  }

  return joinLocalPath(projectPath, path)
}

function isGzipFilePath(path: string): boolean {
  return path.toLowerCase().endsWith('.gz')
}

async function gunzipToText(bytes: Uint8Array): Promise<string> {
  const stream = new Blob([bytes.slice()])
    .stream()
    .pipeThrough(new DecompressionStream('gzip'))
  const buffer = await new Response(stream).arrayBuffer()
  return new TextDecoder().decode(buffer)
}

export async function readProjectTextFile(
  path: string,
  options: ProjectFilePathOptions = {},
): Promise<string> {
  const resolvedPath = resolveProjectFilePath(path, options.projectPath)
  if (isGzipFilePath(resolvedPath)) {
    const bytes = await getDesktopApi().workspace.readProjectBinaryFile(resolvedPath)
    return await gunzipToText(bytes)
  }

  return await getDesktopApi().workspace.readProjectTextFile(resolvedPath)
}

export async function readOptionalProjectTextFile(
  path: string,
  options: ProjectFilePathOptions = {},
): Promise<string | null> {
  const resolvedPath = resolveProjectFilePath(path, options.projectPath)
  const workspace = getDesktopApi().workspace
  const readOptional = workspace.readOptionalProjectTextFile
  if (typeof readOptional === 'function') {
    return await readOptional.call(workspace, resolvedPath)
  }

  try {
    return await workspace.readProjectTextFile(resolvedPath)
  } catch (error) {
    if (
      typeof error === 'object' &&
      error !== null &&
      'message' in error &&
      typeof error.message === 'string' &&
      error.message.includes('ENOENT')
    ) {
      return null
    }

    throw error
  }
}

export async function readWorkspaceParametersFile(
  _workspacePath: string,
): Promise<Record<string, unknown> | null> {
  return await getDesktopApi().workspaceResources.readParameters()
}

export async function readOptionalProjectTextFileTail(
  path: string,
  maxChars: number,
  options: ProjectFilePathOptions = {},
): Promise<DesktopProjectTextFileTail | null> {
  const resolvedPath = resolveProjectFilePath(path, options.projectPath)
  const workspace = getDesktopApi().workspace
  const readTail = workspace.readOptionalProjectTextFileTail
  if (typeof readTail === 'function') {
    return await readTail.call(workspace, resolvedPath, maxChars)
  }

  const fullContent = await readOptionalProjectTextFile(resolvedPath)
  if (fullContent === null) return null

  return {
    content: fullContent.slice(-maxChars),
    truncated: fullContent.length > maxChars,
    sizeBytes: new TextEncoder().encode(fullContent).byteLength,
  }
}

/** Reads one Electron-main bounded chunk of a project-scoped text file. */
export async function readOptionalProjectTextFileChunk(
  path: string,
  fromOffsetBytes: number,
  maxBytes: number,
  options: ProjectFilePathOptions = {},
): Promise<DesktopProjectTextFileChunk | null> {
  const resolvedPath = resolveProjectFilePath(path, options.projectPath)
  const workspace = getDesktopApi().workspace
  const readChunk = workspace.readOptionalProjectTextFileChunk
  if (typeof readChunk !== 'function') return null
  return await readChunk.call(workspace, resolvedPath, fromOffsetBytes, maxBytes)
}

export async function writeProjectTextFile(
  path: string,
  content: string,
  options: ProjectFilePathOptions = {},
): Promise<void> {
  const resolvedPath = resolveProjectFilePath(path, options.projectPath)
  await getDesktopApi().workspace.writeProjectTextFile(resolvedPath, content)
}
