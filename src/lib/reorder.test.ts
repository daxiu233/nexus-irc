import { describe, expect, it } from "vitest";
import { moveWithinGroup } from "@/lib/reorder";

describe("moveWithinGroup", () => {
  const server = ["fav-a", "chan-a", "fav-b", "chan-b", "chan-c"];
  const channels = ["chan-a", "chan-b", "chan-c"];

  it("swaps with the neighbour in the same group, leaving other groups in place", () => {
    expect(moveWithinGroup(server, channels, "chan-b", -1)).toEqual([
      "fav-a",
      "chan-b",
      "fav-b",
      "chan-a",
      "chan-c",
    ]);
    expect(moveWithinGroup(server, channels, "chan-b", 1)).toEqual([
      "fav-a",
      "chan-a",
      "fav-b",
      "chan-c",
      "chan-b",
    ]);
  });

  it("refuses moves past the edge of the group", () => {
    expect(moveWithinGroup(server, channels, "chan-a", -1)).toBeNull();
    expect(moveWithinGroup(server, channels, "chan-c", 1)).toBeNull();
  });
});
