# Security Policy

## Supported versions

Nexus IRC is pre-1.0. Security fixes are applied to the `main` branch.

## Reporting a vulnerability

Please report suspected vulnerabilities privately to the maintainers instead of
opening a public issue. Include:

- affected version or commit;
- reproduction steps;
- impact assessment;
- any relevant logs with secrets removed.

Do not include real IRC passwords, API keys, or private message contents.

## Security model

- IRC connections and translation HTTP requests run in the Rust backend.
- Passwords and API keys are stored in macOS Keychain, never in SQLite or the frontend.
- TLS certificate verification is enabled by default.
- The WebView receives no plaintext credentials.
- Logs redact authentication payloads and API keys.
