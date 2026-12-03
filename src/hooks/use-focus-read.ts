import { useEffect } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { isTauri } from "@tauri-apps/api/core";
import { useChatStore } from "@/stores/chat-store";

/**
 * Messages that arrive while the window is unfocused count as unread even in
 * the active conversation. Clear them once the window is focused again.
 */
export function useFocusRead(): void {
  useEffect(() => {
    const markRead = () => {
      if (typeof document !== "undefined" && !document.hasFocus()) return;
      useChatStore.getState().markActiveConversationRead();
    };
    const onVisibility = () => {
      if (document.visibilityState === "visible") markRead();
    };

    window.addEventListener("focus", markRead);
    document.addEventListener("visibilitychange", onVisibility);

    let disposed = false;
    let unlisten: (() => void) | undefined;
    if (isTauri()) {
      getCurrentWindow()
        .onFocusChanged(({ payload: focused }) => {
          if (focused) useChatStore.getState().markActiveConversationRead();
        })
        .then((cleanup) => {
          if (disposed) cleanup();
          else unlisten = cleanup;
        })
        .catch(() => undefined);
    }

    return () => {
      disposed = true;
      window.removeEventListener("focus", markRead);
      document.removeEventListener("visibilitychange", onVisibility);
      unlisten?.();
    };
  }, []);
}
