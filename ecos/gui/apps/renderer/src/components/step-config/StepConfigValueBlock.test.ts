// @vitest-environment happy-dom
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import { useI18n } from '@/i18n'
import PrimeVue from 'primevue/config'
import GenericStepConfigView from './GenericStepConfigView.vue'
import StepConfigSchemaField from './StepConfigSchemaField.vue'
import StepConfigValueBlock from './StepConfigValueBlock.vue'
import { toStepParameterMeta } from './stepConfigMetadata'

/** PrimeVue controls need the app plugin; stub them so the block's own markup is under test. */
const primevueStubs = {
  InputText: {
    props: ['modelValue', 'readonly'],
    template: `<input class="stub-input" :value="modelValue ?? ''" :readonly="readonly ?? false" />`,
  },
  InputNumber: {
    props: ['modelValue', 'maxFractionDigits', 'step'],
    template: `<input class="stub-input" :value="modelValue ?? ''" :data-max-fraction-digits="maxFractionDigits" :data-step="step" />`,
  },
  Checkbox: {
    props: ['modelValue', 'binary'],
    template: `<input type="checkbox" class="stub-checkbox" :checked="!!modelValue" />`,
  },
  Textarea: {
    props: ['modelValue', 'readonly'],
    template: `<textarea class="stub-textarea" :readonly="readonly ?? false">{{ modelValue }}</textarea>`,
  },
}

function mountBlock(
  model: unknown,
  options: {
    parameterTypes?: Record<string, string>
    path?: string
    readonly?: boolean
  } = {},
) {
  return mount(StepConfigValueBlock, {
    props: {
      modelValue: model,
      'onUpdate:modelValue': () => {},
      ...(options.path !== undefined ? { path: options.path } : {}),
      ...(options.parameterTypes !== undefined
        ? { parameterTypes: options.parameterTypes }
        : {}),
      ...(options.readonly !== undefined ? { readonly: options.readonly } : {}),
    },
    global: {
      stubs: primevueStubs,
    },
  })
}

describe('StepConfigValueBlock', () => {
  it.each([
    ['unsupported', 'unknown', false, 'does not support this option'],
    ['supported', 'not_consumed', false, 'did not consume this setting'],
    ['supported', 'unknown', false, 'Manual configuration only'],
    ['supported', 'observed', true, ''],
  ] as const)(
    'keeps manual inputs and reports %s/%s capability',
    (native, consumption, recommendable, hint) => {
      const param = 'timing_opt.hold_margin'
      const wrapper = mount(StepConfigValueBlock, {
        props: {
          modelValue: { [param]: 0.1 },
          parameterMeta: {
            [param]: toStepParameterMeta({
              param,
              value: 0.1,
              type: 'float',
              description: 'Hold',
              default: 0.1,
              applies: 'timing_optimization',
              firstAffected: 'timing_optimization',
              support: {
                schemaVersion: 1,
                catalogued: true,
                native,
                consumption,
                recommendable,
              },
            }),
          },
        },
        global: { stubs: primevueStubs },
      })
      try {
        expect(wrapper.text()).toContain('First affected step · timing_optimization')
        if (hint) expect(wrapper.text()).toContain(hint)
        else expect(wrapper.text()).not.toContain('Excluded from tuning')
        expect(wrapper.get('input').attributes('disabled')).toBeUndefined()
      } finally {
        wrapper.unmount()
      }
    },
  )
  it('renders parameter descriptions below matching keys', () => {
    const wrapper = mount(StepConfigValueBlock, {
      props: {
        modelValue: { 'cts.skew_bound': 0.08, other: true },
        parameterDescriptions: {
          'cts.skew_bound': 'Allowed clock skew upper bound in ns.',
        },
      },
      global: { stubs: primevueStubs },
    })

    expect(wrapper.find('.sc-pro-subpanel__description').text()).toBe(
      'Allowed clock skew upper bound in ns.',
    )
  })

  it('renders no mutation buttons in readonly mode', () => {
    const primitiveList = mountBlock(['x'], { readonly: true })
    expect(primitiveList.findAll('.sc-pro-btn')).toHaveLength(0)

    const table = mountBlock([{ name: 'a' }, { name: 'b' }], { readonly: true })
    expect(table.findAll('.sc-pro-btn')).toHaveLength(0)
    // Uniform table hides its action column header in readonly mode
    expect(table.findAll('th')).toHaveLength(1)
  })

  it('keeps mutation buttons in editable mode', () => {
    const wrapper = mountBlock(['x'], { readonly: false })
    expect(wrapper.findAll('.sc-pro-btn').length).toBeGreaterThan(0)
  })

  it('does not inert the editable value tree', async () => {
    const wrapper = mount(GenericStepConfigView, {
      props: { modelValue: { value: 1 } },
      global: { stubs: primevueStubs },
    })
    await wrapper.vm.$nextTick()
    expect(wrapper.find('.sc-pro').attributes('inert')).toBeUndefined()
  })

  it('renders the JSON fallback block at the maximum depth', () => {
    const wrapper = mount(StepConfigValueBlock, {
      props: { modelValue: { deep: { leaf: 1 } }, depth: 5, maxDepth: 5 },
      global: { stubs: primevueStubs },
    })
    expect(wrapper.find('.field label').text()).toBe('JSON')
  })

  it('keeps invalid JSON visible and commits the corrected value on blur', async () => {
    const wrapper = mount(StepConfigSchemaField, {
      props: { path: 'nested', json: true, modelValue: { depth: 2 } },
      global: { plugins: [PrimeVue] },
    })
    const input = wrapper.get('textarea')
    await input.setValue('{')
    await input.trigger('blur')
    expect(wrapper.get('[role="alert"]').text()).toBe('Enter valid JSON.')
    expect(input.element.value).toBe('{')
    expect(wrapper.emitted('update:modelValue')).toBeUndefined()

    await input.setValue('{"depth": 3}')
    await input.trigger('blur')
    expect(wrapper.find('[role="alert"]').exists()).toBe(false)
    expect(wrapper.emitted('update:modelValue')).toEqual([[{ depth: 3 }]])
  })

  it('uses decimal steps for float parameters', () => {
    const wrapper = mountBlock(1, {
      path: 'floorplan.core_util',
      parameterTypes: { 'floorplan.core_util': 'float' },
    })

    expect(wrapper.find('input[data-step="0.01"]').exists()).toBe(true)
  })

  it('keeps integer parameters on whole-number steps', () => {
    const wrapper = mountBlock(16, {
      path: 'floorplan.ifp.thread_number',
      parameterTypes: { 'floorplan.ifp.thread_number': 'int' },
    })

    expect(wrapper.find('input[data-step="1"]').exists()).toBe(true)
  })

  it('preserves precision for small float parameters', () => {
    const wrapper = mountBlock(2.5e-5, {
      path: 'place.pin2pin_weight',
      parameterTypes: { 'place.pin2pin_weight': 'float' },
    })

    expect(wrapper.find('input[data-step="0.000001"]').exists()).toBe(true)
    expect(wrapper.find('input[data-max-fraction-digits="6"]').exists()).toBe(true)
  })

  it('applies float precision to list elements', () => {
    const wrapper = mountBlock([0, 0], {
      path: 'place.shift_factor',
      parameterTypes: { 'place.shift_factor': 'list[float]' },
    })

    expect(wrapper.findAll('input[data-step="0.01"]')).toHaveLength(2)
    expect(wrapper.findAll('input[data-max-fraction-digits="2"]')).toHaveLength(2)
  })

  it('renders small floats without rounding through PrimeVue', () => {
    const wrapper = mount(StepConfigValueBlock, {
      props: {
        modelValue: 2.5e-5,
        parameterTypes: { 'place.pin2pin_weight': 'float' },
        path: 'place.pin2pin_weight',
      },
      global: { plugins: [PrimeVue] },
    })

    expect((wrapper.find('input').element as HTMLInputElement).value).toBe('0.000025')
  })
})

describe('schema-driven parameter controls', () => {
  it('shows human titles, hides filtered keys without mutating the draft, and resets exact defaults', async () => {
    const param = 'place.target_density'
    const modelValue = { [param]: 1.3, other: true }
    const wrapper = mount(StepConfigValueBlock, {
      props: {
        modelValue,
        visibleKeys: new Set([param]),
        highlightedKey: param,
        parameterMeta: {
          [param]: { param, unit: 'ratio', hasDefault: true, defaultValue: 0.5 },
        },
      },
      global: { stubs: primevueStubs },
    })
    expect(wrapper.get('.sc-pro-subpanel__title').text()).toBe('Target Density')
    expect(wrapper.findAll('[data-parameter-key]')).toHaveLength(1)
    expect(wrapper.text()).toContain('0.5 → 1.3')
    expect(wrapper.get('[role="status"]').text()).toContain('[0.1, 0.95]')
    const reset = wrapper.get('button[title="Reset to default (0.5)"]')
    await reset.trigger('click')
    const resetValue = { [param]: 0.5, other: true }
    expect(wrapper.emitted('update:modelValue')).toEqual([[resetValue]])
    await wrapper.setProps({ modelValue: resetValue })
    expect(wrapper.find('[role="status"]').exists()).toBe(false)
  })

  it('sets a nullable value, then clears it and disables mutation in readonly mode', async () => {
    const path = 'cts.fanout'
    const props = {
      modelValue: null,
      path,
      parameterMeta: {
        [path]: {
          param: path,
          type: 'optional[int]',
          hasDefault: true,
          defaultValue: null,
          committedValue: null,
        },
      },
    }
    const wrapper = mount(StepConfigValueBlock, {
      props: { ...props, 'onUpdate:modelValue': () => {} },
      global: { stubs: primevueStubs },
    })
    expect(wrapper.get('.sc-field span').text()).toBe('Unset')
    await wrapper.get('button').trigger('click')
    expect(wrapper.emitted('update:modelValue')).toEqual([[0]])
    await wrapper.setProps({ modelValue: 0 })
    expect(wrapper.get('input').attributes('data-step')).toBe('1')
    expect(wrapper.get('button').text()).toBe('Clear (null)')
    await wrapper.get('button').trigger('click')
    expect(wrapper.emitted('update:modelValue')).toEqual([[0], [null]])
    await wrapper.setProps({ modelValue: null, readonly: true })
    expect(wrapper.find('button').exists()).toBe(false)
  })

  it('preserves legacy enum options and writes selected values without coercion', async () => {
    const path = 'route.top_layer'
    const wrapper = mount(StepConfigValueBlock, {
      props: {
        modelValue: 'Legacy',
        path,
        parameterMeta: {
          [path]: {
            param: path,
            hasDefault: false,
            defaultValue: undefined,
            choices: [3, '3', false],
          },
        },
        'onUpdate:modelValue': () => {},
      },
    })
    expect(wrapper.findAll('option').map((option) => option.text())).toEqual([
      'Legacy',
      '3',
      '3',
      'false',
    ])
    await wrapper.get('select').setValue('1')
    expect(wrapper.emitted('update:modelValue')).toEqual([[3]])
    await wrapper.get('select').setValue('2')
    expect(wrapper.emitted('update:modelValue')).toEqual([[3], ['3']])
  })

  it('labels pair coordinates and keeps both positions fixed', () => {
    const wrapper = mountBlock([0, 0], {
      path: 'floorplan.core_margin',
      parameterTypes: { 'floorplan.core_margin': 'tuple[float, int]' },
    })
    expect(wrapper.findAll('label').map((label) => label.text())).toEqual([
      'Horizontal',
      'Vertical',
    ])
    expect(
      wrapper.findAll('input').map((input) => input.attributes('data-step')),
    ).toEqual(['0.01', '1'])
    expect(wrapper.find('button').exists()).toBe(false)
  })
})

it('repairs a malformed persisted pair only when requested', async () => {
  const path = 'floorplan.core_margin'
  const wrapper = mount(StepConfigValueBlock, {
    props: {
      path,
      modelValue: [2],
      parameterMeta: {
        [path]: {
          param: path,
          type: 'tuple[int, int]',
          hasDefault: true,
          defaultValue: [0, 4],
        },
      },
      'onUpdate:modelValue': () => {},
    },
    global: { stubs: primevueStubs },
  })
  expect(JSON.parse(wrapper.get('pre').text())).toEqual([2])
  expect(wrapper.get('button').text()).toBe('Repair to 2-value pair')
  await wrapper.get('button').trigger('click')
  expect(wrapper.emitted('update:modelValue')).toEqual([[[2, 4]]])
})

it('does not offer Clear when unsetting would restore a non-null default', () => {
  const path = 'place.example'
  const wrapper = mount(StepConfigValueBlock, {
    props: {
      path,
      modelValue: 2,
      parameterMeta: {
        [path]: {
          param: path,
          type: 'optional[float]',
          hasDefault: true,
          defaultValue: 1,
        },
      },
    },
    global: { stubs: primevueStubs },
  })
  expect(wrapper.find('button').exists()).toBe(false)
})

it.each([
  ['base', 'Inherited value'],
  ['project', 'Inherited from project'],
  ['pdk', 'Inherited from PDK'],
  ['workspace', 'Remove workspace override'],
])('labels a nullable value supplied by %s', async (source, label) => {
  const param = 'place.example'
  const wrapper = mount(StepConfigValueBlock, {
    props: {
      modelValue: { [param]: 2 },
      parameterMeta: {
        [param]: {
          param,
          type: 'optional[int]',
          hasDefault: true,
          defaultValue: null,
          committedValue: 2,
          source,
          choices: [null, 2, 3],
        },
      },
    },
    global: { stubs: primevueStubs },
  })
  expect(wrapper.text()).toContain(label)
  expect(wrapper.findAll('option').map((option) => option.text())).toEqual(['2', '3'])
  expect(wrapper.find('button[title^="Reset to default"]').exists()).toBe(false)
  if (source === 'workspace') {
    await wrapper.get('button').trigger('click')
    expect(wrapper.emitted('update:modelValue')).toEqual([[{ [param]: null }]])
    await wrapper.setProps({ modelValue: { [param]: null } })
    expect(wrapper.get('.sc-field span').text()).toBe('Remove workspace override')
    try {
      useI18n().setLocale('zh-CN')
      await wrapper.vm.$nextTick()
      expect(wrapper.get('.sc-field span').text()).toBe('移除工作区覆盖')
    } finally {
      useI18n().setLocale('en')
    }
  } else {
    expect(wrapper.find('button').exists()).toBe(false)
  }
})

it('updates populated parameter headings when the locale changes and retains canonical keys', async () => {
  const wrapper = mount(GenericStepConfigView, {
    props: {
      modelValue: {
        'place.target_density': 0.5,
        'route.top_layer': 'MET4',
        'place.stop_overflow': 0.1,
        'place.routability_opt_flag': true,
        'floorplan.die_builder.die_util.utilization': 0.5,
        'floorplan.die_builder.die_util.aspect_ratio': 1,
      },
    },
    global: { stubs: primevueStubs },
  })
  expect(wrapper.text()).toContain('Target Density')
  try {
    useI18n().setLocale('zh-CN')
    await wrapper.vm.$nextTick()
    expect(wrapper.text()).toContain('目标密度')
    expect(wrapper.text()).toContain('最高布线层')
    expect(
      wrapper
        .get('[data-parameter-key="place.stop_overflow"] .sc-pro-subpanel__title')
        .text(),
    ).toBe('目标溢出量')
    expect(
      wrapper
        .get('[data-parameter-key="place.routability_opt_flag"] .sc-pro-subpanel__title')
        .text(),
    ).toBe('可布线性优化')
    expect(wrapper.text()).toContain(useI18n().t('stepConfigTitleCoreUtil'))
    expect(wrapper.text()).toContain(useI18n().t('stepConfigTitleAspectRatio'))
    expect(wrapper.text()).toContain('place.target_density')
    expect(wrapper.text()).toContain('route.top_layer')
  } finally {
    useI18n().setLocale('en')
  }
})
