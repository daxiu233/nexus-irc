import { useMemo, useRef, useState } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { BadgeCheck, Search, X } from "lucide-react";
import { Avatar } from "@/components/ui/avatar";
import { Tooltip } from "@/components/ui/tooltip";
import { memberRole } from "@/lib/irc";
import { useAppStore } from "@/stores/app-store";
import { useChatStore } from "@/stores/chat-store";
import type { Member } from "@/types/ipc";

interface MemberPanelProps {
  width: number;
}

const ROLE_LABEL = { op: "管理员", voice: "发言权", member: "成员" } as const;

function memberGroup(member: Member): string {
  if (member.away) return "离开";
  return ROLE_LABEL[memberRole(member.prefix)];
}

const groupOrder = ["管理员", "发言权", "成员", "离开"];

const EMPTY_MEMBERS: Member[] = [];
const HEADER_HEIGHT = 30;
const ROW_HEIGHT = 32;
const GROUP_GAP = 12;

type MemberListRow =
  | { type: "header"; key: string; label: string; count: number; first: boolean }
  | { type: "member"; key: string; member: Member };

/** Flatten grouped members into one row list for the virtualizer. */
export function buildMemberRows(
  groups: { label: string; members: Member[] }[],
): MemberListRow[] {
  const rows: MemberListRow[] = [];
  groups.forEach((group, index) => {
    rows.push({
      type: "header",
      key: `group:${group.label}`,
      label: group.label,
      count: group.members.length,
      first: index === 0,
    });
    for (const member of group.members) {
      rows.push({ type: "member", key: `member:${member.nickKey}`, member });
    }
  });
  return rows;
}

export function MemberPanel({ width }: MemberPanelProps) {
  const activeConversationId = useChatStore((state) => state.activeConversationId);
  const conversations = useChatStore((state) => state.conversations);
  const members = useChatStore((state) =>
    state.activeConversationId
      ? (state.membersByConversation[state.activeConversationId] ?? EMPTY_MEMBERS)
      : EMPTY_MEMBERS,
  );
  const openDirectMessage = useChatStore((state) => state.openDirectMessage);
  const setMemberPanelVisible = useAppStore((state) => state.setMemberPanelVisible);
  const [query, setQuery] = useState("");

  const conversation = conversations.find(
    (entry) => entry.id === activeConversationId,
  );

  const grouped = useMemo(() => {
    const filtered = members.filter(
      (member) =>
        !query.trim() ||
        member.nick.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()) ||
        (member.account ?? "")
          .toLocaleLowerCase()
          .includes(query.trim().toLocaleLowerCase()),
    );
    return groupOrder
      .map((label) => ({
        label,
        members: filtered.filter((member) => memberGroup(member) === label),
      }))
      .filter((group) => group.members.length > 0);
  }, [members, query]);

  const rows = useMemo(() => buildMemberRows(grouped), [grouped]);
  const scrollRef = useRef<HTMLDivElement>(null);
  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: (index) => {
      const row = rows[index];
      if (row?.type !== "header") return ROW_HEIGHT;
      return HEADER_HEIGHT + (row.first ? 0 : GROUP_GAP);
    },
    getItemKey: (index) => rows[index]?.key ?? index,
    overscan: 12,
    // Render a first window before the viewport has been measured.
    initialRect: { width: 220, height: 800 },
  });

  return (
    <aside
      className="member-panel"
      style={{ width, minWidth: width, maxWidth: width }}
      aria-label="频道成员"
    >
      <div className="flex h-[calc(var(--pane-header-height)+1px)] flex-none items-center gap-1 border-b border-[var(--border-subtle)] px-3">
        <div className="min-w-0 flex-1">
          <div className="text-[12.5px] font-semibold text-[var(--text-primary)]">成员</div>
          <div className="text-[11px] text-[var(--text-tertiary)]">
            {members.length} 人 · {conversation?.name ?? "—"}
          </div>
        </div>
        <Tooltip label="隐藏成员列表">
          <button
            type="button"
            className="ui-icon-button h-6 w-6"
            aria-label="隐藏成员列表"
            onClick={() => setMemberPanelVisible(false)}
          >
            <X className="h-4 w-4" />
          </button>
        </Tooltip>
      </div>

      <div className="px-2.5 pb-2 pt-2.5">
        <label className="relative block">
          <Search className="pointer-events-none absolute left-2 top-1/2 h-3 w-3 -translate-y-1/2 text-[var(--text-tertiary)]" />
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            className="field h-[30px] pl-7 text-[13px]"
            placeholder="筛选成员"
            aria-label="筛选成员"
          />
        </label>
      </div>

      <div
        ref={scrollRef}
        className="scroll-thin min-h-0 flex-1 overflow-y-auto px-2 pb-4"
      >
        {grouped.length === 0 ? (
          <div className="px-2 py-8 text-center text-[12.5px] text-[var(--text-tertiary)]">
            {query ? "没有匹配的成员" : "暂无成员信息"}
          </div>
        ) : (
          // Virtualised: channels with thousands of members only render the
          // rows in view.
          <div
            role="list"
            aria-label="成员列表"
            style={{ height: virtualizer.getTotalSize(), position: "relative", width: "100%" }}
          >
            {virtualizer.getVirtualItems().map((virtualRow) => {
              const row = rows[virtualRow.index];
              if (!row) return null;
              return (
                <div
                  key={row.key}
                  role={row.type === "member" ? "listitem" : "presentation"}
                  style={{
                    position: "absolute",
                    top: 0,
                    left: 0,
                    width: "100%",
                    height: virtualRow.size,
                    transform: `translateY(${virtualRow.start}px)`,
                  }}
                >
                  {row.type === "header" ? (
                    <div
                      className="flex items-end gap-1.5 px-1 pb-1"
                      style={{ height: "100%" }}
                    >
                      <span className="text-[11px] font-semibold uppercase tracking-[0.055em] text-[var(--text-tertiary)]">
                        {row.label}
                      </span>
                      <span className="text-[11.5px] tabular-nums text-[var(--text-quaternary)]">
                        {row.count}
                      </span>
                    </div>
                  ) : (
                    <MemberRow
                      member={row.member}
                      onOpen={() => void openDirectMessage(row.member.nick)}
                    />
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </aside>
  );
}

function MemberRow({ member, onOpen }: { member: Member; onOpen: () => void }) {
  return (
    <button
      type="button"
      className="member-row"
      onClick={onOpen}
      title={`与 ${member.nick} 私信`}
    >
      <span className="relative">
        <Avatar nick={member.nick} size="sm" className="rounded-full" />
        {/* Only away is known (away-notify); "online" is not, so no green dot. */}
        {member.away ? (
          <span
            className="absolute -bottom-px -right-px h-[6px] w-[6px] rounded-full bg-[var(--orange-bright)] ring-2 ring-[var(--bg-sidebar)]"
            aria-label="离开"
          />
        ) : null}
      </span>
      <span className="min-w-0 flex-1 truncate text-[13px]">
        {member.prefix ? (
          <span className="mr-0.5 font-mono text-[11px] text-[var(--text-tertiary)]">
            {member.prefix}
          </span>
        ) : null}
        {member.nick}
      </span>
      {member.account ? (
        <span
          className="flex max-w-[90px] items-center gap-0.5 truncate text-[11px] text-[var(--text-tertiary)]"
          title={`已认证账号：${member.account}`}
        >
          <BadgeCheck className="h-3 w-3 shrink-0 text-[var(--accent)]" aria-label="已认证" />
          <span className="truncate">{member.account}</span>
        </span>
      ) : null}
    </button>
  );
}
