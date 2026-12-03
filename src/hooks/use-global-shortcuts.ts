import { useEffect } from "react";
import { useAppStore } from "@/stores/app-store";
import { useChatStore } from "@/stores/chat-store";

function isPrimaryModifier(event: KeyboardEvent): boolean {
  return event.metaKey || event.ctrlKey;
}

export function useGlobalShortcuts(): void {
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      const app = useAppStore.getState();
      const chat = useChatStore.getState();
      const key = event.key.toLocaleLowerCase();
      const primary = isPrimaryModifier(event);

      if (event.key === "Escape") {
        if (app.joinDialogOpen) {
          app.setJoinDialogOpen(false);
          return;
        }
        if (app.commandPaletteOpen) {
          app.setCommandPaletteOpen(false);
          return;
        }
        if (app.settingsOpen) {
          app.closeSettings();
          return;
        }
        if (app.onboardingOpen) {
          app.closeOnboarding();
        }
        return;
      }

      if (!primary) return;

      if (key === "k") {
        event.preventDefault();
        app.setCommandPaletteOpen(!app.commandPaletteOpen);
        return;
      }

      if (key === "f" && event.shiftKey) {
        event.preventDefault();
        app.setCommandPaletteOpen(true);
        return;
      }

      if (key === "f") {
        event.preventDefault();
        if (chat.activeConversationId) {
          app.requestConversationSearch(chat.activeConversationId, "");
        }
        return;
      }

      if (event.key === ",") {
        event.preventDefault();
        if (app.settingsOpen) app.closeSettings();
        else app.openSettings();
        return;
      }

      if (key === "m" && event.shiftKey) {
        event.preventDefault();
        app.setMemberPanelVisible(!app.memberPanelVisible);
        return;
      }

      if (key === "b" && !event.shiftKey) {
        event.preventDefault();
        app.setChannelSidebarVisible(!app.channelSidebarVisible);
        return;
      }

      if (key === "n") {
        event.preventDefault();
        app.openOnboarding(0);
        return;
      }

      if (/^[1-9]$/.test(event.key)) {
        const favorites = chat.conversations
          .filter((conversation) => conversation.isFavorite)
          .sort((first, second) => first.sortOrder - second.sortOrder);
        const target = favorites[Number(event.key) - 1];
        if (target) {
          event.preventDefault();
          void chat.selectConversation(target.id);
        }
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, []);
}
