import { mkdtemp, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type { CopilotStreamPayload } from '@ecos-studio/shared'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { startChipViewerMcpBridge } from './chipViewerMcpBridge'
import { rpc, runViewerShim, samplePng } from './chipViewerMcpBridge.test-helper'
import type { CopilotTurn } from './copilotRuntime'
import { readCapturedViewportImage } from './copilotVisualActions'

let dir: string

beforeEach(async () => {
  dir = await realpath(await mkdtemp(join(tmpdir(), 'viewer-mcp-')))
})

afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

async function setup() {
  const controller = new AbortController()
  const events: CopilotStreamPayload[] = []
  const workspaceStillActive = vi.fn().mockResolvedValue(true)
  const turn: CopilotTurn = {
    command: 'ecc',
    env: {},
    policy: 'read-only',
    signal: controller.signal,
    context: {
      workspacePath: dir,
      projectRoot: dir,
      workspaceId: 'ws',
      projectId: 'project',
    },
    request: { prompt: 'Capture layout', activeStep: 'route' },
    emit: (event) => events.push(event),
    canAdopt: async () => false,
    workspaceStillActive,
  }
  const viewer = {
    setOverlay: vi.fn().mockResolvedValue({ shown: true }),
    visualFocusTarget: vi.fn().mockResolvedValue({ found: true }),
    captureViewport: vi.fn(async ({ outputPath }) => {
      const path = join(dir, outputPath)
      await writeFile(path, samplePng, 'base64')
      return { path, width: 1, height: 1 }
    }),
  }
  const bridge = await startChipViewerMcpBridge(dir, viewer, turn)
  return { ...bridge, viewer, controller, events, workspaceStillActive }
}

describe('Chip Viewer MCP bridge', () => {
  it('negotiates with both framings, lists tools and executes real socket requests', async () => {
    const bridge = await setup()
    try {
      if (process.platform !== 'win32') {
        expect((await stat(join(dir, 'chip-viewer.sock'))).mode & 0o777).toBe(0o600)
      }
      const initialize = rpc('initialize', { protocolVersion: '2025-06-18' })
      const framed = await runViewerShim(
        bridge.config,
        `Content-Length: ${Buffer.byteLength(initialize)}\r\n\r\n${initialize}`,
      )
      const [header, body] = framed.split('\r\n\r\n')
      expect(header).toBe(`Content-Length: ${Buffer.byteLength(body!)}`)
      expect(JSON.parse(body!)).toMatchObject({
        id: 1,
        result: {
          protocolVersion: '2025-06-18',
          capabilities: { tools: {} },
          serverInfo: { name: 'ecos-chip-viewer-mcp', version: '1.0.0' },
        },
      })
      const output = await runViewerShim(
        bridge.config,
        [
          initialize,
          rpc('notifications/initialized', undefined, null),
          rpc('tools/list', {}, 2),
          rpc(
            'tools/call',
            { name: 'chip_viewer_set_overlay', arguments: { kind: 'congestion' } },
            3,
          ),
          rpc(
            'tools/call',
            {
              name: 'chip_viewer_focus_target',
              arguments: { kind: 'net', target: 'clk' },
            },
            4,
          ),
          rpc('tools/call', { name: 'chip_viewer_capture_viewport' }, 5),
          rpc(
            'tools/call',
            { name: 'chip_viewer_capture_viewport', arguments: { width: 3 } },
            6,
          ),
          '',
        ].join('\n'),
      )
      const [handshake, list, overlay, focus, capture, invalid] = output
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line))
      expect(handshake.id).toBe(1)
      expect(list.result.tools.map(({ name }: { name: string }) => name)).toEqual([
        'chip_viewer_set_overlay',
        'chip_viewer_focus_target',
        'chip_viewer_capture_viewport',
      ])
      expect(overlay.result.isError).toBe(false)
      expect(focus.result.isError).toBe(false)
      expect(capture.result.content[1]).toEqual({
        type: 'image',
        data: samplePng,
        mimeType: 'image/png',
      })
      expect(invalid.result.isError).toBe(true)
      expect(bridge.viewer.setOverlay).toHaveBeenCalledWith(
        expect.objectContaining({ step: 'route', kind: 'congestion' }),
      )
      expect(bridge.viewer.visualFocusTarget).toHaveBeenCalledWith(
        expect.objectContaining({ target: 'clk' }),
      )
      expect(bridge.viewer.captureViewport).toHaveBeenCalledOnce()
      expect(bridge.events.map(({ type }) => type)).toEqual([
        'tool.call',
        'visual.action',
        'tool.result',
        'tool.call',
        'visual.action',
        'tool.result',
        'tool.call',
        'visual.action',
        'visual.capture',
        'tool.result',
        'tool.call',
        'tool.result',
      ])
    } finally {
      await bridge.close()
    }
    await expect(stat(join(dir, 'chip-viewer.sock'))).rejects.toMatchObject({
      code: 'ENOENT',
    })
  })

  it('blocks stale workspaces and closes on abort while a tool is in flight', async () => {
    const bridge = await setup()
    try {
      const call =
        rpc('tools/call', {
          name: 'chip_viewer_set_overlay',
          arguments: { kind: 'congestion' },
        }) + '\n'
      bridge.workspaceStillActive.mockResolvedValueOnce(false)
      const denied = JSON.parse(await runViewerShim(bridge.config, call))
      expect(denied.result).toMatchObject({ isError: true })
      expect(bridge.viewer.setOverlay).not.toHaveBeenCalled()

      bridge.viewer.setOverlay.mockReturnValueOnce(new Promise(() => undefined))
      const pending = runViewerShim(bridge.config, call)
      await vi.waitFor(() => expect(bridge.viewer.setOverlay).toHaveBeenCalledOnce())
      bridge.controller.abort()
      await expect(pending.then(JSON.parse)).resolves.toMatchObject({
        error: { code: -32603 },
      })
    } finally {
      await bridge.close()
    }
    await expect(stat(join(dir, 'chip-viewer.sock'))).rejects.toMatchObject({
      code: 'ENOENT',
    })
  })

  it('rejects traversal, escaping symlinks, invalid PNGs and oversized files', async () => {
    const invalid = join(dir, 'invalid.png')
    const oversized = join(dir, 'large.png')
    await writeFile(invalid, 'not a png')
    await writeFile(oversized, Buffer.alloc(4 * 1024 * 1024 + 1))
    for (const path of [invalid, oversized, '../external.png']) {
      await expect(readCapturedViewportImage(dir, path)).resolves.toBeNull()
    }
    if (process.platform === 'win32') return
    const outside = await mkdtemp(join(tmpdir(), 'viewer-outside-'))
    try {
      const png = join(outside, 'actual.png')
      await writeFile(png, samplePng, 'base64')
      await symlink(png, join(dir, 'redirect.png'))
      await expect(readCapturedViewportImage(dir, 'redirect.png')).resolves.toBeNull()
    } finally {
      await rm(outside, { recursive: true, force: true })
    }
  })
})
