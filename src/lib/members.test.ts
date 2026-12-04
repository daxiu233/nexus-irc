import { describe, expect, it } from "vitest";
import { applyMemberDelta } from "@/lib/members";
import type { Member } from "@/types/ipc";

function member(nick: string, prefix = ""): Member {
  return { nick, nickKey: nick.toLowerCase(), prefix, account: null, away: null };
}

describe("applyMemberDelta", () => {
  it("adds joins in nick-key order and removes parts", () => {
    const start = [member("bob"), member("tester", "@")];
    const joined = applyMemberDelta(start, [member("alice")], []);
    expect(joined.map((entry) => entry.nick)).toEqual(["alice", "bob", "tester"]);
    const parted = applyMemberDelta(joined, [], ["bob"]);
    expect(parted.map((entry) => entry.nick)).toEqual(["alice", "tester"]);
  });

  it("renames by removing the old key before upserting the new one", () => {
    const renamed = applyMemberDelta([member("alice", "+")], [member("zed", "+")], ["alice"]);
    expect(renamed).toEqual([member("zed", "+")]);
  });

  it("replaces an existing member on a mode change without duplicating", () => {
    const opped = applyMemberDelta([member("alice"), member("bob")], [member("alice", "@")], []);
    expect(opped).toHaveLength(2);
    expect(opped[0]).toEqual(member("alice", "@"));
  });

  it("ignores removals of unknown members", () => {
    expect(applyMemberDelta([member("alice")], [], ["ghost"])).toEqual([member("alice")]);
  });
});
