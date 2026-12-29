import glossary from './glossary.json'
import en from './en.json'
import zh from './zh.json'

export const EDA_FLOW_STEPS = [
  'Synthesis',
  'Pre-floorplan',
  'Macro placement',
  'Post-floorplan',
  'Pre-placement',
  'Placement',
  'Diff sizing',
  'Legalization',
  'CTS',
  'Timing optimization',
  'Routing',
  'Filler',
  'RCX',
  'STA',
  'Power analysis',
  'EMIR',
  'DRC',
  'LVS',
  'Antenna',
  'Post-route LEC',
  'Harden',
] as const

export const edaGlossary: Readonly<typeof glossary> = glossary
export const sharedEn: Readonly<Record<string, string>> = en
export const sharedZh: Readonly<Record<string, string>> = zh
