import { render, screen } from "@testing-library/react";
import { TooltipProvider } from "@radix-ui/react-tooltip";
import { describe, expect, it, vi } from "vitest";
import { MemberPanel, buildMemberRows } from "@/components/layout/member-panel";
import { useChatStore } from "@/stores/chat-store";
import type { Member } from "@/types/ipc";

function member(nick: string, prefix = ""): Member {
  return { nick, nickKey: nick.toLowerCase(), prefix, account: null, away: false };
}

describe("MemberPanel", () => {
  it("flattens groups into header and member rows", () => {
    const rows = buildMemberRows([
      { label: "管理员", members: [member("op", "@")] },
      { label: "成员", members: [member("a"), member("b")] },
    ]);
    expect(rows.map((row) => row.type)).toEqual([
      "header",
      "member",
      "header",
      "member",
      "member",
    ]);
  });

  it("renders only a window of a huge member list", () => {
    const members = Array.from({ length: 5000 }, (_, index) => member(`user${index}`));
    useChatStore.setState({
      activeConversationId: "c1",
      conversations: [],
      membersByConversation: { c1: members },
    });
    // jsdom has no layout; give the scroll viewport a real height.
    const rect = vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(600);
    render(
      <TooltipProvider>
        <MemberPanel width={220} />
      </TooltipProvider>,
    );
    const rendered = screen.getAllByRole("listitem");
    expect(rendered.length).toBeGreaterThan(5);
    expect(rendered.length).toBeLessThan(100);
    expect(screen.getByText("5000 人 · —")).toBeInTheDocument();
    rect.mockRestore();
  });
});
