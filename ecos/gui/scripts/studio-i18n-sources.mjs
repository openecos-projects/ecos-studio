import { createRequire } from 'node:module'
import { globSync, readFileSync } from 'node:fs'
const require = createRequire(new URL('../apps/renderer/package.json', import.meta.url))
const ts = require('typescript')
const { parse } = require('vue/compiler-sfc')
export const normalize = (value) => value.trim().replace(/\s+/g, ' ')
export const han = /\p{Script=Han}/u
export function scan(file, emit) {
  const source = readFileSync(file, 'utf8')
  function script(text, offset, context = 'script') {
    const sf = ts.createSourceFile(file + '.ts', text, ts.ScriptTarget.Latest, true)
    function walk(n) {
      if (
        ts.isCallExpression(n) &&
        n.arguments.length >= 2 &&
        (/^(label|bi|copy|l|tr|translate|text|pick|localized|localize|choose|b|L|msg|lang)$/.test(
          n.expression.getText(sf),
        ) ||
          (n.expression.getText(sf) === 't' &&
            n.arguments.length === 2 &&
            han.test(n.arguments[1].getText(sf))) ||
          (file.endsWith('/preRunChecks.ts') && n.expression.getText(sf) === 'add'))
      )
        return
      if (
        ts.isVariableDeclaration(n) &&
        file.endsWith('/storageI18n.ts') &&
        n.name.getText(sf) === 'zh'
      )
        return
      if (ts.isStringLiteralLike(n) || ts.isTemplateExpression(n)) {
        const value = ts.isTemplateExpression(n)
          ? n.head.text +
            n.templateSpans.map((s, i) => '{' + i + '}' + s.literal.text).join('')
          : n.text
        const p = n.parent
        const paired =
          (ts.isArrayLiteralExpression(p) &&
            p.elements.length === 2 &&
            !file.startsWith('packages/') &&
            p.elements.every(ts.isStringLiteralLike) &&
            han.test(p.elements[1].text) &&
            !han.test(p.elements[0].text)) ||
          (ts.isConditionalExpression(p) &&
            /locale|^zh$|isChinese|isZh|\.zh\b|=== 'zh'/.test(p.condition.getText(sf)))
        if (!paired && !ts.isLiteralTypeNode(p)) {
          const field = ts.isPropertyAssignment(p) ? p.name.getText(sf) : ''
          emit(
            normalize(value),
            context,
            offset + n.getStart(sf),
            offset + n.end,
            field,
            n,
          )
        }
      }
      ts.forEachChild(n, walk)
    }
    walk(sf)
  }
  if (!file.endsWith('.vue')) return script(source, 0)
  const { descriptor, errors } = parse(source, { filename: file })
  if (errors.length) throw errors[0]
  for (const block of [descriptor.scriptSetup, descriptor.script])
    if (block) script(block.content, block.loc.start.offset)
  function visit(n) {
    const loc = n.loc
    if (n.type === 2) emit(normalize(n.content), 'text', loc.start.offset, loc.end.offset)
    if (n.type === 5) script(n.content.content, n.content.loc.start.offset, 'expression')
    for (const p of n.props ?? []) {
      if (
        p.type === 6 &&
        p.value &&
        /^(title|placeholder|aria-label|alt|label|header|description|summary|message|emptyMessage|emptyFilterMessage)$/.test(
          p.name,
        )
      )
        emit(
          normalize(p.value.content),
          'attribute',
          p.loc.start.offset,
          p.loc.end.offset,
          p.name,
        )
      if (p.type === 7 && p.exp && p.name !== 'for')
        script(
          p.exp.content,
          p.exp.loc.start.offset,
          p.name === 'bind' &&
            /^(title|placeholder|aria-label|alt|label|header|description|summary|message)$/.test(
              p.arg?.content,
            )
            ? 'bound'
            : 'directive',
        )
    }
    for (const child of n.children ?? []) visit(child)
  }
  if (descriptor.template?.ast) visit(descriptor.template.ast)
}
export const files = globSync(
  '{apps/renderer,packages/ai-ui,packages/error-ui}/src/**/*.{vue,ts}',
)
  .filter(
    (f) =>
      !/(?:\.(test|spec|d)\.ts|\/__tests__\/|\/fixtures\/|\/i18n\/(en|zh-CN)\.ts)/.test(
        f,
      ),
  )
  .sort()
