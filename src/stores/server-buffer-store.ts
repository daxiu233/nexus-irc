import { create } from "zustand";
import { errorMessage } from "@/lib/errors";
import * as api from "@/services/api";
import { useChatStore } from "@/stores/chat-store";
import type { Message } from "@/types/ipc";

/** Most recent server-buffer lines kept in memory per server. */
export const SERVER_BUFFER_LIMIT = 1000;

export interface ServerBuffer {
  messages: Message[];
  hasMore: boolean;
  loading: boolean;
  loaded: boolean;
  error: string | null;
}

interface ServerBufferState {
  /** Server whose buffer replaces the chat view, or null. */
  openServerId: string | null;
  buffers: Record<string, ServerBuffer>;
  open: (serverId: string) => Promise<void>;
  close: () => void;
  loadOlder: (serverId: string) => Promise<void>;
  append: (message: Message) => void;
}

const EMPTY: ServerBuffer = {
  messages: [],
  hasMore: false,
  loading: false,
  loaded: false,
  error: null,
};

function mergeById(older: Message[], newer: Message[]): Message[] {
  const seen = new Set<string>();
  const merged: Message[] = [];
  for (const message of [...older, ...newer]) {
    if (seen.has(message.id)) continue;
    seen.add(message.id);
    merged.push(message);
  }
  merged.sort((left, right) => left.timestamp - right.timestamp);
  return merged;
}

export const useServerBufferStore = create<ServerBufferState>()((set, get) => ({
  openServerId: null,
  buffers: {},

  open: async (serverId) => {
    set({ openServerId: serverId });
    const current = get().buffers[serverId];
    if (current?.loaded || current?.loading) return;
    set((state) => ({
      buffers: {
        ...state.buffers,
        [serverId]: { ...(state.buffers[serverId] ?? EMPTY), loading: true, error: null },
      },
    }));
    try {
      const page = await api.listServerMessages(serverId);
      set((state) => {
        const live = state.buffers[serverId]?.messages ?? [];
        return {
          buffers: {
            ...state.buffers,
            [serverId]: {
              messages: mergeById(page.messages, live),
              hasMore: page.hasMore,
              loading: false,
              loaded: true,
              error: null,
            },
          },
        };
      });
    } catch (error) {
      set((state) => ({
        buffers: {
          ...state.buffers,
          [serverId]: {
            ...(state.buffers[serverId] ?? EMPTY),
            loading: false,
            error: errorMessage(error),
          },
        },
      }));
    }
  },

  close: () => set({ openServerId: null }),

  loadOlder: async (serverId) => {
    const current = get().buffers[serverId];
    if (!current || current.loading || !current.hasMore) return;
    const before = current.messages[0]?.timestamp ?? null;
    set((state) => ({
      buffers: { ...state.buffers, [serverId]: { ...current, loading: true } },
    }));
    try {
      const page = await api.listServerMessages(serverId, 100, before);
      set((state) => {
        const buffer = state.buffers[serverId] ?? EMPTY;
        return {
          buffers: {
            ...state.buffers,
            [serverId]: {
              ...buffer,
              messages: mergeById(page.messages, buffer.messages),
              hasMore: page.hasMore,
              loading: false,
            },
          },
        };
      });
    } catch (error) {
      set((state) => ({
        buffers: {
          ...state.buffers,
          [serverId]: {
            ...(state.buffers[serverId] ?? EMPTY),
            loading: false,
            error: errorMessage(error),
          },
        },
      }));
    }
  },

  append: (message) => {
    if (message.conversationId !== null) return;
    set((state) => {
      const buffer = state.buffers[message.serverId] ?? EMPTY;
      if (buffer.messages.some((entry) => entry.id === message.id)) return {};
      const messages = [...buffer.messages, message];
      const overflow = messages.length - SERVER_BUFFER_LIMIT;
      return {
        buffers: {
          ...state.buffers,
          [message.serverId]: {
            ...buffer,
            messages: overflow > 0 ? messages.slice(overflow) : messages,
            hasMore: buffer.hasMore || overflow > 0,
          },
        },
      };
    });
  },
}));

// Opening a conversation (sidebar, palette, shortcut, notification) or
// switching network leaves the server buffer.
useChatStore.subscribe((state, previous) => {
  if (
    state.activeConversationId !== previous.activeConversationId ||
    state.activeServerId !== previous.activeServerId
  ) {
    if (useServerBufferStore.getState().openServerId !== null) {
      useServerBufferStore.getState().close();
    }
  }
});
