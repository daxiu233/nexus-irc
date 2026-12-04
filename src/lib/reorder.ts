/**
 * Full server order after moving `id` one step up or down inside its sidebar
 * group (`groupIds`, in display order). Positions held by other groups stay
 * put. Returns null when the move is not possible (edge of the group).
 */
export function moveWithinGroup(
  serverOrder: string[],
  groupIds: string[],
  id: string,
  direction: -1 | 1,
): string[] | null {
  const index = groupIds.indexOf(id);
  const target = index + direction;
  if (index < 0 || target < 0 || target >= groupIds.length) return null;
  const reordered = groupIds.slice();
  [reordered[index], reordered[target]] = [reordered[target]!, reordered[index]!];
  const inGroup = new Set(groupIds);
  let cursor = 0;
  return serverOrder.map((entry) => (inGroup.has(entry) ? reordered[cursor++]! : entry));
}
