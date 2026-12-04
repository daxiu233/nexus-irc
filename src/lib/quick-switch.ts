import type { Conversation, ServerView } from "@/types/ipc";

/**
 * Conversations reachable with ⌘1…⌘9, in the order the sidebar shows them:
 * favourites grouped by server order (sortOrder is only a rank within one
 * server), then by sortOrder. Without favourites, fall back to the active
 * server's channel list followed by its DMs.
 */
export function quickSwitchTargets(
  servers: ServerView[],
  conversations: Conversation[],
  activeServerId: string | null,
): Conversation[] {
  const serverRank = new Map(servers.map((server, index) => [server.config.id, index]));
  const rank = (conversation: Conversation) =>
    serverRank.get(conversation.serverId) ?? Number.MAX_SAFE_INTEGER;
  const byServerThenOrder = (first: Conversation, second: Conversation) =>
    rank(first) - rank(second) || first.sortOrder - second.sortOrder;

  const favorites = conversations
    .filter((conversation) => conversation.isFavorite && conversation.isJoined)
    .sort(byServerThenOrder);
  if (favorites.length > 0) return favorites;

  const scoped = conversations
    .filter(
      (conversation) => conversation.serverId === activeServerId && conversation.isJoined,
    )
    .sort((first, second) => first.sortOrder - second.sortOrder);
  return [
    ...scoped.filter((conversation) => conversation.kind === "channel"),
    ...scoped.filter((conversation) => conversation.kind === "dm"),
  ];
}
