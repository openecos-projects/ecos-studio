export const DEFAULT_ICS55_FAMILY_ID = 'ics55'
export const DEFAULT_ICS55_VERSION = '2.0.0'
export const DEFAULT_ICS55_DATA_VERSION = 'ics55-v2'

export function isLegacyIcs55Version(version: string | null | undefined): boolean {
  return version === 'ics55-v1' || version?.startsWith('1.') === true
}
