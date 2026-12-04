import { describe, expect, it } from "vitest";
import {
  alternateNicksFor,
  hasWhitespace,
  normalizeAutoJoinChannels,
  normalizeEncoding,
} from "./onboarding-utils";

describe("normalizeAutoJoinChannels", () => {
  it("splits on commas and whitespace, prefixes bare names, and dedupes case-insensitively", () => {
    expect(
      normalizeAutoJoinChannels("rust, #Linux\n#rust   debian\t#LINUX"),
    ).toEqual(["#rust", "#Linux", "#debian"]);
  });

  it("keeps non-hash IRC channel prefixes", () => {
    expect(normalizeAutoJoinChannels("&local !broadcast +model")).toEqual([
      "&local",
      "!broadcast",
      "+model",
    ]);
  });

  it("ignores empty separators", () => {
    expect(normalizeAutoJoinChannels(" , \n \t ")).toEqual([]);
  });

  it("ignores a bare channel prefix", () => {
    expect(normalizeAutoJoinChannels("#, #rust, &")).toEqual(["#rust"]);
  });
});

describe("alternateNicksFor", () => {
  it("falls back to underscore variants when no alternate nicks are provided", () => {
    expect(alternateNicksFor("", "alice")).toEqual(["alice_", "alice__"]);
  });

  it("uses custom alternates, removes the primary nick, and dedupes case-insensitively", () => {
    expect(alternateNicksFor("Alice, alice_, ALICE_, alice__", "alice")).toEqual([
      "alice_",
      "alice__",
    ]);
  });

  it("accepts comma, space, and newline separators", () => {
    expect(alternateNicksFor("alice1, alice2\nalice3", "alice")).toEqual([
      "alice1",
      "alice2",
      "alice3",
    ]);
  });
});

describe("hasWhitespace", () => {
  it("rejects internal whitespace for nick and ident validation", () => {
    expect(hasWhitespace("alice smith")).toBe(true);
    expect(hasWhitespace("alice")).toBe(false);
  });
});

describe("normalizeEncoding", () => {
  it("maps backend labels back to selectable labels", () => {
    expect(normalizeEncoding("utf-8")).toBe("UTF-8");
    expect(normalizeEncoding("gbk")).toBe("GBK");
    expect(normalizeEncoding("shift_jis")).toBe("Shift_JIS");
    expect(normalizeEncoding("EUC-KR")).toBe("EUC-KR");
  });

  it("falls back to UTF-8 for unknown labels", () => {
    expect(normalizeEncoding("KOI8-R")).toBe("UTF-8");
  });
});
