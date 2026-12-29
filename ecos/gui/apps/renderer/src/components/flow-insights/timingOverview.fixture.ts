import {
  selectStaPathGroup,
  type StaCornerChecks,
  type StaOverviewModel,
} from './flowInsightsData'

export function timingOverview(
  rows: Array<
    StaCornerChecks & { corner: string; groups?: Record<string, StaCornerChecks> }
  >,
): StaOverviewModel {
  return selectStaPathGroup(
    {
      corners: rows.map(({ corner, groups = {}, ...summary }) => ({
        corner,
        groups,
        summary,
        ...summary,
        missing: false,
        firstPath: null,
      })),
      pathGroups: rows.flatMap(({ groups }) => Object.keys(groups ?? {})),
      selectedPathGroup: '',
      worstSetup: null,
      worstHold: null,
      frequencyMhz: null,
      setupViolationCount: null,
      holdViolationCount: null,
      allCornersMet: null,
    },
    'summary',
  )
}
