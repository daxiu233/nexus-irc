import { useMemo, useState } from "react";
import { Search, UserRound, X } from "lucide-react";
import { Avatar } from "@/components/ui/avatar";
import { Tooltip } from "@/components/ui/tooltip";
import { cn } from "@/lib/cn";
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

export function MemberPanel({ width }: MemberPanelProps) {
  const activeConversationId = useChatStore((state) => state.activeConversationId);
  const conversations = useChatStore((state) => state.conversations);
  const membersByConversation = useChatStore((state) => state.membersByConversation);
  const openDirectMessage = useChatStore((state) => state.openDirectMessage);
  const setMemberPanelVisible = useAppStore((state) => state.setMemberPanelVisible);
  const [query, setQuery] = useState("");

  const conversation = conversations.find(
    (entry) => entry.id === activeConversationId,
  );
  const members = activeConversationId
    ? (membersByConversation[activeConversationId] ?? [])
    : [];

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

      <div className="scroll-thin min-h-0 flex-1 overflow-y-auto px-2 pb-4">
        {grouped.length === 0 ? (
          <div className="px-2 py-8 text-center text-[12.5px] text-[var(--text-tertiary)]">
            {query ? "没有匹配的成员" : "暂无成员信息"}
          </div>
        ) : (
          grouped.map((group) => (
            <section key={group.label} className="mb-3">
              <div className="flex items-center gap-1.5 px-1 pb-1 pt-1.5">
                <span className="text-[11px] font-semibold uppercase tracking-[0.055em] text-[var(--text-tertiary)]">
                  {group.label}
                </span>
                <span className="text-[11.5px] tabular-nums text-[var(--text-quaternary)]">
                  {group.members.length}
                </span>
              </div>
              {group.members.map((member) => (
                <button
                  type="button"
                  key={member.nickKey}
                  className="member-row"
                  onClick={() => void openDirectMessage(member.nick)}
                  title={`与 ${member.nick} 私信`}
                >
                  <span className="relative">
                    <Avatar nick={member.nick} size="sm" className="rounded-full" />
                    <span
                      className={cn(
                        "absolute -bottom-px -right-px h-[6px] w-[6px] rounded-full ring-2 ring-[var(--bg-sidebar)]",
                        member.away
                          ? "bg-[var(--orange-bright)]"
                          : "bg-[var(--green-bright)]",
                      )}
                    />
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
                    <span className="max-w-[80px] truncate text-[11px] text-[var(--text-quaternary)]">
                      {member.account}
                    </span>
                  ) : (
                    <UserRound className="h-3 w-3 text-[var(--text-quaternary)]" />
                  )}
                </button>
              ))}
            </section>
          ))
        )}
      </div>
    </aside>
  );
}
