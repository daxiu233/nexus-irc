import { describe, expect, it } from "vitest";
import { quickSwitchTargets } from "@/lib/quick-switch";
import type { Conversation, ServerView } from "@/types/ipc";

function server(id: string): ServerView {
  return { config: { id } } as ServerView;
}

function conversation(
  id: string,
  serverId: string,
  sortOrder: number,
  extra: Partial<Conversation> = {},
): Conversation {
  return {
    id,
    serverId,
    kind: "channel",
    name: `#${id}`,
    nameKey: `#${id}`,
    topic: null,
    isJoined: true,
    isFavorite: false,
    sortOrder,
    unreadCount: 0,
    mentionCount: 0,
    translationEnabled: false,
    targetLang: null,
    displayMode: "original",
    providerId: null,
    contextEnabled: false,
    ...extra,
  };
}

describe("quickSwitchTargets", () => {
  const servers = [server("libera"), server("oftc")];

  it("orders favourites by server first, then by in-server rank", () => {
    const targets = quickSwitchTargets(
      servers,
      [
        conversation("oftc-a", "oftc", 0, { isFavorite: true }),
        conversation("libera-b", "libera", 5, { isFavorite: true }),
        conversation("libera-a", "libera", 1, { isFavorite: true }),
      ],
      "libera",
    );
    expect(targets.map((entry) => entry.id)).toEqual(["libera-a", "libera-b", "oftc-a"]);
  });

  it("falls back to the active server's channels then DMs", () => {
    const targets = quickSwitchTargets(
      servers,
      [
        conversation("dm", "libera", 0, { kind: "dm" }),
        conversation("chan-2", "libera", 2),
        conversation("chan-1", "libera", 1),
        conversation("other", "oftc", 0),
      ],
      "libera",
    );
    expect(targets.map((entry) => entry.id)).toEqual(["chan-1", "chan-2", "dm"]);
  });
});
