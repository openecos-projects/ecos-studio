import { afterEach, expect, it } from 'vitest'
import { useI18n } from './index'
import { ui, translateText } from './messages'
import { stepTitleFor } from './steps'
import { verifyEdaI18n } from '../../../../scripts/verify-eda-i18n'
import { EDA_FLOW_STEPS, edaGlossary as glossary, sharedEn, sharedZh } from './shared'
import english from './english.json'
import chinese from './chinese.json'
import { stepAliases } from './stepAliases'
import {
  analysisLabel,
  translate,
} from '../components/workbench-v2/analysis/analysisI18n'
import { useProjectHubI18n } from '../components/project-hub/projectHubI18n'

const { setLocale, t } = useI18n()
afterEach(() => setLocale('en'))
const steps = {
  synthesis: 'Synthesis',
  pre_floorplan: 'Pre-floorplan',
  macro_placement: 'Macro placement',
  post_floorplan: 'Post-floorplan',
  preplace: 'Pre-placement',
  placement: 'Placement',
  diff_sizing: 'Diff sizing',
  legalization: 'Legalization',
  cts: 'CTS',
  timing_optimization: 'Timing optimization',
  routing: 'Routing',
  filler: 'Filler',
  rcx: 'RCX',
  sta: 'STA',
  power_analysis: 'Power analysis',
  emir: 'EMIR',
  drc: 'DRC',
  lvs: 'LVS',
  antenna_check: 'Antenna',
  post_route_lec: 'Post-route LEC',
  harden: 'Harden',
} as const
const stages = [
  'Synthesis',
  'preFloorplan',
  'macroPlacement',
  'postFloorplan',
  'preplace',
  'place',
  'diff_sizing',
  'legalization',
  'CTS',
  'Timing optimization',
  'route',
  'filler',
  'RCX',
  'sta',
  'powerAnalysis',
  'emir',
  'drc',
  'lvs',
  'antennaCheck',
  'postRouteLec',
  'Harden',
] as const
it('matches all exported files and the bundle SHA-256 to the sync manifest', () => {
  expect(verifyEdaI18n()).toBe(4)
})

it('keeps identical shared translations out of the desktop catalogs', () => {
  for (const [studio, shared] of [
    [english, sharedEn],
    [chinese, sharedZh],
  ] as const) {
    expect(Object.entries(studio).filter(([k, v]) => shared[k] === v)).toEqual([])
  }
})

it.each(['en', 'zh-CN'] as const)(
  'aligns all ECC flow and analysis steps in %s',
  (locale) => {
    setLocale(locale)
    expect(Object.values(steps)).toEqual(EDA_FLOW_STEPS)
    for (const [index, [id, name]] of Object.entries(steps).entries()) {
      expect(glossary[name]).toBe(name)
      expect(ui(name)).toBe(name)
      expect(t(`stage.${stages[index]!}.label`)).toBe(name)
      expect(stepTitleFor(id)).toBe(name)
      expect(analysisLabel(locale, id)).toBe(name)
    }
    for (const [alias, name] of Object.entries(stepAliases)) {
      expect(stepTitleFor(alias)).toBe(name)
    }
    expect(stepTitleFor('floorplan')).toBe('Floorplan')
    expect(analysisLabel(locale, 'floorplan')).toBe('Floorplan')
    expect(ui('Floorplan')).toBe('Floorplan')
    expect(stepTitleFor('user_step')).toBe('user_step')
  },
)
it('keeps the two catalogs and component labels aligned', () => {
  const hub = useProjectHubI18n()
  for (const [name, label] of Object.entries(glossary)) {
    expect(translateText(label, 'en')).toBe(name)
    expect(translateText(name, 'zh-CN')).toBe(label)
  }
  for (const locale of ['en', 'zh-CN'] as const) {
    setLocale(locale)
    expect(t('shellAreaEstimate')).toBe(ui('RTL Quick Estimate'))
    expect(t('clockTree')).toBe(ui('Clock-tree visualization'))
    expect(t('staMaxCorners')).toBe(ui('Max parallel STA corners'))
    expect(hub('coreUtilization')).toBe(ui('Core Utilization'))
    expect(hub('setupShort')).toBe(ui('Setup'))
    expect(translate(locale, 'violations')).toBe(ui('Violations'))
    expect(translate(locale, 'drc_count')).toBe(ui('DRC violations'))
    expect(translate(locale, 'lvs_count')).toBe(ui('LVS violations'))
  }
})

it('uses shared literals, desktop overrides and the requested EDA terminology', () => {
  expect(ui('工作区 {0}', '$& 保存')).toBe('Workspace $& 保存')
  expect(ui('取消任务')).toBe('Cancel task')
  expect(ui('天线效应')).toBe('Antenna')
  expect(ui('天线效应检查')).toBe('Antenna check')
  expect(t('analysisAntennaTitle')).toBe('Antenna check')
  const terms = [
    ['供电网络压降', 'PDN IR drop'],
    ['压降', 'IR drop'],
    ['最大相对压降', 'Max relative IR drop'],
    ['保持时间修复裕量', 'Hold fix margin'],
    ['工艺角', 'Corner'],
    ['阻塞项', 'Blocker'],
    ['调参建议', 'Tuning Advisor'],
    ['项目调优', 'Project Tuning'],
  ]
  for (const [zh, en] of terms) expect(ui(zh)).toBe(en)
  setLocale('zh-CN')
  for (const [zh, en] of terms) expect(ui(en)).toBe(zh)
  expect(ui('Blockers')).toBe('阻塞项')
  expect(ui('Open')).toBe('打开')
  expect(t('analysisAntennaTitle')).toBe('天线检查')
  expect(t('mpcCatalogCreateProject')).toBe('使用此模板新建项目')
})
