import { watch } from 'vue'
import { useI18n } from './index'
import { translateText } from './messages'

const attributes = ['placeholder', 'title', 'aria-label', 'alt', 'label']
const boundaries = [
  'translate',
  'data-user-content',
  'contenteditable',
  'class',
  'role',
  'data-log',
  'data-line-number',
]
const protectedSelectors = [
  'script',
  'style',
  'pre',
  'code',
  'textarea',
  '[translate="no"]',
  '[data-user-content]',
  '[contenteditable]',
  '.monaco-editor',
  '.code-editor',
  '.xterm',
  '.user-text',
  '.user-message',
  '.markdown',
  '.log-document',
  '.run-log',
  '.step-log',
  '.diff-log',
  '.logs',
  '.log-line',
  '.log-viewer',
  '.flow-log-viewer-editor',
  '.source-editor-host',
  '.diff-code',
  '.wb-log',
  '.log-preview',
  '[role="log"]',
  '[data-line-number]',
  '[data-log]',
  '.source-path',
  '.capture-path',
  '.path',
  '.project-name-return-label',
  '.dash-workspace-id',
  '.workspace-identity strong',
  '.ecos-evidence-fallback__fields',
  '.ecos-evidence-fallback__badge',
  '.ecos-ai article header h3',
  '.file-path',
  '.file-name',
  '.workspace-name',
  '.project-name',
  '.terminal-output',
  '.diff-line',
  '.ecos-ai [role="tab"]',
  '.ecos-ai .wave tbody td:not(:last-child)',
]
const protectedTree = protectedSelectors.join(',')
const protectedClasses = new Set(
  protectedSelectors.filter((x) => /^\.[\w-]+$/.test(x)).map((x) => x.slice(1)),
)

interface Original {
  source: string
  translated: string
}

/** Translate presentation slots in place, including teleports. Vue owns the tree. */
export function installDomTranslator(root: Element = document.body) {
  const { locale } = useI18n()
  const originals = new WeakMap<Node, Map<string, Original>>()
  function update(node: Node, key: string, restore: boolean) {
    if (key === 'label' && !(node instanceof HTMLOptGroupElement)) return
    const slots = originals.get(node)
    const prior = slots?.get(key)
    if (restore && !prior) return
    const current = key ? (node as Element).getAttribute(key) : node.nodeValue
    slots?.delete(key)
    if (!current) return
    // A patch between the last observation and switching language wins.
    const source = prior?.translated === current ? prior.source : current
    const element = node instanceof Element ? node : node.parentElement
    const mirrored = Boolean(
      element?.closest('.ecos-ai,.ecos-evidence-fallback,.ecos-error-boundary'),
    )
    const next = restore ? source : translateText(source, locale.value, mirrored)
    if (next !== source) {
      const map = slots ?? new Map<string, Original>()
      map.set(key, { source, translated: next })
      originals.set(node, map)
    }
    if (next === current) return
    if (key) (node as Element).setAttribute(key, next)
    else node.nodeValue = next
  }
  function translateDraftKind(tab: Element) {
    if (
      !tab.matches('.ecos-ai button[role="tab"]') ||
      tab.parentElement?.closest(protectedTree)
    )
      return
    const kind = tab.querySelector(':scope > small')
    if (kind?.textContent === '测试台') visit(kind)
  }

  function visit(node: Node, restore = false) {
    if (node.nodeType === Node.TEXT_NODE) {
      update(node, '', restore)
      return
    }
    if (!(node instanceof Element)) return
    if (!restore && node.matches(protectedTree)) {
      // Draft tabs contain a user filename and a separate, static file-kind
      // label. Translate only that label, leaving the path and attributes alone.
      translateDraftKind(node)
      return
    }
    for (const key of attributes) update(node, key, restore)
    for (const child of node.childNodes) visit(child, restore)
  }
  const observer = new MutationObserver((records) => {
    observer.disconnect()
    try {
      for (const record of records) {
        for (const child of record.removedNodes)
          if (!root.contains(child)) visit(child, true)
        const el =
          record.target instanceof Element ? record.target : record.target.parentElement
        if (!el || !root.contains(el)) continue
        const protectedParent = el.closest(protectedTree)
        const excluded = Boolean(protectedParent)
        // Vue can patch the file kind after inserting the protected filename tab.
        if (
          protectedParent?.matches('.ecos-ai button[role="tab"]') &&
          (record.type !== 'attributes' || record.attributeName === 'role')
        ) {
          translateDraftKind(protectedParent)
          continue
        }
        if (record.attributeName) {
          if (boundaries.includes(record.attributeName)) {
            if (el.parentElement?.closest(protectedTree)) continue
            if (
              record.attributeName === 'class' &&
              excluded ===
                Boolean(
                  record.oldValue
                    ?.split(/\s+/)
                    .some((name) => protectedClasses.has(name)),
                )
            )
              continue
            visit(el, excluded)
          } else if (!excluded) update(el, record.attributeName, false)
        } else if (record.type === 'characterData') {
          if (!excluded) visit(record.target)
        } else
          for (const node of record.addedNodes)
            if (node.parentNode === el) visit(node, excluded)
      }
    } finally {
      observe()
    }
  })
  function observe() {
    observer.observe(root, {
      childList: true,
      characterData: true,
      subtree: true,
      attributeOldValue: true,
      attributeFilter: [...attributes, ...boundaries],
    })
  }
  function clear() {
    for (const record of observer.takeRecords())
      for (const node of record.removedNodes) visit(node, true)
    observer.disconnect()
    visit(root, true)
  }
  return watch(
    locale,
    (_, __, cleanup) => {
      if (!root.closest(protectedTree)) visit(root)
      observe()
      cleanup(clear)
    },
    { immediate: true, flush: 'sync' },
  )
}
