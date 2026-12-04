# Nexus IRC

**Modern IRC. Intelligent Translation. Open by Design.**

Nexus IRC 是一款 macOS 优先、免费开源的现代 IRC 客户端。它使用 Tauri 2、Rust、React 和 SQLite 构建，目标是在保留 IRC 专业能力的同时，提供接近现代即时通讯软件的阅读、输入和切换体验。

## 当前状态

- 已产出可运行的 **macOS 原生 `.app`**（Tauri 2 + Rust + React），不是网页壳。
- 已实现真实 IRC 连接：TLS、CAP/SASL 状态机、JOIN、PRIVMSG、成员列表、自动重连。
- 四步首次连接向导完整支持昵称、备用昵称、Ident、Real Name、服务器密码、SASL PLAIN/EXTERNAL、NickServ、自动加入频道、连接编码、代理与连接测试。
- 已实现 SQLite 历史、双语消息、六个翻译 Provider 适配器、Keychain 凭据。
- 翻译服务设置按 Provider 显示必要字段；OpenAI、OpenAI Compatible 与 Ollama 支持自动获取模型列表。
- 已实现 SOCKS5 / HTTP CONNECT 代理，可在设置中按网络绑定。
- 已实现可自定义全局快捷键，带冲突检测和恢复默认。
- 设置中心使用独立原生 `WebviewWindow`，主窗口保持聊天状态。
- 支持工作区配置导入、未读消息跳转、频道/私信拖拽排序。
- 长消息按 IRC 512 字节限制分段发送，客户端 UI 自动合并为一条显示。
- 已接入 macOS 原生通知（提及/私信）和 Dock 未读徽标。
- 已连接 Libera.Chat 的 `#libera` / `#python` 做过原生窗口验收。
- 测试：Rust 121 项、前端 121 项通过；`pnpm build` 与 `cargo test` 通过。

## 截图

![Nexus IRC 原生浅色窗口](docs/screenshots/native-light.png)

![Nexus IRC 原生深色窗口](docs/screenshots/native-dark.png)

![首次启动引导](docs/screenshots/onboarding-light.png)

## 开发与构建

```bash
./scripts/dev.sh                 # 启动 Tauri 原生开发窗口
pnpm tauri build --bundles app,dmg  # 产出 macOS .app 和 DMG
./scripts/check.sh               # typecheck + 前端测试 + Rust 测试
```

构建产物：

- `src-tauri/target/release/bundle/macos/Nexus IRC.app`
- `src-tauri/target/release/bundle/dmg/Nexus IRC_0.1.0_aarch64.dmg`

## 核心方向

- 三栏布局 + 可选成员面板 + 双语消息 + 全局命令面板。
- 真实 IRC 协议：多服务器、TLS、SASL PLAIN/EXTERNAL、NickServ、IRCv3 能力协商、自动重连。
- 传统 IRC 连接配置：Nickname、Alternate Nick、Username/Ident、Real Name、Server Password、自动加入频道、UTF-8/GBK/Shift_JIS 等编码。
- 多翻译服务商：DeepL、Google Cloud Translation、OpenAI、OpenAI Compatible、Ollama、LibreTranslate。
- 原文永不丢失；翻译异步执行，失败不影响 IRC 收发。
- 本地优先：SQLite 历史、macOS Keychain 保存凭据、不强制账号。

## 已知缺口

- DMG 目前未签名/未公证；正式分发需要 Apple Developer 凭据，步骤见 `docs/RELEASE.md`。

## 文档

- [产品规格（PRD）](docs/PRD.md)
- [UI/UX 规范](docs/UI_UX_SPEC.md)
- [分阶段开发计划](docs/CODEX_PLAN.md)
- [Phase 0 技术架构与调研](docs/PHASE_0_ARCHITECTURE.md)
- [构建与发布说明](docs/RELEASE.md)

## 许可证

采用 **MIT OR Apache-2.0** 双许可证（二选一）：

- [MIT License](LICENSE-MIT)
- [Apache License 2.0](LICENSE-APACHE)

第三方依赖的许可证与声明将在发布前整理到 `THIRD_PARTY_NOTICES.md`。
