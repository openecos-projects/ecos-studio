import { describe, expect, it } from 'vitest'
import type { ChipViewerWireCommand } from './chipViewerIpc'

describe('Chip Viewer v1 command fixtures', () => {
  it.each([
    [{ type: 'focus_target', kind: 'net' }, '{"type":"focus_target","kind":"net"}'],
    [
      { type: 'focus_target', kind: 'net', raise_window: null, request_id: null },
      '{"type":"focus_target","kind":"net","raise_window":null,"request_id":null}',
    ],
    [{ type: 'set_compare_manifest' }, '{"type":"set_compare_manifest"}'],
    [{ type: 'clear_snapshot_updating' }, '{"type":"clear_snapshot_updating"}'],
    [
      { type: 'clear_snapshot_updating', request_id: 'req' },
      '{"type":"clear_snapshot_updating","request_id":"req"}',
    ],
    [
      { type: 'set_compare_manifest', manifest: null, request_id: 'req' },
      '{"type":"set_compare_manifest","manifest":null,"request_id":"req"}',
    ],
  ] satisfies Array<[ChipViewerWireCommand, string]>)(
    'encodes optional Rust command fields %#',
    (command, wire) => {
      expect(JSON.stringify(command)).toBe(wire)
    },
  )
})
