import { describe, expect, it } from "vitest";
import { shouldNotify } from "@/services/notifications";
import type { Conversation, Message, ServerView } from "@/types/ipc";

const conversation: Conversation = {
  id: "c1",
  serverId: "s1",
  kind: "channel",
  name: "#python",
  nameKey: "#python",
  topic: null,
  isJoined: true,
  isFavorite: false,
  sortOrder: 0,
  unreadCount: 0,
  mentionCount: 0,
  translationEnabled: false,
  targetLang: null,
  displayMode: "bilingual",
  providerId: null,
  contextEnabled: false,
};

const server = {
  config: { id: "s1", nick: "nexus" },
} as ServerView;

const message: Message = {
  id: "m1",
  serverId: "s1",
  conversationId: "c1",
  sender: "alice",
  senderUser: null,
  senderHost: null,
  kind: "privmsg",
  content: "nexus: can you look at this?",
  rawLine: null,
  timestamp: 1,
  serverMsgid: null,
  isOwn: false,
  isHistory: false,
  translation: null,
};

describe("shouldNotify", () => {
  it("notifies for mentions when the channel is not focused", () => {
    expect(shouldNotify(message, conversation, server, "c2", false, true, true, true)).toBe(true);
  });

  it("does not notify for the active focused channel", () => {
    expect(shouldNotify(message, conversation, server, "c1", true, true, true, true)).toBe(false);
  });

  it("does not notify when notifications are disabled or the message is own", () => {
    expect(shouldNotify(message, conversation, server, "c2", false, false, true, true)).toBe(false);
    expect(
      shouldNotify(
        { ...message, isOwn: true },
        conversation,
        server,
        "c2",
        false,
        true,
        true,
        true,
      ),
    ).toBe(false);
  });
});

describe("shouldNotify filters", () => {
  const args = [server, null, false, true, true, true] as const;

  it("ignores replayed history", () => {
    expect(shouldNotify({ ...message, isHistory: true }, conversation, ...args)).toBe(false);
  });

  it("ignores non-chat message kinds in DMs", () => {
    const dm = { ...conversation, kind: "dm" as const };
    expect(shouldNotify({ ...message, kind: "nick" }, dm, ...args)).toBe(false);
    expect(shouldNotify({ ...message, kind: "quit" }, dm, ...args)).toBe(false);
    expect(shouldNotify({ ...message, kind: "privmsg" }, dm, ...args)).toBe(true);
  });
});

describe("first DM from a stranger", () => {
  const args = [server, null, false, true, true, true] as const;
  const dmLine = { ...message, conversationId: "new-dm", content: "hello there" };

  it("notifies even before the conversation event arrives", () => {
    expect(
      shouldNotify({ ...dmLine, rawLine: ":bob!u@h PRIVMSG Nexus :hello there" }, undefined, ...args),
    ).toBe(true);
    expect(shouldNotify({ ...dmLine, rawLine: null }, undefined, ...args)).toBe(true);
  });

  it("does not treat an unknown channel message as a DM", () => {
    expect(
      shouldNotify({ ...dmLine, rawLine: ":bob!u@h PRIVMSG #new :hello there" }, undefined, ...args),
    ).toBe(false);
  });

  it("respects the DM notification switch", () => {
    expect(
      shouldNotify({ ...dmLine, rawLine: null }, undefined, server, null, false, true, true, false),
    ).toBe(false);
  });
});
