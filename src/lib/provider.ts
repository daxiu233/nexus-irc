import type { ProviderKind } from "@/types/ipc";

export function providerKindLabel(kind: ProviderKind): string {
  switch (kind) {
    case "deep_l":
      return "DeepL";
    case "google_cloud":
      return "Google Cloud";
    case "open_ai":
      return "OpenAI";
    case "open_ai_compatible":
      return "OpenAI Compatible";
    case "ollama":
      return "Ollama";
    case "libre_translate":
      return "LibreTranslate";
  }
}

export function providerInitial(name: string): string {
  const compact = name.replace(/\s+/g, "");
  return compact.slice(0, 2).toLocaleUpperCase();
}

export function languageLabel(code: string | null | undefined): string {
  switch (code) {
    case "zh-CN":
    case "zh":
      return "简体中文";
    case "zh-TW":
      return "繁體中文";
    case "en":
    case "EN":
      return "English";
    case "ja":
      return "日本語";
    case "ko":
      return "한국어";
    case "fr":
      return "Français";
    case "de":
      return "Deutsch";
    case "auto":
      return "自动检测";
    default:
      return code || "自动";
  }
}

export function displayModeLabel(mode: "original" | "translated" | "bilingual" | "hover"): string {
  switch (mode) {
    case "original":
      return "原文";
    case "translated":
      return "译文";
    case "bilingual":
      return "双语";
    case "hover":
      return "悬停";
  }
}

/** Self-hosted kinds that may legitimately run over plain HTTP. */
const HTTP_CAPABLE_KINDS: ProviderKind[] = ["open_ai_compatible", "ollama", "libre_translate"];

export function needsInsecureHttpOptIn(kind: ProviderKind, baseUrl: string): boolean {
  if (!HTTP_CAPABLE_KINDS.includes(kind)) return false;
  let url: URL;
  try {
    url = new URL(baseUrl.trim());
  } catch {
    return false;
  }
  if (url.protocol !== "http:") return false;
  const host = url.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local")) {
    return false;
  }
  if (host === "::1" || /^f[cd]/.test(host) || /^fe[89ab]/.test(host)) return false;
  const octets = host.split(".").map(Number);
  if (octets.length === 4 && octets.every((part) => Number.isInteger(part))) {
    const [a, b] = octets;
    if (a === 127 || a === 10 || (a === 192 && b === 168) || (a === 169 && b === 254)) {
      return false;
    }
    if (a === 172 && b >= 16 && b <= 31) return false;
  }
  return true;
}
