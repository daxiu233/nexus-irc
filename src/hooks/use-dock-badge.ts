import { useEffect } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { isTauri } from "@tauri-apps/api/core";
import { useChatStore } from "@/stores/chat-store";

export function useDockBadge(): void {
  const unread = useChatStore((state) =>
    state.conversations.reduce((sum, conversation) => sum + conversation.unreadCount, 0),
  );

  useEffect(() => {
    if (!isTauri()) return;
    const window = getCurrentWindow();
    void window
      .setBadgeCount(unread > 0 ? Math.min(unread, 999) : undefined)
      .catch(() => {
        // Badge support is best-effort and may be unavailable in some window managers.
      });
  }, [unread]);
}
