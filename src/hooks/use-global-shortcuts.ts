import { useEffect } from "react";
import { useAppStore } from "@/stores/app-store";
import { useChatStore } from "@/stores/chat-store";
import { hasModKey, matchesShortcut } from "@/lib/shortcuts";
import { isImeComposing } from "@/lib/composer";
import { quickSwitchTargets } from "@/lib/quick-switch";

export function useGlobalShortcuts(): void {
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      const app = useAppStore.getState();
      if (app.shortcutRecording) return;
      // Keys pressed while an IME is composing belong to the IME.
      if (isImeComposing(event)) return;
      const chat = useChatStore.getState();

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

      if (matchesShortcut(event, app.shortcuts.globalSearch)) {
        event.preventDefault();
        app.setCommandPaletteOpen(true);
        return;
      }

      if (matchesShortcut(event, app.shortcuts.commandPalette)) {
        event.preventDefault();
        app.setCommandPaletteOpen(!app.commandPaletteOpen);
        return;
      }

      if (matchesShortcut(event, app.shortcuts.searchConversation)) {
        event.preventDefault();
        if (chat.activeConversationId) {
          app.requestConversationSearch(chat.activeConversationId, "");
        }
        return;
      }

      if (matchesShortcut(event, app.shortcuts.settings)) {
        event.preventDefault();
        if (app.settingsOpen) app.closeSettings();
        else app.openSettings();
        return;
      }

      if (matchesShortcut(event, app.shortcuts.toggleMembers)) {
        event.preventDefault();
        app.setMemberPanelVisible(!app.memberPanelVisible);
        return;
      }

      if (
        matchesShortcut(event, app.shortcuts.toggleSidebar) ||
        matchesShortcut(event, "Mod+\\")
      ) {
        event.preventDefault();
        app.setChannelSidebarVisible(!app.channelSidebarVisible);
        return;
      }

      if (matchesShortcut(event, app.shortcuts.newServer)) {
        event.preventDefault();
        app.openOnboarding(0);
        return;
      }

      if (hasModKey(event) && !event.shiftKey && !event.altKey && /^[1-9]$/.test(event.key)) {
        const targets = quickSwitchTargets(
          chat.servers,
          chat.conversations,
          chat.activeServerId,
        );
        const target = targets[Number(event.key) - 1];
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
