# Contributing

Open an issue before a large change so we can agree on the approach.

## Setup

```sh
pnpm install
pnpm test
```

You need Node.js 22.18 or later and pnpm 10.

## Before you open a pull request

```sh
pnpm typecheck
pnpm lint
pnpm test
pnpm build
```

- Do not edit `spec/openapi.json`, `src/generated/`, or `docs/commands.md` by hand. Run `pnpm generate` and `pnpm run docs`.
- To rename a generated command, add an entry to `src/overrides.ts`.
- Add a test for each behavior you change.
- Never commit a key or a token, and never print one in output or in `--debug` logs.
- Write documentation in plain American English.

## Security problems

Do not open a public issue. Use "Report a vulnerability" on the Security tab of the GitHub repository.
