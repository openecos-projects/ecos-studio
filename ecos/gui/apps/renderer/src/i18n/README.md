# Studio renderer localization

The status bar selects `en` or `zh-CN`. An empty or inaccessible
`ecos-studio-locale` preference starts in English. The language selector
keeps both language names visible.

## Adding copy

Use `useI18n().t` with the same ordered keys and placeholders in `en.ts` and
`zh-CN.ts`. Existing component label tables can also keep an English and
Chinese pair. For literal UI copy, call `ui('Select RTL files')` or
`ui('已用 {0} 秒', seconds)` inside a template, computed value or formatter.
Pass variable data as separate arguments. Use `formatLocale()` when
formatting display numbers and dates.

## Shared EDA kit

`shared/` is the read-only public export from ECC Web. Studio builds and
tests against this local copy. Update the kit through the upstream
`scripts/export-eda-i18n.mjs` exporter and keep its manifest with the files.
Do not edit or format exported files by hand.

`messages.ts` loads the shared English and Chinese catalogs through
`shared/index.ts`. The same translations cover the renderer and mirrored
AI and error components. Add desktop-only copy and intentional overrides
to `english.json` (Chinese source) or `chinese.json` (English source).
For example, the desktop command “Open” means “打开”. Identical shared
entries belong only in `shared/en.json` or `shared/zh.json`.
`shared/glossary.json` takes precedence in both directions.

Keep the 17 active names in `EDA_FLOW_STEPS`, the historical names in
`LEGACY_EDA_FLOW_STEPS`, and the Floorplan label in English
in both locales. Use `stepTitleFor` for display and keep persisted IDs,
route aliases and tool names unchanged. Translate explanatory text as
usual. The step is “Antenna” in both locales, while the check is
“Antenna check” / “天线检查”. Use “Tuning Advisor” / “调参建议” and
“Project Tuning” / “项目调优” for their respective features.

## DOM fallback and data boundaries

`main.ts` observes the document body, including teleports and mirrored kit
components. Only text nodes and the placeholder, title, aria-label and alt
attributes participate. The observer remembers each source in a WeakMap
and restores the latest source when the language changes or a node leaves.
English lookup resolves known templates, sentences and clauses up to five
levels deep. If any Han characters remain, the whole source is preserved.
Use `runtimeText(message)` for application-generated notices embedded in a
larger label. Keep explicit `ui()` arguments opaque for names and user input.
Chinese template matching outside the kits accepts numeric values only.

Mark user content, identifiers and path containers with `data-user-content`
or `translate="no"`, even if the value looks like a known command. See
`dom.ts` for the editor, terminal, log and other protected selectors.
The observer cannot infer the origin of an unmarked word like “Save”.
Keep messages in editors and arbitrary tool output outside translation.
Never write translated values back to the model or the file system.

## Verification

Run these commands from `ecos/gui`.

```sh
node scripts/audit-studio-i18n.mjs
pnpm --filter @ecos-studio/renderer exec vitest run src/i18n
pnpm run check
pnpm run build
```

The audit parses production TypeScript and Vue templates in the renderer,
ai-ui and error-ui. It also checks runtime messages in Electron, shared
contracts and selected AI producers. This includes joined strings and
provider error-code pairs. Developer logs and model-only instructions are
excluded. The audit checks unpaired Han literals, English template text,
UI attributes, literal helper calls and common English caption fields.
It checks ordered message keys, placeholder parity, English copy, parameter
card fallbacks and violation terminology. Technical units, code examples,
tests, explicitly paired branches and the language selector are excluded
from the missing-copy counts. Both the audit and the renderer alignment test verify the
exported file list, each file's SHA-256 and the aggregate hash in
`shared/.eda-i18n-sync.json`. They require no sibling checkout. To check
the export against an available upstream checkout, run the following
from `ecos/gui`.

```sh
node ../../../ecc_web/scripts/export-eda-i18n.mjs --target "$PWD/apps/renderer/src/i18n/shared" --check
```

A clean audit covers the recognized static copy. Exercise new dynamic
states in a mounted view and switch twice to check full text, accessibility
attributes, event handlers, retained form state and protected content.
