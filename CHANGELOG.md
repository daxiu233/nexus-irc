# Changelog

## 0.1.0

- Initial native macOS Tauri 2 application shell.
- Real IRC connection with TLS, CAP/SASL, multi-server supervision, reconnect, and member tracking.
- SQLite message history, FTS5 search foundation, and Keychain-backed credentials.
- Bilingual message UI with six translation provider adapters.
- SOCKS5 and HTTP CONNECT proxy support with per-network assignment.
- Editable global shortcuts with conflict detection and reset.
- Settings opens in a separate native WebviewWindow.
- Workspace import, unread jump, and drag reordering for channels/DMs.
- Long IRC messages are segmented on the wire and merged in the UI.
- Light, dark, and system themes; command palette; onboarding; settings.
- Native notification service for mentions and direct messages, with Dock unread badge.
- GitHub Actions CI and unsigned `.app` bundling.
