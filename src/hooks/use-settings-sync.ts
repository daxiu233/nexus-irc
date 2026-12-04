import { useEffect } from "react";
import { subscribeSettingsSync } from "@/services/settings-sync";

/** Keep settings in sync with the other app windows (main ⇄ settings). */
export function useSettingsSync(): void {
  useEffect(() => {
    let disposed = false;
    let cleanup: (() => void) | undefined;
    subscribeSettingsSync()
      .then((dispose) => {
        if (disposed) dispose();
        else cleanup = dispose;
      })
      .catch((error: unknown) => {
        console.warn("Settings sync unavailable", error);
      });
    return () => {
      disposed = true;
      cleanup?.();
    };
  }, []);
}
