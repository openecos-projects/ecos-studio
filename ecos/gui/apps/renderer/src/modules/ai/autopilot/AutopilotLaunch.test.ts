// @vitest-environment happy-dom
import { enableAutoUnmount, mount } from '@vue/test-utils'
import { afterEach, expect, it } from 'vitest'
import AutopilotLaunch from './AutopilotLaunch.vue'

enableAutoUnmount(afterEach)

it('emits useMpc66 boolean and prefills defaultFrequencyMhz until edited by the user', async () => {
  const wrapper = mount(AutopilotLaunch, {
    props: {
      projectRoot: '/work/gcd',
      workspaceId: 'main',
      busy: false,
      useMpc66: true,
      defaultFrequencyMhz: 120,
    },
  })

  await wrapper.get('form').trigger('submit')
  expect(wrapper.emitted('start')?.[0]?.[0]).toMatchObject({
    projectRoot: '/work/gcd',
    workspaceId: 'main',
    useMpc66: true,
    goalMode: 'safe_pass',
  })

  const goalSelect = wrapper
    .findAll('select')
    .find((s) => s.find('option[value="target_frequency"]').exists())!
  await goalSelect.setValue('target_frequency')
  const freqInput = wrapper.get('input[type=number][max="10000"]')
  expect((freqInput.element as HTMLInputElement).value).toBe('120')

  // Updates before user edit track new defaultFrequencyMhz.
  await wrapper.setProps({ defaultFrequencyMhz: 180 })
  expect((freqInput.element as HTMLInputElement).value).toBe('180')

  // Once user edits, subsequent defaultFrequencyMhz updates do not clobber input.
  await freqInput.setValue('250')
  await wrapper.setProps({ defaultFrequencyMhz: 150 })
  expect((freqInput.element as HTMLInputElement).value).toBe('250')

  await wrapper.get('form').trigger('submit')
  expect(wrapper.emitted('start')?.[1]?.[0]).toMatchObject({
    useMpc66: true,
    goalMode: 'target_frequency',
    targetFrequencyMhz: 250,
  })

  // Switching to a different project resets user edit state and prefills again.
  await wrapper.setProps({
    projectRoot: '/work/other',
    useMpc66: false,
    defaultFrequencyMhz: 90,
  })
  expect((freqInput.element as HTMLInputElement).value).toBe('90')
  await wrapper.get('form').trigger('submit')
  expect(wrapper.emitted('start')?.[2]?.[0]).toMatchObject({
    projectRoot: '/work/other',
    useMpc66: false,
    targetFrequencyMhz: 90,
  })
})
