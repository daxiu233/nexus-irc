# Release

## Local unsigned build

```bash
export PATH="$HOME/.rustup/toolchains/stable-aarch64-apple-darwin/bin:$PATH"
pnpm tauri build --bundles app,dmg
```

Outputs:

- `src-tauri/target/release/bundle/macos/Nexus IRC.app`
- `src-tauri/target/release/bundle/dmg/Nexus IRC_0.1.0_aarch64.dmg`

The local build is unsigned and not notarized. It is suitable for development
and local acceptance, but macOS Gatekeeper will warn on other machines.

## Signing and notarization

Requirements:

- Apple Developer Program membership.
- `Developer ID Application` certificate installed in the login Keychain.
- App-specific password or API key for `notarytool`.

Set the signing identity in `src-tauri/tauri.conf.json`:

```json
{
  "bundle": {
    "macOS": {
      "signingIdentity": "Developer ID Application: Your Name (TEAMID)"
    }
  }
}
```

Then build and notarize:

```bash
pnpm tauri build --bundles app,dmg
xcrun notarytool submit "src-tauri/target/release/bundle/dmg/Nexus IRC_0.1.0_aarch64.dmg" \
  --apple-id "you@example.com" \
  --team-id "TEAMID" \
  --password "@keychain:AC_NEXUS_IRC" \
  --wait
xcrun stapler staple "src-tauri/target/release/bundle/dmg/Nexus IRC_0.1.0_aarch64.dmg"
```

Do not commit certificates, passwords, or notarization credentials.

## GitHub release

```bash
gh release create v0.1.0 \
  "src-tauri/target/release/bundle/dmg/Nexus IRC_0.1.0_aarch64.dmg" \
  --title "Nexus IRC 0.1.0" \
  --notes-file CHANGELOG.md
```
