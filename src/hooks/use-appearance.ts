import { useEffect } from "react";
import { applyTheme } from "@/lib/theme";
import { useAppStore } from "@/stores/app-store";

export function useAppearance(): void {
  const theme = useAppStore((state) => state.theme);
  const density = useAppStore((state) => state.density);

  useEffect(() => {
    const query = window.matchMedia("(prefers-color-scheme: dark)");
    const apply = () => {
      applyTheme(theme, query.matches);
    };

    apply();
    if (theme !== "system") return;
    query.addEventListener("change", apply);
    return () => query.removeEventListener("change", apply);
  }, [theme]);

  useEffect(() => {
    document.documentElement.dataset.density = density;
  }, [density]);
}
