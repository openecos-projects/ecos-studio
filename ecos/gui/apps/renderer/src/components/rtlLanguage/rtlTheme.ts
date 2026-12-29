import type { editor, languages } from 'monaco-editor/esm/vs/editor/editor.api.js'
import {
  conf,
  language,
} from 'monaco-editor/esm/vs/basic-languages/systemverilog/systemverilog.js'
import { getThemePreset, type ThemePresetId } from '@/styles/themePresets'

// Keep the bundled grammar for literals, escaped identifiers, comments, etc.
// Both languages use its .sv token suffix. These extra rules are lexical hints,
// independent of the symbol index and available before the first compilation.
function rtlGrammar(): languages.IMonarchLanguage {
  const { tokenizer } = language
  return {
    ...language,
    tokenizer: {
      ...tokenizer,
      root: [
        [
          /(\s*)(module|macromodule|interface|package|program|class|primitive|checker)\b/,
          ['', { token: 'keyword.$2', next: '@unit_name' }],
        ],
        [
          /^(\s*)([a-zA-Z_][\w$]*)(?=\s*#\s*\(|\s+[a-zA-Z_][\w$]*\s*\()/,
          [
            '',
            {
              cases: {
                '@keywords': 'keyword.$2',
                '@default': { token: 'rtl.unit', next: '@module_instance' },
              },
            },
          ],
        ],
        ...tokenizer.root,
      ],
      unit_name: [
        { include: '@whitespace' },
        [/(?:automatic|static)\b/, 'keyword.$0'],
        [/@identifier/, 'rtl.unit', '@pop'],
        [/./, '@rematch', '@pop'],
      ],
      identifier_or_keyword: [
        [/\x60[a-zA-Z_][\w$]*/, 'rtl.constant'],
        [/[A-Z][A-Z0-9_]*(?![\w$])/, 'rtl.constant'],
        [/[a-zA-Z_][\w$]*(?=::)/, 'rtl.unit'],
        ...tokenizer.identifier_or_keyword,
      ],
    },
  }
}

export function registerRtlLanguages(api: typeof languages) {
  for (const definition of [
    {
      id: 'systemverilog',
      extensions: ['.sv', '.svh'],
      aliases: ['SV', 'sv', 'SystemVerilog', 'systemverilog'],
    },
    {
      id: 'verilog',
      extensions: ['.v', '.vh'],
      aliases: ['V', 'v', 'Verilog', 'verilog'],
    },
  ]) {
    api.register(definition)
    api.setMonarchTokensProvider(definition.id, rtlGrammar())
    api.setLanguageConfiguration(definition.id, {
      ...conf,
      // Preserve begin/end and module/endmodule matching, but do not let
      // Monaco's nesting decorations paint over their keyword styles.
      colorizedBracketPairs: [
        ['(', ')'],
        ['[', ']'],
        ['{', '}'],
      ],
    })
  }
}

const types = new Set(
  'logic wire reg bit byte int shortint longint integer real shortreal realtime time string signed unsigned enum struct union typedef type var void tri tri0 tri1 triand trior uwire wand wor'.split(
    ' ',
  ),
)
const control = new Set(
  'always always_comb always_ff always_latch initial final if else case casex casez default endcase begin end fork join join_any join_none wait repeat while for foreach forever do return break continue generate endgenerate genvar posedge negedge unique unique0 priority assert assume cover disable'.split(
    ' ',
  ),
)

export function rtlThemeRules(
  preset: ThemePresetId,
  theme: 'light' | 'dark',
): editor.ITokenThemeRule[] {
  const scheme = getThemePreset(preset)
  const palette = scheme.terminalThemes[theme]
  const colors = scheme.monacoColors[theme].colors
  const accent = scheme.primePrimary[theme === 'dark' ? 400 : 800]
  const rules: editor.ITokenThemeRule[] = []
  function add(token: string, color = accent, fontStyle = '') {
    rules.push({ token: token + '.sv', foreground: color.slice(1), fontStyle })
  }
  for (const keyword of language.keywords) {
    // Monarch sanitizes underscores in generated token names (always_ff → always-ff).
    add(
      'keyword.' + keyword.replaceAll('_', '-'),
      types.has(keyword) ? palette.cyan : control.has(keyword) ? palette.magenta : accent,
    )
  }
  add('rtl.unit', palette.cyan, 'bold')
  add('type', palette.cyan)
  add('rtl.constant', palette.red)
  add('keyword', palette.red)
  add('keyword.directive.include', palette.red)
  add('variable.predefined', palette.magenta)
  for (const token of [
    'number',
    'number.hex',
    'number.octal',
    'number.binary',
    'number.float',
  ])
    add(token, palette.yellow)
  for (const token of ['string', 'string.escape', 'string.include.identifier'])
    add(token, palette.green)
  add('comment', colors['editorLineNumber.foreground'], 'italic')
  add('identifier', colors['editor.foreground'])
  return rules
}
