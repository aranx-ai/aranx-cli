# Changelog

All notable changes to this project are listed here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.1.0-beta.3] - 2026-12-08

### Changed

- The README, which is the npm page, explains what Aranx does with the commands for each step, and adds a quick start, recipes, AI agent setup, troubleshooting, a FAQ, and a generated command index. Development notes moved to `CONTRIBUTING.md`.
- The npm description and keywords describe Aranx, and the homepage is aranx.com.
- The release workflow points `latest` at a new prerelease while no stable version exists, so `npm install @aranx/cli` installs the newest beta.

## [0.1.0-beta.2] - 2026-12-08

### Added

- `aranx seo visibility-keywords` lists the Google keywords a website ranks for in positions 1 to 50, with `--position` and `--all`.

## [0.1.0-beta.1] - 2026-12-08

### Changed

- The bundled OpenAPI spec matches docs.aranx.com: `seo backlinks` returns `failed` and `status: failed`, four read commands document their 409 answers, `competitors create` drops `--expected-revision`, and category IDs accept a number or a digit string.
- `aranx login` uses the CLI's client ID metadata document (`https://aranx-ai.github.io/aranx-cli/oauth-client-metadata.json`) as its OAuth client ID, so the consent page names "Aranx CLI". It registers a client (RFC 7591) only when the server does not support these documents or refuses this one. Logins made with a registered client keep it for refresh and logout.

### Fixed

- `aranx api` refuses POST, PATCH, PUT, and DELETE on a read-only login before the request, with exit code 4, like other write commands.
- A dry run on a read-only login says that the API needs write access for a dry run too.
- Help text names CLI commands, flags, and arguments instead of MCP tool names and API parameter names.
- A 403 `key_read_only` answer gives a CLI step (`aranx login` with read and write, or a personal key with write access). Errors no longer show internal operation names.
- Table headers split words: `SCHEDULED DATE`, not `SCHEDULEDDATE`.
- Tables no longer cut every column to 8 characters when the terminal reports no width.
- `whoami` shows the organization name from `/v1/me`, never an ID in its place.
- `aranx logout` also removes the profile from `config.json` when the login was all it held.
- The release workflow publishes a version with a hyphen (such as `0.2.0-beta.1`) with the `beta` dist-tag.
- `--all` works on every paged list. The generator reads the object form of `x-pagination` (cursor and numbered pages, with their field names), so `articles sync-history` and `publishing webhook-deliveries` now take `--all`.

## [0.1.0]

### Added

- Commands for every resource API operation of the Aranx API (`/v1/me` and `/v1/websites/...`), generated from the OpenAPI spec.
- `aranx login` with OAuth (authorization code with PKCE on a 127.0.0.1 loopback) or a personal key from stdin. `ARANX_API_KEY` for CI.
- `aranx logout`, `aranx whoami`, `aranx auth status`, `aranx websites use`, `aranx api`, and `aranx completion`.
- Tables in a terminal, JSON when piped, NDJSON with `--all`.
- Idempotency keys on writes, `--if-match`, confirmation for dangerous operations, and permission checks before writes.
- Retries for 429 and 503 with `Retry-After`, and for network errors on safe requests.
