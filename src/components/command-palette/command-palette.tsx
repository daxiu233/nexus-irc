import { useEffect, useMemo, useRef, useState } from "react";
import { Command } from "cmdk";
import {
  Bell,
  Database,
  Hash,
  Info,
  Keyboard,
  Languages,
  Loader2,
  MessageSquare,
  Moon,
  Palette,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  Search,
  Server,
  Settings2,
  Shield,
  SlidersHorizontal,
  Sparkles,
  Sun,
  X,
} from "lucide-react";
import { useDebouncedValue } from "@/hooks/use-debounced-value";
import { displayModeLabel } from "@/lib/provider";
import * as api from "@/services/api";
import { useAppStore, type SettingsSection } from "@/stores/app-store";
import { useChatStore } from "@/stores/chat-store";
import type { SearchHit } from "@/types/ipc";
import { useFocusTrap } from "@/hooks/use-focus-trap";

const SETTINGS_COMMANDS: {
  id: SettingsSection;
  label: string;
  icon: typeof SlidersHorizontal;
}[] = [
  { id: "general", label: "通用", icon: SlidersHorizontal },
  { id: "appearance", label: "外观", icon: Palette },
  { id: "networks", label: "IRC 网络", icon: Server },
  { id: "translation", label: "翻译", icon: Languages },
  { id: "providers", label: "翻译服务商", icon: Sparkles },
  { id: "notifications", label: "通知", icon: Bell },
  { id: "privacy", label: "隐私", icon: Shield },
  { id: "data", label: "数据", icon: Database },
  { id: "shortcuts", label: "快捷键", icon: Keyboard },
  { id: "about", label: "关于", icon: Info },
];

function plainIrcText(input: string): string {
  return input
    .replace(/^\u0001ACTION\s?/, "")
    .replace(/\u0001$/, "")
    .replace(/\u0003(?:\d{1,2}(?:,\d{1,2})?)?/g, "")
    .replace(/[\u0002\u0004\u000f\u0011\u001d\u001e\u001f]/g, "");
}

function HighlightedSnippet({ hit, query }: { hit: SearchHit; query: string }) {
  const content = plainIrcText(
    hit.message.translation?.content ?? hit.message.content,
  );
  const index = content.toLocaleLowerCase().indexOf(query.toLocaleLowerCase());
  if (index < 0) return <>{content.slice(0, 140)}</>;
  const start = Math.max(0, index - 36);
  const end = Math.min(content.length, index + query.length + 72);
  const prefix = start > 0 ? "…" : "";
  const suffix = end < content.length ? "…" : "";
  return (
    <>
      {prefix}
      {content.slice(start, index)}
      <mark className="rounded-sm bg-[var(--accent-soft)] px-0.5 text-[var(--accent)]">
        {content.slice(index, index + query.length)}
      </mark>
      {content.slice(index + query.length, end)}
      {suffix}
    </>
  );
}

export function CommandPalette() {
  const open = useAppStore((state) => state.commandPaletteOpen);
  const setOpen = useAppStore((state) => state.setCommandPaletteOpen);
  const openSettings = useAppStore((state) => state.openSettings);
  const openOnboarding = useAppStore((state) => state.openOnboarding);
  const setJoinDialogOpen = useAppStore((state) => state.setJoinDialogOpen);
  const toggleTheme = useAppStore((state) => state.toggleTheme);
  const channelSidebarVisible = useAppStore((state) => state.channelSidebarVisible);
  const toggleChannelSidebar = useAppStore((state) => state.toggleChannelSidebar);
  const theme = useAppStore((state) => state.theme);
  const requestConversationSearch = useAppStore((state) => state.requestConversationSearch);
  const conversations = useChatStore((state) => state.conversations);
  const servers = useChatStore((state) => state.servers);
  const activeConversationId = useChatStore((state) => state.activeConversationId);
  const selectConversation = useChatStore((state) => state.selectConversation);
  const setDisplayMode = useChatStore((state) => state.setDisplayMode);
  const activeConversation = conversations.find(
    (conversation) => conversation.id === activeConversationId,
  );

  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [searching, setSearching] = useState(false);
  const debouncedQuery = useDebouncedValue(query, 180);
  const searchSequence = useRef(0);
  const paletteRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) {
      setQuery("");
      setHits([]);
      setSearching(false);
    }
  }, [open]);

  useEffect(() => {
    const normalized = debouncedQuery.trim();
    if (!open || normalized.length < 2) {
      setHits([]);
      setSearching(false);
      return;
    }

    const sequence = ++searchSequence.current;
    setSearching(true);
    let cancelled = false;
    void api
      .searchMessages(normalized)
      .then((results) => {
        if (cancelled || sequence !== searchSequence.current) return;
        setHits(results);
      })
      .catch(() => {
        if (!cancelled && sequence === searchSequence.current) setHits([]);
      })
      .finally(() => {
        if (!cancelled && sequence === searchSequence.current) setSearching(false);
      });

    return () => {
      cancelled = true;
    };
  }, [debouncedQuery, open]);

  const sortedConversations = useMemo(
    () =>
      [...conversations].sort((first, second) => {
        if (first.isFavorite !== second.isFavorite) return first.isFavorite ? -1 : 1;
        return first.sortOrder - second.sortOrder;
      }),
    [conversations],
  );

  useFocusTrap(paletteRef, open);

  if (!open) return null;

  const close = () => setOpen(false);
  const run = (action: () => void) => {
    action();
    close();
  };

  return (
    <>
      <div className="dialog-overlay" onMouseDown={close} aria-hidden="true" />
      <div
        ref={paletteRef}
        className="command-palette"
        role="dialog"
        aria-modal="true"
        aria-label="命令面板"
      >
        <Command label="命令面板" shouldFilter>
          <div className="command-input-row">
            <Search className="h-4 w-4 shrink-0 text-[var(--text-tertiary)]" />
            <Command.Input
              autoFocus
              value={query}
              onValueChange={setQuery}
              className="command-input"
              placeholder="搜索频道、私信、消息或执行命令…"
            />
            {searching ? (
              <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[var(--text-tertiary)]" />
            ) : null}
            <button
              type="button"
              className="kbd shrink-0"
              aria-label="关闭命令面板"
              onClick={close}
            >
              Esc
            </button>
          </div>

          <Command.List className="command-list">
            <Command.Empty className="command-empty">
              没有找到匹配的频道、消息或命令
            </Command.Empty>

            <Command.Group heading="跳转">
              {sortedConversations.map((conversation) => {
                const server = servers.find(
                  (entry) => entry.config.id === conversation.serverId,
                );
                const Icon = conversation.kind === "dm" ? MessageSquare : Hash;
                return (
                  <Command.Item
                    key={conversation.id}
                    value={`${conversation.name} ${server?.config.name ?? ""} ${
                      conversation.kind === "dm" ? "私信" : "频道"
                    }`}
                    className="command-item"
                    onSelect={() => run(() => void selectConversation(conversation.id))}
                  >
                    <Icon className="h-3.5 w-3.5 shrink-0 text-[var(--text-tertiary)]" />
                    <span className="min-w-0 truncate">{conversation.name}</span>
                    {conversation.isFavorite ? (
                      <span className="rounded bg-[var(--bg-hover)] px-1 text-[10px] text-[var(--orange)]">
                        收藏
                      </span>
                    ) : null}
                    <span className="command-hint">{server?.config.name}</span>
                  </Command.Item>
                );
              })}
            </Command.Group>

            {hits.length > 0 ? (
              // Backend search already matched these (including on the
              // translation), so cmdk must not re-filter them by original text.
              <Command.Group heading="消息" forceMount>
                {hits.slice(0, 8).map((hit) => (
                  <Command.Item
                    key={`${hit.message.id}-${hit.conversationName}`}
                    forceMount
                    value={`message:${hit.message.id}`}
                    className="command-item items-start py-1.5"
                    onSelect={() =>
                      run(() => {
                        if (!hit.message.conversationId) return;
                        void selectConversation(hit.message.conversationId);
                        requestConversationSearch(
                          hit.message.conversationId,
                          debouncedQuery.trim(),
                        );
                      })
                    }
                  >
                    <MessageSquare className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--text-tertiary)]" />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[13px] text-[var(--text-primary)]">
                        <HighlightedSnippet hit={hit} query={debouncedQuery.trim()} />
                      </span>
                      <span className="mt-0.5 block text-[11.5px] text-[var(--text-tertiary)]">
                        {hit.serverName} / {hit.conversationName} ·{" "}
                        {hit.message.sender ?? "系统"}
                      </span>
                    </span>
                  </Command.Item>
                ))}
              </Command.Group>
            ) : null}

            <Command.Group heading="操作">
              <Command.Item
                value="新建 IRC 网络 添加服务器 connect server"
                className="command-item"
                onSelect={() => run(() => openOnboarding(0))}
              >
                <Plus className="h-3.5 w-3.5 text-[var(--text-tertiary)]" />
                新建 IRC 网络
                <span className="command-hint">⌘N</span>
              </Command.Item>
              <Command.Item
                value="加入频道 join channel"
                className="command-item"
                onSelect={() => run(() => setJoinDialogOpen(true))}
              >
                <Hash className="h-3.5 w-3.5 text-[var(--text-tertiary)]" />
                加入频道
                <span className="command-hint">/join</span>
              </Command.Item>
              <Command.Item
                value="打开设置 preferences settings"
                className="command-item"
                onSelect={() => run(() => openSettings())}
              >
                <Settings2 className="h-3.5 w-3.5 text-[var(--text-tertiary)]" />
                打开设置
                <span className="command-hint">⌘,</span>
              </Command.Item>
              <Command.Item
                value="展开 缩略 折叠 侧边栏 toggle sidebar collapse expand"
                className="command-item"
                onSelect={() => run(toggleChannelSidebar)}
              >
                {channelSidebarVisible ? (
                  <PanelLeftClose className="h-3.5 w-3.5 text-[var(--text-tertiary)]" />
                ) : (
                  <PanelLeftOpen className="h-3.5 w-3.5 text-[var(--text-tertiary)]" />
                )}
                {channelSidebarVisible ? "缩略侧边栏" : "展开侧边栏"}
                <span className="command-hint">⌘\</span>
              </Command.Item>
              <Command.Item
                value="切换主题 dark mode light appearance"
                className="command-item"
                onSelect={() => run(toggleTheme)}
              >
                {theme === "dark" ? (
                  <Sun className="h-3.5 w-3.5 text-[var(--text-tertiary)]" />
                ) : (
                  <Moon className="h-3.5 w-3.5 text-[var(--text-tertiary)]" />
                )}
                切换主题
                <span className="command-hint">{theme === "dark" ? "浅色" : "深色"}</span>
              </Command.Item>
            </Command.Group>

            {activeConversation ? (
              <Command.Group heading="消息显示模式">
                {(["original", "bilingual", "translated", "hover"] as const).map((mode) => (
                  <Command.Item
                    key={mode}
                    value={`显示模式 ${displayModeLabel(mode)} display mode translation`}
                    className="command-item"
                    onSelect={() =>
                      run(() => setDisplayMode(activeConversation.id, mode))
                    }
                  >
                    <Languages className="h-3.5 w-3.5 text-[var(--text-tertiary)]" />
                    切换为{displayModeLabel(mode)}模式
                    {activeConversation.displayMode === mode ? (
                      <span className="command-hint">当前</span>
                    ) : null}
                  </Command.Item>
                ))}
              </Command.Group>
            ) : null}

            <Command.Group heading="设置">
              {SETTINGS_COMMANDS.map((section) => {
                const Icon = section.icon;
                return (
                  <Command.Item
                    key={section.id}
                    value={`设置 ${section.label} settings ${section.id}`}
                    className="command-item"
                    onSelect={() => run(() => openSettings(section.id))}
                  >
                    <Icon className="h-3.5 w-3.5 text-[var(--text-tertiary)]" />
                    {section.label}
                  </Command.Item>
                );
              })}
            </Command.Group>
          </Command.List>

          <div className="flex h-9 items-center gap-3 border-t border-[var(--border-subtle)] px-3 text-[11px] text-[var(--text-quaternary)]">
            <span>↑↓ 导航</span>
            <span>↵ 选择</span>
            <span>Esc 关闭</span>
            <span className="ml-auto">输入 2 个字符可搜索历史消息</span>
            <button
              type="button"
              className="ui-icon-button h-5 w-5"
              aria-label="关闭"
              onClick={close}
            >
              <X className="h-3 w-3" />
            </button>
          </div>
        </Command>
      </div>
    </>
  );
}
