// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { defineComponent, h, nextTick, ref } from 'vue'
import { mount } from '@vue/test-utils'
import { useI18n } from './index'
import { installDomTranslator } from './dom'
import { ui } from './messages'

const { setLocale } = useI18n()
let root: HTMLElement
let stop: (() => void) | undefined
beforeEach(() => {
  root = document.createElement('section')
  document.body.append(root)
})
afterEach(() => {
  stop?.()
  root.remove()
  setLocale('en')
  localStorage.clear()
})

it('restores both source languages, whitespace, attributes and form state', () => {
  root.innerHTML =
    '<button title="取消" aria-label="Open">  保存  </button><input value="取消" placeholder="设置"><img alt="Chip Viewer">'
  const button = root.querySelector('button')!
  const input = root.querySelector('input')!
  const original = root.innerHTML
  input.value = '设置'
  stop = installDomTranslator(root)
  const first = root.innerHTML
  expect(button.textContent).toBe('  Save  ')
  expect(input.placeholder).toBe('Settings')
  expect(button.title).toBe('Cancel')
  setLocale('zh-CN')
  expect(button.textContent).toBe('  保存  ')
  expect(button.getAttribute('aria-label')).toBe('打开')
  expect(root.querySelector('img')?.alt).toBe('版图视图')
  expect(input.value).toBe('设置')
  setLocale('en')
  expect(root.innerHTML).toBe(first)
  stop()
  expect(root.innerHTML).toBe(original)
})

it('leaves editors, paths, terminal, logs, arbitrary prose and explicit boundaries alone', () => {
  root.innerHTML =
    '<pre>保存</pre><code>保存</code><textarea placeholder="保存">保存</textarea><script type="text/plain">保存</script><style>保存</style>' +
    [
      'translate="no"',
      'data-user-content',
      'contenteditable="false"',
      'role="log"',
      'data-log',
      'class="xterm"',
      'class="monaco-editor"',
      'class="log-viewer"',
      'class="markdown"',
      'class="source-path"',
    ]
      .map((attr) => '<div ' + attr + '><span title="保存">保存</span></div>')
      .join('') +
    '<p>用户文本 / 保存</p><span>/项目/保存.sv</span><span>Save.v</span>'
  const initial = root.innerHTML
  stop = installDomTranslator(root)
  expect(root.innerHTML).toBe(initial)
  setLocale('zh-CN')
  expect(root.innerHTML).toBe(initial)
  expect(ui('工作区 {0}', '$& 保存')).toBe('工作区 $& 保存')
})

it('protects moved nodes and restores newly excluded subtrees, even across disconnection', async () => {
  root.innerHTML = '<aside data-user-content></aside><div><b>保存</b></div>'
  const node = root.querySelector('b')!
  const parent = root.querySelector('div')!
  stop = installDomTranslator(root)
  expect(node.textContent).toBe('Save')
  root.querySelector('aside')!.append(node)
  await nextTick()
  expect(node.textContent).toBe('保存')
  parent.append(node)
  await nextTick()
  expect(node.textContent).toBe('Save')
  parent.className = 'log-viewer'
  await nextTick()
  expect(node.textContent).toBe('保存')
  parent.className = ''
  await nextTick()
  expect(node.textContent).toBe('Save')
  node.remove()
  setLocale('zh-CN')
  expect(node.textContent).toBe('保存')
})

it('retains Vue patches before delivery and handles subsequent text and attribute changes', async () => {
  const value = ref('保存')
  const wrapper = mount(
    defineComponent({
      setup: () => () =>
        h(
          'button',
          { title: value.value, onClick: () => (value.value = '取消') },
          value.value,
        ),
    }),
    { attachTo: root },
  )
  stop = installDomTranslator(root)
  const button = wrapper.element
  expect(wrapper.text()).toBe('Save')
  await wrapper.trigger('click')
  setLocale('zh-CN')
  expect(wrapper.text()).toBe('取消')
  expect(wrapper.attributes('title')).toBe('取消')
  setLocale('en')
  expect(wrapper.text()).toBe('Cancel')
  value.value = '查看日志'
  await nextTick()
  await vi.waitFor(() => expect(wrapper.attributes('title')).toBe('View logs'))
  expect(wrapper.element).toBe(button)
  expect(wrapper.text()).toBe('View logs')
  wrapper.unmount()
})

it('preserves spaces and literal replacement tokens inside mirrored UI templates', () => {
  root.innerHTML =
    '<div class="ecos-ai"><summary>RTL 差异 · /tmp/a  b/$&.sv</summary></div>'
  stop = installDomTranslator(root)
  expect(root.textContent).not.toContain('差异')
  expect(root.textContent).toContain('/tmp/a  b/$&.sv')
  setLocale('zh-CN')
  expect(root.textContent).toBe('RTL 差异 · /tmp/a  b/$&.sv')
})
