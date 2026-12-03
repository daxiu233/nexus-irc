# Nexus IRC

**Modern IRC. Intelligent Translation. Open by Design.**

Nexus IRC 是一款 macOS 优先、免费开源的现代 IRC 客户端。它使用 Tauri 2、Rust、React 和 SQLite 构建，目标是在保留 IRC 专业能力的同时，提供接近现代即时通讯软件的阅读、输入和切换体验。

## 当前状态

- 阶段：Phase 0（技术调研与架构设计）已完成，等待确认后进入 Phase 1。
- 还没有业务代码；当前仓库包含产品规格、UI/UX 规范、开发计划和 Phase 0 技术报告。
- 目标平台：macOS Apple Silicon 优先，Intel 可选。

## 核心方向

- 三栏布局 + 可选成员面板 + 双语消息 + 全局命令面板。
- 真实 IRC 协议：多服务器、TLS、SASL、IRCv3 能力协商、自动重连。
- 多翻译服务商：DeepL、Google Cloud Translation、OpenAI、OpenAI Compatible、Ollama、LibreTranslate。
- 原文永不丢失；翻译异步执行，失败不影响 IRC 收发。
- 本地优先：SQLite 历史、macOS Keychain 保存凭据、不强制账号。

## 文档

- [产品规格（PRD）](docs/PRD.md)
- [UI/UX 规范](docs/UI_UX_SPEC.md)
- [分阶段开发计划](docs/CODEX_PLAN.md)
- [Phase 0 技术架构与调研](docs/PHASE_0_ARCHITECTURE.md)

## 许可证

计划采用 **MIT OR Apache-2.0** 双许可证。第三方依赖的许可证与声明将在发布前整理到 `THIRD_PARTY_NOTICES.md`。
