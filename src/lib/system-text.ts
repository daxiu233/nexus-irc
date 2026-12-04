import type { Message } from "@/types/ipc";

/**
 * Human-readable Chinese text for a system event, built from kind + sender
 * instead of showing the backend's raw English content ("joined as x").
 */
export function systemMessageText(message: Message): string {
  const sender = message.sender;
  const content = message.content.trim();
  if (!sender) return content;
  switch (message.kind) {
    case "join": {
      const account = /^joined as (\S+)$/.exec(content)?.[1];
      return account ? `${sender} 加入了频道（账号 ${account}）` : `${sender} 加入了频道`;
    }
    case "part":
      return content && content !== "left"
        ? `${sender} 离开了频道：${content}`
        : `${sender} 离开了频道`;
    case "quit":
      return content && content !== "quit"
        ? `${sender} 退出了 IRC：${content}`
        : `${sender} 退出了 IRC`;
    case "nick":
      return `${sender} 改名为 ${content}`;
    case "mode":
      return `${sender} 设置了模式 ${content}`;
    case "topic":
      return content ? `${sender} 将主题改为：${content}` : `${sender} 清除了频道主题`;
    case "kick":
      return `${sender} 将 ${content} 移出了频道`;
    default:
      return content;
  }
}

/** One-line summary of a collapsed run, e.g. "alice、bob 等 15 人：12 人加入，3 人离开". */
export function systemGroupSummary(messages: Message[]): string {
  const senders = [...new Set(messages.map((message) => message.sender).filter(Boolean))] as string[];
  const count = (kinds: Message["kind"][]) =>
    new Set(
      messages
        .filter((message) => kinds.includes(message.kind))
        .map((message) => message.sender ?? message.id),
    ).size;
  const joined = count(["join"]);
  const left = count(["part", "quit", "kick"]);
  const renamed = count(["nick"]);
  const other = messages.filter(
    (message) => !["join", "part", "quit", "kick", "nick"].includes(message.kind),
  ).length;

  const parts: string[] = [];
  if (joined) parts.push(`${joined} 人加入`);
  if (left) parts.push(`${left} 人离开`);
  if (renamed) parts.push(`${renamed} 人改名`);
  if (other) parts.push(`${other} 条其他事件`);

  const names = senders.slice(0, 2).join("、");
  const who = senders.length > 2 ? `${names} 等 ${senders.length} 人` : names;
  return who ? `${who}：${parts.join("，")}` : parts.join("，");
}
