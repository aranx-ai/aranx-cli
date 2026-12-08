# Contributing

Open an issue before a large change so we can agree on the approach.

## Setup

```sh
pnpm install
pnpm dev keywords --help       # run from source
pnpm test
```

You need Node.js 22.18 or later and pnpm 10. The built CLI runs on Node.js 20.

## Before you open a pull request

```sh
pnpm typecheck
pnpm lint
pnpm test
pnpm build                     # writes dist/aranx.js
```

- Do not edit `spec/openapi.json`, `src/generated/`, `docs/commands.md`, or the command index in `README.md` (between `<!-- commands:start -->` and `<!-- commands:end -->`) by hand. Run `pnpm generate` and `pnpm run docs`.
- To rename a generated command, add an entry to `src/overrides.ts`.
- Add a test for each behavior you change.
- Never commit a key or a token, and never print one in output or in `--debug` logs.
- Write documentation in plain American English.

## Generated files

`pnpm generate` reads the spec and writes three committed files:

- `spec/openapi.json`: the spec with only the operations that have `x-access` (the resource API under `/v1/me` and `/v1/websites`)
- `src/generated/schema.d.ts`: TypeScript types, from `openapi-typescript`
- `src/generated/commands.ts`: the command table

`pnpm run docs` writes `docs/commands.md` and the command index in `README.md`. The README is the npm page, where relative links do not resolve, so the index links to `docs/commands.md` on GitHub.

```sh
pnpm generate                        # from https://docs.aranx.com/openapi.json
pnpm generate --spec ../openapi.json # from a file or another URL
pnpm run docs                        # rewrites docs/commands.md and the README index
```

The spec descriptions are written for MCP tools. The generator rewrites them for the help text: a tool name such as `update_keyword` becomes `aranx keywords update`, and `Pass keywordId` becomes `Pass <keyword-id>`. The rules are in `scripts/generator/text.ts`.

CI checks that the generated files match the committed spec.

## How new API routes reach the CLI

1. The API publishes a new operation with `x-access` in `https://docs.aranx.com/openapi.json`.
2. The `spec-sync` workflow runs every day. It runs `pnpm generate` and `pnpm run docs`, and opens or updates the issue "The API spec changed" when anything changed, and closes it once the bundled spec matches again.
3. Check the new names in `docs/commands.md`. The group comes from the tag ("Website keywords" becomes `keywords`), and the action from the path and method (`list`, `get`, `create`, `update`, `delete`, or a subresource such as `rename`). To rename a command, add an entry to `src/overrides.ts`. When two operations get the same name, the generator stops and names both.
4. Run the same two commands locally, open a pull request with the regenerated files, merge it, then release a new version.

## Dependencies

The published package has no runtime dependencies. It uses Node's `fetch`, `crypto`, and `http` modules. The build bundles everything into one file.

| Package              | Why                                                                   |
| -------------------- | --------------------------------------------------------------------- |
| `typescript`         | Type checking                                                         |
| `tsup`               | Bundles the CLI into one ESM file with the `#!/usr/bin/env node` line |
| `tsx`                | Runs the generator and the CLI from source                            |
| `openapi-typescript` | Generates types from the spec                                         |
| `vitest`             | Tests                                                                 |
| `@biomejs/biome`     | Lint and format                                                       |
| `@types/node`        | Node types                                                            |

## Release

Set the version in `package.json` and `CHANGELOG.md`, commit, and push a tag `v<version>`. The release workflow tests, builds, publishes to npm with provenance, and creates a GitHub release. A version with a hyphen, such as `0.2.0-beta.1`, goes to the `beta` dist-tag and a GitHub prerelease. While no stable version exists, the workflow also points `latest` at the newest prerelease, so `npm install @aranx/cli` gets it. Other versions go to `latest`.

The npm page shows the README of the published version. A README change reaches npm with the next release.

## Security problems

Do not open a public issue. Use "Report a vulnerability" on the Security tab of the GitHub repository.
