#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/.."
export PATH="$HOME/.rustup/toolchains/stable-aarch64-apple-darwin/bin:/opt/homebrew/bin:$PATH"

TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT

DB_PATH="$TMP_DIR/schema.db"
for migration in src-tauri/migrations/*.sql; do
  sqlite3 "$DB_PATH" < "$migration"
done

OFFLINE_DIR="$PWD/src-tauri/.sqlx"
rm -rf "$OFFLINE_DIR"
mkdir -p "$OFFLINE_DIR"

(
  cd src-tauri
  DATABASE_URL="sqlite://$DB_PATH" SQLX_OFFLINE_DIR="$OFFLINE_DIR" cargo check --all-targets
)

(
  cd src-tauri
  unset DATABASE_URL
  SQLX_OFFLINE=true cargo check --all-targets
)
