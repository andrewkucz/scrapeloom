# Contributing to ScrapeLoom

Thanks for your interest in ScrapeLoom! Bug reports, fixes, new curated definitions, and documentation improvements are all welcome.

## Before you start

- **Bugs:** open an [issue](https://github.com/andrewkucz/scrapeloom/issues/new/choose) with the smallest definition and input that reproduce the problem.
- **Larger changes** (new source types, new definition keywords, API changes): open an issue first so the design can be discussed before you write code. ScrapeLoom definitions are a public, JSON-serialized format, so additions to it are hard to take back.
- **Security issues:** don't open a public issue. See [SECURITY.md](./SECURITY.md).

## Setup

The repository uses [Vite+](https://viteplus.dev) (`vp`) with pnpm workspaces. Install the `vp` CLI, then:

```bash
git clone https://github.com/andrewkucz/scrapeloom.git
cd scrapeloom
vp install
vp run ready      # check, test, and build every package
```

Node.js 22.18 or later is required.

## Making changes

| Task                              | Command                                                    |
| --------------------------------- | ---------------------------------------------------------- |
| Format, lint, and type-check      | `vp check` (`vp check --fix` to apply fixes)               |
| Run all tests                     | `vp run -r test`                                           |
| Run one package's tests           | `vp test` inside `packages/core` or `packages/definitions` |
| Regenerate the JSON Schema        | `vp run generate:schema` in `packages/core`                |
| Regenerate curated examples       | `vp run update:examples <name>` in `packages/definitions`  |
| Verify the packages as a consumer | `vp run -r verify:package` (after `vp run -r build`)       |

Some conventions to know:

- **Definition types:** after editing `packages/core/src/types/definition.ts`, run `vp run generate:schema`. It also writes `docs/schema/v<format version>/definition.json`, which GitHub Pages serves as the `$schema` URL. A test fails if either drifts from the types. For an incompatible format change, raise `DEFINITION_FORMAT_VERSION` in `src/definition/format.ts` and keep the earlier versions' files.
- **Docs are tested:** JSON code blocks in the docs and READMEs are validated and run by `packages/core/tests/docs.test.ts`, so keep examples complete and correct.
- **Curated definitions** in `packages/definitions` are tested against hand-written fixtures, and each definition's `example` must match its output exactly. After a deliberate change, regenerate with `vp run update:examples <name>` and review the diff.
- **Vendored fixtures** under `tests/fixtures/` must stay byte-identical to their sources; the formatter ignores them.
- A pre-commit hook runs `vp check --fix` on staged files.

See [docs/architecture.md](./docs/architecture.md) for how the engine is organized.

## Pull requests

- Keep each pull request focused on one change, with tests.
- Update the docs when behavior or the definition format changes.
- Make sure `vp check` and `vp run -r test` pass. CI runs them, plus the build and package verification, on Node.js 22 and 24.

## Releases

Maintainers release with `vp run release <patch|minor|major>`, which requires an npm login (`vp pm login`), checks everything, bumps every package (core, definitions, cli) to the same version, tags it, publishes to npm, and pushes. A GitHub Release with generated notes is created from the tag.

## License

By contributing, you agree that your contributions are licensed under the [MIT License](./LICENSE).
