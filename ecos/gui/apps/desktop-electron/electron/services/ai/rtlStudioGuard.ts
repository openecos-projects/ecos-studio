import type {
  DesktopRtlFile,
  DesktopRtlStudioSimulateRequest as Draft,
} from '@ecos-studio/shared'
import { validateDraft } from './draftFiles'
export function stripCommentsAndStrings(source: string) {
  return source.replace(
    /\/\/[^\r\n]*|\/\*[\s\S]*?(?:\*\/|$)|"(?:\\[\s\S]|[^"\\\r\n])*"?/g,
    ' ',
  )
}

function stripCommentsPreserveStrings(source: string) {
  return source.replace(
    /"(?:\\[\s\S]|[^"\\\r\n])*"?|\/\*[\s\S]*?(?:\*\/|$)|\/\/[^\r\n]*/g,
    (match) => (match.startsWith('"') ? match : ' '),
  )
}

export const synthesizableSystemFunctions = new Set([
  '$clog2',
  '$bits',
  '$signed',
  '$unsigned',
  '$size',
  '$left',
  '$right',
  '$high',
  '$low',
  '$dimensions',
  '$unpacked_dimensions',
  '$increment',
  '$typename',
])

export function extractModuleNames(source: string) {
  return [
    ...stripCommentsAndStrings(source).matchAll(
      /\bmodule\s+(?:(?:automatic|static)\s+)?([a-zA-Z_][\w$]*)/g,
    ),
  ].map((m) => m[1])
}

// A declaration cannot borrow the closing token of a later module.
function* completeModules(source: string) {
  const code = stripCommentsAndStrings(source)
  let start: number | undefined
  for (const token of code.matchAll(/(?<![\w$])(?:module|endmodule)(?![\w$])/g)) {
    if (token[0] === 'module') {
      start = token.index + token[0].length
      continue
    }
    if (start === undefined) continue
    const text = code.slice(start, token.index)
    start = undefined
    const end = text.indexOf(';')
    if (end < 0) continue
    const declaration = /^\s+(?:(?:automatic|static)\s+)?([a-zA-Z_][\w$]*)/.exec(text)
    if (declaration)
      yield {
        name: declaration[1],
        header: text.slice(declaration[0].length, end).trim(),
        body: text.slice(end + 1),
      }
  }
}

export function hasCompleteModule(source: string, moduleName: string) {
  for (const { name } of completeModules(source)) {
    if (name === moduleName) return true
  }
  return false
}

export function hasTestbenchModule(source: string) {
  for (const { header, body } of completeModules(source)) {
    // Allow an optional parameter list and an empty port list only.
    if (!/^(?:#\s*\([^()]*\)\s*)?(?:\(\s*\)\s*)?$/.test(header)) continue
    // Both ANSI and legacy module ports require a nonempty header list.
    // Tasks and functions within the harness can have their own inputs.
    if (/\binitial\b|(?<![\w$])\$(?:finish|fatal|stop|display|dumpvars)\b/.test(body))
      return true
    // A portless harness may just wire up a DUT, without an initial block.
    if (
      /(?:^|;)\s*[a-zA-Z_][\w$]*\s+(?:#\s*\([^;]*\)\s*)?[a-zA-Z_][\w$]*\s*\([^;]*\)\s*;/.test(
        body,
      )
    )
      return true
  }
  return false
}

export function hasForbiddenRtlSimControl(
  rtlFiles: readonly DesktopRtlFile[],
  testbenches: readonly (DesktopRtlFile | undefined)[] = [],
) {
  const tbModules = new Set<string>(['__ecc_rtl_studio_vcd_observer', '__ecc_tb'])
  const tbBasenames = new Set<string>()
  for (const entry of testbenches) {
    if (!entry) continue
    for (const name of extractModuleNames(entry.content)) tbModules.add(name)
    const base = entry.path.split('/').pop()
    if (base) tbBasenames.add(base.toLowerCase())
  }
  const tbRefPattern = new RegExp(
    '\\b(?:' +
      [...tbModules].map((name) => name.replaceAll('$', '\\$')).join('|') +
      ')\\s*\\.',
  )
  for (const entry of rtlFiles) {
    if (/\btranslate_off\b/i.test(entry.content)) return true
    const uncommented = stripCommentsPreserveStrings(entry.content).replace(
      /\\\r?\n/g,
      '',
    )
    if (/``|`"|`define\s+[a-zA-Z_][\w$]*\s*\(/i.test(uncommented)) return true
    if (
      /`(?:ifdef|ifndef|elsif)\b/i.test(uncommented) &&
      (!/\.s?vh$/i.test(entry.path) ||
        /\b(?:__ICARUS__|VERILATOR|SIMULATION|SYNTHESIS)\b/i.test(uncommented))
    ) {
      return true
    }
    for (const include of uncommented.matchAll(/`include\s+"([^"\r\n]+)"/gi)) {
      const target = include[1].split(/[\\/]/).pop()?.toLowerCase() ?? ''
      if (tbBasenames.has(target) || /(?:^|_)tb(?:_|\.)/i.test(target)) return true
    }
    const masked = stripCommentsAndStrings(entry.content).replace(/\\\r?\n/g, '')
    if (/\b(?:initial|final|force|release|deassign|defparam|bind)\b/.test(masked))
      return true
    for (const match of masked.matchAll(/(?<![\w$])\$[a-zA-Z_][\w$]*/g)) {
      if (!synthesizableSystemFunctions.has(match[0])) return true
    }
    if (tbRefPattern.test(masked)) return true
  }
  return false
}

function normalizeVerilogCode(source: string) {
  return stripCommentsPreserveStrings(source).replace(/\s+/g, ' ').trim()
}

export const repairRules =
  'Fix ONLY RTL files. Keep topModule, testbenchTop, testbench path and all testbench code unchanged. Do not weaken, bypass, modify, rename, reorder, or delete any assertions or FAIL checks.'

export function guardDraftRepair(
  candidate: Draft,
  previousDraft?: Draft,
  lockedTestbench?: Pick<Draft, 'testbench' | 'testbenchTop'>,
  lockedTopModule?: string,
): { ok: true; draft: Draft } | { ok: false; note: string } {
  if (
    hasForbiddenRtlSimControl(candidate.files, [
      lockedTestbench?.testbench,
      candidate.testbench,
    ])
  )
    return { ok: false, note: 'RTL 包含仿真控制语句，已拒绝' }
  if (lockedTopModule && candidate.topModule !== lockedTopModule)
    return { ok: false, note: '仿真修复更改了顶层模块名，已拒绝' }
  if (!lockedTestbench) return { ok: true, draft: candidate }
  const locked = lockedTestbench.testbench
  const next = candidate.testbench
  if (
    candidate.testbenchTop !== lockedTestbench.testbenchTop ||
    next.path !== locked.path ||
    normalizeVerilogCode(next.content) !== normalizeVerilogCode(locked.content)
  )
    return { ok: false, note: '测试台断言被削弱或删除，已拒绝本次仿真修复' }
  if (
    next.content !== locked.content &&
    previousDraft?.files.length === candidate.files.length &&
    candidate.files.every((f) =>
      previousDraft.files.some((old) => old.path === f.path && old.content === f.content),
    )
  )
    return { ok: false, note: '仿真修复仅修改测试台而未修复 RTL，已拒绝' }
  const draft = { ...candidate, testbench: { ...locked } }
  try {
    validateDraft(draft)
  } catch {
    return { ok: false, note: '仿真修复超出草案文件限制，已拒绝' }
  }
  return { ok: true, draft }
}
