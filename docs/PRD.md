> 说明：本文件是产品规格（PRD）。分阶段执行计划见 `docs/CODEX_PLAN.md`，UI/UX 规范见 `docs/UI_UX_SPEC.md`，技术选型以 `docs/PHASE_0_ARCHITECTURE.md` 的 Phase 0 结论为准。原始文档中的 Mermaid 内联样式已清理，替换为可维护的架构图。

# **Nexus IRC — 最终产品规格**

[Classifying Chat Groups With CoreML And Gemini To Match Interest Groups | by Jan Kammerath | Medium](https://images.openai.com/static-rsc-4/Xo9tMzsUudiKZzXhfiQFt2KloGi2ur7aeztKONkr4G91LH5IAIMv3MBJvU2KkslQMlVO1Xn6Pz0YeAVMUtK1vipeeO34kpEUI_G5UtKrnpcUuVPkYIfqZ3JsUSX0dHRULajGRFYqWEPCMk9DBQAKl_yIguo8PcXZ9By3dEZEf9A?purpose=inline)

[medium.com](https://medium.com/%40jankammerath/classifying-chat-groups-with-coreml-and-gemini-to-match-interest-groups-d08a6e10901d?utm_source=chatgpt.com)

# **Nexus IRC**

Open Source

Modern IRC. Intelligent Translation. Open by Design.

桌面框架

**Tauri 2**

核心语言

**Rust**

前端

**React + TypeScript**

数据库

**SQLite**

产品模式

**免费开源**

平台优先级

**macOS**

## **1. 最终产品原则**

| 项目   | 最终决定                    |
| ---- | ----------------------- |
| 产品名称 | Nexus IRC（暂定）           |
| 产品定位 | AI 翻译增强型 IRC 客户端        |
| 核心技术 | Rust + Tauri 2          |
| 界面技术 | React + TypeScript      |
| 翻译架构 | 多服务商插件式架构               |
| 外观   | 浅色 / 深色 / 跟随系统          |
| 数据存储 | 本地 SQLite               |
| 账号系统 | 不需要                     |
| 云端服务 | 非必需                     |
| 收费模式 | 完全免费，无付费墙               |
| 开源模式 | MIT OR Apache-2.0（二选一） |
| 首发平台 | macOS Apple Silicon     |

**特别说明：** 免费指 Nexus IRC 软件本身免费，不代表所有第三方翻译 API 免费。必须同时提供本地模型和自建翻译服务接入能力，让用户能够选择不使用付费 API。

## **2. 技术架构最终决定**

建议采用前后端明确分离的模块化结构。


```mermaid
flowchart LR
  UI["React + TypeScript UI"] --> IPC["Tauri IPC Commands"]
  IPC --> CORE["Rust Application Core"]
  CORE --> IRC["IRC Engine"]
  CORE --> TR["Translation Engine"]
  CORE --> DB[("SQLite")]
  CORE --> KEY["macOS Keychain"]
  IRC --> NET["TCP / TLS / Proxy"]
  TR --> PROV["Provider Adapters"]
  PROV --> EXT["DeepL / Google / OpenAI / Ollama / LibreTranslate"]
```

### **技术组件与选择**

| 组件    | 推荐技术                    | 说明         |
| ----- | ----------------------- | ---------- |
| 桌面框架  | Tauri 2                 | 窗口、系统集成    |
| 后端    | Rust                    | 核心逻辑       |
| 异步运行  | Tokio                   | 网络和任务调度    |
| IRC   | `irc-proto` + 自研 Tokio session 层 | IRC 网络通信   |
| 前端    | React + TypeScript      | 界面         |
| 构建工具  | Vite                    | 前端开发       |
| 样式    | Tailwind CSS            | 样式系统       |
| UI 组件 | Radix UI / shadcn/ui    | 可访问性与组件基础  |
| 图标    | Lucide                  | 统一图标       |
| 状态管理  | Zustand                 | 前端状态       |
| 数据库   | SQLite + SQLx           | 本地数据       |
| HTTP  | reqwest                 | 翻译服务请求     |
| 序列化   | serde                   | 数据结构       |
| 凭据    | macOS Keychain          | API Key、密码 |

不要让前端直接连接 IRC 服务器，也不要让前端自行管理 API Key。

### **Rust 后端模块**

建议将核心拆成以下模块：

```
src-tauri/src/
├── main.rs
├── lib.rs
├── commands/
│   ├── connection.rs
│   ├── channels.rs
│   ├── messages.rs
│   ├── translation.rs
│   └── settings.rs
├── irc/
│   ├── client.rs
│   ├── connection.rs
│   ├── protocol.rs
│   ├── capabilities.rs
│   ├── sasl.rs
│   ├── events.rs
│   └── reconnect.rs
├── translation/
│   ├── engine.rs
│   ├── provider.rs
│   ├── detection.rs
│   ├── cache.rs
│   ├── queue.rs
│   └── providers/
├── storage/
│   ├── database.rs
│   ├── migrations.rs
│   ├── messages.rs
│   └── settings.rs
├── security/
│   └── credentials.rs
├── proxy/
└── notifications/
```

前端：

```
src/
├── app/
├── components/
│   ├── layout/
│   ├── sidebar/
│   ├── chat/
│   ├── translation/
│   └── settings/
├── features/
│   ├── servers/
│   ├── channels/
│   ├── messages/
│   └── translation/
├── hooks/
├── stores/
├── services/
├── styles/
└── types/
```

## **3. IRC 协议能力要求**

这一部分必须认真对待。IRC 网络之间存在协议和功能差异，不能只实现最简单的消息收发。

首版需要：

- IRC RFC 1459 / RFC 2812 基础兼容。
- IRCv3 CAP 能力协商。
- TLS 加密连接。
- SASL PLAIN、EXTERNAL 等认证机制，按服务器能力协商。
- NickServ 认证辅助。
- 多服务器并行连接。
- 自动重连与退避机制。
- PING / PONG 心跳。
- JOIN、PART、QUIT、NICK、MODE、TOPIC。
- PRIVMSG、NOTICE、TAGMSG。
- PRIVMSG 私聊和频道消息。
- CTCP 基础支持。
- ISUPPORT 参数识别。
- 多字节 UTF-8 消息处理。
- IRC 消息长度限制与分段发送。
- 用户权限前缀识别（\~、&、@、% 和 +）。
- 连接异常、服务器错误和认证失败处理。

IRCv3 扩展应采用按能力检测的策略，不支持的功能不能导致连接失败。

重点兼容：

- `server-time`
- `message-tags`
- `account-tag`
- `extended-join`
- `multi-prefix`
- `away-notify`
- `batch`
- `chathistory`（服务器支持时）
- `draft/multiline`（服务器支持时）

历史记录不能假定每个 IRC 服务器都支持服务器端回放。客户端必须保留本地历史记录作为基础。

## **4. 翻译系统最终规格**

这是 Nexus IRC 的主要差异化功能。

### **翻译服务商**

首版建议实现以下五类适配器：

| Provider                 | 类型       | 说明        |
| ------------------------ | -------- | --------- |
| DeepL                    | 云端 API   | 自然语言翻译    |
| Google Cloud Translation | 云端 API   | 多语言翻译     |
| OpenAI                   | 云端 API   | 上下文翻译     |
| OpenAI Compatible        | 可配置 API  | 兼容第三方模型服务 |
| Ollama                   | 本地模型     | 本地运行      |
| LibreTranslate           | 自建 / 第三方 | 开源翻译服务    |

Google Cloud Translation 和普通 Google 网页翻译不是同一个服务，必须明确区分。

每个 Provider 都必须独立实现、独立测试，不能把一个服务的请求格式硬编码到通用翻译逻辑中。

### **翻译策略**

支持四种显示模式：

1. 仅显示原文。
2. 仅显示译文。
3. 原文 + 译文。
4. 鼠标悬停显示译文。

默认设置：原文 + 简体中文译文。

支持以下翻译方向：

- 自动检测 → 简体中文。
- 自动检测 → 繁体中文。
- 自动检测 → 英文。
- 指定源语言 → 指定目标语言。
- 中文发送 → 英文。
- 中文发送 → 用户指定语言。

### **翻译任务处理**

消息到达后必须按照以下流程处理：

1. 收到 IRC 消息。
2. 立即显示原文。
3. 保存原文到 SQLite。
4. 判断消息是否需要翻译。
5. 检查本地缓存。
6. 放入异步翻译队列。
7. 调用当前翻译 Provider。
8. 将翻译结果关联到原消息 ID。
9. 更新 UI。
10. 保存翻译结果。

必须满足：

- 翻译不阻塞 IRC 消息接收。
- 同一条消息不能重复创建翻译任务。
- 已翻译消息可以手动重新翻译。
- 支持取消尚未执行的翻译任务。
- 支持每个频道单独关闭翻译。
- API 失败不能导致消息丢失。
- 切换翻译服务不能影响 IRC 连接。
- 消息历史中明确区分原文与译文。

### **上下文翻译**

建议支持可选的上下文增强模式：

- 将前后少量聊天消息作为上下文。
- 只向翻译服务发送必要文本。
- 默认不将整个频道历史发送给模型。
- 支持完全关闭上下文模式。
- 支持配置上下文窗口大小。

对于昵称、技术术语、命令、URL、代码片段，提供保护机制。

### **发送前翻译**

输入中文后：

1. 用户输入消息。
2. 选择目标发送语言。
3. 生成翻译预览。
4. 显示原文和译文。
5. 用户确认后发送译文。
6. 未经确认不得自动发送。

默认保留原文，不自动修改输入框内容。

## **5. 界面与交互规范**

### **主窗口**

采用可调整宽度的三栏布局，右侧成员面板可隐藏。

- 第一栏：服务器和网络。
- 第二栏：频道、私聊、收藏。
- 第三栏：聊天区域。
- 可选右侧面板：成员列表和用户信息。

### **消息组件**

每条消息都应有：

- 用户昵称。
- 头像或昵称颜色标识。
- 时间戳。
- 原始消息。
- 翻译结果。
- 翻译服务标识。
- 翻译状态。
- 单条消息操作菜单。

消息操作包括：

- 复制原文。
- 复制译文。
- 重新翻译。
- 隐藏翻译。
- 引用消息。
- 查看发送者信息。

### **输入区域**

- 多行输入。
- Enter 发送、Shift + Enter 换行，可自定义。
- 发送语言选择。
- 翻译预览。
- 表情支持。
- 常用 IRC 命令辅助。
- 发送状态提示。

### **主题系统**

必须有三个主题选项：

- Light。
- Dark。
- System。

System 默认跟随 macOS 外观。

主题状态在重启后保留。

### **macOS 体验**

- 原生窗口标题栏。
- 系统通知。
- 全局和应用内快捷键。
- Dock 图标未读提醒。
- 菜单栏操作。
- 多窗口策略。
- 系统代理兼容性评估。
- VoiceOver 和键盘可访问性。
- HiDPI 和 Retina 显示支持。

## **6. 数据库设计**

建议至少包含以下数据表：

- servers
- channels
- channel_members
- messages
- translations
- translation_providers
- translation_cache
- user_preferences
- notification_rules
- favorites

核心消息字段：

- id
- server_id
- channel_id
- sender
- content
- message_type
- server_timestamp
- received_timestamp
- msgid
- is_own_message

翻译表应包含：

- id
- message_id
- provider_id
- source_language
- target_language
- translated_content
- created_at
- status

必须有数据库版本迁移机制。

原文和译文分表存储，不要覆盖原始消息。

## **7. 安全和隐私**

- 密码和 API Key 不能明文写入 SQLite。
- macOS 使用 Keychain 保存敏感凭据。
- 日志不能记录认证密码和 API Key。
- TLS 证书验证默认开启。
- 禁止默认忽略 TLS 错误。
- API Key 不得通过前端可见事件广播。
- 翻译请求遵循最小数据原则。
- 用户可以查看和删除本地历史。
- 用户可以关闭第三方翻译。
- 不收集用户聊天数据用于训练。
- 不需要账号注册或云端账户。

## **8. 测试标准**

每个核心模块都需要自动化测试。

IRC：

- 成功连接。
- TLS 连接。
- SASL 认证。
- 错误密码处理。
- 频道加入。
- 私聊。
- 断线重连。
- 多服务器。
- 消息解析。
- 长消息处理。

翻译：

- 不同 Provider 请求。
- 语言检测。
- 翻译缓存。
- 请求超时。
- 网络失败。
- 重新翻译。
- 重复任务控制。
- 翻译不阻塞 IRC。
- 上下文开关。

UI：

- 浅色主题。
- 深色主题。
- 系统主题。
- 窗口缩放。
- 长消息显示。
- 大量消息滚动。
- 频道切换。
- 翻译结果更新。

## **9. 开源与发布**

- GitHub 公开仓库。
- MIT OR Apache-2.0 双许可证（二选一）。
- README。
- CONTRIBUTING。
- SECURITY。
- CHANGELOG。
- 自动化测试。
- GitHub Actions CI。
- macOS Apple Silicon 构建。
- Intel 构建可选。
- DMG 安装包。
- 代码签名与 Apple 公证的发布流程。

不设置付费功能，不强制订阅，不要求登录。

## **10. 开发原则**

1. 不允许一次性生成整个项目。
2. 每个阶段都必须有可运行代码。
3. 不允许用 Mock 功能冒充真实功能。
4. 不允许忽略编译错误。
5. 不允许跳过自动化测试。
6. 不允许将所有逻辑堆在一个文件。
7. 不允许未经确认删除或覆盖已有项目数据。
8. 每个阶段必须提交清晰的开发报告。
9. 先审查依赖和协议兼容性，再决定具体实现。
10. 任何未实现的功能都必须明确标记，不得伪装为已完成。

# **4. 我建议你额外注意的五个问题**

这些是项目真正进入开发后容易踩坑的地方。

| 问题       | 我的建议                                   |
| -------- | -------------------------------------- |
| IRC 库兼容性 | 不要盲目依赖单一 crate，先做协议能力验证                |
| 翻译费用     | 支持 Ollama 和 LibreTranslate，云端服务由用户自行配置 |
| 消息隐私     | 翻译请求只传必要消息，明确告知云端传输                    |
| 消息量      | 必须异步处理翻译，不能在 IRC 接收循环中等待               |
| macOS 发布 | 正式公开发布需要考虑签名、公证和更新机制                   |

还有一个重要的产品细节：**不要默认把频道里的每条消息都发给 AI。** 建议默认过滤命令、URL、代码、纯数字和已经是目标语言的消息，并提供频道级开关。

## **5. 推荐的开发顺序**

## **项目里程碑**

1. **M1：UI 原型**

   第一步

   能启动、界面完整、主题正常。
2. **M2：IRC 基础客户端**

   连接真实服务器，收发消息，管理频道。
3. **M3：AI 翻译**

   多服务商切换、自动翻译、双语展示。
4. **M4：完整客户端**

   历史、搜索、通知、代理、隐私设置。
5. **M5：公开发布**

   GitHub、DMG、签名、公证、安装说明。

