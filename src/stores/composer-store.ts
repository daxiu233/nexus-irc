import { create } from "zustand";

const HISTORY_LIMIT = 100;

interface ComposerState {
  /** Unsent text per conversation, kept across channel switches. */
  drafts: Record<string, string>;
  /** Sent-message history per conversation (oldest first) for ↑/↓ recall. */
  history: Record<string, string[]>;
  /**
   * Conversation ids that were replaced by another id (a locally opened DM
   * swapped for the backend's real conversation). Writes addressed to the
   * old id, e.g. from a send that resolves after the swap, follow the alias.
   */
  aliases: Record<string, string>;
  setDraft: (conversationId: string, text: string) => void;
  pushHistory: (conversationId: string, text: string) => void;
  /** Carry the draft and send history of `fromId` over to `toId`. */
  moveConversation: (fromId: string, toId: string) => void;
}

function resolveId(aliases: Record<string, string>, conversationId: string): string {
  let id = conversationId;
  for (let hops = 0; hops < 8 && aliases[id]; hops += 1) id = aliases[id];
  return id;
}

export const useComposerStore = create<ComposerState>()((set) => ({
  drafts: {},
  history: {},
  aliases: {},

  setDraft: (conversationId, text) => {
    set((state) => {
      const id = resolveId(state.aliases, conversationId);
      if ((state.drafts[id] ?? "") === text) return state;
      const drafts = { ...state.drafts };
      if (text) drafts[id] = text;
      else delete drafts[id];
      return { drafts };
    });
  },

  pushHistory: (conversationId, text) => {
    set((state) => {
      const id = resolveId(state.aliases, conversationId);
      const current = state.history[id] ?? [];
      if (current.at(-1) === text) return state;
      return {
        history: {
          ...state.history,
          [id]: [...current, text].slice(-HISTORY_LIMIT),
        },
      };
    });
  },

  moveConversation: (fromId, toId) => {
    if (fromId === toId) return;
    set((state) => {
      const drafts = { ...state.drafts };
      const history = { ...state.history };
      const draft = drafts[fromId];
      delete drafts[fromId];
      if (draft && !drafts[toId]) drafts[toId] = draft;
      const moved = history[fromId];
      delete history[fromId];
      if (moved?.length) {
        history[toId] = [...(history[toId] ?? []), ...moved].slice(-HISTORY_LIMIT);
      }
      return { drafts, history, aliases: { ...state.aliases, [fromId]: toId } };
    });
  },
}));
