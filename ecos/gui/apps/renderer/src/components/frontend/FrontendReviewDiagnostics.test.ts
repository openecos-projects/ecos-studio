// @vitest-environment happy-dom
import { mount, flushPromises } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useI18n } from '@/i18n'
import { installDomTranslator } from '@/i18n/dom'
import FrontendSrcWorkspace from './FrontendSrcWorkspace.vue'
import FrontendReviewDiagnostics from './FrontendReviewDiagnostics.vue'
import { resolveReviewSource, type ReviewFinding } from './reviewDiagnostics'

const read = vi.hoisted(() => vi.fn())
vi.mock('@/components/FrontendSourceEditor.vue', () => ({
  default: {
    name: 'FrontendSourceEditor',
    template: '<div />',
    data: () => ({ isDirty: false, busy: false }),
  },
}))
vi.mock('@/api/workspaceResources', () => ({ resolveWorkspaceStepInfoApi: read }))
beforeEach(() => {
  read.mockReset().mockResolvedValue({ response: 'available', info: { scope: {} } })
})

const target = '/ws/rtl/core/control.sv'
const issue: ReviewFinding = {
  key: 'first',
  severity: 'warning',
  category: 'combinational',
  title: 'Latch inferred',
  detail: 'Incomplete assignment',
  evidenceLabel: 'net selected',
  recommendation: 'Assign defaults.',
  anchor: 'always @(*) begin',
  source: target,
  target,
  location: 'rtl/core/control.sv:4',
  ambiguous: false,
}
const issues: ReviewFinding[] = [
  issue,
  { ...issue, key: 'second', title: 'Other rule', severity: 'info', recommendation: '' },
  {
    ...issue,
    key: 'waived',
    title: 'Known latch',
    waived: true,
    waiver: { reason: 'Intentional storage' },
  },
]
const props = {
  issues,
  query: '',
  severity: 'all',
  selectedKey: '',
  report: { issues },
  state: 'Success',
  running: false,
}

describe('Review source resolution', () => {
  it('uses the exact file even if a file with the same basename is listed first', () => {
    const files = ['/ws/rtl/io/control.sv', target]
    for (const path of [target, 'rtl/core/control.sv', './core/control.sv']) {
      expect(resolveReviewSource(path, files, '/ws')).toEqual({
        target,
        ambiguous: false,
      })
    }
    expect(resolveReviewSource('control.sv', files, '/ws')).toEqual({
      target: '',
      ambiguous: true,
    })
    expect(resolveReviewSource('control.sv', [target, target], '/ws').target).toBe(target)
    expect(resolveReviewSource('/else/control.sv', files, '/ws').target).toBe(
      '/else/control.sv',
    )
    expect(resolveReviewSource('', files, '/ws').target).toBe('')
  })
})

describe('Review diagnostics', () => {
  it('preserves diagnostic text and source paths across locale changes', async () => {
    const w = mount(FrontendReviewDiagnostics, {
      props: {
        ...props,
        selectedKey: 'first',
        issues: [{ ...issue, title: 'Save', detail: 'Open' }],
      },
    })
    const { setLocale } = useI18n()
    const stop = installDomTranslator(w.element)
    try {
      for (const language of ['zh-CN', 'en'] as const) {
        setLocale(language)
        await flushPromises()
        expect(w.get('h3').text()).toBe('Save')
        expect(w.get('.finding p').text()).toBe('Open')
        expect(w.get('.inspector .open').attributes('title')).toBe(target)
        expect(w.get('input').attributes('placeholder')).toBe(
          language === 'en' ? 'Search rule, file or signal' : '搜索规则、文件或信号',
        )
      }
    } finally {
      stop()
      setLocale('en')
      w.unmount()
    }
  })

  it('retains the exact selected issue on a shared line and emits its source', async () => {
    const w = mount(FrontendReviewDiagnostics, {
      props: { ...props, selectedKey: 'second' },
    })
    await flushPromises()
    expect(w.get('h3').text()).toBe('Other rule')
    expect(w.find('.suggestion').exists()).toBe(false)
    await w.get('.inspector .open').trigger('click')
    expect(w.emitted('open')?.[0]?.[0]).toMatchObject({ target, key: 'second' })
    await w.get('.list button').trigger('click')
    expect(w.emitted('update:selectedKey')).toEqual([['first']])
  })
  it('filters the whole report and keeps waived results separate from open warnings', async () => {
    const w = mount(FrontendReviewDiagnostics, {
      props: { ...props, query: 'SELECTED', severity: 'warning' },
    })
    await flushPromises()
    expect(w.findAll('.list button')).toHaveLength(1)
    expect(w.get('.suggestion').text()).toContain('Assign defaults.')
    expect(w.get('code').text()).toContain('always')
    await w.setProps({ severity: 'waived' })
    expect(w.get('article').text()).toContain('Intentional storage')
    await w.setProps({ query: 'no match' })
    expect(w.text()).toContain('No matching findings')
    await w.get('button').trigger('click')
    expect(w.emitted('update:query')).toEqual([['']])
    expect(w.emitted('update:severity')).toEqual([['all']])
  })
  it('flags prior evidence and never opens ambiguous or missing locations', async () => {
    read.mockResolvedValue({
      response: 'available',
      info: { scope: {}, stale: true, reason: 'RTL changed' },
    })
    const w = mount(FrontendReviewDiagnostics, {
      props: { ...props, issues: [{ ...issue, ambiguous: true, target: '' }] },
    })
    await flushPromises()
    expect(w.get('[role=alert]').text()).toContain('RTL changed')
    expect(w.text()).toContain('Multiple matching files')
    expect(w.find('.open').exists()).toBe(false)
    await w.setProps({ issues: [{ ...issue, target: '', source: '' }] })
    expect(w.text()).toContain('No source location')
    expect(w.find('.open').exists()).toBe(false)
    await w.setProps({ running: true })
    expect(w.find('.list').exists()).toBe(false)
  })
})

it('protects edits when returning from a diagnostic or switching source files', async () => {
  const file = { path: target, label: 'control.sv' }
  const w = mount(FrontendSrcWorkspace, {
    props: {
      finding: issue,
      activeSource: file,
      sourceItems: [file],
      sourceArtifacts: [file],
      sourceFocusTarget: null,
      fileIcon: () => '',
      shortPath: (path: string) => path,
      sourceDisplayName: () => file.label,
      sourceDiagnosticLabel: () => '',
    },
  })
  const editor = w.getComponent({ name: 'FrontendSourceEditor' })
  const back = w.get('.review-context button')
  await editor.setData({ isDirty: true })
  await back.trigger('click')
  expect(w.emitted('back-to-review')).toBeUndefined()
  expect(back.attributes('disabled')).toBeDefined()
  expect(w.get('.source-row').attributes('disabled')).toBeDefined()
  await editor.setData({ isDirty: false, busy: true })
  expect(back.attributes('disabled')).toBeDefined()
  await editor.setData({ busy: false })
  await back.trigger('click')
  expect(w.emitted('back-to-review')).toHaveLength(1)
  w.unmount()
})
