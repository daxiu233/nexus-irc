import { memo, type MouseEvent } from "react";
import {
  AlertCircle,
  Copy,
  Languages,
  Loader2,
  Quote,
  RefreshCw,
} from "lucide-react";
import { Avatar } from "@/components/ui/avatar";
import { Tooltip } from "@/components/ui/tooltip";
import { IrcText } from "@/components/chat/irc-text";
import { copyText } from "@/lib/clipboard";
import { isMentioned } from "@/lib/irc";
import { nickColorStyle } from "@/lib/nick-color";
import { cn } from "@/lib/cn";
import { formatMessageTime } from "@/lib/time";
import { useAppStore } from "@/stores/app-store";
import { useChatStore } from "@/stores/chat-store";
import type { Conversation, Message, TranslationView } from "@/types/ipc";

interface MessageItemProps {
  message: Message;
  conversation: Conversation;
  grouped: boolean;
  ownNick: string;
  onQuote: (message: Message) => void;
}

function senderLabel(message: Message): string {
  if (message.kind === "notice") return `${message.sender ?? "服务器"} · NOTICE`;
  if (message.kind === "action") return `${message.sender ?? "未知用户"} · 动作`;
  return message.sender ?? "服务器";
}

function TranslationContent({
  translation,
  message,
  compact = false,
}: {
  translation: TranslationView;
  message: Message;
  compact?: boolean;
}) {
  const retranslateMessage = useChatStore((state) => state.retranslateMessage);

  if (translation.status === "pending") {
    return (
      <div className="translation-block flex items-center gap-2" data-status="pending">
        <Loader2 className="h-3 w-3 animate-spin" />
        <span>正在翻译…</span>
        {translation.providerName ? (
          <span className="text-[11.5px] text-[var(--text-quaternary)]">
            {translation.providerName}
          </span>
        ) : null}
      </div>
    );
  }

  if (translation.status === "error") {
    return (
      <div className="translation-block flex items-center gap-2" data-status="error">
        <AlertCircle className="h-3 w-3 shrink-0 text-[var(--red)]" />
        <span className="min-w-0 flex-1 truncate">
          翻译失败{translation.error ? ` · ${translation.error}` : ""}
        </span>
        <button
          type="button"
          className="inline-flex h-6 shrink-0 items-center gap-1 rounded px-1.5 text-[11.5px] font-medium text-[var(--accent)] hover:bg-[var(--accent-soft)]"
          onClick={() => void retranslateMessage(message.id)}
        >
          <RefreshCw className="h-2.5 w-2.5" />
          重试
        </button>
      </div>
    );
  }

  if (translation.status !== "success" || !translation.content) return null;

  return (
    <div
      className={cn("translation-block", compact && "mt-1.5")}
      data-status="success"
    >
      {/* Provider and language pair only on hover/focus: repeating
          "译文 · DeepL en → zh-CN" on every message was visual noise. */}
      <span className="sr-only">译文：</span>
      <div className="translation-meta" aria-hidden="true">
        <Languages className="h-2.5 w-2.5" />
        {translation.providerName ? <span>{translation.providerName}</span> : null}
        {translation.sourceLang && translation.targetLang ? (
          <span className="font-normal">
            {translation.sourceLang} → {translation.targetLang}
          </span>
        ) : null}
      </div>
      <IrcText
        text={translation.content}
        className="text-[14.5px] leading-[1.55] text-[var(--text-secondary)]"
      />
    </div>
  );
}

function ActionButton({
  label,
  children,
  onClick,
}: {
  label: string;
  children: React.ReactNode;
  onClick: () => void;
}) {
  return (
    <Tooltip label={label} side="top" delayDuration={300}>
      <button type="button" aria-label={label} onClick={onClick}>
        {children}
      </button>
    </Tooltip>
  );
}

function MessageBody({
  message,
  conversation,
  ownNick,
}: {
  message: Message;
  conversation: Conversation;
  ownNick: string;
}) {
  const mentioned = !message.isOwn && isMentioned(message.content, ownNick);
  const isAction = message.kind === "action";
  const isNotice = message.kind === "notice";
  const translation = message.translation;
  const translationVisible = conversation.translationEnabled;
  const mode = conversation.displayMode;

  const original = (
    <IrcText
      text={message.content}
      className={cn(
        "break-words text-[var(--text-primary)]",
        isAction && "irc-action",
        isNotice && "text-[var(--text-secondary)]",
        mentioned && "font-medium",
      )}
    />
  );

  if (!translationVisible) return <div className="min-w-0">{original}</div>;

  if (mode === "translated") {
    if (translation?.status === "success" && translation.content) {
      return (
        <div className="min-w-0">
          <IrcText
            text={translation.content}
            className="break-words text-[var(--text-primary)]"
          />
          <div className="mt-0.5 text-[11px] text-[var(--text-quaternary)]">
            {translation.providerName ?? "译文"}
            {translation.sourceLang && translation.targetLang
              ? ` · ${translation.sourceLang} → ${translation.targetLang}`
              : ""}
          </div>
        </div>
      );
    }
    return (
      <div className="min-w-0">
        {original}
        {translation ? (
          <TranslationContent translation={translation} message={message} compact />
        ) : null}
      </div>
    );
  }

  if (mode === "hover") {
    return (
      <div className="relative min-w-0">
        {original}
        {translation?.status === "success" && translation.content ? (
          <>
            <div className="hover-translation" aria-hidden="true">
              <IrcText text={translation.content} />
            </div>
            {/* The popover only shows on hover/focus; screen readers always
                get the translation. */}
            <span className="sr-only">译文：{translation.content}</span>
          </>
        ) : null}
      </div>
    );
  }

  return (
    <div className="min-w-0">
      {original}
      {translation ? (
        <TranslationContent translation={translation} message={message} />
      ) : null}
    </div>
  );
}

export const MessageItem = memo(function MessageItem({
  message,
  conversation,
  grouped,
  ownNick,
  onQuote,
}: MessageItemProps) {
  const retranslateMessage = useChatStore((state) => state.retranslateMessage);
  const openDirectMessage = useChatStore((state) => state.openDirectMessage);
  const pushToast = useAppStore((state) => state.pushToast);
  const mentioned = !message.isOwn && isMentioned(message.content, ownNick);
  const sender = message.sender ?? "服务器";
  const translationReady =
    message.translation?.status === "success" && Boolean(message.translation.content);

  const copy = async (text: string, label: string) => {
    const copied = await copyText(text);
    pushToast(copied ? `${label}已复制` : "无法访问剪贴板", copied ? "success" : "error");
  };

  const handleSenderClick = (event: MouseEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    if (!message.isOwn && message.sender) void openDirectMessage(message.sender);
  };

  return (
    <article
      className="message-row group/message"
      data-own={message.isOwn}
      data-mentioned={mentioned}
      data-grouped={grouped}
      aria-label={`${sender} 的消息`}
    >
      <div className="message-actions" role="toolbar" aria-label="消息操作">
        <ActionButton
          label="复制原文"
          onClick={() => void copy(message.content, "原文")}
        >
          <Copy className="h-3 w-3" />
        </ActionButton>
        {translationReady ? (
          <ActionButton
            label="复制译文"
            onClick={() =>
              void copy(message.translation?.content ?? "", "译文")
            }
          >
            <Languages className="h-3 w-3" />
          </ActionButton>
        ) : null}
        <ActionButton
          label={message.translation ? "重新翻译" : "翻译这条消息"}
          onClick={() => void retranslateMessage(message.id)}
        >
          <RefreshCw className="h-3 w-3" />
        </ActionButton>
        <ActionButton label="引用" onClick={() => onQuote(message)}>
          <Quote className="h-3 w-3" />
        </ActionButton>
      </div>

      <div className="flex min-w-0 gap-2.5">
        <div className="flex w-[38px] shrink-0 justify-center pt-[2px]">
          {grouped ? (
            <span className="message-time select-none font-mono text-[12px] leading-[1.7] tabular-nums text-[var(--text-quaternary)]">
              {formatMessageTime(message.timestamp)}
            </span>
          ) : (
            <Avatar nick={sender} size="md" className="mt-px rounded-full" />
          )}
        </div>

        <div className="min-w-0 flex-1">
          {!grouped ? (
            <div className="mb-0.5 flex min-w-0 items-baseline gap-2">
              <button
                type="button"
                className={cn(
                  "truncate text-[14px] font-semibold tracking-[-0.005em] hover:underline",
                  message.kind === "notice"
                    ? "text-[var(--orange)]"
                    : message.sender
                      ? "nick-color"
                      : "text-[var(--text-primary)]",
                )}
                style={message.sender ? nickColorStyle(message.sender) : undefined}
                onClick={handleSenderClick}
                title={message.isOwn ? "你" : `与 ${sender} 私信`}
              >
                {senderLabel(message)}
              </button>
              {message.isOwn ? (
                <span className="rounded bg-[var(--accent-soft)] px-1 py-px text-[10px] font-semibold uppercase tracking-wide text-[var(--accent)]">
                  你
                </span>
              ) : null}
              {mentioned ? (
                <span className="rounded bg-[var(--bg-message-mention)] px-1 py-px text-[10px] font-semibold text-[var(--orange)]">
                  提及
                </span>
              ) : null}
              <time
                className="shrink-0 font-mono text-[12px] tabular-nums text-[var(--text-quaternary)]"
                dateTime={new Date(message.timestamp).toISOString()}
                title={new Date(message.timestamp).toLocaleString("zh-CN")}
              >
                {formatMessageTime(message.timestamp)}
              </time>
            </div>
          ) : null}

          <MessageBody
            message={message}
            conversation={conversation}
            ownNick={ownNick}
          />
        </div>
      </div>
    </article>
  );
});
