// Auto-generated from Rust IPC definitions via `ts-rs`.
// Run `pnpm gen:types` (or `UPDATE_TS_BINDINGS=1 cargo test ipc_typescript_bindings_are_up_to_date`) to regenerate.

export type ConnectionState = "disconnected" | "connecting" | "authenticating" | "connected" | "reconnecting" | "error";

export type AuthMethod = "none" | "sasl_plain" | "sasl_external" | "nick_serv" | "server_pass";

export type ConversationKind = "channel" | "dm";

export type DisplayMode = "original" | "translated" | "bilingual" | "hover";

export type MessageKind = "privmsg" | "notice" | "action" | "join" | "part" | "quit" | "nick" | "mode" | "topic" | "kick" | "server" | "error" | "ctcp";

export type TranslationStatus = "pending" | "success" | "error" | "cancelled" | "skipped";

export type ProviderKind = "deep_l" | "google_cloud" | "open_ai" | "open_ai_compatible" | "ollama" | "libre_translate";

export type ProviderHealthStatus = "unknown" | "ok" | "error";

export type Theme = "light" | "dark" | "system";

export type Density = "compact" | "comfortable";

export type ProxyKind = "socks5" | "http_connect";

export type ProxyConfig = { id: string, kind: ProxyKind, host: string, port: number, username: string | null, hasPassword: boolean, enabled: boolean, };

export type ProxyInput = { id: string | null, kind: ProxyKind, host: string, port: number, username: string | null, enabled: boolean, };

export type ServerConfig = { id: string, name: string, host: string, port: number, tls: boolean, tlsServerName: string | null, nick: string, altNicks: Array<string>, autoJoinChannels: Array<string>, encoding: string, username: string, realname: string, authMethod: AuthMethod, saslAccount: string | null, saslMechanism: string | null, hasNickPassword: boolean, hasServerPassword: boolean, autoConnect: boolean, clientCertPath: string | null, proxyId: string | null, 
/**
 * Sustained interval between outbound lines once the initial burst is
 * spent (flood control). Clamped to `SEND_INTERVAL_RANGE_MS`.
 */
sendIntervalMs: number, };

export type ConnectionTestResult = { latencyMs: number, tls: boolean, proxy: boolean, };

export type ConnectionStatus = { serverId: string, state: ConnectionState, message: string | null, since: number, };

export type ServerView = { config: ServerConfig, status: ConnectionStatus, unreadCount: number, mentionCount: number, };

export type Conversation = { id: string, serverId: string, kind: ConversationKind, name: string, nameKey: string, topic: string | null, isJoined: boolean, isFavorite: boolean, sortOrder: number, unreadCount: number, mentionCount: number, translationEnabled: boolean, targetLang: string | null, displayMode: DisplayMode, providerId: string | null, contextEnabled: boolean, };

export type Member = { nick: string, nickKey: string, prefix: string, account: string | null, away: boolean | null, };

export type TranslationView = { status: TranslationStatus, content: string | null, providerId: string | null, providerName: string | null, sourceLang: string | null, targetLang: string | null, error: string | null, model: string | null, };

export type Message = { id: string, serverId: string, conversationId: string | null, sender: string | null, senderUser: string | null, senderHost: string | null, kind: MessageKind, content: string, rawLine: string | null, timestamp: number, serverMsgid: string | null, isOwn: boolean, isHistory: boolean, translation: TranslationView | null, };

export type MessagePage = { messages: Array<Message>, hasMore: boolean, };

export type SearchHit = { message: Message, conversationName: string, serverName: string, };

export type ProviderCapabilities = { detection: boolean, glossary: boolean, context: boolean, maxCharsPerRequest: number | null, maxRequestsPerMinute: number | null, };

export type ProviderConfig = { id: string, kind: ProviderKind, name: string, baseUrl: string | null, model: string | null, enabled: boolean, isDefault: boolean, isFallback: boolean, hasSecret: boolean, config: Record<string, unknown>, capabilities: ProviderCapabilities, };

export type ProviderModelsRequest = { id: string | null, kind: ProviderKind, baseUrl: string | null, secret: string | null, config: Record<string, unknown>, };

export type ProviderHealth = { providerId: string, status: ProviderHealthStatus, message: string | null, latencyMs: number | null, };

export type Preferences = { theme: Theme, density: Density, uiLanguage: string, memberPanelVisible: boolean, showSystemMessages: boolean, sendOnEnter: boolean, defaultDisplayMode: DisplayMode, onboardingCompleted: boolean, lastServerId: string | null, lastConversationId: string | null, channelWidth: number, memberWidth: number, notificationsEnabled: boolean, allowCloudTranslation: boolean, };

export type Bootstrap = { servers: Array<ServerView>, conversations: Array<Conversation>, providers: Array<ProviderConfig>, preferences: Preferences, };

export type ImportSummary = { servers: number, conversations: number, };

export type DraftTranslationRequest = { text: string, sourceLang: string | null, targetLang: string, providerId: string | null, };

export type TranslateMessageRequest = { messageId: string, providerId: string | null, targetLang: string | null, force: boolean, };

export type SendMessageRequest = { serverId: string, target: string, text: string, };

export type JoinPartRequest = { serverId: string, channel: string, };

export type ProviderInput = { id: string | null, kind: ProviderKind, name: string, baseUrl: string | null, model: string | null, enabled: boolean, isDefault: boolean, isFallback: boolean, config: Record<string, unknown>, };

export type ProviderSecretInput = { providerId: string, secret: string, };

export type TranslationResult = { text: string, detectedSourceLang: string | null, providerId: string, providerName: string, model: string | null, latencyMs: number, };

export type AppError = { code: string, message: string, details: string | null, };

export type StatusEventPayload = { status: ConnectionStatus, };

export type TranslationEventPayload = { messageId: string, translation: TranslationView, };

export type MembersEventPayload = { conversationId: string, members: Array<Member>, };

export type MembersDeltaEventPayload = { conversationId: string, upserted: Array<Member>, removed: Array<string>, };

export interface LayoutPreferences {
  channelWidth: number;
  memberWidth: number;
  memberPanelVisible: boolean;
  channelSidebarVisible: boolean;
}
