import { create } from "zustand";
import { isMentioned } from "@/lib/irc";
import type { Conversation, Message } from "@/types/ipc";

interface AnnouncerState {
  text: string;
  id: number;
  announce: (text: string) => void;
}

/**
 * Screen-reader announcements. The message list itself is not a live region
 * (virtualization remounts rows constantly, which made VoiceOver read
 * everything); only mentions and direct messages are announced here.
 */
export const useAnnouncer = create<AnnouncerState>()((set) => ({
  text: "",
  id: 0,
  announce: (text) => set((state) => ({ text, id: state.id + 1 })),
}));

const ANNOUNCED_KINDS = new Set<Message["kind"]>(["privmsg", "notice", "action"]);

export function announcementFor(
  message: Message,
  conversation: Conversation | undefined,
  ownNick: string,
): string | null {
  if (!conversation || message.isOwn || message.isHistory) return null;
  if (!ANNOUNCED_KINDS.has(message.kind)) return null;
  const sender = message.sender ?? "服务器";
  const body = message.content.replace(/\s+/g, " ").slice(0, 160);
  if (conversation.kind === "dm") return `${sender} 私信：${body}`;
  if (isMentioned(message.content, ownNick)) {
    return `${conversation.name} 中 ${sender} 提到了你：${body}`;
  }
  return null;
}
