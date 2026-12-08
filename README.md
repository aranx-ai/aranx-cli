# aranx

A command-line client for the [Aranx](https://aranx.com) API. It reads and changes your websites, keywords, articles, and settings from a terminal or a script.

The commands are generated from the [Aranx OpenAPI spec](https://docs.aranx.com/openapi.json), so each API operation has a command with typed flags and help text.

## Install

```sh
npm install --global @aranx/cli
aranx --help
```

To run it without a global install:

```sh
npx @aranx/cli --help
```

It needs Node.js 20 or later.

## Log in

### In the browser (OAuth)

```sh
aranx login
```

The CLI opens your browser at the Aranx consent page and waits for the answer on `127.0.0.1`. It prints the URL too. Use `--no-browser` to only print it, for example over SSH with a forwarded port.

- `aranx login --read-only` asks for read access only.
- Access tokens last one hour. The CLI refreshes them on its own.
- A login ends 90 days after you approve it. Run `aranx login` again then.

### With a personal key

Create a key on the API keys page of the Aranx app, then pipe it in:

```sh
aranx login --with-token < key.txt
```

Keys start with `aranx_user_`. The CLI reads the key from stdin only, never from an argument, so it does not land in your shell history.

### CI and servers

Set `ARANX_API_KEY`. It wins over any stored login:

```sh
ARANX_API_KEY=... aranx keywords list --website example.com
```

The Aranx server has no device flow, so a machine without a browser needs a personal key.

### Check and log out

```sh
aranx whoami        # user, organization, credential, websites
aranx auth status   # where the credential comes from, its access, and when it expires
aranx logout        # revokes the OAuth grant and deletes the profile's login
```

`aranx logout` deletes the credentials file of the profile. It also removes the profile from `config.json` when the login was all it held. A default website keeps the profile.

No command prints a token, including `--debug`.

## Choose a website

Most commands act on one website. The CLI picks it in this order:

1. `--website <id|url|name>`
2. the profile default, set with `aranx websites use <id|url|name>`
3. `ARANX_WEBSITE`
4. your only website, if you have exactly one

```sh
aranx websites list
aranx websites use example.com
```

## Examples

List the planned keywords of the default website:

```sh
aranx keywords list --status planned
```

Export every keyword as one JSON object per line:

```sh
aranx keywords list --all --json > keywords.ndjson
```

Plan a keyword for a given day:

```sh
aranx keywords create --keyword "trail running shoes" --scheduled-date 2027-01-15
```

Download an article as Markdown:

```sh
aranx articles get 3f0c... --format markdown > post.md
```

Edit the article and save it only if nobody changed it since you read it. The `etag` field of `articles get` is the value for `--if-match`:

```sh
aranx articles get 3f0c... --json | jq -r .etag
aranx articles update 3f0c... --content @post.md --content-format markdown --if-match '"a1b2c3"'
```

Pause the publishing schedule:

```sh
aranx schedule update --paused
```

Delete a keyword from a script (deletes ask for confirmation in a terminal):

```sh
aranx keywords delete 7d2e... --yes
```

Call any API path with your credentials. `{websiteId}` becomes the selected website:

```sh
aranx api GET '/v1/websites/{websiteId}/seo/visibility' -q range=90
```

The full list of commands and flags is in [docs/commands.md](docs/commands.md). Every command also has `--help`.

## Output

- In a terminal, lists print as tables and single records as key/value lines.
- When stdout is a pipe or a file, or with `--json`, the CLI prints the API's JSON.
- `--all` follows every page. With `--json` or a pipe it prints one item per line (NDJSON).
- `articles get --format markdown` or `--format html` prints the article body only.
- Errors go to stderr with the API's `code`, `title`, `detail`, `hint`, and request ID. With `--json` they print as JSON.
- `NO_COLOR` and `--no-color` turn off color.

## Writes

- Each write sends an `Idempotency-Key`. The CLI makes a new UUID for each command and sends the same key on retries, so a retried write runs once. Set your own with `--idempotency-key`.
- Commands that take `If-Match` have an `--if-match` flag. When the API answers 428, read the resource first and pass its ETag. A 412 means the resource changed since you read it.
- Deletes and other dangerous operations ask for confirmation in a terminal. Without a terminal they need `--yes`.
- When your credential is read-only, or your role on the website cannot write, the CLI stops before it calls the API. `--help` marks these commands with "needs write access". The same check covers `aranx api` with POST, PATCH, PUT, or DELETE, and dry runs: a dry run writes nothing, but the API still needs write access for it.
- The CLI retries 429 and 503 answers that carry `Retry-After` (up to 3 tries, waits of 60 seconds at most), and network errors on requests that are safe to repeat.

## Exit codes

| Code | Meaning                                                         |
| ---- | --------------------------------------------------------------- |
| 0    | Success                                                         |
| 1    | Other error (server error, network error, cancelled)            |
| 2    | Usage error or invalid input (400, 422)                         |
| 3    | Not logged in, or the login ended (401)                         |
| 4    | Permission denied (403, or a write with a read-only credential) |
| 5    | Not found (404)                                                 |
| 6    | Conflict or precondition failed (409, 412, 428)                 |
| 7    | Rate limit or daily budget reached (429)                        |
| 8    | Subscription required (402)                                     |

## Configuration

| Variable                | Use                                                                  |
| ----------------------- | -------------------------------------------------------------------- |
| `ARANX_API_KEY`         | Personal key. Wins over stored credentials.                          |
| `ARANX_API_URL`         | API base URL. Default `https://api.aranx.com`. Same as `--api-url`.  |
| `ARANX_PROFILE`         | Profile name. Default `default`. Same as `--profile`.                |
| `ARANX_WEBSITE`         | Website ID, URL, or name, after the profile default.                 |
| `ARANX_CONFIG_DIR`      | Config directory.                                                    |
| `ARANX_OAUTH_CLIENT_ID` | An https client ID metadata document URL, in place of the CLI's own. |
| `NO_COLOR`              | Turns off color.                                                     |

Files live in `$XDG_CONFIG_HOME/aranx`, or `~/.config/aranx` when `XDG_CONFIG_HOME` is not set (`%APPDATA%\aranx` on Windows):

| File                         | Content                                                         |
| ---------------------------- | --------------------------------------------------------------- |
| `config.json`                | Per profile: API URL and default website                        |
| `credentials/<profile>.json` | The personal key or the OAuth tokens of a profile               |
| `oauth-clients.json`         | The OAuth client the CLI registered, per server (fallback only) |
| `cache/me-<profile>.json`    | The last `/v1/me` answer, kept for one minute                   |

The directories have mode 0700 and the files 0600. Credentials are stored in these files, not in the OS keychain.

Profiles keep separate logins and settings. For example, to use the development API:

```sh
aranx login --profile dev --api-url https://api.dev.aranx.com
aranx keywords list --profile dev
```

## Development

```sh
pnpm install
pnpm dev keywords --help       # run from source
pnpm test
pnpm typecheck
pnpm lint
pnpm build                     # writes dist/aranx.js
```

Development needs Node.js 22.18 or later. The built CLI runs on Node.js 20.

### Generated files

`pnpm generate` reads the spec and writes three committed files:

- `spec/openapi.json`: the spec with only the operations that have `x-access` (the resource API under `/v1/me` and `/v1/websites`)
- `src/generated/schema.d.ts`: TypeScript types, from `openapi-typescript`
- `src/generated/commands.ts`: the command table

```sh
pnpm generate                        # from https://docs.aranx.com/openapi.json
pnpm generate --spec ../openapi.json # from a file or another URL
pnpm run docs                        # rewrites docs/commands.md
```

The spec descriptions are written for MCP tools. The generator rewrites them for the help text: a tool name such as `update_keyword` becomes `aranx keywords update`, and `Pass keywordId` becomes `Pass <keyword-id>`. The rules are in `scripts/generator/text.ts`.

CI checks that the generated files match the committed spec.

### Dependencies

The published package has no runtime dependencies. It uses Node's `fetch`, `crypto`, and `http` modules. The build bundles everything into one file.

Development dependencies:

| Package              | Why                                                                   |
| -------------------- | --------------------------------------------------------------------- |
| `typescript`         | Type checking                                                         |
| `tsup`               | Bundles the CLI into one ESM file with the `#!/usr/bin/env node` line |
| `tsx`                | Runs the generator and the CLI from source                            |
| `openapi-typescript` | Generates types from the spec                                         |
| `vitest`             | Tests                                                                 |
| `@biomejs/biome`     | Lint and format                                                       |
| `@types/node`        | Node types                                                            |

### How new API routes reach the CLI

1. The API publishes a new operation with `x-access` in `https://docs.aranx.com/openapi.json`.
2. The `spec-sync` workflow runs every day. It runs `pnpm generate` and `pnpm run docs`, and opens or updates the issue "The API spec changed" when anything changed, and closes it once the bundled spec matches again.
3. Check the new names in `docs/commands.md`. The group comes from the tag ("Website keywords" becomes `keywords`), and the action from the path and method (`list`, `get`, `create`, `update`, `delete`, or a subresource such as `rename`). To rename a command, add an entry to `src/overrides.ts`. When two operations get the same name, the generator stops and names both.
4. Run the same two commands locally, open a pull request with the regenerated files, merge it, then release a new version.

### Release

Set the version in `package.json` and `CHANGELOG.md`, commit, and push a tag `v<version>`. The release workflow tests, builds, publishes to npm with provenance, and creates a GitHub release. A version with a hyphen, such as `0.2.0-beta.1`, goes to the `beta` dist-tag and a GitHub prerelease. While no stable version exists, the workflow also points `latest` at the newest prerelease, so `npm install @aranx/cli` gets it. Other versions go to `latest`.

## License

MIT
