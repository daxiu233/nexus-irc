# Nexus IRC

**Modern Native IRC. Opt-in Translation. Local-First by Design.**

Nexus IRC 是一款面向 macOS 的免费开源原生 IRC 客户端，基于 **Tauri 2 + Rust + React 19 + SQLite** 构建。它在保留传统 IRC 协议能力与多服务器工作流的同时，提供现代即时通讯软件的阅读、检索与快捷键体验，并内置**默认关闭、按需启用**的可控双语翻译能力。

## 界面预览

![Nexus IRC 原生浅色窗口](docs/screenshots/native-light.png)

![Nexus IRC 原生深色窗口](docs/screenshots/native-dark.png)

![首次启动连接向导](docs/screenshots/onboarding-light.png)

## 核心特性

### 1. 完整 IRC 协议栈（纯 Rust 实现）
- **多网络并发与监督**：多服务器并行连接、指数退避与抖动重连（仅在连接稳定后重置退避计数）、PING/PONG 心跳检测、按网络可调的令牌桶发送限速。
- **认证与安全连接**：TLS 加密（Rustls + 系统根证书）、`CAP LS 302` 多行能力协商、`SASL PLAIN / EXTERNAL` 分块认证、NickServ 自动识别与服务器密码；配置 SASL 时严格拒绝降级为未认证注册。
- **IRCv3 与 ISUPPORT 兼容**：支持 `server-time`、`message-tags`、`account-tag`、`account-notify`、`away-notify`、`extended-join`、`multi-prefix`、`userhost-in-names`、`echo-message`、`batch`、`cap-notify`、`draft/chathistory` 协商，以及基于 `ISUPPORT`（`CASEMAPPING`、`CHANMODES`、`PREFIX`、`STATUSMSG`）的频道模式与成员权限增量同步。
- **多字符集与长消息分段**：支持 `UTF-8`、`GBK`、`Big5`、`Shift_JIS`、`EUC-KR`、`ISO-8859-1 / Windows-1252` 线缆编码（发送前预检编码兼容性，不可表示字符直接提示而不断线）；超长消息与 `/me` 动作消息按 512 字节上限自动分段发送并在界面无缝合并展示。
- **代理与服务器缓冲区**：支持按网络绑定 `SOCKS5` 或 `HTTP CONNECT` 代理；独立服务器缓冲区集中展示 MOTD、Notices、Numerics 与网络错误。

### 2. 隐私优先的可控双语翻译
- **默认关闭（Opt-in）**：新建频道与私信默认关闭自动翻译；未显式设置默认/备选翻译服务商时不会自动外发任何聊天内容。
- **多翻译引擎支持**：内置 DeepL、Google Cloud Translation、OpenAI、OpenAI 兼容接口、Ollama（本地）与 LibreTranslate 六种适配器；OpenAI、兼容接口与 Ollama 支持自动拉取可用模型列表。
- **云端翻译总开关**：隐私设置提供「允许云端翻译」开关，关闭后后端强制拦截所有非本机/非局域网翻译请求，仅允许本地服务（如 Ollama）运行。
- **消息安全与原文保真**：自动过滤自身消息与 `*Serv` 服务交互并对密码指令脱敏；翻译前自动保护代码块、行内代码、URL、昵称提及与频道名占位符；支持发送前草稿翻译、双语/原文/译文视图切换，翻译异步执行且绝不覆盖原文。

### 3. 现代 macOS 原生体验
- **高效信息架构**：三栏可调宽度布局 + 可折叠成员列表 + 虚拟滚动消息流 + 独立原生 `WebviewWindow` 设置中心。
- **检索与导航**：基于 SQLite FTS5（Trigram 分词 + `rowid` 增量触发器）的全文搜索、全局命令面板、未读消息锚点跳转、频道/私信收藏与拖拽排序。
- **系统级集成**：四步传统 IRC 身份引导向导（支持实时连接测试）、macOS 原生通知（提及/私信）、Dock 未读徽标、浅色/深色/跟随系统无闪烁主题切换、带冲突检测的全局快捷键定制。

### 4. 本地存储与安全边界
- **本地优先存储**：聊天历史、已读进度与带过期清理的翻译缓存均保存在本地 SQLite（WAL 模式），无需注册账号；支持单事务安全导入工作区配置（保留已有网络的代理与客户端证书绑定）。
- **系统钥匙串凭据**：服务器密码、SASL 密码、代理密码与翻译接口密钥全部存储于 **macOS Keychain**，连接会话内使用 `zeroize` 擦除敏感内存；服务商接口地址跨源变更时自动清理旧密钥，拒绝向未授权的远程明文 HTTP 地址发送密钥。
- **严格 WebView 隔离**：启用严格 CSP（`script-src 'self'`、`connect-src ipc:`，禁用全局 Tauri 注入），所有外部网络请求均由 Rust 后端受控发起。

## 开发与构建

### 环境要求
- macOS 11.0+
- Node.js 22+ 与 `pnpm`
- Rust stable（1.94+，Edition 2024）

### 常用命令

```bash
pnpm install                        # 安装前端依赖
./scripts/dev.sh                    # 启动 Tauri 原生开发窗口
./scripts/check.sh                  # 运行全量检查（tsc + Vitest + Vite 构建 + rustfmt + clippy + cargo test）
pnpm tauri build --bundles app,dmg  # 构建 macOS Release .app 与 DMG 安装包
```

Release 构建产物路径：
- `src-tauri/target/release/bundle/macos/Nexus IRC.app`
- `src-tauri/target/release/bundle/dmg/Nexus IRC_0.1.0_aarch64.dmg`

## 目录结构

```text
.
├── src/                  # React 19 + TypeScript + Zustand + Tailwind CSS 4 前端界面
│   ├── components/       # 聊天工作区、三栏布局、引导向导、独立设置中心、命令面板
│   ├── stores/           # 聊天状态（含会话内存窗口上限）、应用偏好与服务器缓冲区状态
│   └── services/         # Tauri IPC 封装、事件总线桥接、系统通知与多窗口状态同步
├── src-tauri/            # Tauri 2 + Rust 原生后端
│   ├── src/irc/          # IRC 线缆编解码、CAP/SASL 状态机、ISUPPORT 解析、限速与重连管理
│   ├── src/translation/  # 六类翻译服务商适配、并发去重、占位符保护与同源安全校验
│   ├── src/storage/      # SQLite 连接池、FTS5 索引维护、消息分页与偏好持久化
│   ├── src/security/     # macOS Keychain 凭据存储封装
│   └── migrations/       # SQLite 数据库迁移脚本
└── docs/                 # 产品规格（PRD）、UI/UX 规范、架构设计与发布指南
```

## 当前限制与后续规划

- **应用签名与公证**：当前构建产出的 `.app` 与 `.dmg` 默认未签名/未公证；正式对外分发需配置 Apple Developer 证书并完成公证，流程见 [docs/RELEASE.md](docs/RELEASE.md)。
- **进阶 IRCv3 与客户端能力**：目前仅接收 `batch` 历史回放，尚未主动下发 `CHATHISTORY` 拉取指令；`labeled-response`、`STS`、`SASL SCRAM-SHA-256`、`MONITOR`、高亮词/忽略列表及本地历史自动保留清理策略将在后续版本补齐。
- **界面多语言**：当前用户界面文案统一为简体中文，英文及其他语言的国际化（i18n）支持尚在规划中。

## 项目文档

- [产品规格说明（PRD）](docs/PRD.md)
- [UI/UX 设计规范](docs/UI_UX_SPEC.md)
- [Phase 0 技术架构与调研](docs/PHASE_0_ARCHITECTURE.md)
- [分阶段开发计划](docs/CODEX_PLAN.md)
- [构建、签名与发布说明](docs/RELEASE.md)
- [贡献指南](CONTRIBUTING.md) · [安全策略](SECURITY.md) · [变更日志](CHANGELOG.md)

## 许可证

本项目采用 **MIT OR Apache-2.0** 双许可证（任选其一）：

- [MIT License](LICENSE-MIT)
- [Apache License 2.0](LICENSE-APACHE)
