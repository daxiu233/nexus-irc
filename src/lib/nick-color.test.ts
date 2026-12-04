import { describe, expect, it } from "vitest";
import { NICK_PALETTE, nickColorIndex, nickInitials } from "@/lib/nick-color";

describe("nick colours", () => {
  it("is deterministic and ignores case and status prefixes", () => {
    expect(nickColorIndex("Alice")).toBe(nickColorIndex("alice"));
    expect(nickColorIndex("@alice")).toBe(nickColorIndex("alice"));
    expect(nickColorIndex("Bob[m]")).toBe(nickColorIndex("bob{m}"));
    expect(nickColorIndex("alice")).toBe(nickColorIndex("alice"));
  });

  it("spreads nicks across the palette", () => {
    const used = new Set(
      Array.from({ length: 200 }, (_, index) => nickColorIndex(`user${index}`)),
    );
    expect(used.size).toBe(NICK_PALETTE.length);
  });

  it("skips leading symbols in initials", () => {
    expect(nickInitials("_0xdead")).toBe("0X");
    expect(nickInitials("^Pilot")).toBe("PI");
    expect(nickInitials("@alice")).toBe("AL");
    expect(nickInitials("小明")).toBe("小明");
  });
});
