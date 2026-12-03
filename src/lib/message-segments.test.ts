import { describe, expect, it } from "vitest";
import { mergeMessageSegments, parseSegmentMsgid } from "@/lib/message-segments";
import type { Message } from "@/types/ipc";

function message(id: string, content: string, serverMsgid: string): Message {
  return {
    id,
    serverId: "s1",
    conversationId: "c1",
    sender: "nexus",
    senderUser: "nexus",
    senderHost: "host",
    kind: "privmsg",
    content,
    rawLine: null,
    timestamp: 1,
    serverMsgid,
    isOwn: true,
    isHistory: false,
    translation: null,
  };
}

describe("message segments", () => {
  it("parses local segment ids", () => {
    expect(parseSegmentMsgid("nexus-seg:abc:1:3")).toEqual({
      id: "abc",
      index: 1,
      count: 3,
    });
    expect(parseSegmentMsgid("server-msgid")).toBeNull();
  });

  it("joins consecutive segments and keeps a single row", () => {
    const merged = mergeMessageSegments([
      message("m1", "hello ", "nexus-seg:abc:0:2"),
      message("m2", "world", "nexus-seg:abc:1:2"),
    ]);
    expect(merged).toHaveLength(1);
    expect(merged[0]?.content).toBe("hello world");
    expect(merged[0]?.id).toBe("m1");
  });

  it("does not merge unrelated messages or interleaved segments", () => {
    const merged = mergeMessageSegments([
      message("m1", "one", "nexus-seg:abc:0:2"),
      message("m2", "other", "server-id"),
      message("m3", "two", "nexus-seg:abc:1:2"),
    ]);
    expect(merged).toHaveLength(3);
  });
});
