export const layoutRatios = [
  ['coreUtilizationPct', 'Core Utilization', 'Logic + macros / core'],
  ['dieUtilizationPct', 'Die Utilization', 'Logic + macros / die'],
  ['effectiveStdCellUtilizationPct', 'Effective Cell Density', 'Logic / usable rows'],
  ['corePhysicalOccupancyPct', 'Core Physical Occupancy', 'Placed union / core'],
  ['diePhysicalOccupancyPct', 'Die Physical Occupancy', 'Placed union / die'],
] as const
