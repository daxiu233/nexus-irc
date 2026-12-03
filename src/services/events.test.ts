import { describe, expect, it, vi } from "vitest";
import { registerAll } from "@/services/events";

describe("registerAll", () => {
  it("removes listeners that registered when another registration fails", async () => {
    const first = vi.fn();
    const second = vi.fn();
    await expect(
      registerAll([
        () => Promise.resolve(first),
        () => Promise.reject(new Error("boom")),
        () => Promise.resolve(second),
      ]),
    ).rejects.toThrow("boom");
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledTimes(1);
  });

  it("returns a disposer that removes every listener once", async () => {
    const first = vi.fn();
    const dispose = await registerAll([() => Promise.resolve(first)]);
    dispose();
    dispose();
    expect(first).toHaveBeenCalledTimes(1);
  });
});
