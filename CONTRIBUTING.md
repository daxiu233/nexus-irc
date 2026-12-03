# Contributing to Nexus IRC

## Development setup

```bash
pnpm install
./scripts/dev.sh
```

`scripts/dev.sh` adds the local Rust toolchain to `PATH` before launching Tauri.

## Checks

```bash
./scripts/check.sh
```

This runs TypeScript type checking, frontend tests, the production frontend build,
Rust formatting, `cargo check`, and Rust tests.

## Guidelines

- Keep IRC protocol logic in Rust, never in the WebView.
- Never commit API keys, passwords, tokens, or real chat logs.
- Keep original messages immutable; translations are an additional layer.
- Add a test for protocol, storage, translation, or notification behavior changes.
- Use conventional commit messages (`feat:`, `fix:`, `docs:`, `test:`).

## Reporting security issues

Please do not open a public issue for a security vulnerability. See `SECURITY.md`.
