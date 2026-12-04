import { SettingsGroup, SettingsHint } from "@/components/settings/settings-controls";
import { errorMessage } from "@/lib/errors";
import * as api from "@/services/api";
import { useAppStore } from "@/stores/app-store";
import { useChatStore } from "@/stores/chat-store";

/** Sustained interval between outbound lines after the 5-line burst. */
export const SEND_INTERVAL_OPTIONS: { value: number; label: string }[] = [
  { value: 500, label: "每 0.5 秒 1 行（快，易被踢）" },
  { value: 1000, label: "每 1 秒 1 行" },
  { value: 1500, label: "每 1.5 秒 1 行" },
  { value: 2000, label: "每 2 秒 1 行（默认）" },
  { value: 3000, label: "每 3 秒 1 行" },
  { value: 5000, label: "每 5 秒 1 行（最稳）" },
];

export const DEFAULT_SEND_INTERVAL_MS = 2000;

export function SendRateSettings() {
  const servers = useChatStore((state) => state.servers);
  const pushToast = useAppStore((state) => state.pushToast);

  if (servers.length === 0) return null;

  const change = async (serverId: string, sendIntervalMs: number) => {
    const server = servers.find((entry) => entry.config.id === serverId);
    if (!server) return;
    try {
      const updated = await api.updateServer({ ...server.config, sendIntervalMs });
      useChatStore.getState().updateServerConfig(updated);
      pushToast("发送速率已保存，已连接的网络会自动重连", "success");
    } catch (error) {
      pushToast(errorMessage(error), "error");
    }
  };

  return (
    <SettingsGroup title="发送速率">
      <div className="space-y-2 px-4 py-3">
        {servers.map((server) => {
          const current = server.config.sendIntervalMs ?? DEFAULT_SEND_INTERVAL_MS;
          const known = SEND_INTERVAL_OPTIONS.some((option) => option.value === current);
          return (
            <label
              key={server.config.id}
              className="flex items-center gap-3 text-[12.5px] text-[var(--text-secondary)]"
            >
              <span className="min-w-0 flex-1 truncate">{server.config.name}</span>
              <select
                className="field h-[32px] w-auto min-w-[190px] text-[13px]"
                value={current}
                aria-label={`${server.config.name} 发送速率`}
                onChange={(event) => void change(server.config.id, Number(event.target.value))}
              >
                {known ? null : <option value={current}>每 {current} 毫秒 1 行</option>}
                {SEND_INTERVAL_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </label>
          );
        })}
      </div>
      <SettingsHint>
        连续发送时先放行 5 行，之后按这里的间隔发送。粘贴长文本在 Libera/OFTC 等网络上过快会触发 Excess Flood 被断开。
      </SettingsHint>
    </SettingsGroup>
  );
}
