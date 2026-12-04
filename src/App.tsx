import { useEffect } from "react";
import { ChannelSidebar } from "@/components/layout/channel-sidebar";
import { MemberPanel } from "@/components/layout/member-panel";
import { SidebarResizer } from "@/components/layout/sidebar-resizer";
import { TitleBar } from "@/components/layout/title-bar";
import { ChatWorkspace } from "@/components/chat/chat-workspace";
import { ServerBufferView } from "@/components/chat/server-buffer-view";
import { useServerBufferStore } from "@/stores/server-buffer-store";
import { CommandPalette } from "@/components/command-palette/command-palette";
import { JoinChannelDialog } from "@/components/chat/join-channel-dialog";
import { Onboarding } from "@/components/onboarding/onboarding";
import { SettingsPanel } from "@/components/settings/settings-panel";
import { ToastViewport } from "@/components/ui/toast-viewport";
import { LiveAnnouncer } from "@/components/app/live-announcer";
import { TooltipProvider } from "@/components/ui/tooltip";
import { useAppearance } from "@/hooks/use-appearance";
import { useDockBadge } from "@/hooks/use-dock-badge";
import { useGlobalShortcuts } from "@/hooks/use-global-shortcuts";
import { subscribeToBackendEvents } from "@/services/events";
import { useSettingsSync } from "@/hooks/use-settings-sync";
import { useFocusRead } from "@/hooks/use-focus-read";
import { useAppStore } from "@/stores/app-store";
import { useChatStore } from "@/stores/chat-store";

const COLLAPSED_SIDEBAR_WIDTH = 52;

export default function App() {
  const channelWidth = useAppStore((state) => state.channelWidth);
  const memberWidth = useAppStore((state) => state.memberWidth);
  const channelSidebarVisible = useAppStore((state) => state.channelSidebarVisible);
  const memberPanelVisible = useAppStore((state) => state.memberPanelVisible);
  const settingsOpen = useAppStore((state) => state.settingsOpen);
  const onboardingOpen = useAppStore((state) => state.onboardingOpen);
  const setChannelWidth = useAppStore((state) => state.setChannelWidth);
  const setMemberWidth = useAppStore((state) => state.setMemberWidth);
  const serverBufferId = useServerBufferStore((state) => state.openServerId);

  useAppearance();
  useDockBadge();
  useGlobalShortcuts();
  useSettingsSync();
  useFocusRead();

  useEffect(() => {
    void useChatStore.getState().initialize();
  }, []);

  useEffect(() => {
    let disposed = false;
    let unsubscribe: (() => void) | undefined;

    subscribeToBackendEvents()
      .then((cleanup) => {
        if (disposed) {
          cleanup();
          return;
        }
        unsubscribe = cleanup;
      })
      .catch((error: unknown) => {
        console.error("Could not subscribe to backend events", error);
        useAppStore.getState().pushToast("无法订阅后端事件，实时消息可能不会更新", "error");
      });

    return () => {
      disposed = true;
      unsubscribe?.();
    };
  }, []);

  return (
    <TooltipProvider delayDuration={450} skipDelayDuration={250}>
      <div className="app-shell relative">
        <TitleBar />

        <div className="app-body">
          <div
            className="sidebar-shell relative flex-none"
            style={{
              width: channelSidebarVisible ? channelWidth : COLLAPSED_SIDEBAR_WIDTH,
            }}
            data-collapsed={!channelSidebarVisible}
            data-testid="channel-sidebar-shell"
          >
            <ChannelSidebar width={channelWidth} collapsed={!channelSidebarVisible} />
            {channelSidebarVisible ? (
              <SidebarResizer
                side="right"
                label="调整频道侧边栏宽度"
                value={channelWidth}
                min={212}
                max={360}
                onResize={setChannelWidth}
              />
            ) : null}
          </div>

          {serverBufferId ? <ServerBufferView serverId={serverBufferId} /> : <ChatWorkspace />}

          {memberPanelVisible ? (
            <div
              className="relative flex-none"
              style={{ width: memberWidth }}
              data-testid="member-panel-shell"
            >
              <SidebarResizer
                side="left"
                label="调整成员面板宽度"
                value={memberWidth}
                min={188}
                max={300}
                invert
                onResize={setMemberWidth}
              />
              <MemberPanel width={memberWidth} />
            </div>
          ) : null}
        </div>

        <CommandPalette />
        {settingsOpen ? <SettingsPanel /> : null}
        {onboardingOpen ? <Onboarding /> : null}
        <JoinChannelDialog />
        <ToastViewport />
        <LiveAnnouncer />
      </div>
    </TooltipProvider>
  );
}
