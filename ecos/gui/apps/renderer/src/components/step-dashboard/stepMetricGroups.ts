import { translateText } from '@/i18n/messages'
import type { EccEngineeringMetric, WorkspacePhaseTable } from '@ecos-studio/shared'
import type { Locale } from '@/i18n'
import { analysisLabel } from '../workbench-v2/analysis/analysisI18n'
import { metricTerms } from './stepMetricTerms'
import type { StepMeasurements } from './qorMetricPresentation'

const sections = {
  timing: ['Timing', '时序'],
  clocks: ['Clock tree', '时钟树'],
  power: ['Power', '功耗'],
  emir: ['IR drop & electromigration', '压降与电迁移'],
  routing: ['Routing', '布线'],
  placement: ['Placement & legality', '布局与合法性'],
  optimization: ['Optimization', '优化效果'],
  floorplan: ['Floorplan & fill', '布图与填充'],
  rcx: ['Parasitic extraction', '寄生参数提取'],
  verification: ['Verification & delivery', '验证与交付'],
  area: ['Area & design size', '面积与设计规模'],
  runtime: ['Run resources', '运行资源'],
} as const
type Section = keyof typeof sections
const sectionOrder = Object.keys(sections) as Section[]
const stepOrder: Record<string, Section[]> = {
  synthesis: ['area', 'timing'],
  pre_floorplan: ['floorplan', 'area'],
  post_floorplan: ['floorplan', 'area'],
  macro_placement: ['floorplan', 'area'],
  preplace: ['placement', 'area'],
  placement: ['placement', 'optimization', 'area'],
  legalization: ['placement', 'area'],
  cts: ['clocks', 'timing'],
  diff_opt: ['optimization', 'timing', 'placement'],
  diff_sizing: ['optimization', 'timing', 'placement'],
  timing_optimization: ['optimization', 'timing', 'placement'],
  routing: ['routing', 'verification'],
  filler: ['floorplan', 'area'],
  lvs: ['verification'],
  drc: ['verification'],
  antenna_check: ['verification'],
  post_route_lec: ['verification'],
  rcx: ['rcx'],
  sta: ['timing'],
  power_analysis: ['power'],
  emir: ['emir'],
  harden: ['verification'],
}
const categorySection: Record<EccEngineeringMetric['category'], Section> = {
  timing: 'timing',
  power_integrity: 'power',
  routability_physical: 'placement',
  area_cost: 'area',
  clock_robustness_dfm: 'verification',
  runtime: 'runtime',
}
const prefixGroups: [RegExp, Section][] = [
  [/^sta_/, 'timing'],
  [/^(cts_|clock_path_|clock_wirelength)/, 'clocks'],
  [/^(power_analysis_|synthesis_power_)/, 'power'],
  [/^emir_/, 'emir'],
  [/^(routing|route)_/, 'routing'],
  [/^(place|placement|preplace|legalization)_/, 'placement'],
  [/^(placeopt|sizer|timing_optimization|diff_opt|diff_sizing)_/, 'optimization'],
  [/^(pre_floorplan|post_floorplan|macro_placement|filler)_/, 'floorplan'],
  [/^rcx_/, 'rcx'],
  [/^(drc|lvs|antenna|harden|post_route_lec)_/, 'verification'],
  [
    /^(synthesis_|io_|net_count|instance_|std_cell_|macro_|clock_count|clock_area|core_|die_|effective_std_cell_)/,
    'area',
  ],
]
function byPrefix(id: string) {
  return prefixGroups.find(([prefix]) => prefix.test(id))?.[1]
}
function sectionOf(m: EccEngineeringMetric): Section {
  if (m.category === 'runtime') return 'runtime'
  return (
    byPrefix(m.id) ?? categorySection[m.category] ?? byPrefix(m.analysis_group) ?? 'area'
  )
}

// Only the step prefix varies for these families. Keep the same engineering
// order for shared diagnostics across floorplanning, placement and optimization.
function termKey(id: string) {
  return id.replace(
    /^(pre_floorplan|post_floorplan|macro_placement|preplace|placement|legalization|timing_optimization|diff_sizing|diff_opt|filler)_/,
    '',
  )
}
const terms = new Map(
  Object.entries(metricTerms).map(([key, zh], rank) => [key, { zh, rank }]),
)
const utilization = new Set([
  'core_utilization',
  'effective_std_cell_utilization',
  'die_utilization',
  'core_physical_occupancy',
  'die_physical_occupancy',
])
function areaHeading(id: string, zh: boolean) {
  if (utilization.has(id)) return zh ? '利用率与占用率' : 'Utilization & occupancy'
  if (/^(core|die)_/.test(id)) return zh ? '芯片与核心尺寸' : 'Die & core dimensions'
  return zh ? '设计规模' : 'Design size'
}
function matches(query: string, ...values: (string | null)[]) {
  return values.some((value) => value?.toLowerCase().includes(query))
}

export function metricGroups(
  data: StepMeasurements,
  step: string,
  locale: Locale,
  search: string,
) {
  const zh = locale === 'zh-CN'
  const query = search.trim().toLowerCase()
  const preferred = Object.prototype.hasOwnProperty.call(stepOrder, step.toLowerCase())
    ? stepOrder[step.toLowerCase()]!
    : []
  const order = [...new Set([...preferred, ...sectionOrder])]
  const groups = order.map((key) => {
    const [english, chinese] = sections[key]
    const all = !query || matches(query, english, chinese)
    const rows = data.metrics
      .flatMap((m, index) => {
        if (sectionOf(m) !== key) return []
        const term = terms.get(termKey(m.id))
        const en = translateText(analysisLabel('en', m.id, m.display_name), 'en')
        const cn = term?.zh || analysisLabel('zh-CN', m.id, m.display_name)
        const corner =
          m.corner === 'all_configured_corners'
            ? zh
              ? '全部工艺角'
              : 'All corners'
            : m.corner
        if (!all && !matches(query, en, cn, m.id, m.display_name, corner, m.corner))
          return []
        const first =
          key === 'floorplan' &&
          /^(inserted_|unfilled_sites|short_gaps|uncovered_row_area|filler_|macro_|placed_macros|unplaced_macros|usable_row_area|std_cell_demand_area)/.test(
            termKey(m.id),
          )
        const heading = key === 'area' ? areaHeading(m.id, zh) : ''
        return [
          {
            metric: m,
            index,
            heading,
            corner,
            name: zh ? cn : en,
            rank: term ? term.rank - (first ? terms.size : 0) : Number.MAX_SAFE_INTEGER,
          },
        ]
      })
      .sort((a, b) => a.rank - b.rank)
    const tables = data.tables.flatMap((table) => {
      if ((byPrefix(table.id) ?? preferred[0] ?? 'area') !== key) return []
      const [en, cn] = Object.prototype.hasOwnProperty.call(tableTitles, table.id)
        ? tableTitles[table.id]!
        : ['Details', '明细']
      const selected =
        all || matches(query, en, cn, table.id)
          ? table.rows
          : table.rows.filter((row) =>
              Object.values(row).some(
                (value) => value != null && matches(query, String(value)),
              ),
            )
      return selected.length ? [{ table, rows: selected, title: zh ? cn : en }] : []
    })
    return { key, title: zh ? chinese : english, rows, tables }
  })
  return groups.filter((group) => group.rows.length || group.tables.length)
}

const tableTitles: Record<WorkspacePhaseTable['id'], [string, string]> = {
  sta_corner_coverage: ['STA corners', 'STA 工艺角'],
  rcx_corner_coverage: ['RCX corners', 'RCX 工艺角'],
  cts_clocks: ['Per-clock results', '分时钟结果'],
  emir_worst_rails: ['Worst IR drops', '电源网络最大压降'],
  routing_dr_hotspots: ['Detailed routing hotspots', '详细布线热点'],
  lvs_entity_counts: ['LVS entity counts', 'LVS 实体统计'],
}
