import type {
  Bootstrap,
  ConnectionStatus,
  Conversation,
  Member,
  Message,
  MessageKind,
  Preferences,
  ProviderConfig,
  ProviderHealth,
  SearchHit,
  ServerConfig,
  ServerView,
  TranslationView,
} from "@/types/ipc";

const NOW = Date.now();

function translation(
  content: string,
  providerName = "DeepL",
  sourceLang = "EN",
  targetLang = "zh-CN",
): TranslationView {
  return {
    status: "success",
    content,
    providerId: "provider-deepl",
    providerName,
    sourceLang,
    targetLang,
    error: null,
    model: providerName === "DeepL" ? "deepl-v3" : null,
  };
}

function serverConfig(
  id: string,
  name: string,
  host: string,
  nick: string,
  autoConnect = true,
): ServerConfig {
  return {
    id,
    name,
    host,
    port: 6697,
    tls: true,
    tlsServerName: null,
    nick,
    altNicks: [`${nick}_`, `${nick}__`],
    username: nick,
    realname: "Nexus IRC",
    authMethod: "sasl_plain",
    saslAccount: nick,
    saslMechanism: "PLAIN",
    hasNickPassword: false,
    hasServerPassword: false,
    autoConnect,
    clientCertPath: null,
    proxyId: null,
    sendIntervalMs: 2000,
    autoJoinChannels: id === "libera" ? ["#rust", "#linux"] : ["#debian"],
    encoding: "UTF-8",
  };
}

function status(
  serverId: string,
  state: ConnectionStatus["state"],
  message: string | null = null,
): ConnectionStatus {
  return {
    serverId,
    state,
    message,
    since: NOW - 1000 * 60 * 37,
  };
}

function conversation(
  input: Omit<
    Conversation,
    | "topic"
    | "isJoined"
    | "isFavorite"
    | "sortOrder"
    | "unreadCount"
    | "mentionCount"
    | "translationEnabled"
    | "targetLang"
    | "displayMode"
    | "providerId"
    | "contextEnabled"
  > &
    Partial<
      Pick<
        Conversation,
        | "topic"
        | "isJoined"
        | "isFavorite"
        | "sortOrder"
        | "unreadCount"
        | "mentionCount"
        | "translationEnabled"
        | "targetLang"
        | "displayMode"
        | "providerId"
        | "contextEnabled"
      >
    >,
): Conversation {
  return {
    topic: null,
    isJoined: true,
    isFavorite: false,
    sortOrder: 0,
    unreadCount: 0,
    mentionCount: 0,
    translationEnabled: true,
    targetLang: "zh-CN",
    displayMode: "bilingual",
    providerId: "provider-deepl",
    contextEnabled: true,
    ...input,
  };
}

function member(nick: string, prefix = "", account: string | null = null, away = false): Member {
  return {
    nick,
    nickKey: nick.toLocaleLowerCase(),
    prefix,
    account,
    away,
  };
}

interface DemoMessageInput {
  id: string;
  serverId: string;
  conversationId: string;
  sender?: string | null;
  kind?: MessageKind;
  content: string;
  timestamp: number;
  isOwn?: boolean;
  translation?: TranslationView | null;
}

function message(input: DemoMessageInput): Message {
  return {
    id: input.id,
    serverId: input.serverId,
    conversationId: input.conversationId,
    sender: input.sender ?? null,
    senderUser: input.sender ? `~${input.sender}` : null,
    senderHost: input.sender ? "staff/nexus" : null,
    kind: input.kind ?? "privmsg",
    content: input.content,
    rawLine: null,
    timestamp: input.timestamp,
    serverMsgid: null,
    isOwn: input.isOwn ?? false,
    isHistory: true,
    translation: input.translation ?? null,
  };
}

export const demoPreferences: Preferences = {
  theme: "system",
  density: "comfortable",
  uiLanguage: "zh-CN",
  memberPanelVisible: true,
  showSystemMessages: true,
  sendOnEnter: true,
  defaultDisplayMode: "bilingual",
  onboardingCompleted: true,
  lastServerId: "libera",
  lastConversationId: "libera-rust",
  channelWidth: 252,
  memberWidth: 220,
  notificationsEnabled: true,
  allowCloudTranslation: true,
};

export const demoServerViews: ServerView[] = [
  {
    config: serverConfig("libera", "Libera.Chat", "irc.libera.chat", "shimeng"),
    status: status("libera", "connected"),
    unreadCount: 11,
    mentionCount: 3,
  },
  {
    config: serverConfig("oftc", "OFTC", "irc.oftc.net", "shimeng", false),
    status: status("oftc", "reconnecting", "网络抖动，正在重连"),
    unreadCount: 2,
    mentionCount: 0,
  },
];

export const demoConversations: Conversation[] = [
  conversation({
    id: "libera-rust",
    serverId: "libera",
    kind: "channel",
    name: "#rust",
    nameKey: "#rust",
    topic: "Rust 语言社区 · 欢迎新人，提问前先搜索文档 · 保持友善",
    isFavorite: true,
    sortOrder: 0,
  }),
  conversation({
    id: "libera-linux",
    serverId: "libera",
    kind: "channel",
    name: "#linux",
    nameKey: "#linux",
    topic: "General Linux discussion · Be excellent to each other",
    isFavorite: true,
    sortOrder: 1,
    unreadCount: 8,
    mentionCount: 1,
  }),
  conversation({
    id: "libera-nexus",
    serverId: "libera",
    kind: "channel",
    name: "#nexus-dev",
    nameKey: "#nexus-dev",
    topic: "Nexus IRC 开发频道 · Phase 1",
    isFavorite: false,
    sortOrder: 2,
    unreadCount: 2,
  }),
  conversation({
    id: "oftc-debian",
    serverId: "oftc",
    kind: "channel",
    name: "#debian",
    nameKey: "#debian",
    topic: "Debian user support · https://www.debian.org/support",
    isFavorite: false,
    sortOrder: 3,
    unreadCount: 2,
  }),
  conversation({
    id: "libera-dm-alice",
    serverId: "libera",
    kind: "dm",
    name: "Alice",
    nameKey: "alice",
    isFavorite: true,
    sortOrder: 4,
    mentionCount: 2,
    translationEnabled: false,
  }),
  conversation({
    id: "oftc-dm-bob",
    serverId: "oftc",
    kind: "dm",
    name: "Bob",
    nameKey: "bob",
    isFavorite: false,
    sortOrder: 5,
    translationEnabled: false,
    targetLang: "en",
  }),
];

export const demoMembers: Record<string, Member[]> = {
  "libera-rust": [
    member("alice", "@", "alice"),
    member("ferris", "@", "ferris"),
    member("yuki", "+", "yuki"),
    member("shimeng", "", "shimeng"),
    member("bob", "", "bob"),
    member("carol_dev", "", "carol"),
    member("mira", "", "mira"),
    member("rustacean42", "", null, true),
    member("lukas", "", "lukas"),
    member("dana", "", null),
  ],
  "libera-linux": [
    member("tux", "@", "tux"),
    member("alice", "", "alice"),
    member("shimeng", "", "shimeng"),
    member("kernelpanic", "+", null),
  ],
  "libera-nexus": [
    member("alice", "@", "alice"),
    member("shimeng", "+", "shimeng"),
    member("bob", "", "bob"),
  ],
  "oftc-debian": [
    member("debhelper", "@", "debhelper"),
    member("Bob", "", "bob"),
    member("shimeng", "", "shimeng"),
  ],
};

export const demoMessagesByConversation: Record<string, Message[]> = {
  "libera-rust": [
    message({
      id: "rust-01",
      serverId: "libera",
      conversationId: "libera-rust",
      sender: "alice",
      kind: "join",
      content: "alice 加入了频道",
      timestamp: NOW - 26 * 60 * 60_000,
    }),
    message({
      id: "rust-02",
      serverId: "libera",
      conversationId: "libera-rust",
      sender: "yuki",
      kind: "join",
      content: "yuki 加入了频道",
      timestamp: NOW - 26 * 60 * 60_000 + 18_000,
    }),
    message({
      id: "rust-03",
      serverId: "libera",
      conversationId: "libera-rust",
      sender: "alice",
      content:
        "Evening everyone! I opened a small RFC for the new async trait ergonomics. Feedback is welcome before Friday.",
      timestamp: NOW - 26 * 60 * 60_000 + 180_000,
      translation: translation(
        "大家晚上好！我提交了一份关于新的 async trait 人体工学的小型 RFC，欢迎在周五前反馈。",
      ),
    }),
    message({
      id: "rust-04",
      serverId: "libera",
      conversationId: "libera-rust",
      sender: "alice",
      content: "TL;DR: fewer explicit lifetimes, no breaking changes.",
      timestamp: NOW - 26 * 60 * 60_000 + 198_000,
      translation: translation("简而言之：更少显式生命周期，不引入破坏性变更。"),
    }),
    message({
      id: "rust-05",
      serverId: "libera",
      conversationId: "libera-rust",
      sender: "bob",
      content: "The nightly compiler still rejects the fourth example on macOS.",
      timestamp: NOW - 26 * 60 * 60_000 + 420_000,
      translation: {
        status: "error",
        content: null,
        providerId: "provider-deepl",
        providerName: "DeepL",
        sourceLang: "EN",
        targetLang: "zh-CN",
        error: "翻译服务请求超时",
        model: "deepl-v3",
      },
    }),
    message({
      id: "rust-06",
      serverId: "libera",
      conversationId: "libera-rust",
      sender: "ferris",
      kind: "topic",
      content: "alice 将主题设为：Rust 语言社区 · 欢迎新人，提问前先搜索文档 · 保持友善",
      timestamp: NOW - 58 * 60_000,
    }),
    message({
      id: "rust-07",
      serverId: "libera",
      conversationId: "libera-rust",
      sender: "yuki",
      content: "有人在 macOS 上试过新的 cargo profile 解析吗？我这里一切正常。",
      timestamp: NOW - 51 * 60_000,
    }),
    message({
      id: "rust-08",
      serverId: "libera",
      conversationId: "libera-rust",
      sender: "yuki",
      content: "ただ、ワークスペースが大きいと初回の解析が少し遅い気がします。",
      timestamp: NOW - 49 * 60_000,
      translation: {
        status: "pending",
        content: null,
        providerId: "provider-deepl",
        providerName: "DeepL",
        sourceLang: "JA",
        targetLang: "zh-CN",
        error: null,
        model: "deepl-v3",
      },
    }),
    message({
      id: "rust-09",
      serverId: "libera",
      conversationId: "libera-rust",
      sender: "shimeng",
      isOwn: true,
      content:
        "I pushed the virtualized message list to the UI branch. It keeps a 200-message window and preserves scroll position while paginating.",
      timestamp: NOW - 44 * 60_000,
      translation: translation(
        "我已经把虚拟化消息列表推到了 UI 分支。它只保留 200 条消息窗口，并在向上分页时保持滚动位置。",
      ),
    }),
    message({
      id: "rust-10",
      serverId: "libera",
      conversationId: "libera-rust",
      sender: "alice",
      content:
        "Nice. For reference, the dynamic row measurement API is here: https://tanstack.com/virtual/latest/docs/api/virtualizer",
      timestamp: NOW - 38 * 60_000,
      translation: translation(
        "不错。动态行高测量的 API 可以参考这里：https://tanstack.com/virtual/latest/docs/api/virtualizer",
      ),
    }),
    message({
      id: "rust-11",
      serverId: "libera",
      conversationId: "libera-rust",
      sender: "bob",
      kind: "part",
      content: "bob 离开了频道（Ping timeout: 264 seconds）",
      timestamp: NOW - 33 * 60_000,
    }),
    message({
      id: "rust-12",
      serverId: "libera",
      conversationId: "libera-rust",
      sender: "ferris",
      kind: "action",
      content: "悄悄把 RFC 链接钉在频道主题里",
      timestamp: NOW - 29 * 60_000,
    }),
    message({
      id: "rust-13",
      serverId: "libera",
      conversationId: "libera-rust",
      sender: "alice",
      content:
        "Quick tip: run \u0002cargo +nightly miri test\u0002 before opening the PR. It caught \u001dthree\u001d aliasing issues in my first pass. See \u001fhttps://doc.rust-lang.org/nightly/miri/\u001f.",
      timestamp: NOW - 25 * 60_000,
      translation: translation(
        "小提示：开 PR 前先运行 cargo +nightly miri test。它在我第一版代码里发现了三个别名问题。详见文档链接。",
      ),
    }),
    message({
      id: "rust-14",
      serverId: "libera",
      conversationId: "libera-rust",
      sender: "carol_dev",
      content:
        "Did the queue backpressure issue get fixed? Our provider adapter is still seeing occasional 429s.",
      timestamp: NOW - 19 * 60_000,
      translation: {
        status: "error",
        content: null,
        providerId: "provider-deepl",
        providerName: "DeepL",
        sourceLang: "EN",
        targetLang: "zh-CN",
        error: "Provider 返回 429 Too Many Requests",
        model: "deepl-v3",
      },
    }),
    message({
      id: "rust-15",
      serverId: "libera",
      conversationId: "libera-rust",
      sender: "mira",
      content: "The retry budget is now per provider, not global. That should stop one slow endpoint from starving the queue.",
      timestamp: NOW - 16 * 60_000,
    }),
    message({
      id: "rust-16",
      serverId: "libera",
      conversationId: "libera-rust",
      sender: "alice",
      content:
        "Also, please keep user-visible errors short. The full provider response belongs in structured logs — never render an API key or request body.",
      timestamp: NOW - 12 * 60_000,
      translation: translation(
        "另外，请保持面向用户的错误信息简短。完整的 Provider 响应应写入结构化日志——绝不要渲染 API Key 或请求正文。",
      ),
    }),
    message({
      id: "rust-17",
      serverId: "libera",
      conversationId: "libera-rust",
      sender: "yuki",
      content:
        "翻译队列现在会对同一段文本去重，而且缓存命中不会发出网络请求。这对中文频道体验很重要。",
      timestamp: NOW - 10 * 60_000,
      translation: translation(
        "The translation queue now deduplicates identical text, and cache hits never make a network request. That matters a lot for Chinese-language channels.",
        "DeepL",
        "ZH",
        "en",
      ),
    }),
    message({
      id: "rust-18",
      serverId: "libera",
      conversationId: "libera-rust",
      sender: "shimeng",
      isOwn: true,
      content: "I'll take the hover translation interaction — need to test keyboard focus before the demo.",
      timestamp: NOW - 7 * 60_000,
      translation: translation("我来处理悬停翻译交互——演示前需要先验证键盘焦点。"),
    }),
    message({
      id: "rust-19",
      serverId: "libera",
      conversationId: "libera-rust",
      sender: "bob",
      kind: "join",
      content: "bob 加入了频道",
      timestamp: NOW - 5 * 60_000,
    }),
    message({
      id: "rust-20",
      serverId: "libera",
      conversationId: "libera-rust",
      sender: "bob",
      content: "Back. The timeout was on my side — hotel Wi-Fi. What did I miss?",
      timestamp: NOW - 4 * 60_000,
      translation: {
        status: "error",
        content: null,
        providerId: "provider-deepl",
        providerName: "DeepL",
        sourceLang: "EN",
        targetLang: "zh-CN",
        error: "翻译服务暂时不可用",
        model: "deepl-v3",
      },
    }),
    message({
      id: "rust-21",
      serverId: "libera",
      conversationId: "libera-rust",
      sender: "ferris",
      content:
        "Mostly queue semantics and a very long discussion about \u0003bold\u0003 colors. Summary is in #nexus-dev.",
      timestamp: NOW - 2 * 60_000,
      translation: {
        status: "pending",
        content: null,
        providerId: "provider-openai",
        providerName: "OpenAI Compatible",
        sourceLang: "EN",
        targetLang: "zh-CN",
        error: null,
        model: "gpt-5-mini",
      },
    }),
    message({
      id: "rust-22",
      serverId: "libera",
      conversationId: "libera-rust",
      sender: "alice",
      content:
        "Thanks all. Let's freeze the shell tonight, then wire the real `irc://message` events tomorrow. @shimeng can you own the empty/error states?",
      timestamp: NOW - 60_000,
      translation: translation(
        "谢谢大家。今晚我们先冻结界面外壳，明天再接真实的 irc://message 事件。@shimeng，你能负责空状态和错误状态吗？",
      ),
    }),
  ],
  "libera-linux": [
    message({
      id: "linux-01",
      serverId: "libera",
      conversationId: "libera-linux",
      sender: "tux",
      content: "Wayland fractional scaling is finally behaving on Fedora 44.",
      timestamp: NOW - 42 * 60_000,
      translation: translation("Wayland 的小数缩放终于在 Fedora 44 上正常了。"),
    }),
    message({
      id: "linux-02",
      serverId: "libera",
      conversationId: "libera-linux",
      sender: "kernelpanic",
      content: "Anyone else seeing a suspend regression with the 6.18 kernel?",
      timestamp: NOW - 31 * 60_000,
      translation: translation("还有人在 6.18 内核上遇到休眠回退问题吗？"),
    }),
    message({
      id: "linux-03",
      serverId: "libera",
      conversationId: "libera-linux",
      sender: "alice",
      content: "@shimeng the NVIDIA workaround is in the pinned topic.",
      timestamp: NOW - 8 * 60_000,
      translation: translation("@shimeng，NVIDIA 的临时解决方案在置顶主题里。"),
    }),
  ],
  "libera-nexus": [
    message({
      id: "nexus-01",
      serverId: "libera",
      conversationId: "libera-nexus",
      sender: "alice",
      content: "The shell should feel dense and calm. Please avoid making every row a card.",
      timestamp: NOW - 64 * 60_000,
      translation: translation("界面外壳应该紧凑而平静，请避免把每一行都做成卡片。"),
    }),
    message({
      id: "nexus-02",
      serverId: "libera",
      conversationId: "libera-nexus",
      sender: "shimeng",
      isOwn: true,
      content: "Agreed. Tokens first, then the resizable three-column layout.",
      timestamp: NOW - 52 * 60_000,
      translation: translation("同意。先做设计 Token，再做可调整的三栏布局。"),
    }),
    message({
      id: "nexus-03",
      serverId: "libera",
      conversationId: "libera-nexus",
      sender: "bob",
      content: "I left two notes in the command palette section of the spec.",
      timestamp: NOW - 21 * 60_000,
      translation: translation("我在规范的命令面板章节留了两条备注。"),
    }),
  ],
  "oftc-debian": [
    message({
      id: "debian-01",
      serverId: "oftc",
      conversationId: "oftc-debian",
      sender: "Bob",
      content: "How do I check which package owns a file on Debian trixie?",
      timestamp: NOW - 37 * 60_000,
      translation: translation("在 Debian trixie 上如何查看某个文件属于哪个软件包？"),
    }),
    message({
      id: "debian-02",
      serverId: "oftc",
      conversationId: "oftc-debian",
      sender: "debhelper",
      content: "`dpkg -S /path/to/file` — or `apt-file search` if it is not installed.",
      timestamp: NOW - 35 * 60_000,
      translation: translation("`dpkg -S /path/to/file`——如果文件未安装，就用 `apt-file search`。"),
    }),
    message({
      id: "debian-03",
      serverId: "oftc",
      conversationId: "oftc-debian",
      sender: "Bob",
      content: "Perfect, thanks.",
      timestamp: NOW - 33 * 60_000,
      translation: translation("完美，谢谢。"),
    }),
  ],
  "libera-dm-alice": [
    message({
      id: "dm-alice-01",
      serverId: "libera",
      conversationId: "libera-dm-alice",
      sender: "Alice",
      content: "The new sidebar proportions look much better at 1280 px.",
      timestamp: NOW - 86 * 60_000,
    }),
    message({
      id: "dm-alice-02",
      serverId: "libera",
      conversationId: "libera-dm-alice",
      sender: "Alice",
      content: "Could we expose the member panel toggle in the channel header instead of settings?",
      timestamp: NOW - 84 * 60_000,
    }),
    message({
      id: "dm-alice-03",
      serverId: "libera",
      conversationId: "libera-dm-alice",
      sender: "shimeng",
      isOwn: true,
      content: "Yes — it is already there, with Command+Shift+M as a shortcut.",
      timestamp: NOW - 80 * 60_000,
    }),
  ],
  "oftc-dm-bob": [
    message({
      id: "dm-bob-01",
      serverId: "oftc",
      conversationId: "oftc-dm-bob",
      sender: "Bob",
      content: "My OFTC connection keeps reconnecting. Could you send me the diagnostic log?",
      timestamp: NOW - 121 * 60_000,
      translation: translation("我的 OFTC 连接一直在重连。能把诊断日志发给我吗？"),
    }),
    message({
      id: "dm-bob-02",
      serverId: "oftc",
      conversationId: "oftc-dm-bob",
      sender: "shimeng",
      isOwn: true,
      content: "I will export it after the demo — passwords and Authorization headers are redacted.",
      timestamp: NOW - 118 * 60_000,
      translation: translation("演示结束后我会导出——密码和 Authorization 头都会被脱敏。"),
    }),
  ],
};

export const demoProviders: ProviderConfig[] = [
  {
    id: "provider-deepl",
    kind: "deep_l",
    name: "DeepL",
    baseUrl: "https://api-free.deepl.com",
    model: null,
    enabled: true,
    isDefault: true,
    isFallback: false,
    hasSecret: true,
    config: { formality: "prefer_less" },
    capabilities: {
      detection: true,
      glossary: true,
      context: false,
      maxCharsPerRequest: 50_000,
      maxRequestsPerMinute: 120,
    },
  },
  {
    id: "provider-openai",
    kind: "open_ai_compatible",
    name: "OpenAI Compatible",
    baseUrl: "http://127.0.0.1:11434/v1",
    model: "gpt-5-mini",
    enabled: true,
    isDefault: false,
    isFallback: true,
    hasSecret: true,
    config: { temperature: 0.2 },
    capabilities: {
      detection: true,
      glossary: true,
      context: true,
      maxCharsPerRequest: 12_000,
      maxRequestsPerMinute: 60,
    },
  },
  {
    id: "provider-ollama",
    kind: "ollama",
    name: "Ollama · Local",
    baseUrl: "http://127.0.0.1:11434",
    model: "qwen3:8b",
    enabled: true,
    isDefault: false,
    isFallback: false,
    hasSecret: false,
    config: { keep_alive: "10m" },
    capabilities: {
      detection: true,
      glossary: false,
      context: true,
      maxCharsPerRequest: 8_000,
      maxRequestsPerMinute: null,
    },
  },
];

export const demoProviderHealth: Record<string, ProviderHealth> = {
  "provider-deepl": {
    providerId: "provider-deepl",
    status: "ok",
    message: "连接正常",
    latencyMs: 126,
  },
  "provider-openai": {
    providerId: "provider-openai",
    status: "error",
    message: "401 · 检查 API Key",
    latencyMs: 84,
  },
  "provider-ollama": {
    providerId: "provider-ollama",
    status: "ok",
    message: "本地运行中",
    latencyMs: 18,
  },
};

export const demoBootstrap: Bootstrap = {
  servers: demoServerViews,
  conversations: demoConversations,
  providers: demoProviders,
  preferences: demoPreferences,
};

export const demoSearchHits: SearchHit[] = Object.entries(demoMessagesByConversation).flatMap(
  ([conversationId, messages]) =>
    messages.map((item) => {
      const conversation = demoConversations.find((entry) => entry.id === conversationId);
      const server = demoServerViews.find((entry) => entry.config.id === item.serverId);
      return {
        message: item,
        conversationName: conversation?.name ?? conversationId,
        serverName: server?.config.name ?? item.serverId,
      };
    }),
);
