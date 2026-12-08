# Aranx CLI

[![npm](https://img.shields.io/npm/v/@aranx/cli?label=npm)](https://www.npmjs.com/package/@aranx/cli)
[![Node.js](https://img.shields.io/node/v/@aranx/cli)](https://nodejs.org)
[![CI](https://github.com/aranx-ai/aranx-cli/actions/workflows/ci.yml/badge.svg)](https://github.com/aranx-ai/aranx-cli/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](https://github.com/aranx-ai/aranx-cli/blob/main/LICENSE)

Turn Google and AI search into paying customers, from your terminal.

[Aranx](https://aranx.com) is an AI SEO and GEO agency that works 24/7. It learns your business, plans what to rank for, writes and publishes the articles, and shows what Google, ChatGPT, Perplexity, Claude, and Gemini send back. This is the official CLI: every part of Aranx as a command you can run in a terminal, a script, CI, or an AI agent.

```sh
npm install --global @aranx/cli
aranx login
aranx dashboard get
```

More than 700 businesses publish with Aranx. Together they have published 320,000+ articles and earned 8,500+ AI citations and 35,000+ backlinks (all-time totals across Aranx websites).

## What Aranx does

| Step                          | What Aranx does                                                                                                                                                                            | In the CLI                                                                        |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------- |
| Learns your business          | Reads your website and your competitors. Keeps your brand, products, customers, and pricing in Business Memory, and researches each competitor's search footprint and gaps.                | `business-memory get`, `competitors list`                                         |
| Plans what to rank for        | For each publishing day, picks a keyword from your business memory, your customers' pain points, the keywords your competitors rank for, trending topics, and the pages you already have.  | `keywords list`, `ideas list`, `ideas search`                                     |
| Writes articles built to rank | Reads the top Google results and People Also Ask, researches sources, and writes in your voice in any of 46 languages, with images and links to up to six related pages from your sitemap. | `articles get`, `articles update`, `content-settings writing`                     |
| Publishes on your schedule    | Publishes on the days you pick to WordPress, Shopify, Webflow, Wix, or any site through its API. Edits made in those four CMSs sync back to Aranx.                                         | `schedule update`, `articles publish`, `publishing connection`                    |
| Shows what works              | Google clicks and impressions, visits from ChatGPT, Perplexity, Claude, Gemini, and Copilot, the keywords you rank for, and backlinks checked every week.                                  | `seo visibility`, `seo ai-visibility`, `seo visibility-keywords`, `seo backlinks` |

Every operation of the [Aranx API](https://docs.aranx.com/api-reference/introduction) is an `aranx` command with typed flags and `--help`. Start with a 3-day trial at [aranx.com](https://aranx.com).

## Contents

- [What Aranx does](#what-aranx-does)
- [Why the CLI](#why-the-cli)
- [Quick start](#quick-start)
- [What you can do](#what-you-can-do)
- [Recipes](#recipes)
- [Use Aranx from an AI agent](#use-aranx-from-an-ai-agent)
- [Log in](#log-in)
- [Choose a website](#choose-a-website)
- [Output](#output)
- [Writes](#writes)
- [Exit codes](#exit-codes)
- [Configuration](#configuration)
- [All commands](#all-commands)
- [Troubleshooting](#troubleshooting)
- [FAQ](#faq)

## Why the CLI

- **The whole API.** The commands come from the Aranx OpenAPI spec. A daily job compares the published spec with the CLI and opens an issue when an API operation has no command yet.
- **No key to paste.** `aranx login` signs in through the browser with OAuth. You choose read only or read and write, and all websites or some. No command prints a token, `--debug` included.
- **Built for scripts.** JSON when piped, NDJSON with `--all`, and one [exit code](#exit-codes) per kind of error.
- **Safe writes.** Each write sends an idempotency key, so a retry never runs twice. Edits can require the ETag you read. Deletes ask before they run.
- **One file, no dependencies.** The package is one bundled file with no runtime dependencies. It runs on Node.js 20 or later on macOS, Linux, and Windows, and npm publishes it with provenance.

## Quick start

1. Create an Aranx account at [aranx.com](https://aranx.com) and add your website. The Launch plan starts with a 3-day trial. You add a card, and Aranx charges nothing during the trial.
2. Install the CLI and log in:

   ```sh
   npm install --global @aranx/cli
   aranx login
   ```

3. Pick the website you work on, then look at what is planned:

   ```sh
   aranx websites list
   aranx websites use example.com
   aranx dashboard get
   ```

To run it without a global install, use `npx @aranx/cli <command>`.

## What you can do

| Task                                                                | Command                                                               |
| ------------------------------------------------------------------- | --------------------------------------------------------------------- |
| Get a status report: latest articles, next keywords, CMS connection | `aranx dashboard get`                                                 |
| See the content plan                                                | `aranx keywords list --status planned`                                |
| Plan an article for a day                                           | `aranx keywords create --keyword "..." --scheduled-date 2027-01-15`   |
| Find ideas your competitors rank for (free)                         | `aranx ideas list --max-difficulty 30`                                |
| Search new ideas with live Google data                              | `aranx ideas search --seed "trail running"`                           |
| Read an article as Markdown or HTML                                 | `aranx articles get <id> --format markdown`                           |
| Edit an article, only if nobody changed it                          | `aranx articles update <id> --content @post.md --if-match '"..."'`    |
| Publish an article to your CMS                                      | `aranx articles publish <id> --status publish`                        |
| Change the publishing days, or pause                                | `aranx schedule update --publication-days 1,3,5`                      |
| List the Google keywords you rank for                               | `aranx seo visibility-keywords --position top10`                      |
| Read Search Console clicks and queries                              | `aranx seo search-console`                                            |
| See visits from ChatGPT, Claude, and other AI apps                  | `aranx seo ai-visibility`                                             |
| List live and lost backlinks                                        | `aranx seo backlinks --state lost`                                    |
| Read what Aranx knows about your business                           | `aranx business-memory get`                                           |
| Call any API path                                                   | `aranx api GET '/v1/websites/{websiteId}/seo/visibility' -q range=90` |

`ideas search` is paid and allows 50 searches per website per day.

## Recipes

Export every keyword as one JSON object per line:

```sh
aranx keywords list --all --json > keywords.ndjson
```

Save the keywords you rank for in the top 10 as CSV:

```sh
aranx seo visibility-keywords --position top10 --all --json \
  | jq -r '[.keyword, .position, .searchVolume, .url] | @csv' > rankings.csv
```

Edit an article and save it only if nobody changed it since you read it. The `etag` field of `articles get` is the value for `--if-match`:

```sh
aranx articles get 3f0c... --format markdown > post.md
etag=$(aranx articles get 3f0c... --json | jq -r .etag)
aranx articles update 3f0c... --content @post.md --content-format markdown --if-match "$etag"
```

Pause publishing during a site migration, then resume:

```sh
aranx schedule update --paused
aranx schedule update --no-paused
```

Delete a keyword from a script. In a terminal, deletes ask for confirmation:

```sh
aranx keywords delete 7d2e... --yes
```

Copy the articles changed in the last day into a Git repository, from GitHub Actions. Create a personal key on the [API keys page](https://app.aranx.com/accounts/api-keys) and store it as the secret `ARANX_API_KEY`:

```yaml
name: Sync Aranx articles
on:
  schedule:
    - cron: "0 6 * * *"
jobs:
  sync:
    runs-on: ubuntu-latest
    env:
      ARANX_API_KEY: ${{ secrets.ARANX_API_KEY }}
      ARANX_WEBSITE: example.com
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 22
      - run: npm install --global @aranx/cli
      - run: |
          mkdir -p content
          since=$(date -u -d '1 day ago' +%Y-%m-%dT%H:%M:%SZ)
          aranx articles list --updated-since "$since" --all --json \
            | jq -r .id \
            | while read -r id; do
                aranx articles get "$id" --format markdown > "content/$id.md"
              done
```

## Use Aranx from an AI agent

Agents can use Aranx in two ways.

**The CLI.** Claude Code, Codex, Cursor, and other agents with a shell can run `aranx` directly. `aranx <group> --help` lists the actions and flags, `--json` gives machine-readable output, and the [exit code](#exit-codes) names the kind of error. Log the agent in with `aranx login --read-only` when it only needs to read.

**The hosted MCP server.** Aranx runs an MCP server at `https://api.aranx.com/api/mcp` with the same operations as the CLI. You install nothing: the client connects to the URL and you sign in with OAuth. On the consent page you choose read only or read and write, and all websites or some.

```sh
# Claude Code
claude mcp add --transport http aranx https://api.aranx.com/api/mcp

# Codex: add to ~/.codex/config.toml, then run `codex mcp login aranx`
# [mcp_servers.aranx]
# url = "https://api.aranx.com/api/mcp"
```

Cursor and other clients take the URL in their `mcp.json`:

```json
{
  "mcpServers": {
    "aranx": { "url": "https://api.aranx.com/api/mcp" }
  }
}
```

The [Aranx plugin](https://github.com/aranx-ai/aranx-plugins) adds the `aranx` skill, which tells the agent to check its permissions first, run a dry run before it plans a keyword, read an article before it edits it, and ask you before it publishes or deletes. In Claude Code:

```text
/plugin marketplace add aranx-ai/aranx-plugins
/plugin install aranx@aranx
```

Setup for ChatGPT, Claude.ai, Grok, and Muse Code is in [Connect an AI agent](https://docs.aranx.com/api-reference/v1/connect-an-ai-agent).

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

Create a key on the [API keys page](https://app.aranx.com/accounts/api-keys), then pipe it in:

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

## Choose a website

Most commands act on one website. The CLI picks it in this order:

1. `--website <id|url|name>`
2. the profile default, set with `aranx websites use <id|url|name>`
3. `ARANX_WEBSITE`
4. your only website, if you have exactly one

## Output

- In a terminal, lists print as tables and single records as key/value lines.
- When stdout is a pipe or a file, or with `--json`, the CLI prints the API's JSON.
- `--all` follows every page. With `--json` or a pipe it prints one item per line (NDJSON).
- `articles get --format markdown` or `--format html` prints the article body only.
- Errors go to stderr with the API's `code`, `title`, `detail`, `hint`, and request ID. With `--json` they print as JSON.
- `NO_COLOR` and `--no-color` turn off color.
- `aranx completion bash|zsh|fish` prints a shell completion script.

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

Profiles keep separate logins and settings, for example one per organization or one for the development API:

```sh
aranx login --profile dev --api-url https://api.dev.aranx.com
aranx keywords list --profile dev
```

## All commands

Built-in commands: `login`, `logout`, `whoami`, `auth status`, `websites use`, `api`, and `completion`.

<!-- commands:start -->
93 API commands in 19 groups, generated from Aranx Public API 1.0.0. Each name links to its flags in the [command reference](https://github.com/aranx-ai/aranx-cli/blob/main/docs/commands.md).

- `account`: [get](https://github.com/aranx-ai/aranx-cli/blob/main/docs/commands.md#aranx-account-get)
- `articles`: [list](https://github.com/aranx-ai/aranx-cli/blob/main/docs/commands.md#aranx-articles-list), [get](https://github.com/aranx-ai/aranx-cli/blob/main/docs/commands.md#aranx-articles-get), [update](https://github.com/aranx-ai/aranx-cli/blob/main/docs/commands.md#aranx-articles-update), [delete](https://github.com/aranx-ai/aranx-cli/blob/main/docs/commands.md#aranx-articles-delete), [cms-version](https://github.com/aranx-ai/aranx-cli/blob/main/docs/commands.md#aranx-articles-cms-version), [draft](https://github.com/aranx-ai/aranx-cli/blob/main/docs/commands.md#aranx-articles-draft), [publish](https://github.com/aranx-ai/aranx-cli/blob/main/docs/commands.md#aranx-articles-publish), [publish-status](https://github.com/aranx-ai/aranx-cli/blob/main/docs/commands.md#aranx-articles-publish-status), [push](https://github.com/aranx-ai/aranx-cli/blob/main/docs/commands.md#aranx-articles-push), [reschedule](https://github.com/aranx-ai/aranx-cli/blob/main/docs/commands.md#aranx-articles-reschedule), [restore](https://github.com/aranx-ai/aranx-cli/blob/main/docs/commands.md#aranx-articles-restore), [schedule](https://github.com/aranx-ai/aranx-cli/blob/main/docs/commands.md#aranx-articles-schedule), [seo-analysis](https://github.com/aranx-ai/aranx-cli/blob/main/docs/commands.md#aranx-articles-seo-analysis), [sync-check](https://github.com/aranx-ai/aranx-cli/blob/main/docs/commands.md#aranx-articles-sync-check), [sync-history](https://github.com/aranx-ai/aranx-cli/blob/main/docs/commands.md#aranx-articles-sync-history), [sync-history-restore](https://github.com/aranx-ai/aranx-cli/blob/main/docs/commands.md#aranx-articles-sync-history-restore), [sync-keep-cms](https://github.com/aranx-ai/aranx-cli/blob/main/docs/commands.md#aranx-articles-sync-keep-cms), [sync-mark-checked](https://github.com/aranx-ai/aranx-cli/blob/main/docs/commands.md#aranx-articles-sync-mark-checked), [sync-pause](https://github.com/aranx-ai/aranx-cli/blob/main/docs/commands.md#aranx-articles-sync-pause), [sync-snapshot](https://github.com/aranx-ai/aranx-cli/blob/main/docs/commands.md#aranx-articles-sync-snapshot), [sync-use-aranx](https://github.com/aranx-ai/aranx-cli/blob/main/docs/commands.md#aranx-articles-sync-use-aranx), [unpublish](https://github.com/aranx-ai/aranx-cli/blob/main/docs/commands.md#aranx-articles-unpublish), [unschedule](https://github.com/aranx-ai/aranx-cli/blob/main/docs/commands.md#aranx-articles-unschedule), [update-categories](https://github.com/aranx-ai/aranx-cli/blob/main/docs/commands.md#aranx-articles-update-categories), [webhook](https://github.com/aranx-ai/aranx-cli/blob/main/docs/commands.md#aranx-articles-webhook)
- `business-memory`: [get](https://github.com/aranx-ai/aranx-cli/blob/main/docs/commands.md#aranx-business-memory-get), [update](https://github.com/aranx-ai/aranx-cli/blob/main/docs/commands.md#aranx-business-memory-update), [add-customer](https://github.com/aranx-ai/aranx-cli/blob/main/docs/commands.md#aranx-business-memory-add-customer), [edit-lock](https://github.com/aranx-ai/aranx-cli/blob/main/docs/commands.md#aranx-business-memory-edit-lock), [history](https://github.com/aranx-ai/aranx-cli/blob/main/docs/commands.md#aranx-business-memory-history), [keep-edits](https://github.com/aranx-ai/aranx-cli/blob/main/docs/commands.md#aranx-business-memory-keep-edits), [remove-customer](https://github.com/aranx-ai/aranx-cli/blob/main/docs/commands.md#aranx-business-memory-remove-customer), [research](https://github.com/aranx-ai/aranx-cli/blob/main/docs/commands.md#aranx-business-memory-research), [research-retry](https://github.com/aranx-ai/aranx-cli/blob/main/docs/commands.md#aranx-business-memory-research-retry), [reset-field](https://github.com/aranx-ai/aranx-cli/blob/main/docs/commands.md#aranx-business-memory-reset-field), [update-basics](https://github.com/aranx-ai/aranx-cli/blob/main/docs/commands.md#aranx-business-memory-update-basics), [update-customer](https://github.com/aranx-ai/aranx-cli/blob/main/docs/commands.md#aranx-business-memory-update-customer)
- `catalog`: [get](https://github.com/aranx-ai/aranx-cli/blob/main/docs/commands.md#aranx-catalog-get)
- `categories`: [list](https://github.com/aranx-ai/aranx-cli/blob/main/docs/commands.md#aranx-categories-list), [create](https://github.com/aranx-ai/aranx-cli/blob/main/docs/commands.md#aranx-categories-create), [update](https://github.com/aranx-ai/aranx-cli/blob/main/docs/commands.md#aranx-categories-update)
- `collections`: [list](https://github.com/aranx-ai/aranx-cli/blob/main/docs/commands.md#aranx-collections-list)
- `competitors`: [list](https://github.com/aranx-ai/aranx-cli/blob/main/docs/commands.md#aranx-competitors-list), [get](https://github.com/aranx-ai/aranx-cli/blob/main/docs/commands.md#aranx-competitors-get), [create](https://github.com/aranx-ai/aranx-cli/blob/main/docs/commands.md#aranx-competitors-create), [update](https://github.com/aranx-ai/aranx-cli/blob/main/docs/commands.md#aranx-competitors-update), [delete](https://github.com/aranx-ai/aranx-cli/blob/main/docs/commands.md#aranx-competitors-delete), [research-history](https://github.com/aranx-ai/aranx-cli/blob/main/docs/commands.md#aranx-competitors-research-history), [research-keep-edits](https://github.com/aranx-ai/aranx-cli/blob/main/docs/commands.md#aranx-competitors-research-keep-edits), [research-restore](https://github.com/aranx-ai/aranx-cli/blob/main/docs/commands.md#aranx-competitors-research-restore), [update-research](https://github.com/aranx-ai/aranx-cli/blob/main/docs/commands.md#aranx-competitors-update-research)
- `content-settings`: [images](https://github.com/aranx-ai/aranx-cli/blob/main/docs/commands.md#aranx-content-settings-images), [structure](https://github.com/aranx-ai/aranx-cli/blob/main/docs/commands.md#aranx-content-settings-structure), [writing](https://github.com/aranx-ai/aranx-cli/blob/main/docs/commands.md#aranx-content-settings-writing)
- `dashboard`: [get](https://github.com/aranx-ai/aranx-cli/blob/main/docs/commands.md#aranx-dashboard-get)
- `formats`: [list](https://github.com/aranx-ai/aranx-cli/blob/main/docs/commands.md#aranx-formats-list), [update](https://github.com/aranx-ai/aranx-cli/blob/main/docs/commands.md#aranx-formats-update)
- `ideas`: [list](https://github.com/aranx-ai/aranx-cli/blob/main/docs/commands.md#aranx-ideas-list), [search](https://github.com/aranx-ai/aranx-cli/blob/main/docs/commands.md#aranx-ideas-search)
- `keywords`: [list](https://github.com/aranx-ai/aranx-cli/blob/main/docs/commands.md#aranx-keywords-list), [get](https://github.com/aranx-ai/aranx-cli/blob/main/docs/commands.md#aranx-keywords-get), [create](https://github.com/aranx-ai/aranx-cli/blob/main/docs/commands.md#aranx-keywords-create), [update](https://github.com/aranx-ai/aranx-cli/blob/main/docs/commands.md#aranx-keywords-update), [delete](https://github.com/aranx-ai/aranx-cli/blob/main/docs/commands.md#aranx-keywords-delete), [rename](https://github.com/aranx-ai/aranx-cli/blob/main/docs/commands.md#aranx-keywords-rename)
- `members`: [list](https://github.com/aranx-ai/aranx-cli/blob/main/docs/commands.md#aranx-members-list)
- `organization`: [get](https://github.com/aranx-ai/aranx-cli/blob/main/docs/commands.md#aranx-organization-get), [admins](https://github.com/aranx-ai/aranx-cli/blob/main/docs/commands.md#aranx-organization-admins), [subscriptions](https://github.com/aranx-ai/aranx-cli/blob/main/docs/commands.md#aranx-organization-subscriptions)
- `products`: [list](https://github.com/aranx-ai/aranx-cli/blob/main/docs/commands.md#aranx-products-list), [get](https://github.com/aranx-ai/aranx-cli/blob/main/docs/commands.md#aranx-products-get)
- `publishing`: [connection](https://github.com/aranx-ai/aranx-cli/blob/main/docs/commands.md#aranx-publishing-connection), [connection-test](https://github.com/aranx-ai/aranx-cli/blob/main/docs/commands.md#aranx-publishing-connection-test), [indexnow](https://github.com/aranx-ai/aranx-cli/blob/main/docs/commands.md#aranx-publishing-indexnow), [publish-local](https://github.com/aranx-ai/aranx-cli/blob/main/docs/commands.md#aranx-publishing-publish-local), [update-method](https://github.com/aranx-ai/aranx-cli/blob/main/docs/commands.md#aranx-publishing-update-method), [webhook](https://github.com/aranx-ai/aranx-cli/blob/main/docs/commands.md#aranx-publishing-webhook), [webhook-attempts](https://github.com/aranx-ai/aranx-cli/blob/main/docs/commands.md#aranx-publishing-webhook-attempts), [webhook-deliveries](https://github.com/aranx-ai/aranx-cli/blob/main/docs/commands.md#aranx-publishing-webhook-deliveries), [webhook-deliveries-resend](https://github.com/aranx-ai/aranx-cli/blob/main/docs/commands.md#aranx-publishing-webhook-deliveries-resend), [webhook-test](https://github.com/aranx-ai/aranx-cli/blob/main/docs/commands.md#aranx-publishing-webhook-test)
- `schedule`: [get](https://github.com/aranx-ai/aranx-cli/blob/main/docs/commands.md#aranx-schedule-get), [update](https://github.com/aranx-ai/aranx-cli/blob/main/docs/commands.md#aranx-schedule-update)
- `seo`: [ai-visibility](https://github.com/aranx-ai/aranx-cli/blob/main/docs/commands.md#aranx-seo-ai-visibility), [backlinks](https://github.com/aranx-ai/aranx-cli/blob/main/docs/commands.md#aranx-seo-backlinks), [bing-webmaster](https://github.com/aranx-ai/aranx-cli/blob/main/docs/commands.md#aranx-seo-bing-webmaster), [search-console](https://github.com/aranx-ai/aranx-cli/blob/main/docs/commands.md#aranx-seo-search-console), [visibility](https://github.com/aranx-ai/aranx-cli/blob/main/docs/commands.md#aranx-seo-visibility), [visibility-keywords](https://github.com/aranx-ai/aranx-cli/blob/main/docs/commands.md#aranx-seo-visibility-keywords)
- `websites`: [list](https://github.com/aranx-ai/aranx-cli/blob/main/docs/commands.md#aranx-websites-list), [get](https://github.com/aranx-ai/aranx-cli/blob/main/docs/commands.md#aranx-websites-get), [update](https://github.com/aranx-ai/aranx-cli/blob/main/docs/commands.md#aranx-websites-update)
<!-- commands:end -->

## Troubleshooting

- **`aranx: command not found` after a global install.** The npm global folder is not in your `PATH`. Run `npm prefix --global` and add its `bin` folder (the folder itself on Windows) to `PATH`, or use `npx @aranx/cli`.
- **The browser does not open, or you work over SSH.** Run `aranx login --no-browser`, forward the port it prints, and open the URL on your own machine. On a server, use a personal key in `ARANX_API_KEY`.
- **Exit code 3 on a command that worked before.** The login ended after 90 days, or you revoked it in the app. Run `aranx login` again.
- **Exit code 4 on a write.** The login is read-only, or your role on the website cannot write. Run `aranx login` and choose read and write, or ask a website admin for access.
- **Exit code 8.** The operation needs an active subscription. Open billing in the [Aranx app](https://app.aranx.com).
- **"This command needs a website."** You have more than one website and no default. Run `aranx websites use <id|url|name>` once.
- **You want to see the requests.** Add `--debug`. It prints each request and its timing to stderr, with tokens redacted.

## FAQ

### What is Aranx?

Aranx is an AI SEO and GEO agency. GEO (generative engine optimization) means getting your business recommended in AI answers, as SEO does for Google results. Aranx researches what your customers search for, writes articles in your brand's voice, links them to your pages and products, publishes them on the days you choose, and reports the traffic from Google and AI apps. See [aranx.com](https://aranx.com).

### Is the CLI free?

The CLI is free and MIT-licensed. It calls the Aranx API, which needs an Aranx account with a subscription. New accounts start with a 3-day trial.

### Which CMS platforms does Aranx publish to?

WordPress, Shopify, Webflow, Wix, and EmDash. Sites built with React, Next.js, Vue, Nuxt, Astro, SvelteKit, or anything else receive articles through signed webhooks and the [connection API](https://docs.aranx.com/api-reference/build-with-ai).

### Does Aranx have an MCP server?

Yes. It is hosted at `https://api.aranx.com/api/mcp` and signs in with OAuth. See [Use Aranx from an AI agent](#use-aranx-from-an-ai-agent).

### Does the CLI collect usage data?

No. The CLI sends requests only to the Aranx API URL of the profile (`https://api.aranx.com` by default).

### Where can I see what changed?

In the [changelog](https://github.com/aranx-ai/aranx-cli/blob/main/CHANGELOG.md). The CLI is in beta: command names follow the API and can change before 1.0.

## Links

- [Aranx](https://aranx.com)
- [API documentation](https://docs.aranx.com/api-reference/introduction)
- [Command reference](https://github.com/aranx-ai/aranx-cli/blob/main/docs/commands.md)
- [Changelog](https://github.com/aranx-ai/aranx-cli/blob/main/CHANGELOG.md)
- [Issues](https://github.com/aranx-ai/aranx-cli/issues)
- [Contributing](https://github.com/aranx-ai/aranx-cli/blob/main/CONTRIBUTING.md)

## License

MIT
