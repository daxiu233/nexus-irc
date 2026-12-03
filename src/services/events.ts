import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { isDesktopRuntime } from "@/services/api";
import { useChatStore } from "@/stores/chat-store";
import { useAppStore } from "@/stores/app-store";
import { notifyForMessage } from "@/services/notifications";
import type {
  ConnectionStatus,
  Conversation,
  Member,
  Message,
  ProviderHealth,
  TranslationView,
} from "@/types/ipc";

interface StatusEvent {
  serverId: string;
  status?: ConnectionStatus;
  state?: ConnectionStatus["state"];
  error?: string | null;
  since?: number;
}

interface TranslationEvent {
  messageId: string;
  translation: TranslationView;
}

interface MembersEvent {
  conversationId: string;
  members: Member[];
}

export async function subscribeToBackendEvents(): Promise<() => void> {
  if (!isDesktopRuntime()) return () => undefined;

  const unlisteners: UnlistenFn[] = [];

  unlisteners.push(
    await listen<StatusEvent>("irc://status", ({ payload }) => {
      const current = useChatStore
        .getState()
        .servers.find((server) => server.config.id === payload.serverId);
      const status: ConnectionStatus = payload.status ?? {
        serverId: payload.serverId,
        state: payload.state ?? current?.status.state ?? "disconnected",
        message: payload.error ?? null,
        since: payload.since ?? Date.now(),
      };
      useChatStore.getState().updateConnection(status);
    }),
  );

  unlisteners.push(
    await listen<Message>("irc://message", ({ payload }) => {
      useChatStore.getState().appendMessage(payload);
      void notifyForMessage(payload);
    }),
  );

  unlisteners.push(
    await listen<TranslationEvent>("irc://message-translation", ({ payload }) => {
      useChatStore
        .getState()
        .updateTranslation(payload.messageId, payload.translation);
    }),
  );

  unlisteners.push(
    await listen<Conversation>("irc://conversation", ({ payload }) => {
      useChatStore.getState().upsertConversation(payload);
    }),
  );

  unlisteners.push(
    await listen<MembersEvent>("irc://members", ({ payload }) => {
      useChatStore
        .getState()
        .updateMembers(payload.conversationId, payload.members);
    }),
  );

  unlisteners.push(
    await listen<ProviderHealth>("translation://provider-health", ({ payload }) => {
      useChatStore.getState().updateProviderHealth(payload);
    }),
  );

  unlisteners.push(
    await listen<{ title: string; body: string }>("app://notification", ({ payload }) => {
      useAppStore.getState().pushToast(`${payload.title} · ${payload.body}`);
    }),
  );

  return () => {
    for (const unlisten of unlisteners) unlisten();
  };
}
