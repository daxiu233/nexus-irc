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
  LayoutGrid,
  LogOut,
  MoreHorizontal,
  PanelLeftClose,
  PanelLeftOpen,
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
import { isImeComposing } from "@/lib/composer";
import { nickColorStyle } from "@/lib/nick-color";
import { moveWithinGroup } from "@/lib/reorder";
import { hasModKey } from "@/lib/shortcuts";
import { useAppStore } from "@/stores/app-store";
import { serverInitials, useChatStore } from "@/stores/chat-store";
import { useServerBufferStore } from "@/stores/server-buffer-store";
import type { ConnectionState, Conversation, ServerView } from "@/types/ipc";

interface ChannelSidebarProps {
  width: number;
  collapsed?: boolean;
}

type SectionKey = "favorites" | "channels" | "dms";

const SECTIONS_KEY = "nexus.sidebar.sections.v1";
const NETWORKS_KEY = "nexus.sidebar.networks.v1";
const COLLAPSED_WIDTH = 52;
const DEFAULT_SECTIONS: Record<SectionKey, boolean> = {
  favorites: true,
  channels: true,
  dms: true,
};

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

/** Deterministic two-character monogram for channel icons across both sidebar modes. */
export function channelMonogram(name: string): string {
  const stripped = name.trim().replace(/^[#&+!]+/, "");
  const first = Array.from(stripped)[0];
  return first ? `#${first.toLocaleUpperCase()}` : "#";
}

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

/** Expanded/collapsed state of per-network groups, remembered across launches. */
export function readNetworkGroups(): Record<string, boolean> {
  try {
    const raw = window.localStorage.getItem(NETWORKS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const result: Record<string, boolean> = {};
    for (const [key, value] of Object.entries(parsed)) {
      if (typeof value === "boolean") result[key] = value;
    }
    return result;
  } catch {
    return {};
  }
}

function writeNetworkGroups(groups: Record<string, boolean>): void {
  try {
    window.localStorage.setItem(NETWORKS_KEY, JSON.stringify(groups));
  } catch {
    // Remembering collapsed network groups is a convenience only.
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
  serverId: string;
  position: DropPosition;
}

type MoveHandler = ((direction: -1 | 1) => void) | null;

function ChannelIcon({
  conversation,
  size = "sm",
}: {
  conversation: Conversation;
  size?: "sm" | "md";
}) {
  if (conversation.kind === "dm") {
    return (
      <Avatar
        nick={conversation.name}
        size="sm"
        className={cn(
          "rounded-full",
          size === "sm" ? "!h-5 !w-5 !text-[8.5px]" : "!h-6 !w-6 !text-[9.5px]",
        )}
      />
    );
  }
  return (
    <span
      className={cn(
        "nick-avatar inline-flex shrink-0 select-none items-center justify-center font-bold tracking-[-0.04em]",
        size === "sm" ? "h-5 w-5 rounded-[6px] text-[9.5px]" : "h-6 w-6 rounded-[7px] text-[10.5px]",
      )}
      style={nickColorStyle(conversation.name)}
      aria-hidden="true"
    >
      {channelMonogram(conversation.name)}
    </span>
  );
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
  active,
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
  active: boolean;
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
  const leaveChannel = useChatStore((state) => state.leaveChannel);
  const unread = conversation.unreadCount > 0 || conversation.mentionCount > 0;
  const dragging = dragState?.conversationId === conversation.id;
  const dropPosition =
    dropTarget?.conversationId === conversation.id &&
    dropTarget.group === group &&
    dropTarget.serverId === conversation.serverId
      ? dropTarget.position
      : null;

  return (
    <div
      className={cn("channel-row group/row", dragging && "opacity-40")}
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
          window.requestAnimationFrame(() => button.focus());
        }}
      >
        <ChannelIcon conversation={conversation} size="sm" />
        <span className="min-w-0 flex-1 truncate text-[13.5px]">{conversation.name}</span>
        {conversation.isFavorite ? (
          <Star
            className="h-2.5 w-2.5 shrink-0 fill-current text-[var(--orange-bright)] opacity-75"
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
      {conversation.kind === "channel" && conversation.isJoined ? (
        <Tooltip label={`离开 ${conversation.name}`}>
          <button
            type="button"
            className="row-action ui-icon-button h-5 w-5 shrink-0"
            aria-label={`离开 ${conversation.name}`}
            onClick={(event) => {
              event.stopPropagation();
              void leaveChannel(conversation.id);
            }}
          >
            <X className="h-3 w-3" />
          </button>
        </Tooltip>
      ) : null}
    </div>
  );
}

function SidebarSubsection({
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
    <div className="mt-1">
      <button
        type="button"
        className="flex h-[24px] w-full items-center gap-1 px-1.5 text-left text-[10.5px] font-semibold tracking-[0.04em] text-[var(--text-tertiary)] hover:text-[var(--text-secondary)]"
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
    </div>
  );
}

/** Opens the network's server buffer (MOTD, notices, numerics, errors). */
function ServerBufferEntry({ serverId }: { serverId: string }) {
  const openServerId = useServerBufferStore((state) => state.openServerId);
  const open = useServerBufferStore((state) => state.open);
  const close = useServerBufferStore((state) => state.close);
  const active = openServerId === serverId;
  return (
    <div className="channel-row group/row" data-active={active}>
      <button
        type="button"
        className="flex h-full min-w-0 flex-1 items-center gap-2 text-left"
        aria-current={active ? "page" : undefined}
        onClick={() => void open(serverId)}
      >
        <span className="grid h-5 w-5 shrink-0 place-items-center rounded-[6px] bg-[var(--bg-hover)] text-[var(--text-secondary)]">
          <Server className="h-3 w-3" aria-hidden="true" />
        </span>
        <span className="min-w-0 flex-1 truncate text-[13px]">服务器消息</span>
      </button>
      {active ? (
        <button
          type="button"
          className="row-action ui-icon-button h-5 w-5 shrink-0"
          aria-label="关闭服务器消息"
          onClick={(event) => {
            event.stopPropagation();
            close();
          }}
        >
          <X className="h-3 w-3" />
        </button>
      ) : null}
    </div>
  );
}

function NetworkGroupHeader({
  server,
  expanded,
  collapsedCount,
  onToggle,
  onOpenBuffer,
  onJoin,
  onOpenSettings,
}: {
  server: ServerView;
  expanded: boolean;
  collapsedCount: number;
  onToggle: () => void;
  onOpenBuffer: () => void;
  onJoin: () => void;
  onOpenSettings: () => void;
}) {
  return (
    <div className="chrome-network-header group/net">
      <button
        type="button"
        className="flex h-full min-w-0 flex-1 items-center gap-1.5 text-left"
        onClick={onToggle}
        aria-expanded={expanded}
        aria-label={`${server.config.name}，${connectionLabel(server.status.state)}`}
      >
        {expanded ? (
          <ChevronDown className="h-3 w-3 shrink-0 text-[var(--text-tertiary)]" />
        ) : (
          <ChevronRight className="h-3 w-3 shrink-0 text-[var(--text-tertiary)]" />
        )}
        <span className="relative grid h-[20px] w-[20px] shrink-0 place-items-center rounded-[6px] bg-[var(--bg-elevated)] text-[9px] font-bold text-[var(--text-secondary)] shadow-[inset_0_0_0_1px_var(--border-subtle)]">
          {serverInitials(server.config.name).toLocaleUpperCase()}
          <span
            className="connection-dot"
            data-state={server.status.state}
            aria-hidden="true"
          />
        </span>
        <span className="min-w-0 flex-1 truncate text-[12px] font-semibold text-[var(--text-secondary)] group-hover/net:text-[var(--text-primary)]">
          {server.config.name}
        </span>
      </button>

      {!expanded && server.mentionCount > 0 ? (
        <span className="badge shrink-0" data-tone="mention">
          {server.mentionCount > 99 ? "99+" : server.mentionCount}
        </span>
      ) : !expanded && server.unreadCount > 0 ? (
        <span className="badge shrink-0" data-tone="muted">
          {server.unreadCount > 99 ? "99+" : server.unreadCount}
        </span>
      ) : !expanded && collapsedCount > 0 ? (
        <span className="text-[10.5px] tabular-nums text-[var(--text-quaternary)]">
          {collapsedCount}
        </span>
      ) : null}

      <div className="row-action flex items-center gap-0.5">
        <Tooltip label="服务器消息">
          <button
            type="button"
            className="ui-icon-button h-5 w-5"
            aria-label={`${server.config.name} 服务器消息`}
            onClick={(event) => {
              event.stopPropagation();
              onOpenBuffer();
            }}
          >
            <Server className="h-3 w-3" />
          </button>
        </Tooltip>
        <Tooltip label="在此网络加入频道">
          <button
            type="button"
            className="ui-icon-button h-5 w-5"
            aria-label={`在 ${server.config.name} 加入频道`}
            onClick={(event) => {
              event.stopPropagation();
              onJoin();
            }}
          >
            <Plus className="h-3 w-3" />
          </button>
        </Tooltip>
        <Tooltip label="网络设置">
          <button
            type="button"
            className="ui-icon-button h-5 w-5"
            aria-label={`${server.config.name} 设置`}
            onClick={(event) => {
              event.stopPropagation();
              onOpenSettings();
            }}
          >
            <MoreHorizontal className="h-3 w-3" />
          </button>
        </Tooltip>
      </div>
    </div>
  );
}

export function ChannelSidebar({ width, collapsed = false }: ChannelSidebarProps) {
  const activeServerId = useChatStore((state) => state.activeServerId);
  const activeConversationId = useChatStore((state) => state.activeConversationId);
  const servers = useChatStore((state) => state.servers);
  const conversations = useChatStore((state) => state.conversations);
  const selectConversation = useChatStore((state) => state.selectConversation);
  const selectServer = useChatStore((state) => state.selectServer);
  const reorderConversations = useChatStore((state) => state.reorderConversations);
  const providers = useChatStore((state) => state.providers);
  const providerHealth = useChatStore((state) => state.providerHealth);

  const openServerBufferId = useServerBufferStore((state) => state.openServerId);
  const openServerBuffer = useServerBufferStore((state) => state.open);

  const toggleChannelSidebar = useAppStore((state) => state.toggleChannelSidebar);
  const openSettings = useAppStore((state) => state.openSettings);
  const openOnboarding = useAppStore((state) => state.openOnboarding);
  const setJoinDialogOpen = useAppStore((state) => state.setJoinDialogOpen);
  const setCommandPaletteOpen = useAppStore((state) => state.setCommandPaletteOpen);

  const [query, setQuery] = useState("");
  const [dragState, setDragState] = useState<DragState | null>(null);
  const [dropTarget, setDropTarget] = useState<DropTarget | null>(null);
  const suppressSelection = useRef(false);
  const [sections, setSections] = useState<Record<SectionKey, boolean>>(readSections);
  const [networkGroups, setNetworkGroups] =
    useState<Record<string, boolean>>(readNetworkGroups);

  const activeServer =
    servers.find((server) => server.config.id === activeServerId) ?? servers[0];
  const defaultProvider = providers.find((provider) => provider.isDefault);
  const defaultHealth = defaultProvider ? providerHealth[defaultProvider.id] : undefined;

  const joinedByServer = useMemo(() => {
    const grouped = new Map<string, Conversation[]>();
    for (const server of servers) grouped.set(server.config.id, []);
    const sorted = [...conversations]
      .filter((conversation) => conversation.isJoined)
      .sort((first, second) => first.sortOrder - second.sortOrder);
    for (const conversation of sorted) {
      const list = grouped.get(conversation.serverId);
      if (list) list.push(conversation);
    }
    return grouped;
  }, [conversations, servers]);

  const normalizedQuery = query.trim().toLocaleLowerCase();
  const matches = (conversation: Conversation) =>
    !normalizedQuery ||
    conversation.name.toLocaleLowerCase().includes(normalizedQuery) ||
    (conversation.topic ?? "").toLocaleLowerCase().includes(normalizedQuery);

  const isNetworkExpanded = (serverId: string) =>
    normalizedQuery ? true : (networkGroups[serverId] ?? true);

  const allNetworksExpanded =
    servers.length > 0 && servers.every((server) => networkGroups[server.config.id] ?? true);

  const toggleAllNetworks = () => {
    const nextExpanded = !allNetworksExpanded;
    const next: Record<string, boolean> = { ...networkGroups };
    for (const server of servers) next[server.config.id] = nextExpanded;
    setNetworkGroups(next);
    writeNetworkGroups(next);
  };

  const toggleNetworkGroup = (serverId: string) => {
    setNetworkGroups((current) => {
      const next = { ...current, [serverId]: !(current[serverId] ?? true) };
      writeNetworkGroups(next);
      return next;
    });
  };

  const toggleSection = (section: SectionKey) => {
    setSections((current) => {
      const next = { ...current, [section]: !current[section] };
      writeSections(next);
      return next;
    });
  };

  const selectRow = (conversationId: string) => {
    if (suppressSelection.current) return;
    useServerBufferStore.getState().close();
    void selectConversation(conversationId);
  };

  const resetDrag = () => {
    setDragState(null);
    setDropTarget(null);
    window.setTimeout(() => {
      suppressSelection.current = false;
    }, 50);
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
      current.serverId === conversation.serverId &&
      current.position === position
        ? current
        : {
            conversationId: conversation.id,
            group,
            serverId: conversation.serverId,
            position,
          },
    );
  };

  const handleDrop = (
    event: React.DragEvent<HTMLDivElement>,
    conversation: Conversation,
    group: SectionKey,
    serverJoined: Conversation[],
    groupConversations: Conversation[],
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
    const fullOrder = serverJoined.map((entry) =>
      movedIds.has(entry.id) ? reorderedIds[cursor++] : entry.id,
    );

    void reorderConversations(dragState.serverId, fullOrder);
    resetDrag();
  };

  const moveHandlers = (
    conversation: Conversation,
    serverJoined: Conversation[],
    groupConversations: Conversation[],
  ) => {
    if (normalizedQuery) return { up: null, down: null };
    const groupIds = groupConversations.map((entry) => entry.id);
    const serverOrder = serverJoined.map((entry) => entry.id);
    const make = (direction: -1 | 1): MoveHandler => {
      const next = moveWithinGroup(serverOrder, groupIds, conversation.id, direction);
      return next ? () => void reorderConversations(conversation.serverId, next) : null;
    };
    return { up: make(-1), down: make(1) };
  };

  const connectedCount = servers.filter(
    (server) => server.status.state === "connected",
  ).length;
  const totalJoined = Array.from(joinedByServer.values()).reduce(
    (sum, list) => sum + list.length,
    0,
  );
  const totalMatching = servers.reduce((sum, server) => {
    const list = joinedByServer.get(server.config.id) ?? [];
    return sum + list.filter(matches).length;
  }, 0);

  if (collapsed) {
    return (
      <aside
        className="channel-sidebar items-center"
        style={{
          width: COLLAPSED_WIDTH,
          minWidth: COLLAPSED_WIDTH,
          maxWidth: COLLAPSED_WIDTH,
        }}
        data-collapsed="true"
        aria-label="缩略导航栏"
      >
        <div className="flex h-[calc(var(--pane-header-height)+1px)] w-full flex-none items-center justify-center border-b border-[var(--border-subtle)]">
          <Tooltip side="right" label="展开侧边栏 ⌘\">
            <button
              type="button"
              className="chrome-collapse-btn"
              data-testid="sidebar-toggle-expand"
              aria-label="展开侧边栏"
              aria-expanded={false}
              onClick={toggleChannelSidebar}
            >
              <PanelLeftOpen className="h-[15px] w-[15px]" />
            </button>
          </Tooltip>
        </div>

        <nav
          className="scroll-thin flex min-h-0 w-full flex-1 flex-col items-center gap-1 overflow-y-auto py-2"
          aria-label="IRC 网络与频道"
        >
          {servers.map((server, index) => {
            const list = joinedByServer.get(server.config.id) ?? [];
            const favorites = list.filter(
              (entry) => entry.kind === "channel" && entry.isFavorite,
            );
            const channels = list.filter(
              (entry) => entry.kind === "channel" && !entry.isFavorite,
            );
            const dms = list.filter((entry) => entry.kind === "dm");
            const ordered = [...favorites, ...channels, ...dms];
            const serverActive = server.config.id === activeServerId;
            const bufferActive = openServerBufferId === server.config.id;

            return (
              <div key={server.config.id} className="flex w-full flex-col items-center gap-1">
                {index > 0 ? (
                  <div className="my-1 h-px w-6 bg-[var(--border-subtle)]" aria-hidden="true" />
                ) : null}

                <Tooltip
                  side="right"
                  label={`${server.config.name} · ${connectionLabel(server.status.state)}${
                    server.unreadCount > 0 ? ` · ${server.unreadCount} 条未读` : ""
                  }`}
                >
                  <button
                    type="button"
                    className="chrome-rail-tab"
                    data-active={serverActive && !activeConversationId && !bufferActive}
                    aria-label={`${server.config.name}，${connectionLabel(server.status.state)}`}
                    onClick={() => {
                      useServerBufferStore.getState().close();
                      void selectServer(server.config.id);
                    }}
                  >
                    <span
                      className={cn(
                        "relative grid h-[26px] w-[26px] place-items-center rounded-[8px] text-[10px] font-bold tracking-[-0.02em]",
                        serverActive
                          ? "bg-[var(--accent)] text-white"
                          : "bg-[var(--bg-elevated)] text-[var(--text-secondary)] shadow-[inset_0_0_0_1px_var(--border-subtle)]",
                      )}
                    >
                      {serverInitials(server.config.name).toLocaleUpperCase()}
                      <span
                        className="connection-dot"
                        data-state={server.status.state}
                        aria-hidden="true"
                      />
                    </span>
                    {server.mentionCount > 0 ? (
                      <span className="absolute right-0.5 top-0.5 grid h-3.5 min-w-3.5 place-items-center rounded-full bg-[var(--red-bright)] px-1 text-[8px] font-bold leading-none text-white">
                        {server.mentionCount > 9 ? "9+" : server.mentionCount}
                      </span>
                    ) : null}
                  </button>
                </Tooltip>

                {bufferActive ? (
                  <Tooltip side="right" label={`${server.config.name} · 服务器消息`}>
                    <button
                      type="button"
                      className="chrome-rail-tab"
                      data-active="true"
                      aria-label={`${server.config.name} 服务器消息`}
                      aria-current="page"
                      onClick={() => void openServerBuffer(server.config.id)}
                    >
                      <Server className="h-4 w-4 text-[var(--accent)]" />
                    </button>
                  </Tooltip>
                ) : null}

                {ordered.map((conversation) => {
                  const active = !openServerBufferId && conversation.id === activeConversationId;
                  const unread =
                    conversation.unreadCount > 0 || conversation.mentionCount > 0;
                  const statusText =
                    conversation.mentionCount > 0
                      ? ` · ${conversation.mentionCount} 次提及`
                      : conversation.unreadCount > 0
                        ? ` · ${conversation.unreadCount} 条未读`
                        : "";
                  return (
                    <Tooltip
                      key={conversation.id}
                      side="right"
                      label={`${conversation.name} · ${server.config.name}${statusText}`}
                    >
                      <button
                        type="button"
                        className="chrome-rail-tab"
                        data-active={active}
                        aria-label={`${conversation.name}（${server.config.name}）`}
                        aria-current={active ? "page" : undefined}
                        onClick={() => selectRow(conversation.id)}
                      >
                        <ChannelIcon conversation={conversation} size="md" />
                        {unread ? (
                          <span
                            className={cn(
                              "absolute right-1 top-1 h-2 w-2 rounded-full ring-2 ring-[var(--bg-sidebar)]",
                              conversation.mentionCount > 0
                                ? "bg-[var(--red-bright)]"
                                : "bg-[var(--accent)]",
                            )}
                            aria-hidden="true"
                          />
                        ) : null}
                      </button>
                    </Tooltip>
                  );
                })}
              </div>
            );
          })}

          <Tooltip side="right" label="加入频道">
            <button
              type="button"
              className="mt-1 grid h-8 w-8 place-items-center rounded-[9px] border border-dashed border-[var(--border)] text-[var(--text-tertiary)] transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              aria-label="加入频道"
              onClick={() => setJoinDialogOpen(true)}
            >
              <Plus className="h-3.5 w-3.5" />
            </button>
          </Tooltip>
        </nav>

        <div className="flex w-full flex-none flex-col items-center gap-1.5 border-t border-[var(--border-subtle)] py-2.5">
          <Tooltip side="right" label="添加 IRC 网络">
            <button
              type="button"
              className="ui-icon-button h-7 w-7"
              aria-label="添加 IRC 网络"
              onClick={() => openOnboarding(0)}
            >
              <Plus className="h-[14px] w-[14px]" />
            </button>
          </Tooltip>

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
              className="ui-icon-button relative h-7 w-7"
              aria-label="翻译服务"
              onClick={() => openSettings("providers")}
            >
              <Languages className="h-[14px] w-[14px]" />
              <span
                className={cn(
                  "absolute bottom-[3px] right-[3px] h-1.5 w-1.5 rounded-full ring-2 ring-[var(--bg-sidebar)]",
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
              className="ui-icon-button h-7 w-7"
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
                className="mt-0.5 rounded-full p-0.5 hover:ring-1 hover:ring-[var(--border)]"
                aria-label={`当前昵称 ${activeServer.config.nick}，${connectionLabel(activeServer.status.state)}`}
                onClick={() => openSettings("networks")}
              >
                <Avatar nick={activeServer.config.nick} size="sm" className="rounded-full" />
              </button>
            </Tooltip>
          ) : null}
        </div>
      </aside>
    );
  }

  return (
    <aside
      className="channel-sidebar"
      style={{ width, minWidth: width, maxWidth: width }}
      data-collapsed="false"
      aria-label="标签页与频道导航"
    >
      <div className="flex h-[calc(var(--pane-header-height)+1px)] flex-none items-center gap-2 border-b border-[var(--border-subtle)] px-2.5">
        <Tooltip label="缩略侧边栏 ⌘\" side="right">
          <button
            type="button"
            className="chrome-collapse-btn"
            data-testid="sidebar-toggle-collapse"
            aria-label="缩略侧边栏"
            aria-expanded={true}
            onClick={toggleChannelSidebar}
          >
            <PanelLeftClose className="h-[15px] w-[15px]" />
          </button>
        </Tooltip>

        <div className="min-w-0 flex-1">
          <div className="truncate text-[13px] font-semibold tracking-[-0.01em] text-[var(--text-primary)]">
            {activeServer?.config.name ?? "IRC 工作区"}
          </div>
          <div className="flex items-center gap-1.5 text-[10.5px] text-[var(--text-tertiary)]">
            <span
              className={cn(
                "h-1.5 w-1.5 rounded-full",
                connectedCount > 0 ? "bg-[var(--green-bright)]" : "bg-[var(--orange-bright)]",
              )}
            />
            <span>
              {servers.length > 0 ? `${connectedCount}/${servers.length} 网络在线` : "未添加网络"}
            </span>
          </div>
        </div>

        <Tooltip label="加入频道">
          <button
            type="button"
            className="ui-icon-button h-7 w-7"
            aria-label="加入频道"
            onClick={() => setJoinDialogOpen(true)}
          >
            <Plus className="h-3.5 w-3.5" />
          </button>
        </Tooltip>
      </div>

      <div className="space-y-0.5 border-b border-[var(--border-subtle)] px-2 py-2">
        <div className="chrome-quick-row">
          <button
            type="button"
            className="flex h-full min-w-0 flex-1 items-center gap-2 text-left"
            onClick={toggleAllNetworks}
            title={allNetworksExpanded ? "收起所有网络分组" : "展开所有网络分组"}
          >
            <LayoutGrid className="h-3.5 w-3.5 shrink-0 text-[var(--text-tertiary)]" />
            <span className="truncate">网络分组</span>
            <span className="ml-auto text-[11px] tabular-nums text-[var(--text-quaternary)]">
              {servers.length}
            </span>
          </button>
          <Tooltip label="添加 IRC 网络">
            <button
              type="button"
              className="ui-icon-button h-5 w-5 shrink-0"
              aria-label="添加 IRC 网络"
              onClick={() => openOnboarding(0)}
            >
              <Plus className="h-3.5 w-3.5" />
            </button>
          </Tooltip>
        </div>

        <div className="chrome-quick-row">
          <Search className="h-3.5 w-3.5 shrink-0 text-[var(--text-tertiary)]" />
          <input
            className="min-w-0 flex-1 bg-transparent text-[13px] text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)]"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="频道搜索"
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
              className="ui-icon-button h-5 w-5 shrink-0"
              aria-label="清除筛选"
              onClick={() => setQuery("")}
            >
              <X className="h-3 w-3" />
            </button>
          ) : (
            <button
              type="button"
              className="kbd shrink-0 text-[10px]"
              aria-label="打开命令面板"
              title="全局搜索与跳转 ⌘K"
              onClick={() => setCommandPaletteOpen(true)}
            >
              ⌘K
            </button>
          )}
        </div>
      </div>

      <nav
        className="scroll-thin min-h-0 flex-1 overflow-y-auto px-2 py-2"
        aria-label="IRC 网络与频道"
        onDragLeave={(event) => {
          const nextTarget = event.relatedTarget;
          if (nextTarget instanceof Node && event.currentTarget.contains(nextTarget)) {
            return;
          }
          setDropTarget(null);
        }}
      >
        {servers.length === 0 ? (
          <div className="px-2 py-8 text-center text-[12.5px] leading-5 text-[var(--text-tertiary)]">
            尚未配置 IRC 网络
            <button
              type="button"
              className="ui-text-button mx-auto mt-3 flex"
              data-variant="primary"
              onClick={() => openOnboarding(0)}
            >
              <Plus className="h-3.5 w-3.5" />
              添加 IRC 网络
            </button>
          </div>
        ) : (
          <div className="space-y-3">
            {servers.map((server) => {
              const serverJoined = joinedByServer.get(server.config.id) ?? [];
              const favorites = serverJoined.filter(
                (conversation) =>
                  conversation.kind === "channel" &&
                  conversation.isFavorite &&
                  matches(conversation),
              );
              const channels = serverJoined.filter(
                (conversation) =>
                  conversation.kind === "channel" &&
                  !conversation.isFavorite &&
                  matches(conversation),
              );
              const dms = serverJoined.filter(
                (conversation) => conversation.kind === "dm" && matches(conversation),
              );
              const expanded = isNetworkExpanded(server.config.id);

              if (
                normalizedQuery &&
                favorites.length === 0 &&
                channels.length === 0 &&
                dms.length === 0
              ) {
                return null;
              }

              const renderConversation = (
                conversation: Conversation,
                group: SectionKey,
                groupConversations: Conversation[],
              ) => (
                <ChannelRow
                  key={`${group}-${conversation.id}`}
                  conversation={conversation}
                  group={group}
                  active={!openServerBufferId && conversation.id === activeConversationId}
                  onMove={moveHandlers(conversation, serverJoined, groupConversations)}
                  dragState={dragState}
                  dropTarget={dropTarget}
                  onSelect={selectRow}
                  onDragStart={handleDragStart}
                  onDragOver={handleDragOver}
                  onDrop={(event, target, targetGroup) =>
                    handleDrop(event, target, targetGroup, serverJoined, groupConversations)
                  }
                  onDragEnd={resetDrag}
                />
              );

              return (
                <section key={server.config.id} className="space-y-0.5">
                  <NetworkGroupHeader
                    server={server}
                    expanded={expanded}
                    collapsedCount={serverJoined.length}
                    onToggle={() => toggleNetworkGroup(server.config.id)}
                    onOpenBuffer={() => void openServerBuffer(server.config.id)}
                    onJoin={() => setJoinDialogOpen(true, server.config.id)}
                    onOpenSettings={() => openSettings("networks")}
                  />

                  {expanded ? (
                    <div className="space-y-0.5 pl-1.5">
                      {!normalizedQuery ? <ServerBufferEntry serverId={server.config.id} /> : null}

                      {favorites.length > 0 ? (
                        <SidebarSubsection
                          title="收藏"
                          count={favorites.length}
                          open={normalizedQuery ? true : sections.favorites}
                          onToggle={() => toggleSection("favorites")}
                        >
                          {favorites.map((conversation) =>
                            renderConversation(conversation, "favorites", favorites),
                          )}
                        </SidebarSubsection>
                      ) : null}

                      <div className="space-y-px">
                        {channels.map((conversation) =>
                          renderConversation(conversation, "channels", channels),
                        )}
                      </div>

                      {dms.length > 0 ? (
                        <SidebarSubsection
                          title="私信"
                          count={dms.length}
                          open={normalizedQuery ? true : sections.dms}
                          onToggle={() => toggleSection("dms")}
                        >
                          {dms.map((conversation) =>
                            renderConversation(conversation, "dms", dms),
                          )}
                        </SidebarSubsection>
                      ) : null}

                      {!normalizedQuery && serverJoined.length === 0 ? (
                        <button
                          type="button"
                          className="flex h-7 w-full items-center gap-1.5 rounded-md px-2 text-[11.5px] text-[var(--text-tertiary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-secondary)]"
                          onClick={() => setJoinDialogOpen(true, server.config.id)}
                        >
                          <Plus className="h-3 w-3" />
                          加入 {server.config.name} 频道…
                        </button>
                      ) : null}
                    </div>
                  ) : null}
                </section>
              );
            })}
          </div>
        )}

        {normalizedQuery && totalMatching === 0 ? (
          <div className="px-3 py-10 text-center text-[12.5px] leading-5 text-[var(--text-tertiary)]">
            没有找到 “{query}”
            <br />
            试试频道名或主题关键词
          </div>
        ) : null}

        {servers.length > 0 ? (
          <button
            type="button"
            className="mt-3 flex h-8 w-full items-center gap-2 rounded-lg px-2 text-[12.5px] text-[var(--text-tertiary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-secondary)]"
            onClick={() => setJoinDialogOpen(true)}
          >
            <Plus className="h-3.5 w-3.5" />
            加入频道…
            <span className="ml-auto font-mono text-[10.5px] text-[var(--text-quaternary)]">
              {totalJoined} 个活跃
            </span>
          </button>
        ) : null}
      </nav>

      <div className="flex h-[38px] flex-none items-center gap-1.5 border-t border-[var(--border-subtle)] px-2 text-[11px] text-[var(--text-tertiary)]">
        <button
          type="button"
          className="flex min-w-0 flex-1 items-center gap-1.5 rounded-md px-1 py-1 text-left hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          aria-label="当前账号与网络设置"
          onClick={() => openSettings("networks")}
        >
          {activeServer?.config.nick ? (
            <Avatar nick={activeServer.config.nick} size="xs" className="rounded-full" />
          ) : (
            <Server className="h-3.5 w-3.5 shrink-0" />
          )}
          <span className="min-w-0 flex-1 truncate">
            {activeServer
              ? `${activeServer.config.nick || "—"}@${activeServer.config.host || "—"}`
              : "未选择网络"}
          </span>
        </button>

        <Tooltip
          label={
            defaultProvider
              ? `${defaultProvider.name} · ${defaultHealth?.message ?? "尚未测试"}`
              : "配置翻译服务"
          }
        >
          <button
            type="button"
            className="ui-icon-button relative h-7 w-7"
            aria-label="翻译服务"
            onClick={() => openSettings("providers")}
          >
            <Languages className="h-[13.5px] w-[13.5px]" />
            <span
              className={cn(
                "absolute bottom-[3px] right-[3px] h-1.5 w-1.5 rounded-full ring-2 ring-[var(--bg-sidebar)]",
                defaultHealth?.status === "ok"
                  ? "bg-[var(--green-bright)]"
                  : defaultHealth?.status === "error"
                    ? "bg-[var(--red-bright)]"
                    : "bg-[var(--orange-bright)]",
              )}
            />
          </button>
        </Tooltip>

        <Tooltip label="偏好设置">
          <button
            type="button"
            className="ui-icon-button h-7 w-7"
            aria-label="偏好设置"
            onClick={() => openSettings()}
          >
            <Settings2 className="h-[13.5px] w-[13.5px]" />
          </button>
        </Tooltip>
      </div>
    </aside>
  );
}
