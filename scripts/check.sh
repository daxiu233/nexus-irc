#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/.."
export PATH="$HOME/.rustup/toolchains/stable-aarch64-apple-darwin/bin:$PATH"

pnpm typecheck
pnpm test
pnpm build

(
  cd src-tauri
  cargo fmt --check
  SQLX_OFFLINE=true cargo check
  SQLX_OFFLINE=true cargo clippy --all-targets -- -D warnings
  SQLX_OFFLINE=true cargo test
)
