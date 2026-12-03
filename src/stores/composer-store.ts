import { create } from "zustand";

const HISTORY_LIMIT = 100;

interface ComposerState {
  /** Unsent text per conversation, kept across channel switches. */
  drafts: Record<string, string>;
  /** Sent-message history per conversation (oldest first) for ↑/↓ recall. */
  history: Record<string, string[]>;
  setDraft: (conversationId: string, text: string) => void;
  pushHistory: (conversationId: string, text: string) => void;
}

export const useComposerStore = create<ComposerState>()((set) => ({
  drafts: {},
  history: {},

  setDraft: (conversationId, text) => {
    set((state) => {
      if ((state.drafts[conversationId] ?? "") === text) return state;
      const drafts = { ...state.drafts };
      if (text) drafts[conversationId] = text;
      else delete drafts[conversationId];
      return { drafts };
    });
  },

  pushHistory: (conversationId, text) => {
    set((state) => {
      const current = state.history[conversationId] ?? [];
      if (current.at(-1) === text) return state;
      return {
        history: {
          ...state.history,
          [conversationId]: [...current, text].slice(-HISTORY_LIMIT),
        },
      };
    });
  },
}));
