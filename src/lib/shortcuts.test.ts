import { describe, expect, it } from "vitest";
import {
  formatShortcut,
  matchesShortcut,
  normalizeShortcut,
} from "@/lib/shortcuts";

const event = (overrides: Partial<Parameters<typeof normalizeShortcut>[0]> = {}) => ({
  key: "k",
  metaKey: true,
  ctrlKey: false,
  shiftKey: false,
  altKey: false,
  ...overrides,
});

describe("shortcuts", () => {
  it("normalizes modifiers and keys", () => {
    expect(normalizeShortcut(event())).toBe("Mod+K");
    expect(normalizeShortcut(event({ shiftKey: true, key: "f" }))).toBe(
      "Mod+Shift+F",
    );
    expect(normalizeShortcut(event({ metaKey: false, ctrlKey: true }))).toBe(
      "Mod+K",
    );
  });

  it("formats macOS shortcut labels", () => {
    expect(formatShortcut("Mod+Shift+F")).toEqual(["⌘", "⇧", "F"]);
    expect(formatShortcut("Mod+,")).toEqual(["⌘", ","]);
  });

  it("matches exactly and does not treat extra modifiers as a match", () => {
    expect(matchesShortcut(event(), "Mod+K")).toBe(true);
    expect(matchesShortcut(event({ shiftKey: true }), "Mod+K")).toBe(false);
    expect(matchesShortcut(event({ metaKey: false }), "Mod+K")).toBe(false);
  });
});
