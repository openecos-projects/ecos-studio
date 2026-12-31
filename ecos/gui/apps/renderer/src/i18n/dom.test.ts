// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { defineComponent, h, nextTick, ref } from 'vue'
import { mount } from '@vue/test-utils'
import { useI18n } from './index'
import { installDomTranslator } from './dom'
import { translateText, ui } from './messages'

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

it('translates runtime notices outside mirrored components without touching user content', () => {
  const notices = [
    '布线后预期频率低于目标 125.5 MHz，请缩短关键路径后复测。',
    'unmapped_memory · 存储器未映射，请检查同步读写模板或绑定 SRAM 宏。',
    '检查服务地址是否包含 /v1，Ollama 请确认 /api/tags 可用。',
    '服务已连接，请先下载或加载模型，再刷新列表。',
    '工作区已切换，请重新预估。',
    "Error invoking remote method 'area:run': Error: 请选择当前窗口已授权的项目。",
    '实测利用率 106%。固定框架请先核对可用面积，勿自动扩框。',
    '端口位宽不匹配，请核对 RTL 端口声明与接口规范。MPC66 的 io_in、io_out 和 io_oe 均为 66 位。',
    '派生低利用率工作区，等单元面积下预计核心面积 +20%。固定框架请先检查面积限制。',
    'ram · SRAM 需核对 1R/2W · 同步读 · 需写掩码支持',
    '第 3 轮修复未通过',
    'Yosys · ECC 综合失败，请检查设计和综合配置。 · ERROR: synthesis failed PDK ECC 默认 · LEF / Liberty（含 IO、Macro）使用 PDK 默认库',
    '参数：保持时间修复裕量 · 工艺角',
    '停在步骤 布线',
    'Post-Synth STA 超时 · Yosys 面积 123 µm² · 单元 32 · 宏单元 2',
  ]
  const user = '我的自定义说明，保存 / 工作区已切换，请重新预估。'
  root.innerHTML = '<section></section><aside data-user-content></aside>'
  const section = root.querySelector('section')!
  const aside = root.querySelector('aside')!
  aside.textContent = user
  aside.title = notices[4]
  for (const message of notices) {
    const p = document.createElement('p')
    p.textContent = message
    section.append(p)
  }
  stop = installDomTranslator(root)
  const first = root.innerHTML
  for (const p of section.children) expect(p.textContent).not.toMatch(/\p{Script=Han}/u)
  expect(section.textContent).toContain('125.5 MHz')
  expect(section.textContent).toContain('Hold fix margin')
  expect(section.textContent).toContain('Stopped at step Routing')
  expect(aside.textContent).toBe(user)
  expect(aside.title).toBe(notices[4])
  setLocale('zh-CN')
  expect(Array.from(section.children, (p) => p.textContent)).toEqual(notices)
  setLocale('en')
  expect(root.innerHTML).toBe(first)
})

it.each([false, true])(
  'translates whole groups or preserves the original verbatim (mirrored %s)',
  (mirrored) => {
    expect(translateText('保存！取消？设置。', 'en', mirrored)).toBe(
      'Save! Cancel? Settings.',
    )
    expect(
      translateText(
        '保存 · 取消 → 设置 / 布线，综合、布局：工艺角；压降',
        'en',
        mirrored,
      ),
    ).toBe('Save · Cancel → Settings / Routing, Synthesis, Placement: Corner; IR drop')
    expect(translateText('已应用 参数：保持时间修复裕量', 'en', mirrored)).toBe(
      'Applied Parameters: Hold fix margin',
    )
    for (const source of [
      '保存。我的私人备注！',
      '参数：自定义名称',
      '  已应用 参数：自拟内容  ',
      '设置 / 未知用户输入',
      '第 2 轮修复未知状态',
    ]) {
      expect(translateText(source, 'en', mirrored)).toBe(source)
    }
  },
)

it('translates the RTL file kind without translating the protected tab filename', () => {
  root.innerHTML =
    '<section class="ecos-ai"><button role="tab">保存<small>测试台</small></button></section>'
  stop = installDomTranslator(root)
  expect(root.textContent).toBe('保存Testbench')
  setLocale('zh-CN')
  expect(root.textContent).toBe('保存测试台')
  setLocale('en')
  expect(root.textContent).toBe('保存Testbench')
})

it('translates file kinds inserted and patched inside a live RTL tab', async () => {
  root.innerHTML =
    '<section class="ecos-ai"><button role="tab">rtl/保存.v</button></section>'
  stop = installDomTranslator(root)
  const tab = root.querySelector('button')!
  const kind = document.createElement('small')
  kind.textContent = '测试台'
  tab.append(kind)
  await vi.waitFor(() => expect(tab.textContent).toBe('rtl/保存.vTestbench'), {
    timeout: 5000,
    interval: 10,
  })
  kind.firstChild!.nodeValue = '测试台'
  await vi.waitFor(() => expect(kind.textContent).toBe('Testbench'), {
    timeout: 5000,
    interval: 10,
  })
  setLocale('zh-CN')
  expect(tab.textContent).toBe('rtl/保存.v测试台')
})

it('translates only the unknown-state column in the RTL waveform table', () => {
  root.innerHTML =
    '<section class="ecos-ai"><div class="wave"><table><tbody>' +
    ['有', '无']
      .map(
        (value) =>
          '<tr><td>保存</td><td>1</td><td>2</td><td>无</td><td>' + value + '</td></tr>',
      )
      .join('') +
    '</tbody></table></div></section>'
  const cells = () => Array.from(root.querySelectorAll('td'), (cell) => cell.textContent)
  stop = installDomTranslator(root)
  const english = ['保存', '1', '2', '无', 'Yes', '保存', '1', '2', '无', 'None']
  expect(cells()).toEqual(english)
  setLocale('zh-CN')
  expect(cells()).toEqual(['保存', '1', '2', '无', '有', '保存', '1', '2', '无', '无'])
  setLocale('en')
  expect(cells()).toEqual(english)
})
