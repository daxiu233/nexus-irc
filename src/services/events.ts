import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { isDesktopRuntime } from "@/services/api";
import { useChatStore } from "@/stores/chat-store";
import { useServerBufferStore } from "@/stores/server-buffer-store";
import { useAppStore } from "@/stores/app-store";
import { notifyForMessage } from "@/services/notifications";
import { announcementFor, useAnnouncer } from "@/services/announcer";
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

interface MembersDeltaEvent {
  conversationId: string;
  upserted: Member[];
  removed: string[];
}

type Registration = () => Promise<UnlistenFn>;

/** Upper bound for events queued while bootstrap is in flight (or failed). */
const MAX_PENDING_EVENTS = 5000;

/**
 * Register several Tauri listeners concurrently. If any registration fails,
 * every listener that did register is removed before the error is rethrown,
 * so a partial failure never leaks handlers.
 */
export async function registerAll(registrations: Registration[]): Promise<() => void> {
  const results = await Promise.allSettled(registrations.map((register) => register()));
  const unlisteners = results.flatMap((result) =>
    result.status === "fulfilled" ? [result.value] : [],
  );
  const dispose = () => {
    for (const unlisten of unlisteners.splice(0)) {
      try {
        unlisten();
      } catch {
        // Ignore teardown errors.
      }
    }
  };
  const failure = results.find(
    (result): result is PromiseRejectedResult => result.status === "rejected",
  );
  if (failure) {
    dispose();
    throw failure.reason;
  }
  return dispose;
}

function announceMessage(message: Message): void {
  const chat = useChatStore.getState();
  const conversation = chat.conversations.find(
    (entry) => entry.id === message.conversationId,
  );
  const server = chat.servers.find((entry) => entry.config.id === message.serverId);
  const text = announcementFor(message, conversation, server?.config.nick ?? "");
  if (text) useAnnouncer.getState().announce(text);
}

export async function subscribeToBackendEvents(): Promise<() => void> {
  if (!isDesktopRuntime()) return () => undefined;

  // Events that arrive while the workspace is still bootstrapping would be
  // overwritten by the bootstrap's set({ conversations, ... }). Queue them
  // and replay them in order once initialization has finished.
  const pending: Array<() => void> = [];
  const run = (handler: () => void) => {
    if (useChatStore.getState().initialized) handler();
    else if (pending.length < MAX_PENDING_EVENTS) pending.push(handler);
  };
  const flush = () => {
    while (pending.length > 0) pending.shift()?.();
  };
  const unsubscribeInit = useChatStore.subscribe((state, previous) => {
    if (state.initialized && !previous.initialized) flush();
  });

  let disposeListeners: () => void;
  try {
    disposeListeners = await registerAll([
      () =>
        listen<StatusEvent>("irc://status", ({ payload }) =>
          run(() => {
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
        ),
      () =>
        listen<Message>("irc://message", ({ payload }) =>
          run(() => {
            if (payload.conversationId === null) {
              useServerBufferStore.getState().append(payload);
              return;
            }
            useChatStore.getState().appendMessage(payload);
            void notifyForMessage(payload);
            announceMessage(payload);
          }),
        ),
      () =>
        listen<TranslationEvent>("irc://message-translation", ({ payload }) =>
          run(() => {
            useChatStore
              .getState()
              .updateTranslation(payload.messageId, payload.translation);
          }),
        ),
      () =>
        listen<Conversation>("irc://conversation", ({ payload }) =>
          run(() => useChatStore.getState().upsertConversation(payload)),
        ),
      () =>
        listen<MembersEvent>("irc://members", ({ payload }) =>
          run(() =>
            useChatStore
              .getState()
              .updateMembers(payload.conversationId, payload.members),
          ),
        ),
      () =>
        listen<MembersDeltaEvent>("irc://members-delta", ({ payload }) =>
          run(() =>
            useChatStore
              .getState()
              .applyMemberDelta(payload.conversationId, payload.upserted, payload.removed),
          ),
        ),
      () =>
        listen("irc://members-resync", () =>
          run(() => void useChatStore.getState().resyncMembers()),
        ),
      () =>
        listen<ProviderHealth>("translation://provider-health", ({ payload }) =>
          run(() => useChatStore.getState().updateProviderHealth(payload)),
        ),
      () =>
        listen<{ title: string; body: string }>("app://notification", ({ payload }) => {
          useAppStore.getState().pushToast(`${payload.title} · ${payload.body}`);
        }),
    ]);
  } catch (error) {
    unsubscribeInit();
    throw error;
  }

  // Initialization may have completed while listeners were registering.
  if (useChatStore.getState().initialized) flush();

  return () => {
    unsubscribeInit();
    pending.length = 0;
    disposeListeners();
  };
}
