// The bundled Monarch definition ships as JavaScript without declarations.
declare module 'monaco-editor/esm/vs/basic-languages/systemverilog/systemverilog.js' {
  import type { languages } from 'monaco-editor/esm/vs/editor/editor.api.js'
  export const conf: languages.LanguageConfiguration
  export const language: languages.IMonarchLanguage & { keywords: string[] }
}
