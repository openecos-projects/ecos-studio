import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { type DesktopRtlFastcheck, type DesktopRtlFile } from '@ecos-studio/shared'
import { runFastcheck } from '../fastcheckService'
import { sourcePath, withSourceDirectory } from '../studioSourcesJail'

// Check each parent through the pinned directory handle before creating a child.
export async function ensureSourceParent(
  root: string,
  path: string,
  created: string[] = [],
  verifyRoot?: () => Promise<void>,
) {
  let parent = root
  for (const part of sourcePath(path).split('/').slice(0, -1)) {
    const child = join(parent, part)
    await withSourceDirectory(parent, async (dir) => {
      await verifyRoot?.()
      try {
        await mkdir(join(dir, part))
        created.push(child)
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e
      }
    })
    parent = child
  }
  return parent
}

export async function withRtlFiles<T>(
  files: DesktopRtlFile[],
  task: (dir: string) => Promise<T>,
) {
  const dir = await mkdtemp(join(tmpdir(), 'ecos-rtl-'))
  try {
    for (const file of files) {
      const path = join(dir, sourcePath(file.path))
      await mkdir(dirname(path), { recursive: true })
      await writeFile(path, file.content, { flag: 'wx', mode: 0o600 })
    }
    return await task(dir)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

export async function verifyRtl(
  files: DesktopRtlFile[],
  top?: string,
  check = runFastcheck,
): Promise<DesktopRtlFastcheck> {
  if (!files.some((f) => /\.s?v$/i.test(f.path)))
    return {
      available: false,
      executed: false,
      passed: false,
      summary: '没有可检查的 RTL 文件',
    }
  // Never let a preprocessor include reach out of the temporary input tree.
  for (const { content } of files) {
    for (const directive of content.matchAll(/`include\b([^\r\n]*)/g)) {
      const name = /^\s*"([^"]+)"/.exec(directive[1])?.[1]
      if (!name || name.startsWith('/') || /[:\\`]|(?:^|\/)\.\.(?:\/|$)/.test(name))
        throw Error('Unsafe RTL include')
    }
  }
  return withRtlFiles(files, async (projectRoot) => {
    const result = await check(
      { projectRoot, top, files: files.map((f) => f.path), overrides: [] },
      {
        PATH: process.env.PATH,
        CHIPCOMPILER_OSS_CAD_DIR: process.env.CHIPCOMPILER_OSS_CAD_DIR,
        LANG: 'C.UTF-8',
      },
    )
    if (!result.available)
      return {
        available: false,
        executed: false,
        passed: false,
        summary: '未检测到 Slang/Verilator，仅完成基础词法体检',
      }
    return {
      available: true,
      executed: true,
      passed: result.passed,
      diagnostics: result.diagnostics,
      summary: result.passed ? 'RTL 静态检查通过' : 'RTL 静态检查未通过',
    }
  })
}
