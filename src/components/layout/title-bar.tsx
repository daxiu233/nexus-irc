import {
  Command,
  Moon,
  Search,
  Settings,
  Sun,
} from "lucide-react";
import { useAppStore } from "@/stores/app-store";
import { useChatStore } from "@/stores/chat-store";
import { cn } from "@/lib/cn";
import { Tooltip } from "@/components/ui/tooltip";

export function TitleBar() {
  const theme = useAppStore((state) => state.theme);
  const toggleTheme = useAppStore((state) => state.toggleTheme);
  const openSettings = useAppStore((state) => state.openSettings);
  const setCommandPaletteOpen = useAppStore((state) => state.setCommandPaletteOpen);
  const servers = useChatStore((state) => state.servers);
  const activeServerId = useChatStore((state) => state.activeServerId);
  const conversations = useChatStore((state) => state.conversations);
  const activeConversationId = useChatStore((state) => state.activeConversationId);

  const activeServer = servers.find((server) => server.config.id === activeServerId);
  const activeConversation = conversations.find(
    (conversation) => conversation.id === activeConversationId,
  );
  const connectedCount = servers.filter(
    (server) => server.status.state === "connected",
  ).length;

  return (
    <header className="titlebar" data-tauri-drag-region>
      <div className="traffic-light-gap" data-tauri-drag-region />

      <div className="flex items-center gap-2 pr-4" data-tauri-drag-region>
        <span className="app-logo">
          <img
            src="/nexus-icon.svg"
            alt=""
            className="h-[17px] w-[17px] rounded-[5px]"
            draggable={false}
          />
        </span>
        <span className="text-[13.5px] font-semibold tracking-[-0.01em] text-[var(--text-primary)]">
          Nexus
        </span>
        <span className="text-[11.5px] font-medium text-[var(--text-tertiary)]">IRC</span>
      </div>

      <div
        className="flex min-w-0 flex-1 items-center gap-1.5 text-[12px] text-[var(--text-tertiary)]"
        data-tauri-drag-region
      >
        {activeServer && activeConversation ? (
          <>
            <span className="truncate">{activeServer.config.name}</span>
            <span className="text-[var(--text-quaternary)]">/</span>
            <span className="truncate font-medium text-[var(--text-secondary)]">
              {activeConversation.name}
            </span>
          </>
        ) : (
          <span>Workspace</span>
        )}
      </div>

      <button
        type="button"
        className={cn(
          "group mr-2 flex h-[27px] w-[196px] items-center gap-2 rounded-md border border-[var(--border-subtle)]",
          "bg-[var(--bg-elevated)] px-2 text-left text-[13px] text-[var(--text-tertiary)]",
          "shadow-[0_1px_1px_rgba(0,0,0,0.025)] transition-colors hover:border-[var(--border)]",
        )}
        onClick={() => setCommandPaletteOpen(true)}
        aria-label="打开命令面板"
      >
        <Search className="h-3 w-3" />
        <span className="flex-1">搜索或跳转</span>
        <span className="flex items-center gap-0.5">
          <Command className="h-2.5 w-2.5" />
          <span className="text-[11px]">K</span>
        </span>
      </button>

      <div className="flex items-center gap-0.5">
        <span
          className="mr-2 flex items-center gap-1.5 text-[10.5px] text-[var(--text-tertiary)]"
          title={`${connectedCount} 个网络已连接`}
        >
          <span
            className={cn(
              "h-1.5 w-1.5 rounded-full",
              connectedCount > 0
                ? "bg-[var(--green-bright)]"
                : "bg-[var(--text-quaternary)]",
            )}
          />
          {connectedCount}/{servers.length}
        </span>

        <Tooltip label={theme === "dark" ? "切换到浅色外观" : "切换到深色外观"}>
          <button
            type="button"
            className="ui-icon-button"
            aria-label="切换主题"
            onClick={toggleTheme}
          >
            {theme === "dark" ? (
              <Moon className="h-[14px] w-[14px]" />
            ) : (
              <Sun className="h-[14px] w-[14px]" />
            )}
          </button>
        </Tooltip>

        <Tooltip label="设置 ⌘,">
          <button
            type="button"
            className="ui-icon-button"
            aria-label="打开设置"
            onClick={() => openSettings()}
          >
            <Settings className="h-[14px] w-[14px]" />
          </button>
        </Tooltip>
      </div>
    </header>
  );
}
