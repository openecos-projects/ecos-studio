import { lstat, mkdir, rename, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative } from 'node:path'
import { randomUUID } from 'node:crypto'
import { buildPhasedIntakeReport, redactCopilotText } from '@ecos/ai-core'
import type {
  AutopilotSessionSnapshot,
  AutopilotPendingDecision,
  DesktopRtlFile,
} from '@ecos-studio/shared'
import { isPathWithinRoot } from '../pathScope'
import { checkRtlPath, sha256 } from '../rtlPatch'
import { discoverLocalRtlFiles } from '../ai/localRtlIntakeService'
import {
  missing,
  readSourceText,
  withSourceDirectory,
  workspaceRelativePath,
} from '../studioSourcesJail'
import type { ExecutionContext } from './orchestration'

export function pause(
  a: AutopilotSessionSnapshot,
  kind: AutopilotPendingDecision['kind'],
  summary: string,
  options: AutopilotPendingDecision['options'],
) {
  a.status = kind === 'credentials_needed' ? 'awaiting_credentials' : 'awaiting_decision'
  a.pendingDecision = {
    id: randomUUID(),
    kind,
    title: summary,
    summary,
    reason: summary,
    createdAt: new Date().toISOString(),
    recommendedOptionId: options[0].id,
    options,
  }
}
export const expert = {
  id: 'switch_expert',
  kind: 'switch_expert',
  label: '切换专家模式',
  description: '停止自动修复，手动检查设计。',
} as const

async function read(path: string) {
  return withSourceDirectory(
    dirname(path),
    async (dir, verify) =>
      (await readSourceText(join(dir, basename(path)), 1024 * 1024, verify)).content,
  )
}
async function discover(a: AutopilotSessionSnapshot) {
  const root = a.projectRoot
  let paths = a.config.rtlFiles.map((path) => workspaceRelativePath(root, path))
  if (!paths.length) {
    const rtl = join(root, 'rtl')
    const dir = (await lstat(rtl).catch((e) => {
      if (!missing(e)) throw e
    }))
      ? rtl
      : root
    paths = (await discoverLocalRtlFiles([dir]))
      .map((f) => relative(root, f.path))
      .filter(
        (p) =>
          /\.s?vh?$/i.test(p) &&
          !p.startsWith(a.workspaceId + '/') &&
          !p.startsWith('cand_tune_'),
      )
  }
  const files: DesktopRtlFile[] = []
  let bytes = 0
  for (const path of paths) {
    checkRtlPath(path)
    const content = await read(join(root, path))
    if ((bytes += Buffer.byteLength(content)) > 16 * 1024 * 1024)
      throw Error('RTL selection too large')
    files.push({ path, content })
  }
  return files
}

function fix(text: string) {
  // Limit automatic fixes to a missing terminator or a simulation-only print.
  const candidate = text
    .replace(
      /^(\s*(?:assign\s+[^;\n]+|(?:module|input|output|wire|reg)\s+[^;\n]*\)))\s*$(?=\n\s*(?:endmodule|assign|always|input|output|wire|reg)\b)/m,
      '$1;',
    )
    .replace(/^[ \t]*initial\s+\$(?:display|monitor)\s*\([^;\n]*\);[ \t]*$/m, '')
  if (candidate !== text) return candidate
  if (/^\s*module\s+/m.test(text) && !/^\s*endmodule\b/m.test(text))
    return text + '\nendmodule\n'
  return text
}
function diff(path: string, old: string, next: string) {
  const lines = (text: string, prefix: string) => {
    const rows = text.split('\n')
    if (rows.at(-1) === '') rows.pop()
    return {
      count: rows.length,
      text:
        rows.map((r) => prefix + r + '\n').join('') +
        (text.endsWith('\n') ? '' : '\\ No newline at end of file\n'),
    }
  }
  const a = lines(old, '-'),
    b = lines(next, '+')
  return [
    '--- a/' + path,
    '+++ b/' + path,
    '@@ -1,' + a.count + ' +1,' + b.count + ' @@',
    a.text + b.text,
  ].join('\n')
}
async function apply(ctx: ExecutionContext) {
  const a = ctx.job.autopilot!,
    patch = ctx.job.patch!
  if (
    !patch.fastcheckPassed ||
    a.rtlPolicy === 'never_edit' ||
    (a.rtlPolicy === 'confirm_before_edit' && ctx.job.decision !== 'apply_rtl_patch')
  )
    throw Error('RTL policy denied')
  const { path, baseSha256, patchedContent } = patch
  checkRtlPath(workspaceRelativePath(a.projectRoot, path))
  if (!a.config.rtlFiles.includes(path)) throw Error('Unverified patch target')
  const id = sha256(a.id + path + baseSha256)
  const patchedSha256 = sha256(patchedContent)
  const backupRelPath = '.ecos/autopilot-backups/' + id + '-' + basename(path)
  const file = join(a.projectRoot, path)
  const backup = join(a.projectRoot, backupRelPath)
  ctx.checkpoint('RTL patch intent')
  ctx.signal.throwIfAborted()
  const before = await read(file)
  if (sha256(before) === baseSha256) {
    for (const folder of ['.ecos', '.ecos/autopilot-backups']) {
      const target = join(a.projectRoot, folder)
      await withSourceDirectory(dirname(target), async (dir) => {
        try {
          await mkdir(join(dir, basename(target)), { mode: 0o700 })
        } catch (e) {
          if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e
        }
      })
    }
    await withSourceDirectory(dirname(backup), async (dir) => {
      try {
        await writeFile(join(dir, basename(backup)), before, {
          mode: 0o600,
          flag: 'wx',
          flush: true,
        })
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e
      }
    })
  } else if (sha256(before) !== patchedSha256) throw Error('RTL changed since Fastcheck')
  if (sha256(await read(backup)) !== baseSha256) throw Error('Backup integrity failure')
  if (sha256(before) === baseSha256)
    await withSourceDirectory(dirname(file), async (dir, verify) => {
      const temp = join(dir, '.studio-source-' + randomUUID())
      const target = join(dir, basename(file))
      try {
        const mode = (await lstat(target)).mode & 0o777
        await writeFile(temp, patchedContent, { mode, flag: 'wx', flush: true })
        if (
          sha256((await readSourceText(target, 1024 * 1024, verify)).content) !==
          baseSha256
        )
          throw Error('RTL drift')
        ctx.signal.throwIfAborted()
        await rename(temp, target)
      } finally {
        await rm(temp, { force: true })
      }
    })
  if (!a.rtlBackups.some((b) => b.id === id))
    a.rtlBackups.push({
      id,
      backupRelPath,
      originalRelPath: path,
      originalSha256: baseSha256,
      patchedSha256,
      rationale: patch.rationale,
      appliedAutomatically: a.rtlPolicy === 'auto_fix_with_fastcheck',
      createdAt: new Date().toISOString(),
      revertedAt: null,
    })
  if (a.currentStage === 'repair') ctx.job.patchedRound = a.repairRound
  delete ctx.job.patch
  delete ctx.job.decision
  ctx.checkpoint('RTL backup verified')
}

function usesExternalOrFilelistRtl(root: string, rtlFiles: string[]): boolean {
  return rtlFiles.some(
    (path) =>
      /\.(?:f|flist)$/i.test(path) || (isAbsolute(path) && !isPathWithinRoot(path, root)),
  )
}

export async function preflight(ctx: ExecutionContext, repair = false) {
  const a = ctx.job.autopilot!
  if (ctx.job.patch) {
    await apply(ctx)
    return true
  }
  if (usesExternalOrFilelistRtl(a.projectRoot, a.config.rtlFiles)) {
    a.config.noClock = ctx.session.autopilot?.config?.noClock ?? !a.config.clockPort
    if (!repair || ctx.job.decision === 'retry') {
      a.timeline.push({
        id: randomUUID(),
        timestamp: new Date().toISOString(),
        stage: a.currentStage,
        level: 'info',
        title: 'Fastcheck',
        detail:
          '使用工程配置的外部 RTL / Filelist，已跳过单文件预检并交由 ECC 综合直接校验（外部源码保持只读）。',
      })
      return true
    }
    a.rtlRecommendations = [
      {
        id: 'rtl-preflight',
        category: 'fanout_or_structure',
        readOnly: true,
        title: '检查外部 RTL / Filelist 语法与接口',
        summary: '外部 RTL 或 Filelist 在综合阶段未通过，外部源码保持只读。',
        suggestedAction:
          '请修改外部 RTL 源码或 filelist 后重新运行，或切换专家模式排查日志。',
        evidence: ['ECC synthesis'],
        studioPromptHint: '请检查综合日志中的外部 RTL 报错。',
      },
    ]
    pause(a, 'preflight_fix', '外部 RTL / Filelist 综合未通过，请修改源码后重试。', [
      expert,
      {
        id: 'retry',
        kind: 'continue_anyway',
        label: '重新检查',
        description: '重新运行 ECC 综合。',
      },
    ])
    return false
  }
  const files = await discover(a)
  if (!files.length && a.config.topModule && !repair) {
    a.config.noClock = ctx.session.autopilot?.config?.noClock ?? !a.config.clockPort
    a.timeline.push({
      id: randomUUID(),
      timestamp: new Date().toISOString(),
      stage: a.currentStage,
      level: 'info',
      title: 'Fastcheck',
      detail: '工程顶层已由 ECC 托管，跳过目录扫描并交由 ECC 综合直接校验。',
    })
    return true
  }
  const report = buildPhasedIntakeReport({
    files,
    topModule: a.config.topModule,
    mpcContract: a.config.useMpc66 ? 'mpc66_v1' : 'generic',
  })
  const info = report.structure
  const top = a.config.topModule ?? info.recommendedTop
  a.config.topModule = top
  a.config.clockPort ??= info.clockPort
  a.config.noClock = ctx.session.autopilot?.config?.noClock ?? info.noClockRecommended
  a.config.rtlFiles = files.map((f) => f.path)
  a.config.excludedTestbenches = info.testbenchFiles
  const design = files.filter((f) => !info.testbenchFiles.includes(f.path))
  const passed = design.length && (await ctx.ecc.fastcheck(design, top ?? undefined))
  a.timeline.push({
    id: randomUUID(),
    timestamp: new Date().toISOString(),
    stage: a.currentStage,
    level: passed ? 'info' : 'warn',
    title: 'Fastcheck',
    detail: report.designability.summary,
  })
  if (
    (!repair || ctx.job.decision === 'retry') &&
    passed &&
    info.state === 'pass' &&
    report.mpc66Check?.passed !== false
  )
    return true
  a.rtlRecommendations = [
    {
      id: 'rtl-preflight',
      category: 'fanout_or_structure',
      readOnly: true,
      title: '检查 RTL 语法与接口',
      summary: '静态检查或综合未通过。',
      suggestedAction: '检查模块声明、端口和综合语法。',
      evidence: ['Fastcheck / synthesis'],
      studioPromptHint: '请检查 RTL 语法与端口。',
    },
  ]
  if (a.rtlPolicy !== 'never_edit')
    for (const file of design) {
      const patchedContent = fix(file.content)
      if (
        patchedContent === file.content ||
        file.content.length > 128 * 1024 ||
        [file.content, patchedContent].some(
          (t) => redactCopilotText(t, [ctx.ephemeralKey ?? '']) !== t,
        )
      )
        continue
      const candidate = design.map((f) =>
        f === file ? { ...file, content: patchedContent } : f,
      )
      const intake = buildPhasedIntakeReport({
        files: candidate,
        topModule: top,
        mpcContract: a.config.useMpc66 ? 'mpc66_v1' : 'generic',
      })
      if (
        intake.structure.state !== 'pass' ||
        intake.mpc66Check?.passed === false ||
        !(await ctx.ecc.fastcheck(
          candidate,
          top ?? intake.structure.recommendedTop ?? undefined,
        ))
      )
        continue
      a.config.topModule ??= intake.structure.recommendedTop
      const patch = (ctx.job.patch = {
        source: 'deterministic' as const,
        path: file.path,
        baseSha256: sha256(file.content),
        patchedContent,
        unifiedDiff: diff(file.path, file.content, patchedContent),
        rationale: '修复 RTL 语法或仿真语句',
        fastcheckPassed: true,
        fastcheckSummary: 'Fastcheck 通过',
      })
      if (a.rtlPolicy === 'confirm_before_edit') {
        pause(a, 'rtl_patch', '请确认已验证的 RTL 修改', [
          {
            id: 'apply_rtl_patch',
            kind: 'apply_rtl_patch',
            label: '应用补丁',
            description: patch.rationale,
            rtlPatches: [patch],
          },
          expert,
        ])
        return false
      }
      await apply(ctx)
      return true
    }
  pause(a, 'preflight_fix', '请检查 RTL 后重试', [
    expert,
    {
      id: 'retry',
      kind: 'continue_anyway',
      label: '重新检查',
      description: '重新执行 Fastcheck',
    },
  ])
  return false
}
