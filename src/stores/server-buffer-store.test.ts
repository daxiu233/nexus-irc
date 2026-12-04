import { beforeEach, describe, expect, it, vi } from "vitest";
import * as api from "@/services/api";
import { SERVER_BUFFER_LIMIT, useServerBufferStore } from "@/stores/server-buffer-store";
import { useChatStore } from "@/stores/chat-store";
import type { Message } from "@/types/ipc";

function serverMessage(id: string, timestamp: number, serverId = "s1"): Message {
  return {
    id,
    serverId,
    conversationId: null,
    sender: null,
    senderUser: null,
    senderHost: null,
    kind: "server",
    content: `line ${id}`,
    rawLine: null,
    timestamp,
    serverMsgid: null,
    isOwn: false,
    isHistory: false,
    translation: null,
  };
}

describe("server buffer store", () => {
  beforeEach(() => {
    useServerBufferStore.setState({ openServerId: null, buffers: {} });
    vi.restoreAllMocks();
  });

  it("loads history on open and merges live lines without duplicates", async () => {
    useServerBufferStore.getState().append(serverMessage("live", 30));
    vi.spyOn(api, "listServerMessages").mockResolvedValue({
      messages: [serverMessage("a", 10), serverMessage("b", 20)],
      hasMore: true,
    });
    await useServerBufferStore.getState().open("s1");
    const buffer = useServerBufferStore.getState().buffers.s1;
    expect(useServerBufferStore.getState().openServerId).toBe("s1");
    expect(buffer.messages.map((message) => message.id)).toEqual(["a", "b", "live"]);
    expect(buffer.hasMore).toBe(true);

    useServerBufferStore.getState().append(serverMessage("live", 30));
    expect(useServerBufferStore.getState().buffers.s1.messages).toHaveLength(3);
  });

  it("ignores conversation messages and caps memory", () => {
    const store = useServerBufferStore.getState();
    store.append({ ...serverMessage("chan", 1), conversationId: "c1" });
    expect(useServerBufferStore.getState().buffers.s1).toBeUndefined();
    for (let index = 0; index < SERVER_BUFFER_LIMIT + 5; index += 1) {
      store.append(serverMessage(`m${index}`, index));
    }
    const buffer = useServerBufferStore.getState().buffers.s1;
    expect(buffer.messages).toHaveLength(SERVER_BUFFER_LIMIT);
    expect(buffer.messages[0].id).toBe("m5");
    expect(buffer.hasMore).toBe(true);
  });

  it("closes when the user opens a conversation", () => {
    useServerBufferStore.setState({ openServerId: "s1" });
    useChatStore.setState({ activeConversationId: "other-conversation" });
    expect(useServerBufferStore.getState().openServerId).toBeNull();
  });
});
