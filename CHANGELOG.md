# Changelog

## [Unreleased]

- Unified the left navigation into a Chrome vertical-tabs style sidebar with expandable collapsible network groups, deterministic channel monograms, a `52px` collapsed icon rail, `⌘\` / `⌘B` / Command Palette toggling, and cross-window settings sync.

## 0.1.0

- Initial native macOS Tauri 2 application shell.
- Real IRC connection with TLS, CAP/SASL, multi-server supervision, reconnect, and member tracking.
- SQLite message history, FTS5 search foundation, and Keychain-backed credentials.
- Bilingual message UI with six translation provider adapters.
- Provider-aware translation setup with optional model discovery for OpenAI, OpenAI Compatible, and Ollama.
- Unified user-facing Chinese copy across onboarding, settings, and provider dialogs while retaining protocol and product names.
- SOCKS5 and HTTP CONNECT proxy support with per-network assignment.
- Editable global shortcuts with conflict detection and reset.
- Settings opens in a separate native WebviewWindow.
- Workspace import, unread jump, and drag reordering for channels/DMs.
- Long IRC messages are segmented on the wire and merged in the UI.
- Traditional IRC onboarding now captures Nickname, alternate nick, Username/Ident, Real Name, server password, SASL PLAIN/EXTERNAL, NickServ, auto-join channels, encoding, proxy, and a live connection test.
- IRC connections support UTF-8, ISO-8859-1/Windows-1252, GBK, Shift_JIS, EUC-KR, and Big5 wire encodings.
- Light, dark, and system themes; command palette; onboarding; settings.
- Native notification service for mentions and direct messages, with Dock unread badge.
- GitHub Actions CI and unsigned `.app` bundling.
- Opt-in auto-translation defaults, backend `allowCloudTranslation` enforcement, origin-scoped provider secret handling, and proxy preservation on workspace re-import.
- Fixed `/me` CTCP ACTION segmentation/echo deduplication, pre-flight wire-encoding checks, ISUPPORT `CHANMODES` parsing, strict SASL enforcement, and stable-connection reconnect backoff reset.
- Keyed FTS5 triggers on `messages.rowid`, added lightweight conversation lookup on the auto-translation path, bounded per-conversation in-memory message history, lazy-loaded browser demo data out of the desktop bundle, and enforced zero `clippy` warnings in CI.
- Automated Rust-to-TypeScript IPC binding generation (`ts-rs` with typed `ProxyKind` and Webview event payloads), converted static SQLite queries to compile-time verified `sqlx` macros backed by `src-tauri/.sqlx` offline metadata, enabled release panic unwinding with task-level `catch_unwind` isolation, replaced unchecked string byte slices, and enforced `deny(clippy::unwrap_used)` on non-test Rust code.
- Improved real-server IRCv3 compatibility and desktop usability: requested `chathistory` / `CHATHISTORY LATEST` on channel join, deduplicated `server_msgid` across reconnects in SQLite and chronological UI state, aligned macOS titlebar traffic lights, enabled live multi-window event/onboarding sync in the standalone settings window, added channel leave/rejoin and server deletion actions, surfaced `/whois` and server numeric replies, stopped `/quit` from triggering reconnects, and added native JSON file export for workspaces.
