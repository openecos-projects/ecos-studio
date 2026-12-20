import { writeDiagnosticText } from './writeDiagnosticText'

// Keep recovery independent of the router, Vue and lazy-loaded UI components.
export function installRendererRecovery(reload = () => window.location.reload()) {
  const banner = document.createElement('aside')
  banner.className = 'renderer-recovery'
  banner.setAttribute('role', 'alert')
  const message = document.createElement('span')
  const copy = document.createElement('button')
  const retry = document.createElement('button')
  const dismiss = document.createElement('button')
  copy.type = retry.type = dismiss.type = 'button'
  retry.textContent = '重新加载 / Reload'
  dismiss.textContent = '关闭 / Dismiss'
  retry.onclick = reload
  dismiss.onclick = () => banner.remove()
  banner.append(message, retry, dismiss, copy)

  function show(chunk: boolean) {
    if (banner.isConnected && !chunk) return
    // Only export the fixed category and time. Rejection reasons, routes and
    // stacks can contain project data even after credential redaction.
    const report = [
      'ECOS Studio',
      chunk ? 'CHUNK_LOAD_FAILED' : 'APP_ERROR',
      new Date().toISOString(),
    ].join(' · ')
    copy.textContent = '复制诊断 / Copy'
    copy.onclick = async () => {
      try {
        await writeDiagnosticText(report)
        copy.textContent = '已复制 / Copied'
      } catch {
        copy.textContent = '复制失败 / Failed'
      }
    }
    message.textContent = chunk
      ? '页面资源加载失败，请保存工作后重新加载。 / Page failed to load. Save your work before reloading.'
      : '操作失败，请重试。若页面无响应，请重新加载。 / Operation failed. Retry or reload if the page is unresponsive.'
    document.body.append(banner)
  }
  function onPreload(event: Event) {
    event.preventDefault()
    show(true)
  }
  function onRejection(event: PromiseRejectionEvent) {
    event.preventDefault()
    show(false)
  }
  window.addEventListener('vite:preloadError', onPreload)
  window.addEventListener('unhandledrejection', onRejection)
  return {
    show,
    dispose() {
      window.removeEventListener('vite:preloadError', onPreload)
      window.removeEventListener('unhandledrejection', onRejection)
      banner.remove()
    },
  }
}
