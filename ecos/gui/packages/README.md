# GUI workspace packages

- `@ecos-studio/shared` (`shared/`) defines IPC channels, desktop API contracts,
  events, and types shared by Electron and the renderer.
- `@ecos/ai-core` (`ai-core/`) defines AI contracts, diagnostics, and tuning logic.
- `@ecos/ai-ui` (`ai-ui/`) provides Vue components for AI proposals and workflows.
- `@ecos/error-core` (`error-core/`) defines error envelopes, diagnostics, and validation.
- `@ecos/error-ui` (`error-ui/`) provides Vue error boundaries and diagnostic cards.

The four `@ecos/` packages are mirrored kits. Do not patch them locally or bump
their versions with Studio. Sync each kit from upstream with its manifest
([AI](.ai-kit-sync.json) or [error](.error-kit-sync.json)).
[kit-ownership.test.mjs](../scripts/kit-ownership.test.mjs) checks the package
versions, file lists, and SHA-256 hashes.
