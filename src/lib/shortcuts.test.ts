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
    expect(normalizeShortcut(event(), "mac")).toBe("Mod+K");
    expect(normalizeShortcut(event({ shiftKey: true, key: "f" }), "mac")).toBe(
      "Mod+Shift+F",
    );
    expect(normalizeShortcut(event({ metaKey: false, ctrlKey: true }), "other")).toBe(
      "Mod+K",
    );
    // On macOS Ctrl is not the primary modifier.
    expect(normalizeShortcut(event({ metaKey: false, ctrlKey: true }), "mac")).toBe("K");
  });

  it("formats macOS shortcut labels", () => {
    expect(formatShortcut("Mod+Shift+F")).toEqual(["⌘", "⇧", "F"]);
    expect(formatShortcut("Mod+,")).toEqual(["⌘", ","]);
  });

  it("matches exactly and does not treat extra modifiers as a match", () => {
    expect(matchesShortcut(event(), "Mod+K", "mac")).toBe(true);
    expect(matchesShortcut(event({ shiftKey: true }), "Mod+K", "mac")).toBe(false);
    expect(matchesShortcut(event({ metaKey: false }), "Mod+K", "mac")).toBe(false);
  });

  it("uses only ⌘ as Mod on macOS so Ctrl+B/F/K stay text-editing keys", () => {
    const ctrl = event({ metaKey: false, ctrlKey: true });
    expect(matchesShortcut(ctrl, "Mod+K", "mac")).toBe(false);
    expect(matchesShortcut({ ...ctrl, key: "b" }, "Mod+B", "mac")).toBe(false);
    expect(matchesShortcut(ctrl, "Mod+K", "other")).toBe(true);
    expect(matchesShortcut(event(), "Mod+K", "other")).toBe(false);
  });

  it("matches Option chords by physical key on macOS", () => {
    const optionF = event({ metaKey: true, altKey: true, key: "ƒ", code: "KeyF" });
    expect(matchesShortcut(optionF, "Mod+Alt+F", "mac")).toBe(true);
    expect(normalizeShortcut(optionF, "mac")).toBe("Mod+Alt+F");
  });
});
