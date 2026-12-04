import { useEffect, useLayoutEffect, useRef } from "react";
import { Loader2, Server, X } from "lucide-react";
import { IrcText } from "@/components/chat/irc-text";
import { formatMessageTime } from "@/lib/time";
import { useChatStore } from "@/stores/chat-store";
import { useServerBufferStore } from "@/stores/server-buffer-store";
import type { Message } from "@/types/ipc";

const STICK_THRESHOLD_PX = 48;

function lineTone(message: Message): string {
  if (message.kind === "error") return "var(--red)";
  if (message.kind === "notice") return "var(--orange)";
  return "var(--text-secondary)";
}

/** Read-only view of a server's MOTD, numerics, notices and errors. */
export function ServerBufferView({ serverId }: { serverId: string }) {
  const server = useChatStore((state) =>
    state.servers.find((entry) => entry.config.id === serverId),
  );
  const buffer = useServerBufferStore((state) => state.buffers[serverId]);
  const close = useServerBufferStore((state) => state.close);
  const loadOlder = useServerBufferStore((state) => state.loadOlder);
  const scrollRef = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  const messages = buffer?.messages ?? [];
  const lastId = messages[messages.length - 1]?.id;

  useLayoutEffect(() => {
    const element = scrollRef.current;
    if (element && pinned.current) element.scrollTop = element.scrollHeight;
  }, [lastId]);

  useEffect(() => {
    pinned.current = true;
  }, [serverId]);

  return (
    <main
      className="flex min-h-0 min-w-0 flex-1 flex-col bg-[var(--bg-content)]"
      aria-label={`${server?.config.name ?? "服务器"} 服务器消息`}
    >
      <div className="flex h-[calc(var(--pane-header-height)+1px)] flex-none items-center gap-2 border-b border-[var(--border-subtle)] px-4">
        <Server className="h-4 w-4 text-[var(--text-tertiary)]" aria-hidden="true" />
        <h2 className="min-w-0 truncate text-[13px] font-semibold text-[var(--text-primary)]">
          {server?.config.name ?? serverId} · 服务器消息
        </h2>
        <span className="truncate text-[11px] text-[var(--text-tertiary)]">
          MOTD、服务器通知与错误
        </span>
        <button
          type="button"
          className="ui-icon-button ml-auto h-7 w-7"
          aria-label="关闭服务器消息"
          onClick={close}
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>

      <div
        ref={scrollRef}
        className="scroll-thin min-h-0 flex-1 overflow-y-auto px-4 py-3 font-mono text-[12px] leading-5"
        onScroll={(event) => {
          const element = event.currentTarget;
          pinned.current =
            element.scrollHeight - element.scrollTop - element.clientHeight < STICK_THRESHOLD_PX;
        }}
      >
        {buffer?.hasMore ? (
          <button
            type="button"
            className="ui-text-button mb-2"
            disabled={buffer.loading}
            onClick={() => void loadOlder(serverId)}
          >
            {buffer.loading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
            加载更早的消息
          </button>
        ) : null}
        {buffer?.error ? (
          <div role="alert" className="mb-2 text-[var(--red)]">
            {buffer.error}
          </div>
        ) : null}
        {!buffer || (buffer.loading && messages.length === 0) ? (
          <div className="py-10 text-center text-[var(--text-tertiary)]">正在加载…</div>
        ) : messages.length === 0 ? (
          <div className="py-10 text-center text-[var(--text-tertiary)]">暂无服务器消息</div>
        ) : (
          <ul className="space-y-0.5">
            {messages.map((message) => (
              <li key={message.id} className="flex gap-3">
                <time
                  className="w-12 shrink-0 text-[var(--text-quaternary)]"
                  dateTime={new Date(message.timestamp).toISOString()}
                >
                  {formatMessageTime(message.timestamp)}
                </time>
                {message.sender ? (
                  <span className="shrink-0 text-[var(--text-tertiary)]">{message.sender}</span>
                ) : null}
                <div className="min-w-0 flex-1" style={{ color: lineTone(message) }}>
                  {message.kind === "error" ? <span className="sr-only">错误：</span> : null}
                  <IrcText text={message.content} className="break-words" />
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </main>
  );
}
