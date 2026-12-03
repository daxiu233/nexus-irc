import { useEffect } from "react";
import { listen } from "@tauri-apps/api/event";
import { isTauri } from "@tauri-apps/api/core";
import { SettingsPanel } from "@/components/settings/settings-panel";
import { ToastViewport } from "@/components/ui/toast-viewport";
import { TooltipProvider } from "@/components/ui/tooltip";
import { useAppearance } from "@/hooks/use-appearance";
import { useSettingsSync } from "@/hooks/use-settings-sync";
import { useAppStore, type SettingsSection } from "@/stores/app-store";
import { useChatStore } from "@/stores/chat-store";

const SECTIONS = new Set<SettingsSection>([
  "general",
  "appearance",
  "networks",
  "translation",
  "providers",
  "notifications",
  "privacy",
  "data",
  "shortcuts",
  "about",
]);

function sectionFromUrl(): SettingsSection | null {
  const value = new URLSearchParams(window.location.search).get("section");
  return value && SECTIONS.has(value as SettingsSection)
    ? (value as SettingsSection)
    : null;
}

export function SettingsWindowApp() {
  useAppearance();
  useSettingsSync();

  useEffect(() => {
    document.title = "Nexus IRC 设置";
    const section = sectionFromUrl();
    if (section) useAppStore.getState().setSettingsSection(section);
    void useChatStore.getState().initialize();
  }, []);

  useEffect(() => {
    if (!isTauri()) return;
    let unlisten: (() => void) | undefined;
    let disposed = false;
    void listen<string>("settings://section", ({ payload }) => {
      if (SECTIONS.has(payload as SettingsSection)) {
        useAppStore.getState().setSettingsSection(payload as SettingsSection);
      }
    }).then((cleanup) => {
      if (disposed) cleanup();
      else unlisten = cleanup;
    });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  return (
    <TooltipProvider delayDuration={450} skipDelayDuration={250}>
      <div className="settings-window-root">
        <SettingsPanel standalone />
      </div>
      <ToastViewport />
    </TooltipProvider>
  );
}
