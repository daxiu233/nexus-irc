import { useMemo, useState } from "react";
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  ChevronDown,
  ChevronRight,
  Hash,
  Info,
  LogOut,
  Pencil,
} from "lucide-react";
import { IrcText } from "@/components/chat/irc-text";
import { systemGroupSummary, systemMessageText } from "@/lib/system-text";
import { formatMessageTime } from "@/lib/time";
import type { Message, MessageKind } from "@/types/ipc";

interface SystemMessageProps {
  messages: Message[];
}

function SystemIcon({ kind }: { kind: MessageKind }) {
  const className = "h-3 w-3 shrink-0";
  switch (kind) {
    case "join":
      return <ArrowRight className={className} />;
    case "part":
      return <ArrowLeft className={className} />;
    case "quit":
      return <LogOut className={className} />;
    case "nick":
      return <Pencil className={className} />;
    case "mode":
      return <Hash className={className} />;
    case "topic":
      return <Info className={className} />;
    case "kick":
    case "error":
      return <AlertCircle className={className} />;
    default:
      return <Info className={className} />;
  }
}

function systemTone(kind: MessageKind): string {
  if (kind === "error" || kind === "kick") return "var(--red)";
  if (kind === "join") return "var(--green)";
  if (kind === "topic" || kind === "mode") return "var(--accent)";
  return "var(--text-tertiary)";
}

export function SystemMessage({ messages }: SystemMessageProps) {
  const [expanded, setExpanded] = useState(false);
  const first = messages[0];
  const canExpand = messages.length > 1;
  const summary = useMemo(() => systemGroupSummary(messages), [messages]);

  if (!first) return null;

  const toggle = canExpand ? (
    <button
      type="button"
      className="ml-auto flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-[11.5px] text-[var(--text-tertiary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-secondary)]"
      onClick={() => setExpanded((value) => !value)}
      aria-expanded={expanded}
    >
      {expanded ? <ChevronDown className="h-2.5 w-2.5" /> : <ChevronRight className="h-2.5 w-2.5" />}
      {expanded ? "收起" : `展开 ${messages.length} 条`}
    </button>
  ) : null;

  return (
    <div className="mx-5 my-0.5 rounded-md px-2 py-1 text-[12.5px] leading-[1.5] text-[var(--text-tertiary)] hover:bg-[var(--bg-message-hover)]">
      {canExpand && !expanded ? (
        <div className="flex min-w-0 items-baseline gap-2" title={summary}>
          <span className="shrink-0 self-center" style={{ color: systemTone(first.kind) }}>
            <SystemIcon kind={first.kind} />
          </span>
          <span className="shrink-0 font-mono text-[12px] tabular-nums text-[var(--text-tertiary)]">
            {formatMessageTime(first.timestamp)}
          </span>
          <span className="min-w-0 truncate">{summary}</span>
          {toggle}
        </div>
      ) : (
        messages.map((message, index) => (
          // Each row keeps its own icon and colour: a join, a quit and a mode
          // change folded together are no longer drawn as the first kind.
          <div
            key={message.id}
            className="flex min-w-0 items-baseline gap-2"
            title={new Date(message.timestamp).toLocaleString("zh-CN")}
          >
            <span className="shrink-0 self-center" style={{ color: systemTone(message.kind) }}>
              <SystemIcon kind={message.kind} />
            </span>
            <span className="shrink-0 font-mono text-[12px] tabular-nums text-[var(--text-tertiary)]">
              {formatMessageTime(message.timestamp)}
            </span>
            <IrcText
              text={systemMessageText(message)}
              className="min-w-0 break-words text-[12.5px] text-[var(--text-tertiary)]"
            />
            {index === messages.length - 1 ? toggle : null}
          </div>
        ))
      )}
    </div>
  );
}
