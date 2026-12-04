import {
  isPermissionGranted,
  requestPermission,
  sendNotification,
} from "@tauri-apps/plugin-notification";
import { isTauri } from "@tauri-apps/api/core";
import { ircLower, isMentioned } from "@/lib/irc";
import { useAppStore } from "@/stores/app-store";
import { useChatStore } from "@/stores/chat-store";
import type { Conversation, Message, ServerView } from "@/types/ipc";

let permission: boolean | null = null;

const NOTIFIABLE_KINDS = new Set<Message["kind"]>(["privmsg", "notice", "action"]);

/** Target of a PRIVMSG/NOTICE raw line, e.g. "nexus" in ":a!b@c PRIVMSG nexus :hi". */
function rawLineTarget(rawLine: string | null): string | null {
  if (!rawLine) return null;
  const match = /^(?:@\S+\s+)?(?::\S+\s+)?(?:PRIVMSG|NOTICE)\s+(\S+)/i.exec(rawLine);
  return match?.[1] ?? null;
}

/**
 * Kind of the conversation a message belongs to. A stranger's first DM can
 * arrive before its `irc://conversation` event, so the conversation may not
 * be known yet: infer it from the raw line's target (our own nick means a
 * private message). Without a raw line, an unknown conversation is treated as
 * a new DM: channels are always known before their messages arrive.
 */
export function resolveConversationKind(
  message: Message,
  conversation: Conversation | undefined,
  ownNick: string,
): Conversation["kind"] {
  if (conversation) return conversation.kind;
  const target = rawLineTarget(message.rawLine);
  if (target) {
    if (ownNick && ircLower(target) === ircLower(ownNick)) return "dm";
    return /^[#&+!]/.test(target) ? "channel" : "dm";
  }
  return "dm";
}

export function shouldNotify(
  message: Message,
  conversation: Conversation | undefined,
  server: ServerView | undefined,
  activeConversationId: string | null,
  windowFocused: boolean,
  notificationsEnabled: boolean,
  notifyMentions: boolean,
  notifyDirectMessages: boolean,
): boolean {
  if (!notificationsEnabled || !server || message.isOwn) return false;
  // Replayed history (CHATHISTORY, ZNC playback) must never fire notifications.
  if (message.isHistory) return false;
  if (!NOTIFIABLE_KINDS.has(message.kind)) return false;
  if (!message.conversationId) return false;
  if (activeConversationId === message.conversationId && windowFocused) return false;

  const mentioned = isMentioned(message.content, server.config.nick);

  if (resolveConversationKind(message, conversation, server.config.nick) === "dm") {
    return notificationsEnabled && notifyDirectMessages;
  }
  return notificationsEnabled && notifyMentions && mentioned;
}

async function ensurePermission(): Promise<boolean> {
  if (permission !== null) return permission;
  permission = await isPermissionGranted();
  if (!permission) {
    permission = (await requestPermission()) === "granted";
  }
  return permission;
}

export async function notifyForMessage(message: Message): Promise<void> {
  if (!isTauri()) return;

  const chat = useChatStore.getState();
  const app = useAppStore.getState();
  const conversation = chat.conversations.find(
    (entry) => entry.id === message.conversationId,
  );
  const server = chat.servers.find(
    (entry) => entry.config.id === message.serverId,
  );

  const focused = typeof document !== "undefined" && document.hasFocus();
  if (
    !shouldNotify(
      message,
      conversation,
      server,
      chat.activeConversationId,
      focused,
      app.notificationsEnabled,
      app.notifyMentions,
      app.notifyDirectMessages,
    )
  ) {
    return;
  }

  if (!(await ensurePermission())) return;

  const sender = message.sender ?? "有人";
  const title =
    resolveConversationKind(message, conversation, server?.config.nick ?? "") === "dm"
      ? `${sender} 私信`
      : `${conversation?.name ?? "IRC"} · ${sender}`;
  const body = message.content.replace(/\s+/g, " ").slice(0, 180);
  sendNotification({ title, body });
}
