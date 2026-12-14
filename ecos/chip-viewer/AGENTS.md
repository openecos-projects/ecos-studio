# ECOS Chip Viewer

These instructions apply to `ecos/chip-viewer/` and supplement the parent
instruction files.

## Architecture

- Geometry format, reading, indexing, display policy, and rendering are separate
  crates so lower layers do not depend on the GUI application.
- The native viewer runs outside Electron and is launched through the desktop
  Chip Viewer service.
- The probe CLI exercises the same format and database layers without starting
  the GUI.

## Development Workflow

- Run `cargo fmt --all` after making Rust changes.
- While iterating, run the affected package or test with
  `cargo test -p <package> [<test-name>]`.
- Before publishing, run:

```bash
bash ecos/scripts/chip-viewer-native-wrapper.sh --build-only
cd ecos/chip-viewer
cargo fmt --all -- --check
cargo test --workspace --locked
```

- Build the packaged native viewer after changing startup, rendering, native
  resources, or packaging integration:

```bash
bash ecos/scripts/chip-viewer-native-wrapper.sh --build-only
```

Run the wrapper from the Studio root. It fetches the exact commit in
`ecos/chip-viewer/ecc-tools.rev` from a sibling ecc-tools repository when
available, otherwise from upstream. Set `ECC_TOOLS_REPOSITORY` for an
offline repository. For source development, set both `ECCDB_SOURCE_DIR`
and `ECCDB_BUILD_DIR` to a matching source and build pair. Do not update
the ECC submodule to change the viewer's native dependency.

- Keep the workspace building on Linux, macOS, and Windows unless a change is
  explicitly platform-specific.

## Rust Conventions

- Inline variables in `format!` arguments when possible.
- Collapse nested `if` statements and prefer method references over redundant
  closures.
- Prefer exhaustive `match` statements when the variants are known.
- Avoid boolean or ambiguous `Option` parameters when an enum, named method, or
  newtype makes the call site clearer.
- Keep modules private by default and expose only the crate API required by
  consumers.
- Add documentation to new traits describing their role and implementation
  expectations.

## When Changing Geometry Contracts

- Treat `chipgeom-format` as the source of shared record and schema definitions.
- Check `chipgeom-reader`, `chip-view-backend`, the probe CLI, and native viewer
  consumers together.
- Update focused fixtures and compatibility tests with any intentional format
  change.

## When Changing Native Integration

- Check `ecos/gui/apps/desktop-electron/electron/services/chipViewerService.ts`
  and `ecos/scripts/chip-viewer-native-wrapper.sh`.
- Verify both the Rust workspace and the Electron-side launch tests.

## Review Guidelines

- Do not add substantial new behavior to
  `apps/chip-viewer-native/src/app.rs`; add a focused module and move related
  tests and documentation with the implementation.
- Apply the same rule to existing large `lib.rs` and rendering modules: extend
  them only for small changes that belong to their current responsibility.
- Treat geometry schemas, persisted edit records, CLI arguments and output, and
  the Electron launch contract as compatibility surfaces.
- For reader, index, query, or rendering hot paths, review allocations,
  full-dataset copies, and loss of memory-mapped or spatially bounded behavior.
- Prefer assertions on complete values or records instead of checking fields
  individually when practical.

## Dependencies And Generated Files

- Use Cargo and commit the corresponding `Cargo.lock` update.
- Do not hand-edit `target/` or packaged binary outputs.

## Long-running ECCDB backend migration

Start with the model/session handoff in the [ECCDB extraction plan](../../../ecc-tools/src/database/eccdb/doc/ChipViewer_CXX_Backend_Extraction_Plan.zh-CN.md). Compare both current working trees, including untracked native backend sources, with the latest daily and the feature row. Read the relevant audit, architecture contract, UML flow and use case. Continue from the first uncovered production call site. As the work advances, revise those same documents and record the next concrete gap.

On resuming a migration task, read the current feature row in the ECCDB extraction plan, the relevant domain audit, and the latest daily record. Check the production call site before choosing the next change. Update the plan when the source or user changes an assumption. After a usable feature lands, record its implementation, GUI wiring, verification results, and remaining work in the plan and daily.

Implement the agreed scope continuously through the normal product entry points. Move directly to the next work item. During implementation, use incremental builds and focused checks when they resolve a concrete code issue. After the whole agreed scope is wired, run the integrated acceptance suite.

For GUI acceptance, launch the real application on a headless display such as Xvfb, send real mouse and keyboard events, and capture the initial, resulting, and asynchronously settled states. Open the key screenshots with an image viewer and visually inspect the expected geometry, overlays, selection, and panels. Record observations, traces, timings, peak RSS, and artifact paths in the daily. Fix failures and replay the affected interactions. Perform the agreed old/new Release performance comparison in this acceptance phase.

Assign each sub-agent a feature ID and audit entry. The assignee reads that entry and the latest daily before editing, checks related entries when assumptions change, and updates the owned entry with code, evidence, and remaining gaps. Designate one writer per shared document and merge other agents’ findings by feature ID. The lead reconciles the plan and daily with the actual working tree.

Completion requires full audited feature coverage through the normal new viewer, native design access through CXX and ECCDB, and zero legacy ChipViewDb usage across all production paths including background jobs and fallbacks. Record call-site and runtime evidence. Complete the integrated headless visual checks, bug fixes and paired old/new Release performance report on the final build.
