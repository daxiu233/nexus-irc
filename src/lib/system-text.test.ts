import { describe, expect, it } from "vitest";
import { systemGroupSummary, systemMessageText } from "@/lib/system-text";
import type { Message } from "@/types/ipc";

function event(kind: Message["kind"], sender: string | null, content: string): Message {
  return {
    id: `${kind}-${sender}-${content}`,
    serverId: "s1",
    conversationId: "c1",
    sender,
    senderUser: null,
    senderHost: null,
    kind,
    content,
    rawLine: null,
    timestamp: 1,
    serverMsgid: null,
    isOwn: false,
    isHistory: false,
    translation: null,
  };
}

describe("systemMessageText", () => {
  it("builds Chinese text from kind and sender", () => {
    expect(systemMessageText(event("join", "nowl", "joined as nowl-demo"))).toBe(
      "nowl 加入了频道（账号 nowl-demo）",
    );
    expect(systemMessageText(event("join", "nowl", "joined"))).toBe("nowl 加入了频道");
    expect(systemMessageText(event("quit", "bob", "quit"))).toBe("bob 退出了 IRC");
    expect(systemMessageText(event("part", "bob", "bye"))).toBe("bob 离开了频道：bye");
    expect(systemMessageText(event("nick", "bob", "bobby"))).toBe("bob 改名为 bobby");
    expect(systemMessageText(event("server", null, "MOTD"))).toBe("MOTD");
  });
});

describe("systemGroupSummary", () => {
  it("summarises joins and leaves with the first names", () => {
    const summary = systemGroupSummary([
      event("join", "alice", "joined"),
      event("join", "bob", "joined"),
      event("join", "carol", "joined"),
      event("quit", "dave", "quit"),
    ]);
    expect(summary).toBe("alice、bob 等 4 人：3 人加入，1 人离开");
  });
});
