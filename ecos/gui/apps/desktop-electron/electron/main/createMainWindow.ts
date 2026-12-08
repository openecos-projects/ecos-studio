import { BrowserWindow, shell } from 'electron'
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

function resolvePreloadPath(): string {
  const candidates = [
    '../preload/index.cjs',
    '../preload/index.js',
    '../preload/index.mjs',
  ]

  for (const relativePath of candidates) {
    const absolutePath = fileURLToPath(new URL(relativePath, import.meta.url))
    if (existsSync(absolutePath)) {
      return absolutePath
    }
  }

  return fileURLToPath(new URL('../preload/index.cjs', import.meta.url))
}

const preloadPath = resolvePreloadPath()
const rendererIndexPath = fileURLToPath(
  new URL('../renderer/index.html', import.meta.url),
)
const FORWARD_RENDERER_CONSOLE = process.env.ECOS_FORWARD_RENDERER_CONSOLE === '1'

function shouldOpenDevTools(): boolean {
  return process.env.ECOS_ELECTRON_OPEN_DEVTOOLS === '1'
}

function logRendererConsoleMessage(message: string): void {
  try {
    console.log(message)
  } catch {
    // Ignore stdout/stderr write failures in GUI environments. Renderer logs are
    // helpful during debugging, but should never crash the main process.
  }
}

function logRendererExternalError(error: unknown): void {
  console.warn('Could not open external link', error)
}

export interface CreateMainWindowOptions {
  initialRoute?: string
  openWorkspacePath?: string
}

function resolveHashRoute(initialRoute = '/', openWorkspacePath?: string): string {
  const trimmed = initialRoute.trim() || '/'
  const withLeadingSlash = trimmed.startsWith('/') ? trimmed : `/${trimmed}`
  if (!openWorkspacePath?.trim()) {
    return `#${withLeadingSlash}`
  }
  const params = new URLSearchParams({
    openWorkspace: openWorkspacePath.trim(),
  })
  const [pathname, existingQuery = ''] = withLeadingSlash.split('?')
  const merged = new URLSearchParams(existingQuery)
  for (const [key, value] of params.entries()) {
    merged.set(key, value)
  }
  const query = merged.toString()
  return query ? `#${pathname}?${query}` : `#${pathname}`
}

export async function createMainWindow(
  options: CreateMainWindowOptions = {},
): Promise<BrowserWindow> {
  const mainWindow = new BrowserWindow({
    width: 1440,
    height: 960,
    minWidth: 1024,
    minHeight: 720,
    autoHideMenuBar: true,
    frame: false,
    // GTK's Wayland shadows move native resize handles outside our visible border.
    // Set this at construction; changing it later does not remove that decoration.
    hasShadow: process.platform !== 'linux',
    // Opaque window by default: transparent frameless windows drop 1px borders
    // under remote/software compositors (e.g. WSL + VNC). The shell no longer
    // relies on native transparent corners for rounded chrome.
    transparent: false,
    backgroundColor: '#14161A',
    webPreferences: {
      preload: preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
    },
  })
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    const target = URL.parse(url)
    if (target && ['http:', 'https:'].includes(target.protocol)) {
      void shell.openExternal(target.href).catch(logRendererExternalError)
    }
    return { action: 'deny' }
  })
  if (FORWARD_RENDERER_CONSOLE) {
    mainWindow.webContents.on('console-message', (details) => {
      const levelName = details.level === 'warning' ? 'warn' : details.level
      const source = details.sourceId || 'renderer'
      logRendererConsoleMessage(
        `[renderer:${levelName}] ${source}:${details.lineNumber} ${details.message}`,
      )
    })
  }

  const hashRoute = resolveHashRoute(options.initialRoute, options.openWorkspacePath)
  const rendererUrl = process.env.ELECTRON_RENDERER_URL

  if (rendererUrl) {
    const url = new URL(rendererUrl)
    url.hash = hashRoute.slice(1)
    await mainWindow.loadURL(url.toString())
  } else {
    await mainWindow.loadFile(rendererIndexPath, { hash: hashRoute.slice(1) })
  }

  // Maximizing before the initial load can leave Wayland windows unable to restore.
  mainWindow.maximize()
  if (shouldOpenDevTools()) {
    mainWindow.webContents.openDevTools({ mode: 'detach' })
  }
  return mainWindow
}
