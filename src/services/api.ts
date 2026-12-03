import { invoke, isTauri } from "@tauri-apps/api/core";
import {
  demoBootstrap,
  demoMembers,
  demoMessagesByConversation,
  demoProviderHealth,
  demoProviders,
  demoSearchHits,
} from "@/mocks/demo";
import type {
  Bootstrap,
  ConnectionStatus,
  Conversation,
  DraftTranslationRequest,
  JoinPartRequest,
  Member,
  Message,
  MessagePage,
  Preferences,
  ProviderConfig,
  ProviderHealth,
  ProviderInput,
  SearchHit,
  SendMessageRequest,
  TranslationView,
  TranslationResult,
  TranslateMessageRequest,
} from "@/types/ipc";

export function isDesktopRuntime(): boolean {
  return isTauri();
}

export function isDemoMode(): boolean {
  return !isDesktopRuntime();
}

export async function getBootstrap(): Promise<Bootstrap> {
  if (isDemoMode()) {
    return structuredClone(demoBootstrap);
  }

  return invoke<Bootstrap>("bootstrap");
}

export async function listMessages(conversationId: string): Promise<MessagePage> {
  if (isDemoMode()) {
    return {
      messages: structuredClone(demoMessagesByConversation[conversationId] ?? []),
      hasMore: false,
    };
  }

  return invoke<MessagePage>("list_messages", {
    conversationId,
    limit: 200,
    before: null,
  });
}

export async function listMembers(conversationId: string): Promise<Member[]> {
  if (isDemoMode()) {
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

export async function getProviderHealth(): Promise<ProviderHealth[]> {
  if (isDemoMode()) {
    return structuredClone(Object.values(demoProviderHealth));
  }
  return invoke<ProviderHealth[]>("list_provider_health");
}

export async function testProvider(providerId: string): Promise<ProviderHealth> {
  if (isDemoMode()) {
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
  if (targetLang === "en") {
    return text
      .replaceAll("翻译", "translate")
      .replaceAll("消息", "messages")
      .replaceAll("频道", "channel")
      .replaceAll("你好", "Hello")
      .replaceAll("谢谢", "Thanks")
      .replaceAll("明天", "tomorrow")
      .replaceAll("今天", "today");
  }

  if (/^[\x00-\x7F\s]*$/.test(text)) {
    return `译文预览：${text}`;
  }

  return `Translation preview: ${text}`;
}

export const mockMessagesForSearch: Message[] = structuredClone(
  Object.values(demoMessagesByConversation).flat(),
);
