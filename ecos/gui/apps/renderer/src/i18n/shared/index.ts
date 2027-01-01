import glossary from './glossary.json'
import en from './en.json'
import zh from './zh.json'

export const EDA_FLOW_STEPS = [
  'Synthesis',
  'Pre-floorplan',
  'Macro placement',
  'Post-floorplan',
  'Placement',
  'CTS',
  'Routing',
  'Filler',
  'LVS',
  'DRC',
  'Antenna',
  'Post-route LEC',
  'RCX',
  'STA',
  'Power analysis',
  'EMIR',
  'Harden',
] as const

export const LEGACY_EDA_FLOW_STEPS = [
  'Pre-placement',
  'Diff Opt',
  'Diff sizing',
  'Legalization',
  'Timing optimization',
] as const

export const edaGlossary: Readonly<typeof glossary> = glossary
export const sharedEn: Readonly<Record<string, string>> = en
export const sharedZh: Readonly<Record<string, string>> = zh
