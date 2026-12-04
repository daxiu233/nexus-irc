import { useMemo, useRef, useState } from "react";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import {
  ArrowDown,
  ArrowUp,
  CheckCheck,
  ChevronDown,
  ChevronRight,
  Copy,
  Hash,
  Languages,
  LogOut,
  MessageSquare,
  MoreHorizontal,
  Plus,
  Search,
  Server,
  Settings2,
  Star,
  StarOff,
  X,
} from "lucide-react";
import { Avatar } from "@/components/ui/avatar";
import { Tooltip } from "@/components/ui/tooltip";
import { cn } from "@/lib/cn";
import { moveWithinGroup } from "@/lib/reorder";
import { hasModKey } from "@/lib/shortcuts";
import { useAppStore } from "@/stores/app-store";
import { useChatStore, serverInitials } from "@/stores/chat-store";
import { useServerBufferStore } from "@/stores/server-buffer-store";
import type { Conversation } from "@/types/ipc";
import { isImeComposing } from "@/lib/composer";
import { connectionLabel } from "@/components/layout/network-rail";

interface ChannelSidebarProps {
  width: number;
}

type SectionKey = "favorites" | "channels" | "dms";

const SECTIONS_KEY = "nexus.sidebar.sections.v1";
const DEFAULT_SECTIONS: Record<SectionKey, boolean> = {
  favorites: true,
  channels: true,
  dms: true,
};

/** Expanded/collapsed state of the sidebar groups, remembered across launches. */
export function readSections(): Record<SectionKey, boolean> {
  try {
    const parsed = JSON.parse(window.localStorage.getItem(SECTIONS_KEY) ?? "{}") as Record<
      string,
      unknown
    >;
    const sections = { ...DEFAULT_SECTIONS };
    for (const key of Object.keys(sections) as SectionKey[]) {
      if (typeof parsed[key] === "boolean") sections[key] = parsed[key] as boolean;
    }
    return sections;
  } catch {
    return { ...DEFAULT_SECTIONS };
  }
}

function writeSections(sections: Record<SectionKey, boolean>): void {
  try {
    window.localStorage.setItem(SECTIONS_KEY, JSON.stringify(sections));
  } catch {
    // Remembering collapsed groups is a convenience only.
  }
}
type DropPosition = "before" | "after";

interface DragState {
  conversationId: string;
  group: SectionKey;
  serverId: string;
}

interface DropTarget {
  conversationId: string;
  group: SectionKey;
  position: DropPosition;
}

function UnreadBadge({ conversation }: { conversation: Conversation }) {
  if (conversation.mentionCount > 0) {
    return (
      <span className="badge" data-tone="mention" title={`${conversation.mentionCount} 次提及`}>
        {conversation.mentionCount > 99 ? "99+" : conversation.mentionCount}
      </span>
    );
  }
  if (conversation.unreadCount > 0) {
    return (
      <span className="badge" data-tone="muted" title={`${conversation.unreadCount} 条未读`}>
        {conversation.unreadCount > 99 ? "99+" : conversation.unreadCount}
      </span>
    );
  }
  return null;
}

type MoveHandler = ((direction: -1 | 1) => void) | null;

function ChannelActions({
  conversation,
  onMoveUp,
  onMoveDown,
}: {
  conversation: Conversation;
  onMoveUp: MoveHandler;
  onMoveDown: MoveHandler;
}) {
  const toggleFavorite = useChatStore((state) => state.toggleFavorite);
  const toggleTranslation = useChatStore((state) => state.toggleTranslation);
  const joinChannel = useChatStore((state) => state.joinChannel);
  const leaveChannel = useChatStore((state) => state.leaveChannel);
  const markConversationRead = useChatStore((state) => state.markConversationRead);
  const openSettings = useAppStore((state) => state.openSettings);
  const pushToast = useAppStore((state) => state.pushToast);

  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild>
        <button
          type="button"
          className="row-action ui-icon-button h-5 w-5 shrink-0"
          aria-label={`${conversation.name} 操作`}
          onClick={(event) => event.stopPropagation()}
        >
          <MoreHorizontal className="h-3.5 w-3.5" />
        </button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          className="popover-content"
          side="right"
          align="start"
          sideOffset={5}
          collisionPadding={8}
        >
          <DropdownMenu.Item
            className="menu-item"
            disabled={conversation.unreadCount === 0 && conversation.mentionCount === 0}
            onSelect={() => markConversationRead(conversation.id)}
          >
            <CheckCheck className="h-3.5 w-3.5" />
            标记为已读
          </DropdownMenu.Item>
          <DropdownMenu.Item
            className="menu-item"
            onSelect={() => toggleFavorite(conversation.id)}
          >
            {conversation.isFavorite ? (
              <StarOff className="h-3.5 w-3.5" />
            ) : (
              <Star className="h-3.5 w-3.5" />
            )}
            {conversation.isFavorite ? "取消收藏" : "收藏"}
          </DropdownMenu.Item>
          <DropdownMenu.Item
            className="menu-item"
            onSelect={() => toggleTranslation(conversation.id)}
          >
            <Languages className="h-3.5 w-3.5" />
            {conversation.translationEnabled ? "暂停自动翻译" : "启用自动翻译"}
          </DropdownMenu.Item>
          {conversation.kind === "channel" ? (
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
          ) : null}
          <DropdownMenu.Item
            className="menu-item"
            onSelect={() => {
              void navigator.clipboard
                .writeText(conversation.name)
                .then(() => pushToast("频道名已复制", "success"))
                .catch(() => pushToast("无法访问剪贴板", "error"));
            }}
          >
            <Copy className="h-3.5 w-3.5" />
            复制名称
          </DropdownMenu.Item>
          {onMoveUp || onMoveDown ? (
            <>
              <DropdownMenu.Separator className="menu-separator" />
              <DropdownMenu.Item
                className="menu-item"
                disabled={!onMoveUp}
                onSelect={() => onMoveUp?.(-1)}
              >
                <ArrowUp className="h-3.5 w-3.5" />
                上移
                <span className="ml-auto pl-4 text-[11px] text-[var(--text-tertiary)]">⌥⌘↑</span>
              </DropdownMenu.Item>
              <DropdownMenu.Item
                className="menu-item"
                disabled={!onMoveDown}
                onSelect={() => onMoveDown?.(1)}
              >
                <ArrowDown className="h-3.5 w-3.5" />
                下移
                <span className="ml-auto pl-4 text-[11px] text-[var(--text-tertiary)]">⌥⌘↓</span>
              </DropdownMenu.Item>
            </>
          ) : null}
          <DropdownMenu.Separator className="menu-separator" />
          <DropdownMenu.Item
            className="menu-item"
            onSelect={() => openSettings("networks")}
          >
            <Settings2 className="h-3.5 w-3.5" />
            网络与频道设置
          </DropdownMenu.Item>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

function ChannelRow({
  conversation,
  group,
  dragState,
  dropTarget,
  onSelect,
  onDragStart,
  onDragOver,
  onDrop,
  onDragEnd,
  onMove,
}: {
  conversation: Conversation;
  group: SectionKey;
  /** Keyboard/menu alternative to drag-and-drop; null at the group edge. */
  onMove: { up: MoveHandler; down: MoveHandler };
  dragState: DragState | null;
  dropTarget: DropTarget | null;
  onSelect: (conversationId: string) => void;
  onDragStart: (
    event: React.DragEvent<HTMLDivElement>,
    conversation: Conversation,
    group: SectionKey,
  ) => void;
  onDragOver: (
    event: React.DragEvent<HTMLDivElement>,
    conversation: Conversation,
    group: SectionKey,
  ) => void;
  onDrop: (
    event: React.DragEvent<HTMLDivElement>,
    conversation: Conversation,
    group: SectionKey,
  ) => void;
  onDragEnd: () => void;
}) {
  const activeConversationId = useChatStore((state) => state.activeConversationId);
  const active = conversation.id === activeConversationId;
  const unread = conversation.unreadCount > 0 || conversation.mentionCount > 0;
  const dragging = dragState?.conversationId === conversation.id;
  const dropPosition =
    dropTarget?.conversationId === conversation.id && dropTarget.group === group
      ? dropTarget.position
      : null;

  return (
    <div
      className={cn(
        "channel-row group/row",
        dragging && "opacity-40",
      )}
      data-active={active}
      data-unread={unread}
      data-dragging={dragging || undefined}
      draggable
      onDragStart={(event) => onDragStart(event, conversation, group)}
      onDragOver={(event) => onDragOver(event, conversation, group)}
      onDrop={(event) => onDrop(event, conversation, group)}
      onDragEnd={onDragEnd}
    >
      {dropPosition ? (
        <span
          className={cn(
            "pointer-events-none absolute inset-x-1 z-10 h-0.5 rounded-full bg-[var(--accent)] shadow-[0_0_0_1px_var(--bg-sidebar)]",
            dropPosition === "before" ? "top-0" : "bottom-0",
          )}
          aria-hidden="true"
        />
      ) : null}
      <button
        type="button"
        className="flex h-full min-w-0 flex-1 items-center gap-2 text-left"
        aria-current={active ? "page" : undefined}
        aria-keyshortcuts="Alt+Meta+ArrowUp Alt+Meta+ArrowDown"
        onClick={() => onSelect(conversation.id)}
        onKeyDown={(event) => {
          if (!event.altKey || !hasModKey(event)) return;
          if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
          const handler = event.key === "ArrowUp" ? onMove.up : onMove.down;
          event.preventDefault();
          if (!handler) return;
          const button = event.currentTarget;
          handler(event.key === "ArrowUp" ? -1 : 1);
          // Keep keyboard focus on the moved row after it re-renders.
          window.requestAnimationFrame(() => button.focus());
        }}
      >
        {conversation.kind === "dm" ? (
          <span className="relative shrink-0">
            {/* No presence dot: IRC does not tell us whether the peer is online. */}
            <Avatar nick={conversation.name} size="xs" className="rounded-full" />
          </span>
        ) : (
          <Hash
            className={cn(
              "h-[13px] w-[13px] shrink-0",
              active ? "text-[var(--accent)]" : "text-[var(--text-tertiary)]",
            )}
            strokeWidth={2}
          />
        )}
        <span className="min-w-0 flex-1 truncate text-[13.5px]">{conversation.name}</span>
        {conversation.isFavorite ? (
          <Star
            className="h-2.5 w-2.5 shrink-0 fill-current text-[var(--orange-bright)] opacity-70"
            aria-label="已收藏"
          />
        ) : null}
        <UnreadBadge conversation={conversation} />
      </button>
      <ChannelActions
        conversation={conversation}
        onMoveUp={onMove.up}
        onMoveDown={onMove.down}
      />
    </div>
  );
}

function SidebarSection({
  title,
  count,
  open,
  onToggle,
  children,
}: {
  title: string;
  count: number;
  open: boolean;
  onToggle: () => void;
  children: React.ReactNode;
}) {
  return (
    <section className="mb-1">
      <button
        type="button"
        className="flex h-[30px] w-full items-center gap-1 px-1.5 text-left text-[11px] font-semibold uppercase tracking-[0.055em] text-[var(--text-tertiary)] hover:text-[var(--text-secondary)]"
        onClick={onToggle}
        aria-expanded={open}
      >
        {open ? (
          <ChevronDown className="h-2.5 w-2.5" />
        ) : (
          <ChevronRight className="h-2.5 w-2.5" />
        )}
        <span>{title}</span>
        <span className="ml-auto font-normal tabular-nums text-[var(--text-quaternary)]">
          {count}
        </span>
      </button>
      {open ? <div className="space-y-px">{children}</div> : null}
    </section>
  );
}

/** Opens the network's server buffer (MOTD, notices, numerics, errors). */
function ServerBufferEntry({ serverId }: { serverId: string }) {
  const openServerId = useServerBufferStore((state) => state.openServerId);
  const open = useServerBufferStore((state) => state.open);
  const active = openServerId === serverId;
  return (
    <button
      type="button"
      className={cn(
        "mb-1 flex h-8 w-full items-center gap-2 rounded-md px-2 text-[12.5px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]",
        active && "bg-[var(--bg-selected)] text-[var(--text-primary)]",
      )}
      aria-current={active ? "page" : undefined}
      onClick={() => void open(serverId)}
    >
      <Server className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      <span className="truncate">服务器消息</span>
    </button>
  );
}

export function ChannelSidebar({ width }: ChannelSidebarProps) {
  const activeServerId = useChatStore((state) => state.activeServerId);
  const servers = useChatStore((state) => state.servers);
  const conversations = useChatStore((state) => state.conversations);
  const selectConversation = useChatStore((state) => state.selectConversation);
  const reorderConversations = useChatStore(
    (state) => state.reorderConversations,
  );
  const openSettings = useAppStore((state) => state.openSettings);
  const setJoinDialogOpen = useAppStore((state) => state.setJoinDialogOpen);
  const [query, setQuery] = useState("");
  const [dragState, setDragState] = useState<DragState | null>(null);
  const [dropTarget, setDropTarget] = useState<DropTarget | null>(null);
  const suppressSelection = useRef(false);
  const [sections, setSections] = useState<Record<SectionKey, boolean>>(readSections);

  const activeServer = servers.find((server) => server.config.id === activeServerId);
  const serverConversations = useMemo(
    () =>
      conversations
        .filter(
          (conversation) =>
            conversation.serverId === activeServerId && conversation.isJoined,
        )
        .sort((first, second) => first.sortOrder - second.sortOrder),
    [activeServerId, conversations],
  );

  const normalizedQuery = query.trim().toLocaleLowerCase();
  const matches = (conversation: Conversation) =>
    !normalizedQuery ||
    conversation.name.toLocaleLowerCase().includes(normalizedQuery) ||
    (conversation.topic ?? "").toLocaleLowerCase().includes(normalizedQuery);

  const favorites = serverConversations.filter(
    (conversation) =>
      conversation.kind === "channel" &&
      conversation.isFavorite &&
      matches(conversation),
  );
  const channels = serverConversations.filter(
    (conversation) =>
      conversation.kind === "channel" &&
      !conversation.isFavorite &&
      matches(conversation),
  );
  const dms = serverConversations.filter(
    (conversation) => conversation.kind === "dm" && matches(conversation),
  );
  const totalVisible = favorites.length + channels.length + dms.length;
  const totalUnread = serverConversations.reduce(
    (sum, conversation) => sum + conversation.unreadCount,
    0,
  );

  const toggleSection = (section: SectionKey) => {
    setSections((current) => {
      const next = { ...current, [section]: !current[section] };
      writeSections(next);
      return next;
    });
  };

  const resetDrag = () => {
    setDragState(null);
    setDropTarget(null);
    window.setTimeout(() => {
      suppressSelection.current = false;
    }, 50);
  };

  const selectRow = (conversationId: string) => {
    if (suppressSelection.current) return;
    // Re-selecting the active conversation does not change the store, so
    // leave the server buffer explicitly.
    useServerBufferStore.getState().close();
    void selectConversation(conversationId);
  };

  const handleDragStart = (
    event: React.DragEvent<HTMLDivElement>,
    conversation: Conversation,
    group: SectionKey,
  ) => {
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("text/plain", conversation.id);
    suppressSelection.current = true;
    setDragState({
      conversationId: conversation.id,
      group,
      serverId: conversation.serverId,
    });
    setDropTarget(null);
  };

  const handleDragOver = (
    event: React.DragEvent<HTMLDivElement>,
    conversation: Conversation,
    group: SectionKey,
  ) => {
    if (
      !dragState ||
      dragState.group !== group ||
      dragState.serverId !== conversation.serverId ||
      dragState.conversationId === conversation.id
    ) {
      setDropTarget(null);
      return;
    }

    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
    const bounds = event.currentTarget.getBoundingClientRect();
    const position: DropPosition =
      event.clientY < bounds.top + bounds.height / 2 ? "before" : "after";
    setDropTarget((current) =>
      current?.conversationId === conversation.id &&
      current.group === group &&
      current.position === position
        ? current
        : { conversationId: conversation.id, group, position },
    );
  };

  const handleDrop = (
    event: React.DragEvent<HTMLDivElement>,
    conversation: Conversation,
    group: SectionKey,
  ) => {
    event.preventDefault();
    event.stopPropagation();

    if (
      !dragState ||
      dragState.group !== group ||
      dragState.serverId !== conversation.serverId ||
      dragState.conversationId === conversation.id
    ) {
      resetDrag();
      return;
    }

    const groupConversations =
      group === "favorites" ? favorites : group === "channels" ? channels : dms;
    const currentIds = groupConversations.map((entry) => entry.id);
    const reorderedIds = currentIds.filter(
      (conversationId) => conversationId !== dragState.conversationId,
    );
    const targetIndex = reorderedIds.indexOf(conversation.id);
    if (targetIndex === -1) {
      resetDrag();
      return;
    }

    const bounds = event.currentTarget.getBoundingClientRect();
    const position: DropPosition =
      event.clientY < bounds.top + bounds.height / 2 ? "before" : "after";
    reorderedIds.splice(
      position === "after" ? targetIndex + 1 : targetIndex,
      0,
      dragState.conversationId,
    );

    const movedIds = new Set(currentIds);
    let cursor = 0;
    const fullOrder = serverConversations.map((entry) =>
      movedIds.has(entry.id) ? reorderedIds[cursor++] : entry.id,
    );

    void reorderConversations(dragState.serverId, fullOrder);
    resetDrag();
  };

  const moveHandlers = (conversation: Conversation, group: SectionKey) => {
    // Reordering a filtered list would be ambiguous; only offer it unfiltered.
    if (normalizedQuery) return { up: null, down: null };
    const groupIds = (
      group === "favorites" ? favorites : group === "channels" ? channels : dms
    ).map((entry) => entry.id);
    const serverOrder = serverConversations.map((entry) => entry.id);
    const make = (direction: -1 | 1): MoveHandler => {
      const next = moveWithinGroup(serverOrder, groupIds, conversation.id, direction);
      return next ? () => void reorderConversations(conversation.serverId, next) : null;
    };
    return { up: make(-1), down: make(1) };
  };

  const renderConversation = (conversation: Conversation, group: SectionKey) => (
    <ChannelRow
      onMove={moveHandlers(conversation, group)}
      key={`${group}-${conversation.id}`}
      conversation={conversation}
      group={group}
      dragState={dragState}
      dropTarget={dropTarget}
      onSelect={selectRow}
      onDragStart={handleDragStart}
      onDragOver={handleDragOver}
      onDrop={handleDrop}
      onDragEnd={resetDrag}
    />
  );

  return (
    <aside
      className="channel-sidebar"
      style={{ width, minWidth: width, maxWidth: width }}
      aria-label="频道与私信"
    >
      <div className="flex h-[calc(var(--pane-header-height)+1px)] flex-none items-center gap-2 border-b border-[var(--border-subtle)] px-2.5">
        <span
          className="grid h-[22px] w-[22px] shrink-0 place-items-center rounded-[6px] bg-[var(--bg-elevated)] text-[9px] font-bold text-[var(--text-secondary)] shadow-[inset_0_0_0_1px_var(--border-subtle)]"
          aria-hidden="true"
        >
          {activeServer ? serverInitials(activeServer.config.name).toLocaleUpperCase() : "IRC"}
        </span>
        <div className="min-w-0 flex-1">
          <div className="truncate text-[13.5px] font-semibold tracking-[-0.01em] text-[var(--text-primary)]">
            {activeServer?.config.name ?? "未连接"}
          </div>
          <div className="flex items-center gap-1 text-[10.5px] text-[var(--text-tertiary)]">
            <span
              className={cn(
                "h-1 w-1 rounded-full",
                activeServer?.status.state === "connected"
                  ? "bg-[var(--green-bright)]"
                  : "bg-[var(--orange-bright)]",
              )}
            />
            {activeServer?.status.state === "connected"
              ? "已连接"
              : activeServer?.status.state === "reconnecting"
                ? "正在重连"
                : "离线"}
            {totalUnread > 0 ? <span>· {totalUnread} 条未读</span> : null}
          </div>
        </div>
        <Tooltip label="加入频道">
          <button
            type="button"
            className="ui-icon-button h-6 w-6"
            aria-label="加入频道"
            onClick={() => setJoinDialogOpen(true)}
          >
            <Plus className="h-3.5 w-3.5" />
          </button>
        </Tooltip>
        <Tooltip label="网络设置">
          <button
            type="button"
            className="ui-icon-button h-6 w-6"
            aria-label="网络设置"
            onClick={() => openSettings("networks")}
          >
            <MoreHorizontal className="h-3.5 w-3.5" />
          </button>
        </Tooltip>
      </div>

      <div className="px-2.5 pb-2 pt-2.5">
        <label className="relative block">
          <Search className="pointer-events-none absolute left-2 top-1/2 h-3 w-3 -translate-y-1/2 text-[var(--text-tertiary)]" />
          <input
            className="field h-[30px] pl-7 pr-7 text-[13px]"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="筛选频道"
            aria-label="筛选频道与私信"
            onKeyDown={(event) => {
              if (isImeComposing(event)) return;
              if (event.key === "Escape") {
                event.stopPropagation();
                setQuery("");
              }
            }}
          />
          {query ? (
            <button
              type="button"
              className="absolute right-1 top-1/2 grid h-5 w-5 -translate-y-1/2 place-items-center rounded text-[var(--text-tertiary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              aria-label="清除筛选"
              onClick={() => setQuery("")}
            >
              <X className="h-3 w-3" />
            </button>
          ) : (
            <span className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-[10.5px] text-[var(--text-quaternary)]">
              {serverConversations.length}
            </span>
          )}
        </label>
      </div>

      <div
        className="scroll-thin min-h-0 flex-1 overflow-y-auto px-2 pb-3"
        onDragLeave={(event) => {
          const nextTarget = event.relatedTarget;
          if (nextTarget instanceof Node && event.currentTarget.contains(nextTarget)) {
            return;
          }
          setDropTarget(null);
        }}
      >
        {activeServerId ? <ServerBufferEntry serverId={activeServerId} /> : null}

        {favorites.length > 0 ? (
          <SidebarSection
            title="收藏"
            count={favorites.length}
            open={normalizedQuery ? true : sections.favorites}
            onToggle={() => toggleSection("favorites")}
          >
            {favorites.map((conversation) =>
              renderConversation(conversation, "favorites"),
            )}
          </SidebarSection>
        ) : null}

        <SidebarSection
          title="频道"
          count={channels.length}
          open={normalizedQuery ? true : sections.channels}
          onToggle={() => toggleSection("channels")}
        >
          {channels.length > 0 ? (
            channels.map((conversation) =>
              renderConversation(conversation, "channels"),
            )
          ) : (
            <div className="px-2 py-3 text-[11.5px] text-[var(--text-tertiary)]">
              {normalizedQuery ? "没有匹配的频道" : "尚未加入其他频道"}
            </div>
          )}
        </SidebarSection>

        <SidebarSection
          title="私信"
          count={dms.length}
          open={normalizedQuery ? true : sections.dms}
          onToggle={() => toggleSection("dms")}
        >
          {dms.length > 0 ? (
            dms.map((conversation) => renderConversation(conversation, "dms"))
          ) : (
            <div className="px-2 py-3 text-[11.5px] text-[var(--text-tertiary)]">
              {normalizedQuery ? "没有匹配的私信" : "暂无私信"}
            </div>
          )}
        </SidebarSection>

        {normalizedQuery && totalVisible === 0 ? (
          <div className="px-3 py-10 text-center text-[12.5px] leading-5 text-[var(--text-tertiary)]">
            没有找到 “{query}”
            <br />
            试试频道名或主题关键词
          </div>
        ) : null}

        <button
          type="button"
          className="mt-3 flex h-8 w-full items-center gap-2 rounded-md px-2 text-[12.5px] text-[var(--text-tertiary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-secondary)]"
          onClick={() => setJoinDialogOpen(true)}
        >
          <Plus className="h-3 w-3" />
          加入频道…
          <span className="ml-auto font-mono text-[10.5px] text-[var(--text-quaternary)]">
            /join
          </span>
        </button>
      </div>

      <div className="flex h-[34px] flex-none items-center gap-1.5 border-t border-[var(--border-subtle)] px-2.5 text-[10.5px] text-[var(--text-tertiary)]">
        <MessageSquare className="h-3 w-3" />
        <span className="truncate">
          {activeServer
            ? `${activeServer.config.nick || "—"}@${activeServer.config.host || "—"}`
            : "未选择网络"}
        </span>
        {activeServer ? (
          <span className="ml-auto shrink-0 rounded bg-[var(--bg-hover)] px-1.5 py-0.5 font-medium text-[var(--text-tertiary)]">
            {connectionLabel(activeServer.status.state)}
          </span>
        ) : null}
      </div>
    </aside>
  );
}
