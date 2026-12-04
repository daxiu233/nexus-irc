import { invoke, isTauri } from "@tauri-apps/api/core";
import type {
  Bootstrap,
  ConnectionTestResult,
  ConnectionStatus,
  Conversation,
  DraftTranslationRequest,
  JoinPartRequest,
  Member,
  MessagePage,
  Preferences,
  ProviderConfig,
  ProviderModelsRequest,
  ProviderHealth,
  ProviderInput,
  ProxyConfig,
  ProxyInput,
  ImportSummary,
  SearchHit,
  SendMessageRequest,
  ServerConfig,
  TranslationView,
  TranslationResult,
  TranslateMessageRequest,
} from "@/types/ipc";

let demoModulePromise: Promise<typeof import("@/mocks/demo")> | null = null;
function loadDemo() {
  return (demoModulePromise ??= import("@/mocks/demo"));
}

export function isDesktopRuntime(): boolean {
  return isTauri();
}

export function isDemoMode(): boolean {
  return !isDesktopRuntime();
}

export async function getBootstrap(): Promise<Bootstrap> {
  if (isDemoMode()) {
    const { demoBootstrap } = await loadDemo();
    return structuredClone(demoBootstrap);
  }

  return invoke<Bootstrap>("bootstrap");
}

export async function reorderConversations(
  serverId: string,
  orderedIds: string[],
): Promise<void> {
  if (isDemoMode()) return;
  await invoke("reorder_conversations", { serverId, orderedIds });
}

export async function openSettingsWindow(section?: string): Promise<void> {
  if (isDemoMode()) return;
  await invoke("open_settings_window", { section: section ?? null });
}

export async function importWorkspace(payload: string): Promise<ImportSummary> {
  if (isDemoMode()) {
    return { servers: 0, conversations: 0 };
  }
  return invoke<ImportSummary>("import_workspace", { payload });
}

export async function exportWorkspaceFile(path: string, payload: string): Promise<void> {
  if (isDemoMode()) return;
  await invoke("export_workspace_file", { path, payload });
}

export async function listMessages(
  conversationId: string,
  options: { limit?: number; before?: number | null } = {},
): Promise<MessagePage> {
  const limit = options.limit ?? 200;
  const before = options.before ?? null;

  if (isDemoMode()) {
    const { demoMessagesByConversation } = await loadDemo();
    const all = demoMessagesByConversation[conversationId] ?? [];
    const filtered =
      before === null ? all : all.filter((message) => message.timestamp < before);
    const start = Math.max(0, filtered.length - limit);
    return {
      messages: structuredClone(filtered.slice(start)),
      hasMore: start > 0,
    };
  }

  const page = await invoke<MessagePage>("list_messages", {
    conversationId,
    limit,
    before,
  });
  page.messages.sort((a, b) => a.timestamp - b.timestamp);
  return page;
}

/** Server buffer: the server's messages that belong to no conversation. */
export async function listServerMessages(
  serverId: string,
  limit = 100,
  before: number | null = null,
): Promise<MessagePage> {
  if (isDemoMode()) return { messages: [], hasMore: false };
  const page = await invoke<MessagePage>("list_server_messages", {
    serverId,
    limit,
    before,
  });
  page.messages.sort((a, b) => a.timestamp - b.timestamp);
  return page;
}

export async function listMembers(conversationId: string): Promise<Member[]> {
  if (isDemoMode()) {
    const { demoMembers } = await loadDemo();
    return structuredClone(demoMembers[conversationId] ?? []);
  }
  return invoke<Member[]>("list_members", { conversationId });
}

export async function sendMessage(request: SendMessageRequest): Promise<void> {
  if (isDemoMode()) return;
  await invoke("send_message", { request });
}

export async function sendRaw(serverId: string, line: string): Promise<void> {
  if (isDemoMode()) return;
  await invoke("send_raw", { serverId, line });
}

export async function joinChannel(request: JoinPartRequest): Promise<void> {
  if (isDemoMode()) return;
  await invoke("join_channel", { request });
}

export async function partChannel(request: JoinPartRequest): Promise<void> {
  if (isDemoMode()) return;
  await invoke("part_channel", { request });
}

export async function connectServer(serverId: string): Promise<void> {
  if (isDemoMode()) return;
  await invoke("connect_server", { serverId });
}

export async function disconnectServer(serverId: string): Promise<void> {
  if (isDemoMode()) return;
  await invoke("disconnect_server", { serverId });
}

export async function createServer(server: ServerConfig): Promise<ServerConfig> {
  if (isDemoMode()) {
    return {
      ...structuredClone(server),
      id: server.id || `demo-${Date.now()}`,
    };
  }
  return invoke<ServerConfig>("create_server", { server });
}

export async function testServerConnection(
  server: ServerConfig,
): Promise<ConnectionTestResult> {
  if (isDemoMode()) {
    await new Promise((resolve) => setTimeout(resolve, 720));
    return {
      latencyMs: 54 + Math.round(Math.random() * 88),
      tls: server.tls,
      proxy: Boolean(server.proxyId),
    };
  }
  return invoke<ConnectionTestResult>("test_server_connection", { server });
}

export async function setServerSecret(
  serverId: string,
  kind: "server_password" | "nick_password" | "sasl_password",
  secret: string,
): Promise<void> {
  if (isDemoMode()) return;
  await invoke("set_server_secret", { serverId, kind, secret });
}

export async function updateServer(server: ServerConfig): Promise<ServerConfig> {
  if (isDemoMode()) return structuredClone(server);
  return invoke<ServerConfig>("update_server", { server });
}

export async function deleteServer(serverId: string): Promise<void> {
  if (isDemoMode()) return;
  await invoke("delete_server", { serverId });
}

export async function listProxies(): Promise<ProxyConfig[]> {
  if (isDemoMode()) return [];
  return invoke<ProxyConfig[]>("list_proxies");
}

export async function saveProxy(input: ProxyInput): Promise<ProxyConfig> {
  if (isDemoMode()) {
    return {
      id: input.id ?? `proxy-${Date.now()}`,
      kind: input.kind,
      host: input.host,
      port: input.port,
      username: input.username,
      hasPassword: false,
      enabled: input.enabled,
    };
  }
  return invoke<ProxyConfig>("save_proxy", { input });
}

export async function deleteProxy(proxyId: string): Promise<void> {
  if (isDemoMode()) return;
  await invoke("delete_proxy", { proxyId });
}

export async function setProxySecret(proxyId: string, secret: string): Promise<void> {
  if (isDemoMode()) return;
  await invoke("set_proxy_secret", { proxyId, secret });
}

export async function translateMessage(
  request: TranslateMessageRequest,
): Promise<TranslationView | void> {
  if (isDemoMode()) return;
  return invoke<TranslationView>("translate_message", { request });
}

export async function translateDraft(
  request: DraftTranslationRequest,
): Promise<TranslationResult> {
  if (isDemoMode()) {
    const { demoProviders } = await loadDemo();
    await new Promise((resolve) => setTimeout(resolve, 640));
    const provider = demoProviders.find((entry) => entry.id === "provider-deepl") ?? demoProviders[0];
    return {
      text: mockDraftTranslation(request.text, request.targetLang),
      detectedSourceLang: /[\u3400-\u9fff]/.test(request.text) ? "zh" : "en",
      providerId: provider.id,
      providerName: provider.name,
      model: provider.model,
      latencyMs: 186,
    };
  }

  return invoke<TranslationResult>("translate_draft", { request });
}

export async function searchMessages(
  query: string,
  conversationId?: string,
): Promise<SearchHit[]> {
  const normalized = query.trim().toLocaleLowerCase();
  if (!normalized) return [];

  if (isDemoMode()) {
    const { demoSearchHits } = await loadDemo();
    await new Promise((resolve) => setTimeout(resolve, 90));
    return structuredClone(
      demoSearchHits.filter(
        (hit) =>
          (!conversationId || hit.message.conversationId === conversationId) &&
          (hit.message.content.toLocaleLowerCase().includes(normalized) ||
            (hit.message.translation?.content ?? "").toLocaleLowerCase().includes(normalized)),
      ),
    );
  }

  return invoke<SearchHit[]>("search_messages", {
    query,
    conversationId: conversationId ?? null,
    limit: 40,
  });
}

export async function setPreference(key: keyof Preferences, value: unknown): Promise<void> {
  if (isDemoMode()) return;
  await invoke("set_preference", { key, value });
}

export async function savePreferences(preferences: Preferences): Promise<void> {
  if (isDemoMode()) return;
  await invoke("save_preferences", { preferences });
}

export async function setConversationTranslation(input: {
  conversationId: string;
  enabled: boolean;
  targetLang: string | null;
  displayMode: Conversation["displayMode"];
  providerId: string | null;
  contextEnabled: boolean;
}): Promise<void> {
  if (isDemoMode()) return;
  await invoke("set_conversation_translation", input);
}

/** Persists the read marker so unread counts survive a restart. */
export async function markRead(conversationId: string, readAt: number | null = null): Promise<void> {
  if (isDemoMode()) return;
  await invoke("mark_read", { conversationId, readAt });
}

export async function setFavorite(conversationId: string, favorite: boolean): Promise<void> {
  if (isDemoMode()) return;
  await invoke<Conversation>("set_favorite", { conversationId, favorite });
}

export async function getProviderHealth(): Promise<ProviderHealth[]> {
  if (isDemoMode()) {
    const { demoProviderHealth } = await loadDemo();
    return structuredClone(Object.values(demoProviderHealth));
  }
  return invoke<ProviderHealth[]>("list_provider_health");
}

export async function testProvider(providerId: string): Promise<ProviderHealth> {
  if (isDemoMode()) {
    const { demoProviderHealth } = await loadDemo();
    await new Promise((resolve) => setTimeout(resolve, 850));
    const existing = demoProviderHealth[providerId];
    if (existing?.status === "error") return structuredClone(existing);
    return {
      providerId,
      status: "ok",
      message: "连接正常",
      latencyMs: 92 + Math.round(Math.random() * 80),
    };
  }
  return invoke<ProviderHealth>("test_provider", { providerId });
}

export async function listProviderModels(
  request: ProviderModelsRequest,
): Promise<string[]> {
  if (isDemoMode()) {
    await new Promise((resolve) => setTimeout(resolve, 650));
    return request.kind === "ollama"
      ? ["llama3.1:latest", "qwen2.5:7b", "mistral:7b"]
      : ["gpt-4o-mini", "gpt-4.1-mini", "o4-mini"];
  }
  return invoke<string[]>("list_provider_models", { request });
}

export async function saveProvider(input: ProviderInput): Promise<ProviderConfig> {
  if (isDemoMode()) {
    const provider: ProviderConfig = {
      id: input.id ?? `provider-custom-${Date.now()}`,
      kind: input.kind,
      name: input.name,
      baseUrl: input.baseUrl,
      model: input.model,
      enabled: input.enabled,
      isDefault: input.isDefault,
      isFallback: input.isFallback,
      hasSecret: false,
      config: input.config,
      capabilities: {
        detection: true,
        glossary: false,
        context: input.kind !== "deep_l",
        maxCharsPerRequest: null,
        maxRequestsPerMinute: null,
      },
    };
    return provider;
  }
  return invoke<ProviderConfig>("save_provider", { input });
}

export async function deleteProvider(providerId: string): Promise<void> {
  if (isDemoMode()) return;
  await invoke("delete_provider", { providerId });
}

export async function setProviderSecret(providerId: string, secret: string): Promise<void> {
  if (isDemoMode()) return;
  await invoke("set_provider_secret", { input: { providerId, secret } });
}

export async function setConnectionState(
  serverId: string,
  state: ConnectionStatus["state"],
  message: string | null = null,
): Promise<ConnectionStatus | void> {
  if (isDemoMode()) {
    return {
      serverId,
      state,
      message,
      since: Date.now(),
    };
  }
  if (state === "connected") {
    return connectServer(serverId);
  }
  return disconnectServer(serverId);
}

function mockDraftTranslation(text: string, targetLang: string): string {
  const samples: Record<string, string> = {
    "你好，有人知道如何配置 SASL 吗？":
      "Hello, does anyone know how to configure SASL?",
    "有人知道如何解决这个连接问题吗？":
      "Does anyone know how to solve this connection issue?",
    "谢谢，明天见。": "Thanks, see you tomorrow.",
    "这个频道有人吗？": "Is anyone in this channel?",
  };
  if (targetLang === "en" && samples[text.trim()]) {
    return samples[text.trim()];
  }

  if (targetLang === "en") {
    const translated = text
      .replaceAll("翻译", "translate")
      .replaceAll("消息", "messages")
      .replaceAll("频道", "channel")
      .replaceAll("你好", "Hello")
      .replaceAll("谢谢", "Thanks")
      .replaceAll("明天", "tomorrow")
      .replaceAll("今天", "today")
      .replaceAll("，", ", ")
      .replaceAll("。", ".")
      .replaceAll("？", "?")
      .replaceAll("！", "!");
    return /[\u3400-\u9fff]/.test(translated)
      ? `Translation preview: ${translated}`
      : translated;
  }

  if (/^[\x00-\x7F\s]*$/.test(text)) {
    return `译文预览：${text}`;
  }

  return `Translation preview: ${text}`;
}
