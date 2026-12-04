import { computed, ref } from 'vue'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  dispatchAgentIntent,
  isAgentSlotAvailable,
  isAgentSlotOpen,
  registerAgentSlotAdapter,
  toggleAgentSlot,
} from './agentSlotBridge'

afterEach(() => {
  registerAgentSlotAdapter(null)
})

describe('the Agent slot', () => {
  it('is safe to use without a registered adapter', () => {
    expect(isAgentSlotAvailable()).toBe(false)
    expect(isAgentSlotOpen()).toBe(false)
    expect(() => toggleAgentSlot()).not.toThrow()
    expect(() => dispatchAgentIntent({ kind: 'general' })).not.toThrow()
  })

  it('reacts to availability and openness, and gates toggle and intent', () => {
    const available = ref(false)
    const open = ref(false)
    const toggle = vi.fn(() => {
      open.value = !open.value
    })
    const dispatchIntent = vi.fn()
    const intent = {
      kind: 'diagnose_failure',
      projectPath: '/work/gcd',
      workspaceId: 'ws1',
      summary: 'Synthesis failed',
    } as const
    const visible = computed(isAgentSlotAvailable)
    const expanded = computed(isAgentSlotOpen)
    registerAgentSlotAdapter({
      isAvailable: () => available.value,
      isOpen: () => open.value,
      toggle,
      dispatchIntent,
    })

    expect(visible.value).toBe(false)
    toggleAgentSlot()
    dispatchAgentIntent(intent)
    expect(toggle).not.toHaveBeenCalled()
    expect(dispatchIntent).not.toHaveBeenCalled()

    available.value = true
    expect(visible.value).toBe(true)
    expect(expanded.value).toBe(false)
    toggleAgentSlot()
    dispatchAgentIntent(intent)
    expect(expanded.value).toBe(true)
    expect(dispatchIntent).toHaveBeenCalledWith(intent)
  })

  it('supports a replacement with no intent handler and stale cleanup', () => {
    const unregister = registerAgentSlotAdapter({
      isAvailable: () => true,
      isOpen: () => false,
      toggle: vi.fn(),
    })
    const replacement = vi.fn()
    const unregisterReplacement = registerAgentSlotAdapter({
      isAvailable: () => true,
      isOpen: () => true,
      toggle: replacement,
    })
    unregister()
    dispatchAgentIntent({ kind: 'optimize_spec' })
    toggleAgentSlot()
    expect(replacement).toHaveBeenCalledOnce()
    expect(isAgentSlotOpen()).toBe(true)
    unregisterReplacement()
    expect(isAgentSlotAvailable()).toBe(false)
  })
})
