import type { Message } from "@/types/ipc";
import { dateKey, formatDateSeparator } from "@/lib/time";

const SYSTEM_KINDS = new Set<Message["kind"]>([
  "join",
  "part",
  "quit",
  "nick",
  "mode",
  "topic",
  "kick",
  "server",
  "error",
  "ctcp",
]);

export type MessageListItem =
  | {
      type: "date";
      key: string;
      timestamp: number;
      label: string;
    }
  | {
      type: "system";
      key: string;
      messages: Message[];
    }
  | {
      type: "message";
      key: string;
      message: Message;
      grouped: boolean;
    };

interface BuildMessageItemsOptions {
  collapseSystem?: boolean;
  groupWindowMs?: number;
  /** Max gap between consecutive system events folded into one group. */
  systemGroupWindowMs?: number;
}

export function isSystemMessage(message: Message): boolean {
  return SYSTEM_KINDS.has(message.kind);
}

export function buildMessageItems(
  messages: Message[],
  {
    collapseSystem = true,
    groupWindowMs = 5 * 60_000,
    systemGroupWindowMs = 10 * 60_000,
  }: BuildMessageItemsOptions = {},
): MessageListItem[] {
  const items: MessageListItem[] = [];
  let previousDate = "";
  let previousSender: string | null = null;
  let previousTimestamp = 0;
  let previousWasSystem = false;

  for (const message of messages) {
    const currentDate = dateKey(message.timestamp);
    if (currentDate !== previousDate) {
      items.push({
        type: "date",
        key: `date-${currentDate}`,
        timestamp: message.timestamp,
        label: formatDateSeparator(message.timestamp),
      });
      previousDate = currentDate;
      previousSender = null;
      previousTimestamp = 0;
      previousWasSystem = false;
    }

    if (isSystemMessage(message)) {
      if (collapseSystem) {
        const previous = items.at(-1);
        const lastInGroup = previous?.type === "system" ? previous.messages.at(-1) : undefined;
        if (
          previous?.type === "system" &&
          lastInGroup &&
          message.timestamp - lastInGroup.timestamp <= systemGroupWindowMs
        ) {
          previous.messages.push(message);
        } else {
          items.push({
            type: "system",
            key: `system-${message.id}`,
            messages: [message],
          });
        }
      } else {
        items.push({
          type: "message",
          key: message.id,
          message,
          grouped: false,
        });
      }
      previousSender = null;
      previousTimestamp = 0;
      previousWasSystem = true;
      continue;
    }

    const grouped =
      !previousWasSystem &&
      previousSender !== null &&
      previousSender.toLowerCase() === (message.sender ?? "").toLowerCase() &&
      message.timestamp - previousTimestamp <= groupWindowMs;

    items.push({
      type: "message",
      key: message.id,
      message,
      grouped,
    });

    previousSender = message.sender;
    previousTimestamp = message.timestamp;
    previousWasSystem = false;
  }

  return items;
}

export function messageMatchesQuery(message: Message, query: string): boolean {
  const normalized = query.trim().toLocaleLowerCase();
  if (!normalized) return true;
  return (
    message.content.toLocaleLowerCase().includes(normalized) ||
    (message.sender ?? "").toLocaleLowerCase().includes(normalized) ||
    (message.translation?.content ?? "").toLocaleLowerCase().includes(normalized)
  );
}
