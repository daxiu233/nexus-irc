import { useEffect, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { Hash, Loader2, Plus, X } from "lucide-react";
import { useAppStore } from "@/stores/app-store";
import { useChatStore } from "@/stores/chat-store";
import { isImeComposing } from "@/lib/composer";

const SUGGESTIONS = ["#general", "#rust", "#linux", "#debian", "#python", "#security"];

export function JoinChannelDialog() {
  const open = useAppStore((state) => state.joinDialogOpen);
  const joinDialogServerId = useAppStore((state) => state.joinDialogServerId);
  const setOpen = useAppStore((state) => state.setJoinDialogOpen);
  const activeServerId = useChatStore((state) => state.activeServerId);
  const servers = useChatStore((state) => state.servers);
  const joinChannel = useChatStore((state) => state.joinChannel);

  const [channel, setChannel] = useState("");
  const [serverId, setServerId] = useState(activeServerId ?? "");
  const [joining, setJoining] = useState(false);

  useEffect(() => {
    if (!open) return;
    setChannel("");
    setServerId(joinDialogServerId ?? activeServerId ?? servers[0]?.config.id ?? "");
    setJoining(false);
  }, [activeServerId, joinDialogServerId, open, servers]);

  const submit = async () => {
    const target = channel.trim();
    if (!target || !serverId || joining) return;
    setJoining(true);
    const joined = await joinChannel(serverId, target);
    setJoining(false);
    if (joined) setOpen(false);
  };

  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Portal>
        <Dialog.Overlay className="dialog-overlay" />
        <Dialog.Content className="dialog-content fixed left-1/2 top-1/2 z-[86] w-[min(430px,calc(100vw-48px))] -translate-x-1/2 -translate-y-1/2 rounded-[13px] border border-[var(--border)] bg-[var(--bg-elevated)] p-0 shadow-[var(--shadow-dialog)]">
          <div className="flex items-start gap-3 px-5 pb-4 pt-5">
            <span className="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-[var(--accent-soft)] text-[var(--accent)]">
              <Hash className="h-4 w-4" />
            </span>
            <div className="min-w-0 flex-1">
              <Dialog.Title className="text-[16px] font-semibold tracking-[-0.01em] text-[var(--text-primary)]">
                加入频道
              </Dialog.Title>
              <Dialog.Description className="mt-0.5 text-[12.5px] leading-5 text-[var(--text-tertiary)]">
                输入频道名，或选择一个常用频道。也可以随时在输入框执行
                <span className="mx-1 font-mono text-[11.5px] text-[var(--text-secondary)]">
                  /join
                </span>
                命令。
              </Dialog.Description>
            </div>
            <Dialog.Close asChild>
              <button type="button" className="ui-icon-button h-6 w-6" aria-label="关闭">
                <X className="h-3.5 w-3.5" />
              </button>
            </Dialog.Close>
          </div>

          <div className="space-y-3 border-t border-[var(--border-subtle)] px-5 py-4">
            <label className="block">
              <span className="mb-1.5 block text-[11.5px] font-medium text-[var(--text-secondary)]">
                IRC 网络
              </span>
              <select
                value={serverId}
                onChange={(event) => setServerId(event.target.value)}
                className="field h-[34px] text-[14px]"
              >
                {servers.map((server) => (
                  <option key={server.config.id} value={server.config.id}>
                    {server.config.name} · {server.config.host}
                  </option>
                ))}
              </select>
            </label>

            <label className="block">
              <span className="mb-1.5 block text-[11.5px] font-medium text-[var(--text-secondary)]">
                频道名
              </span>
              <div className="relative">
                <Hash className="pointer-events-none absolute left-2.5 top-1/2 h-3 w-3 -translate-y-1/2 text-[var(--text-tertiary)]" />
                <input
                  autoFocus
                  value={channel}
                  onChange={(event) => setChannel(event.target.value)}
                  onKeyDown={(event) => {
                    if (isImeComposing(event)) return;
                    if (event.key === "Enter") {
                      event.preventDefault();
                      void submit();
                    }
                  }}
                  className="field h-[34px] pl-7 text-[14px]"
                  placeholder="例如 general"
                  aria-label="频道名"
                />
              </div>
            </label>

            <div>
              <div className="mb-1.5 text-[11px] font-medium uppercase tracking-[0.055em] text-[var(--text-tertiary)]">
                常用频道
              </div>
              <div className="flex flex-wrap gap-1.5">
                {SUGGESTIONS.map((suggestion) => (
                  <button
                    type="button"
                    key={suggestion}
                    className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-hover)] px-2 py-1 font-mono text-[12px] text-[var(--text-secondary)] hover:border-[var(--border)] hover:text-[var(--text-primary)]"
                    onClick={() => setChannel(suggestion)}
                  >
                    {suggestion}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div className="flex items-center justify-end gap-2 rounded-b-[13px] border-t border-[var(--border-subtle)] bg-[var(--bg-hover)] px-5 py-3">
            <Dialog.Close asChild>
              <button type="button" className="ui-text-button" data-variant="ghost">
                取消
              </button>
            </Dialog.Close>
            <button
              type="button"
              className="ui-text-button"
              data-variant="primary"
              disabled={!channel.trim() || !serverId || joining}
              onClick={() => void submit()}
            >
              {joining ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Plus className="h-3.5 w-3.5" />
              )}
              加入频道
            </button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
