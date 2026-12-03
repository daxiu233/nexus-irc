import { describe, expect, it } from "vitest";
import { announcementFor } from "@/services/announcer";
import type { Conversation, Message } from "@/types/ipc";

const channel = { id: "c", kind: "channel", name: "#rust" } as Conversation;
const dm = { id: "d", kind: "dm", name: "bob" } as Conversation;
const base = {
  id: "m",
  sender: "bob",
  kind: "privmsg",
  content: "hello there",
  isOwn: false,
  isHistory: false,
} as Message;

describe("announcementFor", () => {
  it("announces only mentions and direct messages", () => {
    expect(announcementFor(base, channel, "alice")).toBeNull();
    expect(announcementFor({ ...base, content: "alice: hi" }, channel, "alice")).toContain(
      "提到了你",
    );
    expect(announcementFor(base, dm, "alice")).toContain("私信");
  });

  it("skips history, own and non-chat messages", () => {
    expect(announcementFor({ ...base, isHistory: true }, dm, "alice")).toBeNull();
    expect(announcementFor({ ...base, isOwn: true }, dm, "alice")).toBeNull();
    expect(announcementFor({ ...base, kind: "join" }, dm, "alice")).toBeNull();
  });
});
