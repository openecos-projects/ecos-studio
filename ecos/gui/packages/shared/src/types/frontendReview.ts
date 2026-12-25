import type { FrontendSdc } from './frontendSdc.ts'

// Direct ECC-FE workspaces store these keys in home/parameters.json.
const defaults = {
  review_liberty: '',
  review_sdc: '',
  review_rtl_buddy_cdc: true,
  review_equivalence: false,
  review_timing: false,
  review_power: false,
  review_power_vcd: '',
  review_power_scope: '',
}
export type FrontendReviewSettings = typeof defaults
export interface FrontendReviewUpdate {
  root: string
  previous: FrontendReviewSettings
  settings: FrontendReviewSettings
  generatedSdc?: FrontendSdc
}

export const reviewSettingKeys = Object.keys(defaults) as (keyof FrontendReviewSettings)[]

export function frontendReviewSettings(
  source: Record<string, unknown>,
): FrontendReviewSettings {
  const settings = { ...defaults }
  for (const key of reviewSettingKeys) {
    const value = source[key]
    if (value === undefined || value === null || value === '') continue
    if (
      typeof defaults[key] === 'boolean' &&
      typeof value === 'string' &&
      /^(true|false)$/i.test(value.trim())
    ) {
      Object.assign(settings, { [key]: value.trim().toLowerCase() === 'true' })
    } else if (
      typeof value === typeof defaults[key] &&
      !(typeof value === 'string' && (value.includes('\0') || /[\r\n]/.test(value)))
    ) {
      Object.assign(settings, { [key]: typeof value === 'string' ? value.trim() : value })
    } else {
      throw new Error('Invalid ECC-FE setting ' + key)
    }
  }
  return settings
}

export function reviewInputError(settings: FrontendReviewSettings): string {
  if (
    !settings.review_liberty &&
    (settings.review_equivalence || settings.review_timing || settings.review_power)
  )
    return 'Choose a Liberty library for the selected checks.'
  if (!settings.review_sdc && (settings.review_timing || settings.review_power))
    return 'Timing and power require single-clock SDC constraints.'
  if (
    settings.review_power &&
    (settings.review_power_vcd || settings.review_power_scope) &&
    (!settings.review_power_vcd ||
      !/^[a-zA-Z_][a-zA-Z0-9_]*(\/[a-zA-Z_][a-zA-Z0-9_]*)*$/.test(
        settings.review_power_scope,
      ))
  )
    return 'Provide both a VCD file and its design scope (for example, tb/dut), or clear both.'
  return ''
}
