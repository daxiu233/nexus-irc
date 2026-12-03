import type { Theme } from "@/types/ipc";

export type ResolvedTheme = "light" | "dark";

export function resolveTheme(theme: Theme, prefersDark: boolean): ResolvedTheme {
  if (theme === "system") return prefersDark ? "dark" : "light";
  return theme;
}

export function applyTheme(theme: Theme, prefersDark = false): ResolvedTheme {
  const resolved = resolveTheme(theme, prefersDark);
  const root = document.documentElement;
  root.dataset.theme = resolved;
  root.dataset.themePreference = theme;
  root.style.colorScheme = resolved;
  return resolved;
}
