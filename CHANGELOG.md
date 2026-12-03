# Changelog

All notable changes to this project are listed here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.1.0]

### Added

- Commands for every resource API operation of the Aranx API (`/v1/me` and `/v1/websites/...`), generated from the OpenAPI spec.
- `aranx login` with OAuth (authorization code with PKCE on a 127.0.0.1 loopback) or a personal key from stdin. `ARANX_API_KEY` for CI.
- `aranx logout`, `aranx whoami`, `aranx auth status`, `aranx websites use`, `aranx api`, and `aranx completion`.
- Tables in a terminal, JSON when piped, NDJSON with `--all`.
- Idempotency keys on writes, `--if-match`, confirmation for dangerous operations, and permission checks before writes.
- Retries for 429 and 503 with `Retry-After`, and for network errors on safe requests.
