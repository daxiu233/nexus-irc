import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { useState } from "react";
import {
  ChevronDown,
  ChevronUp,
  Copy,
  Hash,
  Languages,
  LogOut,
  MoreHorizontal,
  Search,
  Settings2,
  Star,
  StarOff,
  Users,
  Wifi,
  X,
} from "lucide-react";
import { IrcText } from "@/components/chat/irc-text";
import { Avatar } from "@/components/ui/avatar";
import { DisplayModeControl } from "@/components/ui/display-mode-control";
import { Tooltip } from "@/components/ui/tooltip";
import { copyText } from "@/lib/clipboard";
import { cn } from "@/lib/cn";
import { useAppStore } from "@/stores/app-store";
import { useChatStore } from "@/stores/chat-store";
import type { Conversation, ServerView } from "@/types/ipc";
import { isImeComposing } from "@/lib/composer";

interface ChatHeaderProps {
  conversation: Conversation;
  server: ServerView | undefined;
  memberCount: number;
  searchOpen: boolean;
  searchQuery: string;
  resultCount: number;
  onToggleSearch: () => void;
  onSearchChange: (query: string) => void;
  onCloseSearch: () => void;
}

function statusLabel(server: ServerView | undefined): string {
  if (!server) return "未知网络";
  switch (server.status.state) {
    case "connected":
      return "已连接";
    case "connecting":
      return "正在连接";
    case "authenticating":
      return "正在认证";
    case "reconnecting":
      return "正在重连";
    case "error":
      return "连接错误";
    default:
      return "已断开";
  }
}

export function ChatHeader({
  conversation,
  server,
  memberCount,
  searchOpen,
  searchQuery,
  resultCount,
  onToggleSearch,
  onSearchChange,
  onCloseSearch,
}: ChatHeaderProps) {
  const memberPanelVisible = useAppStore((state) => state.memberPanelVisible);
  const setMemberPanelVisible = useAppStore((state) => state.setMemberPanelVisible);
  const openSettings = useAppStore((state) => state.openSettings);
  const pushToast = useAppStore((state) => state.pushToast);
  const toggleFavorite = useChatStore((state) => state.toggleFavorite);
  const toggleTranslation = useChatStore((state) => state.toggleTranslation);
  const joinChannel = useChatStore((state) => state.joinChannel);
  const leaveChannel = useChatStore((state) => state.leaveChannel);
  const connected = server?.status.state === "connected";

  return (
    <header className="chat-header">
      <div className="flex h-[var(--pane-header-height)] items-center gap-3 px-4">
        {conversation.kind === "dm" ? (
          <Avatar nick={conversation.name} size="sm" className="rounded-full" />
        ) : (
          <span className="grid h-[26px] w-[26px] shrink-0 place-items-center rounded-[7px] bg-[var(--bg-hover)] text-[var(--text-secondary)]">
            <Hash className="h-4 w-4" strokeWidth={2} />
          </span>
        )}

        <div className="flex min-w-0 flex-1 items-baseline gap-2.5">
          <h1 className="shrink-0 max-w-[min(32vw,320px)] truncate text-[15px] font-semibold tracking-[-0.01em] text-[var(--text-primary)]">
            {conversation.name}
          </h1>
          {conversation.kind === "dm" ? (
            <span className="shrink-0 text-[12px] text-[var(--text-tertiary)]">
              私信
            </span>
          ) : null}
          <span
            className="hidden shrink-0 items-center gap-1.5 text-[11.5px] text-[var(--text-tertiary)] sm:flex"
            title={server?.status.message ?? statusLabel(server)}
          >
            <span
              className={cn(
                "h-1.5 w-1.5 rounded-full",
                connected ? "bg-[var(--green-bright)]" : "bg-[var(--orange-bright)]",
              )}
            />
            {statusLabel(server)}
          </span>
        </div>

        <div className="ml-auto flex shrink-0 items-center gap-0.5">
          <DisplayModeControl
            conversation={conversation}
            className="header-display-mode mr-1"
          />

          <Tooltip label={conversation.translationEnabled ? "暂停自动翻译" : "启用自动翻译"}>
            <button
              type="button"
              className="ui-icon-button"
              data-active={conversation.translationEnabled}
              aria-label={conversation.translationEnabled ? "暂停自动翻译" : "启用自动翻译"}
              aria-pressed={conversation.translationEnabled}
              onClick={() => toggleTranslation(conversation.id)}
            >
              <Languages className="h-4 w-4" />
            </button>
          </Tooltip>

          <Tooltip label="搜索当前频道 ⌘F">
            <button
              type="button"
              className="ui-icon-button"
              data-active={searchOpen}
              aria-label="搜索当前频道"
              aria-pressed={searchOpen}
              onClick={onToggleSearch}
            >
              <Search className="h-4 w-4" />
            </button>
          </Tooltip>

          <Tooltip label={`${memberPanelVisible ? "隐藏" : "显示"}成员列表`}>
            <button
              type="button"
              className={cn("ui-icon-button gap-1.5", memberCount > 0 && "w-auto px-2")}
              /* No accent fill: the visible member panel already shows the state. */
              aria-label={memberPanelVisible ? "隐藏成员列表" : "显示成员列表"}
              aria-pressed={memberPanelVisible}
              onClick={() => setMemberPanelVisible(!memberPanelVisible)}
            >
              <Users className="h-4 w-4 shrink-0" />
              {memberCount > 0 ? (
                <span className="text-[12px] tabular-nums text-[var(--text-tertiary)]">
                  {memberCount}
                </span>
              ) : null}
            </button>
          </Tooltip>

          <DropdownMenu.Root>
            <DropdownMenu.Trigger asChild>
              <button
                type="button"
                className="ui-icon-button"
                aria-label="频道操作"
              >
                <MoreHorizontal className="h-4 w-4" />
              </button>
            </DropdownMenu.Trigger>
            <DropdownMenu.Portal>
              <DropdownMenu.Content
                className="popover-content"
                side="bottom"
                align="end"
                sideOffset={5}
                collisionPadding={8}
              >
                <DropdownMenu.Item
                  className="menu-item"
                  onSelect={() => toggleFavorite(conversation.id)}
                >
                  {conversation.isFavorite ? (
                    <StarOff className="h-3.5 w-3.5" />
                  ) : (
                    <Star className="h-3.5 w-3.5" />
                  )}
                  {conversation.isFavorite ? "取消收藏" : "收藏频道"}
                </DropdownMenu.Item>
                <DropdownMenu.Item
                  className="menu-item"
                  onSelect={() => {
                    const text = conversation.topic
                      ? `${conversation.name} · ${conversation.topic}`
                      : conversation.name;
                    void copyText(text).then((copied) =>
                      pushToast(
                        copied ? "频道信息已复制" : "无法访问剪贴板",
                        copied ? "success" : "error",
                      ),
                    );
                  }}
                >
                  <Copy className="h-3.5 w-3.5" />
                  复制频道信息
                </DropdownMenu.Item>
                <DropdownMenu.Separator className="menu-separator" />
                <DropdownMenu.Item
                  className="menu-item"
                  onSelect={() => openSettings("translation")}
                >
                  <Settings2 className="h-3.5 w-3.5" />
                  频道翻译设置
                </DropdownMenu.Item>
                <DropdownMenu.Item
                  className="menu-item"
                  onSelect={() => openSettings("networks")}
                >
                  <Wifi className="h-3.5 w-3.5" />
                  网络连接设置
                </DropdownMenu.Item>
                {conversation.kind === "channel" ? (
                  <>
                    <DropdownMenu.Separator className="menu-separator" />
                    <DropdownMenu.Item
                      className="menu-item"
                      onSelect={() => {
                        if (conversation.isJoined) void leaveChannel(conversation.id);
                        else void joinChannel(conversation.serverId, conversation.name);
                      }}
                    >
                      {conversation.isJoined ? (
                        <LogOut className="h-3.5 w-3.5" />
                      ) : (
                        <Hash className="h-3.5 w-3.5" />
                      )}
                      {conversation.isJoined ? "离开频道" : "重新加入频道"}
                    </DropdownMenu.Item>
                  </>
                ) : null}
              </DropdownMenu.Content>
            </DropdownMenu.Portal>
          </DropdownMenu.Root>
        </div>
      </div>

      {conversation.topic ? (
        <TopicBar key={conversation.id} topic={conversation.topic} />
      ) : null}

      {searchOpen ? (
        <div className="flex h-9 items-center gap-2 border-t border-[var(--border-subtle)] px-4">
          <Search className="h-3.5 w-3.5 shrink-0 text-[var(--text-tertiary)]" />
          <input
            autoFocus
            value={searchQuery}
            onChange={(event) => onSearchChange(event.target.value)}
            placeholder={`在 ${conversation.name} 中搜索`}
            className="h-full min-w-0 flex-1 border-0 bg-transparent text-[12px] text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)]"
            aria-label="搜索当前频道消息"
            onKeyDown={(event) => {
              if (isImeComposing(event)) return;
              if (event.key === "Escape") {
                event.stopPropagation();
                onCloseSearch();
              }
            }}
          />
          <span className="shrink-0 text-[10px] tabular-nums text-[var(--text-tertiary)]">
            {searchQuery.trim() ? `${resultCount} 条结果` : "输入关键词"}
          </span>
          <button
            type="button"
            className="ui-icon-button h-6 w-6"
            aria-label="关闭搜索"
            onClick={onCloseSearch}
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      ) : null}

    </header>
  );
}

/**
 * Channel topic, collapsed to a single line by default so long topics do
 * not eat the message area. Rendered with IrcText so links are clickable
 * and IRC formatting codes are interpreted instead of shown raw.
 */
function TopicBar({ topic }: { topic: string }) {
  const [expanded, setExpanded] = useState(false);
  return (
    <div className="flex items-start gap-2 border-t border-[var(--border-subtle)] px-4 py-1.5 text-[12.5px] leading-5 text-[var(--text-tertiary)]">
      <span className="mt-[1px] shrink-0 text-[11px] font-semibold tracking-[0.02em] text-[var(--text-tertiary)]">
        主题
      </span>
      <IrcText
        text={expanded ? topic : topic.replace(/\s*\n\s*/g, " ")}
        className={cn(
          "min-w-0 flex-1 break-words",
          expanded ? "max-h-40 overflow-y-auto" : "topic-collapsed",
        )}
      />
      <button
        type="button"
        className="ui-icon-button h-5 w-5 shrink-0"
        aria-expanded={expanded}
        aria-label={expanded ? "收起频道主题" : "展开频道主题"}
        onClick={() => setExpanded((value) => !value)}
      >
        {expanded ? (
          <ChevronUp className="h-3.5 w-3.5" />
        ) : (
          <ChevronDown className="h-3.5 w-3.5" />
        )}
      </button>
    </div>
  );
}
