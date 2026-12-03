import { describe, expect, it } from "vitest";
import { ircLower, isMentioned, memberRole } from "@/lib/irc";

describe("ircLower", () => {
  it("folds RFC 1459 special characters", () => {
    expect(ircLower("Nick[Away]\\~")).toBe("nick{away}|^");
  });
});

describe("isMentioned", () => {
  it("matches whole-word mentions with punctuation boundaries", () => {
    expect(isMentioned("bob: ping", "bob")).toBe(true);
    expect(isMentioned("thanks bob.", "bob")).toBe(true);
    expect(isMentioned("is that bob's patch?", "bob")).toBe(true);
    expect(isMentioned("(cc bob)", "bob")).toBe(true);
    expect(isMentioned("@Bob hi", "bob")).toBe(true);
    expect(isMentioned("你好bob，在吗", "bob")).toBe(true);
  });

  it("does not match inside other words or nicks", () => {
    expect(isMentioned("I love kebob", "bob")).toBe(false);
    expect(isMentioned("bobby is here", "bob")).toBe(false);
    expect(isMentioned("bob_ joined", "bob")).toBe(false);
    expect(isMentioned("ask bob-2", "bob")).toBe(false);
  });

  it("uses IRC case folding and handles empty input", () => {
    expect(isMentioned("hey nick{away}", "Nick[Away]")).toBe(true);
    expect(isMentioned("anything", "")).toBe(false);
  });

  it("finds a later whole-word match after an embedded one", () => {
    expect(isMentioned("kebob for bob", "bob")).toBe(true);
  });
});

describe("memberRole", () => {
  it("treats ~ & @ % as operators and + as voice", () => {
    expect(memberRole("~")).toBe("op");
    expect(memberRole("&")).toBe("op");
    expect(memberRole("@")).toBe("op");
    expect(memberRole("%")).toBe("op");
    expect(memberRole("@+")).toBe("op");
    expect(memberRole("+")).toBe("voice");
    expect(memberRole("")).toBe("member");
  });
});
