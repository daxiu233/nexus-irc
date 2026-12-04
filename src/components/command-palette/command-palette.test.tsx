import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { CommandPalette } from "@/components/command-palette/command-palette";
import * as api from "@/services/api";
import { useAppStore } from "@/stores/app-store";
import { useChatStore } from "@/stores/chat-store";
import type { SearchHit } from "@/types/ipc";

vi.mock("@/services/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/api")>()),
  searchMessages: vi.fn(),
}));

beforeAll(() => {
  Element.prototype.scrollIntoView ??= () => {};
});

function hit(id: string, content: string, translated: string): SearchHit {
  return {
    message: {
      id,
      serverId: "s1",
      conversationId: "c1",
      sender: "alice",
      senderUser: null,
      senderHost: null,
      kind: "privmsg",
      content,
      rawLine: null,
      timestamp: 1,
      serverMsgid: null,
      isOwn: false,
      isHistory: false,
      translation: {
        status: "success",
        content: translated,
        providerId: null,
        providerName: null,
        sourceLang: "en",
        targetLang: "zh-CN",
        error: null,
        model: null,
      },
    },
    conversationName: "#rust",
    serverName: "Libera",
  } as SearchHit;
}

describe("CommandPalette message search", () => {
  it("shows backend hits matched on the translation, including duplicates", async () => {
    vi.useFakeTimers();
    try {
      vi.mocked(api.searchMessages).mockResolvedValue([
        hit("m1", "the build is broken", "构建坏了"),
        hit("m2", "the build is broken", "构建坏了"),
      ]);
      useChatStore.setState({ conversations: [], servers: [] });
      useAppStore.setState({ commandPaletteOpen: true });
      render(<CommandPalette />);

      fireEvent.change(screen.getByRole("combobox"), { target: { value: "构建" } });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(300);
      });

      expect(screen.getAllByText(/构建/, { selector: "mark" })).toHaveLength(2);
    } finally {
      vi.useRealTimers();
      useAppStore.setState({ commandPaletteOpen: false });
    }
  });
});
