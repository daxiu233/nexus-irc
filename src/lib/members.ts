import type { Member } from "@/types/ipc";

/**
 * Applies an incremental member change from the backend: `removed` nick keys
 * first, then `upserted` members (replacing by nick key). A NICK change
 * arrives as removal of the old key plus an upsert of the new one. The list
 * stays ordered by nick key, like the backend's full snapshots.
 */
export function applyMemberDelta(
  members: readonly Member[],
  upserted: readonly Member[],
  removed: readonly string[],
): Member[] {
  const byKey = new Map(members.map((member) => [member.nickKey, member]));
  for (const key of removed) byKey.delete(key);
  for (const member of upserted) byKey.set(member.nickKey, member);
  return [...byKey.values()].sort((left, right) =>
    left.nickKey < right.nickKey ? -1 : left.nickKey > right.nickKey ? 1 : 0,
  );
}
