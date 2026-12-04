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

export function providerUsesModels(kind: ProviderKind): boolean {
  return kind === "open_ai" || kind === "open_ai_compatible" || kind === "ollama";
}

export function providerUsesApiKey(kind: ProviderKind): boolean {
  return kind !== "ollama";
}

export function providerRequiresApiKey(kind: ProviderKind): boolean {
  return kind === "deep_l" || kind === "google_cloud" || kind === "open_ai";
}

export function providerRequiresBaseUrl(kind: ProviderKind): boolean {
  return kind === "open_ai_compatible";
}

export function providerBaseUrlLabel(kind: ProviderKind): string {
  switch (kind) {
    case "open_ai_compatible":
      return "API 地址";
    case "ollama":
      return "Ollama 地址";
    case "libre_translate":
      return "LibreTranslate 地址";
    default:
      return "API 地址";
  }
}

export function providerBaseUrlPlaceholder(kind: ProviderKind): string {
  switch (kind) {
    case "deep_l":
      return "https://api-free.deepl.com";
    case "google_cloud":
      return "https://translation.googleapis.com";
    case "open_ai":
      return "https://api.openai.com";
    case "open_ai_compatible":
      return "https://api.example.com/v1";
    case "ollama":
      return "http://127.0.0.1:11434";
    case "libre_translate":
      return "http://127.0.0.1:5000";
  }
}

export function providerModelPlaceholder(kind: ProviderKind): string {
  switch (kind) {
    case "open_ai":
      return "gpt-4o-mini（留空使用默认）";
    case "ollama":
      return "llama3.1（留空使用默认）";
    default:
      return "例如 qwen2.5-72b-instruct";
  }
}

export function providerKindDescription(kind: ProviderKind): string {
  switch (kind) {
    case "deep_l":
      return "DeepL API Free 需要免费账号 Key；Pro 版可改用 api.deepl.com。翻译模型由 DeepL 固定提供。";
    case "google_cloud":
      return "Google Cloud Translation 需要启用 Cloud Translation API 的 Key；不需要选择模型。";
    case "open_ai":
      return "OpenAI 官方 API，需要 API Key；默认使用 gpt-4o-mini。";
    case "open_ai_compatible":
      return "任意兼容 /v1/chat/completions 的服务。模型名必填；支持 /models 的服务可自动获取。";
    case "ollama":
      return "本地 Ollama，无需 API Key；默认地址 http://127.0.0.1:11434。";
    case "libre_translate":
      return "可自建，无需 Key；公共实例可能要求 Key。无需选择模型。";
  }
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
