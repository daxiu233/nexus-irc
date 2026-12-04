import { afterEach, describe, expect, it, vi } from "vitest";
import { scrollBehavior } from "@/lib/motion";

describe("scrollBehavior", () => {
  const original = window.matchMedia;
  afterEach(() => {
    window.matchMedia = original;
  });

  it("downgrades smooth scrolling when reduced motion is requested", () => {
    window.matchMedia = vi.fn().mockReturnValue({ matches: true }) as never;
    expect(scrollBehavior(true)).toBe("auto");
    window.matchMedia = vi.fn().mockReturnValue({ matches: false }) as never;
    expect(scrollBehavior(true)).toBe("smooth");
    expect(scrollBehavior(false)).toBe("auto");
  });
});
