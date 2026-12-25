// Run from ecos/gui using only the checked-in catalogs.
import { readFileSync } from 'node:fs'
import { verifyEdaI18n } from './verify-eda-i18n.ts'
import { files, runtimeFiles, scan, han } from './studio-i18n-sources.mjs'
import { stepAliases } from '../apps/renderer/src/i18n/stepAliases.ts'
import en from '../apps/renderer/src/i18n/en.ts'
import zh from '../apps/renderer/src/i18n/zh-CN.ts'
import studioEn from '../apps/renderer/src/i18n/english.json' with { type: 'json' }
import studioZh from '../apps/renderer/src/i18n/chinese.json' with { type: 'json' }
import sharedEn from '../apps/renderer/src/i18n/shared/en.json' with { type: 'json' }
import sharedZh from '../apps/renderer/src/i18n/shared/zh.json' with { type: 'json' }
import glossary from '../apps/renderer/src/i18n/shared/glossary.json' with { type: 'json' }

console.log('Verified EDA i18n SHA-256 manifest and bundle:', verifyEdaI18n(), 'files')
const issues = []
function merge(shared, studio) {
  for (const [key, value] of Object.entries(studio)) {
    if (shared[key] === value) issues.push('Duplicate shared translation: ' + key)
  }
  return { ...shared, ...studio }
}
const english = merge(sharedEn, studioEn)
const chinese = merge(sharedZh, studioZh)
for (const [name, label] of Object.entries(glossary)) {
  if (chinese[name] !== label) issues.push('Glossary mismatch: ' + name)
  if (Object.hasOwn(studioEn, label) && studioEn[label] !== name)
    issues.push('Studio conflicts with glossary: ' + label)
}
for (const [key, name] of Object.entries(en)) {
  if (key.startsWith('stage.') && key.endsWith('.label') && zh[key] !== name)
    issues.push('Translated step label: ' + key)
}
const slots = (value) =>
  value
    .match(/\{\w+\}/g)
    ?.sort()
    .join(',') ?? ''
function pair(source, translation, key) {
  if (!translation && source) issues.push('Missing translation for ' + key)
  else if (han.test(translation)) issues.push('Han in English translation of ' + key)
  else if (slots(source) !== slots(translation))
    issues.push('Different placeholders for ' + key)
}
if (JSON.stringify(Object.keys(en)) !== JSON.stringify(Object.keys(zh)))
  issues.push('Different message keys or order')
// The fourteen empty English entries deliberately fall through to the audited
// parameter knowledge cards. Verify the actual text selected by that fallback.
const fallback = {}
for (const [i, knob] of [
  'floorplan.aspect_ratio',
  'floorplan.core_util',
  'place.cell_padding_x',
  'place.density_weight',
  'place.routability_opt',
  'place.target_density',
  'place.target_overflow',
].entries()) {
  const record = JSON.parse(
    readFileSync(
      'apps/renderer/src/components/step-config/knowledge/' + knob + '.json',
      'utf8',
    ),
  )
  const prefix =
    'stepConfig' +
    [
      'AspectRatio',
      'CoreUtil',
      'CellPadding',
      'DensityWeight',
      'Routability',
      'TargetDensity',
      'TargetOverflow',
    ][i]
  fallback[prefix + 'Mechanism'] = record.runtime_semantics.mechanism
  fallback[prefix + 'Condition'] = record.effectiveness_conditions
    .map((item) => item.predicate)
    .join(' ')
}
for (const [key, value] of Object.entries(en)) pair(zh[key], value || fallback[key], key)
for (const [key, value] of Object.entries(english)) pair(key, value, key)
for (const [key, value] of Object.entries(chinese)) pair(value, key, key)
if (han.test(readFileSync('apps/renderer/src/i18n/en.ts', 'utf8')))
  issues.push('Han in en.ts')
const terms = new Set(Object.values(glossary))
const translations = new Set()
const reverse = new Set()
const unknown = new Set()
// Literal code examples, units, formats and product names are preserved in either locale.
const technical = new Set([
  '(ns)',
  '(snapshot_identity_mismatch)',
  '(snapshot_rebuild_required)',
  '(µm)',
  '+ CCS',
  '-funroll-loops -fno-inline',
  '.json',
  '.md',
  '.sv',
  '.tcl',
  '/ Tier-PPA',
  '/home/user/.config/ecos/key',
  '/path/to/ca.pem',
  '/path/to/project_root',
  '/projects',
  '/projects/gcd_backend',
  '0 ns',
  '0x80000000',
  '1x',
  '2x',
  'A',
  'ABI',
  'ANT',
  'Aa',
  'Anthropic',
  'B',
  'B ·',
  'C',
  'CCS ·',
  'CPU',
  'CPU ·',
  'CTS ·',
  'Claude Code',
  'Codex',
  'DBU',
  'DEF',
  'DRV ·',
  'Difftest',
  'E /',
  'ECC',
  'ECC MCP',
  'ECOS Studio',
  'ECOS_AI_API_KEY',
  'EDA Copilot',
  'EM %',
  'EMIR ·',
  'EN',
  'Esc',
  'Fmax',
  'Fmax (MHz)',
  'GE',
  'GE ·',
  'GiB',
  'GiB ·',
  'GitHub',
  'ICS55 9T ·',
  'INPUT.spef_path',
  'INPUT.thread_number',
  'INPUT.vcd_path',
  'ISA',
  'JSON',
  'LEC',
  'LVS ·',
  'LayerSettings.routing_layer_1st',
  'MB',
  'MET2',
  'MHz',
  'MHz ·',
  'MPC-Frame（≤ 1.0 mm²）',
  'MPC66',
  'MPC66 v1',
  'MPW（≥ 1.0 × 1.0 mm）',
  'N/A',
  'NAND2X1_9TSVT = 1.44 µm²',
  'NVP',
  'AbsLef',
  'LaTeX',
  'Markdown',
  'Typst',
  'Cursor',
  'Liberty',
  'Studio',
  'Ctrl+`',
  'MiB',
  'CoreMark',
  'Um2',
  'P',
  'P90',
  'PDK',
  'PI',
  'PO',
  'PVT',
  'QoR',
  'QoR ·',
  'RC',
  'RTL',
  'SDC',
  'SDC SHA-256 ·',
  'SDC ·',
  'Slang',
  'Slang / Verilator ·',
  'TDRC',
  'TNS',
  'TNS (ns)',
  'Tier-Core',
  'U_movable',
  'U_occupied',
  'U_padded',
  'V:H',
  'Verilog',
  'W',
  'WNS',
  'WNS (ns) / Δ',
  'WS',
  'WS (ns)',
  'X',
  'X/Z',
  'Y',
  'Yosys',
  'checklist.json',
  'clk',
  'config/db_ecc.json',
  'config/macro_location.tcl',
  'create_clock -period 10 [get_ports clk]',
  'db_ecc.json',
  'dbu/µm)',
  'density_065_from_floorplan',
  'ecc',
  'ecc doctor --json',
  'ecc rtl import',
  'ecos-agent',
  'ecosup',
  'edit_',
  'floorplan.core_util',
  'gcd',
  'gcd_backend',
  'home/engineering-snapshot.json',
  'http://10.x.x.x:8000/v1',
  'http://127.0.0.1:7890',
  'https://api.deepseek.com/v1',
  'loginctl enable-linger $USER',
  'macro_location.tcl',
  'mm²',
  'mpc66_v1 ·',
  'ms',
  'ms ·',
  'n =',
  'no_clock',
  'ns',
  'ns ·',
  'ollama pull qwen2.5:7b',
  'project_name',
  'ps',
  's',
  'skip_steps ·',
  'stdUt',
  'tech_lef',
  'v',
  'vs',
  'workspace-write',
  'µW',
  'µW / (MHz·kCell)',
  'µm',
  'µm ·',
  'µm²',
  '· ECC',
  '· NVP',
  '· P90',
  '· PDK',
  '· Pareto',
  '· SDC',
  '· WNS',
  '· WNS / TNS (ns) / NVP',
  '· db_ecc.json',
  '· ecc.toml',
  '· r',
  '· µW',
  '★ Pareto',
])
for (const file of files) {
  const source = readFileSync(file, 'utf8')
  if (file.startsWith('apps/') && source.includes('违规'))
    issues.push(file + ' uses obsolete violation terminology')
  scan(file, (value, kind, start, end, field, node) => {
    if (!value) return
    const caller = node?.parent?.expression?.getText()
    const helper = file.endsWith('/ProjectSourcesPanel.vue') ? 'literal' : 'ui'
    const caption =
      ['expression', 'bound'].includes(kind) ||
      /^(title|label|summary|detail|tooltip|message|hint|description|placeholder|header)$/.test(
        field,
      )
    if (han.test(value)) {
      if (value === '中文' && file.endsWith('/StatusBar.vue')) return
      translations.add(value)
      if (!Object.hasOwn(english, value) && !terms.has(value))
        issues.push(file + ' missing English: ' + value)
    } else if (
      (['text', 'attribute'].includes(kind) ||
        caller === helper ||
        (caption && /^[A-Z][a-z]/.test(value))) &&
      /[a-zA-Z]/.test(value)
    ) {
      if (technical.has(value)) return
      if (
        file.endsWith('/api/type.ts') &&
        field === 'label' &&
        Object.hasOwn(stepAliases, value)
      ) {
        if (glossary[stepAliases[value]] !== stepAliases[value])
          issues.push('Unknown step alias: ' + value)
        return
      }
      if (Object.hasOwn(chinese, value) || Object.hasOwn(glossary, value))
        reverse.add(value)
      else unknown.add(value)
    }
  })
}
const runtimeMessages = new Set()
for (const file of runtimeFiles) {
  scan(
    file,
    (value) => {
      if (!han.test(value)) return
      runtimeMessages.add(value)
      if (!Object.hasOwn(english, value) && !terms.has(value))
        issues.push(file + ' missing runtime English: ' + value)
    },
    { runtime: true },
  )
}
console.log(
  runtimeFiles.length,
  'runtime files,',
  runtimeMessages.size,
  'Chinese runtime messages',
)
// These mirrored producers assemble warnings and diagnosis summaries from
// shared phrases. Check their literals as well as the rendered combinations.
for (const name of [
  'areaEstimator',
  'timingEstimator',
  'diagnosis',
  'intake',
  'ppaSolver',
  'verilog',
  'rtlStudio',
]) {
  const file = 'packages/ai-core/src/' + name + '.ts'
  scan(file, (value) => {
    if (!han.test(value)) return
    translations.add(value)
    if (!Object.hasOwn(english, value) && !terms.has(value))
      issues.push(file + ' missing English: ' + value)
  })
}
// Read the built-in content supplied to AiDemoGallery, excluding file bodies,
// generated course notes and RTL. These live outside of the component itself.
for (const file of ['packages/ai-core/src/demoTemplates.ts', 'apps/courseLabs.ts']) {
  scan(file, (value, kind, start, end, field, node) => {
    if (
      !han.test(value) ||
      (!['name', 'label', 'description'].includes(field.replaceAll('"', '')) &&
        node?.parent?.expression?.getText() !== 'badges.push')
    )
      return
    translations.add(value)
    if (!Object.hasOwn(english, value)) issues.push(file + ' missing English: ' + value)
  })
}
if (unknown.size) issues.push('Missing Chinese: ' + [...unknown].join('|'))
console.log(
  Object.keys(sharedEn).length,
  'shared English,',
  Object.keys(sharedZh).length,
  'shared Chinese,',
  Object.keys(studioEn).length,
  'Studio English,',
  Object.keys(studioZh).length,
  'Studio Chinese',
)
console.log(
  files.length,
  'source files,',
  Object.keys(en).length,
  'paired keys,',
  Object.keys(glossary).length,
  'glossary pairs,',
  translations.size,
  'Chinese literals,',
  reverse.size,
  'English literals',
)
console.log('Unresolved audit findings:', issues.length)
for (const issue of issues) console.error(issue)
if (issues.length) process.exitCode = 1
