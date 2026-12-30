// Editor coordinates are one-based UTF-16 columns, as in Monaco.
export interface RtlDocument {
  path: string
  text: string
}

export interface RtlLocation {
  path: string
  line: number
  column: number
  endColumn: number
}

export interface RtlCompletion {
  label: string
  detail: string
  insertText: string
  snippet?: boolean
  kind: 'module' | 'parameter' | 'port' | 'function' | 'signal' | 'keyword'
}

export interface RtlIssue {
  code:
    | 'blocking-clocked'
    | 'nonblocking-comb'
    | 'wide-expression'
    | 'many-loads'
    | 'self-assign'
  line: number
  column: number
  endColumn: number
  count?: number
}

export interface RtlQuery {
  kind:
    | 'definition'
    | 'references'
    | 'highlights'
    | 'hover'
    | 'completion'
    | 'diagnostics'
  path: string
  line: number
  column: number
}

export interface RtlAnswer {
  issues?: RtlIssue[]
  locations?: RtlLocation[]
  completions?: RtlCompletion[]
  hover?: string
}

export interface RtlEditorBridge {
  diagnostics?(issues: RtlIssue[]): void
  path(): string | undefined
  query(request: RtlQuery): Promise<RtlAnswer>
  navigate(target: RtlLocation): void
  preview(mode: 'definition' | 'references', locations: RtlLocation[]): void
  history(direction: -1 | 1): void
  message(text: string): void
}
