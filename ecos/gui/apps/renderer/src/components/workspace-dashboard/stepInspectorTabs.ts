export const STEP_INSPECTOR_TABS = [
  { id: 'overview', label: 'Overview & Artifacts' },
  { id: 'checklist', label: 'Checklist & Gate' },
  { id: 'config', label: 'Config' },
  { id: 'reports', label: 'Reports' },
  { id: 'log', label: 'Log' },
] as const

export type InspectorTab = (typeof STEP_INSPECTOR_TABS)[number]['id']
