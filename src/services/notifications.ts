import {
  isPermissionGranted,
  requestPermission,
  sendNotification,
} from "@tauri-apps/plugin-notification";
import { isTauri } from "@tauri-apps/api/core";
import { useAppStore } from "@/stores/app-store";
import { useChatStore } from "@/stores/chat-store";
import type { Conversation, Message, ServerView } from "@/types/ipc";

let permission: boolean | null = null;

const NOTIFIABLE_KINDS = new Set<Message["kind"]>(["privmsg", "notice", "action"]);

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
  if (!notificationsEnabled || !conversation || !server || message.isOwn) return false;
  // Replayed history (CHATHISTORY, ZNC playback) must never fire notifications.
  if (message.isHistory) return false;
  if (!NOTIFIABLE_KINDS.has(message.kind)) return false;
  if (!message.conversationId) return false;
  if (activeConversationId === conversation.id && windowFocused) return false;

  const ownNick = server.config.nick.toLocaleLowerCase();
  const mentioned =
    ownNick.length > 0 &&
    message.content.toLocaleLowerCase().includes(ownNick);

  if (conversation.kind === "dm") {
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
    conversation?.kind === "dm"
      ? `${sender} 私信`
      : `${conversation?.name ?? "IRC"} · ${sender}`;
  const body = message.content.replace(/\s+/g, " ").slice(0, 180);
  sendNotification({ title, body });
}
