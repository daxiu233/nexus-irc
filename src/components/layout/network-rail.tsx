import { Languages, Plus, Settings2 } from "lucide-react";
import { Avatar } from "@/components/ui/avatar";
import { Tooltip } from "@/components/ui/tooltip";
import { useAppStore } from "@/stores/app-store";
import { serverInitials, useChatStore } from "@/stores/chat-store";
import { cn } from "@/lib/cn";
import type { ConnectionState } from "@/types/ipc";

export function connectionLabel(state: ConnectionState): string {
  switch (state) {
    case "connected":
      return "已连接";
    case "connecting":
      return "正在连接";
    case "reconnecting":
      return "正在重连";
    case "error":
      return "连接出错";
    default:
      return "未连接";
  }
}

export function NetworkRail() {
  const servers = useChatStore((state) => state.servers);
  const activeServerId = useChatStore((state) => state.activeServerId);
  const selectServer = useChatStore((state) => state.selectServer);
  const providers = useChatStore((state) => state.providers);
  const providerHealth = useChatStore((state) => state.providerHealth);
  const openOnboarding = useAppStore((state) => state.openOnboarding);
  const openSettings = useAppStore((state) => state.openSettings);

  const activeServer = servers.find((server) => server.config.id === activeServerId);
  const defaultProvider = providers.find((provider) => provider.isDefault);
  const defaultHealth = defaultProvider
    ? providerHealth[defaultProvider.id]
    : undefined;

  return (
    <nav className="network-rail" aria-label="IRC 网络">
      <div className="flex flex-1 flex-col items-center gap-2 pt-3">
        {servers.map((server) => {
          const active = server.config.id === activeServerId;
          const unread = server.unreadCount > 0;
          return (
            <Tooltip
              key={server.config.id}
              side="right"
              label={`${server.config.name} · ${connectionLabel(server.status.state)}${
                unread ? ` · ${server.unreadCount} 条未读` : ""
              }`}
            >
              <button
                type="button"
                className="rail-server-button"
                data-active={active}
                aria-label={`${server.config.name}，${connectionLabel(server.status.state)}`}
                aria-current={active ? "true" : undefined}
                onClick={() => void selectServer(server.config.id)}
              >
                <span className="rail-server-icon">
                  {serverInitials(server.config.name).toLocaleUpperCase()}
                </span>
                <span
                  className="connection-dot"
                  data-state={server.status.state}
                  aria-hidden="true"
                />
                {server.mentionCount > 0 ? (
                  <span className="absolute -right-0.5 top-0 grid h-4 min-w-4 place-items-center rounded-full border-2 border-[var(--bg-rail)] bg-[var(--red-bright)] px-1 text-[8px] font-bold leading-none text-white">
                    {server.mentionCount}
                  </span>
                ) : null}
              </button>
            </Tooltip>
          );
        })}

        <div className="my-0.5 h-px w-7 bg-[var(--border-subtle)]" />

        <Tooltip label="添加 IRC 网络" side="right">
          <button
            type="button"
            className="grid h-[38px] w-[38px] place-items-center rounded-[10px] border border-dashed border-[var(--border)] text-[var(--text-tertiary)] transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-secondary)]"
            aria-label="添加 IRC 网络"
            onClick={() => openOnboarding(0)}
          >
            <Plus className="h-4 w-4" strokeWidth={1.8} />
          </button>
        </Tooltip>
      </div>

      <div className="flex flex-col items-center gap-1.5 pb-3">
        <Tooltip
          side="right"
          label={
            defaultProvider
              ? `${defaultProvider.name} · ${defaultHealth?.message ?? "尚未测试"}`
              : "配置翻译服务"
          }
        >
          <button
            type="button"
            className="ui-icon-button relative"
            aria-label="翻译服务"
            onClick={() => openSettings("providers")}
          >
            <Languages className="h-[14px] w-[14px]" />
            <span
              className={cn(
                "absolute bottom-[3px] right-[3px] h-1.5 w-1.5 rounded-full ring-2 ring-[var(--bg-rail)]",
                defaultHealth?.status === "ok"
                  ? "bg-[var(--green-bright)]"
                  : defaultHealth?.status === "error"
                    ? "bg-[var(--red-bright)]"
                    : "bg-[var(--orange-bright)]",
              )}
            />
          </button>
        </Tooltip>

        <Tooltip side="right" label="偏好设置">
          <button
            type="button"
            className="ui-icon-button"
            aria-label="偏好设置"
            onClick={() => openSettings()}
          >
            <Settings2 className="h-[14px] w-[14px]" />
          </button>
        </Tooltip>

        {activeServer && activeServer.config.nick ? (
          <Tooltip
            side="right"
            label={`${activeServer.config.nick} · ${connectionLabel(activeServer.status.state)}`}
          >
            <button
              type="button"
              className="mt-1 rounded-full p-0.5 ring-offset-2 ring-offset-[var(--bg-rail)] hover:ring-1 hover:ring-[var(--border)]"
              aria-label={`当前昵称 ${activeServer.config.nick}，${connectionLabel(activeServer.status.state)}`}
              onClick={() => openSettings("networks")}
            >
              <Avatar nick={activeServer.config.nick} size="sm" className="rounded-full" />
            </button>
          </Tooltip>
        ) : null}
      </div>
    </nav>
  );
}
