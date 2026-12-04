import { describe, expect, it } from "vitest";
import { needsInsecureHttpOptIn } from "@/lib/provider";

describe("needsInsecureHttpOptIn", () => {
  it("never asks for HTTPS or hosted-only providers", () => {
    expect(needsInsecureHttpOptIn("open_ai_compatible", "https://api.example.com")).toBe(false);
    expect(needsInsecureHttpOptIn("open_ai", "http://api.example.com")).toBe(false);
  });

  it("allows local and private-network HTTP hosts without opt-in", () => {
    for (const url of [
      "http://localhost:11434",
      "http://127.0.0.1:5000",
      "http://[::1]:8080",
      "http://192.168.1.2",
      "http://10.1.2.3",
      "http://172.20.0.1",
      "http://nas.local",
    ]) {
      expect(needsInsecureHttpOptIn("ollama", url)).toBe(false);
    }
  });

  it("asks before sending keys over HTTP to remote hosts", () => {
    expect(needsInsecureHttpOptIn("open_ai_compatible", "http://api.example.com/v1")).toBe(true);
    expect(needsInsecureHttpOptIn("libre_translate", "http://172.32.0.1")).toBe(true);
  });
});
