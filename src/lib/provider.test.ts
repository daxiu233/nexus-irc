import { describe, expect, it } from "vitest";
import {
  needsInsecureHttpOptIn,
  providerBaseUrlPlaceholder,
  providerRequiresApiKey,
  providerRequiresBaseUrl,
  providerUsesApiKey,
  providerUsesModels,
} from "@/lib/provider";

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

describe("provider field rules", () => {
  it("only exposes model discovery for model-based providers", () => {
    expect(providerUsesModels("open_ai")).toBe(true);
    expect(providerUsesModels("open_ai_compatible")).toBe(true);
    expect(providerUsesModels("ollama")).toBe(true);
    expect(providerUsesModels("google_cloud")).toBe(false);
    expect(providerUsesModels("deep_l")).toBe(false);
    expect(providerUsesModels("libre_translate")).toBe(false);
  });

  it("distinguishes required and optional credentials", () => {
    expect(providerRequiresApiKey("deep_l")).toBe(true);
    expect(providerRequiresApiKey("google_cloud")).toBe(true);
    expect(providerRequiresApiKey("open_ai")).toBe(true);
    expect(providerRequiresApiKey("open_ai_compatible")).toBe(false);
    expect(providerRequiresApiKey("libre_translate")).toBe(false);
    expect(providerUsesApiKey("ollama")).toBe(false);
  });

  it("requires a base URL only for OpenAI Compatible", () => {
    expect(providerRequiresBaseUrl("open_ai_compatible")).toBe(true);
    expect(providerRequiresBaseUrl("open_ai")).toBe(false);
    expect(providerRequiresBaseUrl("ollama")).toBe(false);
  });

  it("shows provider-specific endpoint hints", () => {
    expect(providerBaseUrlPlaceholder("open_ai")).toContain("api.openai.com");
    expect(providerBaseUrlPlaceholder("ollama")).toContain("127.0.0.1");
    expect(providerBaseUrlPlaceholder("open_ai_compatible")).toContain("/v1");
  });
});
