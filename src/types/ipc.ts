export type ConnectionState =
  | "disconnected"
  | "connecting"
  | "authenticating"
  | "connected"
  | "reconnecting"
  | "error";

export type AuthMethod =
  | "none"
  | "sasl_plain"
  | "sasl_external"
  | "nick_serv"
  | "server_pass";

export type ConversationKind = "channel" | "dm";

export type DisplayMode = "original" | "translated" | "bilingual" | "hover";

export type MessageKind =
  | "privmsg"
  | "notice"
  | "action"
  | "join"
  | "part"
  | "quit"
  | "nick"
  | "mode"
  | "topic"
  | "kick"
  | "server"
  | "error"
  | "ctcp";

export type TranslationStatus =
  | "pending"
  | "success"
  | "error"
  | "cancelled"
  | "skipped";

export type ProviderKind =
  | "deep_l"
  | "google_cloud"
  | "open_ai"
  | "open_ai_compatible"
  | "ollama"
  | "libre_translate";

export type ProviderHealthStatus = "unknown" | "ok" | "error";
export type Theme = "light" | "dark" | "system";
export type Density = "compact" | "comfortable";

export interface ProxyConfig {
  id: string;
  kind: string;
  host: string;
  port: number;
  username: string | null;
  hasPassword: boolean;
  enabled: boolean;
}

export type ProxyKind = "socks5" | "http_connect";

export interface ProxyInput {
  id: string | null;
  kind: ProxyKind;
  host: string;
  port: number;
  username: string | null;
  enabled: boolean;
}

export interface ServerConfig {
  id: string;
  name: string;
  host: string;
  port: number;
  tls: boolean;
  tlsServerName: string | null;
  nick: string;
  altNicks: string[];
  username: string;
  realname: string;
  authMethod: AuthMethod;
  saslAccount: string | null;
  saslMechanism: string | null;
  hasNickPassword: boolean;
  hasServerPassword: boolean;
  autoConnect: boolean;
  clientCertPath: string | null;
  proxyId: string | null;
  /** Sustained interval between outbound lines (flood control), in ms. */
  sendIntervalMs: number;
  autoJoinChannels: string[];
  encoding: string;
}

export interface ConnectionTestResult {
  latencyMs: number;
  tls: boolean;
  proxy: boolean;
}

export interface ConnectionStatus {
  serverId: string;
  state: ConnectionState;
  message: string | null;
  since: number;
}

export interface ServerView {
  config: ServerConfig;
  status: ConnectionStatus;
  unreadCount: number;
  mentionCount: number;
}

export interface Conversation {
  id: string;
  serverId: string;
  kind: ConversationKind;
  name: string;
  nameKey: string;
  topic: string | null;
  isJoined: boolean;
  isFavorite: boolean;
  sortOrder: number;
  unreadCount: number;
  mentionCount: number;
  translationEnabled: boolean;
  targetLang: string | null;
  displayMode: DisplayMode;
  providerId: string | null;
  contextEnabled: boolean;
}

export interface Member {
  nick: string;
  nickKey: string;
  prefix: string;
  account: string | null;
  away: boolean | null;
}

export interface TranslationView {
  status: TranslationStatus;
  content: string | null;
  providerId: string | null;
  providerName: string | null;
  sourceLang: string | null;
  targetLang: string | null;
  error: string | null;
  model: string | null;
}

export interface Message {
  id: string;
  serverId: string;
  conversationId: string | null;
  sender: string | null;
  senderUser: string | null;
  senderHost: string | null;
  kind: MessageKind;
  content: string;
  rawLine: string | null;
  timestamp: number;
  serverMsgid: string | null;
  isOwn: boolean;
  isHistory: boolean;
  translation: TranslationView | null;
}

export interface MessagePage {
  messages: Message[];
  hasMore: boolean;
}

export interface SearchHit {
  message: Message;
  conversationName: string;
  serverName: string;
}

export interface ProviderCapabilities {
  detection: boolean;
  glossary: boolean;
  context: boolean;
  maxCharsPerRequest: number | null;
  maxRequestsPerMinute: number | null;
}

export interface ProviderConfig {
  id: string;
  kind: ProviderKind;
  name: string;
  baseUrl: string | null;
  model: string | null;
  enabled: boolean;
  isDefault: boolean;
  isFallback: boolean;
  hasSecret: boolean;
  config: Record<string, unknown>;
  capabilities: ProviderCapabilities;
}

export interface ProviderModelsRequest {
  id: string | null;
  kind: ProviderKind;
  baseUrl: string | null;
  secret: string | null;
  config: Record<string, unknown>;
}

export interface ProviderHealth {
  providerId: string;
  status: ProviderHealthStatus;
  message: string | null;
  latencyMs: number | null;
}

export interface Preferences {
  theme: Theme;
  density: Density;
  uiLanguage: string;
  memberPanelVisible: boolean;
  showSystemMessages: boolean;
  sendOnEnter: boolean;
  defaultDisplayMode: DisplayMode;
  onboardingCompleted: boolean;
  lastServerId: string | null;
  lastConversationId: string | null;
  channelWidth: number;
  memberWidth: number;
  notificationsEnabled: boolean;
  allowCloudTranslation?: boolean;
}

export interface Bootstrap {
  servers: ServerView[];
  conversations: Conversation[];
  providers: ProviderConfig[];
  preferences: Preferences;
}

export interface ImportSummary {
  servers: number;
  conversations: number;
}

export interface DraftTranslationRequest {
  text: string;
  sourceLang: string | null;
  targetLang: string;
  providerId: string | null;
}

export interface TranslateMessageRequest {
  messageId: string;
  providerId: string | null;
  targetLang: string | null;
  force: boolean;
}

export interface SendMessageRequest {
  serverId: string;
  target: string;
  text: string;
}

export interface JoinPartRequest {
  serverId: string;
  channel: string;
}

export interface ProviderInput {
  id: string | null;
  kind: ProviderKind;
  name: string;
  baseUrl: string | null;
  model: string | null;
  enabled: boolean;
  isDefault: boolean;
  isFallback: boolean;
  config: Record<string, unknown>;
}

export interface ProviderSecretInput {
  providerId: string;
  secret: string;
}

export interface TranslationResult {
  text: string;
  detectedSourceLang: string | null;
  providerId: string;
  providerName: string;
  model: string | null;
  latencyMs: number;
}

export type AppError = {
  code: string;
  message: string;
  details?: unknown;
};

export interface LayoutPreferences {
  channelWidth: number;
  memberWidth: number;
  memberPanelVisible: boolean;
  channelSidebarVisible: boolean;
}
