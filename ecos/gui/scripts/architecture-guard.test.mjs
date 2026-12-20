import { createRequire } from 'node:module'
import { posix as path, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'
import { guiRoot, readWorkspaceFile, workspaceFiles } from './workspace-files.mjs'

// Resolve Vue through its owning workspace. TypeScript is publicly hoisted.
const requireRenderer = createRequire(
  new URL('../apps/renderer/package.json', import.meta.url),
)
const { parse: parseVue } = requireRenderer('vue/compiler-sfc')

const layers = new Map([
  ['packages/error-core', 0],
  ['packages/error-ui', 1],
  ['packages/shared', 1],
  ['packages/ai-core', 1],
  ['packages/ai-ui', 2],
  ['apps/desktop-electron', 3],
  ['apps/renderer', 3],
  // Common app configuration and fixtures may depend on packages, never app internals.
  ['apps', 3],
])
const workspaces = new Map()
for (const root of layers.keys()) {
  if (root === 'apps') continue
  const { name } = JSON.parse(readWorkspaceFile(`${root}/package.json`))
  workspaces.set(name, root)
}

function owner(file) {
  const [group, name] = file.split('/')
  const root = `${group}/${name}`
  if (layers.has(root)) return root
  if (group === 'apps') return 'apps'
  if (group === 'packages') throw new Error(`Unclassified workspace in ${file}`)
}

function resolveImport(file, specifier) {
  const [id] = specifier.replaceAll('\\', '/').split(/[?#]/)
  if (id === 'electron' || id.startsWith('electron/')) return 'electron'
  if (
    id.startsWith('.') ||
    id.startsWith('file:') ||
    id.startsWith(guiRoot.replaceAll('\\', '/'))
  ) {
    const target = id.startsWith('file:')
      ? fileURLToPath(id)
      : resolve(guiRoot, path.dirname(file), id)
    return owner(relative(guiRoot, target).replaceAll('\\', '/'))
  }
  if (id.startsWith('@/')) return owner(path.join('apps/renderer/src', id.slice(2)))
  const name = id.split('/').slice(0, 2).join('/')
  const root = workspaces.get(name)
  if (root) return owner(path.join(root, id.slice(name.length)))
  return owner(path.normalize(id.replace(/^\//, '')))
}

function scriptImports(file, text) {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest)
  const imports = []
  function visit(node) {
    let specifier
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      specifier = node.moduleSpecifier
    } else if (ts.isExternalModuleReference(node)) {
      specifier = node.expression
    } else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) {
      specifier = node.argument.literal
    } else if (
      ts.isCallExpression(node) &&
      (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(node.expression) && node.expression.text === 'require'))
    ) {
      specifier = node.arguments[0]
    }
    if (specifier && ts.isStringLiteralLike(specifier)) imports.push(specifier.text)
    ts.forEachChild(node, visit)
  }
  visit(source)
  return imports
}

function staticImports(file, text) {
  if (!file.endsWith('.vue')) return scriptImports(file, text)
  const { descriptor, errors } = parseVue(text, { filename: file })
  if (errors.length) throw new Error(`${file}: ${errors.join('\n')}`)
  return [descriptor.script, descriptor.scriptSetup]
    .filter(Boolean)
    .flatMap((block) =>
      block.src
        ? [block.src]
        : scriptImports(`${file}.${block.lang ?? 'js'}`, block.content),
    )
}

// Tarjan's strongly connected components. Intra-workspace imports never create edges.
function findCycles(graph) {
  const indices = new Map()
  const low = new Map()
  const stack = []
  const active = new Set()
  const cycles = []
  function visit(root) {
    indices.set(root, indices.size)
    low.set(root, indices.get(root))
    stack.push(root)
    active.add(root)
    for (const next of graph.get(root)) {
      if (!indices.has(next)) {
        visit(next)
        low.set(root, Math.min(low.get(root), low.get(next)))
      } else if (active.has(next)) {
        low.set(root, Math.min(low.get(root), indices.get(next)))
      }
    }
    if (low.get(root) !== indices.get(root)) return
    const component = []
    let member
    do {
      member = stack.pop()
      active.delete(member)
      component.push(member)
    } while (member !== root)
    if (component.length > 1) cycles.push(component.sort())
  }
  for (const root of graph.keys()) {
    if (!indices.has(root)) visit(root)
  }
  return cycles
}

function analyze(files, read = readWorkspaceFile) {
  const graph = new Map([...layers.keys()].map((root) => [root, new Set()]))
  const violations = []
  let imports = 0
  let crossImports = 0
  for (const file of files) {
    const from = owner(file)
    for (const specifier of staticImports(file, read(file))) {
      imports++
      const to = resolveImport(file, specifier)
      if (!to || to === from) continue
      if (to === 'electron') {
        if (from === 'apps/desktop-electron') continue
      } else {
        graph.get(from).add(to)
        crossImports++
        if (layers.get(to) <= layers.get(from) && !to.startsWith('apps/')) continue
      }
      violations.push(`${file} imports ${specifier} (${from} -> ${to})`)
    }
  }
  const edges = [...graph.values()].reduce((count, targets) => count + targets.size, 0)
  const packageEdges = [...graph]
    .filter(([root]) => root.startsWith('packages/'))
    .reduce((count, [, targets]) => count + targets.size, 0)
  return {
    violations,
    cycles: findCycles(graph),
    imports,
    crossImports,
    edges,
    packageEdges,
  }
}

describe('GUI workspace architecture', () => {
  it('keeps imports within layers and process boundaries with no cycles', () => {
    const manifests = workspaceFiles.filter((file) =>
      /^(apps|packages)\/[^/]+\/package\.json$/.test(file),
    )
    expect(manifests.map(path.dirname)).toEqual([...workspaces.values()].sort())
    const files = workspaceFiles.filter((file) => /\.(?:[cm]?[jt]sx?|vue)$/.test(file))
    expect(new Set(files.map(owner))).toEqual(new Set(layers.keys()))
    const result = analyze(files)
    console.info(
      `GUI architecture: ${files.length} files, ${result.imports} static imports, ` +
        `${result.crossImports} cross-boundary imports, ${result.edges} distinct edges, ` +
        `${result.packageEdges} package edges, ${result.violations.length} violations, ` +
        `${result.cycles.length} cycles`,
    )
    expect(result).toMatchObject({ violations: [], cycles: [] })
  }, 30_000)

  it.each([
    [
      'packages/shared/src/bad.ts',
      "export * from '../../../apps/renderer/src/view'",
      'apps/renderer',
    ],
    [
      'packages/ai-ui/src/bad.vue',
      '<script setup lang="ts">import type { X } from "@ecos-studio/desktop-electron/api"</script>',
      'apps/desktop-electron',
    ],
    ['packages/error-core/src/bad.ts', "import '@ecos/ai-core'", 'packages/ai-core'],
    [
      'packages/ai-core/src/bad.ts',
      "type Bad = import('@ecos/ai-ui').Component",
      'packages/ai-ui',
    ],
    [
      'apps/renderer/src/bad.vue',
      '<script>import "../../desktop-electron/electron/main"</script>',
      'apps/desktop-electron',
    ],
    [
      'apps/renderer/src/bad.vue',
      '<script src="@ecos-studio/desktop-electron/preload.ts"></script>',
      'apps/desktop-electron',
    ],
    ['apps/renderer/src/bad.ts', "import { ipcRenderer } from 'electron'", 'electron'],
    ['apps/renderer/src/bad.js', "import('electron')", 'electron'],
    ['apps/renderer/src/bad.cjs', "require('electron/renderer')", 'electron'],
    [
      'apps/desktop-electron/e2e/bad.ts',
      "import '@ecos-studio/renderer/src/view'",
      'apps/renderer',
    ],
  ])('rejects %s importing %s', (file, source, target) => {
    expect(analyze([file], () => source).violations).toEqual([
      expect.stringContaining(`-> ${target})`),
    ])
  })

  it('allows local aliases, lower layers and Electron in the desktop process', () => {
    const files = {
      'apps/renderer/src/view.ts': `
        import '@/components/Panel.vue'
        import { inspectClockConstraint } from '@ecos-studio/shared'
        // import 'electron'
        const example = "require('../../desktop-electron/main')"
      `,
      'apps/desktop-electron/electron/main.ts': "import { app } from 'electron'",
    }
    expect(analyze(Object.keys(files), (file) => files[file])).toMatchObject({
      violations: [],
      cycles: [],
      imports: 3,
      edges: 1,
    })
  })

  it('detects a two-package cycle even when both edges are within L1', () => {
    const files = {
      'packages/shared/src/a.ts': "import type { B } from '@ecos/ai-core/ppa'",
      'packages/ai-core/src/b.ts': "export { A } from '../../shared/src/a'",
    }
    const result = analyze(Object.keys(files), (file) => files[file])
    expect(result.violations).toEqual([])
    expect(result.cycles).toEqual([['packages/ai-core', 'packages/shared']])
  })
})
