import type { EDA_FLOW_STEPS, LEGACY_EDA_FLOW_STEPS } from './shared'

// The desktop metadata still uses these names for routing and persisted flows.
// Apply aliases only to step labels, since e.g. Sizer is also a tool name.
export const stepAliases = {
  Synth: 'Synthesis',
  Floor: 'Floorplan',
  'Pre Floorplan': 'Pre-floorplan',
  'Macro Placement': 'Macro placement',
  'Post Floorplan': 'Post-floorplan',
  Preplace: 'Pre-placement',
  Place: 'Placement',
  'Diff Optimization': 'Diff Opt',
  diff_opt: 'Diff Opt',
  'Diff Sizing': 'Diff sizing',
  Legal: 'Legalization',
  'Timing Opt': 'Timing optimization',
  Sizer: 'Timing optimization',
  Route: 'Routing',
  'Power Analysis': 'Power analysis',
  'Antenna Check': 'Antenna',
  'Post-Route LEC': 'Post-route LEC',
} as const satisfies Record<
  string,
  (typeof EDA_FLOW_STEPS)[number] | (typeof LEGACY_EDA_FLOW_STEPS)[number] | 'Floorplan'
>
