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
