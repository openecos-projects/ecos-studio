// @vitest-environment happy-dom
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import ProjectSpecDraftSection from './ProjectSpecDraftSection.vue'
import { normalizeDesignSpecDraft } from './projectSpecDraft'

describe('ProjectSpecDraftSection', () => {
  it('starts collapsed and applies recommended signoff targets using default frequency', async () => {
    const wrapper = mount(ProjectSpecDraftSection, {
      props: {
        modelValue: null,
        defaultFrequencyMhz: 125,
      },
    })

    const details = wrapper.get<HTMLDetailsElement>('details')
    expect(details.element.open).toBe(false)
    expect(wrapper.text()).toContain('Unset')

    await wrapper
      .findAll('button')
      .find((b) => b.text() === 'Enable Recommended Signoff Spec')!
      .trigger('click')

    expect(wrapper.emitted('update:modelValue')).toEqual([
      [
        {
          targetFrequencyMhz: 125,
          minSetupWnsNs: 0,
          minHoldWnsNs: 0,
          maxDrcCount: 0,
        },
      ],
    ])
  })

  it('normalizes empty drafts to null and allows clearing configured values', async () => {
    expect(normalizeDesignSpecDraft(null)).toBeNull()
    expect(
      normalizeDesignSpecDraft({ targetFrequencyMhz: null, notes: '   ' }),
    ).toBeNull()
    expect(
      normalizeDesignSpecDraft({
        targetFrequencyMhz: 200,
        maxDrcCount: 0,
        notes: '  tapeout target  ',
      }),
    ).toEqual({
      targetFrequencyMhz: 200,
      maxDrcCount: 0,
      notes: 'tapeout target',
    })

    const wrapper = mount(ProjectSpecDraftSection, {
      props: {
        modelValue: { targetFrequencyMhz: 200, maxDrcCount: 0 },
      },
    })

    expect(wrapper.text()).toContain('2 targets')
    await wrapper
      .findAll('button')
      .find((b) => b.text() === 'Clear')!
      .trigger('click')
    expect(wrapper.emitted('update:modelValue')).toEqual([[null]])
  })
})
